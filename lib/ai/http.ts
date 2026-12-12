export const DEFAULT_TIMEOUT_MS = 45_000;

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, body: string) {
    super(`HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = "ProviderHttpError";
    this.status = status;
    // 429 and 5xx are worth trying the next provider for; a 400/401/404 means
    // this request or this key is wrong and every retry will fail the same way.
    this.retryable = status === 429 || status >= 500;
  }
}

/**
 * POSTs JSON with a hard timeout.
 *
 * The timeout matters more than usual here: these routes sit behind a
 * serverless `maxDuration`, and a provider that hangs would otherwise burn the
 * entire request budget and take the whole waterfall down with it — the later
 * providers would never get their turn.
 */
export async function postJSON<T = any>(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ProviderHttpError(res.status, text);
    }

    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
