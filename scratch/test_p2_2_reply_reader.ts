/**
 * P2.2 step 1: the incremental reply reader. Pure: no network.
 *
 * Run: npx tsx scratch/test_p2_2_reply_reader.ts
 */
import { createReplyReader, type ReplyEvent } from "../src/app/lib/streaming/replyReader";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  - " + detail : ""}`);
}

function read(chunks: string[]) {
  const reader = createReplyReader();
  const events: ReplyEvent[] = chunks.flatMap((c) => reader.push(c));
  return {
    message: events.map((e) => (e.type === "message" ? e.text : "")).join(""),
    actions: events.flatMap((e) => (e.type === "action" ? [e.action] : [])),
    events,
    complete: reader.isComplete(),
    broken: reader.isBroken(),
  };
}

/** The same result as parsing the whole reply, however it is cut up. */
function matchesWhole(text: string, json: string): string | null {
  const whole = JSON.parse(json) as { message?: unknown; actions?: unknown };
  const message = typeof whole.message === "string" ? whole.message : "";
  const actions = JSON.stringify(Array.isArray(whole.actions) ? whole.actions : []);
  const ways: Array<[string, string[]]> = [["whole", [text]], ["one character at a time", text.split("")]];
  for (let i = 1; i < text.length; i++) ways.push([`split at ${i}`, [text.slice(0, i), text.slice(i)]]);
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let run = 0; run < 200; run++) {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; ) {
      const size = 1 + random(9);
      chunks.push(text.slice(i, i + size));
      i += size;
    }
    ways.push([`random ${run}`, chunks]);
  }
  for (const [name, chunks] of ways) {
    const r = read(chunks);
    if (r.broken || !r.complete || r.message !== message || JSON.stringify(r.actions) !== actions) {
      return `${name}: ${JSON.stringify({ broken: r.broken, complete: r.complete, message: r.message, actions: r.actions })}`;
    }
  }
  return null;
}

const typical = JSON.stringify({
  message: "I added a solution and linked it.",
  actions: [
    { type: "CREATE_NODE", nodeType: "solution", title: "Add social login", description: "One tap" },
    { type: "CREATE_EDGE", sourceTitle: "Add social login", targetTitle: "Drop off", relationship: "solves" },
  ],
});
const awkward = JSON.stringify({
  message: 'Quotes "here", a \\ slash, {braces} [brackets],\nnew line, tab\t, café, 🚀 and "actions": [',
  actions: [
    { type: "CREATE_NODE", title: 'A } ] " \\ title', description: "{[" },
    { type: "MOVE_NODE", targetTitle: "x", position: { x: -1.5e2, y: 0 } },
    { type: "GROUP_NODES", nodeTitles: ["a", "b"], groupTitle: "🚀" },
  ],
});
const cases: Array<[string, string, string]> = [
  ["typical reply", typical, typical],
  ["quotes, braces, escapes and emoji", awkward, awkward],
  ["pretty printed", JSON.stringify(JSON.parse(typical), null, 2), typical],
  ["inside a code fence", "```json\n" + typical + "\n```", typical],
  ["no actions", '{"message":"That makes sense","actions":[]}', '{"message":"That makes sense","actions":[]}'],
  ["unicode escapes", '{"message":"caf\\u00e9 \\ud83d\\ude80","actions":[]}', '{"message":"caf\\u00e9 \\ud83d\\ude80","actions":[]}'],
  ["actions before message", '{"actions":[{"type":"X"}],"message":"hi"}', '{"actions":[{"type":"X"}],"message":"hi"}'],
  ["extra keys are passed over", '{"a":1,"b":{"actions":[{"type":"NO"}]},"c":"}\\"","d":null,"message":"hi","e":[1,[2]],"actions":[{"type":"X"}],"f":true}',
    '{"message":"hi","actions":[{"type":"X"}]}'],
];

for (const [name, text, json] of cases) {
  const problem = matchesWhole(text, json);
  check(`${name}: same result however it is split`, problem === null, problem ?? "");
}

{
  const reader = createReplyReader();
  const cut = typical.indexOf("linked");
  const first = reader.push(typical.slice(0, cut));
  check("message text is returned before the reply is finished", first.length === 1 && first[0].type === "message" && first[0].text === "I added a solution and ");
  const afterFirstAction = typical.indexOf('},{"type":"CREATE_EDGE"') + 1;
  const next = reader.push(typical.slice(cut, afterFirstAction));
  check("an action is returned as soon as it is complete", next.filter((e) => e.type === "action").length === 1 && next[0].type === "message");
  check("not complete until the object closes", !reader.isComplete());
}
{
  const r = read([typical.slice(0, typical.indexOf('"solves"'))]);
  check("a cut-off reply gives only the finished action", r.actions.length === 1 && !r.complete && !r.broken);
  check("half an emoji is held back", read(['{"message":"a\\ud83d']).message === "a");
}

const unfollowable: Array<[string, string]> = [
  ["prose before the JSON", 'Sure! Here is the plan you asked for: {"message":"x","actions":[]}'],
  ["reasoning before the JSON", '<think>{"actions":[{"type":"DELETE_NODE"}]}</think>{"message":"x"}'],
  ["a bad escape", '{"message":"a\\q","actions":[{"type":"X"}]}'],
  ["a bad action", '{"message":"a","actions":[{"type":}, {"type":"X"}]}'],
  ["a non-object action", '{"message":"a","actions":["DELETE", {"type":"X"}]}'],
  ["a repeated key", '{"actions":[],"actions":[{"type":"X"}]}'],
  ["a missing comma", '{"message":"a" "actions":[{"type":"X"}]}'],
];
for (const [name, text] of unfollowable) {
  const r = read([text]);
  check(`${name}: stops and returns no actions`, r.broken && r.actions.length === 0, JSON.stringify(r.actions));
}
{
  const reader = createReplyReader();
  reader.push('{"message" nonsense');
  check("once stopped it stays stopped", reader.push(typical).length === 0 && reader.isBroken());
}
check("text after the object is ignored", read(['{"actions":[]} {"actions":[{"type":"X"}]}']).actions.length === 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
