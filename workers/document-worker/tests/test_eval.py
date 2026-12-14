"""P6-02: scripts/eval.py (evaluation.md §3–6) on the HyRe fixtures."""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[3]
_spec = importlib.util.spec_from_file_location("eval_script", REPO / "scripts/eval.py")
assert _spec and _spec.loader
ev = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ev)

REF_PATH = REPO / "fixtures/expected-graphs/hyre-sample.graph.json"
REF = json.loads(REF_PATH.read_text())
REMOVED = REPO / "tests/fixtures/eval/hyre-3-removed"  # a run folder: graph.candidate.json + run.json
SNAPSHOT = REPO / "tests/fixtures/eval/hyre-3-removed.report.md"
# Higher is better and 1.0 is perfect; related_to share, failed quotes and hallucinations are best at 0.
SCORES = [
    k
    for _, k in ev.COLUMNS
    if k not in ("related_to_share", "quotes_failed", "hallucination_rate", "calls", "wall_s", "peak_rss_mb")
]


def copy(g: dict[str, Any]) -> dict[str, Any]:
    return json.loads(json.dumps(g))


def test_hyre_against_itself_scores_one_everywhere() -> None:
    m = ev.compare(copy(REF), REF, alignment={"not_in_paper": [], "evidence_support_rate": 1.0})
    for key in SCORES + ["edges_strict_p", "edges_strict_r", "edges_relaxed_p", "edges_relaxed_r"]:
        if key.startswith("schema_valid"):
            continue  # needs a run.json
        assert m[key] == 1.0, key
    assert m["hallucination_rate"] == 0.0
    assert (m["related_to_share"], m["quotes_failed"], m["missed"], m["extra"]) == (0.0, 0.0, [], [])


def test_three_removed_nodes_give_the_expected_recall() -> None:
    graph, run = ev.load_prediction(REMOVED)
    m = ev.compare(graph, REF, run)
    assert m["nodes_r"] == pytest.approx(20 / 23), "23 non-stage reference nodes, 3 missing"
    assert m["nodes_p"] == 1.0
    assert m["nodes_f1"] == pytest.approx(2 * 20 / 23 / (1 + 20 / 23))
    assert m["edges_strict_r"] == pytest.approx(23 / 28) and m["edges_strict_p"] == 1.0
    assert m["missed"] == ["BM25 hard-negative mining", "FAISS passage index", "Pointwise monoBERT reranker"]
    assert (m["type_acc"], m["stage_ari"], m["attr_r"]) == (1.0, 1.0, 1.0)
    # From run.json: 10 calls of which 2 repairs → 8 batches, 6 valid first time, 7 after repair.
    assert (m["schema_valid_first"], m["schema_valid_repair"]) == (6 / 8, 7 / 8)
    assert (m["quotes_exact"], m["quotes_failed"], m["calls"], m["wall_s"], m["peak_rss_mb"]) == (
        0.75,
        0.1,
        10,
        120.0,
        812,
    )


def test_matching_rules() -> None:
    pred = copy(REF)
    by_id = {n["id"]: n for n in pred["nodes"]}
    by_id["comp_bm25"]["name"] = "BM25"  # token-set ratio of a subset is 100
    by_id["model_reader"]["type"] = "component"  # compatible with model: still matched, type wrong
    by_id["metric_em"]["type"] = "dataset"  # incompatible: no match
    by_id["algo_score_fusion"]["name"] = "Weighted interpolation"  # too different
    by_id["algo_score_fusion"]["aliases"] = ["score fusion"]  # … but an alias matches
    m = ev.match_nodes(pred, REF)
    assert m["comp_bm25"] == "comp_bm25" and m["model_reader"] == "model_reader"
    assert m["algo_score_fusion"] == "algo_score_fusion"
    assert "metric_em" not in m
    scores = ev.compare(pred, REF)
    assert scores["type_acc"] == pytest.approx(21 / 22)
    assert scores["nodes_r"] == pytest.approx(22 / 23)


def test_alignment_file_adds_rejects_and_counts_hallucinations() -> None:
    pred = copy(REF)
    for n in pred["nodes"]:
        if n["id"] == "metric_em":
            n["type"] = "dataset"
    pred["nodes"].append({**pred["nodes"][-1], "id": "baseline_colbert", "name": "ColBERT"})
    alignment = {
        "add": [["metric_em", "metric_em"]],
        "reject": [["comp_bm25", "comp_bm25"]],
        "not_in_paper": ["baseline_colbert"],
    }
    m = ev.compare(pred, REF, alignment=alignment)
    assert m["manual_matches"] == 1
    assert "BM25 sparse retriever" in m["missed"] and "Exact match (EM)" not in m["missed"]
    explicit = sum(n["provenance"] == "explicit" for n in pred["nodes"])
    assert m["hallucination_rate"] == pytest.approx(1 / explicit)


def test_attribute_values_are_normalized() -> None:
    assert ev.norm_value("2e-5") == ev.norm_value(0.00002) == ev.norm_value("0.00002")
    assert ev.norm_value(" 330M ") == "330m" and ev.norm_value(False) == "false"
    pred = copy(REF)
    for n in pred["nodes"]:
        for a in n["attributes"]:
            if a["key"] == "learning_rate" and a["value"] == "2e-5":
                a["value"] = 0.00002
    assert ev.compare(pred, REF)["attr_p"] == 1.0


def test_adjusted_rand() -> None:
    assert ev.adjusted_rand([1, 1, 2, 2], ["a", "a", "b", "b"]) == 1.0
    assert ev.adjusted_rand([1, 1, 1, 1], ["a", "a", "a", "a"]) == 1.0
    assert ev.adjusted_rand([1, 1, 2, 2], ["a", "b", "a", "b"]) == pytest.approx(-0.5)


def test_markdown_report_snapshot(tmp_path: Path) -> None:
    out = tmp_path / "reports"
    assert ev.main(["--pred", str(REMOVED), "--ref", str(REF_PATH), "--out", str(out)]) == 0
    report = (out / "report.md").read_text()
    if os.environ.get("UPDATE_SNAPSHOTS"):
        SNAPSHOT.write_text(report)
    assert report == SNAPSHOT.read_text(), "run with UPDATE_SNAPSHOTS=1 to regenerate"
    assert json.loads((out / "hyre-sample.json").read_text())["nodes_r"] == pytest.approx(20 / 23)


def test_suite_mode_reads_the_index_and_skips_papers_without_a_reference_or_run(tmp_path: Path) -> None:
    runs = tmp_path / "runs" / "fixture-model"
    shutil.copytree(REMOVED, runs / "hyre-sample")
    (runs / "kestrel-sample.graph.json").write_text(
        (REPO / "fixtures/expected-graphs/kestrel-sample.graph.json").read_text()
    )
    index = tmp_path / "INDEX.md"
    index.write_text(
        "| slug | arXiv id |\n|---|---|\n| hyre-sample | — |\n| kestrel-sample | — |\n| prisma | 2504.19475 |\n"
    )
    assert ev.main(["--suite", str(index), "--runs-dir", str(runs), "--out", str(tmp_path / "out")]) == 0
    report = (tmp_path / "out/report.md").read_text()
    assert "| **Mean** |" in report and "- skipped prisma: no reference graph" in report
    assert "`fixture-model`" in report
    kestrel = json.loads((tmp_path / "out/kestrel-sample.json").read_text())
    assert kestrel["nodes_f1"] == 1.0
