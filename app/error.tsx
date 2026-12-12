"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app/error]", error);
  }, [error]);

  return (
    <div className="flex flex-col items-start gap-4 rounded-lg border border-danger/30 bg-danger/10 p-6">
      <h2 className="text-xl font-semibold text-danger">Something went wrong</h2>
      <p className="text-sm text-slate-300">
        An unexpected error occurred while rendering this page.
      </p>
      {error.digest && (
        <p className="font-mono text-xs text-slate-500">digest: {error.digest}</p>
      )}
      <button
        onClick={reset}
        className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg transition hover:opacity-90"
      >
        Try again
      </button>
    </div>
  );
}
