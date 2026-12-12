"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

function ResetForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError("The two passwords do not match.");
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/password/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(data.error ?? "The password could not be reset.");
    setDone(true);
  }

  if (!token) return <p className="text-sm text-slate-300">This page needs a reset link from your email.</p>;
  if (done) {
    return (
      <div className="text-sm text-slate-300">
        Your password has been changed, and all other sessions were signed out. <Link href="/account" className="text-accent underline">Sign in</Link>.
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm text-slate-300">
        New password (at least 10 characters)
        <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" className="rounded-md border border-border bg-bg px-3 py-2 outline-none focus:border-accent" />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-300">
        Confirm the new password
        <input type="password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" className="rounded-md border border-border bg-bg px-3 py-2 outline-none focus:border-accent" />
      </label>
      <button type="submit" disabled={busy} className="self-start rounded-md bg-accent px-4 py-2 font-medium text-bg disabled:opacity-50">Set new password</button>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  );
}

export default function ResetPage() {
  return (
    <div className="max-w-md rounded-lg border border-border bg-panel p-5">
      <h1 className="mb-4 text-2xl font-semibold">Choose a new password</h1>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading…</p>}>
        <ResetForm />
      </Suspense>
    </div>
  );
}
