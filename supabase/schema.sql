-- SmartScribe knowledge base: RAG over known smart contract vulnerabilities.
-- Run this once against your Supabase project (SQL Editor, or `psql` with the
-- connection string). Idempotent — safe to re-run.

create extension if not exists vector;

-- ---------------------------------------------------------------------------
-- EMBEDDING WIDTH — read this before switching AI providers.
--
-- A pgvector column is FIXED-WIDTH, and every embedding model emits a
-- different width AND a different geometry. The knowledge base can only be
-- queried with the same model that seeded it.
--
--   Gemini  text-embedding-004      ->  768   (the default used below)
--   NVIDIA  nv-embedqa-e5-v5        -> 1024
--   OpenAI  text-embedding-3-small  -> 1536
--   OpenAI  text-embedding-3-large  -> 3072
--
-- To switch providers: change BOTH vector(...) declarations in this file (the
-- table below and the match_vulnerabilities argument), re-run it, then
-- `npm run seed:kb`. Existing rows are NOT reusable — they live in the old
-- model's vector space — so drop the table first:
--
--   drop table if exists contract_vulnerabilities cascade;
--
-- Groq serves no embeddings API; it is a chat-only provider.
-- ---------------------------------------------------------------------------

-- LEGACY (v1). Superseded by kb_records/kb_chunks below. The v2 seeder and
-- match_vulnerabilities no longer read this table. Drop it after re-seeding:
--   drop table if exists contract_vulnerabilities cascade;
create table if not exists contract_vulnerabilities (
  id uuid primary key default gen_random_uuid(),
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  embedding vector(768) not null,
  created_at timestamptz not null default now()
);

-- Stores real analysis runs and the vulnerabilities found in each run.
-- This is separate from the RAG knowledge base above: the knowledge base is
-- seeded with known examples, while this table records actual scans produced
-- by the app for later review.
create table if not exists contract_scan_reports (
  id uuid primary key default gen_random_uuid(),
  source_hash text not null,
  contract_name text,
  source_length integer not null,
  overall_risk text not null,
  engine text not null,
  providers_used text[] not null default '{}'::text[],
  finding_count integer not null default 0,
  analysis jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists contract_scan_reports_source_hash_idx
  on contract_scan_reports (source_hash);

create index if not exists contract_scan_reports_created_at_idx
  on contract_scan_reports (created_at desc);

-- Approximate nearest-neighbor index for cosine similarity search.
-- ivfflat needs `analyze` after bulk inserts to build good lists; requires
-- at least a few hundred rows before the planner will actually use it.
create index if not exists contract_vulnerabilities_embedding_idx
  on contract_vulnerabilities
  using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);

create index if not exists contract_vulnerabilities_metadata_idx
  on contract_vulnerabilities using gin (metadata);

-- ---------------------------------------------------------------------------
-- v2 knowledge base. One row per curated record (validated JSON in `data`),
-- and one row per retrieval chunk with its embedding. Chunks let retrieval
-- match "how is it exploited?" separately from "what does the code look like?".
-- ---------------------------------------------------------------------------
create table if not exists kb_records (
  id text primary key,
  name text not null,
  category text not null,
  swc_id text,
  cwe_id text,
  severity text not null,
  detection text not null,
  metadata jsonb not null default '{}'::jsonb,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists kb_chunks (
  id uuid primary key default gen_random_uuid(),
  record_id text not null references kb_records(id) on delete cascade,
  chunk_index integer not null,
  chunk_kind text not null,
  content text not null,
  embedding vector(768) not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (record_id, chunk_index)
);

create index if not exists kb_records_swc_idx on kb_records (swc_id);
create index if not exists kb_chunks_record_idx on kb_chunks (record_id);
-- HNSW needs no training data, so it works on a small knowledge base.
create index if not exists kb_chunks_embedding_hnsw_idx
  on kb_chunks using hnsw (embedding vector_cosine_ops);

-- Saved correction runs. Stores hashes and comparison counts only, never the
-- submitted or corrected source, so no user code is retained by default.
create table if not exists correction_reports (
  id uuid primary key default gen_random_uuid(),
  original_source_hash text not null,
  corrected_source_hash text not null,
  provider_id text,
  model text,
  comparison_summary jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists correction_reports_created_idx on correction_reports (created_at desc);

-- Source versions. Empty unless SAVE_SOURCE_VERSIONS=true. Holds user contract
-- code, so it is OFF by default and must be covered by your retention policy.
create table if not exists contract_versions (
  id uuid primary key default gen_random_uuid(),
  correction_id uuid references correction_reports(id) on delete cascade,
  kind text not null check (kind in ('original', 'corrected')),
  source_hash text not null,
  source_code text not null,
  created_at timestamptz not null default now()
);
create index if not exists contract_versions_correction_idx on contract_versions (correction_id);

-- RPC used by lib/rag.ts. Returns one row per RECORD: the record's best-matching
-- chunk and its similarity. SECURITY DEFINER with an explicit search_path so the
-- service-role client can call it without table grants. Keep the vector width
-- identical to the kb_chunks column above.
create or replace function match_vulnerabilities(
  query_embedding vector(768),
  match_threshold float default 0.72,
  match_count int default 5
)
returns table (
  id text,
  content text,
  metadata jsonb,
  similarity float
)
language sql
stable
security definer
set search_path = public
as $$
  with scored as (
    select c.record_id, c.content, 1 - (c.embedding <=> query_embedding) as similarity
    from kb_chunks c
    where 1 - (c.embedding <=> query_embedding) > match_threshold
    order by c.embedding <=> query_embedding, c.record_id, c.chunk_index
    limit greatest(match_count, 1) * 8
  ),
  best as (
    select distinct on (record_id) record_id, content, similarity
    from scored
    order by record_id, similarity desc, content
  )
  select b.record_id as id, b.content, r.metadata, b.similarity
  from best b
  join kb_records r on r.id = b.record_id
  -- Tie-break on id so equal similarities return in a stable order.
  order by b.similarity desc, b.record_id
  limit match_count;
$$;

-- ---------------------------------------------------------------------------
-- Shared rate limiting: one fixed-window counter per key, updated atomically,
-- so every server instance sees the same count.
-- ---------------------------------------------------------------------------
create table if not exists rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count integer not null
);

create or replace function rate_limit_hit(p_key text, p_max integer, p_window_seconds integer)
returns table (allowed boolean, remaining integer, reset_in integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_start timestamptz;
  v_count integer;
begin
  insert into rate_limits as r (key, window_start, count)
  values (p_key, v_now, 1)
  on conflict (key) do update set
    window_start = case when r.window_start <= v_now - make_interval(secs => p_window_seconds)
                        then v_now else r.window_start end,
    count = case when r.window_start <= v_now - make_interval(secs => p_window_seconds)
                 then 1 else r.count + 1 end
  returning r.window_start, r.count into v_start, v_count;

  allowed := v_count <= p_max;
  remaining := greatest(p_max - v_count, 0);
  reset_in := greatest(ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - v_now)))::integer, 0);
  return next;
end;
$$;

-- ---------------------------------------------------------------------------
-- Vulnerability statistics: counts by SWC identifier over the most recent saved
-- analyses. Computed in the database from the stored findings, not estimated.
-- ---------------------------------------------------------------------------
create or replace function vulnerability_stats(p_scan_limit integer default 500)
returns table (swc_id text, title text, findings integer, scans integer)
language sql
stable
security definer
set search_path = public
as $$
  with recent as (
    select id, analysis from contract_scan_reports
    order by created_at desc
    limit greatest(p_scan_limit, 1)
  ),
  f as (
    select r.id as scan_id,
           coalesce(x->>'swcId', 'no SWC id') as swc,
           coalesce(x->>'title', 'untitled') as title
    from recent r,
         jsonb_array_elements(coalesce(r.analysis->'findings', '[]'::jsonb)) x
  )
  select swc as swc_id,
         (array_agg(title))[1] as title,
         count(*)::integer as findings,
         count(distinct scan_id)::integer as scans
  from f
  group by swc
  order by findings desc, swc;
$$;

-- ---------------------------------------------------------------------------
-- Correction history: each proposed modification, and the user's decision.
-- ---------------------------------------------------------------------------
alter table correction_reports add column if not exists decision text
  check (decision in ('accepted', 'rejected'));
alter table correction_reports add column if not exists decided_at timestamptz;

create table if not exists correction_modifications (
  id uuid primary key default gen_random_uuid(),
  correction_id uuid not null references correction_reports(id) on delete cascade,
  position integer not null,
  function_name text,
  description text not null,
  reason text,
  unique (correction_id, position)
);

-- ---------------------------------------------------------------------------
-- Accounts and per-user data.
-- Passwords are stored as scrypt hashes; session tokens are stored as SHA-256
-- hashes, so a database read does not reveal a usable login.
-- ---------------------------------------------------------------------------
create table if not exists app_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists app_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists app_sessions_expires_idx on app_sessions (expires_at);

alter table contract_scan_reports add column if not exists user_id uuid references app_users(id) on delete cascade;
alter table correction_reports add column if not exists user_id uuid references app_users(id) on delete cascade;
create index if not exists contract_scan_reports_user_idx on contract_scan_reports (user_id, created_at desc);
create index if not exists correction_reports_user_idx on correction_reports (user_id, created_at desc);

-- Chat conversations kept on the server, per user and per contract. Conversations
-- not updated for 30 days are deleted by the application on each save.
create table if not exists chat_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  contract_hash text not null,
  updated_at timestamptz not null default now(),
  unique (user_id, contract_hash)
);

create table if not exists chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references chat_conversations(id) on delete cascade,
  position integer not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  unique (conversation_id, position)
);

-- Versions the user chose to keep, e.g. an accepted secure fix. Kept until the user deletes them.
create table if not exists saved_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  name text not null,
  source_code text not null,
  source_hash text not null,
  correction_id uuid references correction_reports(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists saved_versions_user_idx on saved_versions (user_id, created_at desc);

-- Per-user statistics. The earlier global version is replaced so one user cannot read another's counts.
drop function if exists vulnerability_stats(integer);

create or replace function vulnerability_stats(p_user_id uuid, p_scan_limit integer default 500)
returns table (swc_id text, title text, findings integer, scans integer)
language sql
stable
security definer
set search_path = public
as $$
  with recent as (
    select id, analysis from contract_scan_reports
    where user_id = p_user_id
    order by created_at desc
    limit greatest(p_scan_limit, 1)
  ),
  f as (
    select r.id as scan_id,
           coalesce(x->>'swcId', 'no SWC id') as swc,
           coalesce(x->>'title', 'untitled') as title
    from recent r,
         jsonb_array_elements(coalesce(r.analysis->'findings', '[]'::jsonb)) x
  )
  select swc as swc_id,
         (array_agg(title))[1] as title,
         count(*)::integer as findings,
         count(distinct scan_id)::integer as scans
  from f
  group by swc
  order by findings desc, swc;
$$;

-- Findings per day and per SWC identifier, for one user over the last p_days days.
create or replace function vulnerability_trend(p_user_id uuid, p_days integer default 14)
returns table (day date, swc_id text, findings integer)
language sql
stable
security definer
set search_path = public
as $$
  select (r.created_at at time zone 'UTC')::date as day,
         coalesce(x->>'swcId', 'no SWC id') as swc_id,
         count(*)::integer as findings
  from contract_scan_reports r,
       jsonb_array_elements(coalesce(r.analysis->'findings', '[]'::jsonb)) x
  where r.user_id = p_user_id
    and r.created_at >= now() - make_interval(days => greatest(p_days, 1))
  group by 1, 2
  order by 1 desc, 3 desc;
$$;

-- Row-level security: these tables are reachable only through the service role on the server.
alter table app_users enable row level security;
alter table app_sessions enable row level security;
alter table chat_conversations enable row level security;
alter table chat_messages enable row level security;
alter table saved_versions enable row level security;
alter table contract_scan_reports enable row level security;
alter table correction_reports enable row level security;
alter table correction_modifications enable row level security;
alter table contract_versions enable row level security;
alter table kb_records enable row level security;
alter table kb_chunks enable row level security;
alter table rate_limits enable row level security;

-- Stored procedures are callable only by the server's service role. The anon and
-- authenticated roles exist on Supabase but not on a bare PostgreSQL, so each
-- revoke runs only where its role exists.
do $$
declare
  r text;
  f text;
begin
  foreach f in array array[
    'rate_limit_hit(text, integer, integer)',
    'vulnerability_stats(uuid, integer)',
    'vulnerability_trend(uuid, integer)',
    'match_vulnerabilities(vector, float, integer)'
  ] loop
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke execute on function %s from %I', f, r);
      end if;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Account security: email verification and password reset.
-- One-time tokens are stored as SHA-256 hashes.
-- ---------------------------------------------------------------------------
alter table app_users add column if not exists email_verified_at timestamptz;

create table if not exists auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  purpose text not null check (purpose in ('verify_email', 'reset_password')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists auth_tokens_user_idx on auth_tokens (user_id, purpose);
alter table auth_tokens enable row level security;

-- Two-factor sign-in was removed. These statements clean up databases where an
-- earlier version of the schema created it.
drop table if exists recovery_codes;
alter table app_users drop column if exists totp_secret_sealed;
alter table app_users drop column if exists totp_enabled_at;
alter table app_users drop column if exists totp_last_step;

-- ---------------------------------------------------------------------------
-- Sign-In with Ethereum (EIP-4361). A wallet can sign in with no email or password,
-- so those columns become optional. A nonce is single-use, expires quickly, and is
-- bound to the wallet address that asked for it.
-- ---------------------------------------------------------------------------
alter table app_users alter column email drop not null;
alter table app_users alter column password_hash drop not null;
alter table app_users add column if not exists wallet_address text unique;

create table if not exists wallet_nonces (
  nonce text primary key,
  wallet_address text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table wallet_nonces enable row level security;
