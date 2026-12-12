/**
 * Output of the contract summarizer. Every fact here is derived from the
 * compiled AST (solc-js). The optional LLM pass may rewrite prose fields only;
 * it never adds or removes facts, roles or permissions.
 */

export type PermissionStatus =
  | "explicitly-authorized"
  | "explicitly-denied"
  | "publicly-accessible"
  | "inherited"
  | "conditional"
  | "unknown";

export interface SourceEvidence {
  /** 1-based line of the construct that establishes the permission, if known. */
  line?: number;
  /** Exact source text of the guard (require / if / modifier invocation). */
  snippet: string;
}

export interface PermissionEntry {
  role: string;
  functionName: string;
  /** Human-readable access condition, e.g. "msg.sender == owner". */
  accessCondition: string;
  status: PermissionStatus;
  confidence: "high" | "medium" | "low";
  evidence: SourceEvidence | null;
  explanation: string;
}

export interface PermissionMatrix {
  /** Column headers: every discovered role plus "Any other address". */
  roles: string[];
  /** Row labels: externally callable functions. */
  actions: string[];
  /** One entry per (action, role). */
  entries: PermissionEntry[];
}

export interface ParameterSummary {
  name: string;
  type: string;
}

export interface FunctionSummary {
  name: string;
  kind: "function" | "constructor" | "fallback" | "receive";
  visibility: string;
  stateMutability: string;
  parameters: ParameterSummary[];
  returns: string[];
  modifiers: string[];
  line?: number;
  readsState: string[];
  writesState: string[];
  isPayable: boolean;
  /** Ether leaves the contract via transfer/send or a value-bearing call. */
  transfersEther: boolean;
  /** Token movement detected by transfer/transferFrom on a non-address receiver. */
  transfersTokens: boolean;
  emitsEvents: string[];
  externalCalls: Array<{ target: string; memberName: string; line?: number }>;
  /** Short, deterministic description of who may call the function. */
  accessSummary: string;
  /** Deterministic Simple-English explanation. */
  explanation: string;
}

export interface StateVariableSummary {
  name: string;
  type: string;
  visibility: string;
  isConstant: boolean;
  isImmutable: boolean;
  line?: number;
  explanation: string;
}

export interface EventSummary {
  name: string;
  parameters: string[];
}

export interface ExternalInteraction {
  function: string;
  /** Declared type of the called contract, or "address" when untyped. */
  target: string;
  memberName: string;
  line?: number;
}

export interface SecurityObservation {
  severityHint: "note" | "review";
  text: string;
  line?: number;
  /** Set when the observation is backed by a detector-style AST pattern. */
  functionName?: string;
}

export interface ContractSummary {
  contractName: string | null;
  /** All non-abstract, non-interface, non-library contracts in the source file. */
  contractsInFile: string[];
  solidityVersion: string | null;
  imports: string[];
  inheritance: string[];
  overview: string;
  businessCapabilities: string[];
  functions: FunctionSummary[];
  stateVariables: StateVariableSummary[];
  modifiers: Array<{ name: string; line?: number; explanation: string }>;
  events: EventSummary[];
  roles: string[];
  permissionMatrix: PermissionMatrix;
  financialOperations: {
    payableFunctions: string[];
    etherTransfers: string[];
    tokenTransfers: string[];
  };
  externalInteractions: ExternalInteraction[];
  upgradeability: { isUpgradeable: boolean; indicators: string[] };
  accessControlMechanisms: string[];
  securityObservations: SecurityObservation[];
  limitations: string[];
  /** Set when the source did not compile; the summary is then mostly empty. */
  compileError?: string;
  narrative: {
    source: "deterministic" | "ai";
    providerId?: string;
    model?: string;
    /** Why the AI narrative was not used, when it was not. */
    fallbackReason?: string;
  };
}
