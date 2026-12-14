//! Serde mirror of `schemas/graph.schema.json` (v1.0). Hand-written; the round-trip
//! test in `tests/round_trip.rs` keeps it in step with the schema.
//!
//! Optional nullable fields are `Option<T>` and always serialized (as `null` when unset).
//! Optional lists default to empty.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Graph {
    pub schema_version: String,
    pub graph_id: String,
    pub paper: Paper,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub evidence: Vec<Evidence>,
    pub reproducibility: Vec<ReproItem>,
    pub revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<Layout>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Paper {
    pub paper_id: String,
    pub title: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub year: Option<i64>,
    #[serde(default)]
    pub arxiv_id: Option<String>,
    #[serde(default)]
    pub doi: Option<String>,
    pub source_sha256: String,
    pub document_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeType {
    Dataset,
    Preprocessing,
    Augmentation,
    Model,
    Component,
    Algorithm,
    Representation,
    Training,
    Objective,
    Optimizer,
    Evaluation,
    Metric,
    Baseline,
    Output,
    Stage,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provenance {
    Explicit,
    Inferred,
    UserAdded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewStatus {
    Unreviewed,
    Accepted,
    Rejected,
    Edited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Contribution {
    Novel,
    Reused,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Training,
    Inference,
    Both,
    Unknown,
}

/// Attribute values keep the paper's notation: `"2e-5"` stays a string, `100` stays a number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AttributeValue {
    Bool(bool),
    Number(serde_json::Number),
    String(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attribute {
    pub key: String,
    pub value: AttributeValue,
    #[serde(default)]
    pub unit: Option<String>,
    pub provenance: Provenance,
    pub evidence_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notation {
    pub symbol: String,
    pub meaning: String,
    pub evidence_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Missing {
    pub field: String,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: NodeType,
    pub name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub description: String,
    pub parent_id: Option<String>,
    pub contribution: Contribution,
    #[serde(default)]
    pub reused_from: Option<String>,
    pub phase: Phase,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
    pub attributes: Vec<Attribute>,
    pub notation: Vec<Notation>,
    pub missing: Vec<Missing>,
    pub provenance: Provenance,
    pub confidence: Option<f64>,
    pub review_status: ReviewStatus,
    pub evidence_ids: Vec<String>,
    #[serde(default)]
    pub extraction_run_id: Option<String>,
    #[serde(default)]
    pub user_note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeType {
    DataFlow,
    Sequence,
    TrainedWith,
    ConfiguredBy,
    EvaluatedBy,
    ComparedAgainst,
    DerivedFrom,
    RelatedTo,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edge {
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(rename = "type")]
    pub edge_type: EdgeType,
    pub label: String,
    pub provenance: Provenance,
    pub confidence: Option<f64>,
    pub review_status: ReviewStatus,
    pub evidence_ids: Vec<String>,
    #[serde(default)]
    pub extraction_run_id: Option<String>,
    #[serde(default)]
    pub user_note: Option<String>,
}

/// PDF points, origin top-left of the page.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bbox {
    pub page: u32,
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceKind {
    Text,
    Equation,
    Figure,
    Table,
    Caption,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verification {
    Exact,
    Fuzzy,
    Failed,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Evidence {
    pub id: String,
    pub kind: EvidenceKind,
    pub block_id: Option<String>,
    pub quote: String,
    pub page: Option<u32>,
    pub section: Option<String>,
    pub char_start: Option<u64>,
    pub char_end: Option<u64>,
    pub bbox: Option<Bbox>,
    pub verification: Verification,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReproKey {
    Datasets,
    DatasetSplits,
    Preprocessing,
    ModelArchitecture,
    ModelSize,
    Objective,
    Optimizer,
    LearningRate,
    LrSchedule,
    BatchSize,
    TrainingStepsOrEpochs,
    StoppingCriterion,
    RandomSeeds,
    Hardware,
    TrainingTime,
    EvaluationMetrics,
    Baselines,
    CodeAvailability,
    DataAvailability,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReproStatus {
    Found,
    Partial,
    NotFound,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReproItem {
    pub key: ReproKey,
    #[serde(default)]
    pub label: Option<String>,
    pub status: ReproStatus,
    pub value: Option<String>,
    #[serde(default)]
    pub node_ids: Vec<String>,
    pub evidence_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RevisionReason {
    InitialExtraction,
    ReExtraction,
    UserEdit,
    Import,
    Migration,
    ManualCreation,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Revision {
    pub number: u32,
    /// RFC 3339 timestamp, kept as written.
    pub created_at: String,
    pub reason: RevisionReason,
    #[serde(default)]
    pub parent_revision: Option<u32>,
    #[serde(default)]
    pub extraction_run_id: Option<String>,
    /// Set on `re_extraction` revisions (extraction-pipeline.md §8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_report: Option<MergeReport>,
}

/// What a re-extraction merge did (extraction-pipeline.md §8); matches `MergeReport` in
/// `Backend.ts`. The first extraction only adds.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergeReport {
    pub kept: Vec<String>,
    pub replaced: Vec<String>,
    pub removed: Vec<String>,
    pub added: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    #[serde(default)]
    pub positions: BTreeMap<String, Position>,
    #[serde(default)]
    pub collapsed: Vec<String>,
}
