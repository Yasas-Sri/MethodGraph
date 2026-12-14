# MethodGraph

**Understand a research paper's method as an interactive graph without losing the link to the text that describes it.**

MethodGraph is a local-first desktop app for people who need to understand, implement or reproduce machine-learning papers. It parses a PDF, extracts the methodology into a hierarchical graph, and links every node, edge, hyperparameter and symbol to a verified quote in the paper. Click anything in the graph and the PDF scrolls to the sentence that supports it.

![The workspace: the method graph on the left, the paper with the supporting equation highlighted on the right, and the selected component's details below it](assets/screenshots/workspace.png)

> **Status: alpha (0.1.0), build from source.** The full workflow works on Linux: import, parse, extract, review, edit, export. There are no installers yet, and macOS and Windows are untested. Extraction quality has not been measured on a public reference set yet. See [Limitations](#limitations).

## What a reader gets

- A **3–6 stage overview** of the method that expands into its components.
- **What's new vs borrowed:** components the paper introduces are marked ★; reused ones show their citation.
- A **training vs inference** filter.
- **Notation** collected in one place, each symbol linked to where it is defined.
- **Missing details** flagged per component, plus a **reproducibility checklist** (found / partial / not found) that you can copy as Markdown.
- **One click from any claim to the highlighted passage** in the PDF. Anything the model inferred rather than read is visibly marked as inferred.
- A **review queue** for low-confidence items, an editable graph with undo/redo, and re-extraction that never overwrites your corrections.
- **Export** to JSON (the full graph), Mermaid or Graphviz DOT, optionally filtered to training or inference.
- Works with a **local model** (llama.cpp, Ollama), any **OpenAI-compatible endpoint** (OpenAI, Gemini, OpenRouter, …), **Anthropic's API**, or **no model at all**: in manual mode you draw the graph yourself and attach quotes from the PDF.

![The reproducibility checklist: each item with its status, value, evidence pages and linked components](assets/screenshots/checklist.png)

### Why the quotes can be trusted

The model never gets the last word. Every quote it returns is matched against the parsed text of the paper, exactly or within a small fuzzy tolerance. Anything marked *explicit* must have a quote that was found; otherwise it is demoted to *inferred* or dropped. If the paper doesn't state a detail, MethodGraph records it as missing; it never fills in a typical default.

## Try the UI in five minutes (no model, no Rust)

The UI runs in a browser against a mock backend loaded with two fictional sample papers:

```bash
corepack enable                 # provides pnpm
pnpm -C apps/desktop install
pnpm -C apps/desktop dev:mock   # open the URL it prints
```

## Run the desktop app

### Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 24 | Run `corepack enable` to get the pinned pnpm |
| Rust | stable | Install with [rustup](https://rustup.rs) |
| uv | recent | [uv](https://docs.astral.sh/uv/) installs Python 3.11+ for the worker |
| Tauri system libraries | | Debian/Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`. Other systems: see the [Tauri prerequisites](https://tauri.app/start/prerequisites/) |

### Build and start

```bash
git clone https://github.com/Yasas-Sri/methodologygraph.git methodgraph
cd methodgraph
pnpm -C apps/desktop install
(cd workers/document-worker && uv sync)   # ~1.8 GB: Docling and CPU-only PyTorch
pnpm dev                                   # tauri dev: the app plus the Python worker
```

In development builds the app starts the worker through `uv` from `workers/document-worker`, so nothing else needs to run.

**The first parse downloads Docling's layout and table models** (about 420 MB) from Hugging Face into `~/.cache/huggingface` (or `$HF_HOME`). This needs network access once; later parses run offline. If Docling is too slow on your machine, choose PyMuPDF in Settings for a faster, plainer parse.

### Use it

1. **New project** → pick a paper PDF. MethodGraph copies it into a project folder and parses it.
2. Open **Settings** and choose a model (next section), then **Run extraction**. Or skip that step and click **Edit graph** to build the graph by hand.
3. Read the graph, then switch to **Review** to accept, reject or fix what the model was unsure about.
4. **Export** the graph, or copy the reproducibility checklist as Markdown.

## Connect a model

Open **Settings → Language model**, pick a preset, then press **Test connection**.

| Preset | What to run |
|---|---|
| llama.cpp (local) | `llama-server -m <model>.gguf --port 8080` |
| Ollama (local) | `ollama serve`, then `ollama pull <model>`, and enter that model name |
| Anthropic, OpenAI, Gemini, OpenRouter | Export your key in the shell that starts the app (for example `export ANTHROPIC_API_KEY=…`) and enter the model name |

**API keys are never written to disk.** Settings store only the *name* of the environment variable; the key is read from your environment when a request is made. The first time you save a non-local endpoint, MethodGraph asks you to confirm that the paper's text will be sent there.

Larger instruction-tuned models give better graphs. Local 7–8B models work but miss more. Reasoning ("thinking") models need a higher **Max tokens** (16k or more) so their answers aren't cut off.

## Limitations

- **Linux only so far.** macOS and Windows should build with Tauri but have not been tested.
- **No installers yet.** Packaging (an AppImage that bundles the Python worker) is the next milestone.
- **Text PDFs only.** OCR is off, so scanned or image-only PDFs are rejected.
- **Extraction quality is not yet measured** on a public reference set; treat an extracted graph as a draft to review.
- **Not everything can be edited in the app yet:** edge labels, attributes, `missing[]` and checklist entries are read-only.

## Repository map

| Path | Contents |
|---|---|
| `apps/desktop/` | Tauri 2 app: React + TypeScript UI in `src/`, Rust core in `src-tauri/` (projects, graph validation, edit operations, worker supervision, exporters) |
| `workers/document-worker/` | Python worker: PDF parsing (Docling, PyMuPDF), the extraction pipeline, model providers, response cache |
| `schemas/` | JSON Schemas: the single source of truth for every data shape (graph, document, worker protocol, LLM responses) |
| `prompts/` | Versioned extraction prompts |
| `fixtures/` | Two fictional sample papers (`hyre-sample`, `kestrel-sample`) with hand-built reference graphs |
| `tests/fixtures/` | Invalid graphs (one per validation rule), recorded model replies, export goldens, eval fixtures |
| `scripts/` | Reference validator, type generation, fixture builders, evaluation scripts |

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the checks CI runs, and the handful of rules that keep the graph trustworthy. Please report security issues privately as described in [SECURITY.md](SECURITY.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[Apache-2.0](LICENSE).
