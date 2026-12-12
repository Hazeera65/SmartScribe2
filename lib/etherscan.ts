const ETHERSCAN_V2_BASE = "https://api.etherscan.io/v2/api";

export interface FetchedContract {
  address: string;
  contractName: string;
  sourceCode: string;
  compilerVersion: string;
}

/**
 * Pulls verified Solidity source for a deployed contract via the Etherscan
 * V2 unified API (chainId-parameterized, covers most EVM chains with one key).
 * Multi-file "standard JSON" verified sources are flattened into one string
 * so the rest of the pipeline (Solhint, solc-js, embeddings) can treat every
 * contract the same way, whether pasted or fetched.
 */
export async function fetchVerifiedContract(
  address: string,
  chainId = 1
): Promise<FetchedContract> {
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
  const apiResult = data?.result;
  const apiMessage =
    typeof apiResult === "string"
      ? apiResult
      : typeof data?.message === "string" && data.message !== "NOTOK"
        ? data.message
        : "";

  if (
    String(data?.status) === "0" &&
    !Array.isArray(apiResult) &&
    !/not verified|source code not verified/i.test(apiMessage)
  ) {
    const detail = apiMessage.trim().slice(0, 300) || "unknown API error";
    throw new Error(`Etherscan API error: ${detail}`);
  }

  if (/not verified|source code not verified/i.test(apiMessage)) {
    throw new Error("Contract is not verified on this block explorer, or address is invalid.");
  }

  const result = Array.isArray(apiResult) ? apiResult[0] : undefined;
  if (!result || typeof result !== "object") {
    throw new Error("Etherscan returned an unexpected response while fetching contract source.");
  }
  if (typeof result.SourceCode !== "string") {
    throw new Error("Etherscan returned no contract source in its response.");
  }
  if (result.SourceCode === "") {
    throw new Error("Contract is not verified on this block explorer, or address is invalid.");
  }

  let sourceCode: string = result.SourceCode;

  // Multi-file verified sources come back either double-JSON-wrapped
  // ({{...}}) or as a plain JSON object of {path: {content}} — Etherscan's
  // API is inconsistent about the double braces, so both are handled.
  if (sourceCode.trim().startsWith("{")) {
    try {
      const unwrapped = sourceCode.trim().startsWith("{{")
        ? sourceCode.trim().slice(1, -1)
        : sourceCode;
      const parsed = JSON.parse(unwrapped);
      const files = parsed.sources ?? parsed;
      sourceCode = Object.entries(files)
        .map(([path, file]: [string, any]) => `// ---- ${path} ----\n${file.content ?? ""}`)
        .join("\n\n");
    } catch {
      // Fall through and use the raw string — better than failing the fetch.
    }
  }

  return {
    address,
    contractName: result.ContractName || "UnknownContract",
    sourceCode,
    compilerVersion: result.CompilerVersion || "unknown",
  };
}
