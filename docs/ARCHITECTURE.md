# ContractWard architecture

## Overview

ContractWard is a Next.js application (App Router, TypeScript). Its analysis core is
a set of pure modules under `lib/`. Route handlers in `app/api/` are thin adapters
that validate input, apply rate limits, call the core, and map errors to HTTP codes.

```
 Browser (app/analyze, app/chat, app/dashboard)
        │  JSON over HTTP
        ▼
 app/api/*  ── validate (Zod) ── rate limit ── size limit ── error mapping
        │
        ▼
 lib/engines.ts  hybridAnalyze / staticOnlyAnalyze
   ├─ lib/ast-parser.ts      solc-js compile → AST
   ├─ lib/detectors.ts       AST detectors (SWC-107, 104, 115, 112, 106, 105, 101)
   ├─ lib/solhint-analysis.ts Solhint rules
   ├─ lib/rag.ts             retrieval (embeddings → Supabase pgvector)
   └─ lib/ai/                LLM provider waterfall (Gemini, Groq, NVIDIA, OpenAI, custom)
 lib/summary/                AST facts → permission matrix → plain-English summary
 lib/correction/             generate fix → preservation check → reanalyze → compare
 lib/kb/                     knowledge-base schema, chunking, versions, metrics
 lib/supabase.ts             persistence (scan reports, corrections, opt-in versions, dashboard)
```

## Analysis pipeline

1. Input: pasted or uploaded source, or an address fetched from Etherscan (`lib/etherscan.ts`).
2. Compile with solc-js. A compile error stops the AST-based steps and is reported.
3. Build the AST summary and run the detectors. Each finding records its function name.
4. Run Solhint. Its status (`ok` or `failed`) is stored in the result, so a failure is not
   mistaken for "no warnings".
5. Retrieve knowledge-base precedents for the contract's compiler version.
6. If an AI provider is configured, send the facts and precedents to it. Otherwise the result
   is deterministic only, and the UI says so.
7. Merge AI findings with detector findings. Detector-confirmed findings are marked as such.

## Summary and permissions

`lib/summary/extract.ts` walks the AST of the main contract. Permissions are derived only from
access checks in the code: `msg.sender` equality, `hasRole`, bool role mappings, and OpenZeppelin
`onlyOwner` and `onlyRole`. A check that cannot be resolved becomes `unknown`. The optional LLM
narrative (`lib/summary/narrative.ts`) receives the facts as data and may only rewrite prose.

## Secure fix

`lib/correction/index.ts` runs five stages:

1. Analyze the original.
2. Ask the model for a complete corrected file (`generate.ts`). The reply must pass a strict Zod
   schema, and an unchanged file is rejected.
3. Recompile both versions and compare public functions, events, state variables and storage
   order (`preserve.ts`). Undeclared breaking changes are flagged.
4. Run the same analysis on the corrected file.
5. Compare the two (`compare.ts`). Detector findings are matched by SWC ID and function name.
   Solhint warnings are matched by rule and count. A status is `resolved` only when the analysis
   no longer reports the issue. LLM-only findings and results from a failed run are `inconclusive`.

The original source is never modified by the server. The client replaces its working copy only
when the user accepts the correction.

## Chatbot

`/api/chat` receives the messages and optional context: the source, the analysis, the summary,
and the slim correction payload. The system prompt marks all context as data and tells the model
to report a finding as resolved only when its comparison status says so.

## Persistence

| Table | Written by | Contents |
|---|---|---|
| `contract_scan_reports` | `/api/analyze` | Hash, metadata, full analysis |
| `correction_reports` | `/api/correct` | Hashes, provider, comparison counts |
| `contract_versions` | `/api/correct`, only if `SAVE_SOURCE_VERSIONS=true` | Source copies |
| `kb_records`, `kb_chunks` | `npm run seed:kb` | Knowledge base and embeddings |

Analysis writes are best-effort: a failed write is logged and does not block the response. A
correction run is saved before its response is sent, so the client receives the database id it
needs for a later decision; if the save fails, the response says `persisted: false`. The dashboard
reads these tables and reports "not configured" when Supabase is missing.

Chat history is not stored on the server. The browser keeps it in localStorage, keyed by a hash of
the contract source, and the user can clear it.

## Security controls

- Input validated with Zod on every route; size limits on source, chat context and uploads.
- Per-IP rate limits on every route. The counter is shared across instances through Postgres when
  Supabase is configured, and falls back to a per-process counter if the shared store fails.
- Service-role key used only on the server. Only `NEXT_PUBLIC_` variables reach the browser.
- No submitted code is executed. solc-js compiles it; nothing is deployed.
- Submitted source and retrieved text are passed to the model as labelled data.

Limitations of these controls: when Supabase is not configured the limiter is per process, and
there is no sandbox process around the compiler.

## Testing

- Unit and integration tests (`__tests__/`, Vitest): 232 tests on the real compiler and a
  controlled model double.
- Local live harness (`scripts/harness/`): real PostgreSQL with pgvector behind PostgREST,
  the real seeder, and the built server. Embeddings there come from an offline stand-in.
- Browser tests (`scripts/harness/browser/`): headless Chromium driving the built app.
- Evaluation (`scripts/bench/`, `eval/`): SmartBugs-Curated and labelled retrieval runs.

## Imports

`lib/imports.ts` resolves `import` statements for the compiler. Only packages on an allowlist are
read (currently `@openzeppelin/`), and only from `node_modules`. Path traversal, absolute paths and
other packages are refused with a message. OpenZeppelin 5 is a project dependency, and the Next
config includes its sources in the server bundle.

## Multi-file contracts

`lib/sources.ts` keeps each file separate. An Etherscan verification, or a standard-JSON bundle sent to
`/api/analyze` or `/api/summary`, is passed to the compiler as a set of sources. The entry file is the one
that defines the verified contract. The compiler resolves imports between the files. Base contracts in
other files contribute their modifiers and state variables to the permission matrix. Limits: at most 50
files and 1,000,000 characters in total; file names must be relative, end in `.sol`, and contain no `..`.

Secure fix works on one file at a time, because a corrected file has to compile against the others.

## Imports

`lib/imports.ts` resolves `import` statements that point to packages. Allowlisted packages:
`@openzeppelin/` (read directly from `node_modules`), `solmate/` and `forge-std/` (read from their `src/`
folders). Other packages must be flattened first.

## Detectors

Seven detectors from earlier, plus five added in this round:

| SWC | Trigger | Strength |
|---|---|---|
| 120 | `keccak256` over block values (timestamp, difficulty, prevrandao, blockhash) | Conservative |
| 116 | Exact `==`, `!=` or `%` on `block.timestamp` | Low severity |
| 113 | A loop that transfers Ether or calls a contract on each iteration | Conservative |
| 128 | A loop bounded by a storage array's length that writes storage or calls out | Conservative |
| 114 | A payout guarded by a hash comparison (possible solve-to-claim front-running) | Heuristic, labelled as such |

Each has a positive and a negative test. None fired on the seven evaluation contracts. Detector precision
and recall have not been measured on a labelled set.

## Accounts and data ownership

- Sign-up and sign-in use an email and a password (at least 10 characters). Passwords are stored as
  scrypt hashes. Sessions use a random token; only its SHA-256 hash is stored.
- The session cookie is HttpOnly and SameSite=Strict, Secure in production, and lasts 7 days.
- Sign-in is limited to 20 attempts per client address and 10 per email in 15 minutes, counted in the
  shared store.
- Write requests must be `application/json`, which browsers do not send cross-site without a preflight.
- Every saved row carries a user id: analyses, corrections, chat conversations, saved versions and
  statistics. Anonymous analyses are not stored. Each query filters on the signed-in user.
- Chat conversations are kept for 30 days after the last change, and at most 50 messages per contract.
- Saved versions are kept until the user deletes them. Deleting the account removes every row it owns.
- Row-level security is enabled on every table with no policies, and the stored procedures are
  revoked from the public roles. The server reaches the database with the service role only.

## Wallet sign-in and on-chain checks

`lib/siwe.ts` implements Sign-In with Ethereum. The server builds the message (domain, address, chain,
nonce, five-minute expiry) and verifies the wallet's signature with viem. A nonce is bound to the
address that requested it and is consumed atomically, so a message works once. The server never sees
a private key.

`lib/chain.ts` reads `owner()` from a contract through an RPC endpoint the operator configures per chain.
It is read-only. Tests run against a local JSON-RPC server that returns ABI-encoded answers, and the
end-to-end harness uses a mock node. Neither has been run against a live chain.

## Known limits

- Accounts have no password reset, no email verification and no second factor.
- Imports outside the three allowlisted packages are not resolved.
- Only Solidity 0.8.x compiles with the bundled compiler.
- The knowledge base has 26 records; 3 are fully verified.
- The Etherscan path has not been run against the live service in this environment.
- MetaMask has not been driven in a browser here (the extension is not available headless). The wallet API has been tested with real signatures.
- The on-chain owner check has not been run against a live RPC provider.
- Chat history in a browser that is not signed in stays in that browser only.
- Only the user's own decision is recorded. The server never applies a fix to the user's files or repositories.
- The compiler runs in the app process. There is no sandbox.
