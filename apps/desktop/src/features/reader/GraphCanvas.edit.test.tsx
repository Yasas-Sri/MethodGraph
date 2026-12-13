// P4-02: structural editing on the canvas (ui-spec §7). Double-click, Delete and the pickers go
// through the DOM; React Flow's own drag gestures (connect from a handle, drag a node) need real
// layout, so those call the handlers React Flow would call, with the props it was given.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactFlowProps } from "@xyflow/react";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import type { Graph } from "../../lib/types/generated/graph";
import { installReactFlowMocks } from "../../test/reactFlowMocks";
import { syncLayout } from "../../test/syncLayout";
import { GraphCanvas } from "./GraphCanvas";
import { useReaderStore } from "./readerStore";

let flow: ReactFlowProps | null = null;
vi.mock("@xyflow/react", async (importOriginal) => {
  const rf = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...rf,
    ReactFlow: (props: ReactFlowProps) => {
      flow = props;
      return <rf.ReactFlow {...props} />;
    },
  };
});

const graph = hyre as unknown as Graph;
const nodeEl = (id: string) => document.querySelector(`[data-id="${id}"].react-flow__node`);

beforeAll(installReactFlowMocks);
beforeEach(() => useReaderStore.setState({ selection: null, editingGraph: false }));

async function editCanvas() {
  const onEdit = vi.fn();
  render(<GraphCanvas graph={graph} layout={syncLayout} onEdit={onEdit} />);
  await waitFor(() => expect(nodeEl("stage_retrieval")).not.toBeNull());
  fireEvent.click(screen.getByRole("checkbox", { name: "Edit graph" }));
  return onEdit;
}

test("Edit graph is offered only with onEdit, and makes nodes draggable and connectable", async () => {
  const { unmount } = render(<GraphCanvas graph={graph} layout={syncLayout} />);
  await waitFor(() => expect(nodeEl("stage_retrieval")).not.toBeNull());
  expect(screen.queryByRole("checkbox", { name: "Edit graph" })).toBeNull();
  unmount();
  await editCanvas();
  await waitFor(() => expect(flow?.nodes?.every((n) => n.draggable && n.connectable)).toBe(true));
  expect(flow?.nodesConnectable).toBe(true);
});

test("double-click on empty canvas adds a node of the picked type and selects it", async () => {
  const onEdit = await editCanvas();
  fireEvent.doubleClick(document.querySelector(".react-flow__pane") as HTMLElement);
  const form = await screen.findByRole("form", { name: "Add node" });
  fireEvent.change(within(form).getByRole("combobox", { name: "Type" }), {
    target: { value: "dataset" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Add" }));
  expect(onEdit).toHaveBeenCalledWith([
    expect.objectContaining({
      op: "add_node",
      node: expect.objectContaining({ id: "dataset_new", type: "dataset", name: "New dataset" }),
    }),
  ]);
  expect(useReaderStore.getState().selection).toEqual({ kind: "node", id: "dataset_new" });
  expect(screen.queryByRole("form", { name: "Add node" })).toBeNull();

  // Not in read mode, and not on a node.
  fireEvent.doubleClick(nodeEl("stage_retrieval") as HTMLElement);
  expect(screen.queryByRole("form", { name: "Add node" })).toBeNull();
});

test("connecting two nodes asks for the edge type, then adds the edge", async () => {
  const onEdit = await editCanvas();
  act(() =>
    flow?.onConnect?.({
      source: "prep_passage_split",
      target: "dataset_nq_test",
      sourceHandle: null,
      targetHandle: null,
    }),
  );
  const form = await screen.findByRole("form", {
    name: "Add edge: Passage splitting → Natural Questions (test set)",
  });
  // Escape cancels without an edit.
  fireEvent.keyDown(within(form).getByRole("combobox", { name: "Type" }), { key: "Escape" });
  expect(screen.queryByRole("form")).toBeNull();
  act(() =>
    flow?.onConnect?.({
      source: "prep_passage_split",
      target: "dataset_nq_test",
      sourceHandle: null,
      targetHandle: null,
    }),
  );
  const again = await screen.findByRole("form", { name: /^Add edge/ });
  fireEvent.change(within(again).getByRole("combobox", { name: "Type" }), {
    target: { value: "evaluated_by" },
  });
  fireEvent.click(within(again).getByRole("button", { name: "Add" }));
  expect(onEdit).toHaveBeenCalledTimes(1);
  const [[ops]] = onEdit.mock.calls as [[{ op: string; edge: { id: string } }[]]];
  expect(ops[0]).toMatchObject({
    op: "add_edge",
    edge: { source: "prep_passage_split", target: "dataset_nq_test", type: "evaluated_by" },
  });
  expect(useReaderStore.getState().selection).toEqual({ kind: "edge", ids: [ops[0]?.edge.id] });
});

test("Delete removes the selection; a stage's children move up a level", async () => {
  const onEdit = await editCanvas();
  act(() => useReaderStore.getState().select({ kind: "node", id: "stage_eval" }));
  fireEvent.keyDown(window, { key: "Delete" });
  const [[ops]] = onEdit.mock.calls as [[{ op: string; id: string; patch?: unknown }[]]];
  expect(ops.at(-1)).toEqual({ op: "delete_node", id: "stage_eval" });
  expect(ops.slice(0, -1).every((o) => o.op === "update_node")).toBe(true);
  expect(useReaderStore.getState().selection).toBeNull();

  act(() => useReaderStore.getState().select({ kind: "edge", ids: ["e_01"] }));
  fireEvent.keyDown(window, { key: "Backspace" });
  expect(onEdit).toHaveBeenLastCalledWith([{ op: "delete_edge", id: "e_01" }]);
});

test("Delete does nothing in read mode", async () => {
  const onEdit = vi.fn();
  render(<GraphCanvas graph={graph} layout={syncLayout} onEdit={onEdit} />);
  await waitFor(() => expect(nodeEl("stage_retrieval")).not.toBeNull());
  act(() => useReaderStore.getState().select({ kind: "edge", ids: ["e_01"] }));
  fireEvent.keyDown(window, { key: "Delete" });
  expect(onEdit).not.toHaveBeenCalled();
});

/** Where React Flow would report a pointer over the absolute flow point (x, y). */
function clientAt(x: number, y: number) {
  const viewport = document.querySelector(".react-flow__viewport") as HTMLElement;
  const m = /translate\(([-\d.]+)px, ?([-\d.]+)px\) scale\(([\d.]+)\)/.exec(
    viewport.style.transform,
  );
  const [tx, ty, zoom] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 1];
  return { clientX: tx + x * zoom, clientY: ty + y * zoom };
}

function absoluteBox(id: string) {
  const nodes = flow?.nodes ?? [];
  const at = (nid: string | undefined): { x: number; y: number } => {
    const n = nodes.find((x) => x.id === nid);
    if (!n) return { x: 0, y: 0 };
    const p = at(n.parentId);
    return { x: p.x + n.position.x, y: p.y + n.position.y };
  };
  const n = nodes.find((x) => x.id === id);
  return { ...at(id), width: Number(n?.width ?? 0), height: Number(n?.height ?? 0) };
}

function drop(id: string, x: number, y: number) {
  const node = flow?.nodes?.find((n) => n.id === id);
  if (!node) throw new Error(`no node ${id}`);
  const { clientX, clientY } = clientAt(x, y);
  act(() =>
    flow?.onNodeDragStop?.(new MouseEvent("mouseup", { clientX, clientY }) as never, node, [node]),
  );
}

test("dropping a node onto a stage sets its parent; onto empty canvas clears it", async () => {
  const onEdit = await editCanvas();
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  await waitFor(() => expect(nodeEl("comp_bm25")).not.toBeNull());

  const rerank = absoluteBox("stage_rerank");
  drop("prep_passage_split", rerank.x + 5, rerank.y + 5);
  expect(onEdit).toHaveBeenLastCalledWith([
    { op: "update_node", id: "prep_passage_split", patch: { parent_id: "stage_rerank" } },
  ]);

  drop("comp_bm25", -5000, -5000);
  expect(onEdit).toHaveBeenLastCalledWith([
    { op: "update_node", id: "comp_bm25", patch: { parent_id: null } },
  ]);

  // Dropped where it was (or back in its own stage): no edit.
  const own = absoluteBox("comp_bm25");
  drop("comp_bm25", own.x + own.width / 2, own.y + own.height / 2);
  expect(onEdit).toHaveBeenCalledTimes(2);
});
