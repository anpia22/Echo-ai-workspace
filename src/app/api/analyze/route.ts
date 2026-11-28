import OpenAI from "openai";
import { NextResponse } from "next/server";
import {
  buildExplicitGraphEvidence,
  buildGraphContext,
  buildGraphInsightFacts,
  buildGraphRecommendationFacts,
  classifyGraphInsightIntent,
  formatExplicitGraphEvidence,
  formatGraphInsightFacts,
  formatGraphRecommendationFacts,
  isReadOnlyInsightRequest,
  isRecommendationIntent,
  logGraphContext,
  logGraphInsight,
  logGraphRecommendation,
} from "../../lib/graphContext";
import { deduplicateActions } from "../../lib/deduplicateActions";
import { parseGroupNodesAction, resolveGroupMemberIds } from "../../lib/groupNodesAction";
import { parseMoveNodeAction } from "../../lib/moveNodeAction";
import { resolveServerActor } from "../../lib/persistence/server/auth";
import { AI_ERROR_CODE_HEADER, AI_OUTCOME_HEADER, guardAiRequest, type AiTracker } from "../../lib/usage/aiGuard";
import { tokenHeaders } from "../../lib/usage/tokens";
import {
  createReplyStream,
  openModelStream,
  STREAM_CONTENT_TYPE,
  STREAM_DEADLINE_MS,
  type ModelChunk,
  type StreamOutcome,
} from "../../lib/streaming/analyzeStream";
import { classifyAiError } from "../../lib/observability/aiHealth";
import { logger } from "../../lib/observability/logger";
import { AiCallFailed, classifyFailure, describeFailure, runWithResilience } from "../../lib/ai/resilience";
import { PersistenceError } from "../../lib/persistence/server/errors";
import {
  AIContextEngine,
  classifyAIIntent,
  buildHistoricalContextSection,
  buildUserPromptContent,
  type AIContext,
} from "../../lib/ai";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ANALYZE_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
// Optional second model tried once if the primary keeps failing with a transient error.
// Unset by default: set ANALYZE_FALLBACK_MODEL to a model id available on the same endpoint.
const ANALYZE_FALLBACK_MODEL = process.env.ANALYZE_FALLBACK_MODEL?.trim() || null;

const client = new OpenAI({
  baseURL: "https://integrate.api.nvidia.com/v1",
  apiKey: process.env.NVIDIA_API_KEY || "mock-nvidia-key",
});

type CanvasNode = {
  id?: string;
  title?: string;
  nodeType?: string;
  description?: string;
  position?: {
    x: number;
    y: number;
  };
};

type CanvasEdge = {
  sourceId?: string;
  targetId?: string;
  sourceTitle?: string;
  targetTitle?: string;
  relationship?: string;
};

type CanvasGroup = {
  id?: string;
  title?: string;
  memberIds?: string[];
};

type CanvasState = {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  groups: CanvasGroup[];
};

type CanvasAction = {
  type?: string;

  nodeType?: string;
  title?: string;
  description?: string;

  sourceTitle?: string;
  targetTitle?: string;
  relationship?: string;

  nodeTitles?: string[];
  groupTitle?: string;

  position?: {
    x?: number;
    y?: number;
  };

  updates?: {
    title?: string;
    description?: string;
    nodeType?: string;
  };
};

// ==================================================
// HELPERS
// ==================================================

function normalizeCanvas(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  canvas: any
): CanvasState {
  const nodes: CanvasNode[] = Array.isArray(
    canvas?.nodes
  )
    ? canvas.nodes
    : [];

  const rawEdges: CanvasEdge[] = Array.isArray(
    canvas?.edges
  )
    ? canvas.edges
    : [];

  const edges = rawEdges.map((edge) => {
    const sourceTitle =
      edge.sourceTitle ||
      nodes.find(
        (node) => node.id === edge.sourceId
      )?.title;

    const targetTitle =
      edge.targetTitle ||
      nodes.find(
        (node) => node.id === edge.targetId
      )?.title;

    return {
      ...edge,
      sourceTitle,
      targetTitle,
    };
  });

  return {
    nodes,
    edges,
    groups: Array.isArray(canvas?.groups) ? canvas.groups : [],
  };
}

function nodeExists(
  canvas: CanvasState,
  title: string
): boolean {
  return canvas.nodes.some(
    (node) => node.title === title
  );
}

function edgeExists(
  canvas: CanvasState,
  sourceTitle: string,
  targetTitle: string,
  relationship?: string
): boolean {
  return canvas.edges.some((edge) => {
    if (
      edge.sourceTitle !== sourceTitle ||
      edge.targetTitle !== targetTitle
    ) {
      return false;
    }

    if (!relationship) {
      return true;
    }

    return (
      edge.relationship === relationship
    );
  });
}

// ==================================================
// SERVER-SIDE ACTION VALIDATION
// ==================================================

export function validateActions(
  canvas: CanvasState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  actions: any[]
): CanvasAction[] {
  const uniqueActions = deduplicateActions(
    Array.isArray(actions) ? actions : []
  );
  const validActions: CanvasAction[] = [];

  // We maintain a temporary representation of the
  // canvas while validating actions sequentially.
  //
  // This allows:
  //
  // CREATE_NODE
  // +
  // CREATE_EDGE
  //
  // in the SAME AI response.

  const tempNodes = [...canvas.nodes];
  const tempEdges = [...canvas.edges];
  const tempGroups = [...(canvas.groups ?? [])];

  for (const action of uniqueActions) {
    if (!action || typeof action !== "object") {
      continue;
    }

    // ==================================================
    // CREATE_NODE
    // ==================================================

    if (
      action.type === "CREATE_NODE"
    ) {
      if (
        !action.title ||
        typeof action.title !== "string"
      ) {
        continue;
      }

      const exists = tempNodes.some(
        (node) =>
          node.title === action.title
      );

      if (exists) {
        console.warn(
          "Rejected duplicate CREATE_NODE:",
          action
        );

        continue;
      }

      tempNodes.push({
        title: action.title,
        nodeType: action.nodeType,
        description: action.description,
      });

      validActions.push(action);

      continue;
    }

    // ==================================================
    // CREATE_EDGE
    // ==================================================

    if (
      action.type === "CREATE_EDGE"
    ) {
      if (
        !action.sourceTitle ||
        !action.targetTitle
      ) {
        continue;
      }

      const sourceExists =
        tempNodes.some(
          (node) =>
            node.title ===
            action.sourceTitle
        );

      const targetExists =
        tempNodes.some(
          (node) =>
            node.title ===
            action.targetTitle
        );

      if (
        !sourceExists ||
        !targetExists
      ) {
        console.warn(
          "Rejected CREATE_EDGE because node does not exist:",
          action
        );

        continue;
      }

      const exists =
        tempEdges.some(
          (edge) =>
            edge.sourceTitle ===
            action.sourceTitle &&
            edge.targetTitle ===
            action.targetTitle &&
            edge.relationship ===
            action.relationship
        );

      if (exists) {
        console.warn(
          "Rejected duplicate CREATE_EDGE:",
          action
        );

        continue;
      }

      tempEdges.push({
        sourceTitle:
          action.sourceTitle,
        targetTitle:
          action.targetTitle,
        relationship:
          action.relationship,
      });

      validActions.push(action);

      continue;
    }

    // ==================================================
    // UPDATE_NODE
    // ==================================================

    if (
      action.type === "UPDATE_NODE"
    ) {
      if (
        !action.targetTitle ||
        typeof action.targetTitle !==
        "string" ||
        !action.updates ||
        typeof action.updates !==
        "object"
      ) {
        continue;
      }

      const nodeIndex =
        tempNodes.findIndex(
          (node) =>
            node.title ===
            action.targetTitle
        );

      if (nodeIndex === -1) {
        console.warn(
          "Rejected UPDATE_NODE because target does not exist:",
          action
        );

        continue;
      }

      const oldTitle =
        action.targetTitle;

      const newTitle =
        action.updates.title ??
        oldTitle;

      // ----------------------------------------------
      // Prevent rename collision
      // ----------------------------------------------

      if (
        newTitle !== oldTitle &&
        tempNodes.some(
          (node) =>
            node.title === newTitle
        )
      ) {
        console.warn(
          "Rejected UPDATE_NODE because new title already exists:",
          action
        );

        continue;
      }

      // ----------------------------------------------
      // Update node
      // ----------------------------------------------

      tempNodes[nodeIndex] = {
        ...tempNodes[nodeIndex],

        title: newTitle,

        description:
          action.updates.description ??
          tempNodes[nodeIndex]
            .description,

        nodeType:
          action.updates.nodeType ??
          tempNodes[nodeIndex]
            .nodeType,
      };

      // ----------------------------------------------
      // Update edge references after rename
      // ----------------------------------------------

      if (newTitle !== oldTitle) {
        for (
          let i = 0;
          i < tempEdges.length;
          i++
        ) {
          if (
            tempEdges[i]
              .sourceTitle === oldTitle
          ) {
            tempEdges[i] = {
              ...tempEdges[i],
              sourceTitle: newTitle,
            };
          }

          if (
            tempEdges[i]
              .targetTitle === oldTitle
          ) {
            tempEdges[i] = {
              ...tempEdges[i],
              targetTitle: newTitle,
            };
          }
        }
      }

      validActions.push(action);

      continue;
    }

    // ==================================================
    // DELETE_NODE
    // ==================================================

    if (
      action.type === "DELETE_NODE"
    ) {
      if (
        !action.targetTitle ||
        typeof action.targetTitle !==
        "string"
      ) {
        continue;
      }

      const nodeIndex =
        tempNodes.findIndex(
          (node) =>
            node.title ===
            action.targetTitle
        );

      if (nodeIndex === -1) {
        console.warn(
          "Rejected DELETE_NODE because target does not exist:",
          action
        );

        continue;
      }

      const deletedTitle =
        action.targetTitle;

      // Remove node
      tempNodes.splice(
        nodeIndex,
        1
      );

      // Remove connected edges
      for (
        let i = tempEdges.length - 1;
        i >= 0;
        i--
      ) {
        if (
          tempEdges[i].sourceTitle ===
          deletedTitle ||
          tempEdges[i].targetTitle ===
          deletedTitle
        ) {
          tempEdges.splice(i, 1);
        }
      }

      validActions.push(action);

      continue;
    }

    // ==================================================
    // DELETE_EDGE
    // ==================================================

    if (
      action.type === "DELETE_EDGE"
    ) {
      if (
        !action.sourceTitle ||
        !action.targetTitle
      ) {
        continue;
      }

      const sourceExists =
        tempNodes.some(
          (node) =>
            node.title ===
            action.sourceTitle
        );

      const targetExists =
        tempNodes.some(
          (node) =>
            node.title ===
            action.targetTitle
        );

      if (
        !sourceExists ||
        !targetExists
      ) {
        console.warn(
          "Rejected DELETE_EDGE because node does not exist:",
          action
        );

        continue;
      }

      const edgeIndex =
        tempEdges.findIndex(
          (edge) => {
            if (
              edge.sourceTitle !==
              action.sourceTitle ||
              edge.targetTitle !==
              action.targetTitle
            ) {
              return false;
            }

            if (
              action.relationship
            ) {
              return (
                edge.relationship ===
                action.relationship
              );
            }

            return true;
          }
        );

      if (edgeIndex === -1) {
        console.warn(
          "Rejected DELETE_EDGE because edge does not exist:",
          action
        );

        continue;
      }

      tempEdges.splice(
        edgeIndex,
        1
      );

      validActions.push(action);

      continue;
    }

    // ==================================================
    // MOVE_NODE
    // ==================================================

    if (action.type === "MOVE_NODE") {
      const moveNode = parseMoveNodeAction(action);

      if (!moveNode) {
        console.warn(
          "Rejected malformed MOVE_NODE:",
          action
        );

        continue;
      }

      const targetExists = tempNodes.some(
        (node) => node.title === moveNode.targetTitle
      );

      if (!targetExists) {
        console.warn(
          "Rejected MOVE_NODE because target does not exist:",
          action
        );

        continue;
      }

      validActions.push(action);

      continue;
    }

    // ==================================================
    // GROUP_NODES
    // ==================================================

    if (action.type === "GROUP_NODES") {
      const groupNodes = parseGroupNodesAction(action);

      if (!groupNodes) {
        console.warn(
          "Rejected malformed GROUP_NODES:",
          action
        );

        continue;
      }

      const memberIds = resolveGroupMemberIds(
        tempNodes.filter(
          (node): node is { id: string; title: string } =>
            typeof node.id === "string" &&
            node.id.length > 0 &&
            typeof node.title === "string"
        ),
        groupNodes.nodeTitles
      );

      if (!memberIds) {
        console.warn(
          "Rejected GROUP_NODES because a title is missing or ambiguous:",
          action
        );

        continue;
      }

      const memberIdSet = new Set(memberIds);

      for (let index = tempGroups.length - 1; index >= 0; index -= 1) {
        const group = tempGroups[index];
        const remaining = (group.memberIds ?? []).filter(
          (memberId) => !memberIdSet.has(memberId)
        );

        if (remaining.length === 0) {
          tempGroups.splice(index, 1);
          continue;
        }

        tempGroups[index] = {
          ...group,
          memberIds: remaining,
        };
      }

      tempGroups.push({
        title: groupNodes.groupTitle,
        memberIds,
      });

      validActions.push(action);

      continue;
    }

    // ==================================================
    // UNKNOWN ACTION
    // ==================================================

    console.warn(
      "Rejected unknown canvas action:",
      action
    );
  }

  return validActions;
}

function logMultiStepReasoning(
  transcript: string,
  candidateActions: unknown,
  validatedActions: unknown
) {
  if (process.env.NODE_ENV === "production") {
    return;
  }

  console.log("=== ECHO MULTI-STEP REASONING ===");
  console.log("User intent:", transcript);
  console.log(
    "Candidate actions:",
    JSON.stringify(candidateActions, null, 2)
  );
  console.log(
    "Validated actions:",
    JSON.stringify(validatedActions, null, 2)
  );
  console.log("=================================");
}

function stripPrivateReasoningFields(parsed: Record<string, unknown>) {
  delete parsed.chain_of_thought;
  delete parsed.internal_reasoning;
  delete parsed.private_reasoning;
}

function tryParseJson(text: string): unknown {
  return JSON.parse(text);
}

function stripMarkdownCodeFences(text: string): string {
  let next = text.trim();

  if (!next.startsWith("```")) {
    return next;
  }

  next = next.replace(/^```(?:json)?\s*/i, "");
  next = next.replace(/\s*```$/i, "");
  return next.trim();
}

function extractOutermostJsonObject(text: string): string | null {
  const start = text.indexOf("{");

  if (start === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === "\\") {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;
      }

      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      depth += 1;
      continue;
    }

    if (ch === "}") {
      depth -= 1;

      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
}

function recoverAiJson(content: string): unknown | undefined {
  const trimmed = content.trim();
  const unfenced = stripMarkdownCodeFences(trimmed);
  const candidates = [trimmed, unfenced];

  const extractedFromTrimmed =
    extractOutermostJsonObject(trimmed);
  const extractedFromUnfenced =
    extractOutermostJsonObject(unfenced);

  if (extractedFromTrimmed) {
    candidates.push(extractedFromTrimmed);
  }

  if (extractedFromUnfenced) {
    candidates.push(extractedFromUnfenced);
  }

  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(candidate)) {
      continue;
    }

    seen.add(candidate);

    try {
      return tryParseJson(candidate);
    } catch {
      continue;
    }
  }

  return undefined;
}

/**
 * P1.4: retries transient provider failures (timeout, 429, 5xx, network) inside a hard
 * 55 s budget, then optionally falls back to ANALYZE_FALLBACK_MODEL. Never hangs.
 */
async function callAnalyzeModel<T>(
  call: (model: string, timeoutMs: number) => Promise<T>
): Promise<T> {
  const result = await runWithResilience({
    primary: (timeoutMs) => call(ANALYZE_MODEL, timeoutMs),
    fallback: ANALYZE_FALLBACK_MODEL
      ? (timeoutMs) => call(ANALYZE_FALLBACK_MODEL, timeoutMs)
      : undefined,
    onRetry: ({ attempt, kind, delayMs }) =>
      logger.warn("ai.request.retrying", { route: "analyze", attempt, kind, delayMs }),
  });
  if (result.attempts > 1 || result.usedFallback) {
    logger.info("ai.request.recovered", {
      route: "analyze",
      attempts: result.attempts,
      usedFallback: result.usedFallback,
    });
  }
  return result.value;
}

function parseAiResponseContent(
  content: string
): { ok: true; value: unknown } | { ok: false } {
  try {
    return {
      ok: true,
      value: tryParseJson(content),
    };
  } catch {
    console.error(
      "NVIDIA JSON parse failed"
    );
    console.error(
      "NVIDIA JSON recovery attempted"
    );

    const recovered = recoverAiJson(content);

    if (recovered !== undefined) {
      console.error(
        "NVIDIA JSON recovery succeeded"
      );

      return {
        ok: true,
        value: recovered,
      };
    }

    console.error(
      "NVIDIA JSON recovery failed"
    );

    return { ok: false };
  }
}

/**
 * Everything that happens to a complete model reply: parse (with recovery), check the shape,
 * validate the actions and strip them for read-only questions. Shared by the streamed and the
 * ordinary reply so both end in the same result.
 */
function finalizeReply(
  content: string | null | undefined,
  transcript: string,
  currentCanvas: CanvasState,
  graphContext: ReturnType<typeof buildGraphContext>
): { body: Record<string, unknown>; errorCode?: string } {
  const graphInsightFacts = buildGraphInsightFacts(graphContext);
  const graphRecommendationFacts = buildGraphRecommendationFacts(graphContext, graphInsightFacts);
  const graphInsightIntent = classifyGraphInsightIntent(transcript);
  const unparseableReply = () => ({
    body: {
      message: "I couldn't reliably interpret that response. Please try again.",
      actions: [],
    },
    errorCode: "unparseable_response",
  });

  if (!content) {
    throw new Error(
      "Empty AI response"
    );
  }

  // Model output derives from user content: never print it in production logs.
  if (process.env.NODE_ENV !== "production") {
    console.log(
      "RAW AI RESPONSE:",
      content
    );
  }

  const parsedResult =
    parseAiResponseContent(
      content
    );

  if (!parsedResult.ok) {
    return unparseableReply();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parsed: any = parsedResult.value;

  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    return unparseableReply();
  }

  // ==================================================
  // BASIC RESPONSE VALIDATION
  // ==================================================

  if (
    typeof parsed.message !==
    "string"
  ) {
    parsed.message =
      "Echo processed your request.";
  }

  if (
    !Array.isArray(
      parsed.actions
    )
  ) {
    parsed.actions = [];
  }

  if (
    parsed &&
    typeof parsed === "object"
  ) {
    stripPrivateReasoningFields(parsed);
  }

  // ==================================================
  // SERVER-SIDE ACTION VALIDATION
  // ==================================================

  const validatedActions =
    validateActions(
      currentCanvas,
      parsed.actions
    );

  const readOnlyInsight = isReadOnlyInsightRequest(
    transcript
  );
  const insightActions = readOnlyInsight
    ? []
    : validatedActions;

  if (
    readOnlyInsight &&
    validatedActions.length > 0
  ) {
    console.warn(
      "Stripped canvas actions from read-only insight request"
    );
  }

  logGraphInsight(
    graphInsightIntent,
    graphInsightFacts,
    insightActions
  );

  if (isRecommendationIntent(graphInsightIntent)) {
    logGraphRecommendation(
      graphInsightIntent,
      graphRecommendationFacts,
      insightActions
    );
  }

  logMultiStepReasoning(
    transcript,
    parsed.actions,
    insightActions
  );

  if (process.env.NODE_ENV !== "production") {
    console.log(
      "AI ACTIONS:",
      JSON.stringify(
        parsed.actions,
        null,
        2
      )
    );

    console.log(
      "VALIDATED ACTIONS:",
      JSON.stringify(
        insightActions,
        null,
        2
      )
    );
  }

  parsed.actions =
    insightActions;

  // ==================================================
  // RETURN
  // ==================================================

  return { body: parsed };
}

/** P1.4: classify a failure, tell the user plainly, and never leak provider details. */
function describeError(error: unknown) {
  const kind = error instanceof AiCallFailed ? error.kind : classifyFailure(error);
  const cause = error instanceof AiCallFailed ? error.cause : error;
  const failure = describeFailure(kind);
  const errorCode = classifyAiError(cause);

  if (failure.retryable) {
    logger.warn("ai.request.failed_transient", {
      route: "analyze",
      kind,
      attempts: error instanceof AiCallFailed ? error.attempts : 1,
    });
  } else {
    logger.reportError(cause, { route: "analyze", errorCode });
  }

  const headers: Record<string, string> = { [AI_ERROR_CODE_HEADER]: errorCode };
  if (kind === "timeout") headers[AI_OUTCOME_HEADER] = "timeout";
  else if (failure.retryable) headers[AI_OUTCOME_HEADER] = "unavailable";
  if (failure.retryAfterSeconds) headers["Retry-After"] = String(failure.retryAfterSeconds);

  return {
    status: failure.status,
    headers,
    body: {
      // `error` stays a string: the app shows it as-is in its error banner.
      error: failure.message,
      code: failure.code,
      retryable: failure.retryable,
      // Provider detail is for developers only and never sent in production.
      ...(process.env.NODE_ENV !== "production"
        ? { detail: (cause as { message?: string } | null)?.message }
        : {}),
    },
  };
}

/** What the usage log records for a stream, in the shape the guard reads. */
function streamOutcomeResponse(outcome: StreamOutcome): Response {
  const tokens = tokenHeaders(outcome.usage);
  if (outcome.kind === "error") {
    const failed = describeError(outcome.error);
    return new Response(null, { status: failed.status, headers: { ...failed.headers, ...tokens } });
  }
  if (outcome.kind === "closed") {
    // The browser left. Not a provider failure, so it is not counted as one.
    logger.info("ai.stream.client_closed", { route: "analyze" });
    return new Response(null, { status: 200, headers: tokens });
  }
  return new Response(null, {
    status: 200,
    headers: { ...(outcome.errorCode ? { [AI_ERROR_CODE_HEADER]: outcome.errorCode } : {}), ...tokens },
  });
}

// ==================================================
// POST
// ==================================================

/**
 * P0.2: every request passes through the usage guard (identity, rate limit, usage log)
 * before the handler runs, including requests that carry no workspaceId.
 */
export async function POST(request: Request) {
  const guard = await guardAiRequest(request, { route: "analyze", model: ANALYZE_MODEL });
  if (!guard.ok) {
    return guard.response;
  }

  // A streamed reply is not finished when it is returned, so it records its own outcome.
  let recordsItself = false;
  const response = await handleAnalyze(request, () => {
    recordsItself = true;
    return guard.tracker;
  });
  if (!recordsItself) {
    await guard.tracker.finish(response);
  }
  return response;
}

/** P2.2: streaming is opt-in on both sides, so older tabs and other callers are unaffected. */
function wantsStream(request: Request): boolean {
  return (
    process.env.AI_STREAMING_ENABLED === "true" &&
    (request.headers.get("accept") ?? "").includes(STREAM_CONTENT_TYPE)
  );
}

async function handleAnalyze(
  request: Request,
  claimTracker: () => AiTracker
) {
  let providerUsage: unknown;
  try {
    const body =
      await request.json();

    const transcript =
      body.transcript;

    const currentCanvas =
      normalizeCanvas(
        body.currentCanvas
      );

    const conversationHistory =
      Array.isArray(
        body.conversationHistory
      )
        ? body.conversationHistory
        : [];

    const graphContext =
      buildGraphContext(
        currentCanvas.nodes,
        currentCanvas.edges
      );

    logGraphContext(graphContext);

    const explicitGraphEvidence = buildExplicitGraphEvidence(
      graphContext
    );
    const explicitGraphSummary = formatExplicitGraphEvidence(
      explicitGraphEvidence
    );
    const graphInsightFacts = buildGraphInsightFacts(graphContext);
    const graphInsightSummary = formatGraphInsightFacts(graphInsightFacts);
    const graphRecommendationFacts = buildGraphRecommendationFacts(
      graphContext,
      graphInsightFacts
    );
    const graphRecommendationSummary = formatGraphRecommendationFacts(
      graphRecommendationFacts
    );
    if (
      !transcript ||
      typeof transcript !==
      "string"
    ) {
      return NextResponse.json(
        {
          error:
            "Transcript is required",
        },
        {
          status: 400,
        }
      );
    }

    // ==================================================
    // PHASE 14.3: SERVER AI CONTEXT & AUTHORIZATION GUARD
    // ==================================================

    const workspaceId =
      typeof body.workspaceId === "string" ? body.workspaceId.trim() : undefined;
    let aiContext: AIContext | undefined;

    if (workspaceId) {
      if (!UUID_REGEX.test(workspaceId)) {
        return NextResponse.json(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: `Invalid workspace ID format: '${workspaceId}'`,
            },
          },
          { status: 400 }
        );
      }

      // Authoritative server-side identity resolution & workspace authorization
      const actor = await resolveServerActor(request);
      const contextEngine = new AIContextEngine();
      const classifiedIntent = classifyAIIntent(transcript);
      aiContext = await contextEngine.retrieveAIContext(actor, workspaceId, {
        intent: classifiedIntent,
        conversationId:
          typeof body.conversationId === "string" ? body.conversationId.trim() : undefined,
        meetingId:
          typeof body.meetingId === "string" ? body.meetingId.trim() : undefined,
        inMemoryCanvas: body.currentCanvas,
        inMemoryMessages: conversationHistory,
        includeCurrentCanvas: true,
        includeRelevantConversations: true,
        includeRelevantMeetings: true,
        includeMeetingInsights: Boolean(body.meetingId),
        includeTranscriptSegments: Boolean(body.meetingId),
      });

      if (process.env.NODE_ENV !== "production") {
        console.log(`[AIContextEngine] Intent '${classifiedIntent.intent}' resolved for workspace ${workspaceId}:`, {
          role: aiContext.workspace.role,
          intent: classifiedIntent,
          historicalSelection: aiContext.historicalSelection,
          conversations: aiContext.relevantConversations?.length ?? 0,
          meetings: aiContext.relevantMeetings?.length ?? 0,
          insights: aiContext.meetingInsights?.length ?? 0,
          segments: aiContext.transcriptSegments?.length ?? 0,
        });
      }
    }

    // ==================================================
    // AI REQUEST (Phase 14.5 Bounded Prompt Assembly)
    // ==================================================

    const historicalContextResult = aiContext
      ? buildHistoricalContextSection(aiContext)
      : undefined;

    const userPromptContent = buildUserPromptContent({
      transcript,
      conversationHistory,
      graphContext,
      explicitGraphSummary,
      graphInsightSummary,
      graphRecommendationSummary,
      historicalSectionText: historicalContextResult?.sectionText,
    });

    const aiStart = Date.now();

    console.log("🚀 Sending request to NVIDIA...");

    const requestFor = (model: string): OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming => ({
            model,

          messages: [
            {
              role: "system",
              content: `You are Echo, a conversational AI collaborative workspace partner, not a command executor.
Understand natural conversation. Modify the canvas only when meaningful. Answer casual or read-only questions with conversational text and "actions": []. Never create a node just because an idea is mentioned unless intent warrants capturing it.

## ACTION SCHEMA
Supported actions (Return ONLY these valid actions in a JSON array):
- CREATE_NODE: {"type": "CREATE_NODE", "nodeType": "problem|solution|decision|task|question|idea", "title": "string", "description": "string"}
- CREATE_EDGE: {"type": "CREATE_EDGE", "sourceTitle": "existing title", "targetTitle": "existing title", "relationship": "causes|solves|supports|requires|depends on|decided by|related to"}
- UPDATE_NODE: {"type": "UPDATE_NODE", "targetTitle": "existing title", "updates": {"title": "optional", "description": "optional", "nodeType": "optional"}}
- DELETE_NODE: {"type": "DELETE_NODE", "targetTitle": "existing title"}
- DELETE_EDGE: {"type": "DELETE_EDGE", "sourceTitle": "existing title", "targetTitle": "existing title", "relationship": "existing relationship"}
- MOVE_NODE: {"type": "MOVE_NODE", "targetTitle": "existing title", "position": {"x": 0, "y": 0}}
- GROUP_NODES: {"type": "GROUP_NODES", "nodeTitles": ["existing title"], "groupTitle": "string"}

## CANVAS SOURCE OF TRUTH
CURRENT CANVAS GRAPH is authoritative. Before creating, check if it exists. Do NOT duplicate. Reuse existing nodes via exact titles. Use UPDATE_NODE, MOVE_NODE, DELETE_NODE, CREATE_EDGE, GROUP_NODES. Only CREATE_NODE for genuinely new concepts. Do not invent node IDs.
Types: problem (issue/negative), solution (remedy), decision (explicit choice), task (actionable work), question (unresolved), idea (proposed). Only create meaningful information.

## REFERENCE RESOLUTION
Resolve "it", "this", "that", "this problem", "another cause", "rename it", "move it", "that relationship" using exact existing canvas titles/edges and recent conversation. Prefer the most recent relevant entity. Relationship references (e.g. "that relationship") use the most recently discussed existing edge. If ambiguous, ask a concise question and return "actions": []. Never guess between multiple plausible nodes.
Prefer UPDATE_NODE over CREATE_NODE for revising existing nodes (e.g. "Rename X to Y").

## GRAPH REASONING & INSIGHTS
For read-only questions ("What's unresolved?", "focus next?", "causes?"), do not mutate the canvas. Use ONLY provided graph facts. Do not invent impact, priority, severity, metrics, business outcomes, or unsupported causes/relationships. If evidence lacks, say so. Read-only reasoning MUST return "actions": [].

## CAUSAL SIBLING RULE
When the user says "another cause" (or similar), interpret it as another peer cause of the SAME target problem, NOT a cause of the cause, unless explicitly stated.

## MULTI-ACTION ORDER
Break multi-step requests into minimum required actions. Execute in dependency order (e.g., CREATE_NODE before CREATE_EDGE that uses it). The newly created node must be referenced by its exact generated title in the subsequent edge. No intermediate nodes/edges unless requested.

## EXISTING CANVAS SAFETY
Never duplicate existing nodes, invent existing titles/IDs, link to nonexistent nodes, self-link, or delete edges without exact relationships. When modifying, preserve identity conceptually (use UPDATE_NODE).

## NATURAL-LANGUAGE INTENT
Interpret semantically, not by strict keywords.
- "Move X to the right" -> MOVE_NODE
- "Group the root causes together" -> GROUP_NODES
- "Rename X to Y" -> UPDATE_NODE
- "Remove that relationship" -> DELETE_EDGE
- "Add a solution for X and connect it" -> CREATE_NODE + CREATE_EDGE
- "That makes sense" -> conversational response + actions: []

## RESPONSE FORMAT
Return ONLY valid JSON (no markdown, no code fences, no extra text):
{
  "message": "short conversational response",
  "actions": []
}
Keep message concise. If no canvas mutation, actions must be empty.`,
            },

            {
              role: "user",
              content: userPromptContent,
            },
          ],

          temperature: 0.2,
          top_p: 0.7,
          max_tokens: 900,
          reasoning_effort: "none",
        });

    // ==================================================
    // P2.2: STREAMED REPLY (opt-in)
    // ==================================================

    if (wantsStream(request)) {
      const opened = await callAnalyzeModel((model, timeoutMs) =>
        openModelStream(
          (signal) =>
            client.chat.completions.create(
              { ...requestFor(model), stream: true, stream_options: { include_usage: true } },
              { timeout: timeoutMs, maxRetries: 0, signal }
            ) as PromiseLike<AsyncIterable<ModelChunk>>,
          timeoutMs
        )
      );
      const readOnly = isReadOnlyInsightRequest(transcript);
      const tracker = claimTracker();
      const stream = createReplyStream(opened, {
        deadlineAt: aiStart + STREAM_DEADLINE_MS,
        previewActions: (actions) => (readOnly ? [] : validateActions(currentCanvas, actions)),
        finalize: (content) => finalizeReply(content, transcript, currentCanvas, graphContext),
        describeError: (error) => {
          const failure = describeFailure(classifyFailure(error));
          return { error: failure.message, code: failure.code, retryable: failure.retryable };
        },
        record: (outcome) => tracker.finish(streamOutcomeResponse(outcome)),
      });
      return new Response(stream, {
        headers: {
          "Content-Type": `${STREAM_CONTENT_TYPE}; charset=utf-8`,
          // no-transform and X-Accel-Buffering stop compression and proxies holding lines back.
          "Cache-Control": "no-store, no-transform",
          "X-Accel-Buffering": "no",
        },
      });
    }

    const completion =
      await callAnalyzeModel((model, timeoutMs) => {
        return client.chat.completions.create(requestFor(model), {
          timeout: timeoutMs,
          maxRetries: 0,
        });
      });

    console.log(
      "⏱️ NVIDIA response time:",
      ((Date.now() - aiStart) / 1000).toFixed(2),
      "seconds"
    );

    // ==================================================
    // READ AI RESPONSE
    // ==================================================

    providerUsage = completion.usage;

    const result = finalizeReply(
      completion.choices[0]?.message?.content,
      transcript,
      currentCanvas,
      graphContext
    );

    return NextResponse.json(result.body, {
      headers: {
        ...(result.errorCode ? { [AI_ERROR_CODE_HEADER]: result.errorCode } : {}),
        ...tokenHeaders(providerUsage),
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    if (error instanceof PersistenceError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.toHttpStatus() }
      );
    }

    const failed = describeError(error);
    return NextResponse.json(failed.body, {
      status: failed.status,
      headers: { ...failed.headers, ...tokenHeaders(providerUsage) },
    });
  }
}
