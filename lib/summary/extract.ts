import { walkAst, type CompiledContract } from "../ast-parser";
import { srcToLine, srcToSnippet } from "../source-map";
import type {
  ContractSummary,
  EventSummary,
  ExternalInteraction,
  FunctionSummary,
  SecurityObservation,
  StateVariableSummary,
} from "@/types/summary";
import {
  ACCESS_CONTROL_BASES,
  accessForFunction,
  accessLabel,
  buildPermissionMatrix,
  OWNABLE_BASES,
  type FunctionAccess,
  type PermissionContext,
} from "./permissions";
import { describeFunction, describeStateVariable, describeModifier, buildOverview } from "./explain";

/**
 * Builds the contract summary from the compiled AST. Everything here is a
 * fact read from the syntax tree or from the solc type strings; nothing comes
 * from the LLM. The LLM narrative (see explain.ts) rewrites prose only.
 */

const TOKEN_TRANSFER_MEMBERS = new Set(["transfer", "transferFrom", "safeTransfer", "safeTransferFrom"]);
const LOW_LEVEL_CALL_MEMBERS = new Set(["call", "delegatecall", "staticcall"]);

function typeOf(node: any): string {
  return String(node?.typeDescriptions?.typeString ?? "");
}

/** Base identifier an lvalue writes to: `a.b[c]` -> `a`. */
function lvalueBase(node: any): any | null {
  let target = node;
  while (target) {
    if (target.nodeType === "Identifier") return target;
    if (target.nodeType === "IndexAccess") target = target.baseExpression;
    else if (target.nodeType === "MemberAccess") target = target.expression;
    else return null;
  }
  return null;
}

function contractsIn(ast: any): any[] {
  return (ast?.nodes ?? []).filter((n: any) => n.nodeType === "ContractDefinition");
}

/**
 * Picks the contract the summary is about: the last concrete (non-abstract)
 * `contract` in the file. Flattened sources conventionally place the deployed
 * contract last, after its dependencies. Documented as a limitation.
 */
export function pickMainContract(ast: any): any | null {
  const contracts = contractsIn(ast);
  const concrete = contracts.filter((c) => c.contractKind === "contract" && !c.abstract);
  if (concrete.length > 0) return concrete[concrete.length - 1];
  return contracts[contracts.length - 1] ?? null;
}

function emptySummary(compiled: CompiledContract, compileError?: string): ContractSummary {
  return {
    contractName: null,
    contractsInFile: [],
    solidityVersion: null,
    imports: [],
    inheritance: [],
    overview: "",
    businessCapabilities: [],
    functions: [],
    stateVariables: [],
    modifiers: [],
    events: [],
    roles: [],
    permissionMatrix: { roles: [], actions: [], entries: [] },
    financialOperations: { payableFunctions: [], etherTransfers: [], tokenTransfers: [] },
    externalInteractions: [],
    upgradeability: { isUpgradeable: false, indicators: [] },
    accessControlMechanisms: [],
    securityObservations: [],
    limitations: [
      "The source did not compile, so no structure could be extracted. Fix the compile errors (for example, unresolved imports) and try again.",
      compileError ? `Compiler message: ${compileError.split("\n")[0]}` : "",
    ].filter(Boolean),
    compileError: compileError ?? compiled.compileError,
    narrative: { source: "deterministic", fallbackReason: "No structure to describe." },
  };
}

export function extractContractSummary(compiled: CompiledContract): ContractSummary {
  const { ast, lineIndex, sourceCode } = compiled;
  if (!ast) return emptySummary(compiled);

  const main = pickMainContract(ast);
  if (!main) return emptySummary(compiled, "No contract definition found in the source.");

  const root = ast;
  const imports = (root.nodes ?? [])
    .filter((n: any) => n.nodeType === "ImportDirective")
    .map((n: any) => n.absolutePath ?? n.file);
  // Base contracts defined in other files of a multi-file bundle count too.
  const contracts = [...contractsIn(ast), ...(compiled.importedAsts ?? []).flatMap((u: any) => contractsIn(u))];
  const inheritance: string[] = (main.baseContracts ?? []).map(
    (b: any) => b.baseName?.name ?? b.baseName?.namePath ?? "unknown"
  );
  const inheritsOwnable = inheritance.some((b) => OWNABLE_BASES.has(b));
  const inheritsAccessControl = inheritance.some((b) => ACCESS_CONTROL_BASES.has(b));

  const line = (n: any) => srcToLine(lineIndex, n?.src);
  const snippet = (n: any, max = 200) => srcToSnippet(sourceCode, n?.src, max);

  // ---- state variables -------------------------------------------------
  // Shown: only the main contract's own variables. Resolved: every state variable
  // in the file, because guards inherited from a base contract (e.g. Ownable's
  // private `_owner`) must still resolve to a role.
  const stateNodes = (main.nodes ?? []).filter((n: any) => n.nodeType === "VariableDeclaration" && n.stateVariable);
  const allStateNodes = contracts.flatMap((c: any) => (c.nodes ?? []).filter((n: any) => n.nodeType === "VariableDeclaration" && n.stateVariable));
  const stateVarIds = new Set<number>(allStateNodes.map((n: any) => n.id));
  const stateVarTypes = new Map<string, string>(
    allStateNodes.map((n: any) => [n.name, typeOf(n) || String(n.typeName?.typeDescriptions?.typeString ?? "")])
  );
  const stateVariables: StateVariableSummary[] = stateNodes.map((n: any) => {
    const base = {
      name: n.name,
      type: typeOf(n) || "unknown",
      visibility: n.visibility ?? "internal",
      isConstant: n.mutability === "constant",
      isImmutable: n.mutability === "immutable",
      line: line(n),
    };
    return { ...base, explanation: describeStateVariable({ ...base, type: base.type.replace(/^contract |^interface /, "") }) };
  });

  // ---- modifiers (own file, including base contracts defined in the file) --
  const modifierDefs = new Map<string, any>();
  const modifierOwners = new Map<string, string>();
  for (const c of contracts) {
    for (const m of c.nodes ?? []) {
      if (m.nodeType === "ModifierDefinition") {
        modifierDefs.set(m.name, m);
        modifierOwners.set(m.name, c.name);
      }
    }
  }
  const mainModifiers = (main.nodes ?? []).filter((n: any) => n.nodeType === "ModifierDefinition");

  // ---- functions ---------------------------------------------------------
  const ctx: PermissionContext = { contracts, main, lineIndex, sourceCode, modifierOwners };
  const functionNodes = (main.nodes ?? []).filter((n: any) => n.nodeType === "FunctionDefinition");

  const accessByFunction = new Map<string, FunctionAccess>();
  const functionNames: string[] = [];
  const functionSummaries: FunctionSummary[] = [];
  const externalInteractions: ExternalInteraction[] = [];
  const etherTransfers: string[] = [];
  const tokenTransfers: string[] = [];
  const payableFunctions: string[] = [];
  const observations: SecurityObservation[] = [];

  for (const fn of functionNodes) {
    const name = fn.kind === "function" ? fn.name : fn.kind === "constructor" ? "constructor" : `${fn.kind}()`;
    functionNames.push(name);
    const access = accessForFunction(fn, ctx, stateVarIds, stateVarTypes, modifierDefs, {
      ownable: inheritsOwnable,
      accessControl: inheritsAccessControl,
    });
    accessByFunction.set(name, access);
  }

  for (const fn of functionNodes) {
    const name = fn.kind === "function" ? fn.name : fn.kind === "constructor" ? "constructor" : `${fn.kind}()`;
    const access = accessByFunction.get(name) as FunctionAccess;

    const readsSet = new Set<string>();
    const writesSet = new Set<string>();
    const emitsSet = new Set<string>();
    const writeTargets = new Set<any>();
    const fnCalls: ExternalInteraction[] = [];
    let transfersEther = false;
    let transfersTokens = false;

    // First pass: identify lvalues so reads aren't double counted as writes.
    walkAst(fn.body, (node) => {
      if (node.nodeType === "Assignment") {
        const base = lvalueBase(node.leftHandSide);
        if (base) writeTargets.add(base);
      } else if (node.nodeType === "UnaryOperation" && ["++", "--", "delete"].includes(node.operator)) {
        const base = lvalueBase(node.subExpression);
        if (base) writeTargets.add(base);
      }
    });

    walkAst(fn.body, (node) => {
      if (node.nodeType === "Identifier" && stateVarIds.has(node.referencedDeclaration)) {
        if (writeTargets.has(node)) writesSet.add(node.name);
        else readsSet.add(node.name);
      }

      if (node.nodeType === "EmitStatement") {
        const callee = node.eventCall?.expression;
        if (callee?.name) emitsSet.add(callee.name);
      }

      // Ether leaving the contract: .transfer / .send on an address, or .call{value: x}.
      if (node.nodeType === "MemberAccess" && (node.memberName === "transfer" || node.memberName === "send")) {
        if (/^address/.test(typeOf(node.expression))) {
          transfersEther = true;
          etherTransfers.push(`${name} sends Ether with .${node.memberName}`);
        }
      }
      if (node.nodeType === "FunctionCallOptions" && (node.names ?? []).includes("value")) {
        transfersEther = true;
        etherTransfers.push(`${name} sends Ether with a value-bearing call`);
      }

      if (node.nodeType === "MemberAccess" && TOKEN_TRANSFER_MEMBERS.has(node.memberName)) {
        const t = typeOf(node.expression);
        if (t && !/^address/.test(t)) {
          transfersTokens = true;
          tokenTransfers.push(`${name} calls ${node.memberName} on ${t.replace(/^contract /, "")}`);
        }
      }

      // External contract interactions: a member call on a value typed as a contract,
      // or a low-level call on an address.
      if (node.nodeType === "MemberAccess") {
        const exprType = typeOf(node.expression);
        const memberType = typeOf(node);
        if (/^contract |^interface /.test(exprType) && memberType.startsWith("function")) {
          fnCalls.push({
            function: name,
            target: exprType.replace(/^(contract|interface) /, ""),
            memberName: node.memberName,
            line: line(node),
          });
        } else if (/^address/.test(exprType) && LOW_LEVEL_CALL_MEMBERS.has(node.memberName)) {
          fnCalls.push({ function: name, target: "address", memberName: node.memberName, line: line(node) });
        }
      }
    });

    externalInteractions.push(...fnCalls);
    if (fn.stateMutability === "payable") payableFunctions.push(name);

    const visibility = fn.visibility ?? "internal";
    const isExternal = visibility === "public" || visibility === "external" || fn.kind !== "function";

    const base: Omit<FunctionSummary, "accessSummary" | "explanation"> = {
      name,
      kind: fn.kind ?? "function",
      visibility: fn.kind === "receive" || fn.kind === "fallback" ? "external" : visibility,
      stateMutability: fn.stateMutability ?? "nonpayable",
      parameters: (fn.parameters?.parameters ?? []).map((p: any) => ({ name: p.name || "(unnamed)", type: typeOf(p) || "unknown" })),
      returns: (fn.returnParameters?.parameters ?? []).map((p: any) => typeOf(p) || "unknown"),
      modifiers: (fn.modifiers ?? []).map((m: any) => m.modifierName?.name ?? "unknown"),
      line: line(fn),
      readsState: [...readsSet],
      writesState: [...writesSet],
      isPayable: fn.stateMutability === "payable",
      transfersEther,
      transfersTokens,
      emitsEvents: [...emitsSet],
      externalCalls: fnCalls.map((c) => ({ target: c.target, memberName: c.memberName, line: c.line })),
    };
    const accessSummary = accessLabel(access);
    const described = describeFunction({ ...base, accessSummary }, access);
    functionSummaries.push({ ...base, accessSummary, explanation: described });

    if (isExternal && fn.kind !== "constructor") {
      // Observations are pattern facts worth a reviewer's attention, not verdicts.
      if (transfersEther && access.guards.length === 0 && access.conditions.length === 0 && fn.kind === "function") {
        observations.push({
          severityHint: "review",
          text: `${name} sends Ether and has no caller check. Confirm that anyone may trigger this.`,
          line: line(fn),
          functionName: name,
        });
      }
    }
    if (fn.stateMutability === "payable" && access.guards.length === 0 && fn.kind === "function") {
      // Payable entry points with no caller restriction are a common review point.
      observations.push({
        severityHint: "note",
        text: `${name} is payable and open to any caller. Confirm that accepting Ether here is intended.`,
        line: line(fn),
        functionName: name,
      });
    }
  }

  // Global pattern observations from the AST.
  walkAst(ast, (node) => {
    if (node.nodeType === "MemberAccess" && node.memberName === "origin" && node.expression?.name === "tx") {
      observations.push({ severityHint: "review", text: "tx.origin is read. Authorization based on tx.origin can be bypassed through an intermediary contract.", line: line(node) });
    }
    if (node.nodeType === "MemberAccess" && node.memberName === "delegatecall") {
      observations.push({ severityHint: "review", text: "delegatecall runs another contract's code in this contract's storage context. Confirm the target is trusted and fixed.", line: line(node) });
    }
    if (node.nodeType === "Identifier" && (node.name === "selfdestruct" || node.name === "suicide")) {
      observations.push({ severityHint: "review", text: "selfdestruct is used. Confirm who can call it and that its effects are understood.", line: line(node) });
    }
  });

  // ---- permission matrix -------------------------------------------------
  const externallyCallable = functionNodes
    .filter((fn: any) => fn.kind !== "constructor" && (fn.visibility === "public" || fn.visibility === "external" || fn.kind !== "function"))
    .map((fn: any) => {
      const name = fn.kind === "function" ? fn.name : `${fn.kind}()`;
      return { name, access: accessByFunction.get(name) as FunctionAccess };
    });
  const permissionMatrix = buildPermissionMatrix(externallyCallable);
  const roles = permissionMatrix.roles.filter((r) => r !== "Any other address");

  // ---- events and modifiers ----------------------------------------------
  const events: EventSummary[] = (main.nodes ?? [])
    .filter((n: any) => n.nodeType === "EventDefinition")
    .map((n: any) => ({
      name: n.name,
      parameters: (n.parameters?.parameters ?? []).map((p: any) => `${typeOf(p) || "unknown"} ${p.name || ""}`.trim()),
    }));

  const modifiers = mainModifiers.map((m: any) => {
    const base = { name: m.name, line: line(m), snippet: snippet(m, 200) };
    return { name: m.name, line: line(m), explanation: describeModifier(base) };
  });

  // ---- upgradeability and access mechanisms -----------------------------
  const upgradeIndicators: string[] = [];
  if (inheritance.some((b) => /Upgradeable|Initializable|Proxy|UUPS/i.test(b))) {
    upgradeIndicators.push(`inherits ${inheritance.filter((b) => /Upgradeable|Initializable|Proxy|UUPS/i.test(b)).join(", ")}`);
  }
  const upgradeFns = functionNames.filter((n) => /^upgrade|_authorizeUpgrade|^initialize$/.test(n));
  if (upgradeFns.length > 0) upgradeIndicators.push(`defines ${upgradeFns.join(", ")}`);
  if (stateNodes.some((n: any) => n.name === "implementation")) upgradeIndicators.push("stores an `implementation` address");

  const accessMechanisms: string[] = [];
  if (inheritsOwnable) accessMechanisms.push("OpenZeppelin Ownable");
  if (inheritsAccessControl) accessMechanisms.push("OpenZeppelin AccessControl (role-based)");
  if (roles.length > 0 && !inheritsOwnable && !inheritsAccessControl) accessMechanisms.push("custom msg.sender checks");
  if (inheritance.some((b) => /Pausable/.test(b)) || mainModifiers.some((m: any) => /pause/i.test(m.name))) {
    accessMechanisms.push("pausable");
  }

  // ---- financial operations ---------------------------------------------
  const financialOps = {
    payableFunctions,
    etherTransfers,
    tokenTransfers,
  };

  // ---- business overview (deterministic) --------------------------------
  const overviewInput = {
    contractName: main.name ?? null,
    functions: functionSummaries,
    stateVariables,
    roles,
    accessMechanisms,
    upgradeable: upgradeIndicators.length > 0,
    payableFunctions,
    externalInteractions,
  };
  const { overview, capabilities } = buildOverview(overviewInput);

  const limitations: string[] = [
    "Summaries describe what the code is structured to do. They do not prove intent or correctness.",
    "Role names come from variable and role-constant names. Check them against the project's documentation.",
    "Permissions shown as Unknown are cases the static resolver could not decide. They are not treated as allowed or denied.",
  ];
  if (contracts.length > 1) {
    limitations.push(`The file contains ${contracts.length} contracts. The summary describes ${main.name}, the last concrete contract.`);
  }
  if (imports.length > 0) {
    limitations.push("The file contains import statements. Imported code is not analyzed here unless it is flattened into the source.");
  }
  if (inheritance.length > 0 && !inheritsOwnable && !inheritsAccessControl) {
    limitations.push(`Inherited behavior from ${inheritance.join(", ")} is only described where its source is in this file.`);
  }

  return {
    contractName: main.name ?? null,
    contractsInFile: contracts.filter((c: any) => c.contractKind === "contract" && !c.abstract).map((c: any) => c.name),
    solidityVersion: detectPragma(sourceCode),
    imports,
    inheritance,
    overview,
    businessCapabilities: capabilities,
    functions: functionSummaries,
    stateVariables,
    modifiers,
    events,
    roles,
    permissionMatrix,
    financialOperations: financialOps,
    externalInteractions,
    upgradeability: { isUpgradeable: upgradeIndicators.length > 0, indicators: upgradeIndicators },
    accessControlMechanisms: accessMechanisms,
    securityObservations: observations,
    limitations,
    narrative: { source: "deterministic" },
  };
}

function detectPragma(sourceCode: string): string | null {
  const match = sourceCode.match(/pragma\s+solidity\s+([^;]+);/);
  return match ? match[1].trim() : null;
}
