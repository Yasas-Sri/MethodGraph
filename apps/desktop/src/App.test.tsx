import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, expect, test, vi } from "vitest";
import hyreDocument from "../../../fixtures/papers/hyre-sample/normalized-document.json";
import App from "./App";
import { BackendProvider } from "./lib/backend/BackendProvider";
import { MockBackend } from "./lib/backend/mock/MockBackend";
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
    expect(within(inspector).getByRole("heading", { level: 2 })).toHaveTextContent(
      "Passage splitting",
    ),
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
  expect(within(summary).getByText("Model calls").nextSibling).toHaveTextContent("7");
  expect(within(summary).getByText("Quotes").nextSibling).toHaveTextContent(
    "24 exact · 0 fuzzy · 2 failed",
  );
  expect(within(summary).getByText("Demoted to inferred").nextSibling).toHaveTextContent("1");
  expect(within(summary).getByText("Nodes").nextSibling).toHaveTextContent("28");

  fireEvent.click(within(summary).getByRole("button", { name: "Open graph" }));
  expect(await screen.findByText("Hybrid first-stage retrieval")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Extraction" })).toBeNull();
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
