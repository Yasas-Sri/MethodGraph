//! Re-extraction merge (extraction-pipeline.md §8): one test per row of the merge table, plus the
//! parts the table leaves implicit (ids, evidence, checklist, a kept item never dangles).

use std::fs;
use std::path::PathBuf;

use methodgraph_lib::document::Document;
use methodgraph_lib::graph::merge::merge;
use methodgraph_lib::graph::types::{Graph, MergeReport, ReproKey, ReproStatus, RevisionReason};
use methodgraph_lib::graph::validate::validate;
use serde_json::{Value, json};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn read(path: &str) -> Value {
    serde_json::from_slice(&fs::read(repo().join(path)).unwrap()).unwrap()
}

fn fixture() -> Value {
    read("fixtures/expected-graphs/hyre-sample.graph.json")
}

fn item<'a>(g: &'a mut Value, list: &str, id: &str) -> &'a mut Value {
    g[list]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|x| x["id"] == id)
        .unwrap_or_else(|| panic!("{id}"))
}

fn drop_ids(g: &mut Value, list: &str, ids: &[&str]) {
    g[list]
        .as_array_mut()
        .unwrap()
        .retain(|x| !ids.contains(&x["id"].as_str().unwrap()));
}

/// The graph the user has: HyRe with one item in each review state the table distinguishes.
fn current() -> Value {
    let mut g = fixture();
    let d = item(&mut g, "nodes", "comp_dense_encoder");
    d["review_status"] = "edited".into();
    d["description"] = "The user's own description.".into();
    item(&mut g, "nodes", "comp_faiss_index")["review_status"] = "unreviewed".into();
    item(&mut g, "nodes", "comp_score_norm")["review_status"] = "unreviewed".into();
    item(&mut g, "nodes", "algo_hard_negatives")["review_status"] = "unreviewed".into();
    item(&mut g, "nodes", "model_reranker")["review_status"] = "rejected".into();
    for e in ["e_05", "e_06", "e_07", "e_12"] {
        item(&mut g, "edges", e)["review_status"] = "unreviewed".into();
    }
    // Added by hand, and still unreviewed: provenance alone protects it.
    let mut user = item(&mut g, "nodes", "comp_bm25").clone();
    user["id"] = "comp_user".into();
    user["name"] = "User's cache".into();
    user["provenance"] = "user_added".into();
    user["review_status"] = "unreviewed".into();
    user["parent_id"] = Value::Null;
    user["evidence_ids"] = json!([]);
    user["attributes"] = json!([]);
    user["notation"] = json!([]);
    g["nodes"].as_array_mut().unwrap().push(user);
    g
}

/// The new run: everything unreviewed, some items changed, dropped or new.
fn candidate() -> Value {
    let mut g = fixture();
    for list in ["nodes", "edges"] {
        for x in g[list].as_array_mut().unwrap() {
            x["review_status"] = "unreviewed".into();
            x["extraction_run_id"] = "run-002".into();
        }
    }
    g["revision"]["extraction_run_id"] = "run-002".into();
    item(&mut g, "nodes", "comp_dense_encoder")["description"] = "New run's description.".into();
    item(&mut g, "nodes", "model_reranker")["description"] = "New run's reranker.".into();
    item(&mut g, "nodes", "comp_faiss_index")["description"] = "New run's FAISS.".into();
    item(&mut g, "edges", "e_04")["label"] = "vectors (new run)".into();
    item(&mut g, "edges", "e_12")["label"] = "top 100 (new run)".into();
    // Same id as the user's ev_05, different quote: must not overwrite it.
    let ev = item(&mut g, "evidence", "ev_05");
    *ev = json!({"id": "ev_05", "kind": "manual", "block_id": null, "quote": "FAISS (new run)",
        "page": 1, "section": null, "char_start": null, "char_end": null, "bbox": null,
        "verification": "manual"});
    // Dropped by the new run: score normalization and hard negatives, with their edges.
    drop_ids(&mut g, "nodes", &["comp_score_norm", "algo_hard_negatives"]);
    drop_ids(&mut g, "edges", &["e_05", "e_06", "e_07", "e_21", "e_22"]);
    for r in g["reproducibility"].as_array_mut().unwrap() {
        r["node_ids"]
            .as_array_mut()
            .unwrap()
            .retain(|id| id != "comp_score_norm" && id != "algo_hard_negatives");
    }
    // New: a node whose id the current graph already uses, and an edge to it (id taken too).
    let mut cache = item(&mut g, "nodes", "comp_faiss_index").clone();
    cache["id"] = "comp_score_norm".into();
    cache["name"] = "Passage cache".into();
    cache["provenance"] = "inferred".into();
    cache["evidence_ids"] = json!([]);
    cache["attributes"] = json!([]);
    cache["notation"] = json!([]);
    g["nodes"].as_array_mut().unwrap().push(cache);
    let mut edge = item(&mut g, "edges", "e_04").clone();
    edge["id"] = "e_05".into();
    edge["source"] = "comp_faiss_index".into();
    edge["target"] = "comp_score_norm".into();
    edge["label"] = "cached passages".into();
    edge["provenance"] = "inferred".into();
    edge["evidence_ids"] = json!([]);
    g["edges"].as_array_mut().unwrap().push(edge);
    // Checklist: the optimizer is lost, the learning rate read differently.
    for r in g["reproducibility"].as_array_mut().unwrap() {
        if r["key"] == "optimizer" {
            *r = json!({"key": "optimizer", "status": "not_found", "value": null,
                "node_ids": [], "evidence_ids": []});
        }
        if r["key"] == "learning_rate" {
            r["value"] = "3e-5".into();
        }
    }
    g
}

fn graph(v: Value) -> Graph {
    serde_json::from_value(v).unwrap()
}

struct Merged {
    before: Graph,
    after: Graph,
    report: MergeReport,
}

fn run() -> Merged {
    let (before, new) = (graph(current()), graph(candidate()));
    let doc: Document =
        serde_json::from_value(read("fixtures/papers/hyre-sample/normalized-document.json"))
            .unwrap();
    assert!(validate(&before, Some(&doc)).errors.is_empty());
    assert!(validate(&new, Some(&doc)).errors.is_empty());
    let (after, report) = merge(&before, &new);
    let errors = validate(&after, Some(&doc)).errors;
    assert!(errors.is_empty(), "{errors:?}");
    Merged {
        before,
        after,
        report,
    }
}

fn node<'a>(g: &'a Graph, id: &str) -> &'a methodgraph_lib::graph::types::Node {
    g.nodes
        .iter()
        .find(|n| n.id == id)
        .unwrap_or_else(|| panic!("{id}"))
}

fn json_of<T: serde::Serialize>(x: &T) -> Vec<u8> {
    serde_json::to_vec(x).unwrap()
}

#[test]
fn accepted_or_edited_is_kept_unchanged_and_reported_when_the_new_run_differs() {
    let m = run();
    // Byte for byte: the edited node's JSON is exactly what it was.
    let old = node(&m.before, "comp_dense_encoder");
    assert_eq!(json_of(node(&m.after, "comp_dense_encoder")), json_of(old));
    let old_edge = m.before.edges.iter().find(|e| e.id == "e_04").unwrap();
    let new_edge = m.after.edges.iter().find(|e| e.id == "e_04").unwrap();
    assert_eq!(json_of(new_edge), json_of(old_edge));
    assert_eq!(m.report.kept, ["comp_dense_encoder", "e_04"]);
    // Accepted and identical in the new run: kept, not reported.
    assert_eq!(
        json_of(node(&m.after, "comp_bm25")),
        json_of(node(&m.before, "comp_bm25"))
    );
}

#[test]
fn user_added_is_kept_unchanged() {
    let m = run();
    assert_eq!(
        json_of(node(&m.after, "comp_user")),
        json_of(node(&m.before, "comp_user"))
    );
    assert!(!m.report.removed.contains(&"comp_user".to_string()));
}

#[test]
fn rejected_with_a_match_stays_rejected() {
    let m = run();
    assert_eq!(
        json_of(node(&m.after, "model_reranker")),
        json_of(node(&m.before, "model_reranker"))
    );
}

#[test]
fn unreviewed_with_a_match_is_replaced_keeping_its_id() {
    let m = run();
    let faiss = node(&m.after, "comp_faiss_index");
    assert_eq!(faiss.description, "New run's FAISS.");
    assert_eq!(faiss.extraction_run_id.as_deref(), Some("run-002"));
    let e12 = m.after.edges.iter().find(|e| e.id == "e_12").unwrap();
    assert_eq!(e12.label, "top 100 (new run)");
    assert_eq!(m.report.replaced, ["comp_faiss_index", "e_12"]);
    // Its new quote had an id the user's graph already used: renumbered, the old one untouched.
    let cited = &faiss.evidence_ids[0];
    assert_ne!(cited, "ev_05");
    let ev = m.after.evidence.iter().find(|e| &e.id == cited).unwrap();
    assert_eq!(ev.quote, "FAISS (new run)");
}

#[test]
fn unreviewed_without_a_match_is_removed_and_reported() {
    let m = run();
    assert!(!m.after.nodes.iter().any(|n| n.id == "comp_score_norm"));
    assert_eq!(
        m.report.removed,
        ["comp_score_norm", "e_05", "e_06", "e_07"]
    );
    // …unless a kept item points at it: accepted e_21/e_22 still use the hard-negatives node.
    assert!(m.after.nodes.iter().any(|n| n.id == "algo_hard_negatives"));
    assert!(m.after.edges.iter().any(|e| e.id == "e_21"));
}

#[test]
fn a_new_item_is_added_as_unreviewed_with_a_free_id() {
    let m = run();
    let cache = node(&m.after, "comp_score_norm_2");
    assert_eq!(cache.name, "Passage cache");
    assert_eq!(
        cache.review_status,
        methodgraph_lib::graph::types::ReviewStatus::Unreviewed
    );
    let edge = m
        .after
        .edges
        .iter()
        .find(|e| e.label == "cached passages")
        .unwrap();
    assert_eq!(edge.id, "e_29");
    assert_eq!(edge.target, "comp_score_norm_2");
    assert_eq!(m.report.added, ["comp_score_norm_2", "e_29"]);
}

#[test]
fn the_checklist_keeps_what_either_run_found() {
    let m = run();
    let get = |key| {
        m.after
            .reproducibility
            .iter()
            .find(|r| r.key == key)
            .unwrap()
    };
    let old = |key| {
        m.before
            .reproducibility
            .iter()
            .find(|r| r.key == key)
            .unwrap()
    };
    assert_eq!(get(ReproKey::Optimizer), old(ReproKey::Optimizer));
    let lr = get(ReproKey::LearningRate);
    assert_eq!(lr.status, ReproStatus::Found);
    assert_eq!(
        lr.value.as_deref(),
        Some("Dense encoder 2e-5; reranker 1e-5; 3e-5")
    );
    assert_eq!(lr.evidence_ids, old(ReproKey::LearningRate).evidence_ids);
}

#[test]
fn the_revision_is_a_re_extraction_carrying_the_report() {
    let m = run();
    assert_eq!(m.after.revision.reason, RevisionReason::ReExtraction);
    assert_eq!(
        m.after.revision.extraction_run_id.as_deref(),
        Some("run-002")
    );
    assert_eq!(m.after.revision.merge_report.as_ref(), Some(&m.report));
    // Every evidence item left is cited by something.
    let ids: Vec<&str> = m.after.evidence.iter().map(|e| e.id.as_str()).collect();
    assert!(
        ids.contains(&"ev_05"),
        "the user's ev_05 is still cited by e.g. stage evidence"
    );
}
