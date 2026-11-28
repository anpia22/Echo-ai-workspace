/**
 * P2.1: backfill semantic memory for items saved before indexing existed.
 *
 * Report only (reads the database; embeds and writes nothing):
 *   npx tsx --env-file=.env.local scratch/backfill_memory.ts
 * Embed and store (sends the text of those items to NVIDIA):
 *   npx tsx --env-file=.env.local scratch/backfill_memory.ts --apply
 * Options: --workspace <id>   --max <number of items>
 *
 * Safe to run again: items already stored with the same text are skipped. Prints counts only,
 * never node or message text.
 */
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { backfillMemory } from "../src/app/lib/memory/backfill";
import { isMemoryIndexingEnabled } from "../src/app/lib/memory/config";

async function main() {
  const { values } = parseArgs({
    options: { apply: { type: "boolean" }, workspace: { type: "string" }, max: { type: "string" } },
  });
  const max = values.max === undefined ? undefined : Number(values.max);
  if (max !== undefined && (!Number.isInteger(max) || max < 1)) throw new Error("--max must be a whole number above 0");

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  if (values.apply && !isMemoryIndexingEnabled()) {
    throw new Error("Indexing is off: set NVIDIA_API_KEY and do not set MEMORY_INDEXING_DISABLED=true");
  }

  const client = createClient(url, serviceKey, { auth: { persistSession: false } });
  const stats = await backfillMemory(
    client,
    { apply: values.apply, workspaceId: values.workspace, maxEmbeds: max },
    { onProgress: (line) => console.log(line) }
  );
  console.log(`\n${values.apply ? "APPLIED" : "REPORT ONLY (nothing embedded or written; add --apply to index)"}`);
  console.log(JSON.stringify(stats, null, 2));
  process.exit(stats.failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("BACKFILL ERROR:", e instanceof Error ? e.message : e);
  process.exit(2);
});
