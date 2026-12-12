"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

function VerifyResult() {
  const token = useSearchParams().get("token") ?? "";
  const [state, setState] = useState<"working" | "ok" | "failed" | "missing">(token ? "working" : "missing");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    fetch("/api/auth/verify/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (res.ok) setState("ok");
        else {
          setState("failed");
          setMessage(data.error ?? "The link could not be used.");
        }
      })
      .catch(() => {
        setState("failed");
        setMessage("Could not reach the server.");
      });
  }, [token]);

  if (state === "missing") return <p className="text-sm text-slate-300">This page needs a verification link from your email.</p>;
  if (state === "working") return <p className="text-sm text-slate-500">Checking the link…</p>;
  if (state === "ok") return <p className="text-sm text-ok">Your email address is verified. <Link href="/account" className="text-accent underline">Back to your account</Link>.</p>;
  return <p role="alert" className="text-sm text-danger">{message}</p>;
}

export default function VerifyPage() {
  return (
    <div className="max-w-md rounded-lg border border-border bg-panel p-5">
      <h1 className="mb-4 text-2xl font-semibold">Verify your email</h1>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading…</p>}>
        <VerifyResult />
      </Suspense>
    </div>
  );
}
