"""E3: pick the blocks worth sending to the model, label them P1…Pn and batch them
(extraction-pipeline.md E3). Deterministic: no LLM."""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass
from pathlib import Path

from methodgraph_worker.fsutil import write_json_atomic
from methodgraph_worker.models.generated.document import Block, Document, Section

ROLE_SCORE = {"method": 3, "experiments": 2, "abstract": 1, "appendix": 1, "related_work": -5, "references": -5}
KEYWORDS = re.compile(
    r"\b(dataset|train|loss|optimizer|encoder|layer|we use|we propose|fine-tune|learning rate|batch size|"
    r"evaluate|baseline|metric|pipeline|stage)",
    re.I,
)
OVERVIEW_FIGURE = re.compile(r"^(Figure|Fig\.)\s*\d+.*\b(overview|pipeline|architecture|framework)\b", re.I | re.S)
CONTRIBUTIONS = re.compile(r"\bour (main |key )?contributions?\b|\bwe make the following contributions\b", re.I)
SKIPPED_KINDS = {"heading", "figure", "reference"}
MAX_TOTAL_WORDS = 12_000
MAX_WORDS_PER_CALL = 1_200


@dataclass(frozen=True)
class Passage:
    id: str
    block_id: str
    section: str  # section id
    page: int | None
    text: str
    label: str  # "§2.2 Hybrid First-Stage Retrieval"


@dataclass(frozen=True)
class Batch:
    id: str
    passages: list[Passage]

    def format(self) -> str:
        """The `{{passages}}` slot of a prompt."""
        return "\n\n".join(format_passage(p) for p in self.passages)


def format_passage(p: Passage) -> str:
    page = f" · page {p.page}" if p.page is not None else ""
    return f"[{p.id}] block={p.block_id} · {p.label}{page}\n{p.text}"


def words(text: str) -> int:
    return len(text.split())


def score(block: Block, section: Section | None) -> int:
    role = section.role.value if section else "other"
    s = ROLE_SCORE.get(role, 0)
    if KEYWORDS.search(block.text):
        s += 2
    if block.kind.value == "caption" and OVERVIEW_FIGURE.match(block.text):
        s += 2
    if block.kind.value == "equation" and role == "method":
        s += 1
    if role == "introduction" and CONTRIBUTIONS.search(block.text):
        s += 3
    return s


def select(doc: Document, max_total_words: int = MAX_TOTAL_WORDS) -> list[Passage]:
    """Blocks scoring ≥ 2, plus every method equation and caption; over the word cap, the lowest
    scores go first (later blocks first among equals). Labelled P1…Pn in reading order."""
    sections = {s.id.root: s for s in doc.sections}
    kept: list[tuple[int, int, Block]] = []  # (score, reading position, block)
    for pos, b in enumerate(doc.blocks):
        if b.kind.value in SKIPPED_KINDS or not b.text.strip():
            continue
        sec = sections.get(b.section_id.root) if b.section_id else None
        s = score(b, sec)
        in_method = sec is not None and sec.role.value == "method"
        if s >= 2 or (in_method and b.kind.value in {"equation", "caption"}):
            kept.append((s, pos, b))
    total = sum(words(b.text) for _, _, b in kept)
    for item in sorted(kept, key=lambda k: (k[0], -k[1])):
        if total <= max_total_words:
            break
        kept.remove(item)
        total -= words(item[2].text)
    kept.sort(key=lambda k: k[1])
    return [
        Passage(
            f"P{i}", b.id.root, b.section_id.root if b.section_id else "", b.page, b.text, section_label(sections, b)
        )
        for i, (_, _, b) in enumerate(kept, 1)
    ]


def section_label(sections: dict[str, Section], b: Block) -> str:
    sec = sections.get(b.section_id.root) if b.section_id else None
    if sec is None:
        return "§(no section)"
    return f"§{sec.number} {sec.heading}" if sec.number else f"§{sec.heading}"


def _top(sections: dict[str, Section], section_id: str) -> str:
    sec = sections.get(section_id)
    while sec is not None and sec.parent_id is not None and sec.parent_id.root in sections:
        sec = sections[sec.parent_id.root]
    return sec.id.root if sec else section_id


def batch(doc: Document, passages: list[Passage], max_words_per_call: int = MAX_WORDS_PER_CALL) -> list[Batch]:
    """Consecutive passages of the same top-level section, ≤ `max_words_per_call` words per batch.
    A block is never split: one longer than the cap is a batch of its own."""
    sections = {s.id.root: s for s in doc.sections}
    groups: list[list[Passage]] = []
    prev_top, size = None, 0
    for p in passages:
        top, n = _top(sections, p.section), words(p.text)
        if not groups or top != prev_top or size + n > max_words_per_call:
            groups.append([])
            size = 0
        groups[-1].append(p)
        prev_top, size = top, size + n
    return [Batch(f"B{i}", g) for i, g in enumerate(groups, 1)]


def save(path: Path, passages: list[Passage], batches: list[Batch], checklist: list[Passage] | None = None) -> None:
    """`passages.json` in the run folder: `{id, block_id, section, page, text}` per passage, which
    passages each batch (B1…) holds, and E9's wider selection (R1…), so raw responses can be traced
    back."""

    def rows(ps: list[Passage]) -> list[dict[str, object]]:
        return [{k: v for k, v in asdict(p).items() if k != "label"} for p in ps]

    data: dict[str, object] = {
        "passages": rows(passages),
        "batches": [{"id": b.id, "passage_ids": [p.id for p in b.passages]} for b in batches],
    }
    if checklist is not None:
        data["checklist_passages"] = rows(checklist)
    write_json_atomic(path, data)
