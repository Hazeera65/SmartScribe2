import { describe, expect, it } from "vitest";
import { aggregateRisk, sanitizeSeverity, severityForSolhintRule } from "@/lib/severity";
import type { Severity } from "@/types/analysis";

describe("sanitizeSeverity", () => {
  it("passes through valid severities", () => {
    for (const s of ["critical", "high", "medium", "low", "informational", "gas"] as Severity[]) {
      expect(sanitizeSeverity(s)).toBe(s);
    }
  });

  it("falls back for anything the model might invent", () => {
    expect(sanitizeSeverity("catastrophic")).toBe("informational");
    expect(sanitizeSeverity("HIGH")).toBe("informational"); // case-sensitive by design
    expect(sanitizeSeverity(undefined, "low")).toBe("low");
    expect(sanitizeSeverity(null, "medium")).toBe("medium");
    expect(sanitizeSeverity(7, "high")).toBe("high");
    expect(sanitizeSeverity({}, "critical")).toBe("critical");
  });
});

describe("aggregateRisk", () => {
  it("returns informational for no findings", () => {
    expect(aggregateRisk([])).toBe("informational");
  });

  it("returns the worst severity present", () => {
    expect(aggregateRisk([{ severity: "low" }, { severity: "critical" }, { severity: "medium" }])).toBe(
      "critical"
    );
    expect(aggregateRisk([{ severity: "low" }, { severity: "medium" }])).toBe("medium");
  });

  it("does not let a gas tip outrank a real finding", () => {
    expect(aggregateRisk([{ severity: "gas" }, { severity: "low" }])).toBe("low");
  });

  it("treats gas-only as informational-or-lower, never elevated", () => {
    expect(aggregateRisk([{ severity: "gas" }])).toBe("informational");
  });
});

describe("severityForSolhintRule", () => {
  it("maps known security rules to meaningful severities", () => {
    expect(severityForSolhintRule("reentrancy", 1)).toBe("high");
    expect(severityForSolhintRule("avoid-tx-origin", 1)).toBe("high");
    expect(severityForSolhintRule("avoid-low-level-calls", 1)).toBe("medium");
  });

  it("does not let solhint's own numeric severity override a known mapping", () => {
    // reentrancy defaults to `warn` (1) in Solhint but is a high-severity bug.
    expect(severityForSolhintRule("reentrancy", 1)).toBe("high");
  });

  it("falls back on the numeric severity for unknown rules", () => {
    expect(severityForSolhintRule("some-unknown-rule", 2)).toBe("medium");
    expect(severityForSolhintRule("some-unknown-rule", 1)).toBe("informational");
    // Solhint uses 3 for gas rules configured off; those are not errors.
    expect(severityForSolhintRule("gas-custom-errors", 3)).toBe("informational");
  });
});
