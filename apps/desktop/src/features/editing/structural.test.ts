import { expect, test } from "vitest";
import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import { applyEditOps } from "../../lib/backend/editOps";
import type { Graph } from "../../lib/types/generated/graph";
import {
  addEdgeOps,
  addNodeOps,
  deleteOps,
  dropParent,
  newEdgeId,
  newNodeId,
  reparentOps,
} from "./structural";

const graph = hyre as unknown as Graph;

test("new ids follow the schema prefixes and never collide", () => {
  expect(newNodeId(graph, "component")).toBe("comp_new");
  expect(newNodeId(graph, "stage")).toBe("stage_new");
  expect(newNodeId(graph, "evaluation")).toBe("evaluation_new");
  const g = applyEditOps(graph, addNodeOps(graph, "component").ops);
  expect(newNodeId(g, "component")).toBe("comp_new_2");
  const max = Math.max(...graph.edges.map((e) => Number(e.id.slice(2))));
  expect(newEdgeId(graph)).toBe(`e_${String(max + 1).padStart(2, "0")}`);
});

test("a new node or edge invents nothing: unknown contribution and phase, no evidence", () => {
  const { id, ops } = addNodeOps(graph, "model");
  const g = applyEditOps(graph, ops);
  expect(g.nodes.find((n) => n.id === id)).toMatchObject({
    type: "model",
    name: "New model",
    description: "",
    parent_id: null,
    contribution: "unknown",
    phase: "unknown",
    inputs: [],
    outputs: [],
    attributes: [],
    evidence_ids: [],
    provenance: "user_added",
    confidence: null,
  });
  const edge = addEdgeOps(g, "comp_bm25", id, "data_flow");
  const g2 = applyEditOps(g, edge.ops);
  expect(g2.edges.find((e) => e.id === edge.id)).toMatchObject({
    source: "comp_bm25",
    target: id,
    type: "data_flow",
    label: "",
    evidence_ids: [],
    provenance: "user_added",
  });
});

test("deleting a stage moves its children up a level; deleting edges deletes each", () => {
  const stage = graph.nodes.find(
    (n) => n.type === "stage" && graph.nodes.some((c) => c.parent_id === n.id),
  );
  if (!stage) throw new Error("fixture has no stage with children");
  const children = graph.nodes.filter((n) => n.parent_id === stage.id).map((n) => n.id);
  const g = applyEditOps(graph, deleteOps(graph, { kind: "node", id: stage.id }));
  expect(g.nodes.some((n) => n.id === stage.id)).toBe(false);
  for (const c of children) {
    expect(g.nodes.find((n) => n.id === c)?.parent_id).toBe(stage.parent_id);
  }
  expect(deleteOps(graph, { kind: "edge", ids: ["e_01", "e_02"] })).toEqual([
    { op: "delete_edge", id: "e_01" },
    { op: "delete_edge", id: "e_02" },
  ]);
  expect(deleteOps(graph, null)).toEqual([]);
});

test("dropParent picks the innermost expanded stage under the point, never the node itself", () => {
  const stages = [
    { id: "stage_outer", box: { x: 0, y: 0, width: 400, height: 300 } },
    { id: "stage_inner", box: { x: 50, y: 50, width: 100, height: 100 } },
  ];
  expect(dropParent(stages, { x: 60, y: 60 }, "comp_x")).toBe("stage_inner");
  expect(dropParent(stages, { x: 300, y: 60 }, "comp_x")).toBe("stage_outer");
  expect(dropParent(stages, { x: 500, y: 60 }, "comp_x")).toBeNull();
  expect(dropParent(stages, { x: 60, y: 60 }, "stage_inner")).toBe("stage_outer");
  expect(
    reparentOps(
      graph,
      "comp_bm25",
      graph.nodes.find((n) => n.id === "comp_bm25")?.parent_id ?? null,
    ),
  ).toEqual([]);
  expect(reparentOps(graph, "comp_bm25", null)).toEqual([
    { op: "update_node", id: "comp_bm25", patch: { parent_id: null } },
  ]);
});
