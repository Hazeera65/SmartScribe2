import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h2 className="text-xl font-semibold">Page not found</h2>
      <p className="text-sm text-slate-400">That route doesn&apos;t exist.</p>
      <Link
        href="/"
        className="rounded-md border border-border px-4 py-2 text-sm text-slate-200 transition hover:border-accent"
      >
        Back to home
      </Link>
    </div>
  );
}
