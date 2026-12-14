import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, expect, test, vi } from "vitest";
import hyreDocument from "../../../fixtures/papers/hyre-sample/normalized-document.json";
import hyreGraph from "../../../fixtures/expected-graphs/hyre-sample.graph.json";
import App from "./App";
import { BackendProvider } from "./lib/backend/BackendProvider";
import { HYRE_PROJECT_ID, MockBackend } from "./lib/backend/mock/MockBackend";
import { useReaderStore } from "./features/reader/readerStore";
import { installReactFlowMocks } from "./test/reactFlowMocks";
import { syncLayout } from "./test/syncLayout";

beforeAll(installReactFlowMocks);
// jsdom has no canvas; the PDF itself is covered by locateQuote.test.ts and Playwright.
vi.mock("./features/pdf/pdfjs", () => ({
  TextLayer: vi.fn(),
  loadPdf: () => ({ promise: new Promise(() => {}), destroy: async () => {} }),
}));

/** Render the app and open the HyRe sample from the library. */
async function openHyre(backend = new MockBackend()) {
  render(
    <BackendProvider backend={backend}>
      <App layout={syncLayout} />
    </BackendProvider>,
  );
  const card = await screen.findByRole("listitem", { name: /^HyRe:/ });
  fireEvent.click(within(card).getByRole("button", { name: "Open" }));
  await screen.findByText("Hybrid first-stage retrieval");
  return backend;
}

test("opens a project from the library and shows its graph", async () => {
  await openHyre();
  expect(screen.getByRole("heading", { name: "MethodGraph" })).toBeInTheDocument();
});

test("clicking a node shows it in the inspector", async () => {
  await openHyre();
  const node = document.querySelector(
    '[data-id="prep_passage_split"].react-flow__node',
  ) as HTMLElement;
  fireEvent.click(node);
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  await waitFor(() =>
    expect(within(inspector).getByRole("heading", { level: 2 })).toHaveAccessibleName(
      "Passage splitting",
    ),
  );
});

test("inline edits in the inspector, then undo and redo with the keyboard", async () => {
  const backend = await openHyre();
  const apply = vi.spyOn(backend, "applyEdits");
  fireEvent.click(
    document.querySelector('[data-id="prep_passage_split"].react-flow__node') as HTMLElement,
  );
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  const name = await within(inspector).findByRole("textbox", { name: "Name" });

  fireEvent.change(name, { target: { value: "Chunking" } });
  fireEvent.keyDown(name, { key: "Enter" });
  await waitFor(() =>
    expect(within(inspector).getByRole("textbox", { name: "Name" })).toHaveValue("Chunking"),
  );
  expect(within(inspector).getByText("edited")).toBeInTheDocument();
  await waitFor(() =>
    expect(document.querySelector('[data-id="prep_passage_split"]')).toHaveTextContent("Chunking"),
  );

  fireEvent.change(within(inspector).getByRole("combobox", { name: "Phase" }), {
    target: { value: "training" },
  });
  const note = within(inspector).getByRole("textbox", { name: "Note" });
  fireEvent.change(note, { target: { value: "Check the window size." } });
  fireEvent.blur(note);
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(3));
  expect(apply.mock.calls.map(([, ops]) => ops)).toEqual([
    [{ op: "update_node", id: "prep_passage_split", patch: { name: "Chunking" } }],
    [{ op: "update_node", id: "prep_passage_split", patch: { phase: "training" } }],
    [
      {
        op: "update_node",
        id: "prep_passage_split",
        patch: { user_note: "Check the window size." },
      },
    ],
  ]);

  // Undo all three: back to the fixture node exactly.
  const before = structuredClone(hyreGraph.nodes.find((n) => n.id === "prep_passage_split"));
  for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(6));
  const undone = (await backend.openProject(HYRE_PROJECT_ID)).graph;
  expect(undone?.nodes.find((n) => n.id === "prep_passage_split")).toEqual(before);
  expect(within(inspector).getByRole("textbox", { name: "Name" })).toHaveValue("Passage splitting");

  fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
  await waitFor(() =>
    expect(within(inspector).getByRole("textbox", { name: "Name" })).toHaveValue("Chunking"),
  );
  // Escape throws a draft away.
  const draft = within(inspector).getByRole("textbox", { name: "Description" });
  fireEvent.change(draft, { target: { value: "never mind" } });
  fireEvent.keyDown(draft, { key: "Escape" });
  fireEvent.blur(draft);
  expect(draft).not.toHaveValue("never mind");
  // Typing in a field keeps the browser's own text undo.
  fireEvent.keyDown(within(inspector).getByRole("textbox", { name: "Name" }), {
    key: "z",
    ctrlKey: true,
  });
  expect(apply).toHaveBeenCalledTimes(7);
});

test("an edit the backend rejects is reported and not added to the undo stack", async () => {
  const backend = await openHyre();
  fireEvent.click(
    document.querySelector('[data-id="prep_passage_split"].react-flow__node') as HTMLElement,
  );
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  vi.spyOn(backend, "applyEdits").mockRejectedValueOnce({
    code: "validation_failed",
    message: "V001 duplicate id",
    retryable: false,
  });
  const name = await within(inspector).findByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Chunking" } });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(await screen.findByRole("alert")).toHaveTextContent("Not applied: V001 duplicate id");
  // The typed text stays so it can be corrected; nothing was applied, so there's nothing to undo.
  expect(within(inspector).getByRole("textbox", { name: "Name" })).toHaveValue("Chunking");
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  await new Promise((r) => setTimeout(r, 20));
  expect(backend.applyEdits).toHaveBeenCalledTimes(1);
});

test("Edit graph: add a stage, nest it, and a parent cycle is rejected with V007", async () => {
  const backend = await openHyre();
  fireEvent.click(screen.getByRole("checkbox", { name: "Edit graph" }));
  fireEvent.doubleClick(document.querySelector(".react-flow__pane") as HTMLElement);
  const form = await screen.findByRole("form", { name: "Add node" });
  fireEvent.change(within(form).getByRole("combobox", { name: "Type" }), {
    target: { value: "stage" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Add" }));

  // The new stage is selected; it is isolated, so the bar shows the warning.
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  await waitFor(() =>
    expect(within(inspector).getByRole("textbox", { name: "Name" })).toHaveValue("New stage"),
  );
  expect(screen.getByRole("status")).toHaveTextContent("1 warning");
  expect(screen.getByRole("status")).toHaveTextContent("W001 node 'stage_new' is isolated");

  // Put the new stage inside Evaluation (keyboard alternative to dragging) ...
  fireEvent.change(within(inspector).getByRole("combobox", { name: "Stage" }), {
    target: { value: "stage_eval" },
  });
  await waitFor(async () =>
    expect(
      (await backend.openProject(HYRE_PROJECT_ID)).graph?.nodes.find((n) => n.id === "stage_new")
        ?.parent_id,
    ).toBe("stage_eval"),
  );
  // ... then Evaluation inside the new stage: a cycle.
  act(() => useReaderStore.getState().select({ kind: "node", id: "stage_eval" }));
  fireEvent.change(await within(inspector).findByRole("combobox", { name: "Stage" }), {
    target: { value: "stage_new" },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Not applied: edit rejected: V007 parent cycle through 'stage_eval'",
  );
  const graph = (await backend.openProject(HYRE_PROJECT_ID)).graph;
  expect(graph?.nodes.find((n) => n.id === "stage_eval")?.parent_id).toBeNull();

  // Structural edits undo like any other: twice back to no new stage.
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  await waitFor(async () =>
    expect(
      (await backend.openProject(HYRE_PROJECT_ID)).graph?.nodes.some((n) => n.id === "stage_new"),
    ).toBe(false),
  );
});

test("Reproducibility, Notation and Outline tabs", async () => {
  await openHyre();
  fireEvent.click(screen.getByRole("tab", { name: "Reproducibility" }));
  expect(screen.getByTestId("checklist-summary")).toHaveTextContent(
    "7 found · 7 partial · 5 not found",
  );
  const panel = screen.getByRole("tabpanel");
  const rows = () => within(panel).getAllByRole("row").length - 1;
  expect(rows()).toBe(19);
  fireEvent.click(screen.getByLabelText("Show only gaps"));
  expect(rows()).toBe(12);

  fireEvent.click(screen.getByRole("tab", { name: "Notation" }));
  expect(screen.getAllByTestId("notation-entry").length).toBeGreaterThan(3);

  fireEvent.click(screen.getByRole("tab", { name: "Outline" }));
  const outline = screen.getByRole("navigation", { name: "Outline" });
  fireEvent.click(within(outline).getByRole("button", { name: /Hybrid First-Stage Retrieval/ }));
  expect(useReaderStore.getState().pdfJump?.page).toBe(1);
  expect(within(outline).getAllByText("method").length).toBeGreaterThan(0);
});

test("?project= opens that project", async () => {
  window.history.pushState({}, "", "/?project=kestrel_sample");
  try {
    render(
      <BackendProvider backend={new MockBackend()}>
        <App layout={syncLayout} />
      </BackendProvider>,
    );
    expect(await screen.findByText(/^Kestrel: Band-Masked/)).toBeInTheDocument();
  } finally {
    window.history.pushState({}, "", "/");
  }
});

test("importing a PDF opens it with no graph; Build manually creates revision 1", async () => {
  const backend = new MockBackend();
  render(
    <BackendProvider backend={backend}>
      <App layout={syncLayout} />
    </BackendProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "New project" }));

  fireEvent.click(await screen.findByRole("tab", { name: "Graph" }));
  const empty = await screen.findByRole("region", { name: "No graph yet" });
  expect(screen.getByRole("region", { name: "PDF" })).toBeInTheDocument();
  expect(within(empty).getByRole("button", { name: "Run extraction" })).toBeDisabled();
  fireEvent.click(within(empty).getByRole("button", { name: "Build manually" }));

  await waitFor(() => expect(screen.queryByRole("region", { name: "No graph yet" })).toBeNull());
  expect(screen.getByRole("tab", { name: "Graph" })).toBeInTheDocument();
  expect(screen.getByText(/The graph is empty/)).toBeInTheDocument();
  const [created] = (await backend.listProjects()).filter((p) => p.id.startsWith("p_mock"));
  const { graph } = await backend.openProject(created.id);
  expect(graph?.revision).toMatchObject({ number: 1, reason: "manual_creation" });
  expect(graph?.nodes).toEqual([]);
});

test("back to the library closes the project", async () => {
  const backend = await openHyre();
  const close = vi.spyOn(backend, "closeProject");
  fireEvent.click(screen.getByRole("button", { name: "← Library" }));
  expect(await screen.findByRole("list", { name: "Projects" })).toBeInTheDocument();
  expect(close).toHaveBeenCalledWith("hyre_sample");
});

/** Import the (mock) PDF from the library; the workspace opens on the Outline tab. */
async function importPdf(backend: MockBackend) {
  render(
    <BackendProvider backend={backend}>
      <App layout={syncLayout} />
    </BackendProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "New project" }));
  expect(await screen.findByRole("tab", { name: "Outline" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

test("importing the HyRe PDF parses it and shows the fixture's outline", async () => {
  const backend = new MockBackend();
  backend.parseDelayMs = 5;
  const startParse = vi.spyOn(backend, "startParse");
  await importPdf(backend);
  expect(await screen.findByRole("region", { name: "Parsing" })).toBeInTheDocument();

  const outline = await screen.findByRole("navigation", { name: "Outline" });
  const items = within(outline)
    .getAllByRole("listitem")
    .map((li) => li.textContent);
  expect(items).toEqual(
    hyreDocument.sections.map(
      (s) => `${s.number ? `${s.number} ` : ""}${s.heading}${s.role === "method" ? "method" : ""}`,
    ),
  );
  expect(startParse).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("region", { name: "Parsing" })).toBeNull();
  // The default parser (Docling) left no warnings; before a graph exists the other can be tried.
  const warnings = screen.getByRole("region", { name: "Parser warnings" });
  expect(within(warnings).queryByRole("listitem")).toBeNull();
  expect(
    within(warnings).getByRole("button", { name: "Parse again with PyMuPDF" }),
  ).toBeInTheDocument();
  expect(screen.getByText(/^HyRe: Hybrid Sparse-Dense/)).toBeInTheDocument(); // header title
});

test("a failed parse explains why and retries with the other parser", async () => {
  const backend = new MockBackend();
  backend.parseDelayMs = 0;
  backend.failNextParse = { code: "pdf_no_text", message: "No extractable text." };
  const startParse = vi.spyOn(backend, "startParse");
  await importPdf(backend);

  expect(await screen.findByRole("alert")).toHaveTextContent(/OCR isn't supported yet/);
  fireEvent.click(screen.getByRole("button", { name: "Try PyMuPDF" }));
  await screen.findByRole("navigation", { name: "Outline" });
  expect(startParse).toHaveBeenLastCalledWith(expect.any(String), "pymupdf");
  const warnings = screen.getByRole("region", { name: "Parser warnings" });
  expect(within(warnings).getByText(/Parsed with PyMuPDF/)).toBeInTheDocument();
  expect(
    within(warnings).getByRole("button", { name: "Parse again with Docling" }),
  ).toBeInTheDocument();
});

test("parsing can be cancelled and tried again", async () => {
  const backend = new MockBackend();
  backend.parseDelayMs = 60_000;
  await importPdf(backend);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Parsing was cancelled.");
  backend.parseDelayMs = 0;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("navigation", { name: "Outline" })).toBeInTheDocument();
});

test("extraction runs, can be cancelled and resumed from the cache, then opens the graph", async () => {
  const backend = new MockBackend();
  backend.parseDelayMs = 0;
  await importPdf(backend);
  await screen.findByRole("navigation", { name: "Outline" });
  fireEvent.click(screen.getByRole("tab", { name: "Graph" }));

  // Stop while the third node batch runs (two are done and cached), then cancel.
  backend.pauseNextExtractionAfter = 4;
  fireEvent.click(screen.getByRole("button", { name: "Run extraction" }));
  const panel = await screen.findByRole("region", { name: "Extraction" });
  await within(panel).findByText("2 / 5");
  expect(within(panel).getByRole("listitem", { name: /Select passages/ })).toHaveTextContent(
    "done",
  );
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
  expect(await within(panel).findByRole("alert")).toHaveTextContent("Extraction was cancelled.");

  fireEvent.click(within(panel).getByRole("button", { name: "Resume" }));
  const summary = await within(panel).findByRole("region", { name: "Extraction summary" });
  expect(within(summary).getByText("Cache hits").nextSibling).toHaveTextContent("2");
  expect(within(summary).getByText("Model calls").nextSibling).toHaveTextContent("8");
  expect(within(summary).getByText("Quotes").nextSibling).toHaveTextContent(
    "24 exact · 0 fuzzy · 2 failed",
  );
  expect(within(summary).getByText("Demoted to inferred").nextSibling).toHaveTextContent("1");
  expect(within(summary).getByText("Nodes").nextSibling).toHaveTextContent("28");

  fireEvent.click(within(summary).getByRole("button", { name: "Open in Review" }));
  expect(await screen.findByText("Hybrid first-stage retrieval")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Extraction" })).toBeNull();

  // Review mode: the candidate is all unreviewed; the inferred ones have their own section.
  expect(screen.getByRole("button", { name: "Review" })).toHaveAttribute("aria-pressed", "true");
  const queue = screen.getByRole("region", { name: "Review queue" });
  const inferred = within(queue).getByRole("region", { name: /^Inferred/ });
  const first = within(inferred).getAllByRole("listitem")[0] as HTMLElement;
  const name = first.querySelector("span")?.textContent ?? "";
  fireEvent.click(within(first).getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(within(queue).queryByText(name)).toBeNull());

  // Rejected items are hidden in Read mode; undo brings the item back to the queue.
  fireEvent.click(screen.getByRole("button", { name: "Read" }));
  expect(screen.queryByRole("region", { name: "Review queue" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "Review queue" })).getAllByText(name).length,
    ).toBeGreaterThan(0),
  );
});

test("re-extraction keeps an edited node and shows the merge report", async () => {
  const backend = new MockBackend();
  backend.parseDelayMs = 0;
  await importPdf(backend);
  await screen.findByRole("navigation", { name: "Outline" });
  fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
  fireEvent.click(screen.getByRole("button", { name: "Run extraction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open in Review" }, { timeout: 5000 }));

  // Rename a node from the queue (it becomes edited).
  const queue = screen.getByRole("region", { name: "Review queue" });
  fireEvent.click(
    within(queue).getAllByRole("button", { name: /^Passage splitting(?! →)/ })[0] as HTMLElement,
  );
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  const name = await within(inspector).findByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Chunking" } });
  fireEvent.keyDown(name, { key: "Enter" });
  await within(inspector).findByText("edited");

  fireEvent.click(screen.getByRole("button", { name: "Re-extract" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open in Review" }, { timeout: 5000 }));

  const banner = await screen.findByRole("status", { name: "Merge report" });
  // The candidate differs from the edited node only by name: kept, reported; the rest replaced.
  expect(banner).toHaveTextContent(/1 kept · 55 replaced · 0 removed · 0 added/);
  expect(
    within(banner)
      .getByText(/kept as you reviewed them/)
      .closest("p"),
  ).toHaveTextContent("Chunking");
  expect(
    within(screen.getByRole("complementary", { name: "Inspector" })).getByRole("textbox", {
      name: "Name",
    }),
  ).toHaveValue("Chunking");
  fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("status", { name: "Merge report" })).toBeNull();
});

test("extraction errors are shown", async () => {
  const backend = new MockBackend();
  backend.parseDelayMs = 0;
  await backend.saveSettings({
    ...(await backend.getSettings()),
    provider: { ...(await backend.getSettings()).provider, base_url: "https://api.example.com/v1" },
    remote_warning_acknowledged: false,
  });
  await importPdf(backend);
  await screen.findByRole("navigation", { name: "Outline" });
  fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
  fireEvent.click(screen.getByRole("button", { name: "Run extraction" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Confirm the remote endpoint/);
});
