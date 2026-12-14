"""Finish a reference graph (P6-01, docs/research/annotation-guide.md): take a graph drawn in the
app's manual mode and add what the app can't record yet, from a hand-written TOML notes file:
which items are inferred (and why), edge labels, attributes, aliases, missing details and the
checklist.

    uv run --project workers/document-worker python scripts/finish_reference.py \\
        --project <app project folder> --notes fixtures/reference-notes/<slug>.toml \\
        --out fixtures/expected-graphs/<slug>.graph.json

Quotes in the notes must be copied from the paper: each is looked up in the parsed document
(exact, or fuzzy for ligatures/hyphenation) and becomes evidence; one that isn't found is an
error, never a guess. The result must pass the reference validator, or nothing is written."""

from __future__ import annotations

import argparse
import json
import sys
import tomllib
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_fixtures import schema_errors, semantic_check  # noqa: E402

from methodgraph_worker.extraction.reproducibility import KEYS  # noqa: E402
from methodgraph_worker.extraction.verify import match  # noqa: E402

GRAPH_FILE = "graph/current.json"
DOCUMENT_FILE = "document/normalized-document.json"
EVIDENCE_KIND = {"table": "table", "figure": "figure", "caption": "caption", "equation": "equation"}


class NotesError(ValueError):
    pass


class Names:
    """Notes name nodes as drawn in the app (ids aren't shown there) and edges as "Source -> Target";
    ids work too."""

    def __init__(self, graph: dict[str, Any]):
        self.nodes = {n["id"]: n for n in graph["nodes"]}
        self.edges = {e["id"]: e for e in graph["edges"]}
        self.by_name: dict[str, list[str]] = {}
        for n in graph["nodes"]:
            self.by_name.setdefault(n["name"].strip().casefold(), []).append(n["id"])

    def node(self, ref: str, where: str) -> str:
        if ref in self.nodes:
            return ref
        ids = self.by_name.get(ref.strip().casefold(), [])
        if len(ids) != 1:
            why = "no node named" if not ids else f"several nodes ({', '.join(ids)}) are named"
            raise NotesError(f"{where}: {why} {ref!r}")
        return ids[0]

    def edge(self, ref: str, where: str) -> str:
        if ref in self.edges:
            return ref
        if "->" not in ref:
            raise NotesError(f"{where}: {ref!r} is neither an edge id nor 'Source -> Target'")
        a, b = (self.node(x, where) for x in ref.split("->", 1))
        ids = [e["id"] for e in self.edges.values() if (e["source"], e["target"]) == (a, b)]
        if len(ids) != 1:
            if not ids:
                raise NotesError(f"{where}: no edge {ref!r}")
            options = ", ".join(f"{i} ({self.edges[i]['type']})" for i in ids)
            raise NotesError(f"{where}: several edges {ref!r}; use an id: {options}")
        return ids[0]

    def item(self, ref: str, where: str) -> str:
        return self.edge(ref, where) if "->" in ref or ref in self.edges else self.node(ref, where)


class Quotes:
    """Turns quotes into evidence items in `graph["evidence"]`, reusing an existing item for the
    same location."""

    def __init__(self, graph: dict[str, Any], doc: dict[str, Any]):
        self.graph = graph
        self.blocks = [b for b in doc["blocks"] if b["text"].strip()]
        self.sections = {s["id"]: s for s in doc["sections"]}
        self.next = 1 + max([int(e["id"][3:]) for e in graph["evidence"] if e["id"][3:].isdigit()] or [0])

    def ids(self, quotes: list[str], where: str) -> list[str]:
        return [self.one(q, where) for q in quotes]

    def one(self, quote: str, where: str) -> str:
        found = None
        for b in self.blocks:
            verification, start, end = match(b["text"], quote)
            if verification == "exact" or (verification == "fuzzy" and found is None):
                found = (b, verification, start, end)
                if verification == "exact":
                    break
        if found is None:
            raise NotesError(f"{where}: quote not found in the paper: {quote!r}")
        b, verification, start, end = found
        for e in self.graph["evidence"]:
            if (e["block_id"], e["char_start"], e["char_end"]) == (b["id"], start, end):
                return e["id"]
        sec = self.sections.get(b.get("section_id") or "")
        item = {
            "id": f"ev_{self.next:02d}",
            "kind": EVIDENCE_KIND.get(b["kind"], "text"),
            "block_id": b["id"],
            "quote": quote[:300],
            "page": b["page"],
            "section": (f"{sec['number']} {sec['heading']}" if sec.get("number") else sec["heading"]) if sec else None,
            "char_start": start,
            "char_end": end,
            "bbox": b["bbox"],
            "verification": verification,
        }
        self.next += 1
        self.graph["evidence"].append(item)
        return item["id"]


def attribute(a: dict[str, Any], quotes: Quotes, where: str) -> dict[str, Any]:
    unknown = set(a) - {"key", "value", "unit", "quote", "quotes", "inferred"}
    if unknown or "key" not in a or "value" not in a:
        raise NotesError(f"{where}: an attribute needs key and value (got {sorted(a)})")
    texts = [a["quote"]] if "quote" in a else list(a.get("quotes", []))
    inferred = bool(a.get("inferred", False))
    if not texts and not inferred:
        raise NotesError(f"{where}.{a['key']}: give the quote it comes from, or inferred = true")
    return {
        "key": a["key"],
        "value": a["value"],
        "unit": a.get("unit"),
        "provenance": "inferred" if inferred else "explicit",
        "evidence_ids": quotes.ids(texts, f"{where}.{a['key']}"),
    }


def finish(graph: dict[str, Any], doc: dict[str, Any], notes: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """The finished graph and the checklist keys left out of the notes (set to not_found)."""
    g = json.loads(json.dumps(graph))
    quotes = Quotes(g, doc)
    names = Names(g)
    nodes = names.nodes
    if rejected := [x["id"] for x in [*g["nodes"], *g["edges"]] if x["review_status"] == "rejected"]:
        raise NotesError(f"delete rejected items in the app first: {', '.join(rejected)}")

    inferred = {names.item(ref, "[inferred]"): why for ref, why in notes.get("inferred", {}).items()}
    for item in [*g["nodes"], *g["edges"]]:
        item["review_status"] = "accepted"
        if item["id"] in inferred:
            item["provenance"] = "inferred"
            item["user_note"] = inferred[item["id"]] or None
        elif item["provenance"] == "user_added":
            item["provenance"] = "explicit"

    for ref, label in notes.get("labels", {}).items():
        names.edges[names.edge(ref, "[labels]")]["label"] = label

    for ref, extra in notes.get("nodes", {}).items():
        where = f"[nodes.{json.dumps(ref)}]"
        nid = names.node(ref, where)
        if unknown := set(extra) - {"aliases", "attributes", "missing", "reused_from"}:
            raise NotesError(f"{where}: unknown fields {sorted(unknown)}")
        n = nodes[nid]
        n["aliases"] = list(extra.get("aliases", n.get("aliases", [])))
        if "reused_from" in extra:
            n["reused_from"] = extra["reused_from"]
        n["attributes"] = [attribute(a, quotes, where) for a in extra.get("attributes", [])]
        n["missing"] = [{"field": m["field"], "note": m["note"]} for m in extra.get("missing", [])]

    given = {c["key"]: c for c in notes.get("checklist", [])}
    if unknown := sorted(set(given) - set(KEYS)):
        raise NotesError(f"[[checklist]]: unknown keys {', '.join(unknown)}")
    defaulted = [k for k in KEYS if k not in given]
    g["reproducibility"] = []
    for key in KEYS:
        c = given.get(key, {"status": "not_found"})
        found = c["status"] != "not_found"
        if found and not (c.get("value") and c.get("quotes")):
            raise NotesError(f"[[checklist]] {key}: {c['status']} needs a value and quotes")
        linked = [names.node(ref, f"[[checklist]] {key}") for ref in c.get("nodes", [])]
        g["reproducibility"].append(
            {
                "key": key,
                "label": None,
                "status": c["status"],
                "value": c["value"] if found else None,
                "node_ids": linked,
                "evidence_ids": quotes.ids(c.get("quotes", []), f"[[checklist]] {key}") if found else [],
            }
        )
    return g, defaulted


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", type=Path, required=True, help="the app's project folder")
    ap.add_argument("--notes", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    graph = json.loads((args.project / GRAPH_FILE).read_text())
    doc = json.loads((args.project / DOCUMENT_FILE).read_text())
    try:
        g, defaulted = finish(graph, doc, tomllib.loads(args.notes.read_text()))
    except (NotesError, tomllib.TOMLDecodeError, KeyError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    errors = schema_errors(g, "graph.schema.json")
    warnings: list[str] = []
    if not errors:
        errors, warnings = semantic_check(g, doc)
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"error: {e}", file=sys.stderr)
    if errors:
        print("nothing written", file=sys.stderr)
        return 1
    if defaulted:
        print(f"checklist keys not in the notes, set to not_found: {', '.join(defaulted)}")
    args.out.write_text(json.dumps(g, indent=2, ensure_ascii=False) + "\n")
    print(f"{args.out}: {len(g['nodes'])} nodes, {len(g['edges'])} edges, {len(g['evidence'])} evidence")
    return 0


if __name__ == "__main__":
    sys.exit(main())
