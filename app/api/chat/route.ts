import { NextRequest, NextResponse } from "next/server";
import { generateChatReply } from "@/lib/ai";
import { buildChatSystemPrompt } from "@/lib/prompts";
import { chatRequestSchema, formatZodError, MAX_SOURCE_LENGTH } from "@/lib/api/validation";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import {
  apiError,
  classifyError,
  contentLengthExceeded,
  rateLimitHeaders,
} from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 30;

const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = MAX_SOURCE_LENGTH + 64_000;

export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`chat:${clientKey(req)}`, RATE_LIMIT, RATE_WINDOW_MS);
  const headers = rateLimitHeaders(limit);

  if (!limit.allowed) {
    return apiError(
      "rate_limited",
      `Rate limit exceeded. Retry in ${limit.retryAfterSeconds}s.`,
      headers
    );
  }

  if (contentLengthExceeded(req, MAX_BODY_BYTES)) {
    return apiError("payload_too_large", "Request body is too large.", headers);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("invalid_request", "Request body must be valid JSON.", headers);
  }

  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("invalid_request", formatZodError(parsed.error), headers);
  }

  const { messages, contractContext } = parsed.data;

  const systemInstruction = buildChatSystemPrompt(
    contractContext?.sourceCode,
    contractContext?.analysis ? JSON.stringify(contractContext.analysis) : undefined,
    contractContext?.summary ? JSON.stringify(contractContext.summary) : undefined,
    contractContext?.correction ? JSON.stringify(contractContext.correction) : undefined
  );

  try {
    const reply = await generateChatReply(messages, systemInstruction);
    return NextResponse.json(
      {
        role: "assistant",
        content: reply.text,
        provider: reply.providerId,
        model: reply.model,
      },
      { headers }
    );
  } catch (err) {
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
