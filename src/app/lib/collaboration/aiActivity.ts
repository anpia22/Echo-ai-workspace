/**
 * P2.2 step 5: "someone's AI request is running", so others in a room know a change may be coming.
 *
 * Only that fact is shared: no prompt, reply or preview. Every entry carries the conversation the
 * request belongs to, is shown only to people with that conversation open, and expires on its
 * own so a closed tab can never leave it stuck.
 */
export const AI_ACTIVITY_EVENT = "AI_ACTIVITY";
/** Longer than the longest a request can run (55 s on the server). */
export const AI_ACTIVITY_TTL_MS = 70_000;

export type AiActivityEvent = {
  type: typeof AI_ACTIVITY_EVENT;
  roomId: string;
  senderId: string;
  conversationId: string;
  working: boolean;
};

export type AiActivity = { senderId: string; conversationId: string; expiresAt: number };

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function parseAiActivity(payload: unknown): AiActivityEvent | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as Record<string, unknown>;
  if (p.type !== AI_ACTIVITY_EVENT || !text(p.roomId) || !text(p.senderId) || !text(p.conversationId) || typeof p.working !== "boolean") {
    return null;
  }
  return { type: AI_ACTIVITY_EVENT, roomId: p.roomId, senderId: p.senderId, conversationId: p.conversationId, working: p.working };
}

/** One entry per person: a new "working" replaces it, "finished" removes it. */
export function applyAiActivity(current: AiActivity[], event: AiActivityEvent, now: number): AiActivity[] {
  const others = current.filter((a) => a.senderId !== event.senderId);
  if (!event.working) {
    // "Finished" for an older conversation must not clear a newer request.
    const mine = current.find((a) => a.senderId === event.senderId);
    return mine && mine.conversationId === event.conversationId ? others : current;
  }
  return [...others, { senderId: event.senderId, conversationId: event.conversationId, expiresAt: now + AI_ACTIVITY_TTL_MS }];
}

/** Drops expired entries and, when given, entries of people no longer in the room. */
export function pruneAiActivity(current: AiActivity[], now: number, presentIds?: ReadonlySet<string>): AiActivity[] {
  const next = current.filter((a) => a.expiresAt > now && (!presentIds || presentIds.has(a.senderId)));
  return next.length === current.length ? current : next;
}

/** The sentence to show for this conversation, or null. */
export function describeAiActivity(
  activity: AiActivity[],
  conversationId: string | null,
  participants: Array<{ userId: string; displayName: string }>
): string | null {
  const here = activity.filter((a) => a.conversationId === conversationId);
  if (here.length === 0) return null;
  if (here.length > 1) return `Echo is working for ${here.length} people…`;
  const name = participants.find((p) => p.userId === here[0].senderId)?.displayName;
  return `Echo is working for ${name ?? "a collaborator"}…`;
}
