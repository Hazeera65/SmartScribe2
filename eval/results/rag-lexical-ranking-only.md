# Retrieval evaluation (knowledge base)

Embedder: lexical-hash-768 (offline stand-in, not semantic). Similarity threshold 0. k=5.
P@5 for a contract with no labelled record is 0 by convention, and it is still counted in the mean.

> Labels come from eval/ground-truth.json, the contracts the detectors were developed on. This is not an independent benchmark. The embedder is listed above. A lexical stand-in does not measure semantic retrieval.

| Contract | Relevant record(s) | Retrieved (top 5) | P@5 | R@5 | RR |
|---|---|---|---|---|---|
| access-control.sol | kb-swc-105-unprotected-withdrawal | kb-swc-105-unprotected-withdrawal, kb-swc-115-tx-origin, kb-swc-116-block-timestamp, kb-swc-106-unprotected-selfdestruct, kb-swc-132-unexpected-ether-balance | 0.20 | 1.00 | 1.00 |
| delegatecall.sol | kb-swc-112-delegatecall-untrusted | kb-swc-112-delegatecall-untrusted, kb-swc-105-unprotected-withdrawal, kb-swc-119-shadowing-state-variables, kb-swc-136-unencrypted-private-data, kb-swc-115-tx-origin | 0.20 | 1.00 | 1.00 |
| integer-overflow.sol | kb-swc-101-unchecked-arithmetic | kb-swc-101-unchecked-arithmetic, kb-swc-107-reentrancy, kb-swc-115-tx-origin, kb-swc-121-signature-replay, kb-swc-104-unchecked-call | 0.20 | 1.00 | 1.00 |
| reentrancy.sol | kb-swc-107-reentrancy | kb-swc-107-reentrancy, kb-swc-101-unchecked-arithmetic, kb-swc-121-signature-replay, kb-swc-115-tx-origin, kb-swc-113-dos-failed-call | 0.20 | 1.00 | 1.00 |
| tx-origin-auth.sol | kb-swc-115-tx-origin | kb-swc-115-tx-origin, kb-swc-105-unprotected-withdrawal, kb-swc-107-reentrancy, kb-swc-121-signature-replay, kb-swc-119-shadowing-state-variables | 0.20 | 1.00 | 1.00 |
| unchecked-call.sol | kb-swc-104-unchecked-call, kb-swc-107-reentrancy | kb-swc-104-unchecked-call, kb-swc-115-tx-origin, kb-swc-101-unchecked-arithmetic, kb-swc-113-dos-failed-call, kb-swc-107-reentrancy | 0.40 | 1.00 | 1.00 |
| safe-vault.sol | (none) | kb-swc-107-reentrancy, kb-swc-115-tx-origin, kb-swc-105-unprotected-withdrawal, kb-swc-101-unchecked-arithmetic, kb-swc-113-dos-failed-call | 0.00 | n/a | 0.00 |

Mean P@5 over all 7 contracts: 0.200
Mean R@5 over 6 labelled contracts: 1.000
MRR over 6 labelled contracts: 1.000
Duplicate record ids returned: 0
Records removed by compiler-version filtering: 15
