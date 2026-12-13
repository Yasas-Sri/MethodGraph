import { describe, expect, test } from "vitest";
import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import type { Graph } from "../../lib/types/generated/graph";
import { applyEditOps } from "../../lib/backend/editOps";
import { ancestorIds, buildView, initialCollapsed, searchNodes } from "./graphView";

const graph = hyre as unknown as Graph;
const STAGES = ["stage_retrieval", "stage_rerank", "stage_reading", "stage_training", "stage_eval"];

const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
const edgeBetween = (view: ReturnType<typeof buildView>, s: string, t: string) =>
  view.edges.find((e) => e.source === s && e.target === t);

describe("buildView", () => {
  test("opens on the 5 collapsed stages plus top-level nodes", () => {
    const view = buildView(graph, initialCollapsed(graph));
    expect(ids(view.nodes.map((v) => v.node))).toEqual(
      [...STAGES, "dataset_nq_test", "dataset_wikipedia", "prep_passage_split"].sort(),
    );
    expect(
      view.nodes
        .filter((v) => v.collapsed)
        .map((v) => v.node.id)
        .sort(),
    ).toEqual([...STAGES].sort());
    expect(view.nodes.find((v) => v.node.id === "stage_retrieval")?.childCount).toBe(5);
  });

  test("collapsed stages re-route child edges and merge parallels with a count", () => {
    const view = buildView(graph, initialCollapsed(graph));
    const retrievalToRerank = edgeBetween(view, "stage_retrieval", "stage_rerank");
    // e_08 algo_score_fusion -> model_reranker is re-routed onto the stage edge e_12.
    expect(retrievalToRerank?.edges.map((e) => e.id)).toEqual(["e_08", "e_12"]);
    expect(retrievalToRerank?.count).toBe(2);
    expect(retrievalToRerank?.labels).toEqual(["top-100 passages"]);

    const toEval = edgeBetween(view, "stage_retrieval", "stage_eval");
    expect(toEval?.count).toBe(3);
    expect(toEval?.type).toBe("evaluated_by");

    // Edges inside a collapsed stage disappear.
    expect(view.edges.some((e) => e.edges.some((x) => x.id === "e_05"))).toBe(false);
    // Everything else is a single edge keeping its own id.
    expect(edgeBetween(view, "dataset_wikipedia", "prep_passage_split")?.id).toBe("e_01");
  });

  test("expanding retrieval shows its 5 children and their edges", () => {
    const collapsed = initialCollapsed(graph);
    collapsed.delete("stage_retrieval");
    const view = buildView(graph, collapsed);

    const children = view.nodes
      .filter((v) => v.parentId === "stage_retrieval")
      .map((v) => v.node.id);
    expect(children.sort()).toEqual(
      [
        "algo_score_fusion",
        "comp_bm25",
        "comp_dense_encoder",
        "comp_faiss_index",
        "comp_score_norm",
      ].sort(),
    );
    expect(edgeBetween(view, "comp_bm25", "comp_score_norm")?.id).toBe("e_05");
    expect(edgeBetween(view, "algo_score_fusion", "stage_rerank")?.id).toBe("e_08");
    expect(edgeBetween(view, "stage_retrieval", "stage_rerank")?.id).toBe("e_12");
    // The two inferred passage edges are separate again (e_02, e_03).
    expect(edgeBetween(view, "prep_passage_split", "comp_bm25")?.inferred).toBe(true);
  });

  test("rejected items are hidden, with their edges", () => {
    const g = applyEditOps(graph, [
      { op: "set_review_status", ids: ["comp_score_norm", "e_01"], status: "rejected" },
    ]);
    const view = buildView(g, new Set());
    expect(view.nodes.some((v) => v.node.id === "comp_score_norm")).toBe(false);
    expect(
      view.edges.some((e) => e.edges.some((x) => ["e_01", "e_05", "e_07"].includes(x.id))),
    ).toBe(false);
    // Review mode keeps them, so they can be struck through and undone.
    const review = buildView(g, new Set(), { showRejected: true });
    expect(review.nodes.some((v) => v.node.id === "comp_score_norm")).toBe(true);
    expect(review.edges.some((e) => e.id === "e_01")).toBe(true);
  });

  test("auxiliary edge types are hidden unless asked for", () => {
    const g = applyEditOps(graph, [
      { op: "update_edge", id: "e_01", patch: { type: "related_to" } },
    ]);
    expect(buildView(g, new Set()).edges.some((e) => e.id === "e_01")).toBe(false);
    expect(
      buildView(g, new Set(), { showAuxiliary: true }).edges.some((e) => e.id === "e_01"),
    ).toBe(true);
  });

  test("nodes without verified evidence are unsupported", () => {
    const g = applyEditOps(graph, [
      { op: "update_node", id: "comp_bm25", patch: { provenance: "inferred", evidence_ids: [] } },
    ]);
    const view = buildView(g, new Set());
    expect(view.nodes.find((v) => v.node.id === "comp_bm25")?.unsupported).toBe(true);
    expect(view.nodes.find((v) => v.node.id === "comp_dense_encoder")?.unsupported).toBe(false);
  });
});

describe("toolbar filters and search (P0-10)", () => {
  const expanded = new Set<string>();

  test("Training filter hides inference-only nodes in HyRe", () => {
    const { nodes, edges } = buildView(graph, expanded, { phase: "training" });
    const ids = new Set(nodes.map((v) => v.node.id));
    for (const n of graph.nodes) {
      if (n.type === "stage") continue;
      expect(ids.has(n.id), n.id).toBe(n.phase !== "inference");
    }
    // Stages stay only as containers of shown nodes.
    expect(ids.has("stage_training")).toBe(true);
    expect(ids.has("stage_eval")).toBe(false);
    expect(edges.every((e) => ids.has(e.source) && ids.has(e.target))).toBe(true);
  });

  test("Inference filter hides training-only nodes", () => {
    const ids = buildView(graph, expanded, { phase: "inference" }).nodes.map((v) => v.node.id);
    expect(ids).not.toContain("optimizer_adamw");
    expect(ids).toContain("comp_bm25");
  });

  test('searching "tau" finds objective_listwise; ancestors give the stage to expand', () => {
    expect(searchNodes(graph, "tau")).toEqual(["objective_listwise"]);
    expect(ancestorIds(graph, "objective_listwise")).toEqual(["stage_training"]);
    expect(searchNodes(graph, "BM25")).toContain("comp_bm25");
    expect(searchNodes(graph, "  ")).toEqual([]);
  });
});
