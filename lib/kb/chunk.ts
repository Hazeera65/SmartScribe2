import type { KnowledgeRecord } from "./schema";

/**
 * Splits a record into retrieval chunks. Each chunk answers a different kind of
 * question: "what is this?" (overview), "how is it exploited?" (exploit),
 * "what does vulnerable code look like?" (code) and "how is it fixed?" (fix).
 * A single embedding of the whole record would blur these together.
 */

export type ChunkKind = "overview" | "exploit" | "vulnerable-code" | "remediation";

export interface KbChunk {
  recordId: string;
  index: number;
  kind: ChunkKind;
  content: string;
}

export function chunkRecord(r: KnowledgeRecord): KbChunk[] {
  const header = `Vulnerability: ${r.name} (${r.swcId ?? "no SWC id"}${r.cweId ? `, ${r.cweId}` : ""})`;
  const parts: Array<{ kind: ChunkKind; body: string }> = [
    {
      kind: "overview",
      body: [`Category: ${r.category}`, `Severity: ${r.severity}`, `Description: ${r.description}`, `Root cause: ${r.rootCause}`].join("\n"),
    },
    {
      kind: "exploit",
      body: [
        `Exploit conditions:\n- ${r.exploitConditions.join("\n- ")}`,
        `Attack scenario: ${r.attackScenario}`,
        `Impact: ${r.impact}`,
      ].join("\n"),
    },
    { kind: "vulnerable-code", body: `Vulnerable code:\n${r.vulnerableCode}` },
    {
      kind: "remediation",
      body: [`Remediation: ${r.remediation}`, `Corrected code:\n${r.correctedCode}`].join("\n"),
    },
  ];
  return parts.map((p, index) => ({
    recordId: r.id,
    index,
    kind: p.kind,
    content: `${header}\n\n${p.body}`,
  }));
}
