import { describe, expect, it } from "vitest";
import { diffLines, toSideBySide } from "@/lib/diff";
import { summaryToMarkdown } from "@/lib/summary/report";
import { summarizeContract } from "@/lib/summary";

describe("diffLines", () => {
  it("returns no changes for identical text", () => {
    const ops = diffLines("a\nb\nc", "a\nb\nc")!;
    expect(ops.every((o) => o.type === "equal")).toBe(true);
    expect(ops).toHaveLength(3);
  });

  it("marks a single replaced line as one removal and one addition", () => {
    const ops = diffLines("a\nold\nc", "a\nnew\nc")!;
    expect(ops).toEqual([
      { type: "equal", text: "a" },
      { type: "remove", text: "old" },
      { type: "add", text: "new" },
      { type: "equal", text: "c" },
    ]);
  });

  it("reports pure insertions and deletions", () => {
    expect(diffLines("a\nc", "a\nb\nc")!.filter((o) => o.type === "add")).toEqual([{ type: "add", text: "b" }]);
    expect(diffLines("a\nb\nc", "a\nc")!.filter((o) => o.type === "remove")).toEqual([{ type: "remove", text: "b" }]);
  });

  it("aligns side-by-side rows so changed lines sit opposite each other", () => {
    const rows = toSideBySide(diffLines("x\nold\ny", "x\nnew\ny")!);
    expect(rows[1].left?.text).toBe("old");
    expect(rows[1].right?.text).toBe("new");
    expect(rows[1].left?.changed && rows[1].right?.changed).toBe(true);
    expect(rows[2].left?.n).toBe(3);
    expect(rows[2].right?.n).toBe(3);
  });
});

describe("summaryToMarkdown", () => {
  it("renders the permission matrix and every section heading", async () => {
    const s = await summarizeContract(`pragma solidity ^0.8.20;
contract Box {
    address public owner;
    uint256 public value;
    constructor() { owner = msg.sender; }
    function set(uint256 v) external { require(msg.sender == owner, "no"); value = v; }
}`);
    const md = summaryToMarkdown(s);
    for (const heading of ["1. Overview", "2. Functions", "4. Role and permission matrix", "9. Limitations"]) {
      expect(md).toContain(heading);
    }
    expect(md).toMatch(/\| set \| explicitly-authorized \| explicitly-denied \|/);
    expect(md).toContain("Not a security audit");
  });
});
