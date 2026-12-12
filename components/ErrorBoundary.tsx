"use client";

import React from "react";

interface Props {
  children: React.ReactNode;
  /** Shown instead of the default panel when provided. */
  fallback?: React.ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches render-time exceptions so one malformed analysis result can't blank
 * the whole page. Error boundaries have to be class components — there is no
 * hook equivalent for componentDidCatch.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  private reset = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback;

    return (
      <div className="rounded-lg border border-danger/30 bg-danger/10 p-5">
        <h3 className="mb-1 font-semibold text-danger">Something broke while rendering this view</h3>
        <p className="mb-3 text-sm text-slate-300">
          The analysis may have completed — this is a display error, not necessarily an analysis
          failure.
        </p>
        <pre className="mb-3 overflow-x-auto rounded bg-bg p-3 font-mono text-xs text-slate-400">
          {this.state.error.message}
        </pre>
        <button
          onClick={this.reset}
          className="rounded-md border border-border px-4 py-2 text-sm text-slate-200 transition hover:border-accent"
        >
          Try again
        </button>
      </div>
    );
  }
}
