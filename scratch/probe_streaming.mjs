/**
 * P2.2 step 0: does streaming the analyze model actually help?
 *
 * Sends made-up requests with the app's real system prompt and settings, streamed, and times
 * when the first text, the first complete action and the end arrive. No database, no user data.
 * Run: node --env-file=.env.local scratch/probe_streaming.mjs
 */
import { readFileSync } from "node:fs";
import OpenAI from "openai";

const MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
const client = new OpenAI({ baseURL: "https://integrate.api.nvidia.com/v1", apiKey: process.env.NVIDIA_API_KEY });

const route = readFileSync("src/app/api/analyze/route.ts", "utf8");
const system = route.match(/content: `(You are Echo,[\s\S]*?)`,\r?\n/)?.[1];
if (!system) throw new Error("could not read the system prompt from the analyze route");

const canvas = "CURRENT CANVAS GRAPH:\nNodes:\n- problem: Users drop off during signup\n- idea: Add social login\nEdges: none";
const asks = [
  "Add a solution for the signup drop off and connect it",
  "We decided to use social login. Capture that and link it to the problem",
  "Break this down: three causes of the drop off, each connected to the problem",
  "Create a task to run user interviews, a task to add analytics, and group them as Research",
  "Plan the launch: add the main tasks, one risk and one open question, and connect them",
  "Rename Add social login to Add Google login",
  "What should we focus on next?",
  "That makes sense",
  "Another cause is that the form asks for too much information",
  "Add five ideas to improve onboarding and connect each to the problem",
];

/** Index just past the first complete object in the "actions" array, or -1. */
function firstActionEnd(text) {
  const key = text.indexOf('"actions"');
  if (key < 0) return -1;
  const open = text.indexOf("[", key);
  if (open < 0) return -1;
  let depth = 0;
  let inString = false;
  for (let i = open + 1; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

async function run(ask) {
  const start = Date.now();
  const stream = await client.chat.completions.create(
    {
      model: MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: `${canvas}\n\nUSER SAYS: ${ask}` },
      ],
      temperature: 0.2,
      top_p: 0.7,
      max_tokens: 900,
      reasoning_effort: "none",
      stream: true,
      stream_options: { include_usage: true },
    },
    { timeout: 60_000, maxRetries: 0 }
  );

  let text = "";
  let first = null;
  let firstAction = null;
  let chunks = 0;
  let usage = null;
  for await (const part of stream) {
    if (part.usage) usage = part.usage;
    const delta = part.choices?.[0]?.delta?.content;
    if (!delta) continue;
    chunks++;
    first ??= Date.now() - start;
    text += delta;
    if (firstAction === null && firstActionEnd(text) > 0) firstAction = Date.now() - start;
  }
  const total = Date.now() - start;

  let actions = null;
  try {
    actions = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).actions.length;
  } catch {
    // reported as unparsed
  }
  const m = text.indexOf('"message"');
  const a = text.indexOf('"actions"');
  return { first, firstAction, total, chunks, actions, messageFirst: m >= 0 && a >= 0 ? m < a : null, tokens: usage?.completion_tokens ?? null };
}

const s = (ms) => (ms === null ? "-" : (ms / 1000).toFixed(1) + "s");
const median = (list) => {
  const v = list.filter((x) => x !== null).sort((x, y) => x - y);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};

const results = [];
for (const [i, ask] of asks.entries()) {
  try {
    const r = await run(ask);
    results.push(r);
    console.log(`${String(i + 1).padStart(2)}. first text ${s(r.first)}  first action ${s(r.firstAction)}  done ${s(r.total)}  chunks ${r.chunks}  actions ${r.actions ?? "unparsed"}  messageFirst ${r.messageFirst}  tokens ${r.tokens ?? "none"}`);
  } catch (error) {
    console.log(`${String(i + 1).padStart(2)}. FAILED ${error?.status ?? ""} ${error?.message ?? error}`);
  }
}

const withActions = results.filter((r) => r.firstAction !== null);
console.log("\nmedians:", {
  firstText: s(median(results.map((r) => r.first))),
  firstAction: s(median(withActions.map((r) => r.firstAction))),
  done: s(median(results.map((r) => r.total))),
  doneWhenThereAreActions: s(median(withActions.map((r) => r.total))),
  succeeded: `${results.length}/${asks.length}`,
});
