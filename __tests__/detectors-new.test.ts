import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compileToAst } from "@/lib/ast-parser";
import { runDetectors } from "@/lib/detectors";

async function swcs(src: string): Promise<string[]> {
  const c = await compileToAst(src);
  if (c.compileError) throw new Error(`fixture did not compile: ${c.compileError}`);
  return runDetectors(c).map((f) => f.swcId ?? "");
}

const HEAD = "pragma solidity ^0.8.20;\n";

describe("SWC-120 weak randomness", () => {
  it("flags a hash of block values used as a random number", async () => {
    const src = HEAD + `contract Lottery {
  function draw() external view returns (uint256) {
    return uint256(keccak256(abi.encodePacked(block.timestamp, msg.sender))) % 10;
  }
}`;
    expect(await swcs(src)).toContain("SWC-120");
  });
  it("does not flag a deadline check on the timestamp", async () => {
    const src = HEAD + `contract Auction {
  uint256 public end;
  function open() external view returns (bool) { return block.timestamp >= end; }
}`;
    expect(await swcs(src)).not.toContain("SWC-120");
  });
});

describe("SWC-116 timestamp dependence", () => {
  it("flags an exact comparison on block.timestamp", async () => {
    const src = HEAD + `contract Game {
  function play() external view returns (bool) { return block.timestamp % 15 == 0; }
}`;
    const found = await swcs(src);
    expect(found).toContain("SWC-116");
    expect(found).not.toContain("SWC-120");
  });
  it("does not flag an ordering comparison", async () => {
    const src = HEAD + `contract Window {
  uint256 public end;
  function open() external view returns (bool) { return block.timestamp < end; }
}`;
    expect(await swcs(src)).not.toContain("SWC-116");
  });
});

describe("SWC-113 failed-call denial of service", () => {
  it("flags a loop that transfers Ether to each recipient", async () => {
    const src = HEAD + `contract Payroll {
  address payable[] public payees;
  function payAll() external {
    for (uint256 i = 0; i < payees.length; i++) { payees[i].transfer(1); }
  }
}`;
    expect(await swcs(src)).toContain("SWC-113");
  });
  it("does not flag a loop that only sums values", async () => {
    const src = HEAD + `contract Sum {
  uint256[] public values;
  function total() external view returns (uint256 t) {
    for (uint256 i = 0; i < values.length; i++) { t += values[i]; }
  }
}`;
    const found = await swcs(src);
    expect(found).not.toContain("SWC-113");
    expect(found).not.toContain("SWC-128");
  });
});

describe("SWC-128 gas-limit denial of service", () => {
  it("flags a state-writing loop bounded by a growing storage array", async () => {
    const src = HEAD + `contract Members {
  address[] public members;
  mapping(address => uint256) public payouts;
  function distribute() external {
    for (uint256 i = 0; i < members.length; i++) { payouts[members[i]] += 1; }
  }
}`;
    const found = await swcs(src);
    expect(found).toContain("SWC-128");
    expect(found).not.toContain("SWC-113");
  });
  it("does not flag a loop bounded by a calldata argument", async () => {
    const src = HEAD + `contract Batch {
  uint256 public total;
  function add(uint256[] calldata xs) external {
    for (uint256 i = 0; i < xs.length; i++) { total += xs[i]; }
  }
}`;
    expect(await swcs(src)).not.toContain("SWC-128");
  });
});

describe("SWC-114 front-running (heuristic)", () => {
  it("flags a payout guarded by a hash of a submitted answer", async () => {
    const src = HEAD + `contract Puzzle {
  bytes32 public answer;
  uint256 public reward;
  function claim(string calldata guess) external {
    require(keccak256(abi.encodePacked(guess)) == answer, "wrong");
    payable(msg.sender).transfer(reward);
  }
}`;
    expect(await swcs(src)).toContain("SWC-114");
  });
  it("does not flag a view that compares hashes without paying anyone", async () => {
    const src = HEAD + `contract Check {
  bytes32 public answer;
  function isRight(string calldata guess) external view returns (bool) {
    return keccak256(abi.encodePacked(guess)) == answer;
  }
}`;
    expect(await swcs(src)).not.toContain("SWC-114");
  });
});

describe("new detectors on the existing evaluation contracts", () => {
  it("reports what they find, so unexpected triggers are visible", async () => {
    const dir = path.resolve(__dirname, "../eval/contracts");
    const report: Record<string, string[]> = {};
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".sol"))) {
      report[f] = await swcs(fs.readFileSync(path.join(dir, f), "utf-8"));
    }
    // Written for visibility; the assertion documents that the scan completed for every file.
    expect(Object.keys(report).length).toBe(fs.readdirSync(dir).filter((n) => n.endsWith(".sol")).length);
    fs.mkdirSync(path.resolve(__dirname, "../eval/results"), { recursive: true });
    fs.writeFileSync(path.resolve(__dirname, "../eval/results/detector-scan.json"), JSON.stringify(report, null, 2));
  });
});
