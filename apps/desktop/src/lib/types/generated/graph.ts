/* GENERATED from schemas/graph.schema.json — do not edit. Run scripts/gen_types.sh. */

/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "id".
 */
export type Id = string;
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "node_type".
 */
export type NodeType =
  | "dataset"
  | "preprocessing"
  | "augmentation"
  | "model"
  | "component"
  | "algorithm"
  | "representation"
  | "training"
  | "objective"
  | "optimizer"
  | "evaluation"
  | "metric"
  | "baseline"
  | "output"
  | "stage"
  | "other";
/**
 * explicit = stated in the paper and backed by verified evidence; inferred = system interpretation; user_added = entered by a person.
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "provenance".
 */
export type Provenance = "explicit" | "inferred" | "user_added";
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "evidence_ids".
 */
export type EvidenceIds = Id[];
/**
 * Extraction signal for prioritising review. Not a correctness guarantee.
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "confidence".
 */
export type Confidence = number | null;
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "review_status".
 */
export type ReviewStatus = "unreviewed" | "accepted" | "rejected" | "edited";
/**
 * Use data_flow when the source's output is consumed by the target; use sequence only for ordering without data handoff. See docs/graph-schema.md tie-break rules. Containment is expressed with node.parent_id, not edges.
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "edge_type".
 */
export type EdgeType =
  | "data_flow"
  | "sequence"
  | "trained_with"
  | "configured_by"
  | "evaluated_by"
  | "compared_against"
  | "derived_from"
  | "related_to";

/**
 * Source of truth for one paper's methodology graph. Version 1.0. See docs/graph-schema.md for semantics and the semantic validation rules (V-codes) that JSON Schema cannot express.
 */
export interface Graph {
  schema_version: "1.0";
  graph_id: Id;
  paper: Paper;
  nodes: Node[];
  edges: Edge[];
  evidence: Evidence[];
  reproducibility: ReproItem[];
  revision: Revision;
  layout?: Layout;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "paper".
 */
export interface Paper {
  paper_id: Id;
  title: string;
  authors?: string[];
  year?: number | null;
  arxiv_id?: string | null;
  doi?: string | null;
  source_sha256: string;
  /**
   * id of the normalized document this graph's evidence points into
   */
  document_id: string;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "node".
 */
export interface Node {
  id: Id;
  type: NodeType;
  name: string;
  /**
   * Other phrases the paper uses for this item, verbatim.
   */
  aliases?: string[];
  description: string;
  /**
   * Hierarchy for overview-to-detail. null = top level. Parent must be a node (usually type 'stage' or 'model').
   */
  parent_id: Id | null;
  /**
   * novel = introduced by this paper; reused = taken from prior work; unknown = paper does not make it clear.
   */
  contribution: "novel" | "reused" | "unknown";
  /**
   * Citation as it appears in the paper, e.g. 'Robertson and Zaragoza, 2009' or '[12]'. Only when contribution = reused.
   */
  reused_from?: string | null;
  phase: "training" | "inference" | "both" | "unknown";
  inputs: string[];
  outputs: string[];
  attributes: Attribute[];
  notation: Notation[];
  missing: Missing[];
  provenance: Provenance;
  confidence: Confidence;
  review_status: ReviewStatus;
  evidence_ids: EvidenceIds;
  extraction_run_id?: string | null;
  user_note?: string | null;
}
/**
 * A reported setting on a node, e.g. learning rate, top-k, embedding size. Hyperparameters are attributes, not nodes.
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "attribute".
 */
export interface Attribute {
  key: string;
  value: string | number | boolean;
  unit?: string | null;
  provenance: Provenance;
  evidence_ids: EvidenceIds;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "notation".
 */
export interface Notation {
  /**
   * As written, LaTeX allowed, e.g. \tau or s_{dense}(q,d)
   */
  symbol: string;
  meaning: string;
  evidence_ids: EvidenceIds;
}
/**
 * Something a reader would expect for this node that the paper does not state. Never filled with a default.
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "missing".
 */
export interface Missing {
  field: string;
  note: string;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "edge".
 */
export interface Edge {
  id: Id;
  source: Id;
  target: Id;
  type: EdgeType;
  /**
   * What flows or how they relate, e.g. 'top-100 passages'. Required (may be empty string) so the UI can show it consistently.
   */
  label: string;
  provenance: Provenance;
  confidence: Confidence;
  review_status: ReviewStatus;
  evidence_ids: EvidenceIds;
  extraction_run_id?: string | null;
  user_note?: string | null;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "evidence".
 */
export interface Evidence {
  id: Id;
  kind: "text" | "equation" | "figure" | "table" | "caption" | "manual";
  /**
   * Block in the normalized document. null only for kind=manual with no block.
   */
  block_id: Id | null;
  /**
   * Short verbatim excerpt (<= 300 chars). Must be found in the referenced block; see V-rules.
   */
  quote: string;
  page: number | null;
  section: string | null;
  /**
   * Offset of quote inside block.text
   */
  char_start: number | null;
  char_end: number | null;
  bbox: Bbox | null;
  /**
   * exact = quote found verbatim after whitespace normalisation; fuzzy = found with high similarity; failed = not found; manual = attached by a user.
   */
  verification: "exact" | "fuzzy" | "failed" | "manual";
}
/**
 * PDF user-space points, origin top-left of the page (converted from PDF bottom-left at parse time).
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "bbox".
 */
export interface Bbox {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "repro_item".
 */
export interface ReproItem {
  key:
    | "datasets"
    | "dataset_splits"
    | "preprocessing"
    | "model_architecture"
    | "model_size"
    | "objective"
    | "optimizer"
    | "learning_rate"
    | "lr_schedule"
    | "batch_size"
    | "training_steps_or_epochs"
    | "stopping_criterion"
    | "random_seeds"
    | "hardware"
    | "training_time"
    | "evaluation_metrics"
    | "baselines"
    | "code_availability"
    | "data_availability"
    | "other";
  /**
   * Human label when key = other
   */
  label?: string | null;
  status: "found" | "partial" | "not_found";
  /**
   * null when not_found. Never a guessed default.
   */
  value: string | null;
  node_ids?: Id[];
  evidence_ids: EvidenceIds;
}
/**
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "revision".
 */
export interface Revision {
  number: number;
  created_at: string;
  reason: "initial_extraction" | "re_extraction" | "user_edit" | "import" | "migration" | "manual_creation";
  parent_revision?: number | null;
  extraction_run_id?: string | null;
  /**
   * Set on re_extraction revisions: what the merge with the existing graph did (extraction-pipeline.md §8). Ids of nodes and edges.
   */
  merge_report?: {
    /**
     * Reviewed or user items the new run had a different version of; left unchanged.
     */
    kept: string[];
    /**
     * Unreviewed items replaced by the new run's version (same id).
     */
    replaced: string[];
    /**
     * Unreviewed items the new run no longer has.
     */
    removed: string[];
    /**
     * New items, added as unreviewed.
     */
    added: string[];
  } | null;
}
/**
 * Optional saved positions so manual layout survives reopen. Keyed by node id.
 *
 * This interface was referenced by `Graph`'s JSON-Schema
 * via the `definition` "layout".
 */
export interface Layout {
  positions?: {
    [k: string]: {
      x: number;
      y: number;
    };
  };
  collapsed?: Id[];
}
