# GENERATED from schemas/graph.schema.json — do not edit. Run scripts/gen_types.sh.

from __future__ import annotations

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel
from enum import Enum
from typing import Literal


class Id(RootModel[str]):
    root: str = Field(..., max_length=80, min_length=1, pattern="^[a-z][a-z0-9_]*$")


class Provenance(Enum):
    explicit = "explicit"
    inferred = "inferred"
    user_added = "user_added"


class ReviewStatus(Enum):
    unreviewed = "unreviewed"
    accepted = "accepted"
    rejected = "rejected"
    edited = "edited"


class Confidence(RootModel[float | None]):
    root: float | None = Field(
        ..., description="Extraction signal for prioritising review. Not a correctness guarantee.", ge=0.0, le=1.0
    )


class EvidenceIds(RootModel[list[Id]]):
    root: list[Id]


class Paper(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    paper_id: Id
    title: str = Field(..., min_length=1)
    authors: list[str] | None = None
    year: int | None = None
    arxiv_id: str | None = None
    doi: str | None = None
    source_sha256: str = Field(..., pattern="^[a-f0-9]{64}$")
    document_id: Id = Field(..., description="id of the normalized document this graph's evidence points into")


class NodeType(Enum):
    dataset = "dataset"
    preprocessing = "preprocessing"
    augmentation = "augmentation"
    model = "model"
    component = "component"
    algorithm = "algorithm"
    representation = "representation"
    training = "training"
    objective = "objective"
    optimizer = "optimizer"
    evaluation = "evaluation"
    metric = "metric"
    baseline = "baseline"
    output = "output"
    stage = "stage"
    other = "other"


class Attribute(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    key: str = Field(..., min_length=1)
    value: str | float | bool
    unit: str | None = None
    provenance: Provenance
    evidence_ids: EvidenceIds


class Notation(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    symbol: str = Field(..., description="As written, LaTeX allowed, e.g. \\tau or s_{dense}(q,d)", min_length=1)
    meaning: str = Field(..., min_length=1)
    evidence_ids: EvidenceIds


class Missing(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    field: str = Field(..., min_length=1)
    note: str


class Contribution(Enum):
    novel = "novel"
    reused = "reused"
    unknown = "unknown"


class Phase(Enum):
    training = "training"
    inference = "inference"
    both = "both"
    unknown = "unknown"


class Node(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Id
    type: NodeType
    name: str = Field(..., max_length=120, min_length=1)
    aliases: list[str] | None = Field(None, description="Other phrases the paper uses for this item, verbatim.")
    description: str = Field(..., max_length=600)
    parent_id: Id | None = Field(
        ...,
        description="Hierarchy for overview-to-detail. null = top level. Parent must be a node (usually type 'stage' or 'model').",
    )
    contribution: Contribution = Field(
        ...,
        description="novel = introduced by this paper; reused = taken from prior work; unknown = paper does not make it clear.",
    )
    reused_from: str | None = Field(
        None,
        description="Citation as it appears in the paper, e.g. 'Robertson and Zaragoza, 2009' or '[12]'. Only when contribution = reused.",
    )
    phase: Phase
    inputs: list[str]
    outputs: list[str]
    attributes: list[Attribute]
    notation: list[Notation]
    missing: list[Missing]
    provenance: Provenance
    confidence: Confidence | None
    review_status: ReviewStatus
    evidence_ids: EvidenceIds
    extraction_run_id: str | None = None
    user_note: str | None = None


class EdgeType(Enum):
    data_flow = "data_flow"
    sequence = "sequence"
    trained_with = "trained_with"
    configured_by = "configured_by"
    evaluated_by = "evaluated_by"
    compared_against = "compared_against"
    derived_from = "derived_from"
    related_to = "related_to"


class Edge(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Id
    source: Id
    target: Id
    type: EdgeType
    label: str = Field(
        ...,
        description="What flows or how they relate, e.g. 'top-100 passages'. Required (may be empty string) so the UI can show it consistently.",
        max_length=120,
    )
    provenance: Provenance
    confidence: Confidence | None
    review_status: ReviewStatus
    evidence_ids: EvidenceIds
    extraction_run_id: str | None = None
    user_note: str | None = None


class Bbox(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    page: int = Field(..., ge=1)
    x0: float
    y0: float
    x1: float
    y1: float


class Kind(Enum):
    text = "text"
    equation = "equation"
    figure = "figure"
    table = "table"
    caption = "caption"
    manual = "manual"


class Verification(Enum):
    exact = "exact"
    fuzzy = "fuzzy"
    failed = "failed"
    manual = "manual"


class Evidence(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Id
    kind: Kind
    block_id: Id | None = Field(
        ..., description="Block in the normalized document. null only for kind=manual with no block."
    )
    quote: str = Field(
        ...,
        description="Short verbatim excerpt (<= 300 chars). Must be found in the referenced block; see V-rules.",
        max_length=300,
    )
    page: int | None = Field(..., ge=1)
    section: str | None
    char_start: int | None = Field(..., description="Offset of quote inside block.text", ge=0)
    char_end: int | None = Field(..., ge=0)
    bbox: Bbox | None
    verification: Verification = Field(
        ...,
        description="exact = quote found verbatim after whitespace normalisation; fuzzy = found with high similarity; failed = not found; manual = attached by a user.",
    )


class Key(Enum):
    datasets = "datasets"
    dataset_splits = "dataset_splits"
    preprocessing = "preprocessing"
    model_architecture = "model_architecture"
    model_size = "model_size"
    objective = "objective"
    optimizer = "optimizer"
    learning_rate = "learning_rate"
    lr_schedule = "lr_schedule"
    batch_size = "batch_size"
    training_steps_or_epochs = "training_steps_or_epochs"
    stopping_criterion = "stopping_criterion"
    random_seeds = "random_seeds"
    hardware = "hardware"
    training_time = "training_time"
    evaluation_metrics = "evaluation_metrics"
    baselines = "baselines"
    code_availability = "code_availability"
    data_availability = "data_availability"
    other = "other"


class Status(Enum):
    found = "found"
    partial = "partial"
    not_found = "not_found"


class ReproItem(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    key: Key
    label: str | None = Field(None, description="Human label when key = other")
    status: Status
    value: str | None = Field(..., description="null when not_found. Never a guessed default.")
    node_ids: list[Id] | None = None
    evidence_ids: EvidenceIds


class Reason(Enum):
    initial_extraction = "initial_extraction"
    re_extraction = "re_extraction"
    user_edit = "user_edit"
    import_ = "import"
    migration = "migration"
    manual_creation = "manual_creation"


class MergeReport(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    kept: list[str] = Field(
        ..., description="Reviewed or user items the new run had a different version of; left unchanged."
    )
    replaced: list[str] = Field(..., description="Unreviewed items replaced by the new run's version (same id).")
    removed: list[str] = Field(..., description="Unreviewed items the new run no longer has.")
    added: list[str] = Field(..., description="New items, added as unreviewed.")


class Revision(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    number: int = Field(..., ge=1)
    created_at: AwareDatetime
    reason: Reason
    parent_revision: int | None = None
    extraction_run_id: str | None = None
    merge_report: MergeReport | None = Field(
        None,
        description="Set on re_extraction revisions: what the merge with the existing graph did (extraction-pipeline.md §8). Ids of nodes and edges.",
    )


class Positions(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    x: float
    y: float


class Layout(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    positions: dict[str, Positions] | None = None
    collapsed: list[Id] | None = None


class Graph(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    schema_version: Literal["1.0"]
    graph_id: Id
    paper: Paper
    nodes: list[Node]
    edges: list[Edge]
    evidence: list[Evidence]
    reproducibility: list[ReproItem]
    revision: Revision
    layout: Layout | None = None
