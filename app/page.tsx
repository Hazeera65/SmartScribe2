import Link from "next/link";

const PIPELINE_STAGES = [
  {
    title: "Static Analysis",
    detail: "Solhint lints the source for known-bad patterns and Solidity best-practice violations.",
  },
  {
    title: "Structural Parsing",
    detail: "solc-js compiles the contract to an AST — functions, visibility, state vars, external calls.",
  },
  {
    title: "Knowledge Retrieval",
    detail:
      "The contract is embedded and matched against a Supabase pgvector store of known SWC vulnerabilities.",
  },
  {
    title: "AI Reasoning",
    detail:
      "Gemini receives the code, the Solhint report, the AST summary, and the retrieved precedents — and is instructed to ground every finding in that evidence, not guess.",
  },
];

export default function HomePage() {
  return (
    <div className="flex flex-col gap-16">
      <section className="flex flex-col gap-6">
        <p className="font-mono text-sm uppercase tracking-widest text-accent">
          Hybrid Solidity Security Analysis
        </p>
        <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">
          Static analysis, retrieval-augmented context, and LLM reasoning — combined into one
          audit pipeline.
        </h1>
        <p className="max-w-2xl text-slate-400">
          SmartScribe fetches or accepts a Solidity contract, runs it through Solhint and a
          solc-js AST parse, retrieves similar historical vulnerabilities from a vector knowledge
          base, and asks Gemini to reason over all of that evidence together — instead of trusting
          an LLM&apos;s unaided read of the code.
        </p>
        <div className="flex gap-4">
          <Link
            href="/analyze"
            className="rounded-md bg-accent px-5 py-2.5 font-medium text-bg transition hover:opacity-90"
          >
            Analyze a contract
          </Link>
          <Link
            href="/chat"
            className="rounded-md border border-border px-5 py-2.5 font-medium text-slate-200 transition hover:border-accent"
          >
            Ask the chatbot
          </Link>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        {PIPELINE_STAGES.map((stage, i) => (
          <div key={stage.title} className="rounded-lg border border-border bg-panel p-5">
            <div className="mb-2 font-mono text-xs text-accent">{`0${i + 1}`}</div>
            <h3 className="mb-1 font-semibold">{stage.title}</h3>
            <p className="text-sm text-slate-400">{stage.detail}</p>
          </div>
        ))}
      </section>

      <section className="rounded-lg border border-border bg-panel p-6">
        <h2 className="mb-2 font-semibold">Why hybrid?</h2>
        <p className="text-sm text-slate-400">
          Pure LLM analysis hallucinates unproven vulnerabilities; pure static analysis (Solhint
          alone) is fast but shallow and can&apos;t explain risk or suggest a fix in plain
          English. SmartScribe uses Gemini as an orchestrator that reads the deterministic Solhint
          report and grounds itself in retrieved historical exploits before it reasons about the
          contract, and it&apos;s designed to be benchmarked: see{" "}
          <code className="rounded bg-bg px-1 py-0.5 text-xs">/eval</code> for the comparison
          harness against Gemini-only and Solhint-only baselines.
        </p>
      </section>
    </div>
  );
}
