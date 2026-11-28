/**
 * P2.2 step 4: what to show while a reply is still arriving.
 *
 * Runs the normal apply step on a copy and keeps only what is new: added nodes and added
 * connections. Nothing here is ever saved, shared or recorded for undo. Renames, moves,
 * deletions and groups appear when the finished reply is applied.
 */
import { applyCanvasActions, type CanvasEdge, type CanvasNode, type CanvasState } from "../applyCanvasActions";

export type CanvasPreview = { nodes: CanvasNode[]; edges: CanvasEdge[] };

const sameNode = (a: CanvasNode, b: CanvasNode) =>
  a.title === b.title &&
  a.nodeType === b.nodeType &&
  a.description === b.description &&
  a.position.x === b.position.x &&
  a.position.y === b.position.y;

/** True when any item is not entirely inside the visible part of the canvas. */
export function isAnyOutOfView(
  positions: Array<{ x: number; y: number }>,
  viewport: { x: number; y: number; zoom: number },
  view: { width: number; height: number },
  item: { width: number; height: number }
): boolean {
  return positions.some((p) => {
    const left = p.x * viewport.zoom + viewport.x;
    const top = p.y * viewport.zoom + viewport.y;
    return (
      left < 0 || top < 0 || left + item.width * viewport.zoom > view.width || top + item.height * viewport.zoom > view.height
    );
  });
}

export function buildPreview(
  canvas: CanvasState,
  actions: Array<Record<string, unknown>>,
  previous: CanvasPreview | null = null
): CanvasPreview {
  const next = applyCanvasActions(canvas, actions as unknown as Parameters<typeof applyCanvasActions>[1]);
  const existingNodes = new Set(canvas.nodes.map((n) => n.id));
  const existingEdges = new Set(canvas.edges.map((e) => e.id));

  // The apply step gives new items random ids; use ids that stay the same between updates.
  const ids = new Map<string, string>();
  const nodes = next.nodes
    .filter((n) => !existingNodes.has(n.id))
    .map((n) => {
      const id = `preview:${n.title}`;
      ids.set(n.id, id);
      const node = { ...n, id };
      // Hand back the same object when nothing changed, so it is not redrawn from scratch.
      const old = previous?.nodes.find((p) => p.id === id);
      return old && sameNode(old, node) ? old : node;
    });

  const edges = next.edges
    .filter((e) => !existingEdges.has(e.id))
    .map((e) => {
      const sourceId = ids.get(e.sourceId) ?? e.sourceId;
      const targetId = ids.get(e.targetId) ?? e.targetId;
      return { ...e, id: `preview-edge:${sourceId}>${targetId}:${e.relationship ?? ""}`, sourceId, targetId };
    });

  return { nodes, edges };
}
