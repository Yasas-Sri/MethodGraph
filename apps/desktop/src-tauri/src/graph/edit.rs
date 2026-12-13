//! Edit operations (architecture.md §6). The UI sends op batches, never whole graphs. A batch
//! applies atomically to a copy; the result is validated and rejected if it adds errors.
//! Mirrors `applyEditOps` in the UI (`src/lib/backend/editOps.ts`), which MockBackend uses.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::types::{Edge, Evidence, Graph, Layout, Node, Position, Provenance, ReviewStatus};
use super::validate::{Issue, validate};
use crate::document::Document;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum EditOp {
    /// `at`: position in the node list (the UI's undo of a delete puts the node back in place).
    AddNode {
        node: Box<Node>,
        #[serde(default)]
        at: Option<usize>,
    },
    /// `patch` holds any node fields except `id`.
    UpdateNode {
        id: String,
        patch: Map<String, Value>,
    },
    /// Also deletes the node's incident edges.
    DeleteNode {
        id: String,
    },
    AddEdge {
        edge: Box<Edge>,
        #[serde(default)]
        at: Option<usize>,
    },
    UpdateEdge {
        id: String,
        patch: Map<String, Value>,
    },
    DeleteEdge {
        id: String,
    },
    SetReviewStatus {
        ids: Vec<String>,
        status: ReviewStatus,
    },
    AttachEvidence {
        target_id: String,
        evidence: Box<Evidence>,
    },
    /// Removes an evidence item (the UI's undo of `attach_evidence`).
    DeleteEvidence {
        id: String,
    },
    SetLayout {
        positions: BTreeMap<String, Position>,
        #[serde(default)]
        collapsed: Option<Vec<String>>,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum EditError {
    #[error("{kind} '{id}' not found")]
    NotFound { kind: &'static str, id: String },
    #[error("invalid patch for '{id}': {reason}")]
    BadPatch { id: String, reason: String },
    /// The batch would add validation errors; nothing was applied.
    #[error("edit rejected: {}", .0.iter().map(|i| format!("{} {}", i.code, i.message)).collect::<Vec<_>>().join("; "))]
    Invalid(Vec<Issue>),
}

/// Apply `ops` to a copy of `graph`. Content edits set `review_status = edited` (unless the
/// patch sets it), new items get `provenance = user_added`. No validation here.
pub fn apply_ops(graph: &Graph, ops: &[EditOp]) -> Result<Graph, EditError> {
    let mut g = graph.clone();
    for op in ops {
        match op {
            EditOp::AddNode { node, at } => {
                let mut n = (**node).clone();
                n.provenance = Provenance::UserAdded;
                n.extraction_run_id = None;
                g.nodes
                    .insert(at.unwrap_or(usize::MAX).min(g.nodes.len()), n);
            }
            EditOp::UpdateNode { id, patch } => {
                let n = g
                    .nodes
                    .iter_mut()
                    .find(|n| &n.id == id)
                    .ok_or_else(|| not_found("node", id))?;
                *n = patched(n, id, patch)?;
            }
            EditOp::DeleteNode { id } => {
                if !g.nodes.iter().any(|n| &n.id == id) {
                    return Err(not_found("node", id));
                }
                g.nodes.retain(|n| &n.id != id);
                g.edges.retain(|e| &e.source != id && &e.target != id);
            }
            EditOp::AddEdge { edge, at } => {
                let mut e = (**edge).clone();
                e.provenance = Provenance::UserAdded;
                e.extraction_run_id = None;
                g.edges
                    .insert(at.unwrap_or(usize::MAX).min(g.edges.len()), e);
            }
            EditOp::UpdateEdge { id, patch } => {
                let e = g
                    .edges
                    .iter_mut()
                    .find(|e| &e.id == id)
                    .ok_or_else(|| not_found("edge", id))?;
                *e = patched(e, id, patch)?;
            }
            EditOp::DeleteEdge { id } => {
                if !g.edges.iter().any(|e| &e.id == id) {
                    return Err(not_found("edge", id));
                }
                g.edges.retain(|e| &e.id != id);
            }
            EditOp::SetReviewStatus { ids, status } => {
                for id in ids {
                    *review_status_mut(&mut g, id)? = *status;
                }
            }
            EditOp::AttachEvidence {
                target_id,
                evidence,
            } => {
                // Attaching evidence changes the item, so it counts as a user edit.
                if let Some(n) = g.nodes.iter_mut().find(|n| &n.id == target_id) {
                    n.evidence_ids.push(evidence.id.clone());
                    n.review_status = ReviewStatus::Edited;
                } else if let Some(e) = g.edges.iter_mut().find(|e| &e.id == target_id) {
                    e.evidence_ids.push(evidence.id.clone());
                    e.review_status = ReviewStatus::Edited;
                } else {
                    return Err(not_found("item", target_id));
                }
                g.evidence.push((**evidence).clone());
            }
            EditOp::DeleteEvidence { id } => {
                if !g.evidence.iter().any(|e| &e.id == id) {
                    return Err(not_found("evidence", id));
                }
                g.evidence.retain(|e| &e.id != id);
            }
            EditOp::SetLayout {
                positions,
                collapsed,
            } => {
                let keep = g
                    .layout
                    .as_ref()
                    .map(|l| l.collapsed.clone())
                    .unwrap_or_default();
                g.layout = Some(Layout {
                    positions: positions.clone(),
                    collapsed: collapsed.clone().unwrap_or(keep),
                });
            }
        }
    }
    Ok(g)
}

/// Apply, then validate against the document. Rejects the batch if it introduces errors that
/// weren't already there (so an imperfect extracted graph can still be fixed by editing).
/// Returns the new graph and its warnings.
pub fn apply_and_validate(
    graph: &Graph,
    ops: &[EditOp],
    doc: Option<&Document>,
) -> Result<(Graph, Vec<Issue>), EditError> {
    let next = apply_ops(graph, ops)?;
    let before: HashSet<(&str, Option<String>)> = validate(graph, doc)
        .errors
        .into_iter()
        .map(|i| (i.code, i.item_id))
        .collect();
    let report = validate(&next, doc);
    let new_errors: Vec<Issue> = report
        .errors
        .into_iter()
        .filter(|i| !before.contains(&(i.code, i.item_id.clone())))
        .collect();
    if !new_errors.is_empty() {
        return Err(EditError::Invalid(new_errors));
    }
    Ok((next, report.warnings))
}

fn not_found(kind: &'static str, id: &str) -> EditError {
    EditError::NotFound {
        kind,
        id: id.to_string(),
    }
}

fn review_status_mut<'g>(g: &'g mut Graph, id: &str) -> Result<&'g mut ReviewStatus, EditError> {
    if let Some(n) = g.nodes.iter_mut().find(|n| n.id == id) {
        return Ok(&mut n.review_status);
    }
    g.edges
        .iter_mut()
        .find(|e| e.id == id)
        .map(|e| &mut e.review_status)
        .ok_or_else(|| not_found("item", id))
}

/// Merge `patch` into `item` through JSON, so field types are checked by serde. Marks the item
/// `edited` when its content actually changed and the patch doesn't set `review_status`.
fn patched<T: Serialize + serde::de::DeserializeOwned>(
    item: &T,
    id: &str,
    patch: &Map<String, Value>,
) -> Result<T, EditError> {
    let bad = |reason: String| EditError::BadPatch {
        id: id.to_string(),
        reason,
    };
    if patch.contains_key("id") {
        return Err(bad("the id can't be changed".into()));
    }
    let before = serde_json::to_value(item).map_err(|e| bad(e.to_string()))?;
    let Value::Object(mut obj) = before.clone() else {
        return Err(bad("not an object".into()));
    };
    for (k, v) in patch {
        obj.insert(k.clone(), v.clone());
    }
    if Value::Object(obj.clone()) != before && !patch.contains_key("review_status") {
        obj.insert("review_status".into(), Value::String("edited".into()));
    }
    serde_json::from_value(Value::Object(obj)).map_err(|e| bad(e.to_string()))
}
