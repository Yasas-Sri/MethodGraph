//! Tauri commands: thin wrappers over `Library`. Errors reach the UI as `{code, message}`.
//! Every command here must also be listed in build.rs and capabilities/default.json.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tauri::State;
use tauri::ipc::Response;

use crate::export::{Format, PhaseFilter};
use crate::graph::edit::{EditError, EditOp};
use crate::graph::revisions::StoreError;
use crate::graph::types::Graph;
use crate::graph::validate::Issue;
use crate::library::{Library, LibraryError, MergeReport};
use crate::project::{OpenProject, ProjectError, ProjectSummary};
use crate::settings::{self, Settings, SettingsError};

pub type AppState = Mutex<Library>;

/// Folder holding `settings.json` (the app config dir).
pub struct ConfigDir(pub PathBuf);

/// Matches `BackendError` in `src/lib/backend/tauri/TauriBackend.ts`.
#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
}

impl From<LibraryError> for CommandError {
    fn from(e: LibraryError) -> Self {
        let code = match &e {
            LibraryError::Project(ProjectError::NotPdf(_)) => "not_pdf",
            LibraryError::Project(ProjectError::Duplicate { .. }) => "duplicate",
            LibraryError::Project(ProjectError::NotFound(_)) => "not_found",
            LibraryError::NoGraph(_) => "no_graph",
            LibraryError::HasGraph(_) => "has_graph",
            LibraryError::NoDocument(_) => "no_document",
            LibraryError::NoRun(..) => "not_found",
            LibraryError::Store(StoreError::InvalidCandidate(_)) => "invalid_candidate",
            LibraryError::Store(StoreError::Edit(EditError::Invalid(_))) => "invalid_edit",
            LibraryError::Store(StoreError::Edit(_)) => "bad_edit",
            LibraryError::Project(ProjectError::Io { .. })
            | LibraryError::Store(StoreError::Io { .. }) => "io",
            _ => "internal",
        };
        if code == "internal" || code == "io" {
            tracing::error!("{e}");
        }
        Self {
            code,
            message: e.to_string(),
        }
    }
}

fn lock<'a>(state: &'a State<'_, AppState>) -> Result<MutexGuard<'a, Library>, CommandError> {
    state.lock().map_err(|_| CommandError {
        code: "internal",
        message: "library state is poisoned".into(),
    })
}

#[derive(Serialize)]
pub struct ApplyResult {
    graph: Graph,
    warnings: Vec<Issue>,
}

#[tauri::command]
pub async fn list_projects(
    state: State<'_, AppState>,
) -> Result<Vec<ProjectSummary>, CommandError> {
    Ok(lock(&state)?.list()?)
}

#[tauri::command]
pub async fn create_project(
    state: State<'_, AppState>,
    name: String,
    pdf_path: PathBuf,
) -> Result<ProjectSummary, CommandError> {
    Ok(lock(&state)?.create(&name, &pdf_path)?)
}

#[tauri::command]
pub async fn open_project(
    state: State<'_, AppState>,
    id: String,
) -> Result<OpenProject, CommandError> {
    Ok(lock(&state)?.open_project(&id)?)
}

#[tauri::command]
pub async fn apply_edits(
    state: State<'_, AppState>,
    project_id: String,
    ops: Vec<EditOp>,
) -> Result<ApplyResult, CommandError> {
    let (graph, warnings) = lock(&state)?.apply_edits(&project_id, &ops)?;
    Ok(ApplyResult { graph, warnings })
}

#[tauri::command]
pub async fn close_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), CommandError> {
    Ok(lock(&state)?.close(&project_id)?)
}

/// Raw bytes (an ArrayBuffer in JS), not a JSON array of numbers.
#[tauri::command]
pub async fn read_pdf_bytes(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Response, CommandError> {
    Ok(Response::new(lock(&state)?.pdf_bytes(&project_id)?))
}

#[tauri::command]
pub async fn create_empty_graph(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Graph, CommandError> {
    Ok(lock(&state)?.create_empty_graph(&project_id)?)
}

#[tauri::command]
pub async fn remove_project(
    state: State<'_, AppState>,
    project_id: String,
    delete_files: bool,
) -> Result<(), CommandError> {
    Ok(lock(&state)?.remove(&project_id, delete_files)?)
}

#[tauri::command]
pub async fn reveal_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), CommandError> {
    let dir = lock(&state)?.project_dir(&project_id)?;
    tauri_plugin_opener::reveal_item_in_dir(&dir).map_err(|e| CommandError {
        code: "io",
        message: format!("could not show {}: {e}", dir.display()),
    })
}

/// Native open dialog for a PDF; `None` if cancelled. Runs here so the UI needs no dialog
/// permission of its own.
#[tauri::command]
pub async fn pick_pdf(app: tauri::AppHandle) -> Result<Option<PathBuf>, CommandError> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .add_filter("PDF", &["pdf"])
        .blocking_pick_file();
    picked
        .map(|p| p.into_path())
        .transpose()
        .map_err(|e| CommandError {
            code: "io",
            message: e.to_string(),
        })
}

#[tauri::command]
pub async fn get_settings(dir: State<'_, ConfigDir>) -> Result<Settings, CommandError> {
    Ok(settings::load(&dir.0))
}

#[tauri::command]
pub async fn save_settings(
    dir: State<'_, ConfigDir>,
    settings: Settings,
) -> Result<(), CommandError> {
    settings::save(&dir.0, &settings).map_err(settings_error)
}

fn settings_error(e: SettingsError) -> CommandError {
    CommandError {
        code: match e {
            SettingsError::Invalid(_) => "invalid_settings",
            SettingsError::RemoteNotConfirmed(_) => "remote_not_confirmed",
            SettingsError::Io { .. } => "io",
        },
        message: e.to_string(),
    }
}

/// Settings' "Test connection": one tiny request with the saved provider (`test_provider`);
/// returns the job id. A remote endpoint must have been confirmed first.
#[tauri::command]
pub async fn test_connection(
    jobs: State<'_, crate::jobs::Supervisor>,
    config: State<'_, ConfigDir>,
) -> Result<String, CommandError> {
    let provider = settings::load(&config.0)
        .worker_provider()
        .map_err(settings_error)?;
    Ok(jobs.submit(
        "test_provider",
        serde_json::json!({ "provider": provider }),
        None,
    ))
}

/// Cancel a queued or running job; false if it is unknown or already finished.
#[tauri::command]
pub async fn cancel_job(
    jobs: State<'_, crate::jobs::Supervisor>,
    job_id: String,
) -> Result<bool, CommandError> {
    Ok(jobs.cancel(&job_id))
}

/// Parse the project's PDF in the worker (`parse_document`); returns the job id. While a parse
/// of this project is queued or running, returns that job. `parser` defaults to the setting.
#[tauri::command]
pub async fn start_parse(
    state: State<'_, AppState>,
    jobs: State<'_, crate::jobs::Supervisor>,
    config: State<'_, ConfigDir>,
    project_id: String,
    parser: Option<settings::Parser>,
) -> Result<String, CommandError> {
    let parser = parser.unwrap_or_else(|| settings::load(&config.0).parser);
    let (params, log) = lock(&state)?.parse_request(&project_id, parser)?;
    Ok(jobs.submit_unique(
        &format!("parse:{project_id}"),
        "parse_document",
        params,
        Some(log),
    ))
}

/// Dev only (P3-10): with `METHODGRAPH_REPLAY_DIR` set when the app starts, extraction answers
/// from that replay set instead of the saved provider, so the pipeline can be tried without a model.
pub const REPLAY_ENV: &str = "METHODGRAPH_REPLAY_DIR";

fn extraction_provider(config: &ConfigDir) -> Result<serde_json::Value, CommandError> {
    if let Some(dir) = std::env::var_os(REPLAY_ENV).filter(|d| !d.is_empty()) {
        return Ok(serde_json::json!({
            "kind": "replay", "base_url": "replay://", "model": "replay", "replay_dir": dir.to_string_lossy(),
        }));
    }
    settings::load(&config.0)
        .worker_provider()
        .map_err(settings_error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedExtraction {
    job_id: String,
    run_id: String,
}

/// Run the extraction pipeline on the project's document (`extract_graph`). Returns the job and
/// run ids; the candidate is promoted with `promote_candidate` once the job succeeds.
#[tauri::command]
pub async fn start_extraction(
    state: State<'_, AppState>,
    jobs: State<'_, crate::jobs::Supervisor>,
    config: State<'_, ConfigDir>,
    project_id: String,
) -> Result<StartedExtraction, CommandError> {
    let provider = extraction_provider(&config)?;
    let (params, log, run_id) = lock(&state)?.extraction_request(&project_id, provider)?;
    let job_id = jobs.submit("extract_graph", params, Some(log));
    Ok(StartedExtraction { job_id, run_id })
}

#[tauri::command]
pub async fn promote_candidate(
    state: State<'_, AppState>,
    project_id: String,
    run_id: String,
) -> Result<MergeReport, CommandError> {
    Ok(lock(&state)?.promote(&project_id, &run_id)?)
}

/// Write an export into the project's `exports/` folder; returns the file's path.
#[tauri::command]
pub async fn export_graph(
    state: State<'_, AppState>,
    project_id: String,
    format: Format,
    phase: Option<PhaseFilter>,
) -> Result<PathBuf, CommandError> {
    Ok(lock(&state)?.export(&project_id, format, phase.unwrap_or_default())?)
}

/// A run's `run.json`, for the extraction summary.
#[tauri::command]
pub async fn get_run(
    state: State<'_, AppState>,
    project_id: String,
    run_id: String,
) -> Result<serde_json::Value, CommandError> {
    Ok(lock(&state)?.run_info(&project_id, &run_id)?)
}
