// Graph edit operations (docs/architecture.md §6). The UI sends these, never whole graphs.
// Rust is the authority that applies, validates and persists them; applyEditOps() is the
// in-memory equivalent used by MockBackend and, later, for optimistic UI updates.

import type { Edge, Evidence, Graph, Node, ReviewStatus } from "../types/generated/graph";

export type EditOp =
  | { op: "add_node"; node: Node; at?: number } // `at`: list position (undo of a delete)
  | { op: "update_node"; id: string; patch: Partial<Omit<Node, "id">> }
  | { op: "delete_node"; id: string } // also deletes incident edges
  | { op: "add_edge"; edge: Edge; at?: number }
  | { op: "update_edge"; id: string; patch: Partial<Omit<Edge, "id">> }
  | { op: "delete_edge"; id: string }
  | { op: "set_review_status"; ids: string[]; status: ReviewStatus }
  | { op: "attach_evidence"; target_id: string; evidence: Evidence }
  | { op: "delete_evidence"; id: string } // undo of attach_evidence
  | {
      op: "set_layout";
      positions: Record<string, { x: number; y: number }>;
      collapsed?: string[];
    };

function find<T extends { id: string }>(items: T[], id: string, kind: string): T {
  const item = items.find((i) => i.id === id);
  if (!item) throw new Error(`${kind} '${id}' not found`);
  return item;
}

/** Content changes mark an item `edited` unless the patch sets review_status itself (as Rust). */
function patchItem<T extends { review_status: ReviewStatus }>(item: T, patch: Partial<T>): void {
  const before = JSON.stringify(item);
  Object.assign(item, patch);
  if (patch.review_status === undefined && JSON.stringify(item) !== before) {
    item.review_status = "edited";
  }
}

function insert<T>(items: T[], item: T, at: number | undefined): void {
  items.splice(at ?? items.length, 0, item);
}

/** Apply a batch atomically: returns a new graph, or throws and leaves `graph` untouched. */
export function applyEditOps(graph: Graph, ops: EditOp[]): Graph {
  const g = structuredClone(graph);
  for (const op of ops) {
    switch (op.op) {
      case "add_node":
        insert(g.nodes, { ...op.node, provenance: "user_added", extraction_run_id: null }, op.at);
        break;
      case "update_node":
        patchItem(find(g.nodes, op.id, "node"), op.patch);
        break;
      case "delete_node":
        find(g.nodes, op.id, "node");
        g.nodes = g.nodes.filter((n) => n.id !== op.id);
        g.edges = g.edges.filter((e) => e.source !== op.id && e.target !== op.id);
        break;
      case "add_edge":
        insert(g.edges, { ...op.edge, provenance: "user_added", extraction_run_id: null }, op.at);
        break;
      case "update_edge":
        patchItem(find(g.edges, op.id, "edge"), op.patch);
        break;
      case "delete_edge":
        find(g.edges, op.id, "edge");
        g.edges = g.edges.filter((e) => e.id !== op.id);
        break;
      case "set_review_status":
        for (const id of op.ids) {
          const item = g.nodes.find((n) => n.id === id) ?? g.edges.find((e) => e.id === id);
          if (!item) throw new Error(`item '${id}' not found`);
          item.review_status = op.status;
        }
        break;
      case "attach_evidence": {
        const target =
          g.nodes.find((n) => n.id === op.target_id) ?? g.edges.find((e) => e.id === op.target_id);
        if (!target) throw new Error(`item '${op.target_id}' not found`);
        g.evidence.push(op.evidence);
        target.evidence_ids.push(op.evidence.id);
        target.review_status = "edited";
        break;
      }
      case "delete_evidence":
        find(g.evidence, op.id, "evidence");
        g.evidence = g.evidence.filter((e) => e.id !== op.id);
        break;
      case "set_layout":
        g.layout = {
          positions: op.positions,
          collapsed: op.collapsed ?? g.layout?.collapsed ?? [],
        };
        break;
    }
  }
  return g;
}

/** The fields an item had before `patch`, plus its review status (which the patch may change). */
function restorePatch<T extends { review_status: ReviewStatus }>(
  item: T,
  patch: object,
): Partial<T> {
  const old: Record<string, unknown> = { review_status: item.review_status };
  for (const key of Object.keys(patch)) {
    // null, not undefined: JSON drops undefined, and the patch must reach Rust.
    old[key] = structuredClone((item as Record<string, unknown>)[key] ?? null);
  }
  return old as Partial<T>;
}

/** Ops that put an added node or edge back as it was: `add_*` makes items `user_added`. */
function restoreItem(item: Node | Edge, kind: "node" | "edge", at: number): EditOp[] {
  const { provenance, extraction_run_id, review_status } = item;
  const patch = { provenance, extraction_run_id: extraction_run_id ?? null, review_status };
  return kind === "node"
    ? [
        { op: "add_node", node: structuredClone(item as Node), at },
        { op: "update_node", id: item.id, patch },
      ]
    : [
        { op: "add_edge", edge: structuredClone(item as Edge), at },
        { op: "update_edge", id: item.id, patch },
      ];
}

function invertOne(g: Graph, op: EditOp): EditOp[] {
  switch (op.op) {
    case "add_node":
      return [{ op: "delete_node", id: op.node.id }];
    case "add_edge":
      return [{ op: "delete_edge", id: op.edge.id }];
    case "update_node":
      return [
        {
          op: "update_node",
          id: op.id,
          patch: restorePatch(find(g.nodes, op.id, "node"), op.patch),
        },
      ];
    case "update_edge":
      return [
        {
          op: "update_edge",
          id: op.id,
          patch: restorePatch(find(g.edges, op.id, "edge"), op.patch),
        },
      ];
    case "delete_node": {
      const at = g.nodes.findIndex((n) => n.id === op.id);
      const node = find(g.nodes, op.id, "node");
      // Incident edges go with the node; put them back in ascending position order.
      const edges = g.edges.flatMap((e, i) =>
        e.source === op.id || e.target === op.id ? restoreItem(e, "edge", i) : [],
      );
      return [...restoreItem(node, "node", at), ...edges];
    }
    case "delete_edge": {
      const at = g.edges.findIndex((e) => e.id === op.id);
      return restoreItem(find(g.edges, op.id, "edge"), "edge", at);
    }
    case "set_review_status":
      return op.ids.map((id) => {
        const item = g.nodes.find((n) => n.id === id) ?? g.edges.find((e) => e.id === id);
        if (!item) throw new Error(`item '${id}' not found`);
        return { op: "set_review_status", ids: [id], status: item.review_status };
      });
    case "attach_evidence": {
      const node = g.nodes.find((n) => n.id === op.target_id);
      const edge = g.edges.find((e) => e.id === op.target_id);
      const target = node ?? edge;
      if (!target) throw new Error(`item '${op.target_id}' not found`);
      const patch = { evidence_ids: [...target.evidence_ids], review_status: target.review_status };
      return [
        node
          ? { op: "update_node", id: target.id, patch }
          : { op: "update_edge", id: target.id, patch },
        { op: "delete_evidence", id: op.evidence.id },
      ];
    }
    case "delete_evidence": // only ever sent as the undo of attach_evidence
      throw new Error("delete_evidence can't be undone");
    case "set_layout":
      // A graph without a layout gets an empty one back: the canvas treats both the same.
      return [
        {
          op: "set_layout",
          positions: structuredClone(g.layout?.positions ?? {}),
          collapsed: [...(g.layout?.collapsed ?? [])],
        },
      ];
  }
}

/**
 * The ops that undo `ops` on `graph` (architecture.md §6): applied after `ops`, they restore
 * `graph` exactly, list order included. Throws like applyEditOps for an op that doesn't apply.
 */
export function invertEditOps(graph: Graph, ops: EditOp[]): EditOp[] {
  const inverse: EditOp[][] = [];
  let g = graph;
  for (const op of ops) {
    inverse.push(invertOne(g, op));
    g = applyEditOps(g, [op]);
  }
  return inverse.reverse().flat();
}
