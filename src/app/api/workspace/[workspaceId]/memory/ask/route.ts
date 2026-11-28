/**
 * P2.1: POST /api/workspace/[workspaceId]/memory/ask  { question }
 *
 * Answers a question from the workspace's saved nodes and messages, with sources.
 * Any member (viewers included) may ask: they can already read everything it searches.
 * Order matters: membership is checked before anything is counted, embedded or searched.
 * Counts against the same AI rate limit as /api/analyze. Question and answer are not logged.
 */
import { NextResponse } from "next/server";
import { AiCallFailed, classifyFailure, describeFailure } from "../../../../../lib/ai/resilience";
import { askMemory, MAX_QUESTION_CHARS, parseQuestion } from "../../../../../lib/memory/ask";
import { createAskDeps, MEMORY_ASK_MODEL } from "../../../../../lib/memory/askProvider";
import { EmbeddingError } from "../../../../../lib/memory/embeddings";
import { classifyAiError } from "../../../../../lib/observability/aiHealth";
import { logger } from "../../../../../lib/observability/logger";
import { resolveServerActor } from "../../../../../lib/persistence/server/auth";
import { requireWorkspaceMember } from "../../../../../lib/persistence/server/authorization";
import { getServerSupabaseClient } from "../../../../../lib/persistence/server/db";
import { PersistenceError } from "../../../../../lib/persistence/server/errors";
import { AI_ERROR_CODE_HEADER, AI_OUTCOME_HEADER, guardAiRequest } from "../../../../../lib/usage/aiGuard";
import { tokenHeaders } from "../../../../../lib/usage/tokens";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store" };

function failure(status: number, code: string, error: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ ok: false, code, error }, { status, headers: { ...NO_STORE, ...headers } });
}

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  if (!workspaceId || !UUID_REGEX.test(workspaceId)) {
    return failure(400, "VALIDATION_ERROR", "Invalid workspace ID");
  }

  try {
    const actor = await resolveServerActor(request);
    const client = getServerSupabaseClient();
    await requireWorkspaceMember(client, workspaceId, actor);

    const body = (await request.json().catch(() => null)) as { question?: unknown } | null;
    const question = parseQuestion(body?.question);
    if (!question) {
      return failure(400, "VALIDATION_ERROR", `Ask a question of 3 to ${MAX_QUESTION_CHARS} characters.`);
    }

    const apiKey = process.env.NVIDIA_API_KEY;
    if (!apiKey || apiKey === "mock-nvidia-key") {
      return failure(503, "ai_not_configured", "Workspace search is not available on this server.");
    }

    const guard = await guardAiRequest(request, { route: "memory_ask", model: MEMORY_ASK_MODEL });
    if (!guard.ok) return guard.response;

    let response: NextResponse;
    try {
      const result = await askMemory(client, workspaceId, question, createAskDeps(apiKey));
      response = NextResponse.json(
        { ok: true, answer: result.answer, sources: result.sources },
        { status: 200, headers: { ...NO_STORE, ...tokenHeaders(result.usage) } }
      );
    } catch (error) {
      response = aiFailure(error);
    }
    await guard.tracker.finish(response);
    return response;
  } catch (error) {
    if (error instanceof PersistenceError) {
      // The repository messages name user ids; send a plain one instead.
      const message =
        error.code === "UNAUTHORIZED" ? "Authentication required"
        : error.code === "FORBIDDEN" ? "You do not have access to this workspace."
        : "Could not search this workspace.";
      return failure(error.toHttpStatus(), error.code, message);
    }
    logger.error("memory.ask.failed", { workspaceId, error: error instanceof Error ? error.message : "unknown error" });
    return failure(500, "INTERNAL_ERROR", "Could not search this workspace.");
  }
}

/** Provider and database failures, worded the same way as /api/analyze. */
function aiFailure(error: unknown): NextResponse {
  const cause = error instanceof AiCallFailed ? error.cause : error;
  const kind =
    error instanceof AiCallFailed ? error.kind
    : error instanceof EmbeddingError && error.retryable ? "unavailable"
    : classifyFailure(error);
  const described = describeFailure(kind);
  // The shared wording promises the message is saved, which is not true for a question.
  const message = described.retryable
    ? "Echo's AI is not responding right now. Please try again in a moment."
    : "Could not search this workspace.";

  logger.warn("memory.ask.ai_failed", { kind, error: cause instanceof Error ? cause.message : "unknown error" });

  const headers: Record<string, string> = { [AI_ERROR_CODE_HEADER]: classifyAiError(cause) };
  if (kind === "timeout") headers[AI_OUTCOME_HEADER] = "timeout";
  else if (described.retryable) headers[AI_OUTCOME_HEADER] = "unavailable";
  if (described.retryAfterSeconds) headers["Retry-After"] = String(described.retryAfterSeconds);
  return failure(described.status, described.code, message, headers);
}
