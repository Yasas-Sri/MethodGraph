//! Exporters (P5-02): golden files for HyRe in all three formats, plus the filtering rules.
//! Regenerate the golden files with `UPDATE_SNAPSHOTS=1 cargo test --test export`.

use std::fs;
use std::path::PathBuf;

use methodgraph_lib::export::{Format, PhaseFilter, dot, json, mermaid, render};
use methodgraph_lib::graph::types::{Graph, ReviewStatus};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn hyre() -> Graph {
    let path = repo().join("fixtures/expected-graphs/hyre-sample.graph.json");
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn golden(name: &str, actual: &str) {
    let path = repo().join("tests/fixtures/export").join(name);
    if std::env::var_os("UPDATE_SNAPSHOTS").is_some() {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, actual).unwrap();
    }
    let expected = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("{}: {e} (run with UPDATE_SNAPSHOTS=1)", path.display()));
    assert_eq!(
        actual, expected,
        "{name} changed; UPDATE_SNAPSHOTS=1 to accept"
    );
}

#[test]
fn hyre_golden_files() {
    let g = hyre();
    golden(
        "hyre-sample.json",
        &render(&g, Format::Json, PhaseFilter::All),
    );
    golden(
        "hyre-sample.mmd",
        &render(&g, Format::Mermaid, PhaseFilter::All),
    );
    golden(
        "hyre-sample.dot",
        &render(&g, Format::Dot, PhaseFilter::All),
    );
}

#[test]
fn json_is_the_whole_graph_and_round_trips() {
    let mut g = hyre();
    g.nodes[0].review_status = ReviewStatus::Rejected;
    let back: Graph = serde_json::from_str(&json(&g)).unwrap();
    assert_eq!(
        back, g,
        "rejected items included; the phase filter doesn't apply"
    );
}

#[test]
fn mermaid_shows_stages_inferred_and_novel() {
    let text = mermaid(&hyre(), PhaseFilter::All);
    assert!(text.starts_with("flowchart LR\n"));
    assert!(text.contains("  subgraph stage_retrieval[\"Hybrid first-stage retrieval ★\"]\n"));
    assert!(
        text.contains("    comp_bm25[\"BM25 sparse retriever\"]\n"),
        "inside its stage"
    );
    assert!(
        text.contains("algo_score_fusion[\"Score fusion ★\"]"),
        "novel"
    );
    assert!(
        text.contains("  prep_passage_split -.->|\"100-word passages\"| comp_bm25\n"),
        "inferred edge dotted"
    );
    assert!(text.contains("  stage_retrieval -->|\"evaluated by\"| metric_recall\n"));
}

#[test]
fn rejected_items_and_their_contents_are_hidden_in_pictures() {
    let mut g = hyre();
    for n in &mut g.nodes {
        if n.id == "stage_retrieval" {
            n.review_status = ReviewStatus::Rejected;
        }
    }
    g.edges[0].review_status = ReviewStatus::Rejected; // e_01 dataset_wikipedia → prep_passage_split
    for text in [mermaid(&g, PhaseFilter::All), dot(&g, PhaseFilter::All)] {
        assert!(!text.contains("stage_retrieval"), "{text}");
        assert!(
            !text.contains("comp_bm25"),
            "a rejected stage hides its children"
        );
        assert!(
            !text.contains("dataset_wikipedia -") && !text.contains("\"dataset_wikipedia\" ->")
        );
        assert!(text.contains("dataset_wikipedia"), "the node itself stays");
    }
}

#[test]
fn the_phase_filter_keeps_that_phase_both_and_the_stages_holding_them() {
    let g = hyre();
    let phase = |id: &str| g.nodes.iter().find(|n| n.id == id).unwrap().phase;
    let training = mermaid(&g, PhaseFilter::Training);
    let inference = mermaid(&g, PhaseFilter::Inference);
    for n in &g.nodes {
        if n.node_type == methodgraph_lib::graph::types::NodeType::Stage {
            continue;
        }
        let shown_t = training.contains(&format!("{}[", n.id));
        let shown_i = inference.contains(&format!("{}[", n.id));
        let p = format!("{:?}", phase(&n.id));
        assert_eq!(
            shown_t,
            p == "Training" || p == "Both",
            "{} in training",
            n.id
        );
        assert_eq!(
            shown_i,
            p == "Inference" || p == "Both",
            "{} in inference",
            n.id
        );
    }
    assert!(training.contains("subgraph stage_training["));
    assert!(
        !training.contains("subgraph stage_reading["),
        "no training node inside"
    );
}

#[test]
fn text_is_escaped() {
    let mut g = hyre();
    g.nodes[7].name = "A \"quoted\" | piped <name>".into();
    g.nodes[7].id = "end".into(); // a Mermaid keyword as an id
    let m = mermaid(&g, PhaseFilter::All);
    assert!(
        m.contains("end_[\"A #quot;quoted#quot; #124; piped #lt;name#gt;\"]"),
        "{m}"
    );
    let d = dot(&g, PhaseFilter::All);
    assert!(
        d.contains("\"end\" [label=\"A \\\"quoted\\\" | piped <name>\"];"),
        "{d}"
    );
}
