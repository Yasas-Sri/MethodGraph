"""Long-running protocol methods (architecture.md §5)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from methodgraph_worker.extraction.pipeline import run_extraction
from methodgraph_worker.fsutil import write_json_atomic
from methodgraph_worker.parsers import DoclingParser, Parser, PyMuPDFParser, dump
from methodgraph_worker.protocol import Handler, JobContext, WorkerError
from methodgraph_worker.providers import LLMRequest, ProviderConfig, make_provider


class ParseParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pdf_path: Path
    output_path: Path
    parser: Literal["docling", "pymupdf"]
    document_id: str | None = Field(None, pattern=r"^[a-z][a-z0-9_]*$", max_length=80)


def _parser(name: str) -> Parser:
    return DoclingParser() if name == "docling" else PyMuPDFParser()


def parse_document(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    try:
        p = ParseParams.model_validate(params)
    except ValidationError as e:
        raise WorkerError("bad_request", f"Invalid parse_document params: {e.errors()[0]['msg']}") from e
    doc = _parser(p.parser).parse(
        p.pdf_path, lambda cur, total, msg: ctx.progress("parse", cur, total, msg), ctx.cancelled
    )
    data = dump(doc)
    if p.document_id:
        data["document_id"] = p.document_id
    write_json_atomic(p.output_path, data)
    return {"output_path": str(p.output_path), "warnings": len(doc.warnings)}


# "JSON" in the prompt: json_object mode needs it on OpenAI. A few tokens, not 1, so every server
# returns some text.
PING = LLMRequest("test_provider", "1", 'Reply with the JSON {"ok": true} and nothing else.', "ping", max_tokens=8)


def test_provider(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Settings' "Test connection": one tiny request with the configured provider."""
    try:
        cfg = ProviderConfig.model_validate(params.get("provider"))
    except ValidationError as e:
        raise WorkerError("bad_request", f"Invalid provider: {e.errors()[0]['msg']}") from e
    start = time.monotonic()
    try:
        reply = make_provider(cfg).complete(PING)
    except WorkerError as e:
        if not (e.details or {}).get("cut_off"):
            raise
        reply = "(answer cut off at the test's tiny token limit: the connection works)"
    return {"model": cfg.model, "latency_ms": round((time.monotonic() - start) * 1000), "reply": reply[:200]}


class ExtractParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_path: Path
    output_path: Path  # graph.candidate.json; run.json and the raw logs go next to it
    run_id: str
    provider: ProviderConfig
    cache_dir: Path | None = None
    stages: list[str] | None = None  # accepted; a partial run (resume from a stage) isn't implemented yet


def extract_graph(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    try:
        p = ExtractParams.model_validate(params)
    except ValidationError as e:
        raise WorkerError("bad_request", f"Invalid extract_graph params: {e.errors()[0]['msg']}") from e
    run = run_extraction(
        p.document_path,
        p.output_path,
        p.run_id,
        make_provider(p.provider),
        p.cache_dir,
        ctx.progress,
        ctx.cancelled,
    )
    return {
        "output_path": str(p.output_path),
        "calls": run["calls"],
        "cache_hits": run["cache_hits"],
        "failed_quotes": run["quotes"]["failed"],
    }


HANDLERS: dict[str, Handler] = {
    "parse_document": parse_document,
    "extract_graph": extract_graph,
    "test_provider": test_provider,
}
