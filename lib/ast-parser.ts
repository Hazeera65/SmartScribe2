import type { AstSummary } from "@/types/analysis";
import { buildLineIndex, srcToLine, type LineIndex } from "./source-map";

const SOURCE_KEY = "Contract.sol";

export interface CompiledContract {
  /** ASTs of the other files of a multi-file contract (empty for a single file). */
  importedAsts?: any[];
  ast: any | null;
  lineIndex: LineIndex;
  sourceCode: string;
  compileError?: string;
}

function detectPragmaVersion(sourceCode: string): string | null {
  const match = sourceCode.match(/pragma\s+solidity\s+([^;]+);/);
  return match ? match[1].trim() : null;
}

/**
 * Iterative pre-order walk over a solc AST.
 *
 * Deliberately not recursive: a large flattened multi-file contract (the shape
 * `lib/etherscan.ts` produces for verified sources) nests deeply enough that a
 * recursive walk can blow the call stack, and an analyzer that crashes on big
 * real-world contracts is worse than useless.
 */
export function walkAst(root: any, visit: (node: any) => void): void {
  if (!root || typeof root !== "object") return;

  const stack: any[] = [root];

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;

    if (!Array.isArray(node)) visit(node);

    for (const key of Object.keys(node)) {
      const value = (node as any)[key];
      if (value && typeof value === "object") stack.push(value);
    }
  }
}

/**
 * Compiles Solidity with solc-js and returns the raw AST plus a byte-offset
 * line index. Never throws — a compile failure is returned as `compileError`
 * so the rest of the pipeline (Solhint, RAG, LLM reasoning) can still run on
 * the raw source.
 */
export interface CompileOptions {
  /** Path of the entry file within `files`. Defaults to a generic name for a single file. */
  entryFile?: string;
  /** Other files of a multi-file contract, keyed by path. The entry file is `sourceCode`. */
  files?: Record<string, string>;
}

export async function compileToAst(sourceCode: string, options: CompileOptions = {}): Promise<CompiledContract> {
  const lineIndex = buildLineIndex(sourceCode);
  const base: CompiledContract = { ast: null, lineIndex, sourceCode };

  const entryKey = options.entryFile ?? SOURCE_KEY;
  const others = Object.fromEntries(Object.entries(options.files ?? {}).filter(([name]) => name !== entryKey));
  if (Object.keys(others).length > 0) {
    const { validateSourceFiles } = await import("./sources");
    const problem = validateSourceFiles({ ...others, [entryKey]: sourceCode });
    if (problem) return { ...base, compileError: problem };
  }

  try {
    const solcModule = await import("solc");
    const solc: any = (solcModule as any).default ?? solcModule;

    const sources: Record<string, { content: string }> = { [entryKey]: { content: sourceCode } };
    const outputSelection: Record<string, Record<string, string[]>> = { [entryKey]: { "": ["ast"] } };
    for (const [name, content] of Object.entries(others)) {
      sources[name] = { content };
      outputSelection[name] = { "": ["ast"] };
    }

    const input = {
      language: "Solidity",
      sources,
      // Only the submitted files' ASTs are emitted; imported packages are compiled but not emitted.
      settings: { outputSelection },
    };

    const { resolveImport } = await import("./imports");
    const output = JSON.parse(
      solc.compile(JSON.stringify(input), { import: (p: string) => resolveImport(p, process.cwd(), others) })
    );
    const ast = output.sources?.[entryKey]?.ast ?? null;
    const importedAsts = Object.keys(others)
      .map((name) => output.sources?.[name]?.ast)
      .filter(Boolean);

    if (!ast) {
      const fatal = (output.errors ?? []).filter((e: any) => e.severity === "error");
      return {
        ...base,
        compileError:
          fatal.length > 0
            ? fatal.map((e: any) => e.formattedMessage ?? e.message).join("\n")
            : "solc produced no AST for this source.",
      };
    }

    return { ...base, ast, importedAsts };
  } catch (err) {
    return { ...base, compileError: (err as Error).message };
  }
}

/** Builds the structural summary that gets handed to the LLM as evidence. */
export function summarizeAst(compiled: CompiledContract): AstSummary {
  const { ast, lineIndex, sourceCode, compileError } = compiled;

  const summary: AstSummary = {
    contractName: null,
    solidityVersion: detectPragmaVersion(sourceCode),
    functions: [],
    stateVariables: [],
    modifiers: [],
    inherits: [],
    usesExternalCalls: false,
    usesDelegateCall: false,
  };

  if (!ast) return { ...summary, compileError };

  let mainContract: any = null;
  walkAst(ast, (node) => {
    if (node.nodeType === "ContractDefinition" && node.contractKind === "contract" && !mainContract) {
      mainContract = node;
    }
  });

  if (mainContract) {
    summary.contractName = mainContract.name ?? null;
    summary.inherits = (mainContract.baseContracts ?? []).map(
      (b: any) => b.baseName?.name ?? b.baseName?.namePath ?? "unknown"
    );

    for (const node of mainContract.nodes ?? []) {
      if (node.nodeType === "FunctionDefinition") {
        summary.functions.push({
          name: node.name || node.kind || "fallback",
          visibility: node.visibility ?? "unknown",
          stateMutability: node.stateMutability ?? "unknown",
          line: srcToLine(lineIndex, node.src),
        });
      } else if (node.nodeType === "VariableDeclaration" && node.stateVariable) {
        summary.stateVariables.push({
          name: node.name,
          type: node.typeDescriptions?.typeString ?? "unknown",
          visibility: node.visibility ?? "internal",
        });
      } else if (node.nodeType === "ModifierDefinition") {
        summary.modifiers.push(node.name);
      }
    }
  }

  walkAst(ast, (node) => {
    if (node.nodeType === "MemberAccess") {
      if (node.memberName === "delegatecall") summary.usesDelegateCall = true;
      else if (["call", "staticcall", "send", "transfer"].includes(node.memberName)) {
        summary.usesExternalCalls = true;
      }
    }
  });

  return summary;
}

/** Convenience wrapper: compile + summarize in one call. */
export async function parseContractAst(sourceCode: string): Promise<AstSummary> {
  return summarizeAst(await compileToAst(sourceCode));
}
