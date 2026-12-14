//! Every fixture deserializes into the hand-written types, re-serializes to the same
//! JSON, and validates against the schema loaded at test time.

use std::fs;
use std::path::{Path, PathBuf};

use methodgraph_lib::document::Document;
use methodgraph_lib::graph::types::Graph;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn read_json(path: &Path) -> Value {
    let text = fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn assert_round_trip<T: DeserializeOwned + Serialize>(path: &Path, schema: &str) {
    let input = read_json(path);
    let typed: T =
        serde_json::from_value(input.clone()).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let output = serde_json::to_value(&typed).expect("serialize");
    assert_eq!(output, input, "{} changed on round-trip", path.display());

    let schema = read_json(&repo_root().join("schemas").join(schema));
    let validator = jsonschema::validator_for(&schema).expect("schema compiles");
    let errors: Vec<String> = validator
        .iter_errors(&output)
        .map(|e| e.to_string())
        .collect();
    assert!(errors.is_empty(), "{}: {errors:?}", path.display());
}

fn graph_fixtures() -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = fs::read_dir(repo_root().join("fixtures/expected-graphs"))
        .expect("fixtures dir")
        .map(|e| e.expect("dir entry").path())
        .filter(|p| p.to_string_lossy().ends_with(".graph.json"))
        .collect();
    paths.sort();
    paths
}

#[test]
fn graph_fixtures_round_trip_and_validate() {
    let paths = graph_fixtures();
    assert!(!paths.is_empty());
    for path in paths {
        assert_round_trip::<Graph>(&path, "graph.schema.json");
    }
}

#[test]
fn a_merge_report_in_the_revision_round_trips_and_validates() {
    let mut graph = read_json(&repo_root().join("fixtures/expected-graphs/hyre-sample.graph.json"));
    graph["revision"]["reason"] = "re_extraction".into();
    graph["revision"]["merge_report"] = serde_json::json!({
        "kept": ["comp_bm25"], "replaced": ["e_01"], "removed": [], "added": ["comp_new"]
    });
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("g.graph.json");
    fs::write(&path, serde_json::to_vec(&graph).unwrap()).unwrap();
    assert_round_trip::<Graph>(&path, "graph.schema.json");
}

#[test]
fn document_fixture_round_trips_and_validates() {
    let path = repo_root().join("fixtures/papers/hyre-sample/normalized-document.json");
    assert_round_trip::<Document>(&path, "document.schema.json");
}

#[test]
fn unknown_fields_are_rejected() {
    let base = read_json(&graph_fixtures()[0]);

    let mut top = base.clone();
    top["bogus"] = Value::from(1);
    assert!(serde_json::from_value::<Graph>(top).is_err());

    let mut nested = base;
    nested["nodes"][0]["bogus"] = Value::from(1);
    let err = serde_json::from_value::<Graph>(nested).expect_err("unknown node field must fail");
    assert!(err.to_string().contains("bogus"), "{err}");
}
