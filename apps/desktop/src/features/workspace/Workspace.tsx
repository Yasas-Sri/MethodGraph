import { ChevronLeft, RefreshCw, Waypoints } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PdfViewer } from "../pdf/PdfViewer";
import { GraphCanvas } from "../reader/GraphCanvas";
import { Inspector } from "../reader/Inspector";
import { NotationTab } from "../reader/NotationTab";
import { OutlineTab } from "../reader/OutlineTab";
import { ReproducibilityTab } from "../reader/ReproducibilityTab";
import type { LayoutFn } from "../reader/layout";
import { useReaderStore } from "../reader/readerStore";
import type { JobId, MergeReport, OpenProject, Parser, RunInfo } from "../../lib/backend/Backend";
import { useBackend } from "../../lib/backend/backendContext";
import { backendError } from "../../lib/backend/errors";
import { useJob } from "../jobs/useJob";
import { RemoteBadge } from "../settings/RemoteBadge";
import { useSettingsStore } from "../settings/settingsStore";
import { ExtractionPanel } from "../extraction/ExtractionPanel";
import { ParseStatus, ParseWarnings } from "./ParsePanel";
import { ExportControl } from "./ExportControl";
import { useGraphEditor } from "../editing/useGraphEditor";
import { ValidationBar } from "../editing/ValidationBar";
import { MergeBanner } from "../review/MergeBanner";
import { ReviewQueue } from "../review/ReviewQueue";
import { latestRunId } from "../review/reviewQueue";
import type { Graph } from "../../lib/types/generated/graph";

const TABS = ["Graph", "Reproducibility", "Notation", "Outline"] as const;
type Tab = (typeof TABS)[number];

/** Project workspace (ui-spec §2): graph area with tabs on the left, PDF and inspector on the right. */
export function Workspace({
  projectId,
  layout,
  onClose,
}: {
  projectId: string;
  layout?: LayoutFn;
  onClose: () => void;
}) {
  const backend = useBackend();
  const [project, setProject] = useState<OpenProject | null>(null);
  const [pdf, setPdf] = useState<Uint8Array | null>(null);
  const [tab, setTab] = useState<Tab>("Graph");
  const [error, setError] = useState<string | null>(null);
  const selection = useReaderStore((s) => s.selection);
  const defaultParser = useSettingsStore((s) => s.settings?.parser ?? "docling");
  const [parseJob, setParseJob] = useState<{ id: JobId; parser: Parser } | null>(null);
  const job = useJob(parseJob?.id ?? null);
  const autoParsed = useRef(false);
  const [extracting, setExtracting] = useState(false);
  const [mergeReport, setMergeReport] = useState<MergeReport | null>(null);
  const setGraph = useCallback((graph: Graph) => setProject((p) => p && { ...p, graph }), []);
  const editor = useGraphEditor(projectId, project?.graph ?? null, setGraph);
  const mode = useReaderStore((s) => s.mode);
  const setMode = useReaderStore((s) => s.setMode);
  const [fetched, setFetched] = useState<{ id: string; info: RunInfo } | null>(null);
  const runId = project?.graph ? latestRunId(project.graph) : null;
  const run = fetched && fetched.id === runId ? fetched.info : null;

  // Review mode's duplicate and missing-component hints live in the run's run.json.
  useEffect(() => {
    if (mode !== "review" || !runId) return;
    let live = true;
    backend
      .getRun(projectId, runId)
      .then((info) => live && setFetched({ id: runId, info }))
      .catch(() => {}); // no run.json (e.g. a hand-built graph): the queue works without hints
    return () => {
      live = false;
    };
  }, [backend, projectId, runId, mode]);

  const parse = useCallback(
    async (parser?: Parser) => {
      try {
        const id = await backend.startParse(projectId, parser);
        setParseJob({ id, parser: parser ?? defaultParser });
      } catch (e) {
        setError(backendError(e).message);
      }
    },
    [backend, projectId, defaultParser],
  );

  useEffect(() => {
    useReaderStore.getState().select(null); // a selection from another project means nothing here
    useReaderStore.getState().setMode("read");
    let live = true;
    Promise.all([backend.openProject(projectId), backend.readPdfBytes(projectId)])
      .then(([p, bytes]) => {
        if (!live) return;
        setProject(p);
        setPdf(bytes);
        setMergeReport(p.graph?.revision.merge_report ?? null); // a merge nobody has edited since
        if (!p.document) setTab("Outline"); // ui-spec §10: the outline shows parse progress
      })
      .catch((e: unknown) => live && setError(backendError(e).message));
    return () => {
      live = false;
    };
  }, [backend, projectId]);

  // Import triggers parsing: any project without a document is parsed when opened (this also
  // resumes a parse interrupted by quitting). The backend returns the running job if there is one.
  useEffect(() => {
    if (project && !project.document && !autoParsed.current) {
      autoParsed.current = true;
      void parse();
    }
  }, [project, parse]);

  // A finished parse: reload, so the outline, title and library status come from the document.
  const status = job?.status;
  useEffect(() => {
    if (status !== "succeeded") return;
    let live = true;
    backend
      .openProject(projectId)
      .then((p) => live && setProject(p))
      .catch((e: unknown) => live && setError(backendError(e).message));
    return () => {
      live = false;
    };
  }, [status, backend, projectId]);

  async function close() {
    try {
      await backend.closeProject(projectId);
    } finally {
      onClose();
    }
  }

  async function buildManually() {
    try {
      const graph = await backend.createEmptyGraph(projectId);
      setProject((p) => p && { ...p, graph });
    } catch (e) {
      setError(backendError(e).message);
    }
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface pr-3 pl-2">
        <button type="button" className="btn btn-ghost" onClick={() => void close()}>
          <ChevronLeft />
          Library
        </button>
        <span className="h-4 w-px bg-line" aria-hidden />
        {project && (
          <h1
            className="min-w-0 flex-1 truncate px-1 text-[13px] font-semibold"
            title={project.project.paperTitle ?? project.project.name}
          >
            {project.project.paperTitle ?? project.project.name}
          </h1>
        )}
        <RemoteBadge />
        {project?.graph && (
          <div role="group" aria-label="Mode" className="seg">
            {(["read", "review"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => {
                  setMode(m);
                  if (m === "review") setTab("Graph");
                }}
              >
                {m === "read" ? "Read" : "Review"}
              </button>
            ))}
          </div>
        )}
        {project?.graph && <ExportControl projectId={projectId} />}
      </header>
      {error && (
        <p role="alert" className="border-b border-line bg-danger-soft px-4 py-2 text-danger">
          {error}
        </p>
      )}
      {project && (
        <div className="flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col">
            <div role="tablist" className="flex shrink-0 border-b border-line bg-surface px-1">
              {TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  className="tab"
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>
            {mode === "review" && mergeReport && project.graph && !extracting && (
              <MergeBanner
                report={mergeReport}
                graph={project.graph}
                onDismiss={() => setMergeReport(null)}
              />
            )}
            <div role="tabpanel" aria-label={tab} className="min-h-0 flex-1 overflow-auto">
              {/* The canvas stays mounted so expand state and viewport survive tab switches. */}
              <div className={tab === "Graph" ? "relative h-full" : "hidden"}>
                {extracting ? (
                  <ExtractionPanel
                    projectId={projectId}
                    onOpen={(p) => {
                      setProject(p);
                      setExtracting(false);
                      setMergeReport(p.graph?.revision.merge_report ?? null);
                      setMode("review"); // a fresh candidate is all unreviewed
                    }}
                  />
                ) : project.graph === null ? (
                  <EmptyGraph
                    canExtract={project.document !== null}
                    onExtract={() => setExtracting(true)}
                    onBuild={() => void buildManually()}
                  />
                ) : (
                  <>
                    <GraphCanvas
                      graph={project.graph}
                      layout={layout}
                      active={tab === "Graph"}
                      onEdit={editor.edit}
                    />
                    {project.graph.nodes.length === 0 && (
                      <p className="pointer-events-none absolute top-1/2 right-0 left-0 px-4 text-center text-ink-3">
                        The graph is empty. Turn on Edit graph, then double-click to add a node.
                      </p>
                    )}
                  </>
                )}
              </div>
              {(tab === "Reproducibility" || tab === "Notation") && project.graph === null && (
                <p className="p-6 text-ink-3">No graph yet.</p>
              )}
              {tab === "Reproducibility" && project.graph && (
                <ReproducibilityTab graph={project.graph} />
              )}
              {tab === "Notation" && project.graph && <NotationTab graph={project.graph} />}
              {tab === "Outline" &&
                (project.document ? (
                  <>
                    <OutlineTab document={project.document} />
                    {job?.status === "running" ? (
                      <ParseStatus
                        job={job}
                        parser={parseJob?.parser ?? defaultParser}
                        onRetry={() => {}}
                        onCancel={() => parseJob && void backend.cancelJob(parseJob.id)}
                      />
                    ) : (
                      <ParseWarnings
                        document={project.document}
                        canReparse={project.graph === null}
                        onReparse={(p) => void parse(p)}
                      />
                    )}
                  </>
                ) : (
                  <ParseStatus
                    job={job}
                    parser={parseJob?.parser ?? defaultParser}
                    onRetry={(p) => void parse(p)}
                    onCancel={() => parseJob && void backend.cancelJob(parseJob.id)}
                  />
                ))}
            </div>
            <ValidationBar error={editor.error} warnings={editor.warnings} />
          </main>
          {/* ui-spec §2: PDF on top, inspector below. */}
          <div className="flex w-[min(40rem,42%)] shrink-0 flex-col border-l border-line bg-surface">
            <section className="min-h-0 flex-[3]" aria-label="PDF">
              {pdf && (
                <PdfViewer
                  bytes={pdf}
                  graph={project.graph}
                  document={project.document}
                  onEdit={editor.edit}
                />
              )}
            </section>
            {project.graph && mode === "review" && (
              <div className="max-h-[40%] shrink-0 overflow-y-auto border-t border-line bg-surface">
                <div className="panel-bar justify-between">
                  <span className="eyebrow">Review</span>
                  <button
                    type="button"
                    disabled={extracting || project.document === null}
                    title="Run extraction again; your reviewed and added items are kept"
                    className="btn btn-sm"
                    onClick={() => {
                      setTab("Graph");
                      setExtracting(true);
                    }}
                  >
                    <RefreshCw />
                    Re-extract
                  </button>
                </div>
                <ReviewQueue graph={project.graph} run={run} onEdit={editor.edit} />
              </div>
            )}
            <aside
              className="min-h-0 flex-[2] overflow-y-auto border-t border-line bg-surface"
              aria-label="Inspector"
            >
              {project.graph && (
                <Inspector graph={project.graph} selection={selection} onEdit={editor.edit} />
              )}
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyGraph({
  canExtract,
  onExtract,
  onBuild,
}: {
  canExtract: boolean;
  onExtract: () => void;
  onBuild: () => void;
}) {
  return (
    <section
      aria-label="No graph yet"
      className="mx-auto flex h-full max-w-sm flex-col items-center justify-center gap-3 p-8 text-center"
    >
      <span className="mb-1 flex size-10 items-center justify-center rounded-lg border border-line bg-surface text-ink-3">
        <Waypoints className="size-5" />
      </span>
      <h2 className="text-[15px] font-semibold">No graph yet</h2>
      <p className="text-ink-2">
        Extract the methodology from the paper with a language model, or start an empty graph and
        build it yourself.
      </p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={!canExtract}
          title={canExtract ? undefined : "Extraction needs the parsed document"}
          className="btn btn-primary"
          onClick={onExtract}
        >
          Run extraction
        </button>
        <button type="button" className="btn" onClick={onBuild}>
          Build manually
        </button>
      </div>
    </section>
  );
}
