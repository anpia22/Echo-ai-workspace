/**
 * Live rooms only exchange canvas messages between people with the same conversation open.
 * Covers the filter itself and that every canvas message in the room hook goes through it.
 *
 * Run: npx tsx scratch/test_p2_1_room_conversation_scope.ts
 */
import { readFileSync } from "node:fs";
import { isForOpenConversation, labelWithConversation } from "../src/app/lib/collaboration/conversationScope";
import { parseNodeCollaborationEvent } from "../src/app/lib/collaboration/nodeEvents";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

const A = "conversation-a";
const B = "conversation-b";
const message = { type: "NODE_DELETED", roomId: "r", senderId: "s", nodeId: "n" };
const fromA = labelWithConversation(message, A);

check("a message is labelled with the sender's conversation", fromA?.conversationId === A && fromA.nodeId === "n");
check("labelling does not change the original", !("conversationId" in message));
check("nothing is sent with no conversation open", labelWithConversation(message, null) === null);
check("same conversation: applied", isForOpenConversation(fromA, A));
check("different conversation: refused", !isForOpenConversation(fromA, B));
check("unlabelled message from an older tab: refused", !isForOpenConversation(message, A));
check("receiver with no conversation open: refused", !isForOpenConversation(fromA, null));
check("junk payloads are refused", [null, undefined, "x", 3].every((p) => !isForOpenConversation(p, A)));
check("a labelled message still parses as an event", parseNodeCollaborationEvent(fromA) !== null);

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const hook = read("src/app/lib/collaboration/useRoomChannel.ts");
const canvasEvents = [
  "REQUEST_SYNC", "SYNC_STATE", "NODE_UPSERT", "NODE_DELETED", "NODE_MOVED",
  "EDGE_UPSERT", "EDGE_DELETED", "GROUP_UPSERT", "GROUP_DELETED",
];
for (const name of canvasEvents) {
  check(
    `${name} is only sent labelled`,
    new RegExp(String.raw`sendCanvasMessage\(\s*channel,\s*${name}_EVENT,`).test(hook) &&
      !new RegExp(String.raw`event: ${name}_EVENT,\s*payload:`).test(hook)
  );
}
for (const handler of ["handleNodeEvent", "handleEdgeEvent", "handleGroupEvent"]) {
  check(`${handler} ignores other conversations`, new RegExp(String.raw`const ${handler} = [^\n]*\n\s*if \(cancelled \|\| !inOpenConversation\(payload\)\)`).test(hook));
}
check("sync requests from another conversation are not answered", hook.includes("!isRequestSyncPayload(payload) || !inOpenConversation(payload)"));
check("a canvas for another conversation is not applied", hook.includes("!isSyncStatePayload(payload) || !inOpenConversation(payload)"));
check("the app tells the room which conversation is open", read("src/app/app/page.tsx").includes("getConversationId: () => activeConversationIdRef.current,"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
