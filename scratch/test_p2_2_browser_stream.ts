/**
 * P2.2 step 4: the browser side of streaming. Fake fetch and pure preview logic, plus
 * structural checks on the wiring. No network, no browser.
 *
 * Run: npx tsx scratch/test_p2_2_browser_stream.ts
 */
import { readFileSync } from "node:fs";
import { applyCanvasActions, type CanvasState } from "../src/app/lib/applyCanvasActions";
import { requestAnalyze } from "../src/app/lib/streaming/analyzeClient";
import { buildPreview, isAnyOutOfView } from "../src/app/lib/streaming/preview";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  process.stdout.write(`  ${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  - " + detail : ""}\n`);
}
console.log = () => undefined;
console.warn = () => undefined;

/** A streamed response cut into pieces of `size` bytes, so lines and characters are split. */
function streamed(lines: object[], size = 3, endWithNewline = true) {
  const bytes = new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join("\n") + (endWithNewline ? "\n" : ""));
  const sent: RequestInit[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    sent.push(init);
    let at = 0;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (at >= bytes.length) return controller.close();
          controller.enqueue(bytes.slice(at, (at += size)));
        },
      }),
      { status: 200, headers: { "content-type": "application/x-ndjson; charset=utf-8" } }
    );
  }) as unknown as typeof fetch;
  return { fetcher, sent };
}

const action = { type: "CREATE_NODE", nodeType: "idea", title: "Café 🚀" };

async function main() {
  {
    const { fetcher, sent } = streamed([
      { type: "message", text: "Adding " },
      { type: "message", text: "café 🚀" },
      { type: "action", action },
      { type: "done", message: "Adding café 🚀", actions: [action] },
    ]);
    const messages: string[] = [];
    const actions: unknown[] = [];
    const r = await requestAnalyze({ transcript: "x" }, { onMessage: (m) => messages.push(m), onAction: (a) => actions.push(a) }, { fetcher });
    check("asks for a stream, accepting JSON", String((sent[0].headers as Record<string, string>).Accept) === "application/x-ndjson, application/json");
    check("the message grows", messages.join("|") === "Adding |Adding café 🚀", messages.join("|"));
    check("actions are reported", JSON.stringify(actions) === JSON.stringify([action]));
    check("done gives the same shape as an ordinary reply", r.ok && r.status === 200 && JSON.stringify(r.data) === JSON.stringify({ message: "Adding café 🚀", actions: [action] }));
  }
  {
    const r = await requestAnalyze({}, {}, { fetcher: streamed([{ type: "done", message: "m", actions: [] }], 5, false).fetcher });
    check("a last line without a newline still counts", r.ok && r.data.message === "m");
    const e = await requestAnalyze({}, {}, { fetcher: streamed([{ type: "message", text: "a" }, { type: "error", error: "Busy", code: "ai_busy", retryable: true }]).fetcher });
    check("an error line is a failed, retryable reply", !e.ok && e.data.error === "Busy" && e.data.retryable === true);
    const cut = await requestAnalyze({}, {}, { fetcher: streamed([{ type: "message", text: "a" }]).fetcher }).then(() => false, () => true);
    check("a stream with no result is a connection failure", cut);
    const junk = await requestAnalyze({}, {}, { fetcher: (async () => new Response("not json\n", { headers: { "content-type": "application/x-ndjson" } })) as unknown as typeof fetch }).then(() => false, () => true);
    check("a garbled line is a connection failure", junk);
  }
  {
    const plain = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const ok = await requestAnalyze({}, {}, { fetcher: plain(200, { message: "m", actions: [] }) });
    check("an ordinary reply works as before", ok.ok && ok.data.message === "m");
    const limit = await requestAnalyze({}, {}, { fetcher: plain(429, { code: "RATE_LIMITED", retryAfterSeconds: 9 }) });
    check("the limit reply keeps its status and body", !limit.ok && limit.status === 429 && limit.data.retryAfterSeconds === 9);
  }

  // ---------------------------------------------------------------- preview
  const canvas: CanvasState = { nodes: [{ id: "n1", nodeType: "problem", title: "Drop off", position: { x: 360, y: 320 } }], edges: [], groups: [] };
  const before = JSON.stringify(canvas);
  const actions = [
    { type: "CREATE_NODE", nodeType: "solution", title: "Social login" },
    { type: "CREATE_EDGE", sourceTitle: "Social login", targetTitle: "Drop off", relationship: "solves" },
    { type: "CREATE_NODE", nodeType: "task", title: "Interview users" },
  ];
  const one = buildPreview(canvas, actions.slice(0, 1));
  const two = buildPreview(canvas, actions.slice(0, 2), one);
  const three = buildPreview(canvas, actions, two);
  check("only new items are previewed", one.nodes.length === 1 && one.edges.length === 0 && three.nodes.length === 2 && three.edges.length === 1);
  check("the real canvas is not touched", JSON.stringify(canvas) === before);
  check("preview ids stay the same between updates", three.nodes[0].id === "preview:Social login" && one.nodes[0].id === three.nodes[0].id);
  check("a connection joins the preview to the existing node", two.edges[0].sourceId === "preview:Social login" && two.edges[0].targetId === "n1");
  check("an unchanged node is the same object", buildPreview(canvas, actions, three).nodes.every((n, i) => n === three.nodes[i]));
  const applied = applyCanvasActions(canvas, actions as unknown as Parameters<typeof applyCanvasActions>[1]);
  check("the finished preview sits where the applied nodes will",
    three.nodes.every((p) => JSON.stringify(applied.nodes.find((n) => n.title === p.title)?.position) === JSON.stringify(p.position)));
  check("renames, moves and deletions are not previewed",
    buildPreview(canvas, [{ type: "UPDATE_NODE", targetTitle: "Drop off", updates: { title: "X" } }, { type: "DELETE_NODE", targetTitle: "X" }]).nodes.length === 0);

  const view = { width: 1000, height: 600 };
  const item = { width: 250, height: 200 };
  const at = (x: number, y: number, zoom = 1, offset = { x: 0, y: 0 }) => isAnyOutOfView([{ x, y }], { ...offset, zoom }, view, item);
  check("an item fully on screen needs no zooming", !at(0, 0) && !at(750, 400));
  check("an item partly or wholly off any edge does", at(-1, 0) && at(0, -1) && at(751, 0) && at(0, 401));
  check("zoom and pan are taken into account", at(500, 0, 2) && !at(500, 0, 1) && !at(-100, 0, 1, { x: 100, y: 0 }));
  check("nothing new, nothing to reveal", !isAnyOutOfView([], { x: 0, y: 0, zoom: 1 }, view, item));

  // ---------------------------------------------------------------- wiring
  const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  const page = read("src/app/app/page.tsx");
  check("the app uses the streaming client", /await requestAnalyze\(/.test(page) && !/fetch\(\s*"\/api\/analyze"/.test(page));
  check("leaving the conversation cancels the request", /analyzeAbortRef\.current\?\.abort\(\);\n\s*\}, \[conversationId\]\);/.test(page));
  check("a cancelled request shows no error", /catch \(error\) \{\n[^\n]*\n\s*if \(abortController\.signal\.aborted\) return;/.test(page));
  check("previews are cleared however the request ends", /finally \{[^}]{0,200}analyzeAbortRef\.current = null;\s*setStreaming\(null\);/.test(page));
  check("previews never reach the real canvas, saves or the room", !/(setCanvas|canvasRef\.current =|enqueueConversationCanvasSave|persistCanvas|publishLocal\w+)\([^)]*(streaming|preview)/i.test(page));
  const canvasView = read("src/app/components/EchoCanvas.tsx");
  check("the view is not moved while following someone", page.includes("revealPreview={!roomConnection.followingUserId}") && /!revealPreview \|\| movedDuringReplyRef\.current/.test(canvasView) && page.includes("replyPending={loading}"));
  check("the view never zooms in to show a preview", canvasView.includes("maxZoom: viewport.zoom"));
  check("the canvas draws previews outside its own node state", /nodes=\{\[\.\.\.nodes, \.\.\.previewNodes\]\}/.test(canvasView) && /draggable: false,\n\s*selectable: false,/.test(canvasView));

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
