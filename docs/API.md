# ContractWard API

All endpoints are JSON over HTTP. Errors use one shape:
`{ "error": "<message>", "code": "<code>" }`. Common codes: `invalid_request` (400),
`payload_too_large` (413), `rate_limited` (429), `provider_unconfigured` (503),
`provider_failed` (502). Rate-limit headers are returned on every response.

Rate limits are per client IP. When Supabase is configured, the counter is shared by every server
instance (SQL function `rate_limit_hit`). If the shared store is unavailable, the limit falls back to
the current process, so requests are still limited.

## POST /api/analyze

Runs the full analysis pipeline: compile, AST, Solhint, detectors, retrieval, and the AI
reasoning step when a provider is configured.

Imports: `import "@openzeppelin/…";` is resolved from the installed package. Other imports are
reported as compile errors.

Request, one of:
- `{ "sourceCode": "<Solidity source>" }`
- `{ "address": "0x…", "chainId": 1 }` (fetches the verified source from Etherscan; needs `ETHERSCAN_API_KEY`)

Response: the analysis result, plus `sourceCode` (the resolved source, so the summary and
correction features work for addresses too). The analysis is saved to `contract_scan_reports`
when Supabase is configured.

## POST /api/fetch-contract

Returns the verified source for an address without analyzing it. Body: `{ "address": "0x…", "chainId": 1 }`.

## POST /api/summary

Contract summary and role/permission matrix, derived from the compiled AST.

Body: `{ "sourceCode": "…", "narrative": true | false }`. With `narrative` true and an AI provider
configured, an LLM rewrites the prose only. The permission matrix is never changed by the LLM.
The response always includes `narrative.source` (`deterministic` or `ai`) and a `fallbackReason`
when the AI narrative was not used.

## POST /api/correct

Secure fix: generates a corrected file, checks the public interface and storage layout, reanalyzes
the corrected code through the same pipeline, and compares the two.

Body: `{ "sourceCode": "…" }`. Response: a correction report (corrected source, proposal,
preservation check, both analyses, and comparison statuses: `resolved`, `remaining`,
`newly-introduced`, `inconclusive`).

Nothing is deployed. The original source is never changed by this endpoint.

Persistence: when Supabase is configured, the run is saved before the response is sent, to
`correction_reports` (hashes, comparison counts, decision) and `correction_modifications` (each proposed
change, in order). The response includes `id` (the database id) and `persisted`. Source copies are
stored in `contract_versions` only when the server is started with `SAVE_SOURCE_VERSIONS=true`.

Returns `503 provider_unconfigured` when no AI provider is configured, and `502 provider_failed`
when the model reply is not a usable fix.

## POST /api/corrections/{id}/decision

Records the user's decision for a saved correction run. Body: `{ "decision": "accepted" | "rejected" }`.
An unknown id is refused with an `invalid_request` error. Requires Supabase.

## GET /api/corrections

Recent correction runs (up to 20), each with its decision, comparison counts, and the list of proposed
modifications in order. Returns `{ "configured": false }` without Supabase.

## POST /api/chat

Chat about the contract. Body: `{ "messages": [{ "role": "user"|"assistant", "content": "…" }],
"contractContext": { "sourceCode", "analysis", "summary", "correction" } }`. The context fields are
optional. They are sent to the model as data.

## GET /api/dashboard

Figures from the database: saved analysis and correction counts, the overall-risk distribution over
the most recent 5,000 analyses, the 10 most recent analyses, counts of findings by SWC identifier over
the most recent 500 analyses (`vulnerabilities`), and the 10 most recent correction runs (`corrections`).
Returns `{ "configured": false }` when Supabase is not configured. No figures are estimated.

## GET /api/health

Reports which services are configured and reachable.
