/**
 * P0.2 — token counts from an OpenAI-compatible completion (`usage.prompt_tokens`
 * and `usage.completion_tokens`). Counts only; never the prompt or the reply.
 *
 * The numbers travel on internal response headers. The usage guard reads them,
 * stores them, and strips the headers before the browser sees the response.
 */

export const AI_PROMPT_TOKENS_HEADER = "x-echo-prompt-tokens";
export const AI_COMPLETION_TOKENS_HEADER = "x-echo-completion-tokens";

export type TokenCounts = {
  promptTokens: number | null;
  completionTokens: number | null;
};

function nonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/** Reads token counts from a provider `usage` object. Missing or junk fields become null. */
export function readTokenUsage(usage: unknown): TokenCounts {
  if (!usage || typeof usage !== "object") {
    return { promptTokens: null, completionTokens: null };
  }
  const row = usage as { prompt_tokens?: unknown; completion_tokens?: unknown };
  return {
    promptTokens: nonNegativeInt(row.prompt_tokens),
    completionTokens: nonNegativeInt(row.completion_tokens),
  };
}

/** Headers for a response the usage guard will record and then remove. */
export function tokenHeaders(usage: unknown): Record<string, string> {
  const counts = readTokenUsage(usage);
  const headers: Record<string, string> = {};
  if (counts.promptTokens !== null) headers[AI_PROMPT_TOKENS_HEADER] = String(counts.promptTokens);
  if (counts.completionTokens !== null) headers[AI_COMPLETION_TOKENS_HEADER] = String(counts.completionTokens);
  return headers;
}

/** Parses one internal header back into a count. Absent or junk is null. */
export function tokenCountFromHeader(response: Response, name: string): number | null {
  const raw = response.headers.get(name);
  if (raw == null || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}
