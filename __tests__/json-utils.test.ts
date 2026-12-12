import { describe, expect, it } from "vitest";
import { extractJSON } from "@/lib/json-utils";

describe("extractJSON", () => {
  it("parses plain JSON", () => {
    expect(extractJSON('{"a":1}')).toEqual({ a: 1 });
  });

  it("strips markdown code fences", () => {
    expect(extractJSON('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJSON('```\n{"a":3}\n```')).toEqual({ a: 3 });
  });

  it("tolerates surrounding whitespace", () => {
    expect(extractJSON('   \n {"a": 4}  \n ')).toEqual({ a: 4 });
  });

  it("extracts JSON embedded inside model prose", () => {
    const response = 'Sure. Here is the JSON: {"a":5, "b": {"c": 6}} Thanks.';
    expect(extractJSON(response)).toEqual({ a: 5, b: { c: 6 } });
  });

  describe("truncation repair", () => {
    it("repairs an array truncated mid-element", () => {
      const truncated = '[{"a":1},{"a":2},{"a":3';
      expect(extractJSON(truncated)).toEqual([{ a: 1 }, { a: 2 }]);
    });

    it("repairs the real response shape: an object holding a findings array", () => {
      // This is the case that matters — the analysis schema nests arrays inside
      // a top-level object, so a repair that only understands a bare top-level
      // array (or assumes depth === 1) drops everything.
      const truncated =
        '{"overallRisk":"high","findings":[{"id":"a","title":"x"},{"id":"b","title":"y"},{"id":"c","tit';
      expect(extractJSON(truncated)).toEqual({
        overallRisk: "high",
        findings: [
          { id: "a", title: "x" },
          { id: "b", title: "y" },
        ],
      });
    });

    it("keeps a completed nested array when a later key is cut off", () => {
      const truncated = '{"findings":[{"id":"a"}],"gasOptimizations":[{"title":"t"},{"tit';
      expect(extractJSON(truncated)).toEqual({
        findings: [{ id: "a" }],
        gasOptimizations: [{ title: "t" }],
      });
    });

    it("is not fooled by braces or brackets inside string values", () => {
      const truncated = '{"findings":[{"evidence":"if (x) { y[0] = 1; }"},{"evidence":"unterm';
      expect(extractJSON(truncated)).toEqual({
        findings: [{ evidence: "if (x) { y[0] = 1; }" }],
      });
    });

    it("is not fooled by escaped quotes", () => {
      const truncated = '{"findings":[{"evidence":"require(ok, \\"failed\\")"},{"evid';
      expect(extractJSON(truncated)).toEqual({
        findings: [{ evidence: 'require(ok, "failed")' }],
      });
    });

    it("throws when nothing complete can be salvaged", () => {
      expect(() => extractJSON('{"findings":[{"id":"a","tit')).toThrow(/not valid JSON/);
    });

    it("throws on balanced-but-malformed JSON instead of silently mangling it", () => {
      expect(() => extractJSON('{"a": this is not json}')).toThrow(/not valid JSON/);
    });

    it("throws when the response is not JSON at all", () => {
      expect(() => extractJSON("I'm sorry, I can't help with that.")).toThrow(/not valid JSON/);
    });
  });
});
