import { walkAst } from "../ast-parser";
import { srcToLine, srcToSnippet, type LineIndex } from "../source-map";
import type {
  PermissionEntry,
  PermissionMatrix,
  PermissionStatus,
  SourceEvidence,
} from "@/types/summary";

/**
 * Derives who may call what, from evidence in the AST.
 *
 * A permission is only ever derived from a construct that is present in the
 * code: a `require` or `if ... revert` whose condition compares `msg.sender`
 * with an address variable, indexes a boolean role mapping, or calls
 * `hasRole`; or a modifier whose body does the same; or a modifier that is
 * known to come from OpenZeppelin (`onlyOwner`, `onlyRole`) under an inherited
 * base. A name alone (e.g. a function called `adminWithdraw`) never grants a
 * role. Anything that cannot be resolved becomes `unknown`.
 */

export const ANY_ADDRESS = "Any other address";

const OWNABLE_BASES = new Set(["Ownable", "Ownable2Step"]);
const ACCESS_CONTROL_BASES = new Set([
  "AccessControl",
  "AccessControlEnumerable",
  "AccessControlDefaultAdminRules",
]);
const PAUSE_MODIFIERS: Record<string, string> = {
  whenNotPaused: "the contract is not paused",
  whenPaused: "the contract is paused",
};
const INIT_MODIFIERS = new Set(["initializer", "reinitializer", "onlyInitializing"]);

/** One access check found in the code. */
export interface Guard {
  /** Role that is allowed or blocked by this check. Null when unresolved. */
  role: string | null;
  /** true: only `role` passes. false: `role` is blocked, everyone else passes. */
  allowed: boolean;
  inherited: boolean;
  confidence: "high" | "medium" | "low";
  line?: number;
  snippet: string;
  unresolved: boolean;
}

export interface FunctionAccess {
  guards: Guard[];
  /** Business conditions (not role checks), e.g. "the contract is not paused". */
  conditions: string[];
  /** Human-readable reasons, aligned with `conditions`, for the explanation text. */
  conditionSnippets: Array<{ text: string; line?: number; snippet: string }>;
}

export interface PermissionContext {
  /** Every ContractDefinition in the file, so modifiers from base contracts resolve. */
  contracts: any[];
  /** The contract being summarized. */
  main: any;
  lineIndex: LineIndex;
  sourceCode: string;
  /** Names of base contracts a modifier definition is inherited from, keyed by modifier name. */
  modifierOwners?: Map<string, string>;
}

/** Converts a Solidity identifier into a role label: "isManager" -> "Manager". */
export function prettyRoleName(raw: string): string {
  let name = raw.replace(/^_+/, "").replace(/_?ROLE$/i, "");
  if (/^is[A-Z]/.test(name)) name = name.slice(2);
  if (/^[A-Z0-9_]+$/.test(name)) {
    return name
      .split("_")
      .filter(Boolean)
      .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
      .join(" ");
  }
  if (name.length > 3 && name.endsWith("s") && !name.endsWith("ss")) name = name.slice(0, -1);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function roleForStateVariable(name: string): string {
  const bare = name.replace(/^_+/, "");
  if (/^owner$/i.test(bare)) return "Owner";
  if (/^admin$/i.test(bare)) return "Admin";
  return prettyRoleName(bare);
}

function isMsgSender(node: any): boolean {
  return (
    node?.nodeType === "MemberAccess" &&
    node.memberName === "sender" &&
    node.expression?.nodeType === "Identifier" &&
    node.expression.name === "msg"
  );
}

function typeOf(node: any): string {
  return String(node?.typeDescriptions?.typeString ?? "");
}

/** Identifier referencing a state variable declared in the main contract. */
function stateVarName(node: any, stateVarIds: Set<number>): string | null {
  if (node?.nodeType !== "Identifier") return null;
  return stateVarIds.has(node.referencedDeclaration) ? node.name : null;
}

interface RoleTest {
  role: string;
  /** true: the expression is true exactly when msg.sender holds the role. */
  holds: boolean;
  confidence: "high" | "medium";
  /** "mapping" tests on bool flags are only roles when they grant access. */
  kind: "address" | "hasRole" | "mapping";
}

/**
 * Recognizes a sender-based test. Returns null for anything more complex
 * (disjunctions, comparisons against computed values, etc.) so the caller can
 * mark the check unresolved rather than guess.
 */
function senderRoleTest(expr: any, stateVarIds: Set<number>, stateVarTypes: Map<string, string>): RoleTest | null {
  if (!expr) return null;

  if (expr.nodeType === "UnaryOperation" && expr.operator === "!") {
    const inner = senderRoleTest(expr.subExpression, stateVarIds, stateVarTypes);
    return inner ? { ...inner, holds: !inner.holds } : null;
  }

  if (expr.nodeType === "BinaryOperation" && (expr.operator === "==" || expr.operator === "!=")) {
    const sides: Array<[any, any]> = [
      [expr.leftExpression, expr.rightExpression],
      [expr.rightExpression, expr.leftExpression],
    ];
    for (const [a, b] of sides) {
      if (!isMsgSender(a)) continue;
      const name = stateVarName(b, stateVarIds);
      if (name && /address/.test(typeOf(b))) {
        return {
          role: roleForStateVariable(name),
          holds: expr.operator === "==",
          confidence: "high",
          kind: "address",
        };
      }
    }

    // require(isManager[msg.sender] == true) and friends.
    for (const [index, literal] of sides) {
      const mapping = mappingRoleTest(index, stateVarIds, stateVarTypes);
      if (mapping && literal?.nodeType === "Literal" && (literal.value === "true" || literal.value === "false")) {
        const literalTrue = literal.value === "true";
        const holdsIfTrue = expr.operator === "==" ? literalTrue : !literalTrue;
        return { ...mapping, holds: holdsIfTrue, kind: "mapping" };
      }
    }
    return null;
  }

  const mapping = mappingRoleTest(expr, stateVarIds, stateVarTypes);
  if (mapping) return { ...mapping, holds: true, kind: "mapping" };

  if (
    expr.nodeType === "FunctionCall" &&
    expr.expression?.nodeType === "Identifier" &&
    expr.expression.name === "hasRole" &&
    expr.arguments?.length === 2 &&
    isMsgSender(expr.arguments[1])
  ) {
    const roleArg = expr.arguments[0];
    if (roleArg?.nodeType === "Identifier") {
      return { role: prettyRoleName(roleArg.name), holds: true, confidence: "high", kind: "hasRole" };
    }
    if (roleArg?.nodeType === "MemberAccess") {
      return { role: prettyRoleName(roleArg.memberName), holds: true, confidence: "medium", kind: "hasRole" };
    }
  }

  return null;
}

/** `roles[msg.sender]` where `roles` is `mapping(address => bool)`. */
function mappingRoleTest(
  node: any,
  stateVarIds: Set<number>,
  stateVarTypes: Map<string, string>
): Omit<RoleTest, "holds"> | null {
  if (node?.nodeType !== "IndexAccess" || !isMsgSender(node.indexExpression)) return null;
  const name = stateVarName(node.baseExpression, stateVarIds);
  if (!name) return null;
  const type = stateVarTypes.get(name) ?? "";
  if (!/^mapping\(address\s*=>\s*bool\)/.test(type)) return null;
  return { role: prettyRoleName(name), confidence: "medium", kind: "mapping" };
}

function isRevertingBody(node: any): boolean {
  let reverts = false;
  walkAst(node, (n) => {
    if (n.nodeType === "RevertStatement") reverts = true;
    if (n.nodeType === "Identifier" && (n.name === "revert" || n.name === "throw")) reverts = true;
  });
  return reverts;
}

/**
 * Collects guards from every `require` and `if (...) revert` inside `root`.
 * Also collects business conditions (non-sender requires), which affect
 * *whether* an authorized caller succeeds, not *who* may call.
 */
function collectBodyGuards(
  root: any,
  ctx: PermissionContext,
  stateVarIds: Set<number>,
  stateVarTypes: Map<string, string>,
  inherited: boolean
): { guards: Guard[]; conditions: FunctionAccess["conditionSnippets"] } {
  const guards: Guard[] = [];
  const conditions: FunctionAccess["conditionSnippets"] = [];

  const snippetOf = (n: any) => srcToSnippet(ctx.sourceCode, n?.src, 200);
  const lineOf = (n: any) => srcToLine(ctx.lineIndex, n?.src);

  walkAst(root, (node) => {
    if (node.nodeType === "FunctionCall" && node.expression?.nodeType === "Identifier" && node.expression.name === "require") {
      const cond = node.arguments?.[0];
      const test = senderRoleTest(cond, stateVarIds, stateVarTypes);
      if (test && test.kind === "mapping" && !test.holds) {
        conditions.push({ text: `requires that ${snippetOf(cond)}`, line: lineOf(node), snippet: snippetOf(node) });
      } else if (test) {
        guards.push({
          role: test.role,
          allowed: test.holds,
          inherited,
          confidence: test.confidence,
          line: lineOf(node),
          snippet: snippetOf(node),
          unresolved: false,
        });
      } else if (looksLikeAccessCheck(cond)) {
        guards.push(unresolvedGuard(node, snippetOf, lineOf, inherited));
      } else {
        conditions.push({ text: `requires ${snippetOf(cond)}`, line: lineOf(node), snippet: snippetOf(node) });
      }
      return;
    }

    if (node.nodeType === "IfStatement" && isRevertingBody(node.trueBody)) {
      const test = senderRoleTest(node.condition, stateVarIds, stateVarTypes);
      // A bool-mapping check only defines a role when it *admits* callers.
      // `if (blocked[msg.sender]) revert` blocks listed callers: a condition, not a role.
      if (test && test.kind === "mapping" && test.holds === true) {
        conditions.push({ text: `reverts when ${snippetOf(node.condition)} holds`, line: lineOf(node), snippet: snippetOf(node) });
      } else if (test) {
        guards.push({
          role: test.role,
          // `if (cond) revert` blocks the callers for whom cond is true.
          allowed: !test.holds,
          inherited,
          confidence: test.confidence,
          line: lineOf(node),
          snippet: snippetOf(node),
          unresolved: false,
        });
      } else if (looksLikeAccessCheck(node.condition)) {
        guards.push(unresolvedGuard(node, snippetOf, lineOf, inherited));
      } else {
        conditions.push({
          text: `reverts when ${snippetOf(node.condition)} holds`,
          line: lineOf(node),
          snippet: snippetOf(node),
        });
      }
    }
  });

  return { guards, conditions };
}

/**
 * True when a condition is shaped like an access check on the caller:
 * an equality against msg.sender, a hasRole(..., msg.sender) call, or a
 * mapping indexed by msg.sender. A balance comparison such as
 * `balances[msg.sender] >= amount` is NOT one; it is a business condition.
 */
function looksLikeAccessCheck(cond: any): boolean {
  if (!cond) return false;
  if (cond.nodeType === "UnaryOperation" && cond.operator === "!") return looksLikeAccessCheck(cond.subExpression);
  if (cond.nodeType === "BinaryOperation" && (cond.operator === "==" || cond.operator === "!=")) {
    return isMsgSender(cond.leftExpression) || isMsgSender(cond.rightExpression);
  }
  if (cond.nodeType === "FunctionCall" && cond.expression?.nodeType === "Identifier" && cond.expression.name === "hasRole") {
    return (cond.arguments ?? []).some(isMsgSender);
  }
  if (cond.nodeType === "IndexAccess") return isMsgSender(cond.indexExpression);
  return false;
}

function unresolvedGuard(node: any, snippetOf: (n: any) => string, lineOf: (n: any) => number | undefined, inherited: boolean): Guard {
  return {
    role: null,
    allowed: true,
    inherited,
    confidence: "low",
    line: lineOf(node),
    snippet: snippetOf(node),
    unresolved: true,
  };
}

/** Resolves every access check that applies to one function. */
export function accessForFunction(
  fn: any,
  ctx: PermissionContext,
  stateVarIds: Set<number>,
  stateVarTypes: Map<string, string>,
  modifierDefs: Map<string, any>,
  inheritance: { ownable: boolean; accessControl: boolean }
): FunctionAccess {
  const guards: Guard[] = [];
  const conditionSnippets: FunctionAccess["conditionSnippets"] = [];
  const lineOf = (n: any) => srcToLine(ctx.lineIndex, n?.src);
  const snippetOf = (n: any) => srcToSnippet(ctx.sourceCode, n?.src, 200);

  for (const invocation of fn.modifiers ?? []) {
    const name: string = invocation.modifierName?.name ?? "";
    const args: any[] = invocation.arguments ?? [];
    const line = lineOf(invocation);
    const snippet = snippetOf(invocation);

    const def = modifierDefs.get(name);
    const owner = ctx.modifierOwners?.get(name) ?? "";
    const standardBase = OWNABLE_BASES.has(owner) || ACCESS_CONTROL_BASES.has(owner);

    // OpenZeppelin's onlyOwner/onlyRole delegate the real check to internal
    // helpers (_checkOwner, _checkRole) that are not msg.sender comparisons in
    // the modifier body, so their documented semantics are used directly.
    if (name === "onlyOwner" && (inheritance.ownable || OWNABLE_BASES.has(owner) || stateVarTypes.has("owner"))) {
      guards.push({ role: "Owner", allowed: true, inherited: inheritance.ownable || OWNABLE_BASES.has(owner), confidence: "high", line, snippet, unresolved: false });
      continue;
    }

    if (name === "onlyRole" && (args.length > 0 || standardBase)) {
      const roleArg = args[0];
      const role = roleArg?.nodeType === "Identifier" ? prettyRoleName(roleArg.name) : null;
      guards.push({
        role,
        allowed: true,
        inherited: inheritance.accessControl || ACCESS_CONTROL_BASES.has(owner),
        confidence: role ? "high" : "low",
        line,
        snippet,
        unresolved: role === null,
      });
      continue;
    }

    if (def) {
      // A project-defined modifier: analyze its body for msg.sender checks.
      const body = collectBodyGuards(def.body, ctx, stateVarIds, stateVarTypes, standardBase);
      guards.push(...body.guards);
      conditionSnippets.push(...body.conditions);
      continue;
    }

    if (PAUSE_MODIFIERS[name]) {
      conditionSnippets.push({ text: PAUSE_MODIFIERS[name], line, snippet });
      continue;
    }
    if (INIT_MODIFIERS.has(name)) {
      conditionSnippets.push({ text: "it can only run during initialization", line, snippet });
      continue;
    }
    if (name === "nonReentrant") {
      conditionSnippets.push({ text: "it is protected against reentrancy", line, snippet });
      continue;
    }
    if (/only|auth|restrict|admin|role/i.test(name)) {
      guards.push({ role: null, allowed: true, inherited: false, confidence: "low", line, snippet, unresolved: true });
    }
  }

  const bodyResult = collectBodyGuards(fn.body, ctx, stateVarIds, stateVarTypes, false);
  guards.push(...bodyResult.guards);
  conditionSnippets.push(...bodyResult.conditions);

  return {
    guards,
    conditions: conditionSnippets.map((c) => c.text),
    conditionSnippets,
  };
}

/** Builds the permission matrix for every externally callable function. */
export function buildPermissionMatrix(
  externalFunctions: Array<{ name: string; access: FunctionAccess }>
): PermissionMatrix {
  const roleSet = new Set<string>();
  for (const { access } of externalFunctions) {
    for (const g of access.guards) if (g.role) roleSet.add(g.role);
  }
  const roles = [...roleSet].sort();
  const columns = [...roles, ANY_ADDRESS];

  const entries: PermissionEntry[] = [];

  for (const { name, access } of externalFunctions) {
    const unknown = access.guards.find((g) => g.unresolved);
    const allowedGuards = access.guards.filter((g) => g.allowed && !g.unresolved);
    const blockedRoles = new Set<string>();
    for (const g of access.guards) {
      if (!g.allowed && !g.unresolved && g.role) blockedRoles.add(g.role);
    }

    // Intersect the role sets of every allowing check. Each check admits one role.
    let allowedRoles: string[] | null = null;
    for (const g of allowedGuards) {
      const admitted = g.role ? [g.role] : [];
      allowedRoles = allowedRoles === null ? admitted : allowedRoles.filter((r) => admitted.includes(r));
    }
    const allowedSet: Set<string> | null = allowedRoles === null ? null : new Set(allowedRoles);

    const hasConditions = access.conditions.length > 0;
    const primary = access.guards.find((g) => !g.unresolved) ?? access.guards[0];
    const evidence: SourceEvidence | null = primary
      ? { line: primary.line, snippet: primary.snippet }
      : null;
    const conditionText = access.conditions.join("; ");
    const allowedFromGuard = allowedGuards.map((g) => g.snippet).join(" && ");

    for (const column of columns) {
      let status: PermissionStatus;
      let explanation: string;
      let confidence: PermissionEntry["confidence"] = primary?.confidence ?? "medium";
      let accessCondition = "Anyone";

      if (unknown) {
        status = "unknown";
        accessCondition = unknown.snippet;
        confidence = "low";
        explanation = `The access check \`${unknown.snippet}\` could not be resolved statically, so this cell is not guessed.`;
      } else if (allowedSet !== null) {
        accessCondition = allowedFromGuard;
        if (allowedSet.has(column)) {
          const inherited = allowedGuards.every((g) => g.inherited);
          status = hasConditions ? "conditional" : inherited ? "inherited" : "explicitly-authorized";
          explanation = `${column} passes \`${allowedFromGuard}\`.`;
        } else {
          status = "explicitly-denied";
          explanation = `${column} is rejected by \`${allowedFromGuard}\`.`;
        }
      } else if (blockedRoles.has(column)) {
        status = "explicitly-denied";
        accessCondition = `not ${column}`;
        explanation = `${column} is blocked by a check on this function.`;
      } else {
        status = hasConditions ? "conditional" : "publicly-accessible";
        explanation = hasConditions
          ? `No caller check was found, but the function still requires: ${conditionText}.`
          : "No caller check was found in the code, so any address can call this function.";
      }

      if (status === "conditional" && hasConditions && allowedSet !== null && allowedSet.has(column)) {
        explanation += ` Business conditions also apply: ${conditionText}.`;
      }

      entries.push({
        role: column,
        functionName: name,
        accessCondition,
        status,
        confidence,
        evidence,
        explanation,
      });
    }
  }

  return { roles: columns, actions: externalFunctions.map((f) => f.name), entries };
}

/** Short label for the function table: "Owner or Manager", "Anyone", etc. */
export function accessLabel(access: FunctionAccess): string {
  if (access.guards.some((g) => g.unresolved)) return "Unknown (access check not resolved)";
  const allowed = access.guards.filter((g) => g.allowed && g.role);
  if (allowed.length > 0) {
    const roles = [...new Set(allowed.map((g) => g.role as string))];
    return roles.join(" and ");
  }
  const blocked = access.guards.filter((g) => !g.allowed && g.role);
  if (blocked.length > 0) {
    return `Anyone except ${[...new Set(blocked.map((g) => g.role as string))].join(", ")}`;
  }
  return "Anyone";
}

export { OWNABLE_BASES, ACCESS_CONTROL_BASES };
