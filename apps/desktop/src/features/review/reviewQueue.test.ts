import { expect, test } from "vitest";
import { applyEditOps } from "../../lib/backend/editOps";
import type { Node } from "../../lib/types/generated/graph";
import { candidateGraph, candidateRun } from "./candidate.testdata";
import { buildQueue, latestRunId } from "./reviewQueue";

const ids = (sections: ReturnType<typeof buildQueue>, title: string) =>
  sections
    .find((s) => s.title === title)
    ?.rows.map((r) => (r.item.kind === "suggestion" ? r.item.name : r.item.id));

test("each kind of candidate item lands in its section", () => {
  const g = candidateGraph();
  const q = buildQueue(g, candidateRun);
  expect(q.map((s) => s.title)).toEqual([
    "Unsupported",
    "Inferred",
    "Possible duplicates",
    "Missing components",
    "Low confidence",
    "All unreviewed",
  ]);
  expect(ids(q, "Unsupported")).toEqual(["comp_bm25"]);
  expect(q[0]?.rows[0]?.reason).toBe("quote not found in the paper (1 failed)");
  expect(ids(q, "Inferred")).toEqual(
    expect.arrayContaining([
      "model_reranker",
      ...g.edges.filter((e) => e.provenance === "inferred").map((e) => e.id),
    ]),
  );
  expect(ids(q, "Inferred")).not.toContain("comp_bm25");
  expect(ids(q, "Possible duplicates")).toEqual([
    "comp_dense_encoder",
    "comp_faiss_index",
    "comp_score_norm",
    "comp_faiss_index_2",
  ]);
  expect(ids(q, "Missing components")).toEqual(["Query encoder"]);
  expect(ids(q, "Low confidence")).toEqual(["e_01"]);
  expect(ids(q, "All unreviewed")).toHaveLength(g.nodes.length + g.edges.length);
  expect(latestRunId(g)).toBe("run-002");
});

test("reviewed items, existing names and dismissed suggestions leave the queue", () => {
  const g = applyEditOps(candidateGraph(), [
    { op: "set_review_status", ids: ["comp_bm25", "model_reranker"], status: "accepted" },
  ]);
  const q = buildQueue(g, candidateRun, new Set(["query encoder"]));
  expect(ids(q, "Unsupported")).toBeUndefined();
  expect(ids(q, "Inferred")).not.toContain("model_reranker");
  expect(ids(q, "Missing components")).toBeUndefined();
  expect(ids(q, "All unreviewed")).not.toContain("comp_bm25");
  const named = buildQueue(
    { ...g, nodes: [...g.nodes, { ...(g.nodes[0] as Node), id: "comp_q", name: "query Encoder" }] },
    candidateRun,
  );
  expect(ids(named, "Missing components")).toBeUndefined();
});
