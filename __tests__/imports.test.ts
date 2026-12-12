import { describe, expect, it } from "vitest";
import { resolveImport } from "@/lib/imports";
import { compileToAst } from "@/lib/ast-parser";
import { summarizeContract } from "@/lib/summary";

describe("resolveImport", () => {
  it("reads an allowlisted OpenZeppelin file from node_modules", () => {
    const r = resolveImport("@openzeppelin/contracts/access/Ownable.sol");
    expect("contents" in r && r.contents).toMatch(/contract Ownable/);
  });

  it("refuses path traversal and absolute paths", () => {
    expect("error" in resolveImport("../../etc/passwd.sol")).toBe(true);
    expect("error" in resolveImport("/etc/passwd.sol")).toBe(true);
    expect("error" in resolveImport("@openzeppelin/contracts/../../../../etc/passwd.sol")).toBe(true);
    expect("error" in resolveImport("@openzeppelin\\contracts\\x.sol")).toBe(true);
  });

  it("refuses a package the project does not declare", () => {
    const r = resolveImport("some-unlisted-package/index.sol");
    expect("error" in r && r.error).toMatch(/not a dependency/);
  });

  it("refuses non-Solidity files and null bytes", () => {
    expect("error" in resolveImport("@openzeppelin/contracts/package.json")).toBe(true);
    expect("error" in resolveImport("@openzeppelin/contracts/x.sol\0")).toBe(true);
  });

  it("explains how to fix a missing allowlisted file", () => {
    const r = resolveImport("@openzeppelin/contracts/does/not/exist.sol");
    expect("error" in r && r.error).toMatch(/Source not found/);
  });
});

describe("contracts that import OpenZeppelin", () => {
  const SRC = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "@openzeppelin/contracts/access/Ownable.sol";
contract Treasury is Ownable {
    uint256 public total;
    constructor() Ownable(msg.sender) {}
    function setTotal(uint256 v) external onlyOwner { total = v; }
    function read() external view returns (uint256) { return total; }
}`;

  it("compiles and produces an AST", async () => {
    const c = await compileToAst(SRC);
    expect(c.compileError).toBeUndefined();
    expect(c.ast).not.toBeNull();
  });

  it("derives Owner from the imported Ownable modifier, as inherited", async () => {
    const s = await summarizeContract(SRC);
    expect(s.imports).toEqual(["@openzeppelin/contracts/access/Ownable.sol"]);
    expect(s.roles).toEqual(["Owner"]);
    const cell = s.permissionMatrix.entries.find((e) => e.functionName === "setTotal" && e.role === "Owner");
    expect(cell?.status).toBe("inherited");
    expect(s.permissionMatrix.entries.find((e) => e.functionName === "read" && e.role === "Any other address")?.status).toBe("publicly-accessible");
  });

  it("reports a missing import as a compile error that names it", async () => {
    const c = await compileToAst(`import "some-unlisted-package/index.sol";\ncontract X {}`);
    expect(c.ast).toBeNull();
    expect(c.compileError).toMatch(/some-unlisted-package\/index\.sol/);
  });
});

describe("more packages on the allowlist", () => {
  it("resolves a solmate file", () => {
    const r = resolveImport("solmate/tokens/ERC20.sol");
    expect("contents" in r && r.contents).toMatch(/abstract contract ERC20/);
  });
  it("compiles a contract that imports solmate", async () => {
    const src = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "solmate/tokens/ERC20.sol";
contract Token is ERC20 {
    constructor() ERC20("T", "T", 18) {}
}`;
    const c = await compileToAst(src);
    expect(c.compileError).toBeUndefined();
  });
});

describe("any declared dependency", () => {
  it("resolves a Chainlink file, which has no src/ folder in its import path", async () => {
    const src = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "@chainlink/contracts/src/v0.8/shared/access/ConfirmedOwner.sol";
contract Oracle is ConfirmedOwner {
    constructor() ConfirmedOwner(msg.sender) {}
}`;
    const c = await compileToAst(src);
    expect(c.compileError).toBeUndefined();
  });

  it("resolves a package's src/ folder when the import omits it", () => {
    const r = resolveImport("forge-std/Test.sol");
    expect("contents" in r).toBe(true);
  });
});

