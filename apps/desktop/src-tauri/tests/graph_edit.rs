//! P1-02 acceptance: each op kind, rejection on V-errors (graph unchanged on disk), review_status
//! transitions, revision numbering, crash safety.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use methodgraph_lib::document::Document;
use methodgraph_lib::graph::edit::{EditError, EditOp, apply_and_validate, apply_ops};
use methodgraph_lib::graph::revisions::{
    CURRENT_FILE, DOCUMENT_FILE, GraphStore, REVISIONS_DIR, StoreError,
};
use methodgraph_lib::graph::types::{Graph, Provenance, ReviewStatus, RevisionReason};
use methodgraph_lib::graph::validate::validate;
use serde_json::{Value, json};

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn fixture() -> Graph {
    serde_json::from_slice(
        &fs::read(repo().join("fixtures/expected-graphs/hyre-sample.graph.json")).unwrap(),
    )
    .unwrap()
}

/// A project folder holding the HyRe document and graph.
fn project() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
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
        fs::create_dir_all(tmp.path().join(to).parent().unwrap()).unwrap();
        fs::copy(repo().join(from), tmp.path().join(to)).unwrap();
    }
    tmp
}

fn ops(v: Value) -> Vec<EditOp> {
    serde_json::from_value(v).unwrap()
}

/// A new node: an existing one under another id (provenance gets forced to user_added).
fn new_node(g: &Graph, id: &str) -> Value {
    let mut n = serde_json::to_value(&g.nodes[5]).unwrap();
    n["id"] = json!(id);
    n["evidence_ids"] = json!([]);
    n["attributes"] = json!([]);
    n
}

fn node<'g>(g: &'g Graph, id: &str) -> &'g methodgraph_lib::graph::types::Node {
    g.nodes.iter().find(|n| n.id == id).unwrap()
}

fn revision_files(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir.join(REVISIONS_DIR))
        .map(|d| {
            d.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

#[test]
fn each_op_kind_applies() {
    let g = fixture();
    let n0 = g.nodes.len();
    let e0 = g.edges.len();

    let g2 = apply_ops(
        &g,
        &ops(json!([{"op": "add_node", "node": new_node(&g, "comp_user")}])),
    )
    .unwrap();
    assert_eq!(g2.nodes.len(), n0 + 1);
    assert_eq!(node(&g2, "comp_user").provenance, Provenance::UserAdded);

    let g2 = apply_ops(
        &g,
        &ops(json!([{"op": "update_node", "id": "comp_bm25", "patch": {"name": "BM25 (k1=0.9)"}}])),
    )
    .unwrap();
    assert_eq!(node(&g2, "comp_bm25").name, "BM25 (k1=0.9)");

    let incident = g
        .edges
        .iter()
        .filter(|e| e.source == "comp_bm25" || e.target == "comp_bm25")
        .count();
    assert!(incident > 0);
    let g2 = apply_ops(&g, &ops(json!([{"op": "delete_node", "id": "comp_bm25"}]))).unwrap();
    assert_eq!(g2.nodes.len(), n0 - 1);
    assert_eq!(g2.edges.len(), e0 - incident, "incident edges go too");

    let mut edge = serde_json::to_value(&g.edges[0]).unwrap();
    edge["id"] = json!("e_user");
    let g2 = apply_ops(&g, &ops(json!([{"op": "add_edge", "edge": edge}]))).unwrap();
    assert_eq!(g2.edges.last().unwrap().provenance, Provenance::UserAdded);

    let g2 = apply_ops(
        &g,
        &ops(json!([{"op": "update_edge", "id": "e_01", "patch": {"label": "passages"}}])),
    )
    .unwrap();
    assert_eq!(g2.edges[0].label, "passages");

    let g2 = apply_ops(&g, &ops(json!([{"op": "delete_edge", "id": "e_01"}]))).unwrap();
    assert!(!g2.edges.iter().any(|e| e.id == "e_01"));

    let g2 = apply_ops(&g, &ops(json!([{"op": "set_review_status", "ids": ["comp_bm25", "e_01"], "status": "rejected"}]))).unwrap();
    assert_eq!(node(&g2, "comp_bm25").review_status, ReviewStatus::Rejected);
    assert_eq!(g2.edges[0].review_status, ReviewStatus::Rejected);

    let mut ev = serde_json::to_value(&g.evidence[0]).unwrap();
    ev["id"] = json!("ev_user");
    let g2 = apply_ops(
        &g,
        &ops(json!([{"op": "attach_evidence", "target_id": "comp_bm25", "evidence": ev}])),
    )
    .unwrap();
    assert!(
        node(&g2, "comp_bm25")
            .evidence_ids
            .contains(&"ev_user".to_string())
    );
    assert_eq!(g2.evidence.len(), g.evidence.len() + 1);

    let g2 = apply_ops(&g, &ops(json!([{"op": "set_layout", "positions": {"comp_bm25": {"x": 1.5, "y": 2}}, "collapsed": ["stage_rerank"]}]))).unwrap();
    let layout = g2.layout.unwrap();
    assert_eq!(layout.positions["comp_bm25"].x, 1.5);
    assert_eq!(layout.collapsed, vec!["stage_rerank"]);
}

#[test]
fn a_failing_op_rejects_the_whole_batch() {
    let g = fixture();
    let err = apply_ops(
        &g,
        &ops(json!([
            {"op": "delete_edge", "id": "e_01"},
            {"op": "delete_edge", "id": "e_missing"}
        ])),
    )
    .unwrap_err();
    assert!(matches!(err, EditError::NotFound { .. }));
    assert!(matches!(
        apply_ops(
            &g,
            &ops(json!([{"op": "update_node", "id": "comp_bm25", "patch": {"id": "x"}}]))
        ),
        Err(EditError::BadPatch { .. })
    ));
    assert!(matches!(
        apply_ops(
            &g,
            &ops(json!([{"op": "update_node", "id": "comp_bm25", "patch": {"type": "spaceship"}}]))
        ),
        Err(EditError::BadPatch { .. })
    ));
}

#[test]
fn v_errors_reject_the_batch_and_leave_the_file_unchanged() {
    let tmp = project();
    let before = fs::read(tmp.path().join(CURRENT_FILE)).unwrap();
    let mut store = GraphStore::open(tmp.path()).unwrap().unwrap();
    let in_memory = store.graph().clone();

    for bad in [
        // V004: edge to a node that doesn't exist.
        json!([{"op": "update_edge", "id": "e_01", "patch": {"target": "nowhere"}}]),
        // V005 self-loop, after a valid first op in the same batch.
        json!([{"op": "update_node", "id": "comp_bm25", "patch": {"name": "ok"}},
               {"op": "update_edge", "id": "e_01", "patch": {"target": "dataset_wikipedia"}}]),
        // V009: explicit edge with no verified evidence.
        json!([{"op": "update_edge", "id": "e_01", "patch": {"evidence_ids": []}}]),
    ] {
        match store.apply(&ops(bad)) {
            Err(StoreError::Edit(EditError::Invalid(issues))) => assert!(!issues.is_empty()),
            other => panic!("expected Invalid, got {other:?}"),
        }
    }
    assert_eq!(fs::read(tmp.path().join(CURRENT_FILE)).unwrap(), before);
    assert_eq!(store.graph(), &in_memory);
}

#[test]
fn review_status_transitions() {
    let g = fixture();
    assert_eq!(node(&g, "comp_bm25").review_status, ReviewStatus::Accepted);
    let edit = |patch: Value| {
        let g2 = apply_ops(
            &g,
            &ops(json!([{"op": "update_node", "id": "comp_bm25", "patch": patch}])),
        )
        .unwrap();
        node(&g2, "comp_bm25").review_status
    };
    assert_eq!(
        edit(json!({"name": "changed"})),
        ReviewStatus::Edited,
        "content change → edited"
    );
    let same = node(&g, "comp_bm25").name.clone();
    assert_eq!(
        edit(json!({"name": same})),
        ReviewStatus::Accepted,
        "no-op patch keeps status"
    );
    assert_eq!(
        edit(json!({"name": "x", "review_status": "accepted"})),
        ReviewStatus::Accepted,
        "patch may set it"
    );

    let g2 = apply_ops(
        &g,
        &ops(json!([{"op": "set_review_status", "ids": ["comp_bm25"], "status": "unreviewed"}])),
    )
    .unwrap();
    assert_eq!(
        node(&g2, "comp_bm25").review_status,
        ReviewStatus::Unreviewed
    );
    // A user-added node keeps user_added provenance through edits.
    let g3 = apply_ops(
        &g,
        &ops(
            json!([{"op": "add_node", "node": new_node(&g, "comp_user")},
                    {"op": "update_node", "id": "comp_user", "patch": {"name": "Mine"}}]),
        ),
    )
    .unwrap();
    assert_eq!(node(&g3, "comp_user").provenance, Provenance::UserAdded);
    assert_eq!(node(&g3, "comp_user").review_status, ReviewStatus::Edited);
}

#[test]
fn revision_numbering_and_coalescing() {
    let tmp = project();
    let dir = tmp.path();
    let edit = |label: &str| {
        ops(json!([{"op": "update_node", "id": "comp_bm25", "patch": {"name": label}}]))
    };

    // Opening writes the fixture's revision 1 as a file.
    let mut store = GraphStore::open(dir)
        .unwrap()
        .unwrap()
        .with_interval(Duration::ZERO);
    assert_eq!(revision_files(dir), ["0001-manual_creation.json"]);

    store.apply(&edit("a")).unwrap();
    store.apply(&edit("b")).unwrap();
    assert_eq!(
        revision_files(dir),
        [
            "0001-manual_creation.json",
            "0002-user_edit.json",
            "0003-user_edit.json"
        ]
    );
    let rev = &store.graph().revision;
    assert_eq!(
        (rev.number, rev.reason, rev.parent_revision),
        (3, RevisionReason::UserEdit, Some(2))
    );

    // Coalesced: edits within the interval share one pending revision, written on flush.
    let mut store = store.with_interval(Duration::from_secs(3600));
    store.apply(&edit("c")).unwrap();
    assert_eq!(store.graph().revision.number, 4);
    store.apply(&edit("d")).unwrap();
    assert_eq!(store.graph().revision.number, 4);
    assert_eq!(
        revision_files(dir).len(),
        3,
        "pending revision not on disk yet"
    );
    let on_disk: Graph =
        serde_json::from_slice(&fs::read(dir.join(CURRENT_FILE)).unwrap()).unwrap();
    assert_eq!(
        node(&on_disk, "comp_bm25").name,
        "d",
        "current.json is written on every apply"
    );
    store.flush().unwrap();
    assert_eq!(revision_files(dir).last().unwrap(), "0004-user_edit.json");

    // Pending revision lost to a crash (no flush) is recovered on the next open.
    store.apply(&edit("e")).unwrap();
    drop(store);
    let store = GraphStore::open(dir).unwrap().unwrap();
    assert_eq!(revision_files(dir).last().unwrap(), "0005-user_edit.json");
    assert_eq!(node(store.graph(), "comp_bm25").name, "e");
}

#[test]
fn empty_graph_starts_as_manual_creation() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(GraphStore::open(tmp.path()).unwrap().is_none());
    let paper = fixture().paper;
    let store = GraphStore::create_empty(tmp.path(), paper).unwrap();
    let g = store.graph();
    assert!(g.nodes.is_empty() && g.edges.is_empty());
    assert_eq!(g.revision.reason, RevisionReason::ManualCreation);
    assert!(
        g.reproducibility
            .iter()
            .all(|r| serde_json::to_value(r.status).unwrap() == "not_found")
    );
    assert_eq!(revision_files(tmp.path()), ["0001-manual_creation.json"]);
    let reopened = GraphStore::open(tmp.path()).unwrap().unwrap();
    assert_eq!(reopened.graph(), g);
}

#[cfg(unix)]
#[test]
fn failed_write_leaves_previous_current_json_intact() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = project();
    let graph_dir = tmp.path().join("graph");
    let mut store = GraphStore::open(tmp.path()).unwrap().unwrap();
    let before = fs::read(tmp.path().join(CURRENT_FILE)).unwrap();
    let in_memory = store.graph().clone();

    // A crash after writing the temp file but before the rename leaves a stray temp file.
    fs::write(graph_dir.join(".current.json.tmp-1-0"), b"{ partial").unwrap();
    // Make the directory read-only so the next temp file can't be created.
    fs::set_permissions(&graph_dir, fs::Permissions::from_mode(0o555)).unwrap();
    let result = store.apply(&ops(
        json!([{"op": "update_node", "id": "comp_bm25", "patch": {"name": "lost"}}]),
    ));
    fs::set_permissions(&graph_dir, fs::Permissions::from_mode(0o755)).unwrap();

    assert!(
        matches!(result, Err(StoreError::Io { .. })),
        "got {result:?}"
    );
    assert_eq!(fs::read(tmp.path().join(CURRENT_FILE)).unwrap(), before);
    assert_eq!(store.graph(), &in_memory, "memory matches disk");
    let reopened = GraphStore::open(tmp.path()).unwrap().unwrap();
    assert_eq!(reopened.graph(), &in_memory);
}

/// P4-01: the UI's undo sends inverse ops (`invertEditOps` in editOps.ts) in exactly this shape;
/// applied after the forward ops they must give back the original graph, list order included.
#[test]
fn inverse_ops_from_the_ui_restore_the_graph() {
    let g = fixture();
    let at = g
        .nodes
        .iter()
        .position(|n| n.id == "algo_score_fusion")
        .unwrap();
    let fused = serde_json::to_value(node(&g, "algo_score_fusion")).unwrap();
    let restore = |kind: &str, item: &Value| {
        json!({"op": format!("update_{kind}"), "id": item["id"], "patch": {
            "provenance": item["provenance"],
            "extraction_run_id": item["extraction_run_id"],
            "review_status": item["review_status"],
        }})
    };
    let mut undo = vec![
        json!({"op": "update_node", "id": "comp_bm25", "patch": {
            "user_note": null, "review_status": node(&g, "comp_bm25").review_status,
        }}),
        json!({"op": "update_node", "id": "comp_bm25", "patch": {
            "evidence_ids": node(&g, "comp_bm25").evidence_ids,
            "review_status": node(&g, "comp_bm25").review_status,
        }}),
        json!({"op": "delete_evidence", "id": "ev_new"}),
        json!({"op": "add_node", "node": fused, "at": at}),
        restore("node", &fused),
    ];
    for (i, e) in g.edges.iter().enumerate() {
        if e.source == "algo_score_fusion" || e.target == "algo_score_fusion" {
            let e = serde_json::to_value(e).unwrap();
            undo.push(json!({"op": "add_edge", "edge": e, "at": i}));
            undo.push(restore("edge", &e));
        }
    }
    let mut evidence = serde_json::to_value(&g.evidence[0]).unwrap();
    evidence["id"] = json!("ev_new");
    let forward = ops(json!([
        {"op": "delete_node", "id": "algo_score_fusion"},
        {"op": "attach_evidence", "target_id": "comp_bm25", "evidence": evidence},
        {"op": "update_node", "id": "comp_bm25", "patch": {"user_note": "checked"}},
    ]));
    let edited = apply_ops(&g, &forward).unwrap();
    assert_ne!(
        serde_json::to_value(&edited).unwrap(),
        serde_json::to_value(&g).unwrap()
    );
    // `undo` is already in reverse order: note, evidence, then the node and its edges.
    let back = apply_ops(&edited, &ops(Value::Array(undo))).unwrap();
    assert_eq!(
        serde_json::to_value(&back).unwrap(),
        serde_json::to_value(&g).unwrap()
    );
    let missing = apply_ops(
        &g,
        &ops(json!([{"op": "delete_evidence", "id": "ev_nope"}])),
    );
    assert!(matches!(missing, Err(EditError::NotFound { .. })));
}

/// P4-02: dropping a stage into its own child is rejected with the V007 message.
#[test]
fn a_parent_cycle_is_rejected_with_v007() {
    let g = fixture();
    let err = apply_and_validate(
        &g,
        &ops(json!([{"op": "update_node", "id": "stage_eval", "patch": {"parent_id": "metric_recall"}}])),
        None,
    )
    .unwrap_err();
    assert!(matches!(&err, EditError::Invalid(issues) if issues.iter().all(|i| i.code == "V007")));
    assert!(
        err.to_string()
            .starts_with("edit rejected: V007 parent cycle through"),
        "{err}"
    );
}

#[test]
fn manual_evidence_from_a_pdf_selection_is_valid_and_supports_an_explicit_item() {
    // The shape the UI's "Attach to…" sends: no block (selection outside every block), no offsets.
    let g = fixture();
    let evidence = json!({
        "id": "ev_90", "kind": "manual", "block_id": null, "quote": "we use BM25",
        "page": 1, "section": null, "char_start": null, "char_end": null,
        "bbox": {"page": 1, "x0": 78.0, "y0": 490.0, "x1": 300.0, "y1": 502.0},
        "verification": "manual"
    });
    let doc: Document = serde_json::from_slice(
        &fs::read(repo().join("fixtures/papers/hyre-sample/normalized-document.json")).unwrap(),
    )
    .unwrap();
    // Without its quote BM25 (explicit) breaks V009; the manual evidence must fix that.
    let (g2, _) = apply_and_validate(
        &g,
        &ops(json!([
            {"op": "update_node", "id": "comp_bm25", "patch": {"evidence_ids": []}},
            {"op": "attach_evidence", "target_id": "comp_bm25", "evidence": evidence},
        ])),
        Some(&doc),
    )
    .unwrap();
    assert_eq!(
        node(&g2, "comp_bm25").evidence_ids,
        vec!["ev_90".to_string()]
    );
    assert!(validate(&g2, Some(&doc)).errors.is_empty());
}
