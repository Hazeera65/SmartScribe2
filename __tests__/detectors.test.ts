import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compileToAst } from "@/lib/ast-parser";
import { runDetectors } from "@/lib/detectors";
import type { VulnerabilityFinding } from "@/types/analysis";

const CONTRACTS = path.join(__dirname, "../eval/contracts");

async function analyze(source: string): Promise<VulnerabilityFinding[]> {
  const compiled = await compileToAst(source);
  expect(compiled.compileError, `contract failed to compile: ${compiled.compileError}`).toBeUndefined();
  return runDetectors(compiled);
}

function fixture(name: string): string {
  return fs.readFileSync(path.join(CONTRACTS, name), "utf-8");
}

function swcIds(findings: VulnerabilityFinding[]): string[] {
  return findings.map((f) => f.swcId ?? "none");
}

describe("reentrancy detector (SWC-107)", () => {
  it("catches state written after a .call{value:} — the case Solhint's own rule misses", async () => {
    const findings = await analyze(fixture("reentrancy.sol"));
    const reentrancy = findings.find((f) => f.swcId === "SWC-107");

    expect(reentrancy).toBeDefined();
    expect(reentrancy!.severity).toBe("critical");
    // The state write is on line 18, after the external call on line 16.
    expect(reentrancy!.line).toBe(18);
    expect(reentrancy!.evidence).toContain("balances[msg.sender] -= amount");
  });

  it("does NOT flag checks-effects-interactions done correctly", async () => {
    const findings = await analyze(fixture("safe-vault.sol"));
    expect(swcIds(findings)).not.toContain("SWC-107");
  });

  it("ignores a local variable written after the call", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract LocalAfterCall {
    uint256 public total;
    function pay(address to, uint256 amount) external {
        total -= amount;
        (bool ok, ) = to.call{value: amount}("");
        uint256 receipt = amount + 1; // local, not persistent state
        require(ok && receipt > 0, "failed");
    }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-107");
  });

  it("flags .transfer followed by a state write too", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract TransferThenWrite {
    mapping(address => uint256) public bal;
    function withdraw() external {
        payable(msg.sender).transfer(bal[msg.sender]);
        bal[msg.sender] = 0;
    }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).toContain("SWC-107");
  });
});

describe("unchecked low-level call detector (SWC-104)", () => {
  it("flags a discarded .call return value", async () => {
    const findings = await analyze(fixture("unchecked-call.sol"));
    const unchecked = findings.find((f) => f.swcId === "SWC-104");

    expect(unchecked).toBeDefined();
    expect(unchecked!.line).toBe(11);
  });

  it("does not flag a call whose result is captured and required", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract CheckedCall {
    function pay(address to) external payable {
        (bool ok, ) = to.call{value: msg.value}("");
        require(ok, "failed");
    }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-104");
  });
});

describe("tx.origin detector (SWC-115)", () => {
  it("flags tx.origin used for authorization", async () => {
    const findings = await analyze(fixture("tx-origin-auth.sol"));
    const txOrigin = findings.find((f) => f.swcId === "SWC-115");

    expect(txOrigin).toBeDefined();
    expect(txOrigin!.severity).toBe("high");
    expect(txOrigin!.line).toBe(15);
  });

  it("does not flag msg.sender", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract MsgSenderAuth {
    address owner;
    function withdraw() external view {
        require(msg.sender == owner, "not owner");
    }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-115");
  });
});

describe("arbitrary delegatecall detector (SWC-112)", () => {
  it("flags delegatecall to a caller-supplied address", async () => {
    const findings = await analyze(fixture("delegatecall.sol"));
    const dc = findings.find((f) => f.swcId === "SWC-112");

    expect(dc).toBeDefined();
    expect(dc!.severity).toBe("critical");
  });

  it("does not flag delegatecall to a fixed immutable target", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract FixedDelegate {
    address public immutable impl;
    constructor(address i) { impl = i; }
    function run(bytes calldata data) external returns (bool ok) {
        (ok, ) = impl.delegatecall(data);
    }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-112");
  });
});

describe("unprotected selfdestruct detector (SWC-106)", () => {
  it("flags an ungated selfdestruct", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Kill {
    function kill() external { selfdestruct(payable(msg.sender)); }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).toContain("SWC-106");
  });

  it("does not flag one gated by an owner modifier", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract GuardedKill {
    address owner;
    modifier onlyOwner() { require(msg.sender == owner, "no"); _; }
    function kill() external onlyOwner { selfdestruct(payable(owner)); }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-106");
  });
});

describe("unprotected withdrawal detector (SWC-105)", () => {
  it("flags an open function that drains the whole balance", async () => {
    const findings = await analyze(fixture("access-control.sol"));
    const withdrawal = findings.find((f) => f.swcId === "SWC-105");

    expect(withdrawal).toBeDefined();
    expect(withdrawal!.severity).toBe("critical");
  });

  it("does not flag a per-caller withdraw bounded by the caller's own ledger", async () => {
    // An open withdraw() is correct by design when it only pays out what the
    // caller deposited — flagging it would be the classic false positive.
    const findings = await analyze(fixture("safe-vault.sol"));
    expect(swcIds(findings)).not.toContain("SWC-105");
  });

  it("does not flag a balance sweep gated by onlyOwner", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract OwnerSweep {
    address owner;
    modifier onlyOwner() { require(msg.sender == owner, "no"); _; }
    function sweep() external onlyOwner { payable(owner).transfer(address(this).balance); }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-105");
  });
});

describe("unchecked arithmetic detector (SWC-101)", () => {
  it("flags state arithmetic inside an unchecked block", async () => {
    const findings = await analyze(fixture("integer-overflow.sol"));
    const arith = findings.find((f) => f.swcId === "SWC-101");

    expect(arith).toBeDefined();
    expect(arith!.severity).toBe("high");
  });

  it("does not flag an unchecked block that only touches locals", async () => {
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract LocalUnchecked {
    function loop() external pure returns (uint256 sum) {
        for (uint256 i = 0; i < 10; ) {
            sum += i;
            unchecked { ++i; }
        }
    }
}`;
    const findings = await analyze(source);
    expect(swcIds(findings)).not.toContain("SWC-101");
  });
});

describe("runDetectors contract", () => {
  it("returns [] when the source does not compile, rather than guessing", async () => {
    const compiled = await compileToAst("this is not solidity at all");
    expect(compiled.compileError).toBeDefined();
    expect(runDetectors(compiled)).toEqual([]);
  });

  it("produces zero findings on the clean control contract", async () => {
    const findings = await analyze(fixture("safe-vault.sol"));
    expect(findings).toEqual([]);
  });

  it("orders findings worst-severity first", async () => {
    const findings = await analyze(fixture("unchecked-call.sol"));
    expect(findings.length).toBeGreaterThan(1);

    const rank: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, informational: 1, gas: 0 };
    for (let i = 1; i < findings.length; i++) {
      expect(rank[findings[i - 1].severity]).toBeGreaterThanOrEqual(rank[findings[i].severity]);
    }
  });

  it("tags every finding with a real line, evidence, and a fix", async () => {
    const findings = await analyze(fixture("reentrancy.sol"));
    for (const f of findings) {
      expect(f.line).toBeGreaterThan(0);
      expect(f.evidence.length).toBeGreaterThan(0);
      expect(f.recommendedFix.length).toBeGreaterThan(0);
      expect(f.source).toBe("detector");
    }
  });

  it("does not match vulnerability keywords appearing only in comments", async () => {
    // Regex-based scanners trip on this; an AST-based one must not.
    const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
/// This contract does NOT use tx.origin and has no selfdestruct or delegatecall.
/// Mentioning tx.origin, selfdestruct and delegatecall here must not trigger anything.
contract OnlyComments {
    uint256 public x;
    function set(uint256 v) external { x = v; }
}`;
    const findings = await analyze(source);
    expect(findings).toEqual([]);
  });
});
