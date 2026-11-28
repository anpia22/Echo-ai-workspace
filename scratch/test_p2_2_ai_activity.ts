/**
 * P2.2 step 5: the "AI is working" indicator. Pure logic and structural checks. No network.
 *
 * Run: npx tsx scratch/test_p2_2_ai_activity.ts
 */
import { readFileSync } from "node:fs";
import {
  AI_ACTIVITY_EVENT, AI_ACTIVITY_TTL_MS, applyAiActivity, describeAiActivity, parseAiActivity, pruneAiActivity,
  type AiActivity, type AiActivityEvent,
} from "../src/app/lib/collaboration/aiActivity";
import { STREAM_DEADLINE_MS } from "../src/app/lib/streaming/analyzeStream";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

const event = (senderId: string, conversationId: string, working: boolean): AiActivityEvent => ({
  type: AI_ACTIVITY_EVENT, roomId: "r", senderId, conversationId, working,
});
const people = [{ userId: "sam", displayName: "Sam" }, { userId: "kit", displayName: "Kit" }];

check("a good message is read", parseAiActivity(event("sam", "c1", true))?.working === true);
check("anything incomplete is refused",
  [null, "x", {}, { ...event("sam", "c1", true), conversationId: "" }, { ...event("sam", "c1", true), working: "yes" }, { ...event("sam", "c1", true), type: "NODE_UPSERT" }]
    .every((p) => parseAiActivity(p) === null));

let state: AiActivity[] = applyAiActivity([], event("sam", "c1", true), 1000);
check("shown to someone on the same conversation, by name", describeAiActivity(state, "c1", people) === "Echo is working for Sam…");
check("not shown on another conversation", describeAiActivity(state, "c2", people) === null && describeAiActivity(state, null, people) === null);
check("an unknown person is still shown", describeAiActivity(state, "c1", []) === "Echo is working for a collaborator…");
state = applyAiActivity(state, event("kit", "c1", true), 1000);
check("several people are counted", describeAiActivity(state, "c1", people) === "Echo is working for 2 people…");
state = applyAiActivity(state, event("kit", "c1", false), 1100);
check("finished removes that person only", state.length === 1 && state[0].senderId === "sam");
state = applyAiActivity(state, event("sam", "c2", true), 1200);
check("one entry per person", state.length === 1 && state[0].conversationId === "c2");
check("a late 'finished' for the older request changes nothing", applyAiActivity(state, event("sam", "c1", false), 1300) === state);
check("it outlasts the longest request", AI_ACTIVITY_TTL_MS > STREAM_DEADLINE_MS);
check("it expires on its own", pruneAiActivity(state, 1200 + AI_ACTIVITY_TTL_MS).length === 0 && pruneAiActivity(state, 1300) === state);
check("it goes when the person leaves the room", pruneAiActivity(state, 1300, new Set(["kit"])).length === 0);

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const hook = read("src/app/lib/collaboration/useRoomChannel.ts");
const page = read("src/app/app/page.tsx");
check("the room listens for it, in this room only and not from itself",
  /parseAiActivity\(payload\)[\s\S]{0,200}event\.roomId !== roomId \|\| event\.senderId === participant\.userId/.test(hook));
check("only the fact is sent", /type: AI_ACTIVITY_EVENT,\n\s*roomId: meta\.roomId,\n\s*senderId: meta\.senderId,\n\s*conversationId,\n\s*working,\n/.test(hook));
check("people who leave are cleared", /setAiActivity\(\(current\) => pruneAiActivity\(current, Date\.now\(\), activeIds\)\)/.test(hook));
check("the app says when a request starts", /broadcastAiActivity\(requestConversationId, true\)/.test(page));
check("and when it ends, however it ends", /finally \{[\s\S]{0,200}broadcastAiActivity\(requestConversationId, false\)/.test(page));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
