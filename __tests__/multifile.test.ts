import { describe, expect, it } from "vitest";
import { compileToAst } from "@/lib/ast-parser";
import { summarizeContract } from "@/lib/summary";
import { staticOnlyAnalyze } from "@/lib/engines";
import { parseEtherscanSourceField } from "@/lib/sources";

const BASE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
abstract contract Base {
    address public owner;
    constructor() { owner = msg.sender; }
    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
}`;

const VAULT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "./Base.sol";
contract Vault is Base {
    uint256 public total;
    function setTotal(uint256 v) external onlyOwner { total = v; }
}`;

const FILES = { "contracts/Base.sol": BASE, "contracts/Vault.sol": VAULT };
const OPTIONS = { entryFile: "contracts/Vault.sol", files: FILES };

describe("multi-file contracts", () => {
  it("compiles the entry file with its relative import from another file", async () => {
    const c = await compileToAst(VAULT, OPTIONS);
    expect(c.compileError).toBeUndefined();
    expect(c.ast).not.toBeNull();
    expect(c.importedAsts?.length).toBeGreaterThan(0);
  });

  it("finds the modifier and owner variable in the other file", async () => {
    const s = await summarizeContract(VAULT, { compile: OPTIONS });
    expect(s.compileError).toBeUndefined();
    expect(s.roles).toEqual(["Owner"]);
    // Defined in this bundle, not inherited from a package, so it is not labelled "inherited".
    const cell = s.permissionMatrix.entries.find((e) => e.functionName === "setTotal" && e.role === "Owner");
    expect(cell?.status).toBe("explicitly-authorized");
  });

  it("reports a missing file in the bundle by name", async () => {
    const c = await compileToAst(`import "./Missing.sol";\ncontract X {}`, { entryFile: "X.sol", files: { "X.sol": `import "./Missing.sol";\ncontract X {}` } });
    expect(c.ast).toBeNull();
    expect(c.compileError).toMatch(/Missing\.sol/);
  });

  it("refuses an unsafe file name in a bundle", async () => {
    const c = await compileToAst(VAULT, { entryFile: "contracts/Vault.sol", files: { "../evil.sol": "contract E {}" } });
    expect(c.compileError).toMatch(/not allowed/);
  });

  it("runs the static analysis on a bundle without errors", async () => {
    const r = await staticOnlyAnalyze(VAULT, OPTIONS);
    expect(r.astSummary.compileError).toBeUndefined();
    expect(r.meta.solhintStatus).toBeDefined();
  });

  it("goes from an Etherscan-format verification to a summary, keeping files separate", async () => {
    const raw = `{{"language":"Solidity","sources":${JSON.stringify({
      "contracts/Base.sol": { content: BASE },
      "contracts/Vault.sol": { content: VAULT },
    })}}}`;
    const bundle = parseEtherscanSourceField(raw, "Vault");
    expect(bundle.entryFile).toBe("contracts/Vault.sol");
    const sourceCode = bundle.files[bundle.entryFile];
    const s = await summarizeContract(sourceCode, { compile: { entryFile: bundle.entryFile, files: bundle.files } });
    expect(s.compileError).toBeUndefined();
    expect(s.contractName).toBe("Vault");
    expect(s.roles).toEqual(["Owner"]);
  });
});
