/**
 * Minimal Solidity compiler-version logic for retrieval filtering.
 *
 * Supports the forms used in pragmas and knowledge-base ranges: exact "0.8.20",
 * ">=0.4.0 <0.8.0", "<0.8.0", "^0.8.20", ">0.5.0". Anything outside that
 * grammar (|| unions, wildcards) is reported as unparseable, and the caller
 * keeps the record rather than silently dropping it.
 */

export type Version = [number, number, number];

const VERSION = /^(\d+)\.(\d+)\.(\d+)$|^(\d+)\.(\d+)$/;

export function parseVersion(text: string): Version | null {
  const m = text.trim().match(VERSION);
  if (!m) return null;
  if (m[1] !== undefined) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return [Number(m[4]), Number(m[5]), 0];
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Returns the lowest version a pragma admits, e.g. "^0.8.20" -> 0.8.20. */
export function pragmaLowerBound(pragma: string | null | undefined): Version | null {
  if (!pragma) return null;
  const token = pragma.match(/(\d+\.\d+(?:\.\d+)?)/);
  return token ? parseVersion(token[1]) : null;
}

/**
 * True when `version` satisfies `range`. Returns null when the range cannot be parsed.
 */
export function satisfies(version: Version, range: string): boolean | null {
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;

  for (const part of parts) {
    const m = part.match(/^(\^|>=|<=|>|<|=)?(.+)$/);
    if (!m) return null;
    const op = m[1] ?? "=";
    const bound = parseVersion(m[2]);
    if (!bound) return null;
    const cmp = compareVersions(version, bound);

    let ok: boolean;
    if (op === "^") {
      // Caret: same major (or same minor for 0.x), at or above the bound.
      const upper: Version = bound[0] === 0 ? [0, bound[1] + 1, 0] : [bound[0] + 1, 0, 0];
      ok = cmp >= 0 && compareVersions(version, upper) < 0;
    } else if (op === ">=") ok = cmp >= 0;
    else if (op === "<=") ok = cmp <= 0;
    else if (op === ">") ok = cmp > 0;
    else if (op === "<") ok = cmp < 0;
    else ok = cmp === 0;

    if (!ok) return false;
  }
  return true;
}

/**
 * Whether a record that affects `affectedRange` applies to a contract whose
 * pragma is `pragma`. A record with no range always applies. An unparseable
 * pragma or range also applies, because excluding on uncertainty would hide
 * precedents.
 */
export function recordAppliesToPragma(affectedRange: string | null | undefined, pragma: string | null | undefined): boolean {
  if (!affectedRange) return true;
  const lower = pragmaLowerBound(pragma);
  if (!lower) return true;
  return satisfies(lower, affectedRange) !== false;
}
