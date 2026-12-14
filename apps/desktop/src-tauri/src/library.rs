//! App-level state behind the Tauri commands: the library index, the projects root and the
//! graphs of open projects. Kept free of Tauri so it can be tested directly.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::export::{self, Format, PhaseFilter};
use crate::fs_util::atomic_write;
use crate::graph::edit::EditOp;
use crate::graph::revisions::{GraphStore, StoreError};
use crate::graph::types::{Graph, Paper};
use crate::graph::validate::Issue;
use crate::project::{
    self, DOCUMENT_FILE, GRAPH_FILE, OpenProject, PAPER_FILE, ProjectError, ProjectSummary,
};
use crate::settings::Parser;
use crate::storage::{Index, IndexError};

pub const INDEX_FILE: &str = "library.sqlite";
pub const PROJECTS_DIR: &str = "projects";

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error(transparent)]
    Project(#[from] ProjectError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Index(#[from] IndexError),
    #[error("project '{0}' has no graph yet")]
    NoGraph(String),
    #[error("project '{0}' already has a graph")]
    HasGraph(String),
    #[error("refusing to delete {0}: it is not inside the projects folder")]
    OutsideRoot(PathBuf),
    #[error("project '{0}' has no parsed document yet")]
    NoDocument(String),
    #[error("no extraction run '{1}' in project '{0}'")]
    NoRun(String, String),
}

pub use crate::graph::types::MergeReport;

pub const EXTRACTION_DIR: &str = "extraction";
pub const CANDIDATE_FILE: &str = "graph.candidate.json";
pub const CACHE_DIR: &str = "cache/llm";

pub struct Library {
    root: PathBuf,
    index: Index,
    /// Graphs of projects with edits in this session, by project id.
    open: HashMap<String, GraphStore>,
}

impl Library {
    /// Open the library in `data_dir`. A missing index is rebuilt from the project folders.
    pub fn open(data_dir: &Path) -> Result<Self, LibraryError> {
        fs::create_dir_all(data_dir).map_err(|source| ProjectError::Io {
            path: data_dir.into(),
            source,
        })?;
        let db = data_dir.join(INDEX_FILE);
        let fresh = !db.exists();
        let mut index = Index::open(&db)?;
        let root = data_dir.join(PROJECTS_DIR);
        if fresh {
            let report = project::rebuild_index(&mut index, &root)?;
            for (dir, why) in &report.skipped {
                tracing::warn!("skipped project folder {}: {why}", dir.display());
            }
        }
        Ok(Self {
            root,
            index,
            open: HashMap::new(),
        })
    }

    pub fn list(&self) -> Result<Vec<ProjectSummary>, LibraryError> {
        Ok(project::list(&self.index)?)
    }

    pub fn create(&self, name: &str, pdf: &Path) -> Result<ProjectSummary, LibraryError> {
        Ok(project::create_from_pdf(
            &self.index,
            &self.root,
            name,
            pdf,
        )?)
    }

    pub fn open_project(&self, id: &str) -> Result<OpenProject, LibraryError> {
        Ok(project::open(&self.index, id)?)
    }

    /// Write `exports/graph.<ext>` in the project folder (architecture.md §8) and return its path.
    pub fn export(
        &self,
        id: &str,
        format: Format,
        phase: PhaseFilter,
    ) -> Result<PathBuf, LibraryError> {
        let graph = self
            .open_project(id)?
            .graph
            .ok_or_else(|| LibraryError::NoGraph(id.into()))?;
        let path = self
            .dir(id)?
            .join("exports")
            .join(format!("graph.{}", format.extension()));
        let text = export::render(&graph, format, phase);
        let written = path
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| atomic_write(&path, text.as_bytes()));
        written.map_err(|source| ProjectError::Io {
            path: path.clone(),
            source,
        })?;
        Ok(path)
    }

    /// Apply an edit batch to the project's graph (loaded on first edit).
    pub fn apply_edits(
        &mut self,
        id: &str,
        ops: &[EditOp],
    ) -> Result<(Graph, Vec<Issue>), LibraryError> {
        if !self.open.contains_key(id) {
            let dir = self.dir(id)?;
            let store = GraphStore::open(&dir)?.ok_or_else(|| LibraryError::NoGraph(id.into()))?;
            self.open.insert(id.to_string(), store);
        }
        let store = self
            .open
            .get_mut(id)
            .ok_or_else(|| LibraryError::NoGraph(id.into()))?;
        let warnings = store.apply(ops)?;
        Ok((store.graph().clone(), warnings))
    }

    /// Write the project's pending revision and forget it (project close).
    pub fn close(&mut self, id: &str) -> Result<(), LibraryError> {
        if let Some(mut store) = self.open.remove(id) {
            store.flush()?;
        }
        Ok(())
    }

    /// Close every open project (app exit). Keeps going past failures and logs them.
    pub fn close_all(&mut self) {
        for (id, mut store) in self.open.drain() {
            if let Err(e) = store.flush() {
                tracing::error!("could not write the last revision of {id}: {e}");
            }
        }
    }

    /// Start an empty graph (revision 1, `manual_creation`). Without a parsed document the
    /// paper ids derive from the project id (`p_x` → `paper_x`, `doc_x`) and the title is the
    /// project name; the parser (P1-07) must write the same `document_id`.
    pub fn create_empty_graph(&mut self, id: &str) -> Result<Graph, LibraryError> {
        let dir = self.dir(id)?;
        if GraphStore::open(&dir)?.is_some() {
            return Err(LibraryError::HasGraph(id.into()));
        }
        let file = project::read_project_file(&dir)?;
        let doc = project::open(&self.index, id)?.document;
        let suffix = id.trim_start_matches("p_");
        let meta = doc.as_ref().map(|d| &d.metadata);
        let paper = Paper {
            paper_id: format!("paper_{suffix}"),
            title: meta.and_then(|m| m.title.clone()).unwrap_or(file.name),
            authors: meta.map(|m| m.authors.clone()).unwrap_or_default(),
            year: meta.and_then(|m| m.year),
            arxiv_id: meta.and_then(|m| m.arxiv_id.clone()),
            doi: meta.and_then(|m| m.doi.clone()),
            source_sha256: file.paper.sha256,
            document_id: doc
                .map(|d| d.document_id)
                .unwrap_or_else(|| format!("doc_{suffix}")),
        };
        let store = GraphStore::create_empty(&dir, paper)?;
        let graph = store.graph().clone();
        self.open.insert(id.to_string(), store);
        Ok(graph)
    }

    /// Params for a `parse_document` job and the log its stderr goes to. The document gets
    /// `doc_<x>` for project `p_<x>` (extraction-pipeline.md E2), matching a graph built manually
    /// before parsing. Re-parsing once both a document and a graph exist is refused: new block
    /// ids would orphan the graph's evidence.
    pub fn parse_request(
        &self,
        id: &str,
        parser: Parser,
    ) -> Result<(serde_json::Value, PathBuf), LibraryError> {
        let dir = self.dir(id)?;
        if dir.join(DOCUMENT_FILE).is_file() && dir.join(GRAPH_FILE).is_file() {
            return Err(LibraryError::HasGraph(id.into()));
        }
        let params = serde_json::json!({
            "pdf_path": dir.join(PAPER_FILE),
            "output_path": dir.join(DOCUMENT_FILE),
            "parser": parser,
            "document_id": format!("doc_{}", id.trim_start_matches("p_")),
        });
        Ok((params, dir.join("logs/worker.log")))
    }

    /// Params for an `extract_graph` job, the log its stderr goes to, and the new run id
    /// (`run-NNN`, one more than the highest run folder, so a cancelled run keeps its own). Every
    /// run shares the project's LLM cache, so running again after a cancel resumes from it. Only
    /// the first extraction for now: with a graph, re-extraction needs the §8 merge (P4-05).
    pub fn extraction_request(
        &self,
        id: &str,
        provider: serde_json::Value,
    ) -> Result<(serde_json::Value, PathBuf, String), LibraryError> {
        let dir = self.dir(id)?;
        if !dir.join(DOCUMENT_FILE).is_file() {
            return Err(LibraryError::NoDocument(id.into()));
        }
        let last = fs::read_dir(dir.join(EXTRACTION_DIR))
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .filter_map(|e| run_number(&e.file_name().to_string_lossy()))
                    .max()
                    .unwrap_or(0)
            })
            .unwrap_or(0);
        let run_id = format!("run-{:03}", last + 1);
        let params = serde_json::json!({
            "document_path": dir.join(DOCUMENT_FILE),
            "output_path": dir.join(EXTRACTION_DIR).join(&run_id).join(CANDIDATE_FILE),
            "run_id": run_id,
            "provider": provider,
            "cache_dir": dir.join(CACHE_DIR),
        });
        Ok((params, dir.join("logs/worker.log"), run_id))
    }

    /// Make a run's candidate the project's first graph, or merge it into the existing one
    /// (re-extraction, extraction-pipeline.md §8). A candidate with validation errors is refused
    /// (a pipeline bug).
    pub fn promote(&mut self, id: &str, run_id: &str) -> Result<MergeReport, LibraryError> {
        let dir = self.dir(id)?;
        let candidate = self.run_dir(id, run_id)?.join(CANDIDATE_FILE);
        if !candidate.is_file() {
            return Err(LibraryError::NoRun(id.into(), run_id.into()));
        }
        if dir.join(GRAPH_FILE).is_file() {
            if !self.open.contains_key(id) {
                let store =
                    GraphStore::open(&dir)?.ok_or_else(|| LibraryError::NoGraph(id.into()))?;
                self.open.insert(id.to_string(), store);
            }
            let store = self
                .open
                .get_mut(id)
                .ok_or_else(|| LibraryError::NoGraph(id.into()))?;
            return Ok(store.merge_candidate(&candidate)?);
        }
        let store = GraphStore::from_candidate(&dir, &candidate)?;
        let g = store.graph();
        let added = g.nodes.iter().map(|n| n.id.clone());
        let added = added.chain(g.edges.iter().map(|e| e.id.clone())).collect();
        self.open.insert(id.to_string(), store);
        Ok(MergeReport {
            added,
            ..MergeReport::default()
        })
    }

    /// A run's `run.json` (stats for the extraction summary).
    pub fn run_info(&self, id: &str, run_id: &str) -> Result<serde_json::Value, LibraryError> {
        let path = self.run_dir(id, run_id)?.join("run.json");
        let bytes = fs::read(&path).map_err(|_| LibraryError::NoRun(id.into(), run_id.into()))?;
        serde_json::from_slice(&bytes).map_err(|_| LibraryError::NoRun(id.into(), run_id.into()))
    }

    /// `extraction/<run_id>`; only `run-NNN` ids, so a run id can't reach outside the folder.
    fn run_dir(&self, id: &str, run_id: &str) -> Result<PathBuf, LibraryError> {
        if run_number(run_id).is_none() {
            return Err(LibraryError::NoRun(id.into(), run_id.into()));
        }
        Ok(self.dir(id)?.join(EXTRACTION_DIR).join(run_id))
    }

    /// Drop the project from the library; with `delete_files`, also delete its folder.
    /// Without, the folder stays and a later index rebuild would list it again.
    pub fn remove(&mut self, id: &str, delete_files: bool) -> Result<(), LibraryError> {
        let dir = self.dir(id)?;
        self.open.remove(id);
        if delete_files {
            // Only ever delete a direct child of the projects root.
            let canonical = |p: &Path| {
                fs::canonicalize(p).map_err(|source| ProjectError::Io {
                    path: p.into(),
                    source,
                })
            };
            if canonical(&dir)?.parent() != Some(canonical(&self.root)?.as_path()) {
                return Err(LibraryError::OutsideRoot(dir));
            }
            fs::remove_dir_all(&dir).map_err(|source| ProjectError::Io {
                path: dir.clone(),
                source,
            })?;
        }
        self.index.remove(id)?;
        Ok(())
    }

    pub fn project_dir(&self, id: &str) -> Result<PathBuf, LibraryError> {
        self.dir(id)
    }

    pub fn pdf_bytes(&self, id: &str) -> Result<Vec<u8>, LibraryError> {
        let path = self.dir(id)?.join(PAPER_FILE);
        fs::read(&path).map_err(|source| ProjectError::Io { path, source }.into())
    }

    fn dir(&self, id: &str) -> Result<PathBuf, LibraryError> {
        let entry = self
            .index
            .get(id)?
            .ok_or_else(|| ProjectError::NotFound(id.into()))?;
        Ok(PathBuf::from(entry.summary.path))
    }
}

fn run_number(name: &str) -> Option<u32> {
    let digits = name.strip_prefix("run-")?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}
