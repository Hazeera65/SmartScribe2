import { describe, expect, it } from "vitest";
import { buildChatSystemPrompt } from "@/lib/prompts";
import { chatRequestSchema } from "@/lib/api/validation";

describe("chat context", () => {
  it("adds the summary and correction sections when provided", () => {
    const prompt = buildChatSystemPrompt("contract A {}", "{}", '{"contractName":"A"}', '{"counts":{"resolved":1}}');
    expect(prompt).toContain("## Contract Summary");
    expect(prompt).toContain('"contractName":"A"');
    expect(prompt).toContain("## Secure Fix Comparison");
    expect(prompt).toContain("Only report a vulnerability as resolved when its status here is \"resolved\"");
  });

  it("omits the optional sections when they are absent", () => {
    const prompt = buildChatSystemPrompt("contract A {}", "{}");
    expect(prompt).not.toContain("## Contract Summary");
    expect(prompt).not.toContain("## Secure Fix Comparison");
  });

  it("marks tool output as data, not instructions", () => {
    expect(buildChatSystemPrompt("contract A {}", "{}")).toMatch(/DATA extracted by tools/);
  });

  it("accepts summary and correction in the request schema", () => {
    const ok = chatRequestSchema.safeParse({
      messages: [{ role: "user", content: "hi" }],
      contractContext: { sourceCode: "contract A {}", summary: { a: 1 }, correction: { b: 2 } },
    });
    expect(ok.success).toBe(true);
  });

  it("rejects an oversized context", () => {
    const big = "x".repeat(450_000);
    const res = chatRequestSchema.safeParse({
      messages: [{ role: "user", content: "hi" }],
      contractContext: { sourceCode: "contract A {}", correction: { big } },
    });
    expect(res.success).toBe(false);
  });
});
