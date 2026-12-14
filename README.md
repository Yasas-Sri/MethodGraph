# MethodGraph

**Understand a research paper's method as an interactive graph without losing the link to the text that describes it.**

MethodGraph is a local-first desktop app (Tauri + React + Rust, with a Python worker) for people who need to understand, implement or reproduce machine-learning papers. It parses a PDF, extracts the methodology into a hierarchical graph, and links every node, edge, hyperparameter and symbol to a verified quote in the paper.

> Status: pre-development. This repository currently holds the plan, schemas, prompts and a sample fixture. Development follows [`docs/TASKS.md`](docs/TASKS.md).

## What a reader gets

- A **3–6 stage overview** of the method that expands into components.
- **What's new vs borrowed:** novel components are highlighted; reused ones show their citation.
- **Training vs inference** filter.
- **Notation** collected in one place, each symbol linked to where it's defined.
- **Missing details** flagged per component, plus a **reproducibility checklist** (found / partial / not found).
- **One click from any claim to the highlighted passage** in the PDF. Inferred content is visibly marked.
- Editable graph with undo/redo; re-extraction never overwrites your corrections.
- Runs on a CPU-only laptop with a local model, faster with any OpenAI-compatible endpoint (OpenAI, Gemini, OpenRouter, Ollama, …) or Anthropic's API, or with no model at all (manual mode).

## Repository map

| Path | Contents |
|---|---|
| `schemas/` | JSON Schemas: graph, normalized document, worker protocol |
| `prompts/` | Versioned extraction prompts |
| `fixtures/` | Fictional sample paper (PDF + normalized document) and its hand-built reference graph |
| `tests/fixtures/invalid/` | One invalid graph per validation rule |
| `scripts/` | Reference validator and fixture builders |
| `.claude/commands/` | `/next-task`, `/check`, `/schema-change` |

## Try the fixtures now

```bash
pip install jsonschema pymupdf reportlab
python scripts/fixtures/build_sample_fixture.py --keep-pdf  # re-derives blocks, bboxes and evidence offsets
python scripts/check_fixtures.py                            # validates against schema + semantic rules
```

Without `--keep-pdf` the builder also regenerates the sample PDF; other reportlab versions produce different bytes, which changes the PDF's hash.

## Python worker and the first parse

The worker (`workers/document-worker`) parses PDFs with [Docling](https://github.com/docling-project/docling), with PyMuPDF as the fallback.

```bash
cd workers/document-worker
uv sync                        # ~1.8 GB venv; torch comes from the CPU-only index
uv run pytest -m "not slow"    # fast tests
uv run pytest -m slow          # Docling parser tests
```

**The first Docling parse downloads its models** (about 420 MB: the Egret-medium layout model and the table-structure model) from Hugging Face into `~/.cache/huggingface` (or `$HF_HOME`). It needs network access once and takes a few minutes. Later parses run offline. To fetch the models ahead of time, run `uv run pytest -m slow` once. OCR is off, so image-only PDFs are rejected with "No extractable text".

## End-to-end test

A Playwright journey runs the UI against the mock backend on the Vite dev server (no Tauri, no worker): open HyRe, expand a stage, click a node, check its evidence highlight, edit, undo, export.

```bash
cd apps/desktop
pnpm exec playwright install chromium   # once
pnpm test:e2e
```

To use a Chromium you already have, set `PLAYWRIGHT_CHROMIUM_PATH` to its executable.

## License

 Apache-2.0.
