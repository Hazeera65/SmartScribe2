/**
 * Validates the knowledge-base dataset and prints statistics.
 *
 *   npm run validate:kb    exits 1 if any record is invalid
 *   npm run kb:stats       same checks, plus the breakdown tables
 */
import { loadDataset } from "./kb/load";

const showStats = process.argv.includes("--stats") || process.env.npm_lifecycle_event === "kb:stats";
const data = loadDataset();

function tally(values: Array<string | null>): Array<[string, number]> {
  const map = new Map<string, number>();
  for (const v of values) map.set(v ?? "(none)", (map.get(v ?? "(none)") ?? 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

console.log(`Dataset: ${data.path}`);
console.log(`Valid records: ${data.records.length}`);
console.log(`Schema or reference problems: ${data.problems.length}`);
for (const p of data.problems) console.log(`  - [${p.recordId}] ${p.message}`);
console.log(`Duplicates removed: ${data.duplicates.length}`);
for (const d of data.duplicates) console.log(`  - ${d.dropped} duplicates ${d.kept}: ${d.reason}`);

if (showStats) {
  const r = data.records;
  const section = (title: string, rows: Array<[string, number]>) => {
    console.log(`\n${title}`);
    for (const [k, v] of rows) console.log(`  ${String(v).padStart(4)}  ${k}`);
  };
  section("By severity", tally(r.map((x) => x.severity)));
  section("By detection status (what the current analyzer can see)", tally(r.map((x) => x.detection)));
  section("By verification status", tally(r.map((x) => x.verification.status)));
  section("By SWC identifier", tally(r.map((x) => x.swcId)));
  section("By category", tally(r.map((x) => x.category)));
  section("Records with a compiler range", tally(r.map((x) => (x.compilerRange ? "yes" : "no"))));
  console.log(
    "\nNote: 'unverified' means the record was written without fetching and comparing its source page in this build."
  );
}

process.exit(data.problems.length > 0 ? 1 : 0);
