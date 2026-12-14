"""E10 step 1: assemble `graph.candidate.json` from the verified nodes and edges
(extraction-pipeline.md E10). Rust validates it fully and promotes it."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import jsonschema

from methodgraph_worker.prompts import SCHEMAS_DIR

GRAPH_SCHEMA = SCHEMAS_DIR.parent / "graph.schema.json"
EVIDENCE_KIND = {"equation": "equation", "caption": "caption", "figure": "figure", "table": "table"}  # else text


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


class _Evidence:
    """The graph's flat evidence list; each distinct verified quote location gets one `ev_NNN` id."""

    def __init__(self, doc: dict[str, Any]):
        self.blocks = {b["id"]: b for b in doc["blocks"]}
        self.sections = {s["id"]: s for s in doc["sections"]}
        self.items: list[dict[str, Any]] = []
        self.ids: dict[tuple[Any, ...], str] = {}

    def ids_for(self, evidence: list[dict[str, Any]]) -> list[str]:
        out: list[str] = []
        for e in evidence:
            block = self.blocks.get(e["block_id"] or "")
            if block is None:
                continue  # a quote citing an unknown passage has no block to point at (V013)
            key = (e["block_id"], e["quote"], e["char_start"], e["verification"])
            if key not in self.ids:
                self.ids[key] = f"ev_{len(self.items) + 1:03d}"
                sec = self.sections.get(block["section_id"] or "")
                self.items.append(
                    {
                        "id": self.ids[key],
                        "kind": EVIDENCE_KIND.get(block["kind"], "text"),
                        "block_id": e["block_id"],
                        "quote": _cut(e["quote"], 300),
                        "page": block["page"],
                        "section": (f"{sec['number']} {sec['heading']}" if sec["number"] else sec["heading"])
                        if sec
                        else None,
                        "char_start": e["char_start"],
                        "char_end": e["char_end"],
                        "bbox": block["bbox"],
                        "verification": e["verification"],
                    }
                )
            if self.ids[key] not in out:
                out.append(self.ids[key])
        return out


def assemble(
    doc: dict[str, Any],
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    run_id: str,
    checklist: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """`nodes`: E6 output after E7 (`parent_id`, verified evidence); `edges`: E8 output;
    `checklist`: E9 items (verified evidence only), or None when E9 failed (then the checklist
    stays empty rather than claiming every item is not_found)."""
    ev = _Evidence(doc)
    meta = doc["metadata"]
    slug = doc["document_id"].removeprefix("doc_")
    graph_nodes = []
    for n in nodes:
        graph_nodes.append(
            {
                "id": n["id"],
                "type": n["type"],
                "name": _cut(n["name"], 120),
                "aliases": n["aliases"],
                "description": _cut(n["description"], 600),
                "parent_id": n["parent_id"],
                "contribution": n["contribution"],
                "reused_from": n["reused_from"] if n["contribution"] == "reused" else None,  # V010
                "phase": n["phase"],
                "inputs": n["inputs"],
                "outputs": n["outputs"],
                # E7 dropped every attribute without a verified quote, so the rest are explicit
                "attributes": [
                    {
                        "key": a["key"],
                        "value": a["value"],
                        "unit": a["unit"],
                        "provenance": "explicit",
                        "evidence_ids": ev.ids_for(a["evidence"]),
                    }
                    for a in n["attributes"]
                    if a["key"]
                ],
                "notation": [
                    {"symbol": x["symbol"], "meaning": x["meaning"], "evidence_ids": ev.ids_for(x["evidence"])}
                    for x in n["notation"]
                    if x["symbol"] and x["meaning"]
                ],
                "missing": [m for m in n["missing"] if m["field"]],
                "provenance": n["stated"],
                "confidence": None,
                "review_status": "unreviewed",
                "evidence_ids": ev.ids_for(n["evidence"]),
                "extraction_run_id": run_id,
                "user_note": n.get("user_note"),
            }
        )
    graph_edges = [
        {
            "id": e["id"],
            "source": e["source"],
            "target": e["target"],
            "type": e["type"],
            "label": _cut(e["label"], 120),
            "provenance": e["stated"],
            "confidence": None,
            "review_status": "unreviewed",
            "evidence_ids": ev.ids_for(e["evidence"]),
            "extraction_run_id": run_id,
            "user_note": e["user_note"],
        }
        for e in edges
    ]
    return {
        "schema_version": "1.0",
        "graph_id": f"graph_{slug}",
        "paper": {
            "paper_id": f"paper_{slug}",
            "title": meta["title"] or doc["source"]["filename"],
            "authors": meta["authors"],
            "year": meta["year"],
            "arxiv_id": meta["arxiv_id"],
            "doi": meta["doi"],
            "source_sha256": doc["source"]["sha256"],
            "document_id": doc["document_id"],
        },
        "nodes": graph_nodes,
        "edges": graph_edges,
        "evidence": ev.items,
        "reproducibility": [
            {
                "key": r["key"],
                "status": r["status"],
                "value": r["value"],
                "node_ids": r["node_ids"],
                "evidence_ids": ev.ids_for(r["evidence"]),
            }
            for r in checklist or []
        ],
        "revision": {
            "number": 1,
            "created_at": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "reason": "initial_extraction",
            "parent_revision": None,
            "extraction_run_id": run_id,
        },
    }


def schema_problems(graph: dict[str, Any]) -> list[str]:
    """Schema check for run.json; the semantic V rules run in Rust before promotion."""
    validator = jsonschema.Draft202012Validator(json.loads(GRAPH_SCHEMA.read_text()))
    return [f"{e.json_path}: {e.message}" for e in validator.iter_errors(graph)]
