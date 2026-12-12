/**
 * solc AST nodes carry a `src` field of the form "byteOffset:byteLength:fileIndex".
 * Those offsets are BYTE offsets into the UTF-8 encoding of the source, not
 * JavaScript string indices and not line numbers. Reporting them directly as
 * line numbers is wrong (a function on line 10 reports as "line 368"), and
 * slicing the JS string by them drifts as soon as the file contains any
 * non-ASCII character — a single em-dash in a comment shifts every subsequent
 * mapping by one.
 *
 * This module builds a byte-offset -> line index once per compile and answers
 * lookups by binary search.
 */

export interface LineIndex {
  /** Byte offset at which each line starts; lineStarts[0] === 0. */
  lineStarts: number[];
  byteLength: number;
}

export function buildLineIndex(sourceCode: string): LineIndex {
  const bytes = Buffer.from(sourceCode, "utf8");
  const lineStarts: number[] = [0];

  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a /* \n */) {
      lineStarts.push(i + 1);
    }
  }

  return { lineStarts, byteLength: bytes.length };
}

/** Converts a UTF-8 byte offset to a 1-based line number. */
export function offsetToLine(index: LineIndex, byteOffset: number): number {
  if (!Number.isFinite(byteOffset) || byteOffset < 0) return 1;

  const { lineStarts } = index;
  let lo = 0;
  let hi = lineStarts.length - 1;

  // Find the last line whose start is <= byteOffset.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lineStarts[mid] <= byteOffset) lo = mid;
    else hi = mid - 1;
  }

  return lo + 1;
}

/** Parses a solc `src` string ("start:length:fileIndex") into a 1-based line. */
export function srcToLine(index: LineIndex, src: unknown): number | undefined {
  if (typeof src !== "string") return undefined;
  const start = Number.parseInt(src.split(":")[0], 10);
  if (!Number.isFinite(start)) return undefined;
  return offsetToLine(index, start);
}

/** Extracts the exact source text a node's `src` span covers. */
export function srcToSnippet(sourceCode: string, src: unknown, maxLength = 400): string {
  if (typeof src !== "string") return "";
  const [startRaw, lengthRaw] = src.split(":");
  const start = Number.parseInt(startRaw, 10);
  const length = Number.parseInt(lengthRaw, 10);
  if (!Number.isFinite(start) || !Number.isFinite(length)) return "";

  const bytes = Buffer.from(sourceCode, "utf8");
  const slice = bytes.subarray(start, start + length).toString("utf8").trim();
  return slice.length > maxLength ? `${slice.slice(0, maxLength)}...` : slice;
}
