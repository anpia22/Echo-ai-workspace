/**
 * P2.1 step 4: indexes the nodes and messages that were saved before indexing existed (or whose
 * indexing failed). It goes through the same indexer as live saves, so anything already stored
 * with the same text costs one read and no embedding: running it again is safe and cheap.
 *
 * With `apply: false` (the default) it only reads and counts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { MEMORY_MAX_SOURCES_PER_RUN } from "./config";
import { findChangedSources, indexMemorySources, type IndexerDeps } from "./indexer";
import { messageSource, nodeSource, type MemorySource } from "./sources";

export type BackfillOptions = {
  apply?: boolean;
  /** Limit the run to one workspace. */
  workspaceId?: string;
  /** Stop once this many items have been sent for embedding. */
  maxEmbeds?: number;
  /** Rows read (and at most embedded) per step. */
  pageSize?: number;
  /** Wait after each step that used the embedding API, to stay under its rate limit. */
  pauseMs?: number;
  /** Stop after this many failed steps in a row (provider down, model retired). */
  maxConsecutiveFailures?: number;
};

export type BackfillDeps = IndexerDeps & {
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (line: string) => void;
};

export type BackfillStats = {
  workspaces: number;
  /** Nodes and user/assistant messages read. */
  scanned: number;
  /** Items with enough text to be worth indexing. */
  indexable: number;
  unchanged: number;
  /** Items not stored yet, or stored with older text. */
  pending: number;
  stored: number;
  droppedMissing: number;
  failed: number;
  /** Nodes found only in a conversation's saved canvas, which this does not index. */
  canvasOnlyNodes: number;
  stoppedEarly: null | "limit" | "failures";
};

type Row = Record<string, unknown>;

/** Reads a table in id order, one page at a time, so large workspaces are covered completely. */
async function* pages(
  client: SupabaseClient,
  table: string,
  columns: string,
  pageSize: number,
  filter: { column: string; value: string } | null
): AsyncGenerator<Row[]> {
  let after: string | null = null;
  for (;;) {
    let query = client.from(table).select(columns);
    if (filter) query = query.eq(filter.column, filter.value);
    if (after) query = query.gt("id", after);
    const { data, error } = await query.order("id", { ascending: true }).limit(pageSize);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    const rows = (data ?? []) as unknown as Row[];
    // Stop only on an empty page: the server may return fewer rows than asked for.
    if (rows.length === 0) return;
    yield rows;
    after = rows[rows.length - 1].id as string;
  }
}

/** Ids of the nodes in a conversation's saved canvas. */
function canvasNodeIds(metadata: unknown): string[] {
  const nodes = (metadata as { canvas?: { nodes?: unknown } } | null)?.canvas?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.map((n) => (n as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === "string");
}

export async function backfillMemory(
  client: SupabaseClient,
  options: BackfillOptions = {},
  deps: BackfillDeps = {}
): Promise<BackfillStats> {
  const apply = options.apply === true;
  const pageSize = Math.max(1, Math.min(options.pageSize ?? MEMORY_MAX_SOURCES_PER_RUN, MEMORY_MAX_SOURCES_PER_RUN));
  const pauseMs = options.pauseMs ?? 500;
  const maxFailures = options.maxConsecutiveFailures ?? 3;
  const maxEmbeds = options.maxEmbeds ?? Number.POSITIVE_INFINITY;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const report = deps.onProgress ?? (() => undefined);

  const stats: BackfillStats = {
    workspaces: 0,
    scanned: 0,
    indexable: 0,
    unchanged: 0,
    pending: 0,
    stored: 0,
    droppedMissing: 0,
    failed: 0,
    canvasOnlyNodes: 0,
    stoppedEarly: null,
  };
  let failuresInARow = 0;

  /** Returns false when the run has to stop. */
  async function handle(workspaceId: string, sources: MemorySource[]): Promise<boolean> {
    stats.indexable += sources.length;
    let changed = await findChangedSources(client, workspaceId, sources);
    stats.unchanged += sources.length - changed.length;
    if (changed.length === 0) return true;

    // `pending` is also the number sent so far, which is what the limit applies to.
    const room = maxEmbeds - stats.pending;
    const cut = changed.length > room;
    if (cut) {
      changed = changed.slice(0, Math.max(0, room));
      stats.stoppedEarly = "limit";
      if (changed.length === 0) return false;
    }
    stats.pending += changed.length;

    if (apply) {
      try {
        const result = await indexMemorySources(client, workspaceId, changed, deps);
        stats.stored += result.stored;
        stats.droppedMissing += result.droppedMissing;
        failuresInARow = 0;
      } catch (error) {
        stats.failed += changed.length;
        failuresInARow++;
        report(`  failed (${changed.length} items): ${error instanceof Error ? error.message : "unknown error"}`);
        if (failuresInARow >= maxFailures) {
          stats.stoppedEarly = "failures";
          return false;
        }
      }
      if (pauseMs > 0) await sleep(pauseMs);
    }
    return !cut;
  }

  const present = (s: MemorySource | null): s is MemorySource => s !== null;
  const only = options.workspaceId ? { column: "id", value: options.workspaceId } : null;

  for await (const workspaces of pages(client, "workspaces", "id", pageSize, only)) {
    for (const workspace of workspaces) {
      const workspaceId = workspace.id as string;
      const inWorkspace = { column: "workspace_id", value: workspaceId };
      stats.workspaces++;
      const nodeIds = new Set<string>();

      for await (const rows of pages(client, "canvas_nodes", "id, node_type, title, description", pageSize, inWorkspace)) {
        for (const r of rows) nodeIds.add(r.id as string);
        stats.scanned += rows.length;
        const sources = rows
          .map((r) => nodeSource({ id: r.id, nodeType: r.node_type, title: r.title, description: r.description }))
          .filter(present);
        if (!(await handle(workspaceId, sources))) return stats;
      }

      const canvasOnly = new Set<string>();
      for await (const rows of pages(client, "conversations", "id, metadata", pageSize, inWorkspace)) {
        for (const r of rows) for (const id of canvasNodeIds(r.metadata)) if (!nodeIds.has(id)) canvasOnly.add(id);
      }
      stats.canvasOnlyNodes += canvasOnly.size;

      for await (const rows of pages(client, "messages", "id, role, content, conversation_id", pageSize, inWorkspace)) {
        stats.scanned += rows.filter((r) => r.role === "user" || r.role === "assistant").length;
        const sources = rows
          .map((r) => messageSource({ id: r.id, role: r.role, content: r.content, conversationId: r.conversation_id }))
          .filter(present);
        if (!(await handle(workspaceId, sources))) return stats;
      }
      report(`workspace ${stats.workspaces}: ${stats.pending} to index so far, ${stats.unchanged} up to date`);
    }
  }
  return stats;
}
