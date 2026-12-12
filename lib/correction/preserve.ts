import { compileToAst, walkAst } from "../ast-parser";
import { pickMainContract } from "../summary/extract";

/**
 * Checks that a proposed fix keeps the contract's public surface and storage
 * layout. The LLM is asked to preserve these, but this check does not trust
 * that request: it recompiles both versions and compares the ASTs.
 *
 * Breaking changes that the proposal did not declare (in its interfaceChanges
 * list) are flagged `requiresReview`. The user must accept them explicitly.
 */

export interface PreservationIssue {
  kind:
    | "contract-renamed"
    | "function-removed"
    | "function-signature-changed"
    | "event-removed"
    | "state-variable-removed"
    | "state-variable-type-changed"
    | "state-variable-reordered"
    | "function-added";
  detail: string;
  breaking: boolean;
  /** True when the proposal explicitly declared this change. */
  declared: boolean;
}

export interface PreservationReport {
  /** Both versions compiled, so the comparison ran. */
  checked: boolean;
  compileErrors: { original?: string; corrected?: string };
  issues: PreservationIssue[];
  /** Breaking changes that were not declared by the proposal. */
  requiresReview: boolean;
}

interface Surface {
  contractName: string | null;
  functions: Map<string, string>;
  events: Set<string>;
  stateVars: Array<{ name: string; type: string }>;
}

function typeString(node: any): string {
  return String(node?.typeDescriptions?.typeString ?? "unknown").replace(/^contract |^interface /, "");
}

function surfaceOf(ast: any): Surface {
  const main = pickMainContract(ast);
  const functions = new Map<string, string>();
  const events = new Set<string>();
  const stateVars: Array<{ name: string; type: string }> = [];
  if (!main) return { contractName: null, functions, events, stateVars };

  for (const node of main.nodes ?? []) {
    if (node.nodeType === "FunctionDefinition" && node.kind === "function" && ["public", "external"].includes(node.visibility)) {
      const params = (node.parameters?.parameters ?? []).map((p: any) => typeString(p)).join(",");
      functions.set(node.name, `${node.name}(${params})`);
    }
    if (node.nodeType === "EventDefinition") events.add(node.name);
    if (node.nodeType === "VariableDeclaration" && node.stateVariable) {
      stateVars.push({ name: node.name, type: typeString(node) });
    }
  }

  // Public state variables expose getters, which are part of the external surface.
  walkAst(main, (n) => {
    if (n.nodeType === "VariableDeclaration" && n.stateVariable && n.visibility === "public") {
      functions.set(n.name, `${n.name}()`);
    }
  });

  return { contractName: main.name ?? null, functions, events, stateVars };
}

export async function checkPreservation(
  originalSource: string,
  correctedSource: string,
  declaredChanges: string[]
): Promise<PreservationReport> {
  const [a, b] = await Promise.all([compileToAst(originalSource), compileToAst(correctedSource)]);
  const compileErrors = {
    original: a.compileError,
    corrected: b.compileError,
  };

  if (!a.ast || !b.ast) {
    return { checked: false, compileErrors, issues: [], requiresReview: false };
  }

  const before = surfaceOf(a.ast);
  const after = surfaceOf(b.ast);
  const issues: PreservationIssue[] = [];

  const declaredText = declaredChanges.join(" \n").toLowerCase();
  const isDeclared = (name: string) => declaredText.includes(name.toLowerCase());

  // `key` is the identifier the proposal must mention to declare this change.
  const add = (issue: Omit<PreservationIssue, "declared"> & { key: string }) => {
    const { key, ...rest } = issue;
    issues.push({ ...rest, declared: isDeclared(key) });
  };

  if (before.contractName && after.contractName !== before.contractName) {
    add({ kind: "contract-renamed", key: before.contractName, detail: `contract renamed from \`${before.contractName}\` to \`${after.contractName}\``, breaking: true });
  }

  for (const [name, sig] of before.functions) {
    const next = after.functions.get(name);
    if (next === undefined) {
      add({ kind: "function-removed", key: name, detail: `public or external function \`${name}\` was removed`, breaking: true });
    } else if (next !== sig) {
      add({
        kind: "function-signature-changed",
        key: name,
        detail: `signature of \`${name}\` changed from \`${sig}\` to \`${next}\``,
        breaking: true,
      });
    }
  }
  for (const [name] of after.functions) {
    if (!before.functions.has(name)) {
      add({ kind: "function-added", key: name, detail: `new public or external function \`${name}\``, breaking: false });
    }
  }

  for (const ev of before.events) {
    if (!after.events.has(ev)) add({ kind: "event-removed", key: ev, detail: `event \`${ev}\` was removed`, breaking: true });
  }

  // Storage layout: order and type of state variables decide slot positions.
  const afterByName = new Map(after.stateVars.map((v) => [v.name, v]));
  for (const v of before.stateVars) {
    const next = afterByName.get(v.name);
    if (!next) {
      add({ kind: "state-variable-removed", key: v.name, detail: `state variable \`${v.name}\` was removed`, breaking: true });
    } else if (next.type !== v.type) {
      add({
        kind: "state-variable-type-changed",
        key: v.name,
        detail: `state variable \`${v.name}\` changed type from \`${v.type}\` to \`${next.type}\``,
        breaking: true,
      });
    }
  }
  const orderBefore = before.stateVars.map((v) => v.name).filter((n) => afterByName.has(n));
  const orderAfter = after.stateVars.map((v) => v.name).filter((n) => orderBefore.includes(n));
  if (orderBefore.join(",") !== orderAfter.join(",")) {
    add({
      kind: "state-variable-reordered",
      key: "storage",
      detail: "state variables were reordered, which changes storage slot positions",
      breaking: true,
    });
  }

  return {
    checked: true,
    compileErrors,
    issues,
    requiresReview: issues.some((i) => i.breaking && !i.declared),
  };
}
