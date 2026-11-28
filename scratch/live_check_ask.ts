/**
 * P2.1 live check of the ask step (real Supabase + real NVIDIA; spends a few AI calls).
 *
 * Creates a throwaway workspace with made-up notes, asks real questions about them, then deletes
 * everything. It does not read or send any existing workspace's data.
 * Run: npx tsx --env-file=.env.local scratch/live_check_ask.ts
 */
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { askMemory } from "../src/app/lib/memory/ask";
import { createAskDeps } from "../src/app/lib/memory/askProvider";
import { indexMemorySources } from "../src/app/lib/memory/indexer";
import { nodeSource, type MemorySource } from "../src/app/lib/memory/sources";

const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const WS = randomUUID();

async function main() {
  const notes = [
    { id: randomUUID(), node_type: "decision", title: "Use Postgres with pgvector for storage" },
    { id: randomUUID(), node_type: "idea", title: "Maybe add a dark mode to the canvas" },
    { id: randomUUID(), node_type: "problem", title: "Video calls drop on mobile networks" },
  ];
  try {
    await svc.from("workspaces").insert({ id: WS, title: "ASK-AUDIT-TEMP" }).throwOnError();
    await svc.from("canvas_nodes").insert(notes.map((n) => ({ ...n, workspace_id: WS, position_x: 0, position_y: 0 }))).throwOnError();
    const sources = notes
      .map((n) => nodeSource({ id: n.id, nodeType: n.node_type, title: n.title }))
      .filter((s): s is MemorySource => s !== null);
    await indexMemorySources(svc, WS, sources);

    const deps = createAskDeps();
    for (const question of ["What database did we decide on?", "Did we decide to add dark mode?", "What is our marketing budget?"]) {
      const started = Date.now();
      const result = await askMemory(svc, WS, question, deps);
      console.log(`\nQ: ${question}\nA: ${result.answer}`);
      console.log(`cited: ${result.sources.filter((s) => s.cited).map((s) => s.text).join(" | ") || "none"}  (${Date.now() - started}ms)`);
    }
    console.log("\nExpected: Postgres (cited); dark mode is only an idea; no budget information.");
  } finally {
    await svc.from("workspaces").delete().eq("id", WS);
    console.log("temporary workspace deleted");
  }
}

main().catch((e) => {
  console.error("CHECK ERROR:", e instanceof Error ? e.message : e);
  process.exit(1);
});
