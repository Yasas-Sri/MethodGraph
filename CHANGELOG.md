# Changelog

All notable changes to MethodGraph are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/). Until 1.0, minor versions may include breaking changes. Graph files carry a `schema_version`, so a breaking schema change can be detected and migrated.

## [Unreleased]

The first public alpha, 0.1.0, will be cut from this section once packaging is done. Everything below is in `main` now.

### Added

**Reading a paper**
- Graph view of the method, with stages that expand into components, laid out automatically.
- An inspector showing the selected item's description, inputs and outputs, attributes, notation and evidence.
- A PDF panel beside the graph. Clicking a quote scrolls to it and highlights the passage, and says when its location is only approximate.
- Visual encoding:
  - ★ for components new in the paper; a muted style for reused ones, with their citation;
  - dashed outlines for inferred items;
  - training and inference chips;
  - warnings for missing details and unsupported claims.
- A training / inference filter, node search (`/`), expand and collapse all, fit to view (`f`), an optional minimap, and a legend.
- Tabs:
  - **Reproducibility:** a found / partial / not found checklist, with "show only gaps" and copy as Markdown;
  - **Notation:** every symbol with its meaning and where it is defined;
  - **Outline:** the paper's sections, with method sections marked.

**Projects and parsing**
- A library of projects: import a PDF, then open, reveal or remove a project. Deleting a project's files needs a second confirmation.
- PDF parsing in a background Python worker, with Docling (layout, tables, equations) or PyMuPDF (fast). Shows progress, warnings, cancel and retry with the other parser.
- Each project is a plain folder (`paper.pdf`, the parsed document, the graph). Writes are atomic, and a SQLite index makes the library fast.

**Extraction**
- A staged extraction pipeline:
  - passage selection;
  - node extraction;
  - merging duplicates;
  - stage grouping;
  - quote verification;
  - edge extraction;
  - the reproducibility checklist;
  - assembly.
- Every quote the model returns is checked against the paper (exactly or fuzzily). Unverified items are demoted to *inferred* or dropped, and missing details are recorded, never filled in.
- Model providers:
  - any OpenAI-compatible endpoint (llama.cpp, Ollama, OpenAI, Gemini, OpenRouter);
  - Anthropic's API.
- Presets, "Test connection", JSON-schema or JSON-object output, and one repair retry for invalid responses.
- A response cache, so a cancelled or failed extraction resumes without repeating finished model calls.
- An extraction panel with per-stage progress, cancel, resume and a run summary (quotes verified, items demoted or dropped, calls, cache hits).
- A warning shown on every screen when papers would be sent to a remote endpoint, which you must confirm once.

**Editing and review**
- Inline edits in the inspector, and structural edits on the canvas: add, connect, re-parent, delete. Every edit is validated before it's applied, and supports undo and redo.
- Review mode: a queue of low-confidence and unverified items to accept, reject or edit, with keyboard shortcuts.
- Attach evidence by selecting text in the PDF.
- Re-extraction merges into the current graph without overwriting anything you accepted, edited, rejected or added, and shows a merge report.
- Manual mode: build the graph without any model.

**Export**
- JSON (the full graph), Mermaid flowchart, and Graphviz DOT. Each can be filtered to training or inference.

**For developers**
- JSON Schemas as the single source of truth, with generated TypeScript and pydantic types.
- Two graph validators kept in parity: a Python reference and the Rust one used by the app. Each rule has an invalid fixture.
- Two fictional sample papers with reference graphs; a mock backend for UI work without Rust or Python; a Playwright end-to-end test.
- Evaluation scripts:
  - building reference graphs;
  - scoring extracted graphs against them (node and edge matching, evidence support, hallucination rate);
  - running a whole model comparison suite with timing and memory.
- CI for lint, type checks, tests, fixture validation, generated-type drift and Mermaid rendering, plus nightly Docling parser tests.

### Changed
- A consistent visual design across all screens: design tokens, shared button, field, chip and menu styles, and a readable initial zoom for large graphs.

[Unreleased]: https://github.com/Yasas-Sri/methodologygraph/commits/main
