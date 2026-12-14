//! P3-10: extraction requests, promoting a candidate to the first graph, and run.json.

use std::fs;
use std::path::{Path, PathBuf};

use methodgraph_lib::commands::CommandError;
use methodgraph_lib::graph::revisions::{CURRENT_FILE, DOCUMENT_FILE, REVISIONS_DIR};
use methodgraph_lib::library::{Library, LibraryError};
use methodgraph_lib::project::ProjectStatus;
use serde_json::json;

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn code(e: LibraryError) -> &'static str {
    CommandError::from(e).code
}

/// A HyRe project with the fixture document in place of a parse.
fn hyre(data: &Path) -> (Library, String, PathBuf) {
    let lib = Library::open(data).unwrap();
    let p = lib
        .create(
            "HyRe",
            &repo().join("fixtures/papers/hyre-sample/paper.pdf"),
        )
        .unwrap();
    let dir = PathBuf::from(&p.path);
    fs::create_dir_all(dir.join("document")).unwrap();
    fs::copy(
        repo().join("fixtures/papers/hyre-sample/normalized-document.json"),
        dir.join(DOCUMENT_FILE),
    )
    .unwrap();
    (lib, p.id, dir)
}

fn put_candidate(dir: &Path, run_id: &str, fixture: &str) {
    let run = dir.join("extraction").join(run_id);
    fs::create_dir_all(&run).unwrap();
    fs::copy(repo().join(fixture), run.join("graph.candidate.json")).unwrap();
}

const PROVIDER: &str =
    r#"{"kind": "replay", "base_url": "replay://", "model": "replay", "replay_dir": "/r"}"#;

#[test]
fn extraction_request_needs_a_document_and_numbers_runs() {
    let data = tempfile::tempdir().unwrap();
    let lib = Library::open(data.path()).unwrap();
    let bare = lib
        .create(
            "No doc",
            &repo().join("fixtures/papers/hyre-sample/paper.pdf"),
        )
        .unwrap();
    let provider: serde_json::Value = serde_json::from_str(PROVIDER).unwrap();
    assert_eq!(
        code(
            lib.extraction_request(&bare.id, provider.clone())
                .unwrap_err()
        ),
        "no_document"
    );
    drop(lib);

    let data = tempfile::tempdir().unwrap();
    let (lib, id, dir) = hyre(data.path());
    let (params, log, run_id) = lib.extraction_request(&id, provider.clone()).unwrap();
    assert_eq!(run_id, "run-001");
    assert_eq!(log, dir.join("logs/worker.log"));
    assert_eq!(
        params,
        json!({
            "document_path": dir.join(DOCUMENT_FILE),
            "output_path": dir.join("extraction/run-001/graph.candidate.json"),
            "run_id": "run-001",
            "provider": provider,
            "cache_dir": dir.join("cache/llm"),
        })
    );
    // A cancelled run leaves its folder; the next run gets the next number.
    fs::create_dir_all(dir.join("extraction/run-001")).unwrap();
    fs::create_dir_all(dir.join("extraction/run-009")).unwrap();
    assert_eq!(
        lib.extraction_request(&id, provider.clone()).unwrap().2,
        "run-010"
    );

    put_candidate(
        &dir,
        "run-010",
        "fixtures/expected-graphs/hyre-sample.graph.json",
    );
    let mut lib = lib;
    lib.promote(&id, "run-010").unwrap();
    // Re-extraction: a project with a graph gets the next run too (promote merges, P4-05).
    assert_eq!(lib.extraction_request(&id, provider).unwrap().2, "run-011");
}

#[test]
fn promote_makes_the_candidate_revision_one() {
    let data = tempfile::tempdir().unwrap();
    let (mut lib, id, dir) = hyre(data.path());
    put_candidate(
        &dir,
        "run-001",
        "fixtures/expected-graphs/hyre-sample.graph.json",
    );
    let report = lib.promote(&id, "run-001").unwrap();
    let graph = lib.open_project(&id).unwrap().graph.unwrap();
    assert_eq!(
        report.added.len(),
        graph.nodes.len() + graph.edges.len(),
        "first time: everything is new"
    );
    assert!(report.kept.is_empty() && report.replaced.is_empty() && report.removed.is_empty());
    assert!(dir.join(CURRENT_FILE).is_file());
    let revisions: Vec<String> = fs::read_dir(dir.join(REVISIONS_DIR))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(revisions.len(), 1);
    assert!(revisions[0].starts_with("0001-"));
    assert_eq!(
        lib.open_project(&id).unwrap().project.status,
        ProjectStatus::Extracted
    );
    // Promoting again merges (re-extraction): the all-accepted fixture is kept as it is.
    let report = lib.promote(&id, "run-001").unwrap();
    assert_eq!(report, Default::default());
    let merged = lib.open_project(&id).unwrap().graph.unwrap();
    assert_eq!(merged.nodes, graph.nodes);
    assert!(
        dir.join(REVISIONS_DIR)
            .join("0002-re_extraction.json")
            .is_file()
    );
}

#[test]
fn an_invalid_candidate_is_refused() {
    let data = tempfile::tempdir().unwrap();
    let (mut lib, id, dir) = hyre(data.path());
    put_candidate(&dir, "run-001", "tests/fixtures/invalid/V004.graph.json");
    let err = lib.promote(&id, "run-001").unwrap_err();
    let e = CommandError::from(err);
    assert_eq!(e.code, "invalid_candidate");
    assert!(e.message.contains("V004"), "{}", e.message);
    assert!(!dir.join(CURRENT_FILE).exists());

    assert_eq!(
        code(lib.promote(&id, "run-002").unwrap_err()),
        "not_found",
        "no candidate"
    );
    assert_eq!(
        code(lib.promote(&id, "../../x").unwrap_err()),
        "not_found",
        "run ids are run-NNN only"
    );
}

#[test]
fn run_info_reads_run_json() {
    let data = tempfile::tempdir().unwrap();
    let (lib, id, dir) = hyre(data.path());
    fs::create_dir_all(dir.join("extraction/run-001")).unwrap();
    fs::write(
        dir.join("extraction/run-001/run.json"),
        r#"{"status": "completed", "calls": 7}"#,
    )
    .unwrap();
    assert_eq!(
        lib.run_info(&id, "run-001").unwrap(),
        json!({"status": "completed", "calls": 7})
    );
    assert_eq!(code(lib.run_info(&id, "run-002").unwrap_err()), "not_found");
}

/// The real worker on the hand-written HyRe replay set, slowed down so it can be cancelled:
/// cancel mid-run, run again (cache hits), promote. Needs the worker's venv (`uv sync`).
#[cfg(unix)]
#[test]
fn extract_cancel_resume_and_promote_with_the_real_worker() {
    use std::sync::mpsc::channel;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use methodgraph_lib::jobs::Supervisor;
    use methodgraph_lib::worker::{WorkerCommand, WorkerEvent};

    let worker = repo().join("workers/document-worker");
    let data = tempfile::tempdir().unwrap();
    let (mut lib, id, dir) = hyre(data.path());
    let (tx, rx) = channel::<WorkerEvent>();
    let tx = Mutex::new(tx);
    let jobs = Supervisor::new(
        WorkerCommand {
            program: worker.join(".venv/bin/python"),
            args: vec!["-m".into(), "methodgraph_worker".into()],
            cwd: Some(worker),
            env: [("METHODGRAPH_REPLAY_DELAY_S".to_string(), "0.3".to_string())].into(),
        },
        data.path().join("worker.log"),
        Arc::new(move |e: &WorkerEvent| tx.lock().unwrap().send(e.clone()).unwrap()),
    );
    let provider = json!({
        "kind": "replay", "base_url": "replay://", "model": "replay",
        "replay_dir": repo().join("tests/fixtures/replay/hyre-handwritten"),
    });
    let next = |job: &str| loop {
        let e = rx.recv_timeout(Duration::from_secs(60)).expect("event");
        if e.id() == job {
            return serde_json::to_value(&e).unwrap();
        }
    };

    // First run: cancel once a few node batches are done.
    let (params, log, first) = lib.extraction_request(&id, provider.clone()).unwrap();
    let job = jobs.submit("extract_graph", params, Some(log));
    loop {
        let e = next(&job);
        assert_eq!(e["kind"], "progress", "{e}");
        if e["stage"] == "extract_nodes" && e["current"].as_u64() >= Some(2) {
            break;
        }
    }
    assert!(jobs.cancel(&job));
    let end = loop {
        let e = next(&job);
        if e["kind"] != "progress" {
            break e;
        }
    };
    assert_eq!(end["code"], "cancelled", "{end}");
    let run: serde_json::Value = serde_json::from_slice(
        &fs::read(dir.join("extraction").join(&first).join("run.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(run["status"], "cancelled");

    // Second run: the answers saved before the cancel come from the cache.
    let provider_again = provider.clone();
    let (params, log, second) = lib.extraction_request(&id, provider).unwrap();
    assert_eq!((first.as_str(), second.as_str()), ("run-001", "run-002"));
    let job = jobs.submit("extract_graph", params, Some(log));
    let result = loop {
        let e = next(&job);
        if e["kind"] != "progress" {
            break e;
        }
    };
    assert_eq!(result["kind"], "result", "{result}");
    let hits = result["result"]["cache_hits"].as_u64().unwrap();
    assert!(hits >= 2, "{result}");
    assert_eq!(
        result["result"]["calls"], 8,
        "5 node batches, stages, edges, checklist"
    );

    let report = lib.promote(&id, &second).unwrap();
    assert!(!report.added.is_empty());
    let graph = lib.open_project(&id).unwrap().graph.unwrap();
    assert!(graph.nodes.iter().any(|n| n.id == "stage_training"));
    // E9: the full checklist, accepted by the Rust validator (V011) at promotion.
    assert_eq!(graph.reproducibility.len(), 19);
    assert_eq!(graph.revision.extraction_run_id.as_deref(), Some("run-002"));

    // Re-extraction (P4-05): edit a node, run again (all cached), promote → merge.
    let edited = graph.nodes[1].id.clone();
    let ops: Vec<methodgraph_lib::graph::edit::EditOp> = serde_json::from_value(json!([
        {"op": "update_node", "id": edited, "patch": {"name": "Renamed by the user"}}
    ]))
    .unwrap();
    lib.apply_edits(&id, &ops).unwrap();
    let before = lib.open_project(&id).unwrap().graph.unwrap();
    let (params, log, third) = lib.extraction_request(&id, provider_again).unwrap();
    let job = jobs.submit("extract_graph", params, Some(log));
    let result = loop {
        let e = next(&job);
        if e["kind"] != "progress" {
            break e;
        }
    };
    assert_eq!(result["kind"], "result", "{result}");
    let report = lib.promote(&id, &third).unwrap();
    let after = lib.open_project(&id).unwrap().graph.unwrap();
    let node = |g: &methodgraph_lib::graph::types::Graph| {
        serde_json::to_vec(g.nodes.iter().find(|n| n.id == edited).unwrap()).unwrap()
    };
    assert_eq!(
        node(&after),
        node(&before),
        "the edited node survives byte for byte"
    );
    assert_eq!(report.kept, std::slice::from_ref(&edited));
    assert!(report.added.is_empty() && report.removed.is_empty());
    assert_eq!(
        report.replaced.len(),
        after.nodes.len() + after.edges.len() - 1,
        "everything else was unreviewed and is replaced"
    );
    assert_eq!(after.revision.merge_report.as_ref(), Some(&report));
    jobs.shutdown(Duration::from_secs(2));
}
