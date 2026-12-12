import type { FunctionSummary, StateVariableSummary } from "@/types/summary";
import type { FunctionAccess } from "./permissions";

/**
 * Plain-English descriptions that are generated from facts, not from the LLM.
 * The phrasing uses a fixed vocabulary keyed on function names and AST facts,
 * so the same contract always yields the same text. The LLM narrative (see
 * narrative.ts) can replace this prose, but only from these same facts.
 */

const PURPOSES: Array<[RegExp, string]> = [
  [/^transferOwnership|^changeOwner|^setOwner/i, "hands control of the contract to a new owner"],
  [/^(deposit|stake|fund|addFunds?)/i, "lets users add funds to the contract"],
  [/^(withdraw|redeem|claim|unstake|cashOut)/i, "lets users take funds out of the contract"],
  [/^(transfer|send|pay)/i, "moves value or tokens to another address"],
  [/^mint/i, "creates new tokens"],
  [/^burn/i, "destroys tokens"],
  [/^unpause/i, "resumes the contract after a pause"],
  [/^pause/i, "pauses the contract, stopping most operations"],
  [/^(approve|allow)/i, "sets how much another address may spend"],
  [/^(set|update|change|configure)/i, "changes a stored setting"],
  [/^(add|register|whitelist)/i, "adds an entry to a list"],
  [/^(remove|delete|revoke)/i, "removes an entry from a list or grant"],
  [/^upgrade/i, "changes the implementation the contract uses"],
  [/^(initialize|init)$/i, "sets up the initial state"],
  [/^(get|balanceOf|total|is|has|view)/i, "reads a value without changing anything"],
];

function purposeOf(name: string): string {
  for (const [pattern, text] of PURPOSES) if (pattern.test(name)) return text;
  return `performs the "${name}" operation`;
}

function listOrNone(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function describeFunction(fn: Omit<FunctionSummary, "explanation">, access: FunctionAccess): string {
  const parts: string[] = [];

  if (fn.kind === "constructor") parts.push("Runs once, when the contract is deployed.");
  else if (fn.kind === "receive") parts.push("Accepts plain Ether transfers sent to the contract.");
  else if (fn.kind === "fallback") parts.push("Handles calls that match no other function.");
  else parts.push(`${capitalize(purposeOf(fn.name))}.`);

  if (fn.kind !== "constructor") {
    parts.push(`Who can call it: ${fn.accessSummary}.`);
  }

  if (fn.isPayable && fn.kind === "function") parts.push("It accepts Ether sent with the call.");
  if (fn.transfersEther) parts.push("It sends Ether out of the contract.");
  if (fn.transfersTokens) parts.push("It moves tokens between addresses.");

  if (fn.writesState.length > 0) parts.push(`It changes stored data: ${listOrNone(fn.writesState)}.`);
  else if (fn.readsState.length > 0) parts.push(`It only reads stored data: ${listOrNone(fn.readsState)}.`);

  const lowLevel = fn.externalCalls.filter((c) => c.target === "address");
  const typed = [...new Set(fn.externalCalls.filter((c) => c.target !== "address").map((c) => c.target))];
  if (lowLevel.length > 0) parts.push("It makes a low-level call to an address, which does not revert on failure by itself.");
  if (typed.length > 0) parts.push(`It calls another contract: ${listOrNone(typed)}.`);

  if (access.conditions.length > 0) {
    parts.push(`Business conditions: ${listOrNone(access.conditions)}.`);
  }

  if (fn.emitsEvents.length > 0) parts.push(`It emits ${listOrNone(fn.emitsEvents)}.`);

  return parts.join(" ");
}

export function describeStateVariable(v: Omit<StateVariableSummary, "explanation">): string {
  const mapping = /^mapping\((.+)=>(.+)\)$/.exec(v.type.replace(/\s+/g, " ").replace(/\s*=>\s*/, "=>"));
  let text: string;
  if (mapping) {
    text = `A lookup table keyed by ${mapping[1].trim()}, holding ${mapping[2].trim()} values.`;
  } else {
    text = `Stores a value of type ${v.type}.`;
  }
  if (v.isConstant) text += " It is fixed at compile time.";
  if (v.isImmutable) text += " It is set once, in the constructor.";
  if (v.visibility === "public") text += " Anyone can read it through an automatic getter.";
  return text;
}

export function describeModifier(m: { name: string; snippet: string }): string {
  const firstLine = m.snippet.split("\n")[0].trim();
  return `Runs before the function body. Source begins: ${firstLine}`;
}

interface OverviewInput {
  contractName: string | null;
  functions: FunctionSummary[];
  stateVariables: StateVariableSummary[];
  roles: string[];
  accessMechanisms: string[];
  upgradeable: boolean;
  payableFunctions: string[];
  externalInteractions: Array<{ target: string }>;
}

/** Builds the overview paragraph and the list of capabilities it's made from. */
export function buildOverview(input: OverviewInput): { overview: string; capabilities: string[] } {
  const caps: string[] = [];
  const fnNames = input.functions.map((f) => f.name);

  const depositFns = input.payableFunctions.filter((n) => /deposit|stake|fund/i.test(n));
  if (depositFns.length > 0) caps.push(`lets users deposit Ether by calling ${listOrNone(depositFns)}`);
  else if (input.payableFunctions.length > 0) caps.push(`accepts Ether by calling ${listOrNone(input.payableFunctions)}`);

  const ledger = input.stateVariables.find(
    (v) => /^mapping\(address/.test(v.type.replace(/\s+/g, " ")) && /balance|deposit|stake|share|amount/i.test(v.name)
  );
  if (ledger) caps.push(`keeps a separate amount for each address in \`${ledger.name}\``);

  const withdrawFns = fnNames.filter((n) => /^(withdraw|redeem|claim|unstake|cashOut)/i.test(n));
  if (withdrawFns.length > 0) caps.push(`lets users take funds out by calling ${listOrNone(withdrawFns)}`);

  const transfers = input.functions.some((f) => f.transfersEther || f.transfersTokens);
  if (transfers && withdrawFns.length === 0) caps.push("moves Ether or tokens to other addresses");

  if (input.roles.length > 0) caps.push(`restricts some actions to ${listOrNone(input.roles)}`);
  else if (input.accessMechanisms.length === 0) caps.push("has no caller restrictions that could be detected");

  if (input.accessMechanisms.includes("pausable")) caps.push("can be paused");
  if (input.upgradeable) caps.push("is written to be upgraded");

  const targets = [...new Set(input.externalInteractions.map((e) => e.target).filter((t) => t !== "address"))];
  if (targets.length > 0) caps.push(`calls other contracts (${listOrNone(targets)})`);

  if (caps.length === 0) caps.push("holds state, with no business functions detected beyond its variables");

  const subject = input.contractName ? `The ${input.contractName} contract` : "This contract";
  return { overview: `${subject} ${listOrNone(caps)}.`, capabilities: caps };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
