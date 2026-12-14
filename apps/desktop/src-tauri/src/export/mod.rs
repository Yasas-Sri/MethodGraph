//! Exports (architecture.md `export/`; ADR 0001: renderings of the graph, never read back).
//! JSON is the whole graph, pretty-printed: the project's data, re-importable. Mermaid and DOT are
//! pictures of what the canvas shows: the phase filter applies and rejected items are hidden.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use crate::graph::types::{
    Contribution, Edge, EdgeType, Graph, Node, Phase, Provenance, ReviewStatus,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Json,
    Mermaid,
    Dot,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Format::Json => "json",
            Format::Mermaid => "mmd",
            Format::Dot => "dot",
        }
    }
}

/// ui-spec §3.3 phase filter: `all`, or only nodes of that phase (and `both`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhaseFilter {
    #[default]
    All,
    Training,
    Inference,
}

pub fn render(g: &Graph, format: Format, phase: PhaseFilter) -> String {
    match format {
        Format::Json => json(g),
        Format::Mermaid => mermaid(g, phase),
        Format::Dot => dot(g, phase),
    }
}

pub fn json(g: &Graph) -> String {
    // A graph always serializes; the fallback only keeps this function total.
    serde_json::to_string_pretty(g).unwrap_or_default() + "\n"
}

/// What the canvas shows with every stage expanded: nodes that aren't rejected (nor inside a
/// rejected stage) and pass the phase filter, plus the stages holding them; edges between them.
struct View<'a> {
    nodes: Vec<&'a Node>,
    edges: Vec<&'a Edge>,
}

impl<'a> View<'a> {
    fn new(g: &'a Graph, phase: PhaseFilter) -> Self {
        let by_id: HashMap<&str, &Node> = g.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        let ancestors = |n: &'a Node| {
            let mut chain: Vec<&'a Node> = vec![];
            let mut seen = HashSet::from([n.id.as_str()]);
            let mut cur = n.parent_id.as_deref().and_then(|p| by_id.get(p).copied());
            while let Some(p) = cur.filter(|p| seen.insert(p.id.as_str())) {
                chain.push(p);
                cur = p.parent_id.as_deref().and_then(|q| by_id.get(q).copied());
            }
            chain
        };
        let live = |n: &'a Node| {
            n.review_status != ReviewStatus::Rejected
                && n.parent_id.as_deref().is_none_or(|p| by_id.contains_key(p))
                && ancestors(n)
                    .iter()
                    .all(|a| a.review_status != ReviewStatus::Rejected)
        };
        let in_phase = |n: &Node| match phase {
            PhaseFilter::All => true,
            PhaseFilter::Training => matches!(n.phase, Phase::Training | Phase::Both),
            PhaseFilter::Inference => matches!(n.phase, Phase::Inference | Phase::Both),
        };
        let mut shown: HashSet<&str> = HashSet::new();
        for n in g.nodes.iter().filter(|n| live(n) && in_phase(n)) {
            shown.insert(&n.id);
            shown.extend(ancestors(n).iter().map(|a| a.id.as_str()));
        }
        let nodes = g
            .nodes
            .iter()
            .filter(|n| shown.contains(n.id.as_str()))
            .collect();
        let edges = g
            .edges
            .iter()
            .filter(|e| {
                e.review_status != ReviewStatus::Rejected
                    && shown.contains(e.source.as_str())
                    && shown.contains(e.target.as_str())
            })
            .collect();
        View { nodes, edges }
    }

    fn children(&self, parent: Option<&str>) -> Vec<&'a Node> {
        self.nodes
            .iter()
            .filter(|n| n.parent_id.as_deref() == parent)
            .copied()
            .collect()
    }

    /// A stage is drawn as a box (subgraph / cluster) when it holds shown nodes.
    fn is_group(&self, n: &Node) -> bool {
        self.nodes
            .iter()
            .any(|c| c.parent_id.as_deref() == Some(n.id.as_str()))
    }
}

fn label(n: &Node) -> String {
    if n.contribution == Contribution::Novel {
        format!("{} ★", n.name)
    } else {
        n.name.clone()
    }
}

fn tag(t: EdgeType) -> &'static str {
    match t {
        EdgeType::DataFlow => "",
        EdgeType::Sequence => "then",
        EdgeType::TrainedWith => "trained with",
        EdgeType::ConfiguredBy => "configured by",
        EdgeType::EvaluatedBy => "evaluated by",
        EdgeType::ComparedAgainst => "compared against",
        EdgeType::DerivedFrom => "derived from",
        EdgeType::RelatedTo => "related to",
    }
}

/// Edge text: the label for data flow; the relation (and label) for the other types.
fn edge_text(e: &Edge) -> String {
    match (tag(e.edge_type), e.label.trim()) {
        ("", l) => l.to_string(),
        (t, "") => t.to_string(),
        (t, l) => format!("{t}: {l}"),
    }
}

// ---- Mermaid ------------------------------------------------------------------------------

/// Words Mermaid's flowchart grammar reserves; such an id gets a trailing underscore.
const MERMAID_RESERVED: [&str; 8] = [
    "end",
    "graph",
    "subgraph",
    "flowchart",
    "style",
    "class",
    "classDef",
    "click",
];

fn mermaid_id(id: &str) -> String {
    if MERMAID_RESERVED.contains(&id) {
        format!("{id}_")
    } else {
        id.to_string()
    }
}

/// Text inside `"…"`: Mermaid's entity codes for the characters its parser would trip on.
fn mermaid_text(s: &str) -> String {
    s.replace('"', "#quot;")
        .replace('|', "#124;")
        .replace('<', "#lt;")
        .replace('>', "#gt;")
        .replace(['\n', '\r'], " ")
}

/// `flowchart LR`; stages are subgraphs, inferred nodes dashed, inferred edges dotted, ★ marks
/// what's new in the paper.
pub fn mermaid(g: &Graph, phase: PhaseFilter) -> String {
    let view = View::new(g, phase);
    let mut out = String::from("flowchart LR\n");
    fn emit(view: &View, parent: Option<&str>, depth: usize, out: &mut String) {
        let pad = "  ".repeat(depth);
        for n in view.children(parent) {
            let (id, text) = (mermaid_id(&n.id), mermaid_text(&label(n)));
            if view.is_group(n) {
                out.push_str(&format!("{pad}subgraph {id}[\"{text}\"]\n"));
                out.push_str(&format!("{pad}  direction LR\n"));
                emit(view, Some(&n.id), depth + 1, out);
                out.push_str(&format!("{pad}end\n"));
            } else {
                out.push_str(&format!("{pad}{id}[\"{text}\"]\n"));
            }
        }
    }
    emit(&view, None, 1, &mut out);
    for e in &view.edges {
        let arrow = if e.provenance == Provenance::Inferred {
            "-.->"
        } else {
            "-->"
        };
        let text = edge_text(e);
        let text = if text.is_empty() {
            String::new()
        } else {
            format!("|\"{}\"|", mermaid_text(&text))
        };
        out.push_str(&format!(
            "  {} {arrow}{text} {}\n",
            mermaid_id(&e.source),
            mermaid_id(&e.target)
        ));
    }
    let inferred: Vec<String> = view
        .nodes
        .iter()
        .filter(|n| n.provenance == Provenance::Inferred)
        .map(|n| mermaid_id(&n.id))
        .collect();
    if !inferred.is_empty() {
        out.push_str("  classDef inferred stroke-dasharray: 5 5\n");
        out.push_str(&format!("  class {} inferred\n", inferred.join(",")));
    }
    out
}

// ---- DOT ----------------------------------------------------------------------------------

fn dot_text(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\n', '\r'], " ")
}

/// Graphviz `digraph`, left to right; stages are clusters. An edge can't end at a cluster, so
/// each cluster holds an invisible anchor (`<stage id>`) that edges to the stage attach to, with
/// `lhead`/`ltail` clipping them at the cluster's border.
pub fn dot(g: &Graph, phase: PhaseFilter) -> String {
    let view = View::new(g, phase);
    let mut out = String::from(
        "digraph methodgraph {\n  rankdir=LR;\n  compound=true;\n  node [shape=box, style=rounded];\n",
    );
    fn emit(view: &View, parent: Option<&str>, depth: usize, out: &mut String) {
        let pad = "  ".repeat(depth);
        for n in view.children(parent) {
            let text = dot_text(&label(n));
            if view.is_group(n) {
                out.push_str(&format!("{pad}subgraph \"cluster_{}\" {{\n", n.id));
                let style = if n.provenance == Provenance::Inferred {
                    "rounded,dashed"
                } else {
                    "rounded"
                };
                out.push_str(&format!(
                    "{pad}  label=\"{text}\";\n{pad}  style=\"{style}\";\n"
                ));
                out.push_str(&format!(
                    "{pad}  \"{}\" [shape=point, style=invis, width=0, height=0, label=\"\"];\n",
                    n.id
                ));
                emit(view, Some(&n.id), depth + 1, out);
                out.push_str(&format!("{pad}}}\n"));
            } else {
                let style = if n.provenance == Provenance::Inferred {
                    ", style=\"rounded,dashed\""
                } else {
                    ""
                };
                out.push_str(&format!("{pad}\"{}\" [label=\"{text}\"{style}];\n", n.id));
            }
        }
    }
    emit(&view, None, 1, &mut out);
    let groups: HashSet<&str> = view
        .nodes
        .iter()
        .filter(|n| view.is_group(n))
        .map(|n| n.id.as_str())
        .collect();
    for e in &view.edges {
        let mut attrs = vec![];
        let text = edge_text(e);
        if !text.is_empty() {
            attrs.push(format!("label=\"{}\"", dot_text(&text)));
        }
        if e.provenance == Provenance::Inferred {
            attrs.push("style=dashed".into());
        }
        if groups.contains(e.source.as_str()) {
            attrs.push(format!("ltail=\"cluster_{}\"", e.source));
        }
        if groups.contains(e.target.as_str()) {
            attrs.push(format!("lhead=\"cluster_{}\"", e.target));
        }
        let attrs = if attrs.is_empty() {
            String::new()
        } else {
            format!(" [{}]", attrs.join(", "))
        };
        out.push_str(&format!("  \"{}\" -> \"{}\"{attrs};\n", e.source, e.target));
    }
    out.push_str("}\n");
    out
}
