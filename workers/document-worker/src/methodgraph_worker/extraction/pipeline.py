"""The extraction run: E3 → E4 → E5 → E6 → E7 → E8 → E9 → assembly, with run.json
(extraction-pipeline.md), then E9 (the reproducibility checklist)."""

from __future__ import annotations

import json
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from methodgraph_worker import __version__
from methodgraph_worker.cache import CachedProvider
from methodgraph_worker.extraction import passages as e3
from methodgraph_worker.extraction.assemble import assemble, schema_problems
from methodgraph_worker.extraction.edges import extract_edges
from methodgraph_worker.extraction.merge import merge
from methodgraph_worker.extraction.nodes import extract_nodes
from methodgraph_worker.extraction.reproducibility import extract_checklist
from methodgraph_worker.extraction.stages import group_stages
from methodgraph_worker.extraction.verify import Verifier, verify_nodes
from methodgraph_worker.fsutil import write_json_atomic
from methodgraph_worker.models.generated.document import Document
from methodgraph_worker.prompts import load
from methodgraph_worker.protocol import Cancelled
from methodgraph_worker.providers import LLMRequest, Provider, ProviderConfig
from methodgraph_worker.providers.replay import PROVIDER_FILE

Progress = Callable[[str, int, int | None, str], None]
CANDIDATE_FILE = "graph.candidate.json"
PROMPTS = ("extract_nodes", "group_stages", "extract_edges", "extract_reproducibility")


@dataclass
class _Counting:
    """Call counter when there is no cache (cache hits stay 0)."""

    provider: Provider
    calls: int = 0
    cache_hits: int = 0

    @property
    def config(self) -> ProviderConfig:
        return self.provider.config

    def complete(self, req: LLMRequest) -> str:
        self.calls += 1
        return self.provider.complete(req)


def run_extraction(
    document_path: Path,
    output_path: Path,
    run_id: str,
    provider: Provider,
    cache_dir: Path | None = None,
    progress: Progress = lambda _s, _c, _t, _m: None,
    cancelled: Callable[[], bool] = lambda: False,
) -> dict[str, Any]:
    """Writes `output_path` (graph.candidate.json) and, next to it, run.json, passages.json and the
    raw response logs. Returns run.json's content."""
    run_dir = output_path.parent
    run_dir.mkdir(parents=True, exist_ok=True)
    llm: CachedProvider | _Counting = CachedProvider(provider, cache_dir) if cache_dir else _Counting(provider)
    data = json.loads(document_path.read_text(encoding="utf-8"))
    doc = Document.model_validate(data)
    title = doc.metadata.title or doc.source.filename
    cfg = provider.config
    run: dict[str, Any] = {
        "run_id": run_id,
        "started_at": _now(),
        "finished_at": None,
        "status": "running",
        "worker_version": __version__,
        "parser": {"name": doc.parser.name, "version": doc.parser.version},
        "provider": {"kind": cfg.kind, "base_url_host": cfg.host, "model": cfg.model, "temperature": cfg.temperature},
        "prompts": {p: int(load(p).version) for p in PROMPTS},
        "timings_s": {},
    }
    timer = time.monotonic()

    def lap(stage: str) -> None:
        nonlocal timer
        run["timings_s"][stage] = round(time.monotonic() - timer, 2)
        timer = time.monotonic()

    def stage_progress(stage: str) -> Callable[[int, int, str], None]:
        return lambda cur, total, msg: progress(stage, cur, total, msg)

    try:
        progress("select_passages", 0, None, "Selecting passages")
        selected = e3.select(doc)
        batches = e3.batch(doc, selected)
        e3.save(run_dir / "passages.json", selected, batches)
        lap("E3")

        found = extract_nodes(llm, batches, title, run_dir, stage_progress("extract_nodes"), cancelled)
        lap("E4")
        merged = merge(found.candidates)
        lap("E5")
        if cancelled():
            raise Cancelled()
        progress("group_stages", 0, 1, "Grouping into stages")
        staged = group_stages(llm, merged.nodes, selected, doc, title, run_dir)
        lap("E6")
        verifier = Verifier(doc, selected)
        verified = verify_nodes(staged.nodes, verifier)
        lap("E7")
        edges = extract_edges(
            llm,
            verified.nodes,
            selected,
            verifier,
            title,
            run_dir,
            on_progress=stage_progress("extract_edges"),
            cancelled=cancelled,
        )
        lap("E8")
        if cancelled():
            raise Cancelled()
        progress("extract_reproducibility", 0, 1, "Filling in the reproducibility checklist")
        checklist, checklist_passages = extract_checklist(llm, doc, verified.nodes, title, run_dir)
        e3.save(run_dir / "passages.json", selected, batches, checklist_passages)
        lap("E9")

        progress("assemble", 0, 1, "Assembling the graph")
        graph = assemble(data, verified.nodes, edges.edges, run_id, None if checklist.failed else checklist.items)
        write_json_atomic(output_path, graph)
        run |= {
            "status": "completed",
            "repairs": found.repairs + staged.repairs + edges.repairs + checklist.repairs,
            "failed_batches": found.failed_batches
            + ([staged.failed] if staged.failed else [])
            + edges.failed_batches
            + ([checklist.failed] if checklist.failed else []),
            "stage_fallback": staged.fallback,
            "quotes": {
                k: verified.quotes[k] + edges.quotes[k] + checklist.quotes[k] for k in ("exact", "fuzzy", "failed")
            },
            "checklist_downgraded": checklist.downgraded,
            "demoted_to_inferred": verified.demoted + edges.demoted,
            "dropped": verified.dropped + [{"kind": "edge", **d} for d in edges.dropped],
            "possible_duplicates": merged.possible_duplicates,
            "missing_components": edges.missing_components,
            "schema_problems": schema_problems(graph),
        }
    except Cancelled:
        run["status"] = "cancelled"
        raise
    except Exception:
        run["status"] = "failed"
        raise
    finally:
        run |= {"finished_at": _now(), "calls": llm.calls, "cache_hits": llm.cache_hits}
        write_json_atomic(run_dir / "run.json", run)
    return run


def record(document_path: Path, replay_dir: Path, provider: Provider) -> tuple[dict[str, Any], dict[str, Any]]:
    """Run the pipeline with a real provider and keep every response as a replay set
    (extraction-pipeline.md "Replay provider"): the cache format is the replay format, so the
    replay dir is simply the run's cache. A rerun after a failure (rate limit, network) resumes from
    the responses already saved; entries the completed run didn't use are removed afterwards, so
    the set matches one run. Returns (run.json, graph.candidate.json)."""
    replay_dir.mkdir(parents=True, exist_ok=True)
    write_json_atomic(replay_dir / PROVIDER_FILE, provider.config.model_dump(mode="json", exclude={"replay_dir"}))
    cached = CachedProvider(provider, replay_dir)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / CANDIDATE_FILE
        run = run_extraction(document_path, out, "run-record", cached)
        graph = json.loads(out.read_text(encoding="utf-8"))
    for old in replay_dir.glob("*.json"):
        if old.name != PROVIDER_FILE and old.stem not in cached.used:
            old.unlink()
    return run | {"cache_hits": cached.cache_hits}, graph


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")
