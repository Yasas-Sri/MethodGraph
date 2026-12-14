// In-memory Backend serving the sample fixtures (HyRe first). Used by tests and `pnpm dev:mock`.
// Imported projects behave like the real app before parsing: the HyRe PDF, no document, no graph.

import hyreGraph from "../../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import kestrelGraph from "../../../../../../fixtures/expected-graphs/kestrel-sample.graph.json";
import hyreDocument from "../../../../../../fixtures/papers/hyre-sample/normalized-document.json";
import hyrePdf from "../../../../../../fixtures/papers/hyre-sample/paper.pdf?inline";
import kestrelDocument from "../../../../../../fixtures/papers/kestrel-sample/normalized-document.json";
import kestrelPdf from "../../../../../../fixtures/papers/kestrel-sample/paper.pdf?inline";
import type { Document } from "../../types/generated/document";
import type { Graph } from "../../types/generated/graph";
import type {
  ApplyResult,
  Backend,
  Issue,
  ExtractionStarted,
  JobEvent,
  JobId,
  MergeReport,
  OpenProject,
  Parser,
  ProjectSummary,
  RunInfo,
  Settings,
  Unsubscribe,
} from "../Backend";
import { isRemote } from "../../../features/settings/remote";
import { applyEditOps, type EditOp } from "../editOps";

/** Nodes whose parent chain loops back (V007), as Rust reports them. */
function parentCycles(g: Graph): string[] {
  const parent = new Map(g.nodes.map((n) => [n.id, n.parent_id]));
  return g.nodes
    .filter((n) => {
      const seen = new Set<string>();
      for (
        let cur: string | null | undefined = n.id;
        cur && parent.has(cur);
        cur = parent.get(cur)
      ) {
        if (seen.has(cur)) return true;
        seen.add(cur);
      }
      return false;
    })
    .map((n) => n.id);
}

/** W001: a node with no edges and no children. */
function isolated(g: Graph): Issue[] {
  const linked = new Set(g.edges.flatMap((e) => [e.source, e.target]));
  for (const n of g.nodes) if (n.parent_id) linked.add(n.parent_id);
  return g.nodes
    .filter((n) => !linked.has(n.id))
    .map((n) => ({
      code: "W001",
      message: `node '${n.id}' is isolated (no edges, no children)`,
      item_id: n.id,
    }));
}

export const HYRE_PROJECT_ID = "hyre_sample";
export const KESTREL_PROJECT_ID = "kestrel_sample";

interface Fixture {
  name: string;
  graph: Graph;
  document: Document;
  pdf: string;
}

// JSON imports widen string literals; the fixtures are schema-validated by the Python and Rust suites.
const FIXTURES = new Map<string, Fixture>([
  [
    HYRE_PROJECT_ID,
    {
      name: "HyRe sample",
      graph: hyreGraph as unknown as Graph,
      document: hyreDocument as unknown as Document,
      pdf: hyrePdf,
    },
  ],
  [
    KESTREL_PROJECT_ID,
    {
      name: "Kestrel sample",
      graph: kestrelGraph as unknown as Graph,
      document: kestrelDocument as unknown as Document,
      pdf: kestrelPdf,
    },
  ],
]);

const DEFAULT_SETTINGS: Settings = {
  provider: {
    kind: "openai_compatible",
    base_url: "http://127.0.0.1:8080/v1",
    model: "local-model",
    api_key_env: null,
    temperature: 0,
    max_tokens: 2048,
    structured_output: "json_schema",
  },
  parser: "docling",
  remote_warning_acknowledged: false,
};

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Same shape as the Tauri backend's errors, so the UI handles both alike. */
function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

/** Job ids are unique per app run, as the real supervisor's are (the job store outlives backends). */
let nextJob = 1;

function mockParse(projectId: string, parser: Parser): Document {
  const doc = structuredClone(hyreDocument) as unknown as Document;
  doc.document_id = `doc_${projectId.replace(/^p_/, "")}`;
  doc.parser = { name: parser, version: "mock" };
  doc.warnings =
    parser === "pymupdf"
      ? [
          {
            code: "fallback_parser",
            message: "Parsed with PyMuPDF: headings may be less accurate.",
          },
        ]
      : [];
  return doc;
}

interface MockProject {
  name: string;
  path: string;
  pdf: string;
  document: Document | null;
  graph: Graph | null;
  lastOpened: string | null;
  /** Model answers already in this project's cache (a resumed run gets them as cache hits). */
  cached: number;
  runs: Map<string, RunInfo>;
}

/** The real pipeline's progress stages for HyRe: 5 node batches, stages, edges, checklist = 8 calls. */
const EXTRACTION_STEPS: { stage: string; current: number; total: number | null; call: boolean }[] =
  [
    { stage: "select_passages", current: 0, total: null, call: false },
    ...[0, 1, 2, 3, 4].map((i) => ({ stage: "extract_nodes", current: i, total: 5, call: true })),
    { stage: "group_stages", current: 0, total: 1, call: true },
    { stage: "extract_edges", current: 0, total: 1, call: true },
    { stage: "extract_reproducibility", current: 0, total: 1, call: true },
    { stage: "assemble", current: 0, total: 1, call: false },
  ];
const EXTRACTION_CALLS = EXTRACTION_STEPS.filter((s) => s.call).length;

export class MockBackend implements Backend {
  private projects = new Map<string, MockProject>(
    [...FIXTURES].map(([id, f]) => [
      id,
      {
        name: f.name,
        path: `/mock/${id}`,
        pdf: f.pdf,
        document: structuredClone(f.document),
        graph: structuredClone(f.graph),
        lastOpened: null,
        cached: 0,
        runs: new Map(),
      },
    ]),
  );
  private settings: Settings = structuredClone(DEFAULT_SETTINGS);
  private nextId = 1;
  private listeners = new Set<(e: JobEvent) => void>();
  private parses = new Map<string, { job: JobId; timers: ReturnType<typeof setTimeout>[] }>();
  private extractions = new Map<JobId, ReturnType<typeof setTimeout>[]>();
  /** Milliseconds between simulated parse events; tests set 0. */
  parseDelayMs = 400;
  /** Tests: stop the next extraction after this many steps (it then waits to be cancelled). */
  pauseNextExtractionAfter: number | null = null;
  /** Make the next parse fail with this error (tests). */
  failNextParse: { code: string; message: string } | null = null;

  private project(id: string): MockProject {
    const p = this.projects.get(id);
    if (!p) fail("not_found", `no project with id '${id}'`);
    return p;
  }

  private summary(id: string): ProjectSummary {
    const p = this.project(id);
    const meta = p.document?.metadata;
    return {
      id,
      name: p.name,
      path: p.path,
      paperTitle: meta?.title ?? null,
      authors: meta?.authors ?? [],
      status: p.graph ? "extracted" : p.document ? "ready" : "parsing",
      lastOpened: p.lastOpened,
    };
  }

  async listProjects(): Promise<ProjectSummary[]> {
    return [...this.projects.keys()].map((id) => this.summary(id));
  }

  /** The mock has no file dialog; it pretends the user picked this path. */
  async pickPdf(): Promise<string | null> {
    return "/mock/imports/paper.pdf";
  }

  async createProject(name: string, pdfPath: string): Promise<ProjectSummary> {
    const existing = [...this.projects].find(([, p]) => p.path === `/mock/imported/${pdfPath}`);
    if (existing) fail("duplicate", `this PDF is already in the library as '${existing[1].name}'`);
    const id = `p_mock${this.nextId++}`;
    this.projects.set(id, {
      name,
      path: `/mock/imported/${pdfPath}`,
      pdf: hyrePdf,
      document: null,
      graph: null,
      lastOpened: null,
      cached: 0,
      runs: new Map(),
    });
    return this.summary(id);
  }

  async openProject(id: string): Promise<OpenProject> {
    const p = this.project(id);
    p.lastOpened = new Date().toISOString();
    return {
      project: this.summary(id),
      document: structuredClone(p.document),
      graph: structuredClone(p.graph),
    };
  }

  async applyEdits(projectId: string, ops: EditOp[]): Promise<ApplyResult> {
    const p = this.project(projectId);
    if (!p.graph) fail("no_graph", `project '${projectId}' has no graph yet`);
    const next = applyEditOps(p.graph, ops);
    // Rust validates every batch; the mock checks the rules the canvas can break.
    const cycles = parentCycles(next).filter((id) => !parentCycles(p.graph as Graph).includes(id));
    if (cycles.length > 0) {
      fail(
        "invalid_edit",
        `edit rejected: ${cycles.map((id) => `V007 parent cycle through '${id}'`).join("; ")}`,
      );
    }
    p.graph = next;
    return { graph: structuredClone(p.graph), warnings: isolated(next) };
  }

  async closeProject(): Promise<void> {}

  async createEmptyGraph(projectId: string): Promise<Graph> {
    const p = this.project(projectId);
    if (p.graph) fail("has_graph", `project '${projectId}' already has a graph`);
    const suffix = projectId.replace(/^p_/, "");
    p.graph = {
      schema_version: "1.0",
      graph_id: `graph_${suffix}`,
      paper: {
        paper_id: `paper_${suffix}`,
        title: p.name,
        authors: [],
        source_sha256: "0".repeat(64),
        document_id: `doc_${suffix}`,
      },
      nodes: [],
      edges: [],
      evidence: [],
      reproducibility: [],
      revision: { number: 1, created_at: new Date().toISOString(), reason: "manual_creation" },
    };
    return structuredClone(p.graph);
  }

  async removeProject(projectId: string): Promise<void> {
    this.project(projectId);
    this.projects.delete(projectId);
  }

  async revealProject(projectId: string): Promise<void> {
    this.project(projectId);
  }

  /** Simulates the worker: two progress events, then the HyRe fixture document (the mock's
   * imports are always the HyRe PDF) or the error set in `failNextParse`. */
  async startParse(projectId: string, parser?: Parser): Promise<JobId> {
    const p = this.project(projectId);
    if (p.document && p.graph) fail("has_graph", `project '${projectId}' already has a graph`);
    const running = this.parses.get(projectId);
    if (running) return running.job;
    const job = `job_m${nextJob++}`;
    const used = parser ?? this.settings.parser;
    const failure = this.failNextParse;
    this.failNextParse = null;
    const steps: JobEvent[] = [
      { kind: "progress", id: job, stage: "parse", current: 1, total: 2, message: "page 1/2" },
      { kind: "progress", id: job, stage: "parse", current: 2, total: 2, message: "page 2/2" },
      failure
        ? {
            kind: "error",
            id: job,
            code: failure.code as never,
            message: failure.message,
            retryable: false,
          }
        : { kind: "result", id: job, result: { warnings: used === "pymupdf" ? 1 : 0 } },
    ];
    const timers = steps.map((e, i) =>
      setTimeout(
        () => {
          if (e.kind === "result") p.document = mockParse(projectId, used);
          if (e.kind !== "progress") this.parses.delete(projectId);
          this.emit(e);
        },
        this.parseDelayMs * (i + 1),
      ),
    );
    this.parses.set(projectId, { job, timers });
    return job;
  }

  /** Simulates the worker's extraction steps; the result promotes to the HyRe fixture graph.
   * Answers already cached (from a cancelled run) count as cache hits, as in the real app. */
  async startExtraction(projectId: string): Promise<ExtractionStarted> {
    const p = this.project(projectId);
    if (!p.document) fail("no_document", `project '${projectId}' has no parsed document yet`);
    if (isRemote(this.settings.provider.base_url) && !this.settings.remote_warning_acknowledged)
      fail("remote_not_confirmed", "Confirm the remote endpoint in Settings first.");
    const jobId = `job_m${nextJob++}`;
    const runId = `run-${String(p.runs.size + 1).padStart(3, "0")}`;
    const hits = Math.min(p.cached, EXTRACTION_CALLS);
    p.runs.set(runId, { status: "running", calls: 0, cache_hits: 0 });
    let done = 0;
    const pause = this.pauseNextExtractionAfter;
    this.pauseNextExtractionAfter = null;
    const steps = pause === null ? EXTRACTION_STEPS : EXTRACTION_STEPS.slice(0, pause);
    const timers = steps.map((step, i) =>
      setTimeout(() => {
        this.emit({
          kind: "progress",
          id: jobId,
          stage: step.stage,
          current: step.current,
          total: step.total,
          message: step.stage,
        });
        // As in the worker, progress `current` counts finished calls: the one announced here
        // is still running, the ones before it are in the cache.
        p.cached = Math.max(p.cached, done);
        if (step.call) done += 1;
      }, this.parseDelayMs * i),
    );
    if (pause === null)
      timers.push(
        setTimeout(() => {
          this.extractions.delete(jobId);
          p.cached = EXTRACTION_CALLS;
          p.runs.set(runId, {
            status: "completed",
            calls: EXTRACTION_CALLS,
            cache_hits: hits,
            repairs: 0,
            failed_batches: [],
            quotes: { exact: 24, fuzzy: 0, failed: 2 },
            demoted_to_inferred: ["model_reader"],
            dropped: [{ kind: "attribute", node: "model_reader", key: "size" }],
          });
          this.emit({
            kind: "result",
            id: jobId,
            result: {
              output_path: `${p.path}/extraction/${runId}/graph.candidate.json`,
              calls: EXTRACTION_CALLS,
              cache_hits: hits,
              failed_quotes: 2,
            },
          });
        }, this.parseDelayMs * EXTRACTION_STEPS.length),
      );
    this.extractions.set(jobId, timers);
    return { jobId, runId };
  }

  async cancelJob(jobId: JobId): Promise<void> {
    const extraction = this.extractions.get(jobId);
    if (extraction) {
      extraction.forEach(clearTimeout);
      this.extractions.delete(jobId);
      this.emit({
        kind: "error",
        id: jobId,
        code: "cancelled",
        message: "Cancelled.",
        retryable: true,
      });
      return;
    }
    const entry = [...this.parses].find(([, r]) => r.job === jobId);
    if (!entry) return;
    entry[1].timers.forEach(clearTimeout);
    this.parses.delete(entry[0]);
    this.emit({
      kind: "error",
      id: jobId,
      code: "cancelled",
      message: "Cancelled.",
      retryable: true,
    });
  }

  onJobEvent(cb: (e: JobEvent) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(e: JobEvent) {
    this.listeners.forEach((cb) => cb(e));
  }

  async promoteCandidate(projectId: string, runId: string): Promise<MergeReport> {
    const p = this.project(projectId);
    if (p.runs.get(runId)?.status !== "completed")
      fail("not_found", `no extraction run '${runId}' in project '${projectId}'`);
    const candidate = structuredClone(hyreGraph) as unknown as Graph;
    for (const x of [...candidate.nodes, ...candidate.edges]) {
      x.review_status = "unreviewed"; // a fresh candidate, as the worker assembles it
      x.extraction_run_id = runId;
    }
    if (p.graph) {
      p.graph = mockMerge(p.graph, candidate, runId);
      return p.graph.revision.merge_report as MergeReport;
    }
    p.graph = candidate;
    const added = [...p.graph.nodes.map((n) => n.id), ...p.graph.edges.map((e) => e.id)];
    return { kept: [], replaced: [], removed: [], added };
  }

  async getRun(projectId: string, runId: string): Promise<RunInfo> {
    const run = this.project(projectId).runs.get(runId);
    if (!run) fail("not_found", `no extraction run '${runId}' in project '${projectId}'`);
    return structuredClone(run);
  }

  async exportGraph(projectId: string, format: "json" | "mermaid" | "dot"): Promise<string> {
    this.project(projectId);
    return `/mock/${projectId}/exports/graph.${format === "mermaid" ? "mmd" : format}`;
  }

  async getSettings(): Promise<Settings> {
    return structuredClone(this.settings);
  }

  async saveSettings(s: Settings): Promise<void> {
    this.settings = structuredClone(s);
  }

  /** Error the next `testConnection` job ends with, if set. */
  failNextTest: { code: string; message: string } | null = null;

  /** Same remote gate as Rust, then a result (or `failNextTest`) after `parseDelayMs`. */
  async testConnection(): Promise<JobId> {
    const { provider, remote_warning_acknowledged } = this.settings;
    if (isRemote(provider.base_url) && !remote_warning_acknowledged)
      fail("remote_not_confirmed", `${provider.base_url} is a remote endpoint.`);
    const job = `job_m${nextJob++}`;
    const failure = this.failNextTest;
    this.failNextTest = null;
    const e: JobEvent = failure
      ? {
          kind: "error",
          id: job,
          code: failure.code as never,
          message: failure.message,
          retryable: true,
        }
      : {
          kind: "result",
          id: job,
          result: { model: provider.model, latency_ms: 42, reply: '{"ok": true}' },
        };
    setTimeout(() => this.emit(e), this.parseDelayMs);
    return job;
  }

  async readPdfBytes(projectId: string): Promise<Uint8Array> {
    return dataUrlToBytes(this.project(projectId).pdf);
  }
}

/**
 * The §8 merge table (extraction-pipeline.md), matching by id: the mock's candidate is always
 * the HyRe fixture, whose ids are stable. Rust (`graph/merge.rs`) matches by name like E5.
 */
function mockMerge(current: Graph, candidate: Graph, runId: string): Graph {
  const report: MergeReport = { kept: [], replaced: [], removed: [], added: [] };
  type Item = Graph["nodes"][number] | Graph["edges"][number];
  const fold = <T extends Item>(old: T[], next: T[]): T[] => {
    const byId = new Map(next.map((x) => [x.id, x]));
    const out = old.flatMap((o) => {
      const n = byId.get(o.id);
      const keep = o.provenance === "user_added" || o.review_status !== "unreviewed"; // incl. rejected
      if (keep) {
        const differs =
          n &&
          JSON.stringify({ ...n, review_status: 0, extraction_run_id: 0 }) !==
            JSON.stringify({ ...o, review_status: 0, extraction_run_id: 0 });
        if (differs && o.review_status !== "rejected") report.kept.push(o.id);
        return [o];
      }
      if (n) report.replaced.push(o.id);
      else report.removed.push(o.id);
      return n ? [n] : [];
    });
    const known = new Set(old.map((o) => o.id));
    for (const n of next) {
      if (known.has(n.id)) continue;
      report.added.push(n.id);
      out.push(n);
    }
    return out;
  };
  const nodes = fold(current.nodes, candidate.nodes);
  const edges = fold(current.edges, candidate.edges);
  const evidence = [
    ...current.evidence,
    ...candidate.evidence.filter((e) => !current.evidence.some((o) => o.id === e.id)),
  ];
  return {
    ...current,
    nodes,
    edges,
    evidence,
    revision: {
      number: current.revision.number + 1,
      created_at: new Date().toISOString(),
      reason: "re_extraction",
      parent_revision: current.revision.number,
      extraction_run_id: runId,
      merge_report: report,
    },
  };
}
