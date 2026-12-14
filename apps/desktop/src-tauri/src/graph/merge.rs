//! Re-extraction merge (extraction-pipeline.md §8): fold a new run's candidate into the current
//! graph without destroying user work (CLAUDE.md rule 6). Pure; `GraphStore` writes the result.
//!
//! | existing item              | new run has a match? | result                                   |
//! |----------------------------|----------------------|------------------------------------------|
//! | accepted / edited          | any                  | keep unchanged (report it if it differs) |
//! | user_added                 | any                  | keep unchanged                           |
//! | rejected                   | any                  | keep rejected                            |
//! | unreviewed                 | yes                  | replace with the new version, same id    |
//! | unreviewed                 | no                   | remove (report it)                       |
//! | — (new item, no match)     |                      | add as unreviewed                        |
//!
//! An unreviewed node that a kept item still points at (edge endpoint or parent) is kept, so a
//! kept item never dangles. Candidate evidence ids that collide are renumbered; evidence nobody
//! references any more is dropped. The checklist keeps what either run found (one item per key:
//! a value both runs found differently keeps both values and both runs' quotes).

use std::collections::{HashMap, HashSet};

use super::types::{
    Edge, Evidence, Graph, MergeReport, Node, Provenance, ReproItem, ReproStatus, ReviewStatus,
    RevisionReason,
};

/// E5 match key: lowercase, ASCII punctuation → space, drop "the/our/proposed", no spaces.
pub fn name_key(name: &str) -> String {
    let spaced: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_punctuation() { ' ' } else { c })
        .collect();
    spaced
        .split_whitespace()
        .filter(|w| !matches!(*w, "the" | "our" | "proposed"))
        .collect()
}

/// E5: same type, and the name (or an alias) of one equals the name of the other. Also the same
/// id: extraction ids come from the model's name, so a node the user renamed still matches the
/// run's version of it.
fn same_node(a: &Node, b: &Node) -> bool {
    if a.node_type != b.node_type {
        return false;
    }
    let (ka, kb) = (name_key(&a.name), name_key(&b.name));
    a.id == b.id
        || ka == kb
        || a.aliases.iter().any(|x| name_key(x) == kb)
        || b.aliases.iter().any(|x| name_key(x) == ka)
}

fn protected(provenance: Provenance, status: ReviewStatus) -> bool {
    provenance == Provenance::UserAdded
        || matches!(status, ReviewStatus::Accepted | ReviewStatus::Edited)
}

#[derive(Clone, Copy, PartialEq)]
enum Fate {
    Keep,
    Replace(usize),
    Remove,
}

/// For each existing item, the first unused new item that matches it.
fn match_items<T>(old: &[T], new: &[T], same: impl Fn(&T, &T) -> bool) -> Vec<Option<usize>> {
    let mut used = HashSet::new();
    old.iter()
        .map(|o| {
            let j = (0..new.len()).find(|j| !used.contains(j) && same(o, &new[*j]))?;
            used.insert(j);
            Some(j)
        })
        .collect()
}

fn fates(matches: &[Option<usize>], keep: impl Fn(usize) -> bool) -> Vec<Fate> {
    matches
        .iter()
        .enumerate()
        .map(|(i, m)| match (keep(i), m) {
            (true, _) => Fate::Keep,
            (false, Some(j)) => Fate::Replace(*j),
            (false, None) => Fate::Remove,
        })
        .collect()
}

/// `base`, or `base_2`, `base_3`… — the first not in `used`.
fn free_id(base: &str, used: &HashSet<String>) -> String {
    if !used.contains(base) {
        return base.to_string();
    }
    (2..)
        .map(|i| format!("{base}_{i}"))
        .find(|id| !used.contains(id))
        .unwrap_or_default()
}

/// `<prefix>NN` one past the highest number in `used`.
fn next_numbered(prefix: &str, used: &HashSet<String>) -> String {
    let max = used
        .iter()
        .filter_map(|id| id.strip_prefix(prefix)?.parse::<u32>().ok())
        .max()
        .unwrap_or(0);
    (max + 1..)
        .map(|i| format!("{prefix}{i:02}"))
        .find(|id| !used.contains(id))
        .unwrap_or_default()
}

/// The content a reviewer sees: what's left after ids, evidence and review metadata.
fn node_content(n: &Node) -> Node {
    let mut n = n.clone();
    n.id.clear();
    n.evidence_ids.clear();
    n.provenance = Provenance::Inferred;
    n.confidence = None;
    n.review_status = ReviewStatus::Unreviewed;
    n.extraction_run_id = None;
    n.user_note = None;
    for a in &mut n.attributes {
        a.evidence_ids.clear();
        a.provenance = Provenance::Inferred;
    }
    for s in &mut n.notation {
        s.evidence_ids.clear();
    }
    n
}

fn same_evidence(a: &Evidence, b: &Evidence) -> bool {
    Evidence {
        id: String::new(),
        ..a.clone()
    } == Evidence {
        id: String::new(),
        ..b.clone()
    }
}

fn remap(ids: &mut [String], map: &HashMap<String, String>) {
    for id in ids {
        if let Some(to) = map.get(id) {
            *id = to.clone();
        }
    }
}

fn remap_node_evidence(n: &mut Node, map: &HashMap<String, String>) {
    remap(&mut n.evidence_ids, map);
    for a in &mut n.attributes {
        remap(&mut a.evidence_ids, map);
    }
    for s in &mut n.notation {
        remap(&mut s.evidence_ids, map);
    }
}

/// Merge `candidate` (a new run) into `current`. The result's revision is the candidate's with
/// reason `re_extraction` and the report; the caller numbers it.
pub fn merge(current: &Graph, candidate: &Graph) -> (Graph, MergeReport) {
    let mut report = MergeReport::default();
    let (old_nodes, new_nodes) = (&current.nodes, &candidate.nodes);

    // Nodes: match, then decide each existing node's fate.
    let node_match = match_items(old_nodes, new_nodes, same_node);
    let mut node_fate = fates(&node_match, |i| {
        let n = &old_nodes[i];
        protected(n.provenance, n.review_status) || n.review_status == ReviewStatus::Rejected
    });

    // Candidate node id → merged id: matched ones take the existing id, new ones a free id.
    let mut node_id: HashMap<String, String> = HashMap::new();
    for (i, m) in node_match.iter().enumerate() {
        if let Some(j) = m {
            node_id.insert(new_nodes[*j].id.clone(), old_nodes[i].id.clone());
        }
    }
    let matched_new: HashSet<usize> = node_match.iter().flatten().copied().collect();
    let mut taken: HashSet<String> = old_nodes.iter().map(|n| n.id.clone()).collect();
    let mut added_nodes = vec![];
    for (j, n) in new_nodes.iter().enumerate() {
        if !matched_new.contains(&j) {
            let id = free_id(&n.id, &taken);
            taken.insert(id.clone());
            node_id.insert(n.id.clone(), id);
            added_nodes.push(j);
        }
    }

    // Edges: candidate endpoints in merged ids; a match is (source, target, type).
    let new_edges: Vec<Edge> = candidate
        .edges
        .iter()
        .filter_map(|e| {
            let source = node_id.get(&e.source)?.clone();
            let target = node_id.get(&e.target)?.clone();
            (source != target).then(|| Edge {
                source,
                target,
                ..e.clone()
            })
        })
        .collect();
    let edge_match = match_items(&current.edges, &new_edges, |a, b| {
        a.source == b.source && a.target == b.target && a.edge_type == b.edge_type
    });
    let edge_fate = fates(&edge_match, |i| {
        let e = &current.edges[i];
        protected(e.provenance, e.review_status) || e.review_status == ReviewStatus::Rejected
    });
    let matched_edges: HashSet<usize> = edge_match.iter().flatten().copied().collect();

    // A kept item never dangles: rescue removed nodes it points at, up the parent chain.
    let index: HashMap<&str, usize> = old_nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), i))
        .collect();
    let mut needed: Vec<String> = vec![];
    for (i, f) in node_fate.iter().enumerate() {
        match f {
            Fate::Keep => needed.extend(old_nodes[i].parent_id.clone()),
            Fate::Replace(j) => needed.extend(
                new_nodes[*j]
                    .parent_id
                    .as_ref()
                    .and_then(|p| node_id.get(p).cloned()),
            ),
            Fate::Remove => {}
        }
    }
    for (i, f) in edge_fate.iter().enumerate() {
        if *f == Fate::Keep {
            needed.extend([
                current.edges[i].source.clone(),
                current.edges[i].target.clone(),
            ]);
        }
    }
    for (j, e) in new_edges.iter().enumerate() {
        if !matched_edges.contains(&j) {
            needed.extend([e.source.clone(), e.target.clone()]);
        }
    }
    for &j in &added_nodes {
        needed.extend(
            new_nodes[j]
                .parent_id
                .as_ref()
                .and_then(|p| node_id.get(p).cloned()),
        );
    }
    while let Some(id) = needed.pop() {
        if let Some(&i) = index.get(id.as_str())
            && node_fate[i] == Fate::Remove
        {
            node_fate[i] = Fate::Keep;
            needed.extend(old_nodes[i].parent_id.clone());
        }
    }

    // Candidate evidence → merged ids: identical to an existing quote → that id; else its own id
    // if free, else the next free `ev_NN`.
    let mut ev_used: HashSet<String> = current.evidence.iter().map(|e| e.id.clone()).collect();
    let mut ev_id: HashMap<String, String> = HashMap::new();
    let mut new_evidence = vec![];
    for e in &candidate.evidence {
        if let Some(same) = current.evidence.iter().find(|o| same_evidence(o, e)) {
            ev_id.insert(e.id.clone(), same.id.clone());
            continue;
        }
        let id = if ev_used.contains(&e.id) {
            next_numbered("ev_", &ev_used)
        } else {
            e.id.clone()
        };
        ev_used.insert(id.clone());
        ev_id.insert(e.id.clone(), id.clone());
        new_evidence.push(Evidence { id, ..e.clone() });
    }
    let from_candidate = |n: &Node, id: &str| {
        let mut n = n.clone();
        n.id = id.to_string();
        n.parent_id = n.parent_id.and_then(|p| node_id.get(&p).cloned());
        remap_node_evidence(&mut n, &ev_id);
        n.review_status = ReviewStatus::Unreviewed;
        n
    };

    let mut nodes = vec![];
    for (i, f) in node_fate.iter().enumerate() {
        let old = &old_nodes[i];
        match f {
            Fate::Keep => {
                let differs = node_match[i].is_some_and(|j| {
                    let new = from_candidate(&new_nodes[j], &old.id);
                    node_content(&new) != node_content(old)
                });
                if differs && protected(old.provenance, old.review_status) {
                    report.kept.push(old.id.clone());
                }
                nodes.push(old.clone());
            }
            Fate::Replace(j) => {
                report.replaced.push(old.id.clone());
                nodes.push(from_candidate(&new_nodes[*j], &old.id));
            }
            Fate::Remove => report.removed.push(old.id.clone()),
        }
    }
    for &j in &added_nodes {
        let id = &node_id[&new_nodes[j].id];
        report.added.push(id.clone());
        nodes.push(from_candidate(&new_nodes[j], id));
    }

    let live: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let mut edge_ids: HashSet<String> = current.edges.iter().map(|e| e.id.clone()).collect();
    let mut edges = vec![];
    let from_new = |e: &Edge, id: &str| {
        let mut e = e.clone();
        e.id = id.to_string();
        remap(&mut e.evidence_ids, &ev_id);
        e.review_status = ReviewStatus::Unreviewed;
        e
    };
    for (i, f) in edge_fate.iter().enumerate() {
        let old = &current.edges[i];
        match f {
            Fate::Keep => {
                let differs = edge_match[i].is_some_and(|j| new_edges[j].label != old.label);
                if differs && protected(old.provenance, old.review_status) {
                    report.kept.push(old.id.clone());
                }
                edges.push(old.clone());
            }
            Fate::Replace(j) => {
                report.replaced.push(old.id.clone());
                edges.push(from_new(&new_edges[*j], &old.id));
            }
            Fate::Remove => report.removed.push(old.id.clone()),
        }
    }
    for (j, e) in new_edges.iter().enumerate() {
        if matched_edges.contains(&j)
            || !live.contains(e.source.as_str())
            || !live.contains(e.target.as_str())
        {
            continue;
        }
        let id = if edge_ids.contains(&e.id) {
            next_numbered("e_", &edge_ids)
        } else {
            e.id.clone()
        };
        edge_ids.insert(id.clone());
        report.added.push(id.clone());
        edges.push(from_new(e, &id));
    }

    let new_checklist: Vec<ReproItem> = candidate
        .reproducibility
        .iter()
        .map(|r| {
            let mut r = r.clone();
            remap(&mut r.evidence_ids, &ev_id);
            r.node_ids = r
                .node_ids
                .iter()
                .filter_map(|id| node_id.get(id).cloned())
                .collect();
            r
        })
        .collect();
    let mut reproducibility = merge_checklist(&current.reproducibility, new_checklist);
    for r in &mut reproducibility {
        r.node_ids.retain(|id| live.contains(id.as_str()));
    }

    // Keep the evidence something still cites: existing first, then the new run's.
    let mut cited: HashSet<&str> = HashSet::new();
    for n in &nodes {
        cited.extend(n.evidence_ids.iter().map(String::as_str));
        for a in &n.attributes {
            cited.extend(a.evidence_ids.iter().map(String::as_str));
        }
        for s in &n.notation {
            cited.extend(s.evidence_ids.iter().map(String::as_str));
        }
    }
    for e in &edges {
        cited.extend(e.evidence_ids.iter().map(String::as_str));
    }
    for r in &reproducibility {
        cited.extend(r.evidence_ids.iter().map(String::as_str));
    }
    let evidence: Vec<Evidence> = current
        .evidence
        .iter()
        .chain(&new_evidence)
        .filter(|e| cited.contains(e.id.as_str()))
        .cloned()
        .collect();

    let layout = current.layout.clone().map(|mut l| {
        l.positions.retain(|id, _| live.contains(id.as_str()));
        l.collapsed.retain(|id| live.contains(id.as_str()));
        l
    });

    let mut revision = candidate.revision.clone();
    revision.reason = RevisionReason::ReExtraction;
    revision.merge_report = Some(report.clone());
    let merged = Graph {
        schema_version: current.schema_version.clone(),
        graph_id: current.graph_id.clone(),
        paper: current.paper.clone(),
        nodes,
        edges,
        evidence,
        reproducibility,
        revision,
        layout,
    };
    (merged, report)
}

fn found(r: &ReproItem) -> bool {
    r.status != ReproStatus::NotFound
}

fn union(into: &mut Vec<String>, more: &[String]) {
    for x in more {
        if !into.contains(x) {
            into.push(x.clone());
        }
    }
}

/// One item per (key, label): whatever either run found. Two different found values become one
/// item holding both values and both runs' quotes; nothing is invented.
fn merge_checklist(old: &[ReproItem], new: Vec<ReproItem>) -> Vec<ReproItem> {
    let same = |a: &ReproItem, b: &ReproItem| a.key == b.key && a.label == b.label;
    let mut out: Vec<ReproItem> = new
        .into_iter()
        .map(|n| {
            let Some(o) = old.iter().find(|o| same(o, &n)) else {
                return n;
            };
            match (found(o), found(&n)) {
                (true, false) => o.clone(),
                (false, _) => n,
                (true, true) => {
                    let (ov, nv) = (o.value.clone().unwrap_or_default(), n.value.clone());
                    let mut m = n;
                    if nv.as_deref().map(|v| v.trim().to_lowercase())
                        != Some(ov.trim().to_lowercase())
                    {
                        m.value = Some(format!("{}; {}", ov, nv.unwrap_or_default()));
                        if o.status != ReproStatus::Found {
                            m.status = ReproStatus::Partial;
                        }
                    }
                    union(&mut m.evidence_ids, &o.evidence_ids);
                    union(&mut m.node_ids, &o.node_ids);
                    m
                }
            }
        })
        .collect();
    for o in old {
        if !out.iter().any(|n| same(n, o)) {
            out.push(o.clone());
        }
    }
    out
}
