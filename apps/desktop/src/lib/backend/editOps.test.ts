import { expect, test } from "vitest";
import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import type { Graph, Node } from "../types/generated/graph";
import { applyEditOps, type EditOp, invertEditOps } from "./editOps";

const graph = hyre as unknown as Graph;

test("delete_node removes incident edges", () => {
  const g = applyEditOps(graph, [{ op: "delete_node", id: "algo_score_fusion" }]);
  expect(g.nodes.some((n) => n.id === "algo_score_fusion")).toBe(false);
  expect(
    g.edges.some((e) => e.source === "algo_score_fusion" || e.target === "algo_score_fusion"),
  ).toBe(false);
  expect(graph.nodes.some((n) => n.id === "algo_score_fusion")).toBe(true);
});

test("added items are user_added; set_review_status does not mark edited", () => {
  const [first] = graph.nodes;
  if (!first) throw new Error("fixture has no nodes");
  const node = { ...first, id: "comp_new", provenance: "explicit" as const };
  const g = applyEditOps(graph, [
    { op: "add_node", node },
    { op: "set_review_status", ids: ["comp_bm25"], status: "rejected" },
  ]);
  expect(g.nodes.find((n) => n.id === "comp_new")?.provenance).toBe("user_added");
  expect(g.nodes.find((n) => n.id === "comp_bm25")?.review_status).toBe("rejected");
});

test("only real content changes and attached evidence mark an item edited", () => {
  const bm25 = graph.nodes.find((n) => n.id === "comp_bm25");
  const status = (ops: Parameters<typeof applyEditOps>[1]) =>
    applyEditOps(graph, ops).nodes.find((n) => n.id === "comp_bm25")?.review_status;
  expect(status([{ op: "update_node", id: "comp_bm25", patch: { name: bm25?.name } }])).toBe(
    "accepted",
  );
  expect(status([{ op: "update_node", id: "comp_bm25", patch: { name: "x" } }])).toBe("edited");
  const evidence = { ...graph.evidence[0], id: "ev_user" };
  expect(status([{ op: "attach_evidence", target_id: "comp_bm25", evidence }])).toBe("edited");
});

// ---- undo: inverse ops (P4-01) -------------------------------------------------------------

/** Small seeded PRNG (mulberry32), so a failing sequence can be replayed from its seed. */
function rng(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => {
    const x = xs[Math.floor(next() * xs.length)];
    if (x === undefined) throw new Error("pick from empty list");
    return x;
  };
  return { next, pick };
}

const STATUSES = ["unreviewed", "accepted", "edited", "rejected"] as const;

function randomOp(g: Graph, r: ReturnType<typeof rng>, n: number): EditOp {
  const node = () => r.pick(g.nodes);
  const kinds = [
    "add_node",
    "update_node",
    "delete_node",
    "add_edge",
    "update_edge",
    "delete_edge",
    "set_review_status",
    "attach_evidence",
    "set_layout",
  ] as const;
  for (;;) {
    const kind = r.pick(kinds);
    if (kind === "add_node") {
      return {
        op: kind,
        node: { ...structuredClone(node()), id: `comp_new_${n}`, parent_id: null },
      };
    }
    if (kind === "update_node") {
      const patches: Partial<Node>[] = [
        { name: `Renamed ${n}` },
        { description: `Described ${n}` },
        { contribution: r.pick(["novel", "unknown"] as const), reused_from: null },
        { phase: r.pick(["training", "inference", "both", "unknown"] as const) },
        { user_note: r.next() < 0.5 ? null : `note ${n}` },
        { name: node().name }, // may change nothing
      ];
      return { op: kind, id: node().id, patch: r.pick(patches) };
    }
    if (kind === "delete_node") return { op: kind, id: node().id };
    if (kind === "add_edge") {
      const [a, b] = [node(), node()];
      if (a.id === b.id) continue;
      const edge = {
        ...structuredClone(r.pick(g.edges)),
        id: `e_new_${n}`,
        source: a.id,
        target: b.id,
      };
      return { op: kind, edge };
    }
    if (g.edges.length === 0) continue;
    const edge = r.pick(g.edges);
    if (kind === "update_edge") {
      return {
        op: kind,
        id: edge.id,
        patch: r.pick([{ label: `label ${n}` }, { user_note: `why ${n}` }]),
      };
    }
    if (kind === "delete_edge") return { op: kind, id: edge.id };
    if (kind === "set_review_status") {
      return { op: kind, ids: [node().id, edge.id], status: r.pick(STATUSES) };
    }
    if (kind === "attach_evidence") {
      const target = r.next() < 0.5 ? node().id : edge.id;
      const evidence = {
        ...structuredClone(r.pick(g.evidence)),
        id: `ev_new_${n}`,
        verification: "manual" as const,
      };
      return { op: kind, target_id: target, evidence };
    }
    const positions = Object.fromEntries(
      g.nodes.slice(0, 3).map((x, i) => [x.id, { x: i * n, y: n }]),
    );
    return r.next() < 0.5
      ? { op: kind, positions }
      : { op: kind, positions, collapsed: [node().id] };
  }
}

test("random op batches followed by a full undo restore the graph exactly; redo replays them", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const r = rng(seed);
    let g = structuredClone(graph);
    const history: { ops: EditOp[]; inverse: EditOp[] }[] = [];
    for (let i = 0; i < 25; i++) {
      const ops: EditOp[] = [];
      let probe = g;
      for (let k = 1 + Math.floor(r.next() * 3); k > 0; k--) {
        const op = randomOp(probe, r, i * 10 + k);
        ops.push(op);
        probe = applyEditOps(probe, [op]);
      }
      history.push({ ops, inverse: invertEditOps(g, ops) });
      g = probe;
    }
    const final = g;
    for (const { inverse } of [...history].reverse()) g = applyEditOps(g, inverse);
    expect(g, `seed ${seed}`).toStrictEqual(graph);
    for (const { ops } of history) g = applyEditOps(g, ops);
    expect(g, `seed ${seed}`).toStrictEqual(final);
  }
}, 30_000); // ~1,250 batches, each cloned and applied twice

test("inverse ops survive JSON (what Tauri sends to Rust)", () => {
  const ops: EditOp[] = [
    { op: "delete_node", id: "algo_score_fusion" },
    { op: "update_node", id: "comp_bm25", patch: { user_note: "x" } },
  ];
  const inverse = JSON.parse(JSON.stringify(invertEditOps(graph, ops))) as EditOp[];
  expect(applyEditOps(applyEditOps(graph, ops), inverse)).toStrictEqual(graph);
});
