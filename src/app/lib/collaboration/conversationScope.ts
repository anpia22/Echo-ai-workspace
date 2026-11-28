/**
 * A room is shared by everyone who has its link, but each person may have a different
 * conversation open. Canvas messages (sync, nodes, edges, groups) are therefore labelled with
 * the sender's conversation and applied only by someone who has that same conversation open.
 * Without this, a canvas lands on whatever the receiver is looking at and their next edit saves
 * it into the wrong conversation.
 *
 * Anything unlabelled (an older tab, or no conversation open) is refused.
 */

/** The payload labelled with the conversation, or null when there is nothing to label it with. */
export function labelWithConversation<T extends object>(
  payload: T,
  conversationId: string | null
): (T & { conversationId: string }) | null {
  return conversationId ? { ...payload, conversationId } : null;
}

export function isForOpenConversation(payload: unknown, openConversationId: string | null): boolean {
  if (!openConversationId || typeof payload !== "object" || payload === null) {
    return false;
  }
  return (payload as { conversationId?: unknown }).conversationId === openConversationId;
}
