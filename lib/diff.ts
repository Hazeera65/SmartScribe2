/**
 * Line-level diff (longest common subsequence) for the side-by-side view.
 * Quadratic in the number of lines, so very large inputs are reported as
 * too large instead of freezing the browser.
 */

export type DiffOp = { type: "equal" | "remove" | "add"; text: string };

export interface SideBySideRow {
  left: { n: number; text: string; changed: boolean } | null;
  right: { n: number; text: string; changed: boolean } | null;
}

export const MAX_DIFF_CELLS = 4_000_000;

export function diffLines(original: string, corrected: string): DiffOp[] | null {
  const a = original.split("\n");
  const b = corrected.split("\n");
  if (a.length * b.length > MAX_DIFF_CELLS) return null;

  const n = a.length;
  const m = b.length;
  // lcs[i][j] = LCS length of a[i..] and b[j..]
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: "equal", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ type: "remove", text: a[i] });
      i++;
    } else {
      ops.push({ type: "add", text: b[j] });
      j++;
    }
  }
  while (i < n) ops.push({ type: "remove", text: a[i++] });
  while (j < m) ops.push({ type: "add", text: b[j++] });
  return ops;
}

/** Pairs removals and additions into rows so the two columns line up. */
export function toSideBySide(ops: DiffOp[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let leftN = 0;
  let rightN = 0;
  let k = 0;
  while (k < ops.length) {
    const op = ops[k];
    if (op.type === "equal") {
      leftN++;
      rightN++;
      rows.push({
        left: { n: leftN, text: op.text, changed: false },
        right: { n: rightN, text: op.text, changed: false },
      });
      k++;
      continue;
    }
    const removes: string[] = [];
    const adds: string[] = [];
    while (k < ops.length && ops[k].type !== "equal") {
      if (ops[k].type === "remove") removes.push(ops[k].text);
      else adds.push(ops[k].text);
      k++;
    }
    const span = Math.max(removes.length, adds.length);
    for (let r = 0; r < span; r++) {
      const hasLeft = r < removes.length;
      const hasRight = r < adds.length;
      rows.push({
        left: hasLeft ? { n: ++leftN, text: removes[r], changed: true } : null,
        right: hasRight ? { n: ++rightN, text: adds[r], changed: true } : null,
      });
    }
  }
  return rows;
}
