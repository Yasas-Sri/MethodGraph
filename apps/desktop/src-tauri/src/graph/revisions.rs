//! Graph persistence (architecture.md §6–7). `graph/current.json` is rewritten atomically on
//! every apply; revision files in `graph/revisions/` are coalesced to at most one per
//! `REVISION_INTERVAL`, plus one on `flush` (project close). A `current.json` newer than the
//! last revision file (e.g. after a crash) is written out as a revision when the store opens.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use super::edit::{EditError, EditOp, apply_and_validate};
use super::merge::merge;
use super::types::{
    Graph, MergeReport, Paper, ReproItem, ReproKey, ReproStatus, Revision, RevisionReason,
};
use super::validate::{Issue, validate};
use crate::document::Document;
use crate::fs_util::atomic_write;

pub const CURRENT_FILE: &str = "graph/current.json";
pub const REVISIONS_DIR: &str = "graph/revisions";
pub const DOCUMENT_FILE: &str = "document/normalized-document.json";
pub const REVISION_INTERVAL: Duration = Duration::from_secs(30);

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("{path}: invalid JSON: {source}")]
    Json {
        path: PathBuf,
        source: serde_json::Error,
    },
    #[error(transparent)]
    Edit(#[from] EditError),
    /// An extraction candidate with validation errors: a pipeline bug, never promoted.
    #[error("the extracted graph is invalid: {}", .0.iter().map(|i| format!("{} {}", i.code, i.message)).collect::<Vec<_>>().join("; "))]
    InvalidCandidate(Vec<Issue>),
}

fn io(path: &Path) -> impl FnOnce(std::io::Error) -> StoreError + '_ {
    move |source| StoreError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// The graph of one open project.
pub struct GraphStore {
    dir: PathBuf,
    graph: Graph,
    document: Option<Document>,
    /// Highest revision number with a file on disk (0 = none).
    last_file: u32,
    last_file_at: Option<Instant>,
    interval: Duration,
}

impl GraphStore {
    /// Open the project's graph, or `None` if it has no `current.json` yet.
    pub fn open(dir: &Path) -> Result<Option<Self>, StoreError> {
        let Some(graph) = read_json::<Graph>(&dir.join(CURRENT_FILE))? else {
            return Ok(None);
        };
        let mut store = Self {
            dir: dir.to_path_buf(),
            graph,
            document: read_json(&dir.join(DOCUMENT_FILE))?,
            last_file: last_revision_file(&dir.join(REVISIONS_DIR))?,
            last_file_at: None,
            interval: REVISION_INTERVAL,
        };
        store.flush()?; // recover a revision that was pending when the app last stopped
        store.last_file_at = None;
        Ok(Some(store))
    }

    /// Start an empty graph for a project that has none (revision 1, `manual_creation`).
    /// Every checklist item starts `not_found`: nothing is assumed (CLAUDE.md rule 1).
    pub fn create_empty(dir: &Path, paper: Paper) -> Result<Self, StoreError> {
        let id_part = paper.paper_id.trim_start_matches("paper_").to_string();
        let graph = Graph {
            schema_version: "1.0".into(),
            graph_id: format!("graph_{id_part}"),
            paper,
            nodes: vec![],
            edges: vec![],
            evidence: vec![],
            reproducibility: ALL_KEYS
                .iter()
                .map(|&key| ReproItem {
                    key,
                    label: None,
                    status: ReproStatus::NotFound,
                    value: None,
                    node_ids: vec![],
                    evidence_ids: vec![],
                })
                .collect(),
            revision: Revision {
                number: 1,
                created_at: now(),
                reason: RevisionReason::ManualCreation,
                parent_revision: None,
                extraction_run_id: None,
                merge_report: None,
            },
            layout: None,
        };
        let mut store = Self {
            dir: dir.to_path_buf(),
            graph,
            document: read_json(&dir.join(DOCUMENT_FILE))?,
            last_file: last_revision_file(&dir.join(REVISIONS_DIR))?,
            last_file_at: None,
            interval: REVISION_INTERVAL,
        };
        write_graph(&store.dir.join(CURRENT_FILE), &store.graph)?;
        store.flush()?;
        Ok(store)
    }

    /// Make an extraction candidate (`graph.candidate.json`) the project's first graph
    /// (extraction-pipeline.md E10). It must have no validation errors; its revision is kept
    /// (revision 1, `initial_extraction`, with the run id).
    pub fn from_candidate(dir: &Path, candidate: &Path) -> Result<Self, StoreError> {
        let graph: Graph = read_json(candidate)?
            .ok_or_else(|| io(candidate)(std::io::Error::from(std::io::ErrorKind::NotFound)))?;
        let document: Option<Document> = read_json(&dir.join(DOCUMENT_FILE))?;
        let report = validate(&graph, document.as_ref());
        if !report.errors.is_empty() {
            return Err(StoreError::InvalidCandidate(report.errors));
        }
        let mut store = Self {
            dir: dir.to_path_buf(),
            graph,
            document,
            last_file: last_revision_file(&dir.join(REVISIONS_DIR))?,
            last_file_at: None,
            interval: REVISION_INTERVAL,
        };
        write_graph(&store.dir.join(CURRENT_FILE), &store.graph)?;
        store.flush()?;
        Ok(store)
    }

    /// Re-extraction (extraction-pipeline.md §8): merge a run's candidate into this graph and
    /// write it as a `re_extraction` revision carrying the merge report. A candidate or merge
    /// result with validation errors is refused and nothing changes.
    pub fn merge_candidate(&mut self, candidate: &Path) -> Result<MergeReport, StoreError> {
        let new: Graph = read_json(candidate)?
            .ok_or_else(|| io(candidate)(std::io::Error::from(std::io::ErrorKind::NotFound)))?;
        let report = validate(&new, self.document.as_ref());
        if !report.errors.is_empty() {
            return Err(StoreError::InvalidCandidate(report.errors));
        }
        let (mut merged, merge_report) = merge(&self.graph, &new);
        let report = validate(&merged, self.document.as_ref());
        if !report.errors.is_empty() {
            return Err(StoreError::InvalidCandidate(report.errors));
        }
        self.flush()?; // the user's pending edits get their own revision first
        merged.revision.number = self.last_file + 1;
        merged.revision.parent_revision = (self.last_file > 0).then_some(self.last_file);
        merged.revision.created_at = now();
        write_graph(&self.dir.join(CURRENT_FILE), &merged)?;
        self.graph = merged;
        self.write_revision_file()?;
        Ok(merge_report)
    }

    /// Override the revision coalescing interval (tests; zero writes a file on every apply).
    pub fn with_interval(mut self, interval: Duration) -> Self {
        self.interval = interval;
        self
    }

    pub fn graph(&self) -> &Graph {
        &self.graph
    }

    /// Apply a batch: validate, write `current.json`, maybe write a revision file. On any error
    /// the graph is unchanged in memory and on disk. Returns validation warnings.
    pub fn apply(&mut self, ops: &[EditOp]) -> Result<Vec<Issue>, StoreError> {
        let (mut next, warnings) = apply_and_validate(&self.graph, ops, self.document.as_ref())?;
        // Edits since the last revision file share one pending revision number.
        let number = if self.graph.revision.number > self.last_file {
            self.graph.revision.number
        } else {
            self.last_file + 1
        };
        next.revision = Revision {
            number,
            created_at: now(),
            reason: RevisionReason::UserEdit,
            parent_revision: (self.last_file > 0).then_some(self.last_file),
            extraction_run_id: None,
            merge_report: None,
        };
        write_graph(&self.dir.join(CURRENT_FILE), &next)?;
        self.graph = next;

        if self
            .last_file_at
            .is_none_or(|t| t.elapsed() >= self.interval)
        {
            // current.json already holds the edit; a failed revision file stays pending.
            if let Err(e) = self.write_revision_file() {
                tracing::warn!("revision file not written yet: {e}");
            }
        }
        Ok(warnings)
    }

    /// Write the pending revision file, if any (call on project close).
    pub fn flush(&mut self) -> Result<(), StoreError> {
        if self.graph.revision.number > self.last_file {
            self.write_revision_file()?;
        }
        Ok(())
    }

    fn write_revision_file(&mut self) -> Result<(), StoreError> {
        let rev = &self.graph.revision;
        let reason = serde_json::to_value(rev.reason)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "revision".into());
        let dir = self.dir.join(REVISIONS_DIR);
        fs::create_dir_all(&dir).map_err(io(&dir))?;
        write_graph(
            &dir.join(format!("{:04}-{reason}.json", rev.number)),
            &self.graph,
        )?;
        self.last_file = rev.number;
        self.last_file_at = Some(Instant::now());
        Ok(())
    }
}

const ALL_KEYS: [ReproKey; 19] = [
    ReproKey::Datasets,
    ReproKey::DatasetSplits,
    ReproKey::Preprocessing,
    ReproKey::ModelArchitecture,
    ReproKey::ModelSize,
    ReproKey::Objective,
    ReproKey::Optimizer,
    ReproKey::LearningRate,
    ReproKey::LrSchedule,
    ReproKey::BatchSize,
    ReproKey::TrainingStepsOrEpochs,
    ReproKey::StoppingCriterion,
    ReproKey::RandomSeeds,
    ReproKey::Hardware,
    ReproKey::TrainingTime,
    ReproKey::EvaluationMetrics,
    ReproKey::Baselines,
    ReproKey::CodeAvailability,
    ReproKey::DataAvailability,
];

fn now() -> String {
    humantime::format_rfc3339_seconds(SystemTime::now()).to_string()
}

fn write_graph(path: &Path, graph: &Graph) -> Result<(), StoreError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(io(parent))?;
    }
    let mut json = serde_json::to_vec_pretty(graph).map_err(|source| StoreError::Json {
        path: path.to_path_buf(),
        source,
    })?;
    json.push(b'\n');
    atomic_write(path, &json).map_err(io(path))
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>, StoreError> {
    match fs::read(path) {
        Ok(b) => serde_json::from_slice(&b)
            .map(Some)
            .map_err(|source| StoreError::Json {
                path: path.to_path_buf(),
                source,
            }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io(path)(e)),
    }
}

/// Highest `NNNN` among `NNNN-<reason>.json` files (0 if none).
fn last_revision_file(dir: &Path) -> Result<u32, StoreError> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(io(dir)(e)),
    };
    Ok(entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.split_once('-')
                .and_then(|(n, _)| n.parse::<u32>().ok())
        })
        .max()
        .unwrap_or(0))
}
