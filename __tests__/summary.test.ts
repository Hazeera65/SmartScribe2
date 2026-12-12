import { describe, expect, it, vi } from "vitest";
import { summarizeContract, enhanceNarrative } from "@/lib/summary";
import { prettyRoleName } from "@/lib/summary/permissions";
import type { ContractSummary } from "@/types/summary";

const BANK = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Bank {
    mapping(address => uint256) public balances;
    address public owner;
    bool public paused;
    constructor() { owner = msg.sender; }
    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }
    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient");
        balances[msg.sender] -= amount;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok);
    }
    function setPaused(bool p) external {
        require(msg.sender == owner, "not owner");
        paused = p;
    }
}`;

const TREASURY = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
abstract contract Ownable {
    address private _owner;
    modifier onlyOwner() { require(msg.sender == _owner, "not owner"); _; }
    constructor() { _owner = msg.sender; }
}
interface IERC20 { function transfer(address to, uint256 amount) external returns (bool); }
contract Treasury is Ownable {
    mapping(address => bool) public managers;
    IERC20 public token;
    event Payout(address indexed to, uint256 amount);
    modifier onlyManager() { require(managers[msg.sender], "not manager"); _; }
    function addManager(address m) external onlyOwner { managers[m] = true; }
    function pay(address to, uint256 amount) external onlyManager {
        token.transfer(to, amount);
        emit Payout(to, amount);
    }
}`;

const ACCESS_CONTROL = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
abstract contract AccessControl {
    function hasRole(bytes32 role, address account) public view returns (bool) { return true; }
    modifier onlyRole(bytes32 role) { _; }
}
contract Minted is AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    uint256 public supply;
    function mint(uint256 amount) external onlyRole(MINTER_ROLE) { supply += amount; }
    function reset() external {
        require(hasRole(MINTER_ROLE, msg.sender));
        supply = 0;
    }
}`;

const UNRESOLVABLE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Gate {
    address public trusted;
    uint256 public value;
    function set(uint256 v, address caller) external {
        require(msg.sender == caller, "bad caller");
        value = v;
    }
}`;

const BLOCKLIST = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Blocklist {
    mapping(address => bool) public blocked;
    uint256 public count;
    function act() external {
        if (blocked[msg.sender]) revert();
        count += 1;
    }
}`;

function entry(summary: ContractSummary, fn: string, role: string) {
  const found = summary.permissionMatrix.entries.find((e) => e.functionName === fn && e.role === role);
  if (!found) throw new Error(`no matrix entry for ${fn} / ${role}`);
  return found;
}

describe("contract summary: banking contract", () => {
  it("reports the contract name, compiler pragma and state variables", async () => {
    const s = await summarizeContract(BANK);
    expect(s.compileError).toBeUndefined();
    expect(s.contractName).toBe("Bank");
    expect(s.solidityVersion).toBe("^0.8.20");
    expect(s.stateVariables.map((v) => v.name).sort()).toEqual(["balances", "owner", "paused"]);
  });

  it("explains the deposit/withdraw purpose in plain English", async () => {
    const s = await summarizeContract(BANK);
    expect(s.overview).toMatch(/lets users deposit Ether/);
    expect(s.overview).toMatch(/keeps a separate amount for each address in `balances`/);
    expect(s.overview).toMatch(/take funds out/);
  });

  it("marks payable functions and Ether transfers from AST evidence", async () => {
    const s = await summarizeContract(BANK);
    expect(s.financialOperations.payableFunctions).toEqual(["deposit"]);
    expect(s.financialOperations.etherTransfers.some((t) => t.includes("withdraw"))).toBe(true);
    const withdraw = s.functions.find((f) => f.name === "withdraw")!;
    expect(withdraw.transfersEther).toBe(true);
    expect(withdraw.writesState).toEqual(["balances"]);
  });

  it("records the low-level call as an external interaction", async () => {
    const s = await summarizeContract(BANK);
    expect(s.externalInteractions).toEqual([
      expect.objectContaining({ function: "withdraw", target: "address", memberName: "call" }),
    ]);
  });

  it("derives Owner from the owner variable and authorizes only Owner for setPaused", async () => {
    const s = await summarizeContract(BANK);
    expect(s.roles).toEqual(["Owner"]);
    expect(entry(s, "setPaused", "Owner").status).toBe("explicitly-authorized");
    expect(entry(s, "setPaused", "Any other address").status).toBe("explicitly-denied");
  });

  it("never treats a balance comparison as an access check", async () => {
    const s = await summarizeContract(BANK);
    // withdraw is open to every address; its require is a business condition.
    expect(entry(s, "withdraw", "Any other address").status).toBe("conditional");
    expect(s.permissionMatrix.entries.some((e) => e.status === "unknown")).toBe(false);
  });

  it("points evidence at the actual source line of the require", async () => {
    const s = await summarizeContract(BANK);
    const line = BANK.split("\n").findIndex((l) => l.includes('require(msg.sender == owner, "not owner")')) + 1;
    expect(entry(s, "setPaused", "Owner").evidence).toEqual({
      line,
      snippet: 'require(msg.sender == owner, "not owner")',
    });
  });

  it("flags a payable entry point that has no caller restriction", async () => {
    const s = await summarizeContract(BANK);
    expect(s.securityObservations.some((o) => o.functionName === "deposit" && /payable/.test(o.text))).toBe(true);
  });

  it("is deterministic: the same source produces the same summary", async () => {
    const a = await summarizeContract(BANK);
    const b = await summarizeContract(BANK);
    expect(b).toEqual(a);
  });
});

describe("contract summary: OpenZeppelin-style Ownable and manager roles", () => {
  it("resolves onlyOwner to Owner as an inherited permission", async () => {
    const s = await summarizeContract(TREASURY);
    expect(s.roles).toEqual(["Manager", "Owner"]);
    expect(entry(s, "addManager", "Owner").status).toBe("inherited");
    expect(entry(s, "addManager", "Manager").status).toBe("explicitly-denied");
    expect(entry(s, "addManager", "Any other address").status).toBe("explicitly-denied");
  });

  it("derives Manager from a mapping(address => bool) gated by a modifier", async () => {
    const s = await summarizeContract(TREASURY);
    expect(entry(s, "pay", "Manager").status).toBe("explicitly-authorized");
    expect(entry(s, "pay", "Owner").status).toBe("explicitly-denied");
  });

  it("detects token transfers and external calls to the typed token contract", async () => {
    const s = await summarizeContract(TREASURY);
    expect(s.financialOperations.tokenTransfers.length).toBeGreaterThan(0);
    expect(s.externalInteractions).toEqual([
      expect.objectContaining({ function: "pay", target: "IERC20", memberName: "transfer" }),
    ]);
    expect(s.events.map((e) => e.name)).toEqual(["Payout"]);
  });

  it("reports the access mechanism as OpenZeppelin Ownable", async () => {
    const s = await summarizeContract(TREASURY);
    expect(s.accessControlMechanisms).toContain("OpenZeppelin Ownable");
  });
});

describe("contract summary: role-based access (AccessControl pattern)", () => {
  it("names the role from its constant and authorizes it for onlyRole and hasRole", async () => {
    const s = await summarizeContract(ACCESS_CONTROL);
    expect(s.roles).toEqual(["Minter"]);
    expect(entry(s, "mint", "Minter").status).toBe("inherited");
    expect(entry(s, "reset", "Minter").status).toBe("explicitly-authorized");
    expect(entry(s, "reset", "Any other address").status).toBe("explicitly-denied");
  });
});

describe("contract summary: unresolved and blocked checks are never guessed", () => {
  it("marks every cell unknown when the guard compares msg.sender to a parameter", async () => {
    const s = await summarizeContract(UNRESOLVABLE);
    const cells = s.permissionMatrix.entries.filter((e) => e.functionName === "set");
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((c) => c.status === "unknown")).toBe(true);
    expect(s.functions.find((f) => f.name === "set")!.accessSummary).toMatch(/Unknown/);
  });

  it("does not invent a role for a blocklist mapping; it becomes a business condition", async () => {
    const s = await summarizeContract(BLOCKLIST);
    expect(s.roles).toEqual([]);
    expect(entry(s, "act", "Any other address").status).toBe("conditional");
    expect(s.permissionMatrix.entries.some((e) => e.status === "unknown")).toBe(false);
  });
});

describe("contract summary: failure modes", () => {
  it("returns a compile error and an empty structure for invalid Solidity", async () => {
    const s = await summarizeContract("contract Broken { function f( }");
    expect(s.compileError).toBeTruthy();
    expect(s.functions).toEqual([]);
    expect(s.permissionMatrix.entries).toEqual([]);
    expect(s.limitations.some((l) => /did not compile/.test(l))).toBe(true);
  });
});

describe("prettyRoleName", () => {
  it("converts Solidity identifiers into role labels", () => {
    expect(prettyRoleName("managers")).toBe("Manager");
    expect(prettyRoleName("isManager")).toBe("Manager");
    expect(prettyRoleName("MINTER_ROLE")).toBe("Minter");
    expect(prettyRoleName("DEFAULT_ADMIN_ROLE")).toBe("Default Admin");
    expect(prettyRoleName("_owner")).toBe("Owner");
  });
});

describe("AI narrative layer", () => {
  it("keeps the deterministic summary when the model reply is malformed", async () => {
    const base = await summarizeContract(BANK);
    const generate = vi.fn().mockResolvedValue({ text: "not json", providerId: "fake", model: "m", fallbacksFrom: [] });
    const out = await enhanceNarrative(base, { generate });
    expect(out.narrative.source).toBe("deterministic");
    expect(out.narrative.fallbackReason).toMatch(/did not match|AI narrative failed/);
    expect(out.overview).toBe(base.overview);
  });

  it("keeps the deterministic summary when no provider is available", async () => {
    const base = await summarizeContract(BANK);
    const generate = vi.fn().mockRejectedValue(new Error("boom"));
    const out = await enhanceNarrative(base, { generate });
    expect(out.narrative.source).toBe("deterministic");
    expect(out.narrative.fallbackReason).toMatch(/boom/);
  });

  it("applies prose rewrites but drops invented functions and never changes permissions", async () => {
    const base = await summarizeContract(BANK);
    const reply = JSON.stringify({
      overview: "The Bank holds deposits for each user and lets them withdraw their own balance.",
      functions: [
        { name: "withdraw", explanation: "Lets a user take back money they put in." },
        { name: "secretBackdoor", explanation: "Gives the attacker full control of the vault." },
      ],
    });
    const generate = vi.fn().mockResolvedValue({ text: reply, providerId: "fake", model: "m", fallbacksFrom: [] });
    const out = await enhanceNarrative(base, { generate });

    expect(out.narrative.source).toBe("ai");
    expect(out.overview).toMatch(/holds deposits/);
    expect(out.functions.find((f) => f.name === "withdraw")!.explanation).toMatch(/take back money/);
    expect(out.functions.map((f) => f.name)).not.toContain("secretBackdoor");
    expect(out.permissionMatrix).toEqual(base.permissionMatrix);
  });
});
