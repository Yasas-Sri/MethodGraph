// Review queue (ui-spec §7): which unreviewed items need a look, and why. Pure, so the section
// rules are unit-testable. An item can sit in several sections; "All unreviewed" has every one.

import type { RunInfo } from "../../lib/backend/Backend";
import type { Edge, Graph, Node } from "../../lib/types/generated/graph";

export type QueueItem =
  | { kind: "node"; id: string }
  | { kind: "edge"; id: string }
  | { kind: "suggestion"; name: string };

export interface Row {
  key: string;
  item: QueueItem;
  label: string;
  reason: string;
}

export interface Section {
  title: string;
  rows: Row[];
}

/** Confidence below this lands in "Low confidence". The docs give no number; 0.5 is a sorting aid only. */
export const LOW_CONFIDENCE = 0.5;

const VERIFIED = new Set(["exact", "fuzzy", "manual"]);

const norm = (s: string) => s.trim().toLowerCase();

/** The run the graph's items came from: the highest `run-NNN` they carry. */
export function latestRunId(graph: Graph): string | null {
  const ids = [...graph.nodes, ...graph.edges]
    .map((x) => x.extraction_run_id)
    .filter((id): id is string => id !== null);
  return ids.sort().at(-1) ?? null;
}

export function buildQueue(
  graph: Graph,
  run: Pick<RunInfo, "possible_duplicates" | "missing_components"> | null,
  dismissed: ReadonlySet<string> = new Set(),
): Section[] {
  const nodeName = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const verification = new Map(graph.evidence.map((e) => [e.id, e.verification]));
  const open = [
    ...graph.nodes.filter((n) => n.review_status === "unreviewed").map((n) => node(n)),
    ...graph.edges.filter((e) => e.review_status === "unreviewed").map((e) => edge(e)),
  ];

  function node(n: Node) {
    return { item: { kind: "node", id: n.id } as const, label: n.name, x: n };
  }
  function edge(e: Edge) {
    const label = `${nodeName.get(e.source) ?? e.source} → ${nodeName.get(e.target) ?? e.target}`;
    return { item: { kind: "edge", id: e.id } as const, label, x: e };
  }

  const section = (title: string, reasonOf: (x: Node | Edge) => string | null): Section => ({
    title,
    rows: open.flatMap(({ item, label, x }) => {
      const reason = reasonOf(x);
      return reason === null ? [] : [{ key: `${title}:${item.id}`, item, label, reason }];
    }),
  });

  const unsupported = section("Unsupported", (x) => {
    if (x.provenance === "user_added") return null;
    if (x.evidence_ids.some((id) => VERIFIED.has(verification.get(id) ?? "failed"))) return null;
    const failed = x.evidence_ids.filter((id) => verification.get(id) === "failed").length;
    return failed > 0 ? `quote not found in the paper (${failed} failed)` : "no evidence";
  });

  const inferred = section("Inferred", (x) =>
    x.provenance === "inferred" ? "not stated explicitly in the paper" : null,
  );

  // W004 (same type and name) plus the run's uncertain E5 matches.
  const similar = new Map<string, Set<string>>();
  const pair = (a: string, b: string) => {
    if (a === b) return;
    similar.set(a, (similar.get(a) ?? new Set()).add(b));
    similar.set(b, (similar.get(b) ?? new Set()).add(a));
  };
  for (const a of graph.nodes)
    for (const b of graph.nodes)
      if (a.id < b.id && a.type === b.type && norm(a.name) === norm(b.name)) pair(a.id, b.id);
  for (const group of run?.possible_duplicates ?? [])
    for (const a of group) for (const b of group) if (a < b) pair(a, b);
  const duplicates = section("Possible duplicates", (x) => {
    const others = "source" in x ? undefined : similar.get(x.id);
    return others
      ? `may duplicate ${[...others].map((id) => nodeName.get(id) ?? id).join(", ")}`
      : null;
  });

  const names = new Set(graph.nodes.map((n) => norm(n.name)));
  const missing: Section = {
    title: "Missing components",
    rows: (run?.missing_components ?? [])
      .filter((m) => !names.has(norm(m.name)) && !dismissed.has(norm(m.name)))
      .map((m) => ({
        key: `Missing components:${norm(m.name)}`,
        item: { kind: "suggestion", name: m.name },
        label: m.name,
        reason: `suggested by the model: “${m.quote}”`,
      })),
  };

  const low = section("Low confidence", (x) =>
    x.confidence !== null && x.confidence < LOW_CONFIDENCE
      ? `confidence ${x.confidence.toFixed(2)}`
      : null,
  );

  const all = section("All unreviewed", (x) => x.provenance);

  return [unsupported, inferred, duplicates, missing, low, all].filter((s) => s.rows.length > 0);
}
