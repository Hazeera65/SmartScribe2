# ContractWard API

All endpoints are JSON over HTTP. Errors use one shape:
`{ "error": "<message>", "code": "<code>" }`. Common codes: `invalid_request` (400),
`payload_too_large` (413), `rate_limited` (429), `provider_unconfigured` (503),
`provider_failed` (502). Rate-limit headers are returned on every response.

Rate limits are per client IP. When Supabase is configured, the counter is shared by every server
instance (SQL function `rate_limit_hit`). If the shared store is unavailable, the limit falls back to
the current process, so requests are still limited.

## Accounts

- `POST /api/auth/register` `{ email, password }`: creates an account and signs in (sets the session cookie).
- `POST /api/auth/login` `{ email, password }`: signs in. Wrong credentials return 401 with a generic message.
- `POST /api/auth/logout`: ends the session.
- `GET /api/auth/me`: `{ accounts, user }`. `user` is null when signed out.
- `DELETE /api/auth/account` `{ password }`: deletes the account and everything it owns.

Accounts need the database. Without it these return 503 `provider_unconfigured`.

## Wallet sign-in (Sign-In with Ethereum, EIP-4361)

1. `POST /api/auth/siwe/challenge` `{ address, chainId }`: returns the message to sign. The nonce
   expires in five minutes and works once. The chain must be in `SIWE_CHAIN_IDS`.
2. The wallet signs the message with `personal_sign`. No gas is paid and no funds move.
3. `POST /api/auth/siwe/verify` `{ message, signature }`: checks the domain, origin, chain, time window and
   signature, consumes the nonce, then signs the wallet in. A wallet with no account gets one (no email or password).
4. `POST /api/auth/siwe/link` (signed in): links the wallet to the current account. A wallet already linked
   to another account is refused.

`GET /api/auth/me` returns the linked `wallet` address when there is one.

## On-chain owner check

`POST /api/chain/owner` `{ contract, chainId }` reads `owner()` through the RPC endpoint configured
as `RPC_URL_<chainId>`. It returns the owner, a reason if none could be read, and
`signedInWalletIsOwner` when the caller is signed in with a linked wallet. Read-only: nothing is signed or sent.
Returns 503 `provider_unconfigured` when no RPC endpoint is set for the chain.

## POST /api/analyze

Runs the full analysis pipeline: compile, AST, Solhint, detectors, retrieval, and the AI
reasoning step when a provider is configured.

Imports: `import "@openzeppelin/…";` is resolved from the installed package. Other imports are
reported as compile errors.

Multi-file: send `sources` (an object of path to Solidity text, up to 50 files) with `sourceCode` as the
entry file, and optionally `entryFile`. The response includes `sources` and `entryFile`.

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

Persistence: a signed-in user's run is saved before the response is sent, to
`correction_reports` (hashes, comparison counts, decision) and `correction_modifications` (each proposed
change, in order). The response includes `id` (the database id) and `persisted`. Source copies are
stored in `contract_versions` only when the server is started with `SAVE_SOURCE_VERSIONS=true`.

Returns `503 provider_unconfigured` when no AI provider is configured, and `502 provider_failed`
when the model reply is not a usable fix.

## Chat history (signed in)

- `GET /api/chat-history?contractHash=…` returns the stored conversation for one contract.
- `PUT /api/chat-history` `{ contractHash, messages }` replaces it (at most 50 messages).
- `DELETE /api/chat-history?contractHash=…` clears it.

## Saved versions (signed in)

- `GET /api/versions` lists the user's saved versions.
- `POST /api/versions` `{ name, sourceCode, correctionId? }` saves a version (201 with its id).
- `GET /api/versions/{id}` returns one version, including its source.
- `DELETE /api/versions/{id}` deletes it.

## POST /api/corrections/{id}/decision

Records the user's decision for a saved correction run. Body: `{ "decision": "accepted" | "rejected" }`.
An unknown id is refused with an `invalid_request` error. Requires Supabase.

## GET /api/corrections

The signed-in user's recent correction runs (up to 20), each with its decision, comparison counts, and the list of proposed
modifications in order. Returns `{ "configured": false }` without Supabase.

## POST /api/chat

Chat about the contract. Body: `{ "messages": [{ "role": "user"|"assistant", "content": "…" }],
"contractContext": { "sourceCode", "analysis", "summary", "correction" } }`. The context fields are
optional. They are sent to the model as data.

## GET /api/dashboard (signed in)

Returns 401 `unauthorized` without a session. Figures for the signed-in user only:
trend per day and SWC identifier over 14 days (`trend`), saved versions (`versions`), and saved analysis and correction counts, the overall-risk distribution over
the most recent 5,000 analyses, the 10 most recent analyses, counts of findings by SWC identifier over
the most recent 500 analyses (`vulnerabilities`), and the 10 most recent correction runs (`corrections`).
Returns `{ "configured": false }` when Supabase is not configured. No figures are estimated.

## GET /api/health

Reports which services are configured and reachable.
