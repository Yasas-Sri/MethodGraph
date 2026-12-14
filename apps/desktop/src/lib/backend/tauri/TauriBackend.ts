// Backend over Tauri commands (src-tauri/src/commands). The only module allowed to import
// @tauri-apps/api (CLAUDE.md rule 10).

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  ApplyResult,
  Backend,
  JobEvent,
  JobId,
  Parser,
  MergeReport,
  ExtractionStarted,
  RunInfo,
  OpenProject,
  ProjectSummary,
  Settings,
} from "../Backend";
import type { EditOp } from "../editOps";
import type { Graph } from "../../types/generated/graph";

export { isTauri };

/** A failed command: same shape as `CommandError` in Rust. */
export class BackendError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BackendError";
  }
}

function toBackendError(e: unknown): BackendError {
  if (typeof e === "object" && e !== null && "code" in e && "message" in e) {
    return new BackendError(String(e.code), String(e.message));
  }
  return new BackendError("internal", String(e));
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw toBackendError(e);
  }
}

export class TauriBackend implements Backend {
  listProjects(): Promise<ProjectSummary[]> {
    return call("list_projects");
  }

  pickPdf(): Promise<string | null> {
    return call("pick_pdf");
  }

  createEmptyGraph(projectId: string): Promise<Graph> {
    return call("create_empty_graph", { projectId });
  }

  removeProject(projectId: string, deleteFiles: boolean): Promise<void> {
    return call("remove_project", { projectId, deleteFiles });
  }

  revealProject(projectId: string): Promise<void> {
    return call("reveal_project", { projectId });
  }

  createProject(name: string, pdfPath: string): Promise<ProjectSummary> {
    return call("create_project", { name, pdfPath });
  }

  openProject(id: string): Promise<OpenProject> {
    return call("open_project", { id });
  }

  applyEdits(projectId: string, ops: EditOp[]): Promise<ApplyResult> {
    return call("apply_edits", { projectId, ops });
  }

  closeProject(projectId: string): Promise<void> {
    return call("close_project", { projectId });
  }

  async readPdfBytes(projectId: string): Promise<Uint8Array> {
    return new Uint8Array(await call<ArrayBuffer>("read_pdf_bytes", { projectId }));
  }

  // The rest arrive with their tasks (parsing P2-05, extraction P3, export P5).
  async startParse(projectId: string, parser?: Parser): Promise<JobId> {
    return call<JobId>("start_parse", { projectId, parser: parser ?? null });
  }

  async startExtraction(projectId: string): Promise<ExtractionStarted> {
    return call<ExtractionStarted>("start_extraction", { projectId });
  }

  async testConnection(): Promise<JobId> {
    return call<JobId>("test_connection");
  }

  async cancelJob(jobId: JobId): Promise<void> {
    await call<boolean>("cancel_job", { jobId });
  }

  /** Progress, result and error events of every job, from the Rust supervisor. */
  onJobEvent(cb: (e: JobEvent) => void) {
    let stop: (() => void) | null = null;
    let stopped = false;
    void listen<JobEvent>("job-event", (event) => cb(event.payload)).then((unlisten) => {
      if (stopped) unlisten();
      else stop = unlisten;
    });
    return () => {
      stopped = true;
      stop?.();
    };
  }

  async promoteCandidate(projectId: string, runId: string): Promise<MergeReport> {
    return call<MergeReport>("promote_candidate", { projectId, runId });
  }

  async getRun(projectId: string, runId: string): Promise<RunInfo> {
    return call<RunInfo>("get_run", { projectId, runId });
  }

  async exportGraph(
    projectId: string,
    format: "json" | "mermaid" | "dot",
    phase?: "all" | "training" | "inference",
  ): Promise<string> {
    return call<string>("export_graph", { projectId, format, phase });
  }

  getSettings(): Promise<Settings> {
    return call("get_settings");
  }

  saveSettings(settings: Settings): Promise<void> {
    return call("save_settings", { settings });
  }
}
