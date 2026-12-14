"""E9: the reproducibility checklist (extraction-pipeline.md E9; graph-schema.md §5). A wider
passage selection than E3, one validated model call, quote verification (E7), and the downgrade
rule: a found/partial item without a verified quote becomes not_found with no value. Never keep
an unverifiable value (CLAUDE.md rule 1)."""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from methodgraph_worker.extraction.llm import RawLog, call
from methodgraph_worker.extraction.merge import normalize
from methodgraph_worker.extraction.passages import SKIPPED_KINDS, Passage, format_passage, section_label, words
from methodgraph_worker.extraction.verify import Verifier
from methodgraph_worker.models.generated.document import Document
from methodgraph_worker.prompts import load
from methodgraph_worker.providers import Provider

RAW_FILE = "reproducibility.raw.json"
MAX_TOTAL_WORDS = 10_000
KEYS = (
    "datasets",
    "dataset_splits",
    "preprocessing",
    "model_architecture",
    "model_size",
    "objective",
    "optimizer",
    "learning_rate",
    "lr_schedule",
    "batch_size",
    "training_steps_or_epochs",
    "stopping_criterion",
    "random_seeds",
    "hardware",
    "training_time",
    "evaluation_metrics",
    "baselines",
    "code_availability",
    "data_availability",
)
ROLES = {"method", "experiments", "results", "appendix"}
EXCLUDED_ROLES = {"references", "related_work"}
# Outside those sections, blocks that may state a checklist item (code release, seeds, hardware…).
HINT = re.compile(
    r"\b(code|github|release[sd]?|publicly available|checkpoints?|seeds?|gpus?|tpus?|hours|hardware|"
    r"learning rate|batch size|epochs?|optimi[sz]er)\b",
    re.I,
)


def select(doc: Document, max_total_words: int = MAX_TOTAL_WORDS) -> list[Passage]:
    """Every method, experiments, results and appendix block, plus hint blocks from the rest of the
    paper (not references or related work). Over the cap, hint-only blocks go first, then the
    latest blocks. Labelled R1…Rn in reading order, so they can't be confused with E3's P ids."""
    sections = {s.id.root: s for s in doc.sections}
    kept: list[tuple[bool, int, Any]] = []  # (in a checklist section, reading position, block)
    for pos, b in enumerate(doc.blocks):
        if b.kind.value in SKIPPED_KINDS or not b.text.strip():
            continue
        sec = sections.get(b.section_id.root) if b.section_id else None
        role = sec.role.value if sec else "other"
        if role in EXCLUDED_ROLES:
            continue
        if role in ROLES or HINT.search(b.text):
            kept.append((role in ROLES, pos, b))
    total = sum(words(b.text) for _, _, b in kept)
    for item in sorted(kept, key=lambda k: (k[0], -k[1])):
        if total <= max_total_words:
            break
        kept.remove(item)
        total -= words(item[2].text)
    kept.sort(key=lambda k: k[1])
    return [
        Passage(
            f"R{i}", b.id.root, b.section_id.root if b.section_id else "", b.page, b.text, section_label(sections, b)
        )
        for i, (_, _, b) in enumerate(kept, 1)
    ]


def check(data: dict[str, Any]) -> list[str]:
    """What the schema can't express: each key exactly once, and not_found means no value and no
    evidence (a contradiction worth a repair call)."""
    out: list[str] = []
    seen = Counter(i["key"] for i in data["items"])
    out += [f"$.items: key '{k}' appears {n} times" for k, n in seen.items() if n > 1]
    out += [f"$.items: key '{k}' is missing" for k in KEYS if k not in seen]
    for n, i in enumerate(data["items"]):
        if i["status"] == "not_found" and (i["value"] is not None or i["evidence"]):
            out.append(f"$.items[{n}]: not_found must have value null and no evidence")
    return out


def _verified(e: dict[str, Any]) -> bool:
    return e["verification"] in ("exact", "fuzzy")


def link_nodes(value: str | None, nodes: list[dict[str, Any]]) -> list[str]:
    """Node ids whose name or an alias appears in the value as whole words (E5 normalization)."""
    if not value:
        return []
    text = f" {normalize(value)} "
    out = []
    for n in nodes:
        names = {normalize(x) for x in [n["name"], *n.get("aliases", [])]}
        if any(len(x) >= 3 and f" {x} " in text for x in names):
            out.append(n["id"])
    return out


@dataclass
class ChecklistResult:
    items: list[dict[str, Any]] = field(default_factory=list)  # graph items, `evidence` = verified quotes
    downgraded: list[str] = field(default_factory=list)  # keys found/partial without a verified quote
    quotes: dict[str, int] = field(default_factory=lambda: {"exact": 0, "fuzzy": 0, "failed": 0})
    repairs: int = 0
    failed: dict[str, Any] | None = None  # the call stayed invalid: no checklist at all


def apply_verification(raw: list[dict[str, Any]], verifier: Verifier, nodes: list[dict[str, Any]]) -> ChecklistResult:
    """Verify every quote and apply the downgrade rule; items in KEYS order."""
    result = ChecklistResult()
    counts: Counter[str] = Counter()
    for item in sorted(raw, key=lambda i: KEYS.index(i["key"])):
        evidence = [verifier.verify(e) for e in item["evidence"]]
        counts.update(e["verification"] for e in evidence)
        good = [e for e in evidence if _verified(e)]
        status, value = item["status"], (item["value"] or "").strip() or None
        if status != "not_found" and (not good or value is None):
            result.downgraded.append(item["key"])
            status, value, good = "not_found", None, []
        if status == "not_found":
            value, good = None, []
        result.items.append(
            {
                "key": item["key"],
                "status": status,
                "value": value,
                "node_ids": link_nodes(value, nodes),
                "evidence": good,
            }
        )
    result.quotes = {k: counts[k] for k in ("exact", "fuzzy", "failed")}
    return result


def extract_checklist(
    provider: Provider, doc: Document, nodes: list[dict[str, Any]], paper_title: str, run_dir: Path
) -> tuple[ChecklistResult, list[Passage]]:
    """`nodes`: the verified graph nodes (for `node_ids`). Returns the result and the passages sent."""
    passages = select(doc)
    text = "\n\n".join(format_passage(p) for p in passages)
    req = load("extract_reproducibility").render(paper_title=paper_title, passages=text)
    out = call(provider, req, "reproducibility", RawLog(run_dir / RAW_FILE), check)
    if out.data is None:
        failed = {"stage": "E9", "batch_id": "reproducibility", "problems": out.problems[:10]}
        return ChecklistResult(repairs=int(out.repaired), failed=failed), passages
    result = apply_verification(out.data["items"], Verifier(doc, passages), nodes)
    result.repairs = int(out.repaired)
    return result, passages
