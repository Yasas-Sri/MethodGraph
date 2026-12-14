"""E9 (P5-01): passage selection, response checks, the downgrade rule and node linking."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from methodgraph_worker.extraction.reproducibility import KEYS, apply_verification, check, link_nodes, select
from methodgraph_worker.extraction.verify import Verifier
from methodgraph_worker.models.generated.document import Document

REPO = Path(__file__).resolve().parents[3]
DOC = Document.model_validate(json.loads((REPO / "fixtures/papers/hyre-sample/normalized-document.json").read_text()))
PASSAGES = select(DOC)
VERIFIER = Verifier(DOC, PASSAGES)
NODES = [
    {"id": "optimizer_adamw", "name": "AdamW", "aliases": []},
    {"id": "comp_bm25", "name": "BM25 sparse retriever", "aliases": ["BM25"]},
    {"id": "metric_em", "name": "Exact match", "aliases": ["EM"]},  # alias too short to link
]


def item(key: str, status: str, value: str | None, *quotes: tuple[str, str]) -> dict[str, Any]:
    return {
        "key": key,
        "status": status,
        "value": value,
        "evidence": [{"passage_id": p, "quote": q} for p, q in quotes],
    }


def test_selection_is_wider_than_e3_and_skips_references() -> None:
    blocks = [p.block_id for p in PASSAGES]
    assert blocks[0] == "b_abs_1", "the abstract's code release sentence is a hint block"
    assert "b_1_1" not in blocks, "introduction without hints stays out"
    assert {"b_3_2", "b_4_1", "b_4_2", "b_eq_2"} <= set(blocks)
    assert [p.id for p in PASSAGES] == [f"R{i}" for i in range(1, len(PASSAGES) + 1)]
    assert select(DOC, max_total_words=60)[0].block_id != "b_abs_1", "over the cap, hint-only blocks go first"


def test_found_without_a_verified_quote_becomes_not_found() -> None:
    raw = [
        item("optimizer", "found", "AdamW", ("R11", "Both models are optimized with AdamW.")),
        item("random_seeds", "found", "seed 42", ("R11", "We use seed 42 for all runs.")),
        item("hardware", "partial", "GPUs, count not stated"),  # no quote at all
        item("batch_size", "partial", "   ", ("R11", "a batch size of 128")),  # verified, but no value
    ]
    result = apply_verification(raw, VERIFIER, NODES)
    by_key = {i["key"]: i for i in result.items}
    for key in ("random_seeds", "hardware", "batch_size"):
        assert by_key[key] == {"key": key, "status": "not_found", "value": None, "node_ids": [], "evidence": []}
    assert result.downgraded == ["batch_size", "random_seeds", "hardware"], "KEYS order"
    ok = by_key["optimizer"]
    assert (ok["status"], ok["value"], ok["node_ids"]) == ("found", "AdamW", ["optimizer_adamw"])
    assert [e["verification"] for e in ok["evidence"]] == ["exact"]
    assert result.quotes == {"exact": 2, "fuzzy": 0, "failed": 1}


def test_a_quote_cited_with_the_wrong_passage_id_still_verifies_in_its_section() -> None:
    raw = [item("learning_rate", "found", "2e-5", ("R10", "The dense encoder uses a learning rate of 2e-5"))]
    (result,) = apply_verification(raw, VERIFIER, NODES).items
    assert result["status"] == "found" and result["evidence"][0]["block_id"] == "b_3_2"


def test_check_wants_each_key_once_and_empty_not_found() -> None:
    items = [item(k, "not_found", None) for k in KEYS]
    assert check({"items": items}) == []
    items[1] = item("datasets", "not_found", "Wikipedia")
    found = check({"items": items})
    assert "$.items: key 'datasets' appears 2 times" in found
    assert "$.items: key 'dataset_splits' is missing" in found
    assert "$.items[1]: not_found must have value null and no evidence" in found


def test_node_linking_matches_whole_names_and_aliases() -> None:
    assert link_nodes("BM25 alone, DPR alone", NODES) == ["comp_bm25"]
    assert link_nodes("AdamW for both models", NODES) == ["optimizer_adamw"]
    assert link_nodes("EM and Recall@20", NODES) == [], "short aliases don't link"
    assert link_nodes("BM25x", NODES) == []
    assert link_nodes(None, NODES) == []
