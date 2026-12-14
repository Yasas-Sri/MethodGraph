pub mod commands;
pub mod document;
pub mod export;
pub mod fs_util;
pub mod graph;
pub mod jobs;
pub mod library;
pub mod project;
pub mod settings;
pub mod storage;
pub mod worker;

use std::sync::Mutex;

use std::sync::Arc;
use std::time::Duration;

use tauri::{Emitter, Manager, RunEvent};

use commands::{AppState, ConfigDir};
use jobs::Supervisor;
use library::Library;
use worker::{WorkerCommand, WorkerEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() -> tauri::Result<()> {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let library = Library::open(&app.path().app_data_dir()?)?;
            app.manage::<AppState>(Mutex::new(library));
            app.manage(ConfigDir(app.path().app_config_dir()?));
            // Worker events reach the UI as `job-event` (Backend.onJobEvent). The worker is
            // the repo's, through uv, until the release sidecar exists (P6-04).
            let handle = app.handle().clone();
            let sink = Arc::new(move |e: &WorkerEvent| {
                if let Err(err) = handle.emit("job-event", e) {
                    tracing::warn!("could not emit job event: {err}");
                }
            });
            let app_log = app.path().app_data_dir()?.join("logs/worker.log");
            app.manage(Supervisor::new(WorkerCommand::dev(), app_log, sink));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_projects,
            commands::create_project,
            commands::open_project,
            commands::apply_edits,
            commands::close_project,
            commands::read_pdf_bytes,
            commands::create_empty_graph,
            commands::remove_project,
            commands::reveal_project,
            commands::pick_pdf,
            commands::get_settings,
            commands::save_settings,
            commands::cancel_job,
            commands::start_parse,
            commands::test_connection,
            commands::start_extraction,
            commands::promote_candidate,
            commands::get_run,
            commands::export_graph,
        ])
        .build(tauri::generate_context!())?;
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app.try_state::<AppState>()
                && let Ok(mut library) = state.lock()
            {
                library.close_all();
            }
            if let Some(jobs) = app.try_state::<Supervisor>() {
                jobs.shutdown(Duration::from_secs(2));
            }
        }
    });
    Ok(())
}
