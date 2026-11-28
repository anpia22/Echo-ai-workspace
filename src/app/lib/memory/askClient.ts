/**
 * P2.1: browser side of "ask this workspace". Client safe: types only from the server module.
 * Never throws; every outcome is something the dialog can show.
 */
import type { AskSource } from "./ask";

export type { AskSource };

export type AskOutcome =
  | { ok: true; answer: string; sources: AskSource[] }
  | {
      ok: false;
      message: string;
      /** The AI limit was reached: asking again before `waitSeconds` cannot work. */
      limited: boolean;
      waitSeconds: number | null;
      retryable: boolean;
    };

type Body = {
  ok?: boolean;
  answer?: unknown;
  sources?: unknown;
  code?: unknown;
  /** A sentence from this endpoint and the rate limiter, an object from the sign-in check. */
  error?: unknown;
  retryAfterSeconds?: unknown;
};

function errorMessage(error: unknown): string | null {
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : null;
}

export async function askWorkspace(
  workspaceId: string,
  question: string,
  fetcher: typeof fetch = fetch
): Promise<AskOutcome> {
  let status = 0;
  let body: Body = {};
  try {
    const res = await fetcher(`/api/workspace/${encodeURIComponent(workspaceId)}/memory/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    });
    status = res.status;
    body = ((await res.json().catch(() => null)) ?? {}) as Body;
  } catch {
    return {
      ok: false,
      message: "Could not reach Echo. Check your connection and try again.",
      limited: false,
      waitSeconds: null,
      retryable: true,
    };
  }

  if (status === 200 && typeof body.answer === "string" && Array.isArray(body.sources)) {
    return { ok: true, answer: body.answer, sources: body.sources as AskSource[] };
  }

  const limited = status === 429;
  const wait = Number(body.retryAfterSeconds);
  return {
    ok: false,
    message:
      status === 401
        ? "Sign in again to search this workspace."
        : errorMessage(body.error) ?? "Could not search this workspace.",
    limited,
    waitSeconds: limited && Number.isFinite(wait) && wait > 0 ? wait : null,
    // A server error may pass; a refused or invalid request will not.
    retryable: !limited && status >= 500,
  };
}
