/**
 * P2.2 live check: the real /api/analyze handler streaming from the real model, made-up input.
 * The usage database is faked, so nothing is written. Spends one AI call per request.
 * Run: npx tsx --env-file=.env.local scratch/live_check_stream.ts
 */
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("integrate.api.nvidia.com")) return realFetch(input, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "PATCH") process.stdout.write(`   usage log would record: ${init?.body}\n`);
  return new Response(method === "GET" ? "[]" : '{"id":"11111111-1111-4111-8111-111111111111"}', {
    status: method === "PATCH" ? 200 : method === "POST" ? 201 : 200,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;
process.env.AI_STREAMING_ENABLED = "true";
process.env.AI_RATE_LIMIT_DISABLED = "true";
const say = (s: string) => process.stdout.write(`${s}\n`);
console.log = console.warn = console.info = () => undefined;

async function main() {
  const { POST } = await import("../src/app/api/analyze/route");
  const canvas = { nodes: [{ id: "n1", title: "Users drop off during signup", nodeType: "problem", position: { x: 0, y: 0 } }], edges: [], groups: [] };
  for (const transcript of ["Break this down: three causes of the drop off, each connected to the problem", "What should we focus on next?"]) {
    say(`\nREQUEST: ${transcript}`);
    const start = Date.now();
    const at = () => `${((Date.now() - start) / 1000).toFixed(1)}s`;
    const response = await POST(
      new Request("http://test/api/analyze", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: JSON.stringify({ transcript, currentCanvas: canvas, conversationHistory: [] }),
      })
    );
    say(`   HTTP ${response.status} ${response.headers.get("content-type")}`);
    if (!response.body || !response.headers.get("content-type")?.includes("ndjson")) {
      say(`   ${await response.text()}`);
      continue;
    }
    const decoder = new TextDecoder();
    let buffer = "";
    let messageShown = false;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line);
        if (event.type === "message") {
          if (!messageShown) say(`   ${at()}  first message text`);
          messageShown = true;
        } else if (event.type === "action") say(`   ${at()}  preview ${event.action.type} ${event.action.title ?? event.action.sourceTitle ?? ""}`);
        else say(`   ${at()}  ${event.type}: ${event.actions?.length ?? "-"} actions. "${event.message ?? event.error}"`);
      }
    }
  }
  process.exit(0);
}

main().catch((e) => {
  say(`CHECK ERROR ${e?.message ?? e}`);
  process.exit(1);
});
