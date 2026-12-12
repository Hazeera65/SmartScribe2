/**
 * Extracts a JSON object/array from a raw LLM response: strips markdown
 * code fences, then — if the tail was truncated mid-array (hit a token
 * limit) — trims back to the last complete top-level element so a partial
 * response still parses instead of throwing.
 */
export function extractJSON<T = any>(raw: string): T {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) text = fenced[1].trim();

  try {
    return JSON.parse(text);
  } catch {
    // fall through to repair
  }

  const embedded = extractCompleteJSON(text);
  if (embedded !== null) return embedded as T;

  const repaired = repairTruncatedJSON(text);
  if (repaired) {
    return JSON.parse(repaired);
  }

  throw new Error("Model response was not valid JSON and could not be repaired.");
}

function extractCompleteJSON(text: string): unknown | null {
  const start = findFirstJsonStart(text);
  if (start === -1) return null;

  const slice = text.slice(start);
  const stack: string[] = [];
  let inString = false;
  let escape = false;

  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
    } else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) return null;
      if (stack.length === 0) {
        try {
          return JSON.parse(slice.slice(0, i + 1));
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Repairs JSON truncated mid-response (hit a token limit) by walking the
 * text with a bracket stack and remembering the position right after every
 * closing `}`/`]` seen outside a string — each one marks a point where some
 * nested value just finished completely, at whatever depth it lives at
 * (this schema nests `findings`/`gasOptimizations` arrays inside a top-level
 * object, so a naive "top-level array" or "depth === 1" assumption misses
 * every array-element boundary). The LAST such position is the latest point
 * the text is structurally whole; slicing there and closing out whatever
 * the stack still has open at that point yields valid JSON that keeps every
 * fully-formed element and drops only the trailing partial one.
 */
function repairTruncatedJSON(text: string): string | null {
  const start = findFirstJsonStart(text);
  if (start === -1) return null;

  const slice = text.slice(start);
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  let lastSafeCut = -1;
  let lastSafeStack: string[] | null = null;

  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      stack.pop();
      lastSafeCut = i + 1;
      lastSafeStack = [...stack];
    }
  }

  // Already balanced — this isn't a truncation, it's genuinely malformed.
  if (stack.length === 0) return null;
  if (lastSafeCut === -1 || !lastSafeStack) return null;

  const closing = [...lastSafeStack].reverse().join("");
  return slice.slice(0, lastSafeCut) + closing;
}

function findFirstJsonStart(text: string): number {
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{" || ch === "[") return i;
  }

  return -1;
}
