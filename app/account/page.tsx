"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

interface Me {
  accounts: boolean;
  user: { id: string; email: string | null; wallet: string | null } | null;
}

interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

function wallet(): Eip1193 | null {
  return (window as unknown as { ethereum?: Eip1193 }).ethereum ?? null;
}

async function postJson(url: string, body: unknown, method = "POST") {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export default function AccountPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [mode, setMode] = useState<"signin" | "register">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [forgot, setForgot] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth/me").then((r) => r.json()).then((d: Me) => setMe(d)).catch(() => setMe({ accounts: false, user: null }));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await postJson(mode === "signin" ? "/api/auth/login" : "/api/auth/register", { email, password });
    setBusy(false);
    if (!res.ok) {
      setError(res.data.error ?? `Could not continue (${res.status}).`);
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }

  async function requestReset(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await postJson("/api/auth/password/forgot", { email });
    setBusy(false);
    setNotice(res.data.message ?? "If an account exists for that address, a reset link has been sent.");
  }

  async function requestVerification() {
    const res = await postJson("/api/auth/verify/request", {});
    setNotice(res.ok ? (res.data.alreadyVerified ? "Your email is already verified." : "A verification link has been sent to your address.") : res.data.error ?? "The link could not be sent.");
  }

  /**
   * Sign-In with Ethereum: connect the wallet, get a challenge for this address and
   * chain, have the wallet sign it, then send the signature. No gas is paid and no
   * funds move. Linking uses the same signed message for a signed-in account.
   */
  async function walletFlow(linking: boolean) {
    const eth = wallet();
    if (!eth) return setError("No wallet found. Install MetaMask (or another wallet extension) and try again.");
    setBusy(true);
    setError(null);
    try {
      const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      const address = accounts[0];
      const chainId = Number.parseInt((await eth.request({ method: "eth_chainId" })) as string, 16);
      const challenge = await postJson("/api/auth/siwe/challenge", { address, chainId });
      if (!challenge.ok) throw new Error(challenge.data.error ?? "The wallet challenge could not be created.");
      const signature = (await eth.request({ method: "personal_sign", params: [challenge.data.message, address] })) as string;
      const res = await postJson(linking ? "/api/auth/siwe/link" : "/api/auth/siwe/verify", { message: challenge.data.message, signature });
      if (!res.ok) throw new Error(res.data.error ?? "The wallet could not be verified.");
      if (linking) {
        setNotice("Wallet linked to your account.");
        const fresh = await fetch("/api/auth/me").then((r) => r.json());
        setMe(fresh);
      } else {
        router.push("/dashboard");
        router.refresh();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await postJson("/api/auth/logout", {});
    router.push("/account");
    router.refresh();
  }

  async function deleteAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!confirm("Delete your account and everything saved in it? This cannot be undone.")) return;
    setBusy(true);
    setError(null);
    const res = await postJson("/api/auth/account", deletePassword === "DELETE" ? { confirm: "DELETE" } : { password: deletePassword }, "DELETE");
    setBusy(false);
    if (!res.ok) {
      setError(res.data.error ?? "The account could not be deleted.");
      return;
    }
    router.push("/");
    router.refresh();
  }

  if (!me) return <p className="text-sm text-slate-500">Loading…</p>;

  if (!me.accounts) {
    return (
      <div className="max-w-xl rounded-lg border border-border bg-panel p-5 text-sm text-slate-300">
        Accounts need the database. Configure Supabase to enable sign-up. Analysis works without an account.
      </div>
    );
  }

  if (me.user) {
    return (
      <div className="flex max-w-xl flex-col gap-6">
        <section className="rounded-lg border border-border bg-panel p-5">
          <h1 className="text-2xl font-semibold">Your account</h1>
          <p className="mt-2 text-sm text-slate-400">
            Signed in as <span className="font-mono text-slate-200">{me.user.email ?? "a wallet-only account"}</span>.
          </p>
          {me.user.wallet ? (
            <p className="mt-1 text-sm text-slate-400">Wallet: <span className="font-mono text-slate-200">{me.user.wallet}</span></p>
          ) : (
            <button type="button" onClick={() => walletFlow(true)} disabled={busy} className="mt-3 rounded-md border border-accent px-3 py-1.5 text-sm text-accent disabled:opacity-40">
              Link a wallet (MetaMask)
            </button>
          )}
          <div className="mt-4 flex flex-wrap gap-3 text-sm">
            <Link href="/dashboard" className="rounded-md bg-accent px-4 py-2 font-medium text-bg">Open dashboard</Link>
            <button type="button" onClick={signOut} className="rounded-md border border-border px-4 py-2">Sign out</button>
            <button type="button" onClick={requestVerification} className="rounded-md border border-border px-4 py-2">Send verification email</button>
          </div>
          {notice && <p role="status" className="mt-3 text-sm text-slate-300">{notice}</p>}
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        </section>
        <section className="rounded-lg border border-danger/30 bg-danger/5 p-5">
          <h2 className="font-semibold">Delete account</h2>
          <p className="mt-2 text-sm text-slate-400">
            Removes your saved analyses, corrections, chat conversations and saved versions. Enter your password, or type DELETE if the account has no password.
          </p>
          <form onSubmit={deleteAccount} className="mt-4 flex flex-col gap-3">
            <input
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              aria-label="Current password, or DELETE for wallet-only accounts"
              autoComplete="current-password"
              className="rounded-md border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-danger"
            />
            <button type="submit" disabled={busy || !deletePassword} className="self-start rounded-md border border-danger px-4 py-2 text-sm text-danger disabled:opacity-40">
              Delete my account
            </button>
          </form>
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        </section>
      </div>
    );
  }

  return (
    <div className="flex max-w-md flex-col gap-6">
      <section className="rounded-lg border border-border bg-panel p-5">
        <div className="mb-4 flex gap-2 text-sm">
          <button type="button" onClick={() => setMode("signin")} aria-pressed={mode === "signin"} className={`rounded-md px-3 py-1.5 ${mode === "signin" ? "bg-accent text-bg" : "border border-border"}`}>Sign in</button>
          <button type="button" onClick={() => setMode("register")} aria-pressed={mode === "register"} className={`rounded-md px-3 py-1.5 ${mode === "register" ? "bg-accent text-bg" : "border border-border"}`}>Create account</button>
        </div>
        <button type="button" onClick={() => walletFlow(false)} disabled={busy} className="mb-4 w-full rounded-md border border-accent px-4 py-2 text-sm text-accent disabled:opacity-40">
          Sign in with Ethereum (MetaMask)
        </button>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm text-slate-300">
            Email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" className="rounded-md border border-border bg-bg px-3 py-2 outline-none focus:border-accent" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-300">
            Password{mode === "register" ? " (at least 10 characters)" : ""}
            <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signin" ? "current-password" : "new-password"} className="rounded-md border border-border bg-bg px-3 py-2 outline-none focus:border-accent" />
          </label>
          <button type="submit" disabled={busy} className="mt-1 rounded-md bg-accent px-4 py-2 font-medium text-bg disabled:opacity-50">
            {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>
        {mode === "signin" && (
          <button type="button" onClick={() => setForgot((f) => !f)} className="mt-3 text-xs text-accent underline">
            {forgot ? "Back to sign in" : "Forgot your password?"}
          </button>
        )}
        {forgot && (
          <form onSubmit={requestReset} className="mt-3 flex flex-col gap-3">
            <p className="text-xs text-slate-400">We will email a link that is valid for one hour.</p>
            <button type="submit" disabled={busy || !email} className="self-start rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-40">Send reset link</button>
          </form>
        )}
        {notice && <p role="status" className="mt-3 text-sm text-slate-300">{notice}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </section>
      <p className="text-xs text-slate-500">
        Only signed-in users have analyses, corrections, chat history and saved versions stored. Sessions last 7 days.
      </p>
    </div>
  );
}
