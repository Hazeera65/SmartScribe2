import { describe, expect, it } from "vitest";
import { isSafeSourcePath, parseEtherscanSourceField, validateSourceFiles, pickEntryFile } from "@/lib/sources";

describe("isSafeSourcePath", () => {
  it("accepts normal relative .sol paths", () => {
    expect(isSafeSourcePath("contracts/Vault.sol")).toBe(true);
    expect(isSafeSourcePath("@openzeppelin/contracts/access/Ownable.sol")).toBe(true);
  });
  it("refuses traversal, absolute, backslash, empty segments and non-.sol names", () => {
    expect(isSafeSourcePath("../x.sol")).toBe(false);
    expect(isSafeSourcePath("a/../../x.sol")).toBe(false);
    expect(isSafeSourcePath("/etc/x.sol")).toBe(false);
    expect(isSafeSourcePath("C:/x.sol")).toBe(false);
    expect(isSafeSourcePath("a\\b.sol")).toBe(false);
    expect(isSafeSourcePath("a//b.sol")).toBe(false);
    expect(isSafeSourcePath("notes.txt")).toBe(false);
  });
});

describe("validateSourceFiles", () => {
  it("accepts a small bundle and refuses too many files or a bad name", () => {
    expect(validateSourceFiles({ "A.sol": "contract A {}" })).toBeNull();
    expect(validateSourceFiles({ "../A.sol": "x" })).toMatch(/not allowed/);
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`F${i}.sol`, "x"]));
    expect(validateSourceFiles(many)).toMatch(/At most/);
  });
});

describe("parseEtherscanSourceField", () => {
  it("treats plain text as one file named after the contract", () => {
    const b = parseEtherscanSourceField("contract Vault {}", "Vault");
    expect(b.entryFile).toBe("Vault.sol");
    expect(Object.keys(b.files)).toEqual(["Vault.sol"]);
  });

  it("reads double-braced standard JSON and keeps every file separate", () => {
    const raw = `{{"language":"Solidity","sources":{"contracts/Base.sol":{"content":"abstract contract Base {}"},"contracts/Vault.sol":{"content":"contract Vault is Base {}"}}}}`;
    const b = parseEtherscanSourceField(raw, "Vault");
    expect(Object.keys(b.files).sort()).toEqual(["contracts/Base.sol", "contracts/Vault.sol"]);
    expect(b.files["contracts/Vault.sol"]).toBe("contract Vault is Base {}");
    expect(b.entryFile).toBe("contracts/Vault.sol");
  });

  it("reads a bare file map without the outer sources key", () => {
    const raw = `{"A.sol":{"content":"contract A {}"}}`;
    expect(parseEtherscanSourceField(raw, "A").files).toEqual({ "A.sol": "contract A {}" });
  });

  it("falls back to a single file when the JSON is not valid", () => {
    const raw = "{ not json";
    expect(parseEtherscanSourceField(raw, "X").files).toEqual({ "X.sol": raw });
  });

  it("picks the file that defines the verified contract, not the last file", () => {
    const files = { "Vault.sol": "contract Vault {}", "Zzz.sol": "contract Helper {}" };
    expect(pickEntryFile(files, "Vault")).toBe("Vault.sol");
    expect(pickEntryFile(files, "Unknown")).toBe("Zzz.sol");
  });
});
