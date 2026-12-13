// Structural edits on the canvas (ui-spec §7): pure functions that turn a gesture into edit ops.
// New items carry no methodology of their own (rule 1): unknown contribution and phase, no
// evidence, no values; the user fills them in.

import type { EditOp } from "../../lib/backend/editOps";
import type { Edge, EdgeType, Graph, Node, NodeType } from "../../lib/types/generated/graph";
import type { Selection } from "../reader/readerStore";

/** graph-schema.md §1 prefixes; other types use their own name. */
const PREFIX: Partial<Record<NodeType, string>> = {
  component: "comp",
  algorithm: "algo",
  preprocessing: "prep",
};

export function newNodeId(graph: Graph, type: NodeType): string {
  const base = `${PREFIX[type] ?? type}_new`;
  const used = new Set(graph.nodes.map((n) => n.id));
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function newEdgeId(graph: Graph): string {
  const used = new Set(graph.edges.map((e) => e.id));
  let i = Math.max(0, ...graph.edges.map((e) => Number(/^e_(\d+)$/.exec(e.id)?.[1] ?? 0))) + 1;
  while (used.has(`e_${String(i).padStart(2, "0")}`)) i++;
  return `e_${String(i).padStart(2, "0")}`;
}

export function addNodeOps(graph: Graph, type: NodeType): { id: string; ops: EditOp[] } {
  const id = newNodeId(graph, type);
  const node: Node = {
    id,
    type,
    name: `New ${type}`,
    aliases: [],
    description: "",
    parent_id: null,
    contribution: "unknown",
    reused_from: null,
    phase: "unknown",
    inputs: [],
    outputs: [],
    attributes: [],
    notation: [],
    missing: [],
    provenance: "user_added",
    confidence: null,
    review_status: "accepted",
    evidence_ids: [],
    extraction_run_id: null,
    user_note: null,
  };
  return { id, ops: [{ op: "add_node", node }] };
}

export function addEdgeOps(
  graph: Graph,
  source: string,
  target: string,
  type: EdgeType,
): { id: string; ops: EditOp[] } {
  const id = newEdgeId(graph);
  const edge: Edge = {
    id,
    source,
    target,
    type,
    label: "",
    provenance: "user_added",
    confidence: null,
    review_status: "accepted",
    evidence_ids: [],
    extraction_run_id: null,
    user_note: null,
  };
  return { id, ops: [{ op: "add_edge", edge }] };
}

/** Delete the selection. A deleted stage's children move to its parent, so none is orphaned (V006). */
export function deleteOps(graph: Graph, selection: Selection): EditOp[] {
  if (!selection) return [];
  if (selection.kind === "edge") return selection.ids.map((id) => ({ op: "delete_edge", id }));
  const node = graph.nodes.find((n) => n.id === selection.id);
  if (!node) return [];
  const children: EditOp[] = graph.nodes
    .filter((n) => n.parent_id === node.id)
    .map((n) => ({ op: "update_node", id: n.id, patch: { parent_id: node.parent_id } }));
  return [...children, { op: "delete_node", id: node.id }];
}

export function reparentOps(graph: Graph, id: string, parentId: string | null): EditOp[] {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node || node.parent_id === parentId) return [];
  return [{ op: "update_node", id, patch: { parent_id: parentId } }];
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The stage a node dropped at `point` belongs in: the smallest expanded stage box (absolute flow
 * coordinates) containing it, other than the node itself; null on empty canvas. A stage dropped
 * into one of its own descendants is left to the backend, which rejects the cycle (V007).
 */
export function dropParent(
  stages: { id: string; box: Box }[],
  point: { x: number; y: number },
  draggedId: string,
): string | null {
  const hits = stages.filter(
    ({ id, box }) =>
      id !== draggedId &&
      point.x >= box.x &&
      point.x <= box.x + box.width &&
      point.y >= box.y &&
      point.y <= box.y + box.height,
  );
  hits.sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height);
  return hits[0]?.id ?? null;
}
