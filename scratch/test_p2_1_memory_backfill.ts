/**
 * P2.1 step 4: semantic memory backfill. Fake database and fake embeddings: no network.
 *
 * Run: npx tsx scratch/test_p2_1_memory_backfill.ts
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { backfillMemory } from "../src/app/lib/memory/backfill";
import { MEMORY_EMBEDDING_DIMENSIONS } from "../src/app/lib/memory/config";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  - " + detail : ""}`);
}

type Row = Record<string, unknown>;
const uuid = (group: string, n: number) => `${group}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WS = uuid("11111111", 1);
const WS2 = uuid("11111111", 2);

/** `serverCap` imitates the API returning fewer rows than were asked for. */
function fakeClient(tables: Record<string, Row[]>, serverCap = 1000) {
  const writes: Row[] = [];
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let limit = serverCap;
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b),
      gt: (c: string, v: string) => (filters.push((r) => String(r[c]) > v), b),
      order: () => b,
      limit: (n: number) => ((limit = Math.min(n, serverCap)), b),
      upsert: async (rows: Row[]) => {
        writes.push(...rows);
        (tables[table] ??= []).push(...rows);
        return { error: null };
      },
      then: (resolve: (v: unknown) => unknown) => {
        const data = (tables[table] ?? [])
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, z) => String(a.id).localeCompare(String(z.id)))
          .slice(0, limit);
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return b;
  };
  return { client: { from } as unknown as SupabaseClient, writes };
}

function data(): Record<string, Row[]> {
  const node = (n: number, ws = WS): Row => ({ id: uuid("aaaaaaaa", n), workspace_id: ws, node_type: "task", title: `Write the report number ${n}`, description: null });
  const message = (n: number, role: string, content: string): Row => ({ id: uuid("bbbbbbbb", n), workspace_id: WS, conversation_id: uuid("cccccccc", 1), role, content });
  return {
    workspaces: [{ id: WS }, { id: WS2 }],
    canvas_nodes: [node(1), node(2), node(3), node(4), node(5), node(6, WS2)],
    messages: [
      message(1, "system", "system bookkeeping that is long enough"),
      message(2, "system", "more system bookkeeping, also long"),
      message(3, "user", "We should launch the beta in December."),
      message(4, "assistant", "Agreed, I added it to the canvas."),
      message(5, "user", "ok"),
    ],
    conversations: [
      { id: uuid("cccccccc", 1), workspace_id: WS, metadata: { canvas: { nodes: [{ id: uuid("aaaaaaaa", 1) }, { id: uuid("dddddddd", 1) }] } } },
      { id: uuid("cccccccc", 2), workspace_id: WS, metadata: { canvas: { nodes: [{ id: uuid("dddddddd", 1) }] } } },
    ],
    memory_chunks: [],
  };
}

let embedded = 0;
const embed = async (texts: string[]) => {
  embedded += texts.length;
  return texts.map(() => new Array<number>(MEMORY_EMBEDDING_DIMENSIONS).fill(0.1));
};
const quiet = { embed, sleep: async () => undefined };

async function main() {
  {
    const { client, writes } = fakeClient(data());
    embedded = 0;
    const s = await backfillMemory(client, { pageSize: 2 }, quiet);
    check("report only embeds and writes nothing", embedded === 0 && writes.length === 0);
    check("report counts every workspace and item", s.workspaces === 2 && s.indexable === 8 && s.pending === 8, JSON.stringify(s));
    check("canvas-only nodes are counted once", s.canvasOnlyNodes === 1, String(s.canvasOnlyNodes));
  }
  {
    const { client, writes } = fakeClient(data());
    embedded = 0;
    const s = await backfillMemory(client, { apply: true, pageSize: 2 }, quiet);
    check("apply stores all nodes and spoken messages", s.stored === 8 && writes.length === 8, JSON.stringify(s));
    check("system and too-short messages are not stored", !writes.some((r) => /bookkeeping/.test(String(r.content)) || r.content === "ok"));
    check("each row belongs to its own workspace", writes.filter((r) => r.workspace_id === WS2).length === 1);
    embedded = 0;
    const again = await backfillMemory(client, { apply: true, pageSize: 2 }, quiet);
    check("running again embeds nothing", embedded === 0 && again.unchanged === 8 && again.pending === 0, JSON.stringify(again));
  }
  {
    const { client } = fakeClient(data(), 2);
    const s = await backfillMemory(client, { apply: true, pageSize: 50 }, quiet);
    check("short pages from the server do not cut the run", s.stored === 8, JSON.stringify(s));
  }
  {
    const { client, writes } = fakeClient(data());
    const s = await backfillMemory(client, { workspaceId: WS2, apply: true }, quiet);
    check("one workspace can be chosen", s.workspaces === 1 && writes.length === 1 && writes[0].workspace_id === WS2);
  }
  {
    const { client, writes } = fakeClient(data());
    embedded = 0;
    const s = await backfillMemory(client, { apply: true, maxEmbeds: 3, pageSize: 2 }, quiet);
    check("the item limit is never exceeded", embedded === 3 && writes.length === 3 && s.stoppedEarly === "limit", JSON.stringify(s));
  }
  {
    const { client } = fakeClient(data());
    let attempts = 0;
    const s = await backfillMemory(client, { apply: true, pageSize: 2 }, {
      ...quiet,
      embed: async () => {
        attempts++;
        throw new Error("Embedding API returned 410");
      },
    });
    check("stops after 3 failures in a row", attempts === 3 && s.stoppedEarly === "failures" && s.failed > 0 && s.stored === 0, JSON.stringify(s));
  }
  {
    const { client } = fakeClient(data());
    let attempts = 0;
    const s = await backfillMemory(client, { apply: true, pageSize: 2 }, {
      ...quiet,
      embed: async (texts: string[]) => {
        if (++attempts === 1) throw new Error("temporary");
        return embed(texts);
      },
    });
    check("one failed step does not stop the rest", s.failed === 2 && s.stored === 6 && s.stoppedEarly === null, JSON.stringify(s));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
