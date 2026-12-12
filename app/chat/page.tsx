"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSessionValue } from "@/lib/use-session-value";
import { clearChatHistory, hashContract, loadChatHistory, saveChatHistory } from "@/lib/chat-history";
import type { AnalysisResult, ChatMessage } from "@/types/analysis";

export default function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const contractSource = useSessionValue("smartscribe:lastSource") ?? undefined;
  const rawAnalysis = useSessionValue("smartscribe:lastAnalysis");
  const rawSummary = useSessionValue("smartscribe:lastSummary");
  const rawCorrection = useSessionValue("smartscribe:lastCorrection");

  // Parsed here rather than in the store snapshot: a fresh object per snapshot
  // read would loop useSyncExternalStore forever.
  const analysis = useMemo<AnalysisResult | undefined>(() => {
    if (!rawAnalysis) return undefined;
    try {
      return JSON.parse(rawAnalysis) as AnalysisResult;
    } catch {
      return undefined;
    }
  }, [rawAnalysis]);

  // Conversation storage. Signed-in users sync through the server, so the same
  // conversation follows them across devices. Everyone else keeps it in this browser.
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!contractSource) {
        if (!cancelled) setHistoryLoaded(true);
        return;
      }
      const hash = hashContract(contractSource);
      const me = await fetch("/api/auth/me").then((r) => r.json()).catch(() => ({ user: null }));
      const authed = Boolean(me.user);
      if (cancelled) return;
      setSignedIn(authed);
      const loaded = authed
        ? await fetch(`/api/chat-history?contractHash=${hash}`).then((r) => (r.ok ? r.json() : { messages: [] })).then((d) => d.messages ?? []).catch(() => [])
        : loadChatHistory(localStorage, hash);
      if (cancelled) return;
      setMessages(loaded);
      setHistoryLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [contractSource]);
  useEffect(() => {
    if (!historyLoaded || !contractSource) return;
    const hash = hashContract(contractSource);
    if (!signedIn) {
      saveChatHistory(localStorage, hash, messages);
      return;
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const body = { contractHash: hash, messages: messages.slice(-50).map((m) => ({ role: m.role, content: m.content })) };
      void fetch("/api/chat-history", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }, 800);
  }, [messages, historyLoaded, contractSource, signedIn]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function sendMessage() {
    const content = input.trim();
    if (!content || busy) return;

    const next = [...messages, { role: "user" as const, content }];
    setMessages(next);
    setInput("");
    setBusy(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next,
          contractContext: contractSource
            ? {
                sourceCode: contractSource,
                analysis,
                summary: rawSummary ? safeParse(rawSummary) : undefined,
                correction: rawCorrection ? safeParse(rawCorrection) : undefined,
              }
            : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Chat request failed.");
      setMessages([...next, { role: "assistant", content: data.content }]);
    } catch (err) {
      setMessages([...next, { role: "assistant", content: `Error: ${(err as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-[70vh] flex-col gap-4">
      <div>
        <h1 className="mb-1 text-2xl font-bold">Contract Chatbot</h1>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              clearChatHistory(localStorage);
              if (signedIn && contractSource) {
                void fetch(`/api/chat-history?contractHash=${hashContract(contractSource)}`, { method: "DELETE" });
              }
            }}
            className="mt-2 text-xs text-slate-400 hover:text-danger"
          >
            Clear conversation
          </button>
        )}
        <p className="text-sm text-slate-400">
          {contractSource
            ? "Grounded in the contract and analysis from your last /analyze run."
            : "No contract loaded yet — run an analysis first for grounded answers, or ask general Solidity security questions."}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto rounded-lg border border-border bg-panel p-4">
        {messages.length === 0 && (
          <p className="text-sm text-slate-500">Ask a question about the contract, a finding, or Solidity security in general.</p>
        )}
        <div className="flex flex-col gap-3">
          {messages.map((m, i) => (
            <div
              key={i}
              className={`max-w-[85%] rounded-lg px-4 py-2 text-sm ${
                m.role === "user" ? "self-end bg-accent text-bg" : "self-start bg-bg text-slate-200"
              }`}
            >
              {m.content}
            </div>
          ))}
          {busy && <div className="self-start rounded-lg bg-bg px-4 py-2 text-sm text-slate-500">Thinking...</div>}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && sendMessage()}
          placeholder="e.g. Why is the withdraw function vulnerable?"
          className="flex-1 rounded-md border border-border bg-panel px-4 py-2.5 text-sm outline-none focus:border-accent"
        />
        <button
          onClick={sendMessage}
          disabled={busy || !input.trim()}
          className="rounded-md bg-accent px-5 py-2.5 font-medium text-bg transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Send
        </button>
      </div>
    </div>
  );
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
