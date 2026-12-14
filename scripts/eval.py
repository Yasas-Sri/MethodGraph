"""Score extracted graphs against reference graphs (evaluation.md §3–6).

    python scripts/eval.py --pred <run dir | project dir | graph.json> \\
        --ref fixtures/expected-graphs/<slug>.graph.json \\
        [--alignment eval/alignments/<slug>.<run>.json] [--out eval/reports/]
    python scripts/eval.py --suite fixtures/papers/INDEX.md --runs-dir eval/runs/<model>/ --out eval/reports/

Run with the worker's environment: `uv run --project workers/document-worker python scripts/eval.py …`.
Writes `<slug>.json` per paper and `report.md` (also printed). A prediction is an extraction run
folder (graph.candidate.json + run.json), a project folder (its latest run), or a bare graph."""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from math import comb
from pathlib import Path
from typing import Any

import numpy as np
from rapidfuzz import fuzz
from scipy.optimize import linear_sum_assignment

ROOT = Path(__file__).resolve().parents[1]
MATCH_THRESHOLD = 0.8
VALUE_THRESHOLD = 80  # checklist value agreement: rapidfuzz token-set ratio (an automatic proxy)
TYPE_GROUPS = [{"model", "component"}, {"preprocessing", "augmentation", "algorithm"}, {"evaluation", "metric"}]
REPRO_KEYS = (
    "datasets dataset_splits preprocessing model_architecture model_size objective optimizer learning_rate "
    "lr_schedule batch_size training_steps_or_epochs stopping_criterion random_seeds hardware training_time "
    "evaluation_metrics baselines code_availability data_availability"
).split()

Graph = dict[str, Any]
Metrics = dict[str, Any]


# ---- Loading -------------------------------------------------------------------------------


def load_prediction(path: Path) -> tuple[Graph, dict[str, Any] | None]:
    """The predicted graph and its run.json (None for a bare graph)."""
    if path.is_file():
        return json.loads(path.read_text()), None
    if (path / "extraction").is_dir():  # a project folder: its latest finished run
        runs = sorted(
            (r for r in (path / "extraction").iterdir() if (r / "graph.candidate.json").exists()),
            key=lambda r: (
                json.loads((r / "run.json").read_text()).get("started_at", "") if (r / "run.json").exists() else ""
            ),
        )
        if not runs:
            raise SystemExit(f"{path}: no extraction run with a graph")
        path = runs[-1]
    graph_file = path / "graph.candidate.json"
    if not graph_file.exists():
        raise SystemExit(f"{path}: not a run folder, project folder or graph file")
    run_file = path / "run.json"
    return json.loads(graph_file.read_text()), json.loads(run_file.read_text()) if run_file.exists() else None


# ---- Matching (§3) -------------------------------------------------------------------------


def compatible(a: str, b: str) -> bool:
    return a == b or any(a in g and b in g for g in TYPE_GROUPS)


def similarity(p: dict[str, Any], r: dict[str, Any]) -> float:
    if not compatible(p["type"], r["type"]):
        return 0.0
    names = [p["name"], *p.get("aliases", [])]
    targets = [r["name"], *r.get("aliases", [])]
    return max(fuzz.token_set_ratio(a, b) for a in names for b in targets) / 100


def match_nodes(pred: Graph, ref: Graph, alignment: dict[str, Any] | None = None) -> dict[str, str]:
    """pred id → ref id, one-to-one. Alignment `add` pairs are forced, `reject` pairs forbidden."""
    alignment = alignment or {}
    forced = {p: r for p, r in alignment.get("add", [])}
    rejected = {(p, r) for p, r in alignment.get("reject", [])}
    ps = [n for n in pred["nodes"] if n["id"] not in forced]
    rs = [n for n in ref["nodes"] if n["id"] not in set(forced.values())]
    pairs = dict(forced)
    if ps and rs:
        sim = np.array([[0.0 if (p["id"], r["id"]) in rejected else similarity(p, r) for r in rs] for p in ps])
        for i, j in zip(*linear_sum_assignment(sim, maximize=True), strict=True):
            if sim[i, j] >= MATCH_THRESHOLD:
                pairs[ps[i]["id"]] = rs[j]["id"]
    return pairs


# ---- Metrics (§4) --------------------------------------------------------------------------


def ratio(num: float, den: float) -> float | None:
    return num / den if den else None


def f1(p: float | None, r: float | None) -> float | None:
    if p is None or r is None:
        return None
    return 2 * p * r / (p + r) if p + r else 0.0


def adjusted_rand(a: list[Any], b: list[Any]) -> float | None:
    """Adjusted Rand index of two labelings of the same items."""
    n = len(a)
    if n < 2:
        return None
    pairs = lambda counts: sum(comb(c, 2) for c in counts)  # noqa: E731
    index = pairs(Counter(zip(a, b, strict=True)).values())
    sa, sb = pairs(Counter(a).values()), pairs(Counter(b).values())
    expected = sa * sb / comb(n, 2)
    top = (sa + sb) / 2
    if top == expected:  # both labelings trivial (one cluster, or all singletons)
        return 1.0 if index == top else 0.0
    return (index - expected) / (top - expected)


def top_stage(g: Graph, node_id: str) -> str | None:
    by_id = {n["id"]: n for n in g["nodes"]}
    stage, cur, seen = None, by_id[node_id].get("parent_id"), set()
    while cur and cur in by_id and cur not in seen:
        seen.add(cur)
        if by_id[cur]["type"] == "stage":
            stage = cur
        cur = by_id[cur].get("parent_id")
    return stage


def norm_value(v: Any) -> Any:
    """`2e-5` = `0.00002` = 2e-05; strings compared case- and space-insensitively."""
    if isinstance(v, bool):
        return str(v).lower()
    if isinstance(v, int | float):
        return float(v)
    s = " ".join(str(v).split()).lower()
    try:
        return float(s.replace(",", ""))
    except ValueError:
        return s


def norm_text(s: str | None) -> str:
    return re.sub(r"\s+", " ", (s or "").lower()).strip()


def compare(
    pred: Graph, ref: Graph, run: dict[str, Any] | None = None, alignment: dict[str, Any] | None = None
) -> Metrics:
    alignment = alignment or {}
    m = match_nodes(pred, ref, alignment)
    pn = {n["id"]: n for n in pred["nodes"]}
    rn = {n["id"]: n for n in ref["nodes"]}
    content = [(p, r) for p, r in m.items() if rn[r]["type"] != "stage"]
    n_pred = sum(n["type"] != "stage" for n in pred["nodes"])
    n_ref = sum(n["type"] != "stage" for n in ref["nodes"])
    out: Metrics = {}

    out["nodes_p"], out["nodes_r"] = ratio(len(content), n_pred), ratio(len(content), n_ref)
    out["nodes_f1"] = f1(out["nodes_p"], out["nodes_r"])
    same = lambda field: ratio(sum(pn[p][field] == rn[r][field] for p, r in content), len(content))  # noqa: E731
    out["type_acc"], out["contribution_acc"], out["phase_acc"] = same("type"), same("contribution"), same("phase")

    ref_strict = {(e["source"], e["target"], e["type"]) for e in ref["edges"]}
    ref_relaxed = {frozenset((e["source"], e["target"])) for e in ref["edges"]}
    mapped = [(m.get(e["source"]), m.get(e["target"]), e["type"]) for e in pred["edges"]]
    mapped = [x for x in mapped if x[0] and x[1]]
    pred_strict = set(mapped)
    pred_relaxed = {frozenset((s, t)) for s, t, _ in mapped}
    for kind, hits_p, hits_r in (
        ("strict", sum(x in ref_strict for x in mapped), len(ref_strict & pred_strict)),
        ("relaxed", sum(frozenset(x[:2]) in ref_relaxed for x in mapped), len(ref_relaxed & pred_relaxed)),
    ):
        p = ratio(hits_p, len(pred["edges"]))
        r = ratio(hits_r, len(ref_strict) if kind == "strict" else len(ref_relaxed))
        out[f"edges_{kind}_p"], out[f"edges_{kind}_r"], out[f"edges_{kind}_f1"] = p, r, f1(p, r)

    out["stage_ari"] = adjusted_rand([top_stage(pred, p) for p, _ in content], [top_stage(ref, r) for _, r in content])

    attrs = lambda g, nid: {(a["key"].lower(), norm_value(a["value"])) for a in g[nid]["attributes"]}  # noqa: E731
    pred_attrs = {(r, *a) for p, r in m.items() for a in attrs(pn, p)}
    ref_attrs = {(r, *a) for r in m.values() for a in attrs(rn, r)}
    out["attr_p"] = ratio(len(pred_attrs & ref_attrs), len(pred_attrs))
    out["attr_r"] = ratio(len(pred_attrs & ref_attrs), len(ref_attrs))

    pc = {c["key"]: c for c in pred.get("reproducibility", [])}
    rc = {c["key"]: c for c in ref.get("reproducibility", []) if c["key"] in REPRO_KEYS}
    out["checklist_status_acc"] = ratio(sum(pc.get(k, {}).get("status") == c["status"] for k, c in rc.items()), len(rc))
    found = [k for k, c in rc.items() if c["status"] == "found"]
    out["checklist_value_acc"] = ratio(
        sum(
            fuzz.token_set_ratio(norm_text(pc.get(k, {}).get("value")), norm_text(rc[k]["value"])) >= VALUE_THRESHOLD
            for k in found
        ),
        len(found),
    )

    out["related_to_share"] = ratio(sum(e["type"] == "related_to" for e in pred["edges"]), len(pred["edges"]))

    if run and "quotes" in run:
        q = run["quotes"]
    else:
        q = Counter(e["verification"] for e in pred["evidence"])
    total = sum(q.get(k, 0) for k in ("exact", "fuzzy", "failed", "manual"))
    for k in ("exact", "fuzzy", "failed"):
        out[f"quotes_{k}"] = ratio(q.get(k, 0), total)

    unmatched_explicit = [n["id"] for n in pred["nodes"] if n["id"] not in m and n["provenance"] == "explicit"]
    explicit = sum(n["provenance"] == "explicit" for n in pred["nodes"])
    not_in_paper = [i for i in alignment.get("not_in_paper", []) if i in unmatched_explicit]
    out["hallucination_rate"] = ratio(len(not_in_paper), explicit) if "not_in_paper" in alignment else None
    out["evidence_support_rate"] = alignment.get("evidence_support_rate")  # manual sample (§4)

    if run:
        batches = run.get("calls", 0) - run.get("repairs", 0)  # `calls` counts repair calls (and cache hits)
        failed = len(run.get("failed_batches", []))
        out["schema_valid_first"] = ratio(batches - run.get("repairs", 0), batches)
        out["schema_valid_repair"] = ratio(batches - failed, batches)
        out["calls"] = run.get("calls")
        out["wall_s"] = round(sum(run.get("timings_s", {}).values()), 1) or None
        out["peak_rss_mb"] = run.get("peak_rss_mb")
    else:
        out |= dict.fromkeys(("schema_valid_first", "schema_valid_repair", "calls", "wall_s", "peak_rss_mb"))

    out["manual_matches"] = len(alignment.get("add", []))
    out["missed"] = sorted(rn[r]["name"] for r in rn if r not in m.values() and rn[r]["type"] != "stage")
    out["extra"] = sorted(pn[p]["name"] for p in pn if p not in m and pn[p]["type"] != "stage")
    out["unmatched_explicit"] = len(unmatched_explicit)
    return out


# ---- Report (§5) ---------------------------------------------------------------------------

COLUMNS = [
    ("Nodes P", "nodes_p"),
    ("Nodes R", "nodes_r"),
    ("Nodes F1", "nodes_f1"),
    ("Type", "type_acc"),
    ("Edges F1 strict", "edges_strict_f1"),
    ("Edges F1 relaxed", "edges_relaxed_f1"),
    ("Stage ARI", "stage_ari"),
    ("Contrib.", "contribution_acc"),
    ("Phase", "phase_acc"),
    ("Attr P", "attr_p"),
    ("Attr R", "attr_r"),
    ("Checklist status", "checklist_status_acc"),
    ("Checklist value", "checklist_value_acc"),
    ("related_to", "related_to_share"),
    ("Quotes exact", "quotes_exact"),
    ("Quotes failed", "quotes_failed"),
    ("Valid 1st", "schema_valid_first"),
    ("Valid after repair", "schema_valid_repair"),
    ("Halluc.", "hallucination_rate"),
    ("Calls", "calls"),
    ("Time (s)", "wall_s"),
    ("Peak RSS (MB)", "peak_rss_mb"),
]


def cell(v: Any) -> str:
    return "–" if v is None else f"{v:.2f}" if isinstance(v, float) else str(v)


def mean(rows: list[Metrics], key: str) -> float | None:
    vals = [r[key] for r in rows if r.get(key) is not None]
    return sum(vals) / len(vals) if vals else None


def markdown(results: list[tuple[str, Metrics]], header: list[str], skipped: list[str] | None = None) -> str:
    lines = ["# MethodGraph evaluation", "", *header, ""]
    lines += ["| Paper | " + " | ".join(c for c, _ in COLUMNS) + " |", "|---" * (len(COLUMNS) + 1) + "|"]
    for slug, r in results:
        lines.append(f"| {slug} | " + " | ".join(cell(r.get(k)) for _, k in COLUMNS) + " |")
    if len(results) > 1:
        lines.append("| **Mean** | " + " | ".join(cell(mean([r for _, r in results], k)) for _, k in COLUMNS) + " |")
    lines += [
        "",
        "Evidence support rate is a manual sample (§4); hallucination rate needs `not_in_paper` in the alignment file. "
        "Checklist value agreement is automatic (token-set ratio ≥ 80 on `found` items). – = not applicable.",
    ]
    for slug, r in results:
        lines += ["", f"## {slug}", ""]
        if r["manual_matches"]:
            lines.append(f"- Manual matches (alignment file): {r['manual_matches']}")
        if r.get("evidence_support_rate") is not None:
            lines.append(f"- Evidence support rate (manual sample): {cell(r['evidence_support_rate'])}")
        lines.append(f"- Missed reference nodes ({len(r['missed'])}): " + (", ".join(r["missed"]) or "none"))
        lines.append(f"- Unmatched predicted nodes ({len(r['extra'])}): " + (", ".join(r["extra"]) or "none"))
    for s in skipped or []:
        lines.append(f"- skipped {s}")
    return "\n".join(lines) + "\n"


def run_header(run: dict[str, Any] | None) -> str:
    if not run:
        return "bare graph (no run.json)"
    prov = run.get("provider", {})
    prompts = ", ".join(f"{k} v{v}" for k, v in sorted(run.get("prompts", {}).items()))
    return f"{prov.get('kind')} `{prov.get('model')}` (temperature {prov.get('temperature')}); prompts: {prompts}"


# ---- CLI -----------------------------------------------------------------------------------


def slug_of(ref: Path) -> str:
    return ref.name.removesuffix(".json").removesuffix(".graph")


def suite_slugs(index: Path) -> list[str]:
    """Slugs from the first column of the INDEX.md table."""
    rows = [ln.split("|")[1].strip() for ln in index.read_text().splitlines() if ln.startswith("|")]
    return [s for s in rows[2:] if s]


def write(out: Path | None, results: list[tuple[str, Metrics]], report: str) -> None:
    print(report, end="")
    if out:
        out.mkdir(parents=True, exist_ok=True)
        for slug, r in results:
            (out / f"{slug}.json").write_text(json.dumps(r, indent=2) + "\n")
        (out / "report.md").write_text(report)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pred", type=Path)
    ap.add_argument("--ref", type=Path)
    ap.add_argument("--alignment", type=Path)
    ap.add_argument("--suite", type=Path, help="fixtures/papers/INDEX.md")
    ap.add_argument("--runs-dir", type=Path, help="one folder (or <slug>.graph.json) per paper")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args(argv)

    if args.suite:
        if not args.runs_dir:
            ap.error("--suite needs --runs-dir")
        results, skipped, runs = [], [], []
        for slug in suite_slugs(args.suite):
            ref = next(
                (
                    p
                    for p in (
                        ROOT / f"fixtures/expected-graphs/{slug}.graph.json",
                        ROOT / f"eval/local/{slug}.graph.json",
                    )
                    if p.exists()
                ),
                None,
            )
            pred = next((p for p in (args.runs_dir / slug, args.runs_dir / f"{slug}.graph.json") if p.exists()), None)
            if ref is None or pred is None:
                skipped.append(f"{slug}: no {'reference graph' if ref is None else 'run'}")
                continue
            graph, run = load_prediction(pred)
            run_id = (run or {}).get("run_id", args.runs_dir.name)
            align = ROOT / f"eval/alignments/{slug}.{run_id}.json"
            alignment = json.loads(align.read_text()) if align.exists() else None
            results.append((slug, compare(graph, json.loads(ref.read_text()), run, alignment)))
            runs.append(run)
        header = [f"Runs: `{args.runs_dir.name}` · {run_header(next((r for r in runs if r), None))}"]
        write(args.out, results, markdown(results, header, skipped))
        return 0

    if not (args.pred and args.ref):
        ap.error("give --pred and --ref, or --suite and --runs-dir")
    graph, run = load_prediction(args.pred)
    alignment = json.loads(args.alignment.read_text()) if args.alignment else None
    slug = slug_of(args.ref)
    result = compare(graph, json.loads(args.ref.read_text()), run, alignment)
    write(args.out, [(slug, result)], markdown([(slug, result)], [f"Prediction: {run_header(run)}"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
