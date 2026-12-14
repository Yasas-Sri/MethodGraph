// The UI's only door to the outside world (docs/architecture.md §8).
// Components get an implementation through useBackend(); only src/lib/backend/tauri/
// may import @tauri-apps/api.

import type { Document } from "../types/generated/document";
import type { Graph } from "../types/generated/graph";
import type { WorkerMessage } from "../types/generated/worker";
import type { EditOp } from "./editOps";

export type JobId = string;
export type Unsubscribe = () => void;
export type Parser = "docling" | "pymupdf";

/** Library status shown on project cards (ui-spec §1). */
export type ProjectStatus = "parsing" | "ready" | "extracting" | "extracted";

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  paperTitle: string | null;
  authors: string[];
  status: ProjectStatus;
  lastOpened: string | null;
}

/** project.json + normalized document + current graph. Either may be absent before parsing/extraction. */
export interface OpenProject {
  project: ProjectSummary;
  document: Document | null;
  graph: Graph | null;
}

/** A validation finding, same shape as the Rust validator's `Issue`. */
export interface Issue {
  code: string;
  message: string;
  item_id: string | null;
}

export interface ApplyResult {
  graph: Graph;
  warnings: Issue[];
}

export interface ExtractionOptions {
  /** Subset of extraction stages to run; all when omitted. */
  stages?: string[];
}

/** A started extraction: follow `jobId`; promote `runId` once it succeeds. */
export interface ExtractionStarted {
  jobId: JobId;
  runId: string;
}

/** The parts of a run's `run.json` the extraction summary shows (extraction-pipeline.md). */
export interface RunInfo {
  status: "running" | "completed" | "cancelled" | "failed";
  calls: number;
  cache_hits: number;
  repairs?: number;
  failed_batches?: unknown[];
  quotes?: { exact: number; fuzzy: number; failed: number };
  demoted_to_inferred?: string[];
  dropped?: unknown[];
  /** Uncertain E5 matches, kept apart for review (W004 in Review mode). */
  possible_duplicates?: string[][];
  /** E8 suggestions, never added automatically. */
  missing_components?: { name: string; passage_id: string; quote: string }[];
}

/** Progress, result and error events of a job; the job id is the worker request id. */
export type JobEvent = Exclude<WorkerMessage, { kind: "request" }>;

/** Outcome of promoting a re-extraction over an existing graph (extraction-pipeline.md §8). */
export interface MergeReport {
  kept: string[];
  replaced: string[];
  removed: string[];
  added: string[];
}

/** App settings (architecture.md §12). Holds the *name* of the API-key env var, never a key. */
export interface Settings {
  provider: {
    /** ADR 0008: chat-completions endpoints, or Claude's native Messages API. */
    kind: "openai_compatible" | "anthropic";
    base_url: string;
    model: string;
    api_key_env: string | null;
    temperature: number;
    max_tokens: number;
    structured_output: "json_schema" | "json_object" | "none";
  };
  parser: Parser;
  remote_warning_acknowledged: boolean;
}

export interface Backend {
  listProjects(): Promise<ProjectSummary[]>;
  /** Native file dialog for a PDF; null if cancelled. */
  pickPdf(): Promise<string | null>;
  createProject(name: string, pdfPath: string): Promise<ProjectSummary>;
  /** "Build manually": start an empty graph (revision 1, manual_creation). */
  createEmptyGraph(projectId: string): Promise<Graph>;
  /** Drop from the library; the folder is deleted only with `deleteFiles`. */
  removeProject(projectId: string, deleteFiles: boolean): Promise<void>;
  /** Show the project folder in the system file manager. */
  revealProject(projectId: string): Promise<void>;
  openProject(id: string): Promise<OpenProject>;
  applyEdits(projectId: string, ops: EditOp[]): Promise<ApplyResult>;
  /** Write the pending revision and release the project's graph (leaving the workspace). */
  closeProject(projectId: string): Promise<void>;
  startParse(projectId: string, parser?: Parser): Promise<JobId>;
  /** First extraction of a project with a document and no graph (re-extraction is P4-05). */
  startExtraction(projectId: string, opts: ExtractionOptions): Promise<ExtractionStarted>;
  cancelJob(jobId: JobId): Promise<void>;
  onJobEvent(cb: (e: JobEvent) => void): Unsubscribe;
  promoteCandidate(projectId: string, runId: string): Promise<MergeReport>;
  getRun(projectId: string, runId: string): Promise<RunInfo>;
  /** Writes `exports/graph.{json,mmd,dot}`. JSON is the whole graph; Mermaid and DOT follow the
   * phase filter (default "all") and leave out rejected items. */
  exportGraph(
    projectId: string,
    format: "json" | "mermaid" | "dot",
    phase?: "all" | "training" | "inference",
  ): Promise<string /* path */>;
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<void>;
  /** One tiny request with the *saved* provider; result `{model, latency_ms, reply}`. */
  testConnection(): Promise<JobId>;
  readPdfBytes(projectId: string): Promise<Uint8Array>;
}
