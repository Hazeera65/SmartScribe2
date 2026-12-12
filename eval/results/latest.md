# SmartScribe Evaluation Results

Run: 2026-08-10T08:35:54.311Z

| Engine | TP | FP | FN | Errors | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|
| Static only (Solhint + AST detectors, no AI) | 7 | 0 | 0 | 0 | 1.00 | 1.00 | 1.00 |
| Solhint only (conventional linter) | 1 | 9 | 6 | 0 | 0.10 | 0.14 | 0.12 |

## How to read these numbers

**This is an internal regression benchmark, not an independent validation.**
The AST detectors were written against these same vulnerability categories,
so a high score on this corpus is partly overfitting by construction. It
demonstrates the detectors do what they claim and guards against regressions;
it does NOT establish real-world detection rates. For a defensible external
result, run the same harness against an independent labeled corpus such as
SmartBugs-curated or SolidiFI and report those numbers instead.

Matching is SWC-ID-or-keyword against each finding's title/explanation/evidence.
A finding that matches no label counts as a false positive — on this small
hand-labeled corpus that penalizes genuine-but-unlabeled discoveries, so FP
here means 'unlabeled', not necessarily 'wrong'.