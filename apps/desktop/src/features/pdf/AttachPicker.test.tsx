import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import type { Graph } from "../../lib/types/generated/graph";
import { AttachPicker } from "./AttachPicker";

const graph = hyre as unknown as Graph;

test("search finds nodes and edges by name; click or Enter picks, Escape cancels", () => {
  const onPick = vi.fn();
  const onCancel = vi.fn();
  render(<AttachPicker graph={graph} quote="we use BM25" onPick={onPick} onCancel={onCancel} />);
  const form = screen.getByRole("form", { name: "Attach evidence" });
  const search = within(form).getByRole("textbox", { name: "Find node or edge" });
  expect(search).toHaveFocus();

  fireEvent.change(search, { target: { value: "bm25" } });
  const options = within(form).getAllByRole("listitem");
  expect(options[0]).toHaveTextContent("BM25 sparse retriever");
  expect(options.some((o) => /→ BM25 sparse retriever/.test(o.textContent ?? ""))).toBe(true);

  fireEvent.click(within(options[0] as HTMLElement).getByRole("button"));
  expect(onPick).toHaveBeenLastCalledWith("comp_bm25");

  fireEvent.change(search, { target: { value: "passage splitting → bm25" } });
  fireEvent.submit(form);
  const edge = graph.edges.find(
    (e) => e.source === "prep_passage_split" && e.target === "comp_bm25",
  );
  expect(onPick).toHaveBeenLastCalledWith(edge?.id);

  fireEvent.keyDown(search, { key: "Escape" });
  expect(onCancel).toHaveBeenCalled();
});
