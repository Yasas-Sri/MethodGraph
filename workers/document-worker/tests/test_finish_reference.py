"""P6-01: `scripts/finish_reference.py` turns a graph drawn in the app's manual mode plus the HyRe
notes (the annotation guide's worked example) back into the HyRe reference graph."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "scripts"))  # finish_reference imports check_fixtures from there
_spec = importlib.util.spec_from_file_location("finish_reference", REPO / "scripts/finish_reference.py")
assert _spec and _spec.loader
script = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(script)
NotesError, finish = script.NotesError, script.finish

REFERENCE = json.loads((REPO / "fixtures/expected-graphs/hyre-sample.graph.json").read_text())
DOC = json.loads((REPO / "fixtures/papers/hyre-sample/normalized-document.json").read_text())
NOTES = REPO / "fixtures/reference-notes/hyre-sample.toml"


def drawn_in_app() -> dict[str, Any]:
    """What manual mode produces: nodes, edges, stages and attached (manual) evidence; every item
    user_added, no edge labels, attributes, aliases, missing details or checklist."""
    g = json.loads(json.dumps(REFERENCE))
    used = {i for x in [*g["nodes"], *g["edges"]] for i in x["evidence_ids"]}
    g["evidence"] = [{**e, "verification": "manual"} for e in g["evidence"] if e["id"] in used]
    for x in [*g["nodes"], *g["edges"]]:
        x.update(provenance="user_added", review_status="edited", user_note=None)
    for n in g["nodes"]:
        n.update(aliases=[], attributes=[], missing=[])
    for e in g["edges"]:
        e["label"] = ""
    g["reproducibility"] = []
    return g


def quotes(g: dict[str, Any], ids: list[str]) -> list[str]:
    by_id = {e["id"]: e["quote"] for e in g["evidence"]}
    return [by_id[i] for i in ids]


def project(tmp: Path, graph: dict[str, Any]) -> Path:
    (tmp / "graph").mkdir()
    (tmp / "document").mkdir()
    (tmp / "graph/current.json").write_text(json.dumps(graph))
    (tmp / "document/normalized-document.json").write_text(json.dumps(DOC))
    return tmp


def test_the_worked_example_rebuilds_the_hyre_reference(tmp_path: Path) -> None:
    out = tmp_path / "hyre.graph.json"
    run = subprocess.run(
        [sys.executable, "scripts/finish_reference.py", "--project", str(project(tmp_path, drawn_in_app()))]
        + ["--notes", str(NOTES), "--out", str(out)],
        cwd=REPO,
        capture_output=True,
        text=True,
    )
    assert run.returncode == 0, run.stderr
    assert (
        "set to not_found: stopping_criterion, random_seeds, hardware, training_time, data_availability" in run.stdout
    )
    g = json.loads(out.read_text())

    for mine, ref in zip(g["nodes"] + g["edges"], REFERENCE["nodes"] + REFERENCE["edges"], strict=True):
        assert (mine["id"], mine["provenance"], mine.get("label")) == (ref["id"], ref["provenance"], ref.get("label"))
        assert mine["review_status"] == "accepted"
    for mine, ref in zip(g["nodes"], REFERENCE["nodes"], strict=True):
        assert (mine["aliases"], mine["missing"]) == (ref["aliases"], ref["missing"]), mine["id"]
        strip = lambda a: ({k: v for k, v in a.items() if k != "evidence_ids"}, a["evidence_ids"])  # noqa: E731
        for (a, a_ev), (b, b_ev) in zip(map(strip, mine["attributes"]), map(strip, ref["attributes"]), strict=True):
            assert a == b
            assert quotes(g, a_ev) == quotes(REFERENCE, b_ev)
    for mine, ref in zip(g["reproducibility"], REFERENCE["reproducibility"], strict=True):
        assert {k: v for k, v in mine.items() if k != "evidence_ids"} == {
            k: v for k, v in ref.items() if k != "evidence_ids"
        }
        assert quotes(g, mine["evidence_ids"]) == quotes(REFERENCE, ref["evidence_ids"])
    e_02 = next(e for e in g["edges"] if e["id"] == "e_02")
    assert e_02["user_note"].startswith("Passages must reach BM25")
    # Quotes that were attached in the app are reused, not duplicated.
    assert len({(e["block_id"], e["char_start"]) for e in g["evidence"]}) == len(g["evidence"])


def notes(text: str) -> dict[str, Any]:
    import tomllib

    return tomllib.loads(text)


def test_a_quote_that_is_not_in_the_paper_is_an_error() -> None:
    bad = notes(
        '[nodes.optimizer_adamw]\nattributes = [{ key = "beta2", value = 0.98, quote = "We set beta2 to 0.98." }]'
    )
    with pytest.raises(NotesError, match="quote not found in the paper"):
        finish(drawn_in_app(), DOC, bad)


@pytest.mark.parametrize(
    ("text", "error"),
    [
        ('[nodes.optimizer_adamw]\nattributes = [{ key = "beta2", value = 0.98 }]', "or inferred = true"),
        ('[inferred]\ne_99 = "?"', "no node named 'e_99'"),
        ('[inferred]\n"AdamW -> Wikipedia corpus" = "?"', "no edge 'AdamW -> Wikipedia corpus'"),
        ('[nodes.nope]\naliases = ["x"]', "no node named 'nope'"),
        ('[[checklist]]\nkey = "optimizer"\nstatus = "found"\nvalue = "AdamW"', "needs a value and quotes"),
        ('[[checklist]]\nkey = "gpus"\nstatus = "not_found"', "unknown keys gpus"),
    ],
)
def test_incomplete_notes_are_errors(text: str, error: str) -> None:
    with pytest.raises(NotesError, match=error):
        finish(drawn_in_app(), DOC, notes(text))


def test_an_inferred_attribute_needs_no_quote() -> None:
    g, _ = finish(
        drawn_in_app(),
        DOC,
        notes('[nodes.optimizer_adamw]\nattributes = [{ key = "eps", value = "1e-8", inferred = true }]'),
    )
    (a,) = next(n for n in g["nodes"] if n["id"] == "optimizer_adamw")["attributes"]
    assert (a["provenance"], a["evidence_ids"]) == ("inferred", [])


def test_items_are_found_by_name_or_id_and_shared_endpoints_need_an_id() -> None:
    g = drawn_in_app()
    g["edges"].append({**next(e for e in g["edges"] if e["id"] == "e_17"), "id": "e_99", "type": "sequence"})
    by_name = notes(
        '[nodes."  adamw "]\naliases = ["Adam with weight decay"]\n'
        '[inferred]\n"Wikipedia corpus -> Passage splitting" = ""'
    )
    out, _ = finish(g, DOC, by_name)
    assert next(n for n in out["nodes"] if n["id"] == "optimizer_adamw")["aliases"] == ["Adam with weight decay"]
    assert next(e for e in out["edges"] if e["id"] == "e_01")["provenance"] == "inferred"
    with pytest.raises(NotesError, match=r"use an id: e_17 \(configured_by\), e_99 \(sequence\)"):
        finish(g, DOC, notes('[inferred]\n"Dense encoder fine-tuning -> AdamW" = "x"'))
    out, _ = finish(g, DOC, notes('[inferred]\ne_99 = "x"'))
    assert next(e for e in out["edges"] if e["id"] == "e_99")["provenance"] == "inferred"
