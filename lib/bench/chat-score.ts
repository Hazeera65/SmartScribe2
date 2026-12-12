/**
 * Scores one chatbot reply against a labelled question. The rubric is
 * deliberately simple and is reported as such: a reply passes when it contains
 * every required term (case-insensitive). It does not judge fluency, and it
 * does not prove the reply is correct, only that the expected facts appear.
 */

export interface ChatQuestion {
  file: string;
  question: string;
  /** Terms that must appear in a correct reply. Use the contract's own names. */
  mustMention: string[];
  /** Terms that must NOT appear, e.g. a false "resolved" claim or an invented function. */
  mustNotMention?: string[];
}

export interface ChatScore {
  coverage: number;
  missing: string[];
  forbiddenFound: string[];
  passed: boolean;
}

export function scoreChatReply(reply: string, q: Pick<ChatQuestion, "mustMention" | "mustNotMention">): ChatScore {
  const text = reply.toLowerCase();
  const missing = q.mustMention.filter((t) => !text.includes(t.toLowerCase()));
  const forbiddenFound = (q.mustNotMention ?? []).filter((t) => text.includes(t.toLowerCase()));
  const coverage = q.mustMention.length === 0 ? 1 : (q.mustMention.length - missing.length) / q.mustMention.length;
  return { coverage, missing, forbiddenFound, passed: missing.length === 0 && forbiddenFound.length === 0 };
}

export function aggregateChatScores(scores: ChatScore[]) {
  const passed = scores.filter((s) => s.passed).length;
  const meanCoverage = scores.length === 0 ? 0 : scores.reduce((s, x) => s + x.coverage, 0) / scores.length;
  return { questions: scores.length, passed, passRate: scores.length === 0 ? 0 : passed / scores.length, meanCoverage };
}
