// App commands are allow-listed: each one needs an entry here and `allow-<name>` in
// capabilities/default.json.
const COMMANDS: &[&str] = &[
    "list_projects",
    "create_project",
    "open_project",
    "apply_edits",
    "close_project",
    "read_pdf_bytes",
    "create_empty_graph",
    "remove_project",
    "reveal_project",
    "pick_pdf",
    "get_settings",
    "save_settings",
    "cancel_job",
    "start_parse",
    "test_connection",
    "start_extraction",
    "promote_candidate",
    "get_run",
];

fn main() {
    let attrs = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    if let Err(e) = tauri_build::try_build(attrs) {
        panic!("tauri build failed: {e:#}");
    }
}
