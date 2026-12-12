# SmartScribe

AI-assisted Solidity smart contract security analyzer. Combines deterministic
static analysis, AST-based vulnerability detectors, retrieval-augmented
generation over a knowledge base of known vulnerabilities, and LLM reasoning
into one hybrid audit pipeline — built to be benchmarked against each
technique alone, not just trusted.


## ContractWard V2: what this build adds

This build extends the hybrid analyzer with three features, all built on the
same analysis pipeline. Each is described below, along with what it does and
does not establish.

**1. Contract summary and role/permission matrix** (`lib/summary/`,
`POST /api/summary`). The structure of the contract is read from the compiled
AST: functions, state variables, events, modifiers, inheritance, Ether and token
transfers, external calls, and upgradeability indicators. Permissions come from
evidence in the code. An access check is recognized only when it compares
`msg.sender` for equality, calls `hasRole`, or indexes a `mapping(address => bool)`.
OpenZeppelin `onlyOwner` and `onlyRole` are resolved by their documented meaning.
A check that cannot be resolved is shown as **Unknown**, never guessed. The LLM,
when configured, rewrites prose only and cannot change the matrix. Without an AI
key, the deterministic summary is still returned.

**2. AI-assisted secure fix with automatic reanalysis** (`lib/correction/`,
`POST /api/correct`). The pipeline analyzes the original, asks the model for a
complete corrected file, and validates the reply with a strict Zod schema. It
then recompiles both versions to check that the public interface and storage
layout are preserved. Undeclared breaking changes are flagged for review. The
corrected code goes through the same `hybridAnalyze` pipeline, and statuses are
assigned from those results: **resolved**, **remaining**, **newly introduced**,
or **inconclusive**. A finding that came only from the LLM is inconclusive, not
resolved. The original source is never modified; the user must accept a
correction explicitly.

**3. Knowledge base** (`lib/kb/`, `scripts/data/kb/records.json`). Records are
validated against a schema, de-duplicated, split into four retrieval chunks
(overview, exploit, vulnerable code, remediation), and embedded. Retrieval
drops precedents whose affected compiler range excludes the contract's pragma,
so a pre-0.8 overflow record is not shown for a `^0.8.20` contract.

### Commands

```bash
npm run validate:kb   # schema and reference checks; exits 1 on any problem
npm run kb:stats      # the same checks, plus breakdowns by severity and status
npm run seed:kb       # needs Supabase and an embedding provider; see below
```

### Setup for the knowledge base

1. Run `supabase/schema.sql` in your Supabase project. It is idempotent. It
   creates `kb_records`, `kb_chunks`, `correction_reports`, and the
   `match_vulnerabilities` RPC. It does not drop the v1 table
   `contract_vulnerabilities`; drop that yourself after re-seeding.
2. Set the Supabase variables and one embedding provider in `.env`.
3. Run `npm run validate:kb`, then `npm run seed:kb`. Failed records are written
   to `scripts/output/kb-seed-failures.json`. A record is written only if all of
   its chunks embed.

### Honest status

**Knowledge base: 26 records.** This is short of the 100–200 target. Every record is marked with what was actually checked, and no field is filled from a guess.
- **Verification status, per record:**
  - **3 verified:** SWC-107, SWC-120, SWC-121. The registry page was read, and the name, CWE mapping, and remediation were compared. Verification found one real error, now corrected: SWC-121 maps to CWE-347, not CWE-294.
  - **22 partially verified:** the title and CWE were read from the SWC registry index, and in the case of SWC-114 the registry page itself. The description and remediation were not compared. Verification corrected several CWE fields that I had left blank or wrong, including SWC-101, which maps to CWE-682, not CWE-190.
  - **1 unverified:** SWC-119. Its row label was lost in the retrieved text, so the CWE can't be assigned without guessing.
  - Two records disagree with a third-party database. SWC-105 uses CWE-284 per the registry index, while a third-party database says CWE-862. The record notes the disagreement.
- **The SWC registry is not maintained.** Its pages say the content "is no longer
  actively maintained" and "has not been updated since 2020". The CWE-330 entry used by
  SWC-120 is marked **discouraged** for mapping real vulnerabilities.
- **Coverage:** 7 records map to existing AST detectors. 19 need human review or a
  tool this analyzer doesn't have. The taxonomy in the brief (oracle manipulation,
  flash loans, proxy initialization, ERC-20 accounting, and others) is not covered yet.

**Retrieval evaluation** (`eval/results/`). Labels come from `eval/ground-truth.json`,
the contracts the detectors were developed on, so this is not an independent benchmark.
The embedder was an offline lexical stand-in, not a semantic model:
- Ranking only (threshold 0): the labelled record ranks first on all 6 labelled
  contracts (MRR 1.00). Mean P@5 is 0.20, because each query returns five records.
- At the production threshold (0.72), the stand-in clears it for few queries
  (MRR 0.33). That threshold was calibrated for a semantic model, not this one.

**Live testing (local).** A real PostgreSQL + pgvector database, served through
PostgREST, has been exercised with the real seeder and the built server. Results are in
`scripts/harness/`. Seeding is idempotent, a wrong embedding width stops the run before
any write, the match function returns hand-verified similarities, and the HTTP routes
return the expected status codes. Live calls to Supabase Cloud, Gemini, and Etherscan
were **not** made, because this environment cannot reach them. The scripts in
`scripts/harness/` run the same checks against your own keys.

- **Summary and correction are limited to what compiles.** Contracts with unresolved
  `import` statements must be flattened first. Multi-contract files are summarized for
  the last concrete contract. Each summary's Limitations section says so.
- **Not a security audit.** Corrections and summaries are suggestions. Review, test, and
  independently audit before deployment.

## Why hybrid

Pure LLM analysis hallucinates vulnerabilities that aren't in the code. Pure
linting is fast and deterministic but shallow. Neither is sufficient alone,
and this is measurable rather than rhetorical:

> **Solhint's `reentrancy` rule only tracks `.send()` and `.transfer()`.** A
> textbook checks-effects-interactions violation written with
> `.call{value: x}("")` — the dominant pattern since the 2019 gas repricing
> made `.transfer`'s 2300-gas stipend unsafe — is reported as completely
> clean. On `eval/contracts/reentrancy.sol`, Solhint finds zero security
> issues and two gas nits.

SmartScribe closes that gap with its own AST detectors, then uses the LLM as
an **orchestrator** over the combined evidence rather than as the detector of
record. The model's output is merged *over* the deterministic findings, so it
can enrich an explanation but cannot silently delete a proven bug.

## Measured results

From `npm run eval` on the 7-contract labeled corpus in `eval/`:

| Engine | TP | FP | FN | Precision | Recall | F1 |
|---|---|---|---|---|---|---|
| Static only (Solhint + AST detectors) | 7 | 0 | 0 | 1.00 | 1.00 | 1.00 |
| Solhint only (conventional linter) | 1 | 9 | 6 | 0.10 | 0.14 | 0.12 |

Solhint also produces 4 false positives on the clean control contract.

**Read this honestly.** This is an internal regression benchmark, not
independent validation. The detectors were written against these same
vulnerability categories, so a 1.00 is overfitting by construction. It proves
the detectors do what they claim and guards against regressions; it does
**not** establish real-world detection rates. For a defensible external
result, point the same harness at an independent labeled corpus
([SmartBugs-curated](https://github.com/smartbugs/smartbugs-curated) or
SolidiFI) and report those numbers. The AI arms (`hybrid`, `llm-only`) need
any one AI provider key and are skipped without one; the JSON output records
which provider and model produced each run, since a benchmark number is not
reproducible without it.

## Architecture

```
                    ┌────────────────────────────┐
                    │  User: contract address     │
                    │      or pasted source       │
                    └──────────────┬──────────────┘
                                   ▼
                    ┌────────────────────────────┐
                    │   Next.js 16 + TypeScript   │
                    │  /analyze  /chat  (App Router) │
                    └──────────────┬──────────────┘
                                   ▼
                    ┌────────────────────────────┐
                    │  API routes + hardening      │
                    │  zod · rate limit · /health  │
                    └──────────────┬──────────────┘
                                   ▼
        ┌──────────────────────────────────────────────┐
        │           HYBRID ANALYSIS ENGINE               │
        │              (lib/engines.ts)                  │
        └───┬──────────────┬──────────────┬──────────────┘
            ▼              ▼              ▼
    ┌──────────────┐┌──────────────┐┌──────────────┐
    │   SOLHINT     ││ solc-js AST   ││  EMBEDDING    │
    │ lint rules    ││ + 7 SECURITY  ││  pinned       │
    │               ││   DETECTORS   ││  provider     │
    └───────┬───────┘└──────┬────────┘└──────┬────────┘
            │               │                ▼
            │               │    ┌────────────────────────┐
            │               │    │  Supabase + pgvector    │
            │               │    │  known vulnerabilities  │
            │               │    │  top-K similarity       │
            │               │    └───────────┬─────────────┘
            └───────────────┴────────────────┘
                            ▼
              ┌──────────────────────────────┐
              │  Evidence package: code +     │
              │  lint + PROVEN detector       │
              │  findings + AST + precedents  │
              └──────────────┬────────────────┘
                             ▼
              ┌──────────────────────────────┐
              │  LLM reasoning (JSON) via the │
              │  provider waterfall:          │
              │  gemini → openrouter → groq … │
              └──────────────┬────────────────┘
                             ▼
              ┌──────────────────────────────┐
              │  merge: detector findings are │
              │  authoritative; model adds     │
              │  prose, gas tips, context      │
              └──────────────────────────────┘
```

### Detectors

`lib/detectors.ts` runs against the compiled AST — not regex over source, so
comments and string literals can't produce phantom matches. Each finding
carries a real line number and the exact source span as proof.

| SWC | Detector |
|---|---|
| SWC-107 | Reentrancy — state written after a value-bearing external call |
| SWC-104 | Unchecked low-level call return value |
| SWC-115 | Authorization via `tx.origin` |
| SWC-112 | `delegatecall` to a caller-supplied address |
| SWC-106 | Unprotected `selfdestruct` |
| SWC-105 | Unprotected withdrawal of the full balance |
| SWC-101 | State arithmetic inside an `unchecked` block |

Each has negative test cases: an owner-gated `selfdestruct`, a checked call, a
fixed `immutable` delegatecall target, and a per-caller `withdraw()` bounded
by the caller's own ledger all correctly produce **no** finding.

### AI providers — bring any key

SmartScribe is not tied to one vendor. Set **any one** of these and AI
reasoning works; set several and it runs a **waterfall** — the first provider
answers, and if it fails (rate limit, outage, bad key) the next takes over
automatically, mid-request.

| Provider | Env var | Chat | Embeddings |
|---|---|---|---|
| Google Gemini | `GEMINI_API_KEY` | ✅ | ✅ 768 dims |
| OpenRouter | `OPENROUTER_API_KEY` | ✅ | ❌ none |
| Groq | `GROQ_API_KEY` | ✅ | ❌ none |
| NVIDIA NIM | `NVIDIA_API_KEY` | ✅ | ✅ 1024 dims |
| OpenAI | `OPENAI_API_KEY` | ✅ | ✅ 1536 dims |
| Anything OpenAI-compatible | `CUSTOM_AI_API_KEY` + `CUSTOM_AI_BASE_URL` | ✅ | optional |

OpenRouter has a first-class configuration and defaults to
`meta-llama/llama-3.1-8b-instruct`; override it with `OPENROUTER_MODEL`.
The custom endpoint remains available for Together, Fireworks, DeepSeek,
Anyscale, a local vLLM or Ollama server — anything speaking
`/chat/completions` works with **no code change**.

```bash
# Prefer OpenRouter, fall back to Gemini, then Groq
AI_PROVIDER_ORDER=openrouter,gemini,groq
```

Providers you leave out of `AI_PROVIDER_ORDER` are appended rather than
disabled, so the setting can never silently drop a key you configured. Each
response records which provider actually answered (`meta.aiProvider`,
`meta.aiModel`) and which ones it fell through (`meta.aiFallbackFrom`) — a
silent fallback changes which model wrote the reasoning, and that shouldn't be
invisible in a security report.

> **Embeddings do not participate in the waterfall.** A pgvector column is
> fixed-width and every model embeds into its own geometry, so falling back
> would query a different vector space than the one that seeded the knowledge
> base — returning valid-looking but meaningless neighbours. One provider owns
> the index; pin it with `EMBEDDING_PROVIDER`. Changing it means updating
> `vector(N)` in `supabase/schema.sql` and re-seeding. The seed script and the
> retrieval path both detect a width mismatch and say exactly that.

### Graceful degradation

The deterministic layer has no external dependencies. With **no API keys at
all**, `POST /api/analyze` still returns real findings from Solhint and the
AST detectors; the UI shows a banner saying the AI pass was skipped. Supabase
unlocks RAG, `ETHERSCAN_API_KEY` unlocks analyze-by-address, and
`GET /api/health` reports exactly which capabilities are live and in what
order the providers will be tried.

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS |
| Backend | Next.js route handlers (Node runtime) |
| Static analysis | [Solhint](https://protofire.github.io/solhint/) |
| Structural analysis | [solc-js](https://github.com/ethereum/solc-js) AST + custom detectors |
| Vector knowledge base | Supabase Postgres + [pgvector](https://github.com/pgvector/pgvector) |
| AI providers | Gemini, Groq, NVIDIA NIM, OpenAI, or any OpenAI-compatible endpoint (waterfall fallback) |
| Contract fetching | Etherscan V2 unified API |
| Validation | zod |
| Testing | Vitest (148 tests) |

Everything runs in TypeScript — no Python, no Docker, no separate services.

## Getting started

```bash
npm install
cp .env.example .env.local
npm run dev            # http://localhost:3000
```

It works immediately with no keys (deterministic analysis only). Add keys to
unlock the rest:

### AI provider — reasoning, embeddings, chat

Set at least one. See the provider table above for all options and
`.env.example` for every tunable (model overrides, base URLs, waterfall order).

```bash
GEMINI_API_KEY=...     # aistudio.google.com/apikey
GROQ_API_KEY=...       # console.groq.com/keys        (chat only, very fast)
NVIDIA_API_KEY=...     # build.nvidia.com
OPENAI_API_KEY=...     # platform.openai.com/api-keys
```

### Supabase — RAG knowledge base

1. Create a free project at [supabase.com](https://supabase.com).
2. Run `supabase/schema.sql` in the SQL Editor (enables `pgvector`, creates
   `contract_vulnerabilities` and the `match_vulnerabilities` RPC).
3. Set `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
4. Seed it: `npm run seed:kb`

   The vector width must match your embedding provider — 768 (Gemini,
   default), 1024 (NVIDIA), 1536 (OpenAI). The seed script prints the active
   provider and its width before writing, and aborts with the exact fix if the
   table doesn't match.

   This embeds `scripts/data/swc-vulnerabilities.json` (12 classic SWC
   entries). Swap in a larger dataset — Hugging Face
   `darkknight25/Smart_Contract_Vulnerability_Dataset`, `smartbugs-curated`,
   or the SWC registry — by pointing `DATASET_PATH` at a JSON array of the
   same shape.

### Etherscan — analyze by address

Get a key at [etherscan.io/myapikey](https://etherscan.io/myapikey), set
`ETHERSCAN_API_KEY`. Supported chains: Ethereum, Optimism, BNB, Polygon,
Base, Arbitrum, Avalanche, Sepolia.

## Scripts

```bash
npm run dev              # dev server
npm run build            # production build
npm run lint             # ESLint 9 (flat config)
npm run typecheck        # tsc --noEmit
npm test                 # vitest (148 tests)
npm run test:coverage    # coverage report
npm run verify           # lint + typecheck + test + build
npm run seed:kb          # embed + upload the vulnerability dataset
npm run eval             # benchmark all engines
npm run eval -- --offline  # deterministic arms only, no API calls
```

## API

| Route | Method | Purpose | Rate limit |
|---|---|---|---|
| `/api/analyze` | POST | Full hybrid analysis | 10/min |
| `/api/fetch-contract` | POST | Verified source by address | 20/min |
| `/api/chat` | POST | Contract-grounded chat | 30/min |
| `/api/health` | GET | Provider/capability status | — |

Errors use a uniform envelope so clients branch on a stable code, not prose:

```json
{ "error": "GEMINI_API_KEY is not set.", "code": "provider_unconfigured" }
```

Codes: `invalid_request` (400), `payload_too_large` (413), `rate_limited`
(429), `internal` (500), `provider_failed` / `upstream_failed` (502),
`provider_unconfigured` (503), `timeout` (504).

> **Rate limiting is per-process.** On a single instance it's a real limit; on
> horizontally-scaled serverless the effective limit is `limit × instances`.
> It raises the cost of hammering the AI endpoints but is not a security
> boundary. Swap `hit()` in `lib/api/rate-limit.ts` for Redis/Upstash when
> running more than one instance — every caller goes through that one function.

## Project structure

```
app/
  page.tsx  analyze/  chat/       pages
  error.tsx  not-found.tsx         App Router error states
  api/analyze|chat|fetch-contract|health/route.ts
lib/
  ai/                 provider registry + waterfall (gemini · openai-compatible)
  engines.ts          hybrid / static-only / solhint-only / llm-only arms
  detectors.ts        7 AST-based SWC detectors
  ast-parser.ts       solc-js compile + structural summary
  source-map.ts       UTF-8 byte offset -> line number
  solhint-analysis.ts rag.ts  gemini.ts  etherscan.ts
  prompts.ts          grounded system prompts
  eval-scoring.ts     precision/recall/F1 (unit tested)
  severity.ts  json-utils.ts  supabase.ts
  api/                validation (zod) · rate-limit · respond
components/           ContractInput · AnalysisResults · SeverityBadge · Skeleton · ErrorBoundary
__tests__/            148 tests
eval/                 labeled contracts + ground truth + results
supabase/schema.sql   pgvector schema + match RPC
scripts/              seed-knowledge-base.ts · evaluate.ts
```

## Disclaimer

SmartScribe is an AI-assisted co-pilot for smart contract review, **not** a
substitute for a professional audit or formal verification. Published
benchmarks put best-in-class LLM agents in the mid-40% range on held-out
vulnerability detection, with substantial false-positive rates on complex DeFi
protocols. Treat its output as a fast first pass that a human reviewer then
verifies.

## License

MIT — see [LICENSE](LICENSE).
