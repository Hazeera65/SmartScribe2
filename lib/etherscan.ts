import { parseEtherscanSourceField, pickEntryFile } from "./sources";

const ETHERSCAN_V2_BASE = "https://api.etherscan.io/v2/api";

export interface FetchedContract {
  address: string;
  contractName: string;
  /** The file that defines the verified contract. */
  sourceCode: string;
  /** Every verified file, keyed by path. Imports between them resolve against this map. */
  files: Record<string, string>;
  entryFile: string;
  compilerVersion: string;
}

/**
 * Pulls verified Solidity source for a deployed contract via the Etherscan V2
 * unified API. Multi-file verifications are kept as separate files, so imports
 * between them resolve the way the compiler expects. Nothing is flattened.
 */
export async function fetchVerifiedContract(address: string, chainId = 1): Promise<FetchedContract> {
  const apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey) {
    throw new Error("ETHERSCAN_API_KEY is not set.");
  }

  const url = `${ETHERSCAN_V2_BASE}?chainid=${chainId}&module=contract&action=getsourcecode&address=${address}&apikey=${apiKey}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Etherscan request failed with status ${res.status}`);
  }

  const data = await res.json();
  const result = data?.result?.[0];

  if (!result || result.SourceCode === "") {
    throw new Error("Contract is not verified on this block explorer, or address is invalid.");
  }

  const contractName: string = result.ContractName || "UnknownContract";
  const bundle = parseEtherscanSourceField(result.SourceCode, contractName);
  const entryFile = bundle.entryFile ?? pickEntryFile(bundle.files, contractName);

  return {
    address,
    contractName,
    sourceCode: bundle.files[entryFile],
    files: bundle.files,
    entryFile,
    compilerVersion: result.CompilerVersion || "unknown",
  };
}
