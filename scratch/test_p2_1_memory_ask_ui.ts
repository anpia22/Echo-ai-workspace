/**
 * P2.1: the ask screen. Request handling with a fake fetch, the result rendered to HTML, and
 * structural checks on the wiring. No network, no browser.
 *
 * Run: npx tsx scratch/test_p2_1_memory_ask_ui.ts
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AskResult } from "../src/app/components/memory/AskResult";
import { askWorkspace, type AskSource } from "../src/app/lib/memory/askClient";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  - " + detail : ""}`);
}

const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const source = (n: number, over: Partial<AskSource> = {}): AskSource => ({
  n, type: "node", id: `id-${n}`, conversationId: "conv-1", conversationTitle: "Planning", text: `source text ${n}`, cited: false, ...over,
});

async function main() {
  {
    let sent: { url: string; body: string } = { url: "", body: "" };
    const ok = await askWorkspace("ws-1", "what?", (async (url: string, init: RequestInit) => {
      sent = { url, body: String(init.body) };
      return new Response(JSON.stringify({ ok: true, answer: "Yes [1]", sources: [source(1)] }), { status: 200 });
    }) as unknown as typeof fetch);
    check("posts the question to the workspace", sent.url === "/api/workspace/ws-1/memory/ask" && sent.body === '{"question":"what?"}');
    check("returns the answer and sources", ok.ok && ok.answer === "Yes [1]" && ok.sources.length === 1);
  }
  {
    const r = await askWorkspace("w", "q", reply(429, { error: "You've reached the AI limit.", code: "RATE_LIMITED", retryAfterSeconds: 120 }));
    check("limit: shows the server's words, waits, no retry", !r.ok && r.limited && r.waitSeconds === 120 && !r.retryable && r.message.includes("limit"));
  }
  {
    const r = await askWorkspace("w", "q", reply(503, { error: "AI is not responding." }));
    check("server failure can be retried", !r.ok && r.retryable && !r.limited && r.message === "AI is not responding.");
  }
  {
    const r = await askWorkspace("w", "q", reply(401, { error: { code: "UNAUTHORIZED", message: "x" } }));
    check("signed out: asks to sign in", !r.ok && !r.retryable && /Sign in/.test(r.message));
    const f = await askWorkspace("w", "q", reply(403, { error: "You do not have access to this workspace." }));
    check("no access: not retryable", !f.ok && !f.retryable && /access/.test(f.message));
  }
  {
    const junk = await askWorkspace("w", "q", (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch);
    check("an unreadable reply still gives a message", !junk.ok && junk.message.length > 0 && junk.retryable);
    const off = await askWorkspace("w", "q", (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch);
    check("offline is reported and can be retried", !off.ok && off.retryable && /connection/.test(off.message));
  }

  const render = (sources: AskSource[], openable: string[] = ["conv-1"], answer = "We chose Postgres [1].") =>
    renderToStaticMarkup(createElement(AskResult, { answer, sources, openableIds: new Set(openable), onOpenConversation: () => undefined }));
  {
    const html = render([source(1, { cited: true }), source(2, { type: "message" })]);
    check("shows the answer and the cited source", html.includes("We chose Postgres [1].") && html.includes("source text 1") && html.includes("Sources"));
    check("uncited items are folded away", /<details[\s\S]*source text 2[\s\S]*<\/details>/.test(html) && html.includes("1 other item searched"));
    check("a loaded conversation can be opened", html.includes(">Open</button>"));
  }
  check("a conversation this browser has not loaded says so", render([source(1, { cited: true })], []).includes("Reload to open"));
  check("a node on no canvas has no open button", !render([source(1, { cited: true, conversationId: null })]).includes("<button"));
  check("answer and source text are escaped", !render([source(1, { cited: true, text: "<img src=x>" })], ["conv-1"], "<script>x</script>").match(/<script>|<img/));
  check("no sources: only the answer", !render([]).includes("Sources") && !render([]).includes("<details"));

  const read = (p: string) => readFileSync(p, "utf8");
  const page = read("src/app/app/page.tsx");
  check("the app shows the ask button for the open workspace", /<AskDialog\s+key=\{workspaceHydration\.workspaceId\}/.test(page));
  check("opening a source uses the normal conversation switch", /onOpenConversation=\{[\s\S]{0,300}switchConversation\(target\)/.test(page));
  const clientFiles = ["src/app/lib/memory/askClient.ts", "src/app/components/memory/AskDialog.tsx", "src/app/components/memory/AskResult.tsx"];
  check("browser files import no server code", clientFiles.every((f) => !/^import (?!type)[^\n]*(persistence\/server|memory\/(ask|askProvider|indexer|embeddings)")/m.test(read(f))));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
