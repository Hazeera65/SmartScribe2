# Detector evaluation on the labelled corpus

Files: 24 (24 compiled). Run: 2026-12-12T01:31:35.208Z.

The corpus was written for this project: one positive and one negative case per detector. These figures describe performance on those designed cases only, not on contracts written by others, and they are not an independent benchmark.

| SWC | TP | FP | FN | TN | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|
| SWC-101 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-104 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-105 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-106 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-107 | 1 | 2 | 0 | 21 | 33% | 100% | 50% |
| SWC-112 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-113 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-114 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-115 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-116 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-120 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |
| SWC-128 | 1 | 0 | 0 | 23 | 100% | 100% | 100% |

Overall (micro): precision 86%, recall 100%, F1 92%.

## Files that did not match their labels
- swc104-pos-1.sol: expected SWC-104, predicted SWC-107, SWC-104
- swc104-neg-1.sol: expected none, predicted SWC-107

## Files that did not compile
None.
