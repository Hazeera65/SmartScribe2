import { describe, expect, it } from "vitest";
import { buildLineIndex, offsetToLine, srcToLine, srcToSnippet } from "@/lib/source-map";

describe("buildLineIndex / offsetToLine", () => {
  it("maps offsets to 1-based line numbers", () => {
    const src = "line1\nline2\nline3";
    const index = buildLineIndex(src);

    expect(offsetToLine(index, 0)).toBe(1);
    expect(offsetToLine(index, 4)).toBe(1);
    expect(offsetToLine(index, 6)).toBe(2);
    expect(offsetToLine(index, 12)).toBe(3);
  });

  it("puts a newline character on the line it terminates", () => {
    const index = buildLineIndex("ab\ncd");
    expect(offsetToLine(index, 2)).toBe(1); // the \n itself
    expect(offsetToLine(index, 3)).toBe(2); // first char of line 2
  });

  it("counts UTF-8 BYTES, not JS string indices", () => {
    // An em-dash is 3 bytes in UTF-8 but 1 JS string index. solc reports byte
    // offsets, so a naive string-based mapper drifts by 2 after this comment —
    // this is the bug that made line numbers wrong in files with any non-ASCII.
    const src = "// — dash\nsecond\n";
    const index = buildLineIndex(src);

    const byteOffsetOfSecond = Buffer.from("// — dash\n", "utf8").length;
    expect(byteOffsetOfSecond).toBe(12); // 9 ASCII + 3-byte dash... verified below
    expect(offsetToLine(index, byteOffsetOfSecond)).toBe(2);

    // The same offset interpreted as a JS index would land on line 1.
    expect(src.length).toBeLessThan(Buffer.from(src, "utf8").length);
  });

  it("clamps invalid offsets to line 1 instead of throwing", () => {
    const index = buildLineIndex("a\nb");
    expect(offsetToLine(index, -5)).toBe(1);
    expect(offsetToLine(index, Number.NaN)).toBe(1);
  });

  it("handles an empty source", () => {
    const index = buildLineIndex("");
    expect(offsetToLine(index, 0)).toBe(1);
  });

  it("stays correct on a large file (binary search boundary)", () => {
    const src = Array.from({ length: 5000 }, (_, i) => `line${i}`).join("\n");
    const index = buildLineIndex(src);
    // Start of line 4001 (0-indexed 4000).
    const offset = index.lineStarts[4000];
    expect(offsetToLine(index, offset)).toBe(4001);
    expect(offsetToLine(index, offset - 1)).toBe(4000);
  });
});

describe("srcToLine", () => {
  const index = buildLineIndex("a\nb\nc\n");

  it("parses solc's start:length:file format", () => {
    expect(srcToLine(index, "0:1:0")).toBe(1);
    expect(srcToLine(index, "2:1:0")).toBe(2);
    expect(srcToLine(index, "4:1:0")).toBe(3);
  });

  it("returns undefined for malformed input", () => {
    expect(srcToLine(index, undefined)).toBeUndefined();
    expect(srcToLine(index, 42)).toBeUndefined();
    expect(srcToLine(index, "notanumber:1:0")).toBeUndefined();
  });
});

describe("srcToSnippet", () => {
  it("extracts the exact byte span", () => {
    const src = "contract A { uint x; }";
    expect(srcToSnippet(src, "13:7:0")).toBe("uint x;");
  });

  it("slices by bytes so multi-byte characters don't shift the span", () => {
    const src = "// — x\ncontract A {}";
    const start = Buffer.from("// — x\n", "utf8").length;
    const span = Buffer.from("contract A {}", "utf8").length;
    expect(srcToSnippet(src, `${start}:${span}:0`)).toBe("contract A {}");
  });

  it("truncates long spans", () => {
    const src = "x".repeat(1000);
    const out = srcToSnippet(src, "0:1000:0", 50);
    expect(out).toHaveLength(53); // 50 + "..."
    expect(out.endsWith("...")).toBe(true);
  });

  it("returns empty string for malformed src", () => {
    expect(srcToSnippet("abc", null)).toBe("");
    expect(srcToSnippet("abc", "x:y:z")).toBe("");
  });
});
