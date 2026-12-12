/**
 * Multi-file source handling. A contract can arrive as one file, or as a set of
 * files (Etherscan standard-JSON verification, or a bundle pasted as JSON).
 * Files are kept separate so imports between them resolve the way the compiler
 * expects, instead of being glued together into one string.
 */

export const MAX_SOURCE_FILES = 50;
export const MAX_TOTAL_SOURCE_CHARS = 1_000_000;

export interface SourceBundle {
  /** Entry file: the one whose AST is analyzed. Key is a path such as "contracts/Vault.sol". */
  entryFile: string;
  /** All files, including the entry. */
  files: Record<string, string>;
}

/** Path rules for user- or Etherscan-supplied file names. */
export function isSafeSourcePath(p: string): boolean {
  if (!p || p.length > 300 || p.includes("\0") || p.includes("\\")) return false;
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return false;
  if (p.split("/").some((seg) => seg === ".." || seg === "")) return false;
  return p.endsWith(".sol");
}

/** Validates a supplied bundle. Returns the reason it is refused, or null when acceptable. */
export function validateSourceFiles(files: Record<string, string>): string | null {
  const names = Object.keys(files);
  if (names.length === 0) return "No source files were provided.";
  if (names.length > MAX_SOURCE_FILES) return `At most ${MAX_SOURCE_FILES} files are accepted.`;
  let total = 0;
  for (const [name, content] of Object.entries(files)) {
    if (!isSafeSourcePath(name)) return `File name not allowed: ${name}`;
    if (typeof content !== "string") return `File content must be text: ${name}`;
    total += content.length;
  }
  if (total > MAX_TOTAL_SOURCE_CHARS) return `The files total ${total} characters; the limit is ${MAX_TOTAL_SOURCE_CHARS}.`;
  return null;
}

/**
 * Reads an Etherscan SourceCode field. Three shapes exist:
 *  - plain Solidity text (single file)
 *  - standard-JSON input wrapped in double braces: {{ "language": …, "sources": {…} }}
 *  - a bare map of file name to { content }
 */
export function parseEtherscanSourceField(raw: string, contractName: string): SourceBundle {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const unwrapped = trimmed.startsWith("{{") && trimmed.endsWith("}}") ? trimmed.slice(1, -1) : trimmed;
    let parsed: any;
    try {
      parsed = JSON.parse(unwrapped);
    } catch {
      return singleFile(raw, contractName);
    }
    const map = parsed?.sources ?? parsed;
    const files: Record<string, string> = {};
    if (map && typeof map === "object") {
      for (const [name, value] of Object.entries(map)) {
        const content = (value as { content?: unknown })?.content;
        if (typeof content === "string") files[name] = content;
      }
    }
    if (Object.keys(files).length > 0) {
      return { entryFile: pickEntryFile(files, contractName), files };
    }
  }
  return singleFile(raw, contractName);
}

function singleFile(text: string, contractName: string): SourceBundle {
  const name = `${contractName || "Contract"}.sol`;
  return { entryFile: name, files: { [name]: text } };
}

/** The file that defines the verified contract; otherwise the last file (flattened sources put the target last). */
export function pickEntryFile(files: Record<string, string>, contractName: string): string {
  const names = Object.keys(files);
  if (contractName) {
    const defines = new RegExp(`\\b(contract|abstract\\s+contract)\\s+${contractName.replace(/[^A-Za-z0-9_]/g, "")}\\b`);
    const hit = names.find((n) => defines.test(files[n]));
    if (hit) return hit;
  }
  return names[names.length - 1];
}
