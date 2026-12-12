/**
 * Chatbot evaluation over eval/chat-questions.json.
 *
 *   npx tsx scripts/bench/eval-chat.ts
 *
 * Needs a configured AI provider; exits without writing results otherwise. The
 * rubric checks that required terms appear and forbidden claims do not. It does
 * not judge whether the explanation is correct, so read the saved replies too.
 */
import fs from "node:fs";
import path from "node:path";
import { hybridAnalyze } from "../../lib/engines";
import { generateChatReply, hasChatProvider } from "../../lib/ai";
import { buildChatSystemPrompt } from "../../lib/prompts";
import { scoreChatReply, aggregateChatScores, type ChatQuestion } from "../../lib/bench/chat-score";

const ROOT = path.resolve(__dirname, "../..");

async function main() {
  if (!hasChatProvider()) {
    console.error("No AI provider is configured. Set GEMINI_API_KEY (or another provider) in .env, then re-run.");
    process.exit(2);
  }
  const questions: ChatQuestion[] = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/chat-questions.json"), "utf-8"));
  const rows: string[] = [];
  const scores = [];

  for (const q of questions) {
    const source = fs.readFileSync(path.join(ROOT, q.file), "utf-8");
    const analysis = await hybridAnalyze(source);
    const system = buildChatSystemPrompt(source, JSON.stringify(analysis));
    const reply = await generateChatReply([{ role: "user", content: q.question }], system);
    const score = scoreChatReply(reply.text, q);
    scores.push(score);
    rows.push(
      `## ${path.basename(q.file)}\n\nQ: ${q.question}\n\nRequired: ${q.mustMention.join(", ")}. Missing: ${score.missing.join(", ") || "none"}. Forbidden found: ${score.forbiddenFound.join(", ") || "none"}. Result: ${score.passed ? "PASS" : "FAIL"}.\n\n${reply.text}\n`
    );
    console.log(`${path.basename(q.file)}: ${score.passed ? "PASS" : "FAIL"}`);
  }

  const a = aggregateChatScores(scores);
  const report = [
    "# Chatbot evaluation",
    "",
    `Rubric: required terms present and forbidden claims absent (keyword check, not a correctness judgement). Run: ${new Date().toISOString()}.`,
    "",
    `Questions: ${a.questions}. Passed: ${a.passed} (${(100 * a.passRate).toFixed(1)}%). Mean term coverage: ${(100 * a.meanCoverage).toFixed(1)}%.`,
    "",
    ...rows,
  ].join("\n");
  const out = path.join(ROOT, `eval/results/chat-eval-${new Date().toISOString().slice(0, 10)}.md`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, report);
  console.log(`Written to ${path.relative(ROOT, out)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
