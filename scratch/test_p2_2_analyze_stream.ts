/**
 * P2.2 step 2: streamed replies from /api/analyze.
 *
 * Calls the real route handler. `fetch` is replaced, so the "model" and the usage database are
 * fakes: no network and no real keys.
 *
 * Run: npx tsx scratch/test_p2_2_analyze_stream.ts
 */
import { createReplyStream, openModelStream, type ModelChunk, type StreamOutcome } from "../src/app/lib/streaming/analyzeStream";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  process.stdout.write(`  ${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  - " + detail : ""}\n`);
}

// ---------------------------------------------------------------- fake network
type Script = { reply?: string; status?: number; breakAfter?: number };
let script: Script = {};
const modelRequests: Array<Record<string, unknown>> = [];
const usageWrites: Array<{ method: string; body: Record<string, unknown> }> = [];

const pieces = (text: string) => text.match(/[\s\S]{1,7}/g) ?? [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes("integrate.api.nvidia.com")) {
    // The usage log.
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") return json([]);
    usageWrites.push({ method, body: JSON.parse(String(init.body ?? "{}")) });
    return method === "POST" ? json({ id: "11111111-1111-4111-8111-111111111111" }, 201) : new Response(null, { status: 204 });
  }
  const body = JSON.parse(String(init.body)) as Record<string, unknown>;
  modelRequests.push(body);
  if (script.status) return json({ error: { message: "provider says no" } }, script.status);
  const reply = script.reply ?? "";
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
  if (!body.stream) return json({ choices: [{ index: 0, message: { role: "assistant", content: reply } }], usage });

  const encoder = new TextEncoder();
  const parts = pieces(reply);
  return new Response(
    new ReadableStream({
      start(controller) {
        const send = (data: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        for (const [i, part] of parts.entries()) {
          if (script.breakAfter !== undefined && i >= script.breakAfter) {
            send({ error: { message: "connection lost" } });
            controller.close();
            return;
          }
          send({ choices: [{ index: 0, delta: { content: part } }] });
        }
        send({ choices: [], usage });
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}) as typeof fetch;

process.env.NVIDIA_API_KEY = "test-key";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service";
process.env.AI_RATE_LIMIT_DISABLED = "true";
console.log = () => undefined;
console.warn = () => undefined;
console.error = () => undefined;
console.info = () => undefined;

type Line = Record<string, unknown> & { type?: string };

const canvas = { nodes: [{ id: "n1", title: "Drop off", nodeType: "problem", position: { x: 0, y: 0 } }], edges: [], groups: [] };
const good = JSON.stringify({
  message: "I added a solution and linked it.",
  chain_of_thought: "secret",
  actions: [
    { type: "CREATE_NODE", nodeType: "solution", title: "Social login" },
    { type: "CREATE_EDGE", sourceTitle: "Social login", targetTitle: "Nothing here", relationship: "solves" },
    { type: "CREATE_EDGE", sourceTitle: "Social login", targetTitle: "Drop off", relationship: "solves" },
  ],
});

async function main() {
  const { POST } = await import("../src/app/api/analyze/route");

  async function ask(options: { stream?: boolean; transcript?: string } = {}) {
    modelRequests.length = 0;
    usageWrites.length = 0;
    const response = await POST(
      new Request("http://test/api/analyze", {
        method: "POST",
        headers: { "content-type": "application/json", ...(options.stream ? { accept: "application/x-ndjson" } : {}) },
        body: JSON.stringify({ transcript: options.transcript ?? "add a solution for the drop off", currentCanvas: canvas, conversationHistory: [] }),
      })
    );
    const text = await response.text();
    const streamed = (response.headers.get("content-type") ?? "").includes("ndjson");
    const lines = streamed ? text.trim().split("\n").map((l) => JSON.parse(l) as Line) : [];
    const body = streamed ? null : (JSON.parse(text) as Record<string, unknown>);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { response, streamed, lines, body, finishes: usageWrites.filter((w) => w.method === "PATCH").map((w) => w.body) };
  }
  const summary = (finishes: Array<Record<string, unknown>>) => JSON.stringify(finishes);
  const statusOf = (finishes: Array<Record<string, unknown>>) => finishes.find((f) => "status" in f);

  script = { reply: good };
  delete process.env.AI_STREAMING_ENABLED;
  const plain = await ask({ stream: true });
  check("switched off: an ordinary JSON reply, even when streaming is asked for", !plain.streamed && !modelRequests[0].stream);

  process.env.AI_STREAMING_ENABLED = "true";
  const old = await ask();
  check("switched on but not asked for: still ordinary JSON", !old.streamed && !modelRequests[0].stream);
  const expected = old.body!;
  check("the ordinary reply is unchanged: invalid edge and private field removed",
    (expected.actions as unknown[]).length === 2 && !("chain_of_thought" in expected), JSON.stringify(expected));

  const live = await ask({ stream: true });
  const sent = modelRequests[0];
  check("streams when switched on and asked for", live.streamed && live.response.status === 200 && sent.stream === true);
  check("same model settings, plus token counts on the stream",
    sent.max_tokens === 900 && sent.temperature === 0.2 && sent.reasoning_effort === "none" && JSON.stringify(sent.stream_options) === '{"include_usage":true}');
  check("asks proxies not to hold lines back", /no-transform/.test(live.response.headers.get("cache-control") ?? "") && live.response.headers.get("x-accel-buffering") === "no");
  const done = live.lines.at(-1)!;
  const { type: _type, ...doneBody } = done;
  check("ends with one done line equal to the ordinary reply", done.type === "done" && JSON.stringify(doneBody) === JSON.stringify(expected), JSON.stringify(done));
  check("message pieces add up to the message", live.lines.filter((l) => l.type === "message").map((l) => l.text).join("") === expected.message);
  check("preview actions are the validated ones, in order",
    JSON.stringify(live.lines.filter((l) => l.type === "action").map((l) => l.action)) === JSON.stringify(expected.actions));
  check("previews arrive before done", live.lines.findIndex((l) => l.type === "action") < live.lines.length - 1);
  const ok = statusOf(live.finishes);
  check("usage is recorded once, as ok", live.finishes.filter((f) => "status" in f).length === 1 && ok?.status === "ok", summary(live.finishes));
  check("token counts are recorded", live.finishes.some((f) => f.prompt_tokens === 100 && f.completion_tokens === 20), summary(live.finishes));
  check("no internal headers reach the browser", ![...live.response.headers.keys()].some((k) => k.startsWith("x-echo")));

  const question = await ask({ stream: true, transcript: "what should we focus on next?" });
  check("read-only question: no actions, in previews or result",
    !question.lines.some((l) => l.type === "action") && (question.lines.at(-1)!.actions as unknown[]).length === 0);

  script = { reply: "Sorry, I cannot do that." };
  const junk = await ask({ stream: true });
  check("unreadable reply: same polite done line", junk.lines.length === 1 && junk.lines[0].type === "done" && /couldn't reliably/.test(String(junk.lines[0].message)));
  check("and it is logged as unparseable", statusOf(junk.finishes)?.error_code === "unparseable_response", summary(junk.finishes));

  script = { status: 401 };
  const refused = await ask({ stream: true });
  check("failure before the reply starts: a normal HTTP error", !refused.streamed && refused.response.status === 500 && typeof refused.body!.error === "string");
  check("and it is recorded once", refused.finishes.filter((f) => "status" in f).length === 1 && statusOf(refused.finishes)?.status === "error", summary(refused.finishes));

  script = { reply: good, breakAfter: 20 };
  const broken = await ask({ stream: true });
  const last = broken.lines.at(-1)!;
  check("failure part-way: ends with an error line and no done", last.type === "error" && typeof last.error === "string" && !broken.lines.some((l) => l.type === "done"));
  check("provider wording is not passed on", !JSON.stringify(broken.lines).includes("connection lost"));
  check("part-way failure is recorded once, not as ok",
    broken.finishes.filter((f) => "status" in f).length === 1 && statusOf(broken.finishes)?.status !== "ok", summary(broken.finishes));

  // ---------------------------------------------------------------- stalls, disconnects
  const never = () => new Promise<IteratorResult<ModelChunk>>(() => undefined);
  const source = (items: ModelChunk[]): AsyncIterable<ModelChunk> => ({
    [Symbol.asyncIterator]() {
      let i = 0;
      return { next: () => (i < items.length ? Promise.resolve({ done: false as const, value: items[i++] }) : never()) };
    },
  });
  const piece = (content: string): ModelChunk => ({ choices: [{ delta: { content } }] });

  let signal: AbortSignal | null = null;
  const stalled = await openModelStream(async (s) => ((signal = s), source([])), 30).then(() => null, (e: Error) => e);
  check("no first text in time: a timeout the retry logic knows, and the request is cancelled",
    stalled?.name === "APIConnectionTimeoutError" && (signal as AbortSignal | null)?.aborted === true);

  const outcomes: StreamOutcome[] = [];
  const options = {
    previewActions: () => [],
    finalize: () => ({ body: {} }),
    describeError: () => ({ error: "slow", code: "ai_timeout", retryable: true }),
    record: async (o: StreamOutcome) => void outcomes.push(o),
  };
  const open = (items: ModelChunk[]) => openModelStream(async (s) => ((signal = s), source(items)), 1000);
  const silent = await new Response(createReplyStream(await open([piece('{"message":"hi')]), { ...options, idleMs: 30 })).text();
  check("silence part-way ends with an error line", silent.trim().split("\n").at(-1)!.includes('"type":"error"') && outcomes.length === 1 && outcomes[0].kind === "error");
  check("and cancels the model request", (signal as AbortSignal | null)?.aborted === true);

  outcomes.length = 0;
  const abandoned = createReplyStream(await open([piece('{"message":"hi')]), { ...options, idleMs: 5000 }).getReader();
  await abandoned.read();
  await abandoned.cancel();
  check("browser leaving cancels the model request and records once",
    (signal as AbortSignal | null)?.aborted === true && outcomes.length === 1 && outcomes[0].kind === "closed", JSON.stringify(outcomes));

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  process.stdout.write(`TEST ERROR ${e?.stack ?? e}\n`);
  process.exit(2);
});
