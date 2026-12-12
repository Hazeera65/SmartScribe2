import fs from "node:fs";
import path from "node:path";

/**
 * Resolves Solidity `import` statements for solc-js.
 *
 * Only packages on the allowlist are readable, and only from node_modules, so a
 * contract cannot make the server read arbitrary files. Paths with traversal
 * segments, absolute paths and null bytes are refused. The compiler still sees
 * the submitted file as the only source it was given; imports are read from
 * installed packages, never from the network.
 */

export const ALLOWED_IMPORT_PACKAGES = ["@openzeppelin/"] as const;

export type ImportResult = { contents: string } | { error: string };

export function resolveImport(importPath: string, projectRoot: string = process.cwd()): ImportResult {
  if (typeof importPath !== "string" || importPath.length === 0 || importPath.includes("\0")) {
    return { error: "Import path is empty or invalid." };
  }
  if (path.isAbsolute(importPath) || importPath.split("/").includes("..") || importPath.includes("\\")) {
    return { error: `Import path not allowed: ${importPath}` };
  }
  if (!importPath.endsWith(".sol")) {
    return { error: `Only .sol files can be imported: ${importPath}` };
  }
  if (!ALLOWED_IMPORT_PACKAGES.some((prefix) => importPath.startsWith(prefix))) {
    return {
      error: `Import not available: ${importPath}. Only ${ALLOWED_IMPORT_PACKAGES.join(", ")} packages are resolved. Inline the code or flatten the file.`,
    };
  }

  const nodeModules = path.resolve(projectRoot, "node_modules");
  const full = path.resolve(nodeModules, importPath);
  if (!full.startsWith(nodeModules + path.sep)) {
    return { error: `Import path not allowed: ${importPath}` };
  }
  if (!fs.existsSync(full)) {
    return { error: `Source not found: ${importPath}. Install the package with npm to resolve it.` };
  }
  return { contents: fs.readFileSync(full, "utf-8") };
}
