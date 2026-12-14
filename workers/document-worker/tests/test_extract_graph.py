"""P3-09/P5-01: the whole extraction (E3–E9 + assembly) end to end, checked by the reference validator.

`HandWritten` answers like a model would for HyRe (quotes copied from the passages), so the
pipeline, recording, replay and assembly are tested now; `test_recorded_replay` runs the real
recording in tests/fixtures/replay/hyre-sample/ once it exists (scripts/record_replay.py)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from methodgraph_worker.extraction.pipeline import CANDIDATE_FILE, record, run_extraction
from methodgraph_worker.handlers import extract_graph
from methodgraph_worker.providers import LLMRequest, ProviderConfig, make_provider

REPO = Path(__file__).resolve().parents[3]
DOCUMENT = REPO / "fixtures/papers/hyre-sample/normalized-document.json"
RECORDED = REPO / "tests/fixtures/replay/hyre-sample"


def ev(passage: str, quote: str) -> list[dict[str, str]]:
    return [{"passage_id": passage, "quote": quote}]


def cand(name: str, type_: str, passage: str, quote: str, **kw: Any) -> dict[str, Any]:
    c = {
        "local_id": name,
        "name": name,
        "aliases": [],
        "type": type_,
        "description": f"{name} as described in the paper.",
        "contribution": "unknown",
        "reused_from": None,
        "phase": "inference",
        "inputs": [],
        "outputs": [],
        "attributes": [],
        "notation": [],
        "missing": [],
        "stated": "explicit",
        "evidence": ev(passage, quote),
    }
    return c | kw


def attr(key: str, value: str | int | float, passage: str, quote: str, unit: str | None = None) -> dict[str, Any]:
    return {"key": key, "value": value, "unit": unit, "passage_id": passage, "quote": quote}


METHOD = [
    cand(
        "BM25",
        "component",
        "P5",
        "For sparse retrieval we use BM25 (Robertson and Zaragoza, 2009)",
        contribution="reused",
        reused_from="Robertson and Zaragoza, 2009",
        attributes=[attr("implementation", "Pyserini (default parameters)", "P5", "with default Pyserini parameters")],
    ),
    cand(
        "Dense bi-encoder",
        "model",
        "P5",
        "For dense retrieval we use a bi-encoder initialised from the DPR question and context encoders",
        attributes=[attr("embedding_dim", 768, "P5", "768-dimensional vectors")],
    ),
    cand("FAISS index", "component", "P5", "passage vectors are indexed with FAISS"),
    cand(
        "Score fusion",
        "algorithm",
        "P6",
        "The fused score is computed as in Equation 1",
        contribution="novel",
        attributes=[attr("lambda", 0.3, "P6", "set to 0.3")],
        notation=[{"symbol": "\\lambda", "meaning": "fusion weight", "passage_id": "P6", "quote": "lambda is tuned"}],
    ),
    cand(
        "Listwise reranker",
        "model",
        "P8",
        "Our listwise reranker instead concatenates the question with a window of 20 candidate passages",
        contribution="novel",
        attributes=[
            attr("window_size", 20, "P8", "a window of 20 candidate passages", "passages"),
            attr("stride", 10, "P8", "with a stride of 10"),
        ],
    ),
    cand(
        "Sliding-window averaging",
        "algorithm",
        "P8",
        "We slide the window over the 100 candidates with a stride of 10",
    ),
    # a quote that isn't in the paper: the node is demoted, its attribute dropped
    cand(
        "Reader",
        "model",
        "P9",
        "The reader is a T5 model",
        attributes=[attr("size", "3B", "P9", "a 3B-parameter reader")],
    ),
]
TRAINING = [
    cand(
        "Listwise softmax loss",
        "objective",
        "P10",
        "The reranker is trained with the listwise softmax loss in Equation 2",
        phase="training",
        notation=[{"symbol": "\\tau", "meaning": "temperature", "passage_id": "P10", "quote": "tau is a temperature"}],
    ),
    cand(
        "AdamW",
        "optimizer",
        "P12",
        "Both models are optimized with AdamW.",
        phase="training",
        attributes=[attr("learning_rate", "1e-5", "P12", "The reranker uses a learning rate of 1e-5")],
    ),
    cand(
        "Reranker training",
        "training",
        "P10",
        "train the reranker on the Natural Questions training split",
        phase="training",
    ),
    # the same model seen again in another batch: merged into model_listwise_reranker
    cand(
        "listwise reranker",
        "model",
        "P10",
        "The reranker is trained with the listwise softmax loss",
        aliases=["the reranker"],
        phase="both",
    ),
]
STAGES = {
    "stages": [
        {
            "name": "Hybrid retrieval",
            "description": "BM25 and dense scores are fused.",
            "contribution": "novel",
            "phase": "inference",
            "member_ids": ["comp_bm25", "model_dense_bi_encoder", "comp_faiss_index", "algo_score_fusion"],
            "evidence": ev("P3", "a hybrid retriever selects the top 100 passages"),
        },
        {
            "name": "Reranking",
            "description": "Candidates are reordered jointly.",
            "contribution": "novel",
            "phase": "inference",
            "member_ids": ["model_listwise_reranker", "algo_sliding_window_averaging"],
            "evidence": ev("P3", "a listwise reranker reorders these candidates"),
        },
        {
            "name": "Training",
            "description": "The reranker is trained.",
            "contribution": "unknown",
            "phase": "training",
            "member_ids": ["training_reranker_training", "objective_listwise_softmax_loss", "optimizer_adamw"],
            "evidence": ev("P10", "We fine-tune the dense encoder and train the reranker"),
        },
    ],
    "top_level_ids": ["model_reader"],
}


def edge(s: str, t: str, type_: str, passage: str, quote: str, reason: str | None = None) -> dict[str, Any]:
    return {
        "source": s,
        "target": t,
        "type": type_,
        "label": "",
        "stated": "inferred" if reason else "explicit",
        "reason": reason,
        "evidence": ev(passage, quote),
    }


EDGES = {
    "edges": [
        edge("comp_bm25", "algo_score_fusion", "data_flow", "P4", "their normalized scores are fused"),
        edge("model_dense_bi_encoder", "comp_faiss_index", "data_flow", "P5", "passage vectors are indexed with FAISS"),
        edge(
            "algo_score_fusion",
            "model_listwise_reranker",
            "data_flow",
            "P4",
            "the top 100 passages are reranked jointly",
        ),
        edge("model_listwise_reranker", "model_reader", "data_flow", "P4", "the top 20 are passed to the reader"),
        edge(
            "training_reranker_training",
            "objective_listwise_softmax_loss",
            "trained_with",
            "P10",
            "The reranker is trained with the listwise softmax loss",
        ),
        edge(
            "training_reranker_training",
            "optimizer_adamw",
            "configured_by",
            "P12",
            "Both models are optimized with AdamW.",
            reason="AdamW optimizes both models, including the reranker.",
        ),
        edge("comp_ghost", "model_reader", "data_flow", "P4", "the top 20 are passed to the reader"),
    ],
    "missing_components": [],
}


def item(key: str, status: str, value: str | None, *quotes: tuple[str, str]) -> dict[str, Any]:
    return {
        "key": key,
        "status": status,
        "value": value,
        "evidence": [{"passage_id": p, "quote": q} for p, q in quotes],
    }


# E9 passages (R ids): R1 abstract, R4 §2.2, R7 §2.3, R8 §2.4, R9/R11 §3 Training, R12 §4.
CHECKLIST = {
    "items": [
        item(
            "datasets",
            "found",
            "Wikipedia passages; Natural Questions train and test",
            ("R4", "We split each Wikipedia article into passages of 100 words."),
            ("R12", "We evaluate on the Natural Questions test set."),
        ),
        item(
            "dataset_splits",
            "partial",
            "NQ train for training, NQ test for evaluation",
            ("R9", "on the Natural Questions training split"),
        ),
        item(
            "preprocessing",
            "found",
            "100-word passages",
            ("R4", "We split each Wikipedia article into passages of 100 words."),
        ),
        item(
            "model_architecture", "found", "Fusion-in-Decoder reader", ("R8", "The reader is a Fusion-in-Decoder model")
        ),
        item("model_size", "partial", "Reranker 330M; others not stated", ("R7", "built on a 330M-parameter encoder")),
        item(
            "objective",
            "partial",
            "Reranker: listwise softmax loss",
            ("R9", "The reranker is trained with the listwise softmax loss"),
        ),
        item("optimizer", "found", "AdamW", ("R11", "Both models are optimized with AdamW.")),
        item(
            "learning_rate",
            "found",
            "Dense encoder 2e-5; reranker 1e-5",
            ("R11", "The dense encoder uses a learning rate of 2e-5"),
        ),
        item(
            "lr_schedule",
            "partial",
            "Reranker: linear warmup over 1000 steps",
            ("R11", "with linear warmup over the first 1000 steps"),
        ),
        item("batch_size", "partial", "Dense encoder 128; reranker not stated", ("R11", "a batch size of 128")),
        item("training_steps_or_epochs", "partial", "Dense encoder 40 epochs", ("R11", "for 40 epochs")),
        item("stopping_criterion", "not_found", None),
        # A made-up quote: verification fails, so the item becomes not_found (E9 downgrade rule).
        item("random_seeds", "found", "seed 42", ("R11", "We use seed 42 for all runs.")),
        item("hardware", "not_found", None),
        item("training_time", "not_found", None),
        item(
            "evaluation_metrics",
            "found",
            "Recall@20, Recall@100, EM",
            ("R12", "measured with Recall@20 and Recall@100"),
        ),
        item(
            "baselines",
            "found",
            "BM25 alone, DPR alone, pointwise monoBERT",
            ("R12", "We compare HyRe with BM25 alone"),
        ),
        item(
            "code_availability",
            "found",
            "Code and checkpoints released",
            ("R1", "We release code and trained checkpoints."),
        ),
        item("data_availability", "not_found", None),
    ]
}


class HandWritten:
    config = ProviderConfig(kind="openai_compatible", base_url="http://127.0.0.1:8080/v1", model="hand-written")

    def __init__(self) -> None:
        self.requests: list[LLMRequest] = []

    def complete(self, req: LLMRequest) -> str:
        self.requests.append(req)
        if req.prompt_id == "extract_nodes":
            found = METHOD if "[P5]" in req.user else TRAINING if "[P10]" in req.user else []
            return json.dumps({"candidates": found})
        return json.dumps(
            {"group_stages": STAGES, "extract_edges": EDGES, "extract_reproducibility": CHECKLIST}[req.prompt_id]
        )


def validate(graph_path: Path) -> subprocess.CompletedProcess[str]:
    cmd = [sys.executable, str(REPO / "scripts/check_fixtures.py"), str(graph_path), "--document", str(DOCUMENT)]
    return subprocess.run(cmd, capture_output=True, text=True, check=False)


class Ctx:
    def __init__(self) -> None:
        self.events: list[tuple[str, int, int | None, str]] = []

    def progress(self, stage: str, current: int, total: int | None, message: str) -> None:
        self.events.append((stage, current, total, message))

    def cancelled(self) -> bool:
        return False


def test_hand_written_run_produces_a_valid_graph(tmp_path: Path) -> None:
    out = tmp_path / "run-001" / CANDIDATE_FILE
    run = run_extraction(DOCUMENT, out, "run-001", HandWritten(), tmp_path / "cache")
    graph = json.loads(out.read_text())
    check = validate(out)
    assert check.returncode == 0, check.stdout + check.stderr
    assert "0 errors" in check.stdout

    nodes = {n["id"]: n for n in graph["nodes"]}
    assert nodes["comp_bm25"]["parent_id"] == "stage_hybrid_retrieval"
    assert nodes["model_listwise_reranker"]["aliases"] == ["listwise reranker", "the reranker"]
    assert (nodes["model_reader"]["provenance"], nodes["model_reader"]["attributes"]) == ("inferred", [])
    assert nodes["stage_training"]["provenance"] == "explicit"
    assert all(n["review_status"] == "unreviewed" and n["extraction_run_id"] == "run-001" for n in graph["nodes"])
    assert len(graph["edges"]) == 6

    # E9: one item per key in schema order, V011 holds (the validator above), the made-up seed quote
    # was downgraded, and the optimizer value links the AdamW node.
    checklist = {r["key"]: r for r in graph["reproducibility"]}
    assert [r["key"] for r in graph["reproducibility"]] == [i["key"] for i in CHECKLIST["items"]]
    assert checklist["random_seeds"] | {"node_ids": []} == {
        "key": "random_seeds",
        "status": "not_found",
        "value": None,
        "node_ids": [],
        "evidence_ids": [],
    }
    assert run["checklist_downgraded"] == ["random_seeds"]
    assert checklist["optimizer"]["node_ids"] == ["optimizer_adamw"]
    assert checklist["code_availability"]["status"] == "found" and checklist["code_availability"]["evidence_ids"]

    assert run["status"] == "completed" and run["schema_problems"] == []
    assert (run["calls"], run["cache_hits"], run["repairs"]) == (8, 0, 0), "5 node batches + stages + edges + checklist"
    assert run["demoted_to_inferred"] == ["model_reader"]
    assert {"kind": "attribute", "node": "model_reader", "key": "size"} in run["dropped"]
    assert {
        "kind": "edge",
        "source": "comp_ghost",
        "target": "model_reader",
        "type": "data_flow",
        "why": "unknown id",
    } in (run["dropped"])
    for f in (
        "run.json",
        "passages.json",
        "nodes.raw.json",
        "stages.raw.json",
        "edges.raw.json",
        "reproducibility.raw.json",
    ):
        assert (out.parent / f).exists(), f

    again = run_extraction(
        DOCUMENT, tmp_path / "run-002" / CANDIDATE_FILE, "run-002", HandWritten(), tmp_path / "cache"
    )
    assert (again["calls"], again["cache_hits"]) == (8, 8), "a rerun is served from the cache"


def test_record_then_replay_through_the_handler(tmp_path: Path) -> None:
    replay_dir = tmp_path / "replay"
    (replay_dir).mkdir()
    (replay_dir / "stale.json").write_text("{}")
    run, _ = record(DOCUMENT, replay_dir, HandWritten())
    assert not (replay_dir / "stale.json").exists(), "entries the run didn't use are removed"
    again, _ = record(DOCUMENT, replay_dir, HandWritten())
    assert (again["calls"], again["cache_hits"]) == (8, 8), "a rerun resumes from the saved responses"
    assert len(list(replay_dir.glob("*.json"))) == run["calls"] + 1, "one entry per call + provider.json"

    out = tmp_path / "run" / CANDIDATE_FILE
    ctx = Ctx()
    provider = {"kind": "replay", "base_url": "replay://", "model": "replay", "replay_dir": str(replay_dir)}
    params = {"document_path": str(DOCUMENT), "output_path": str(out), "run_id": "run-001", "provider": provider}
    result = extract_graph(params, ctx)  # type: ignore[arg-type]
    assert result == {"output_path": str(out), "calls": 8, "cache_hits": 0, "failed_quotes": 3}
    assert validate(out).returncode == 0
    stages = [e[0] for e in ctx.events]
    assert stages[0] == "select_passages" and "extract_nodes" in stages and stages[-1] == "assemble"


@pytest.mark.skipif(not RECORDED.exists(), reason="no recording yet: run scripts/record_replay.py (P3-09)")
def test_recorded_replay(tmp_path: Path) -> None:
    out = tmp_path / CANDIDATE_FILE
    cfg = ProviderConfig(kind="replay", base_url="replay://", model="replay", replay_dir=str(RECORDED))
    run = run_extraction(DOCUMENT, out, "run-001", make_provider(cfg))
    check = validate(out)
    assert check.returncode == 0, check.stdout + check.stderr
    assert run["schema_problems"] == []
    assert json.loads(out.read_text())["nodes"], "the recorded run found components"


# The hand-written answers as a replay set, for trying extraction in the app without a model
# (P3-10: start the app with METHODGRAPH_REPLAY_DIR pointing here). Regenerate with UPDATE_SNAPSHOTS=1.
HANDWRITTEN = REPO / "tests/fixtures/replay/hyre-handwritten"


def responses(directory: Path) -> dict[str, str]:
    return {
        f.name: json.loads(f.read_text())["response"] for f in directory.glob("*.json") if f.name != "provider.json"
    }


def test_handwritten_replay_set_is_current(tmp_path: Path) -> None:
    fresh = tmp_path / "replay"
    record(DOCUMENT, fresh, HandWritten())
    if os.environ.get("UPDATE_SNAPSHOTS"):
        shutil.rmtree(HANDWRITTEN, ignore_errors=True)
        shutil.copytree(fresh, HANDWRITTEN)
    assert responses(HANDWRITTEN) == responses(fresh), "run with UPDATE_SNAPSHOTS=1 to regenerate"
    out = tmp_path / CANDIDATE_FILE
    cfg = ProviderConfig(kind="replay", base_url="replay://", model="replay", replay_dir=str(HANDWRITTEN))
    run_extraction(DOCUMENT, out, "run-001", make_provider(cfg))
    assert validate(out).returncode == 0
