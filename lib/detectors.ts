import type { Severity, VulnerabilityFinding } from "@/types/analysis";
import { walkAst, type CompiledContract } from "./ast-parser";
import { srcToLine, srcToSnippet } from "./source-map";

/**
 * AST-based security detectors.
 *
 * These exist because Solhint's coverage has real holes for modern Solidity.
 * The clearest one: Solhint's `reentrancy` rule only tracks `.send()` and
 * `.transfer()` (see its `_checkSendCall`, which matches exactly those two
 * member names), so a textbook checks-effects-interactions violation written
 * with `.call{value: x}("")` — the dominant pattern since the 2019 gas
 * repricing made `.transfer`'s 2300-gas stipend unsafe — is reported as
 * completely clean. Running Solhint alone over a vulnerable vault in
 * eval/contracts/reentrancy.sol yields zero security findings.
 *
 * Every detector here works off the compiled AST rather than regex over
 * source, so comments and strings can't produce phantom matches, and each
 * finding carries a real line number and the exact source span as evidence.
 */

interface DetectorContext {
  compiled: CompiledContract;
  /** Names of modifiers defined in this file that appear to gate access. */
  accessControlModifiers: Set<string>;
  /** Byte ranges of every function definition, used to find the enclosing function. */
  functionRanges: Array<{ start: number; end: number; name: string }>;
}

type Detector = (ctx: DetectorContext) => VulnerabilityFinding[];

const VALUE_BEARING_CALLS = new Set(["call", "send", "transfer"]);
const ACCESS_CONTROL_HINTS = ["owner", "admin", "auth", "role", "governance", "only"];

function isStateWrite(node: any): boolean {
  return node?.nodeType === "Assignment" || node?.nodeType === "UnaryOperation";
}

/**
 * Resolves the base identifier an assignment targets, so `balances[msg.sender] -= x`
 * and `owner = x` both report the underlying state variable name.
 */
function assignmentTargetName(node: any): string | null {
  let target = node?.leftHandSide ?? node?.subExpression;
  while (target) {
    if (target.nodeType === "Identifier") return target.name ?? null;
    if (target.nodeType === "IndexAccess") target = target.baseExpression;
    else if (target.nodeType === "MemberAccess") target = target.expression;
    else return null;
  }
  return null;
}

/** Collects every node in a function body in source order. */
function bodyNodesInOrder(fn: any): any[] {
  const nodes: any[] = [];
  if (!fn?.body) return nodes;
  walkAst(fn.body, (n) => {
    if (typeof n?.src === "string") nodes.push(n);
  });
  return nodes.sort((a, b) => srcOffset(a) - srcOffset(b));
}

function srcOffset(node: any): number {
  const raw = typeof node?.src === "string" ? Number.parseInt(node.src.split(":")[0], 10) : NaN;
  return Number.isFinite(raw) ? raw : 0;
}

function functionsOf(ast: any): any[] {
  const fns: any[] = [];
  walkAst(ast, (n) => {
    if (n.nodeType === "FunctionDefinition") fns.push(n);
  });
  return fns;
}

function functionLabel(fn: any): string {
  if (fn.kind === "constructor") return "constructor";
  if (fn.kind === "fallback") return "fallback()";
  if (fn.kind === "receive") return "receive()";
  return `${fn.name}()`;
}

function hasAccessControl(fn: any, ctx: DetectorContext): boolean {
  // Modifier-based gating.
  for (const m of fn.modifiers ?? []) {
    const name = m.modifierName?.name ?? m.modifierName?.namePath ?? "";
    if (ctx.accessControlModifiers.has(name)) return true;
    if (ACCESS_CONTROL_HINTS.some((h) => name.toLowerCase().includes(h))) return true;
  }

  // Inline require(msg.sender == owner) / if (msg.sender != owner) revert.
  let gated = false;
  walkAst(fn, (n) => {
    if (gated) return;
    if (n.nodeType === "BinaryOperation" && (n.operator === "==" || n.operator === "!=")) {
      const text = `${JSON.stringify(n.leftExpression ?? {})}${JSON.stringify(n.rightExpression ?? {})}`;
      if (text.includes('"msg"') && text.includes('"sender"')) gated = true;
    }
  });
  return gated;
}

/** A modifier counts as access control if it compares msg.sender to something. */
function collectAccessControlModifiers(ast: any): Set<string> {
  const names = new Set<string>();
  walkAst(ast, (node) => {
    if (node.nodeType !== "ModifierDefinition") return;
    let comparesSender = false;
    walkAst(node, (n) => {
      if (n.nodeType === "MemberAccess" && n.memberName === "sender") comparesSender = true;
    });
    if (comparesSender || ACCESS_CONTROL_HINTS.some((h) => (node.name ?? "").toLowerCase().includes(h))) {
      names.add(node.name);
    }
  });
  return names;
}

function functionRangesOf(ast: any): Array<{ start: number; end: number; name: string }> {
  const ranges: Array<{ start: number; end: number; name: string }> = [];
  for (const fn of functionsOf(ast)) {
    const [start, length] = String(fn.src ?? "0:0:0").split(":").map((v) => Number.parseInt(v, 10));
    if (!Number.isFinite(start) || !Number.isFinite(length)) continue;
    ranges.push({ start, end: start + length, name: fn.name || fn.kind || "fallback" });
  }
  return ranges;
}

/** Smallest function whose source span contains the node. */
function enclosingFunctionName(ctx: DetectorContext, node: any): string | undefined {
  const offset = srcOffset(node);
  let best: { start: number; end: number; name: string } | undefined;
  for (const r of ctx.functionRanges) {
    if (offset >= r.start && offset < r.end && (!best || r.end - r.start < best.end - best.start)) {
      best = r;
    }
  }
  return best?.name;
}

function makeFinding(
  ctx: DetectorContext,
  args: {
    id: string;
    title: string;
    severity: Severity;
    swcId: string;
    node: any;
    explanation: string;
    risk: string;
    recommendedFix: string;
  }
): VulnerabilityFinding {
  return {
    id: args.id,
    title: args.title,
    severity: args.severity,
    swcId: args.swcId,
    line: srcToLine(ctx.compiled.lineIndex, args.node?.src),
    functionName: enclosingFunctionName(ctx, args.node),
    evidence: srcToSnippet(ctx.compiled.sourceCode, args.node?.src),
    explanation: args.explanation,
    risk: args.risk,
    recommendedFix: args.recommendedFix,
    source: "detector",
  };
}

/**
 * SWC-107: state written after a value-bearing external call.
 * This is the checks-effects-interactions violation Solhint's own rule misses
 * for `.call{value:}()`.
 */
const detectReentrancy: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];

  for (const fn of functionsOf(ctx.compiled.ast)) {
    const ordered = bodyNodesInOrder(fn);

    let firstCallOffset = Number.POSITIVE_INFINITY;
    let callNode: any = null;

    for (const node of ordered) {
      if (node.nodeType === "MemberAccess" && VALUE_BEARING_CALLS.has(node.memberName)) {
        const offset = srcOffset(node);
        if (offset < firstCallOffset) {
          firstCallOffset = offset;
          callNode = node;
        }
      }
    }

    if (!callNode) continue;

    const laterWrite = ordered.find(
      (n) => isStateWrite(n) && srcOffset(n) > firstCallOffset && assignmentTargetName(n)
    );
    if (!laterWrite) continue;

    // A local variable written after the call is fine; only persistent state matters.
    const targetName = assignmentTargetName(laterWrite);
    const isStateVar = (ctx.compiled.ast ? stateVariableNames(ctx.compiled.ast) : new Set()).has(
      targetName ?? ""
    );
    if (!isStateVar) continue;

    findings.push(
      makeFinding(ctx, {
        id: `reentrancy-${fn.name || fn.kind}`,
        title: `Reentrancy: state written after external call in ${functionLabel(fn)}`,
        severity: "critical",
        swcId: "SWC-107",
        node: laterWrite,
        explanation:
          `${functionLabel(fn)} performs an external call (\`.${callNode.memberName}\`) and only afterwards ` +
          `updates the state variable \`${targetName}\`. Because the callee receives control before that ` +
          `update lands, a malicious contract's receive()/fallback() can call back into ${functionLabel(fn)} ` +
          `while the pre-call state still says it is owed funds.`,
        risk:
          "An attacker can re-enter and repeat the withdrawal before their balance is debited, draining the " +
          "contract of funds belonging to other users.",
        recommendedFix:
          `Apply checks-effects-interactions: move the \`${targetName}\` update above the external call, ` +
          "and/or guard the function with a reentrancy mutex such as OpenZeppelin's `nonReentrant`.",
      })
    );
  }

  return findings;
};

function stateVariableNames(ast: any): Set<string> {
  const names = new Set<string>();
  walkAst(ast, (n) => {
    if (n.nodeType === "VariableDeclaration" && n.stateVariable) names.add(n.name);
  });
  return names;
}

/** SWC-104: return value of a low-level call ignored. */
const detectUncheckedCall: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];

  walkAst(ctx.compiled.ast, (node) => {
    if (node.nodeType !== "ExpressionStatement") return;
    const expr = node.expression;
    if (expr?.nodeType !== "FunctionCall") return;

    let callee = expr.expression;
    // Unwrap `.call{value: x}` — the options wrapper sits between the call and the member access.
    if (callee?.nodeType === "FunctionCallOptions") callee = callee.expression;
    if (callee?.nodeType !== "MemberAccess") return;
    if (!["call", "delegatecall", "staticcall", "send"].includes(callee.memberName)) return;

    // An ExpressionStatement means the boolean result was discarded outright:
    // a checked call appears as a VariableDeclarationStatement or inside require().
    findings.push(
      makeFinding(ctx, {
        id: `unchecked-call-${srcOffset(node)}`,
        title: `Unchecked return value from low-level \`.${callee.memberName}\``,
        severity: "medium",
        swcId: "SWC-104",
        node,
        explanation:
          `The result of \`.${callee.memberName}\` is discarded. Low-level calls do not revert when the ` +
          "callee fails — they return `false` — so this statement silently continues on failure.",
        risk:
          "A failed transfer or call is treated as success, so bookkeeping (balances, 'paid' flags, " +
          "accounting) diverges from what actually happened on-chain.",
        recommendedFix:
          `Capture and check the result: \`(bool ok, ) = target.${callee.memberName}{...}(...); require(ok, "call failed");\``,
      })
    );
  });

  return findings;
};

/** SWC-115: tx.origin used for authorization. */
const detectTxOrigin: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];

  walkAst(ctx.compiled.ast, (node) => {
    if (node.nodeType !== "MemberAccess" || node.memberName !== "origin") return;
    if (node.expression?.name !== "tx") return;

    findings.push(
      makeFinding(ctx, {
        id: `tx-origin-${srcOffset(node)}`,
        title: "Authorization via `tx.origin`",
        severity: "high",
        swcId: "SWC-115",
        node,
        explanation:
          "`tx.origin` is the externally-owned account that started the transaction, not the immediate " +
          "caller. Any contract the victim interacts with can forward a call that still satisfies a " +
          "`tx.origin` check.",
        risk:
          "A phishing contract can trick the owner into a transaction that passes this check, letting the " +
          "attacker perform privileged actions as the owner.",
        recommendedFix: "Use `msg.sender` for authorization instead of `tx.origin`.",
      })
    );
  });

  return findings;
};

/** SWC-112: delegatecall to an address the caller controls. */
const detectArbitraryDelegatecall: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];

  for (const fn of functionsOf(ctx.compiled.ast)) {
    const paramNames = new Set<string>(
      (fn.parameters?.parameters ?? []).map((p: any) => p.name).filter(Boolean)
    );
    if (paramNames.size === 0) continue;

    walkAst(fn, (node) => {
      if (node.nodeType !== "MemberAccess" || node.memberName !== "delegatecall") return;

      // Is the delegatecall target derived from a function parameter?
      let targetIsParam = false;
      walkAst(node.expression ?? {}, (n) => {
        if (n.nodeType === "Identifier" && paramNames.has(n.name)) targetIsParam = true;
      });
      if (!targetIsParam) return;

      findings.push(
        makeFinding(ctx, {
          id: `arbitrary-delegatecall-${srcOffset(node)}`,
          title: `\`delegatecall\` to a caller-supplied address in ${functionLabel(fn)}`,
          severity: "critical",
          swcId: "SWC-112",
          node,
          explanation:
            "`delegatecall` executes the target's bytecode in THIS contract's storage context. The target " +
            `here comes from a parameter of ${functionLabel(fn)}, so the caller chooses whose code runs ` +
            "against this contract's storage.",
          risk:
            "An attacker can point this at a contract that overwrites any storage slot — including the " +
            "owner/admin slot — taking full control, or that calls `selfdestruct` to brick the contract.",
          recommendedFix:
            "Delegate only to a fixed, audited implementation address (e.g. an `immutable` set at " +
            "construction), or validate the target against an explicit allowlist.",
        })
      );
    });
  }

  return findings;
};

/** SWC-106: selfdestruct reachable without access control. */
const detectUnprotectedSelfdestruct: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];

  for (const fn of functionsOf(ctx.compiled.ast)) {
    if (hasAccessControl(fn, ctx)) continue;

    walkAst(fn, (node) => {
      const name = node?.nodeType === "Identifier" ? node.name : null;
      if (name !== "selfdestruct" && name !== "suicide") return;

      findings.push(
        makeFinding(ctx, {
          id: `unprotected-selfdestruct-${srcOffset(node)}`,
          title: `Unprotected \`selfdestruct\` in ${functionLabel(fn)}`,
          severity: "critical",
          swcId: "SWC-106",
          node,
          explanation: `${functionLabel(fn)} calls \`selfdestruct\` with no access-control check on the caller.`,
          risk:
            "Any account can permanently destroy the contract and force-send its balance, bricking the " +
            "protocol for every user.",
          recommendedFix:
            "Gate the function behind an owner/role check, or remove `selfdestruct` entirely — it is " +
            "deprecated as of EIP-6780.",
        })
      );
    });
  }

  return findings;
};

/** SWC-105: value-transferring function with no caller restriction. */
const detectUnprotectedWithdrawal: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  const stateVars = stateVariableNames(ctx.compiled.ast);

  for (const fn of functionsOf(ctx.compiled.ast)) {
    if (fn.kind === "constructor") continue;
    if (!["public", "external"].includes(fn.visibility)) continue;
    if (hasAccessControl(fn, ctx)) continue;

    let transferNode: any = null;
    let sendsWholeBalance = false;
    let readsCallerBalance = false;

    walkAst(fn, (node) => {
      if (node.nodeType === "MemberAccess" && VALUE_BEARING_CALLS.has(node.memberName)) {
        transferNode = transferNode ?? node;
      }
      // `address(this).balance` — sending the entire pot rather than the caller's share.
      if (node.nodeType === "MemberAccess" && node.memberName === "balance") {
        sendsWholeBalance = true;
      }
      // Reading a per-caller ledger (balances[msg.sender]) means the amount is bounded
      // by the caller's own deposits, so an open withdraw() is by design.
      if (node.nodeType === "IndexAccess") {
        const base = node.baseExpression?.name;
        if (base && stateVars.has(base)) readsCallerBalance = true;
      }
    });

    if (!transferNode || !sendsWholeBalance || readsCallerBalance) continue;

    findings.push(
      makeFinding(ctx, {
        id: `unprotected-withdrawal-${fn.name || fn.kind}`,
        title: `Unprotected withdrawal in ${functionLabel(fn)}`,
        severity: "critical",
        swcId: "SWC-105",
        node: transferNode,
        explanation:
          `${functionLabel(fn)} is ${fn.visibility}, transfers the contract's entire balance, and has no ` +
          "owner or role check on the caller.",
        risk: "Any account can call this and drain every deposit held by the contract.",
        recommendedFix:
          "Restrict the function with an ownership/role modifier (e.g. OpenZeppelin `onlyOwner`), or pay " +
          "out only the caller's own recorded balance.",
      })
    );
  }

  return findings;
};

/** SWC-101: arithmetic deliberately opted out of 0.8+ overflow checks. */
const detectUncheckedArithmetic: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  const stateVars = stateVariableNames(ctx.compiled.ast);

  walkAst(ctx.compiled.ast, (node) => {
    if (node.nodeType !== "UncheckedBlock") return;

    let touchesState: string | null = null;
    walkAst(node, (n) => {
      if (touchesState) return;
      if (n.nodeType === "Assignment" && ["-=", "+=", "*="].includes(n.operator)) {
        const target = assignmentTargetName(n);
        if (target && stateVars.has(target)) touchesState = target;
      }
    });

    if (!touchesState) return;

    findings.push(
      makeFinding(ctx, {
        id: `unchecked-arithmetic-${srcOffset(node)}`,
        title: "State arithmetic inside an `unchecked` block",
        severity: "high",
        swcId: "SWC-101",
        node,
        explanation:
          `This \`unchecked\` block mutates the state variable \`${touchesState}\`, opting out of the ` +
          "overflow/underflow reverts Solidity 0.8+ inserts by default.",
        risk:
          "A subtraction that goes below zero wraps to an enormous value (or an addition wraps to near " +
          "zero), corrupting balances and potentially minting value out of nothing.",
        recommendedFix:
          "Remove the `unchecked` wrapper, or prove the bound first with an explicit `require` " +
          "(e.g. `require(balances[msg.sender] >= amount)`) before entering it.",
      })
    );
  });

  return findings;
};


// ---------------------------------------------------------------------------
// Additional detectors. Each uses a conservative trigger so ordinary code does
// not match. They are heuristics over the AST and are documented as such.
// ---------------------------------------------------------------------------

/** True when any node under `root` satisfies `pred`. */
function anyNode(root: any, pred: (n: any) => boolean): boolean {
  let found = false;
  walkAst(root, (n) => {
    if (!found && pred(n)) found = true;
  });
  return found;
}

const BLOCK_RANDOM_MEMBERS = new Set(["timestamp", "difficulty", "prevrandao"]);

/** A block attribute that a block producer can influence: timestamp, difficulty, prevrandao, or blockhash. */
function isBlockAttribute(n: any): boolean {
  if (n?.nodeType === "MemberAccess" && n.expression?.name === "block") {
    return BLOCK_RANDOM_MEMBERS.has(n.memberName) || n.memberName === "blockhash";
  }
  return n?.nodeType === "FunctionCall" && n.expression?.name === "blockhash";
}

function isTimestamp(n: any): boolean {
  return (n?.nodeType === "MemberAccess" && n.expression?.name === "block" && n.memberName === "timestamp") ||
    (n?.nodeType === "Identifier" && n.name === "now");
}

/** SWC-120: a hash built from block values is used as a random number. */
const detectWeakRandomness: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  walkAst(ctx.compiled.ast, (node) => {
    if (node.nodeType !== "FunctionCall" || node.expression?.name !== "keccak256") return;
    if (!anyNode(node.arguments ?? [], isBlockAttribute)) return;
    findings.push(
      makeFinding(ctx, {
        id: `weak-randomness-${srcOffset(node)}`,
        title: "Randomness derived from block values",
        severity: "high",
        swcId: "SWC-120",
        node,
        explanation:
          "A hash is built from block attributes such as `block.timestamp`, `block.difficulty`, `prevrandao` or " +
          "`blockhash`. Block producers can influence these values, and other contracts can compute the same result.",
        risk: "The outcome can be predicted or biased, so an attacker can act only when the result favours them.",
        recommendedFix: "Use a verifiable randomness source (for example Chainlink VRF) or a commit-reveal scheme.",
      })
    );
  });
  return findings;
};

/** SWC-116: exact comparison or modulus on block.timestamp. */
const detectTimestampDependence: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  walkAst(ctx.compiled.ast, (node) => {
    if (node.nodeType !== "BinaryOperation") return;
    const exact = node.operator === "==" || node.operator === "!=" || node.operator === "%";
    if (!exact) return;
    if (!(isTimestamp(node.leftExpression) || isTimestamp(node.rightExpression))) return;
    findings.push(
      makeFinding(ctx, {
        id: `timestamp-dependence-${srcOffset(node)}`,
        title: "Exact comparison on `block.timestamp`",
        severity: "low",
        swcId: "SWC-116",
        node,
        explanation:
          "The contract compares `block.timestamp` exactly, or takes it modulo a value. A block producer can shift the " +
          "timestamp within a small window, so an exact match is not a reliable condition.",
        risk: "A block producer can time a transaction to satisfy the condition, biasing the outcome.",
        recommendedFix: "Compare against a window (for example `>=` a deadline) instead of an exact value, and avoid timestamps for valuable outcomes.",
      })
    );
  });
  return findings;
};

const LOOP_KINDS = new Set(["ForStatement", "WhileStatement", "DoWhileStatement"]);

/** A value transfer or external contract call. */
function isExternalValueOrCall(n: any): boolean {
  if (n?.nodeType === "FunctionCallOptions" && (n.names ?? []).includes("value")) return true;
  if (n?.nodeType !== "MemberAccess") return false;
  const t = String(n.expression?.typeDescriptions?.typeString ?? "");
  if (["transfer", "send", "call"].includes(n.memberName) && t.startsWith("address")) return true;
  return t.startsWith("contract ") || t.startsWith("interface ");
}

/** SWC-113: a loop that transfers or calls out on each iteration, so one failure stops the whole loop. */
const detectDosFailedCall: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  walkAst(ctx.compiled.ast, (node) => {
    if (!LOOP_KINDS.has(node.nodeType)) return;
    const body = node.body;
    if (!anyNode(body, isExternalValueOrCall)) return;
    findings.push(
      makeFinding(ctx, {
        id: `dos-failed-call-${srcOffset(node)}`,
        title: "Loop with an external call that can revert",
        severity: "medium",
        swcId: "SWC-113",
        node,
        explanation:
          "A loop sends Ether or calls another contract on each iteration. If one call reverts, the whole loop reverts, " +
          "so one recipient can block every payment after it.",
        risk: "A single recipient that always reverts can stop payouts for everyone.",
        recommendedFix: "Use a pull pattern: record what each recipient is owed and let each one withdraw it.",
      })
    );
  });
  return findings;
};

/**
 * SWC-128: a loop bounded by the length of a storage array that writes state or
 * makes calls. The cost grows with the array, so it can exceed the block gas limit.
 */
const detectDosGasLimit: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  const stateNames = stateVariableNames(ctx.compiled.ast);
  walkAst(ctx.compiled.ast, (node) => {
    if (!LOOP_KINDS.has(node.nodeType)) return;
    const boundedByStorage = anyNode(node.condition, (n) =>
      n?.nodeType === "MemberAccess" && n.memberName === "length" && n.expression?.nodeType === "Identifier" && stateNames.has(n.expression.name)
    );
    if (!boundedByStorage) return;
    // Only writes to storage count: `total += x` on a local variable does not grow the cost.
    const doesWork = anyNode(node.body, (n) =>
      (n?.nodeType === "Assignment" && stateNames.has(assignmentTargetName(n) ?? "")) || isExternalValueOrCall(n)
    );
    if (!doesWork) return;
    // A loop with an external call is reported as SWC-113 instead, to avoid counting it twice.
    if (anyNode(node.body, isExternalValueOrCall)) return;
    findings.push(
      makeFinding(ctx, {
        id: `dos-gas-limit-${srcOffset(node)}`,
        title: "Loop over an unbounded storage array",
        severity: "medium",
        swcId: "SWC-128",
        node,
        explanation:
          "A loop runs once per element of a storage array that can grow without a limit. Each element adds gas, so the " +
          "loop can eventually exceed the block gas limit and never complete.",
        risk: "The function becomes impossible to call once the array is large enough.",
        recommendedFix: "Cap the array size, process it in batches, or let each user claim their own share.",
      })
    );
  });
  return findings;
};

/**
 * SWC-114 (heuristic): a payout is guarded by a hash comparison. The first
 * transaction that reveals the answer can be copied from the mempool by someone
 * who pays a higher fee.
 */
const detectFrontRunningReward: Detector = (ctx) => {
  const findings: VulnerabilityFinding[] = [];
  for (const fn of functionsOf(ctx.compiled.ast)) {
    if (!fn.body) continue;
    const paysOut = anyNode(fn.body, (n) =>
      n?.nodeType === "FunctionCallOptions" && (n.names ?? []).includes("value") ||
      (n?.nodeType === "MemberAccess" && ["transfer", "send"].includes(n.memberName) && String(n.expression?.typeDescriptions?.typeString ?? "").startsWith("address"))
    );
    if (!paysOut) continue;
    walkAst(fn.body, (node) => {
      const isGuard = (node.nodeType === "FunctionCall" && node.expression?.name === "require" && anyNode(node.arguments?.[0], (n) => n?.nodeType === "FunctionCall" && n.expression?.name === "keccak256")) ||
        (node.nodeType === "IfStatement" && anyNode(node.condition, (n) => n?.nodeType === "FunctionCall" && n.expression?.name === "keccak256"));
      if (!isGuard) return;
      findings.push(
        makeFinding(ctx, {
          id: `front-running-${srcOffset(node)}`,
          title: "Payout guarded by a hash check (possible front-running)",
          severity: "medium",
          swcId: "SWC-114",
          node,
          explanation:
            "This function pays out after checking a hash of an answer. Heuristic: the answer is visible in the pending " +
            "transaction, so someone can copy it with a higher fee and take the reward first.",
          risk: "The reward can go to whoever pays more gas, not to the intended solver.",
          recommendedFix: "Use a commit-reveal scheme, so the answer is committed first and revealed later.",
        })
      );
    });
  }
  return findings;
};

const DETECTORS: Detector[] = [
  detectReentrancy,
  detectUncheckedCall,
  detectTxOrigin,
  detectArbitraryDelegatecall,
  detectUnprotectedSelfdestruct,
  detectUnprotectedWithdrawal,
  detectUncheckedArithmetic,
  detectWeakRandomness,
  detectTimestampDependence,
  detectDosFailedCall,
  detectDosGasLimit,
  detectFrontRunningReward,
];

/**
 * Runs every AST detector. Returns [] when the source didn't compile — the
 * detectors need a real AST, and guessing from raw text is exactly the kind of
 * false-positive source this layer exists to avoid.
 */
export function runDetectors(compiled: CompiledContract): VulnerabilityFinding[] {
  if (!compiled.ast) return [];

  const ctx: DetectorContext = {
    compiled,
    accessControlModifiers: collectAccessControlModifiers(compiled.ast),
    functionRanges: functionRangesOf(compiled.ast),
  };

  const findings: VulnerabilityFinding[] = [];
  for (const detector of DETECTORS) {
    try {
      findings.push(...detector(ctx));
    } catch (err) {
      console.error(`[detectors] ${detector.name} failed:`, (err as Error).message);
    }
  }

  // Stable order: worst first, then by line, so output doesn't churn between runs.
  const rank: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, informational: 1, gas: 0 };
  return findings.sort(
    (a, b) => (rank[b.severity] ?? 0) - (rank[a.severity] ?? 0) || (a.line ?? 0) - (b.line ?? 0)
  );
}
