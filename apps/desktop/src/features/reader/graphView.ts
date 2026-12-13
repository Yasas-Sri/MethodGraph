// What the canvas shows for a graph + collapse state (docs/ui-spec.md §3.1).
// Pure, so the hierarchy and edge re-routing rules are unit-testable without React Flow.

import type { Edge, EdgeType, Evidence, Graph, Node } from "../../lib/types/generated/graph";

export interface ViewNode {
  node: Node;
  /** Id of the visible parent container (an expanded ancestor), if any. */
  parentId: string | null;
  childCount: number;
  collapsed: boolean;
  /** No evidence with verification exact/fuzzy/manual (ui-spec §3.2 "unsupported"). */
  unsupported: boolean;
}

export interface ViewEdge {
  /** The original edge id when count = 1, else a stable merged id. */
  id: string;
  source: string;
  target: string;
  /** Underlying graph edges, in graph order. */
  edges: Edge[];
  count: number;
  /** Distinct non-empty labels of the underlying edges. */
  labels: string[];
  /** data_flow if any underlying edge is, else the first edge's type. */
  type: EdgeType;
  /** Dashed only when every underlying edge is inferred. */
  inferred: boolean;
}

export interface GraphView {
  nodes: ViewNode[];
  edges: ViewEdge[];
}

export type PhaseFilter = "all" | "training" | "inference";

export interface ViewOptions {
  /** Show related_to / derived_from edges (ui-spec §3.2; default off). */
  showAuxiliary?: boolean;
  /** ui-spec §3.3: hide nodes of the other phase; `both` always shows. A stage stays while it holds a shown node. */
  phase?: PhaseFilter;
  /** Review mode keeps rejected items (struck through, graph-schema.md §5) so they can be undone. */
  showRejected?: boolean;
}

const AUXILIARY: ReadonlySet<EdgeType> = new Set(["related_to", "derived_from"]);
const VERIFIED: ReadonlySet<Evidence["verification"]> = new Set(["exact", "fuzzy", "manual"]);

/** Stages start collapsed; a saved non-empty `layout.collapsed` wins. */
export function initialCollapsed(graph: Graph): Set<string> {
  const saved = graph.layout?.collapsed ?? [];
  if (saved.length > 0) return new Set(saved);
  return new Set(graph.nodes.filter((n) => n.type === "stage").map((n) => n.id));
}

export function buildView(
  graph: Graph,
  collapsed: ReadonlySet<string>,
  opts: ViewOptions = {},
): GraphView {
  // Rejected items are hidden in Read mode, along with their descendants and edges.
  const live = graph.nodes.filter((n) => opts.showRejected || n.review_status !== "rejected");
  const byId = new Map(live.map((n) => [n.id, n]));
  const verification = new Map(graph.evidence.map((e) => [e.id, e.verification]));

  const ancestors = (n: Node): Node[] => {
    const chain: Node[] = [];
    const seen = new Set<string>([n.id]);
    let cur = n.parent_id ? byId.get(n.parent_id) : undefined;
    while (cur && !seen.has(cur.id)) {
      chain.push(cur);
      seen.add(cur.id);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return chain; // nearest first
  };

  const phase = opts.phase ?? "all";
  const shown = new Set<string>();
  for (const n of live) {
    if (phase !== "all" && n.phase !== phase && n.phase !== "both") continue;
    shown.add(n.id);
    for (const a of ancestors(n)) shown.add(a.id);
  }

  // A node is represented by its outermost collapsed ancestor, else by itself.
  // `undefined` means hidden (a rejected ancestor, or filtered out by phase).
  const rep = new Map<string, string>();
  for (const n of live) {
    if (!shown.has(n.id)) continue;
    const chain = ancestors(n);
    if (n.parent_id && chain.length === 0) continue; // parent rejected or missing
    const outerCollapsed = [...chain].reverse().find((a) => collapsed.has(a.id));
    rep.set(n.id, outerCollapsed?.id ?? n.id);
  }

  const childCount = new Map<string, number>();
  for (const n of live) {
    if (n.parent_id && rep.has(n.id))
      childCount.set(n.parent_id, (childCount.get(n.parent_id) ?? 0) + 1);
  }

  const nodes: ViewNode[] = live
    .filter((n) => rep.get(n.id) === n.id)
    .map((n) => {
      const count = childCount.get(n.id) ?? 0;
      return {
        node: n,
        parentId: n.parent_id && rep.has(n.parent_id) ? n.parent_id : null,
        childCount: count,
        collapsed: count > 0 && collapsed.has(n.id),
        unsupported:
          n.provenance !== "user_added" &&
          !n.evidence_ids.some((id) => VERIFIED.has(verification.get(id) ?? "failed")),
      };
    });

  const merged = new Map<string, Edge[]>();
  for (const e of graph.edges) {
    if (e.review_status === "rejected" && !opts.showRejected) continue;
    if (!opts.showAuxiliary && AUXILIARY.has(e.type)) continue;
    const s = rep.get(e.source);
    const t = rep.get(e.target);
    if (!s || !t || s === t) continue; // hidden endpoint, or internal to a collapsed stage
    const key = `${s}\u0000${t}`;
    merged.set(key, [...(merged.get(key) ?? []), e]);
  }

  const edges: ViewEdge[] = [...merged.entries()].map(([key, es]) => {
    const [source = "", target = ""] = key.split("\u0000");
    const first = es[0] as Edge;
    return {
      id: es.length === 1 ? first.id : `merged__${source}__${target}`,
      source,
      target,
      edges: es,
      count: es.length,
      labels: [...new Set(es.map((e) => e.label).filter((l) => l !== ""))],
      type: es.some((e) => e.type === "data_flow") ? "data_flow" : first.type,
      inferred: es.every((e) => e.provenance === "inferred"),
    };
  });

  return { nodes, edges };
}

const norm = (s: string) => s.toLowerCase().replace(/[\\{}^_]/g, "");

/** ui-spec §3.3 search: name, aliases, attribute keys and notation symbols, case-insensitive (`tau` finds `\\tau`). */
export function searchNodes(graph: Graph, query: string): string[] {
  const q = norm(query.trim());
  if (!q) return [];
  return graph.nodes
    .filter((n) => n.review_status !== "rejected")
    .filter((n) =>
      [
        n.name,
        ...(n.aliases ?? []),
        ...n.attributes.map((a) => a.key),
        ...n.notation.map((s) => s.symbol),
      ].some((f) => norm(f).includes(q)),
    )
    .map((n) => n.id);
}

/** Every ancestor id of a node, nearest first. */
export function ancestorIds(graph: Graph, id: string): string[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  let cur = byId.get(id)?.parent_id;
  while (cur && !out.includes(cur)) {
    out.push(cur);
    cur = byId.get(cur)?.parent_id;
  }
  return out;
}
