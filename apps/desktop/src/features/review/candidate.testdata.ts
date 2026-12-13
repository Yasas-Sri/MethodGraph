// A candidate graph for review tests: HyRe straight from extraction (everything unreviewed) with
// an inferred node, a failed quote, a same-name duplicate and a low-confidence edge.

import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import type { RunInfo } from "../../lib/backend/Backend";
import type { Edge, Evidence, Graph, Node } from "../../lib/types/generated/graph";

export function candidateGraph(): Graph {
  const g = structuredClone(hyre) as unknown as Graph;
  for (const x of [...g.nodes, ...g.edges]) {
    x.review_status = "unreviewed";
    x.extraction_run_id = "run-002";
  }
  const node = (id: string) => g.nodes.find((n) => n.id === id) as Node;
  node("model_reranker").provenance = "inferred";
  (g.evidence.find((e) => e.id === "ev_03") as Evidence).verification = "failed"; // BM25's only quote
  g.nodes.push({ ...node("comp_faiss_index"), id: "comp_faiss_index_2", evidence_ids: ["ev_05"] });
  (g.edges[0] as Edge).confidence = 0.3;
  return g;
}

export const candidateRun: RunInfo = {
  status: "completed",
  calls: 7,
  cache_hits: 0,
  possible_duplicates: [["comp_dense_encoder", "comp_score_norm"]],
  missing_components: [
    { name: "Query encoder", passage_id: "p_004", quote: "queries are encoded" },
  ],
};
