import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchVerifiedContract } from "@/lib/etherscan";

const ADDRESS = `0x${"a".repeat(40)}`;

function mockEtherscan(result: unknown) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ status: "1", result: [result] }),
  }) as unknown as typeof fetch;
}

describe("fetchVerifiedContract", () => {
  beforeEach(() => {
    process.env.ETHERSCAN_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.ETHERSCAN_API_KEY;
  });

  it("throws a configuration error when the key is missing", async () => {
    delete process.env.ETHERSCAN_API_KEY;
    await expect(fetchVerifiedContract(ADDRESS)).rejects.toThrow(/ETHERSCAN_API_KEY is not set/);
  });

  it("returns single-file verified source as-is", async () => {
    mockEtherscan({
      SourceCode: "contract A { }",
      ContractName: "A",
      CompilerVersion: "v0.8.20+commit.a1b79de6",
    });

    const result = await fetchVerifiedContract(ADDRESS);
    expect(result.sourceCode).toBe("contract A { }");
    expect(result.contractName).toBe("A");
    expect(result.address).toBe(ADDRESS);
  });

  it("flattens double-brace-wrapped standard-JSON multi-file sources", async () => {
    // Etherscan wraps standard-JSON input in an EXTRA pair of braces, which is
    // not valid JSON until the outer pair is stripped.
    const standardJson = {
      language: "Solidity",
      sources: {
        "contracts/Token.sol": { content: "contract Token { }" },
        "contracts/Owner.sol": { content: "contract Owner { }" },
      },
    };
    mockEtherscan({
      SourceCode: `{${JSON.stringify(standardJson)}}`,
      ContractName: "Token",
      CompilerVersion: "v0.8.20",
    });

    const result = await fetchVerifiedContract(ADDRESS);
    expect(result.sourceCode).toContain("contracts/Token.sol");
    expect(result.sourceCode).toContain("contract Token { }");
    expect(result.sourceCode).toContain("contracts/Owner.sol");
    expect(result.sourceCode).toContain("contract Owner { }");
  });

  it("flattens a plain (single-brace) sources object too", async () => {
    // The API is inconsistent about the double braces, so both must work.
    mockEtherscan({
      SourceCode: JSON.stringify({
        "A.sol": { content: "contract A { }" },
        "B.sol": { content: "contract B { }" },
      }),
      ContractName: "A",
      CompilerVersion: "v0.8.20",
    });

    const result = await fetchVerifiedContract(ADDRESS);
    expect(result.sourceCode).toContain("contract A { }");
    expect(result.sourceCode).toContain("contract B { }");
  });

  it("falls back to the raw string when the JSON-looking source won't parse", async () => {
    // Better to hand the analyzer something than to fail the whole fetch.
    mockEtherscan({
      SourceCode: "{ this looks like json but isn't",
      ContractName: "Weird",
      CompilerVersion: "v0.8.20",
    });

    const result = await fetchVerifiedContract(ADDRESS);
    expect(result.sourceCode).toBe("{ this looks like json but isn't");
  });

  it("rejects an unverified contract with an actionable message", async () => {
    mockEtherscan({ SourceCode: "", ContractName: "", CompilerVersion: "" });
    await expect(fetchVerifiedContract(ADDRESS)).rejects.toThrow(/not verified/i);
  });

  it("reports Etherscan API errors instead of mislabeling them as unverified contracts", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: "0", message: "NOTOK", result: "Invalid API Key" }),
    }) as unknown as typeof fetch;

    await expect(fetchVerifiedContract(ADDRESS)).rejects.toThrow(
      /Etherscan API error: Invalid API Key/
    );
  });

  it("recognizes an unverified-contract API response", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: "0",
        message: "NOTOK",
        result: "Contract source code not verified",
      }),
    }) as unknown as typeof fetch;

    await expect(fetchVerifiedContract(ADDRESS)).rejects.toThrow(/not verified/i);
  });

  it("surfaces a non-OK HTTP response", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    }) as unknown as typeof fetch;

    await expect(fetchVerifiedContract(ADDRESS)).rejects.toThrow(/status 503/);
  });

  it("passes the chainId through to the V2 endpoint", async () => {
    mockEtherscan({ SourceCode: "contract A {}", ContractName: "A", CompilerVersion: "v0.8.20" });

    await fetchVerifiedContract(ADDRESS, 8453);

    const calledUrl = (global.fetch as any).mock.calls[0][0] as string;
    expect(calledUrl).toContain("chainid=8453");
    expect(calledUrl).toContain(`address=${ADDRESS}`);
  });

  it("defaults to mainnet", async () => {
    mockEtherscan({ SourceCode: "contract A {}", ContractName: "A", CompilerVersion: "v0.8.20" });
    await fetchVerifiedContract(ADDRESS);
    expect((global.fetch as any).mock.calls[0][0]).toContain("chainid=1");
  });
});
