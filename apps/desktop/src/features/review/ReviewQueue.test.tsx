import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { applyEditOps, type EditOp } from "../../lib/backend/editOps";
import type { Graph } from "../../lib/types/generated/graph";
import { Inspector } from "../reader/Inspector";
import { useReaderStore } from "../reader/readerStore";
import { candidateGraph, candidateRun } from "./candidate.testdata";
import { ReviewQueue } from "./ReviewQueue";

const latest: { graph: Graph } = { graph: candidateGraph() };

function Harness() {
  const [g, setG] = useState(candidateGraph);
  useEffect(() => {
    latest.graph = g;
  });
  const selection = useReaderStore((s) => s.selection);
  const edit = (ops: EditOp[]) => setG((cur) => applyEditOps(cur, ops));
  return (
    <>
      <ReviewQueue graph={g} run={candidateRun} onEdit={edit} />
      <aside aria-label="Inspector">
        <Inspector graph={g} selection={selection} onEdit={edit} />
      </aside>
    </>
  );
}

const key = (k: string) => fireEvent.keyDown(window, { key: k });
const current = () => screen.getByRole("listitem", { current: true });
const section = (name: string) => screen.getByRole("region", { name });
const noSection = (name: string) => expect(screen.queryByRole("region", { name })).toBeNull();

beforeEach(() => useReaderStore.setState({ selection: null, mode: "review" }));

test("J/K move through the rows and select the item; A accepts, R rejects", () => {
  render(<Harness />);
  expect(current()).toHaveTextContent("BM25 sparse retriever");
  expect(within(section("Unsupported")).getByText(/quote not found/)).toBeInTheDocument();

  key("j");
  expect(current()).toHaveTextContent("Listwise cross-encoder reranker"); // first Inferred row
  expect(useReaderStore.getState().selection).toEqual({ kind: "node", id: "model_reranker" });
  key("k");
  expect(useReaderStore.getState().selection).toEqual({ kind: "node", id: "comp_bm25" });

  key("a");
  expect(latest.graph.nodes.find((n) => n.id === "comp_bm25")?.review_status).toBe("accepted");
  noSection("Unsupported");
  expect(current()).toHaveTextContent("Listwise cross-encoder reranker"); // the next row moved up

  key("r");
  expect(latest.graph.nodes.find((n) => n.id === "model_reranker")?.review_status).toBe("rejected");
  expect(
    within(section("All unreviewed")).queryByText("Listwise cross-encoder reranker", {
      exact: true,
    }),
  ).toBeNull();
});

test("E opens the item in the inspector with its name field focused", async () => {
  render(<Harness />);
  key("e");
  const name = within(screen.getByRole("complementary", { name: "Inspector" })).getByRole(
    "textbox",
    { name: "Name" },
  );
  await waitFor(() => expect(name).toHaveFocus());
  expect(name).toHaveValue("BM25 sparse retriever");
  fireEvent.keyDown(name, { key: "a" }); // typing in the field is not a review key
  expect(latest.graph.nodes.find((n) => n.id === "comp_bm25")?.review_status).toBe("unreviewed");
});

test("a missing-component suggestion is added only when the user accepts it", () => {
  render(<Harness />);
  const row = within(section("Missing components")).getByRole("listitem");
  expect(row).toHaveTextContent("queries are encoded");
  const before = latest.graph.nodes.length;
  fireEvent.click(within(row).getByRole("button", { name: "Add" }));
  expect(latest.graph.nodes).toHaveLength(before + 1);
  expect(latest.graph.nodes.at(-1)).toMatchObject({
    name: "Query encoder",
    provenance: "user_added",
    evidence_ids: [],
  });
  noSection("Missing components");
});
