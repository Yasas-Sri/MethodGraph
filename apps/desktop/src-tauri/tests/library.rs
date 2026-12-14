//! P1-03 acceptance (Rust side): create → open → apply edit → close → reopen, through the same
//! `Library` the Tauri commands call; plus the `{code, message}` error mapping.

use std::fs;
use std::path::{Path, PathBuf};

use methodgraph_lib::commands::CommandError;
use methodgraph_lib::graph::edit::EditOp;
use methodgraph_lib::graph::revisions::{CURRENT_FILE, DOCUMENT_FILE, REVISIONS_DIR};
use methodgraph_lib::library::{INDEX_FILE, Library, LibraryError};
use methodgraph_lib::project::ProjectStatus;
use serde_json::json;

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn edit(name: &str) -> Vec<EditOp> {
    serde_json::from_value(
        json!([{"op": "update_node", "id": "comp_bm25", "patch": {"name": name}}]),
    )
    .unwrap()
}

fn code(e: LibraryError) -> &'static str {
    CommandError::from(e).code
}

#[test]
fn create_open_edit_close_reopen_round_trip() {
    let data = tempfile::tempdir().unwrap();
    let pdf = repo().join("fixtures/papers/hyre-sample/paper.pdf");

    let id = {
        let mut lib = Library::open(data.path()).unwrap();
        let p = lib.create("HyRe", &pdf).unwrap();
        assert_eq!(lib.pdf_bytes(&p.id).unwrap(), fs::read(&pdf).unwrap());
        assert_eq!(
            code(lib.apply_edits(&p.id, &edit("x")).unwrap_err()),
            "no_graph"
        );

        // Parsing and extraction don't exist yet (P1-07+): drop the fixture outputs in place.
        let dir = PathBuf::from(&p.path);
        for (from, to) in [
            (
                "fixtures/papers/hyre-sample/normalized-document.json",
                DOCUMENT_FILE,
            ),
            (
                "fixtures/expected-graphs/hyre-sample.graph.json",
                CURRENT_FILE,
            ),
        ] {
            fs::create_dir_all(dir.join(to).parent().unwrap()).unwrap();
            fs::copy(repo().join(from), dir.join(to)).unwrap();
        }

        let opened = lib.open_project(&p.id).unwrap();
        assert_eq!(opened.project.status, ProjectStatus::Extracted);
        let (graph, _warnings) = lib.apply_edits(&p.id, &edit("BM25 edited")).unwrap();
        assert!(graph.nodes.iter().any(|n| n.name == "BM25 edited"));
        lib.close(&p.id).unwrap();
        let revisions = fs::read_dir(dir.join(REVISIONS_DIR)).unwrap().count();
        assert_eq!(revisions, 2, "fixture revision + the edit");
        p.id
    };

    // A new session (app restart) sees the edit.
    let lib = Library::open(data.path()).unwrap();
    let reopened = lib.open_project(&id).unwrap();
    let node = reopened
        .graph
        .unwrap()
        .nodes
        .into_iter()
        .find(|n| n.id == "comp_bm25")
        .unwrap();
    assert_eq!(node.name, "BM25 edited");
    assert_eq!(serde_json::to_value(node.review_status).unwrap(), "edited");
}

#[test]
fn missing_index_is_rebuilt_on_startup() {
    let data = tempfile::tempdir().unwrap();
    let pdf = repo().join("fixtures/papers/hyre-sample/paper.pdf");
    let id = Library::open(data.path())
        .unwrap()
        .create("HyRe", &pdf)
        .unwrap()
        .id;
    fs::remove_file(data.path().join(INDEX_FILE)).unwrap();
    let lib = Library::open(data.path()).unwrap();
    assert_eq!(lib.list().unwrap()[0].id, id);
}

#[test]
fn errors_map_to_codes() {
    let data = tempfile::tempdir().unwrap();
    let mut lib = Library::open(data.path()).unwrap();
    let not_pdf = data.path().join("x.pdf");
    fs::write(&not_pdf, b"nope").unwrap();
    assert_eq!(code(lib.create("x", &not_pdf).unwrap_err()), "not_pdf");
    let pdf = repo().join("fixtures/papers/hyre-sample/paper.pdf");
    let p = lib.create("HyRe", &pdf).unwrap();
    assert_eq!(code(lib.create("again", &pdf).unwrap_err()), "duplicate");
    assert_eq!(code(lib.open_project("p_nope").unwrap_err()), "not_found");

    let dir = PathBuf::from(&p.path);
    fs::create_dir_all(dir.join("graph")).unwrap();
    fs::copy(
        repo().join("fixtures/expected-graphs/hyre-sample.graph.json"),
        dir.join(CURRENT_FILE),
    )
    .unwrap();
    let bad: Vec<EditOp> = serde_json::from_value(
        json!([{"op": "update_edge", "id": "e_01", "patch": {"target": "nowhere"}}]),
    )
    .unwrap();
    assert_eq!(
        code(lib.apply_edits(&p.id, &bad).unwrap_err()),
        "invalid_edit"
    );
    let missing: Vec<EditOp> =
        serde_json::from_value(json!([{"op": "delete_node", "id": "nope"}])).unwrap();
    assert_eq!(
        code(lib.apply_edits(&p.id, &missing).unwrap_err()),
        "bad_edit"
    );
}

#[test]
fn build_manually_creates_revision_1_without_a_document() {
    let data = tempfile::tempdir().unwrap();
    let pdf = repo().join("fixtures/papers/hyre-sample/paper.pdf");
    let mut lib = Library::open(data.path()).unwrap();
    let p = lib.create("HyRe", &pdf).unwrap();
    let suffix = p.id.trim_start_matches("p_");

    let g = lib.create_empty_graph(&p.id).unwrap();
    assert!(g.nodes.is_empty() && g.edges.is_empty());
    assert_eq!(g.revision.number, 1);
    assert_eq!(
        serde_json::to_value(g.revision.reason).unwrap(),
        "manual_creation"
    );
    assert_eq!(g.paper.title, "HyRe");
    assert_eq!(g.paper.paper_id, format!("paper_{suffix}"));
    assert_eq!(g.paper.document_id, format!("doc_{suffix}"));
    assert_eq!(g.paper.source_sha256.len(), 64);
    let revisions: Vec<_> = fs::read_dir(PathBuf::from(&p.path).join(REVISIONS_DIR))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(revisions, ["0001-manual_creation.json"]);

    // The graph is usable and survives reopening; a second "Build manually" is refused.
    let reopened = lib.open_project(&p.id).unwrap();
    assert_eq!(reopened.graph.unwrap(), g);
    assert_eq!(
        code(lib.create_empty_graph(&p.id).unwrap_err()),
        "has_graph"
    );
}

#[test]
fn build_manually_uses_the_parsed_document_when_there_is_one() {
    let data = tempfile::tempdir().unwrap();
    let mut lib = Library::open(data.path()).unwrap();
    let p = lib
        .create("x", &repo().join("fixtures/papers/hyre-sample/paper.pdf"))
        .unwrap();
    let dir = PathBuf::from(&p.path);
    fs::create_dir_all(dir.join("document")).unwrap();
    fs::copy(
        repo().join("fixtures/papers/hyre-sample/normalized-document.json"),
        dir.join(DOCUMENT_FILE),
    )
    .unwrap();

    let g = lib.create_empty_graph(&p.id).unwrap();
    assert_eq!(g.paper.document_id, "doc_hyre_sample");
    assert!(g.paper.title.starts_with("HyRe:"));
    assert_eq!(g.paper.authors, ["Ada Example", "Ben Sample"]);
    assert_eq!(
        lib.list().unwrap()[0].authors,
        ["Ada Example", "Ben Sample"]
    );
}

#[test]
fn remove_keeps_files_unless_asked() {
    let data = tempfile::tempdir().unwrap();
    let mut lib = Library::open(data.path()).unwrap();
    let pdf = repo().join("fixtures/papers/hyre-sample/paper.pdf");

    let p = lib.create("HyRe", &pdf).unwrap();
    lib.remove(&p.id, false).unwrap();
    assert!(lib.list().unwrap().is_empty());
    assert!(
        PathBuf::from(&p.path).join("paper.pdf").is_file(),
        "files kept"
    );
    fs::remove_dir_all(&p.path).unwrap();

    let p = lib.create("HyRe", &pdf).unwrap();
    lib.remove(&p.id, true).unwrap();
    assert!(lib.list().unwrap().is_empty());
    assert!(!PathBuf::from(&p.path).exists(), "files deleted");
    assert_eq!(code(lib.remove(&p.id, true).unwrap_err()), "not_found");
}

#[test]
fn export_writes_into_the_project_exports_folder() {
    use methodgraph_lib::export::{Format, PhaseFilter};
    let data = tempfile::tempdir().unwrap();
    let pdf = repo().join("fixtures/papers/hyre-sample/paper.pdf");
    let mut lib = Library::open(data.path()).unwrap();
    let p = lib.create("HyRe", &pdf).unwrap();
    assert_eq!(
        code(
            lib.export(&p.id, Format::Json, PhaseFilter::All)
                .unwrap_err()
        ),
        "no_graph"
    );

    lib.create_empty_graph(&p.id).unwrap();
    for (format, name) in [
        (Format::Json, "graph.json"),
        (Format::Mermaid, "graph.mmd"),
        (Format::Dot, "graph.dot"),
    ] {
        let path = lib.export(&p.id, format, PhaseFilter::Training).unwrap();
        assert_eq!(path, PathBuf::from(&p.path).join("exports").join(name));
        assert!(!fs::read_to_string(&path).unwrap().is_empty());
    }
}
