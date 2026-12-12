import fs from "node:fs";
import path from "node:path";

/**
 * Resolves `import` statements for solc-js.
 *
 * A package can be imported only if this project declares it as a dependency in
 * package.json. Requests cannot add packages, so the maintainers decide what the
 * server may read. Files are read from node_modules, never from the network.
 *
 * Within a package, the path is tried as written, then under the package's src/
 * folder (Foundry-style layouts such as solmate and forge-std keep sources there).
 * Path traversal, absolute paths, non-.sol files and null bytes are refused.
 */

export type ImportResult = { contents: string } | { error: string };

let declaredCache: { root: string; names: Set<string> } | null = null;

/** Package names listed in the project's package.json (dependencies and devDependencies). */
export function declaredPackages(projectRoot: string = process.cwd()): Set<string> {
  if (declaredCache && declaredCache.root === projectRoot) return declaredCache.names;
  const names = new Set<string>();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf-8"));
    for (const section of [pkg.dependencies, pkg.devDependencies]) {
      for (const name of Object.keys(section ?? {})) names.add(name);
    }
  } catch {
    // No readable package.json: nothing is importable.
  }
  declaredCache = { root: projectRoot, names };
  return names;
}

/** The package an import path belongs to: "@scope/name" or "name". */
export function packageOf(importPath: string): string {
  const parts = importPath.split("/");
  return importPath.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

export function resolveImport(
  importPath: string,
  projectRoot: string = process.cwd(),
  bundledSources: Record<string, string> = {}
): ImportResult {
  if (typeof importPath !== "string" || importPath.length === 0 || importPath.includes("\0")) {
    return { error: "Import path is empty or invalid." };
  }
  if (path.isAbsolute(importPath) || importPath.split("/").includes("..") || importPath.includes("\\")) {
    return { error: `Import path not allowed: ${importPath}` };
  }
  if (!importPath.endsWith(".sol")) {
    return { error: `Only .sol files can be imported: ${importPath}` };
  }
  // Files supplied with the contract itself (a multi-file bundle) come first.
  if (Object.prototype.hasOwnProperty.call(bundledSources, importPath)) {
    return { contents: bundledSources[importPath] };
  }

  const pkg = packageOf(importPath);
  if (!declaredPackages(projectRoot).has(pkg)) {
    return {
      error: `Import not available: ${importPath}. "${pkg}" is not a dependency of this server. Its maintainer must add it to package.json, or the contract must be flattened into one file.`,
    };
  }

  const nodeModules = path.resolve(projectRoot, "node_modules");
  const rest = importPath.slice(pkg.length + 1);
  const candidates = [importPath, `${pkg}/src/${rest}`];
  for (const candidate of candidates) {
    const full = path.resolve(nodeModules, candidate);
    if (!full.startsWith(nodeModules + path.sep)) return { error: `Import path not allowed: ${importPath}` };
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return { contents: fs.readFileSync(full, "utf-8") };
    }
  }
  return { error: `Source not found: ${importPath}. Check the path inside the package.` };
}
