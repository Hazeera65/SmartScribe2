import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "SmartScribe — Solidity Security Analyzer",
  description:
    "Hybrid static analysis + RAG + LLM smart contract auditor: Solhint, solc-js AST, Supabase pgvector, and Gemini reasoning.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-bg text-slate-100 antialiased">
        <header className="border-b border-border">
          <nav className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
            <Link href="/" className="font-mono text-lg font-semibold tracking-tight text-accent">
              SmartScribe
            </Link>
            <div className="flex gap-6 text-sm text-slate-300">
              <Link href="/analyze" className="hover:text-accent">
                Analyze
              </Link>
              <Link href="/dashboard" className="hover:text-accent">
                Dashboard
              </Link>
              <Link href="/account" className="hover:text-accent">
                Account
              </Link>
              <Link href="/chat" className="hover:text-accent">
                Chatbot
              </Link>
              <a
                href="https://github.com/poornaganeshd/smartscribe"
                className="hover:text-accent"
                target="_blank"
                rel="noreferrer"
              >
                GitHub
              </a>
            </div>
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-6 py-10">{children}</main>
        <footer className="mx-auto max-w-6xl px-6 py-10 text-xs text-slate-500">
          SmartScribe is an AI co-pilot for smart contract review, not a substitute for a professional
          audit or formal verification.
        </footer>
      </body>
    </html>
  );
}
