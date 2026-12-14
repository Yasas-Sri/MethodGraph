# Contributing to MethodGraph

Thanks for helping. This guide covers setting up the code, the checks your change must pass, and the few rules that keep MethodGraph's graphs trustworthy. Read the [rules](#the-rules) before your first change to extraction, the graph, or the validators.

## Finding something to work on

- Issues labelled **`good first issue`** are small, self-contained and have a clear way to check them.
- Comment on an issue before you start, so two people don't do the same work. If an issue has been claimed but nothing has happened for two weeks, ask in the issue whether you can take it over.
- For anything bigger than a bug fix, open an issue (or comment on one) describing your approach before writing code. A change that needs a new data field or a new extraction step is a design change and should be discussed first.

## How the code fits together

```
apps/desktop/src/          React + TypeScript UI (feature folders under src/features/)
apps/desktop/src-tauri/    Rust core: projects, graph storage and edits, validation, exporters, worker supervisor
workers/document-worker/   Python worker: PDF parsing, extraction stages, model providers, cache
schemas/                   JSON Schemas, the source of truth for every data shape
prompts/                   Extraction prompts (versioned)
```

The UI talks to the Rust core through Tauri commands. The Rust core runs the Python worker as a child process and talks to it in JSON lines (`schemas/worker-protocol.schema.json`). A project is a plain folder: `project.json`, `paper.pdf`, `document/normalized-document.json` and `graph/current.json`.

Extraction runs as a pipeline of small stages in `workers/document-worker/src/methodgraph_worker/extraction/`:
- choose the method passages;
- extract nodes;
- merge duplicates;
- group them into stages;
- verify every quote against the paper;
- extract edges;
- fill the reproducibility checklist;
- assemble the graph.

Each stage is a pure function you can test without a model.

## Setup

You need Node.js 24 (`corepack enable` provides the pinned pnpm), stable Rust, [uv](https://docs.astral.sh/uv/), and on Linux the Tauri system libraries listed in the [README](README.md#prerequisites).

```bash
pnpm -C apps/desktop install
(cd workers/document-worker && uv sync)
```

| To work on | Run |
|---|---|
| UI only (fast, no Rust or Python) | `pnpm -C apps/desktop dev:mock`: the UI with a mock backend and the two sample papers |
| The whole app | `pnpm dev` (runs `tauri dev`; the worker starts through uv) |
| The worker alone | `cd workers/document-worker && uv run pytest -m "not slow"` |

Most UI work can be done entirely in `dev:mock`. If your change needs a new backend call, add it to the `Backend` interface (`apps/desktop/src/lib/backend/Backend.ts`) and implement it in both `MockBackend` and `TauriBackend`.

## Checks

CI runs all of these on every pull request. Run the ones for the parts you touched before pushing:

```bash
# UI
pnpm -C apps/desktop lint && pnpm -C apps/desktop typecheck && pnpm -C apps/desktop test

# Rust
(cd apps/desktop/src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test)

# Python worker
(cd workers/document-worker && uv run ruff check && uv run ruff format --check && uv run pyright && uv run pytest -m "not slow")

# Fixtures and generated types
uv run --project workers/document-worker python scripts/check_fixtures.py
scripts/gen_types.sh && git diff --exit-code -- apps/desktop/src/lib/types/generated workers/document-worker/src/methodgraph_worker/models/generated
```

End-to-end test (Playwright against the mock backend):

```bash
pnpm -C apps/desktop exec playwright install chromium   # once
pnpm -C apps/desktop test:e2e
```

`uv run pytest -m slow` runs the Docling parser tests; CI runs them nightly. The first run downloads about 420 MB of models.

Formatters: `pnpm -C apps/desktop exec prettier --write .`, `cargo fmt`, `uv run ruff format`.

## The rules

MethodGraph is only useful if a reader can trust that the graph says what the paper says. These rules protect that. A pull request that breaks one will be asked to change, however good the rest of it is.

1. **Never invent methodology.** No code path may add a pipeline step, hyperparameter value, dataset split, optimizer or edge that the paper doesn't state. Missing information is recorded as `missing[]` or as a checklist item with status `not_found`, never filled in with a default.
2. **Explicit means verified.** An `explicit` node, edge or attribute must have evidence whose verification is `exact`, `fuzzy` or `manual`. If a quote can't be found in the paper, the item is demoted to `inferred` or dropped.
3. **Never trust model output.** Every model response is validated against its schema in `schemas/llm/`, with one repair retry; after that the failure is recorded and extraction continues.
4. **Schemas first.** To change a data shape:
   1. Edit `schemas/*.json`.
   2. Run `scripts/gen_types.sh`.
   3. Update the Rust types in `src-tauri/src/graph/`.
   4. Update both validators.
   5. Update the fixtures.
   
   Never hand-edit files under `generated/`. An additive change (a new optional field) is fine. A breaking change needs a migration; discuss it in an issue first.
5. **The two validators stay in parity.** Every rule (`V001`… errors, `W001`… warnings) exists in both `scripts/check_fixtures.py` (the reference) and `apps/desktop/src-tauri/src/graph/validate.rs`, and has an invalid fixture in `tests/fixtures/invalid/`. Rebuild those with `python scripts/fixtures/build_invalid_fixtures.py`.
6. **User work is sacred.** Re-extraction never overwrites items with review status `accepted`, `edited` or `rejected`, or with provenance `user_added`. Graph writes are atomic (write a temp file, then rename).
7. **No network in tests.** Model calls in tests go through the replay provider (`tests/fixtures/replay/`) or a local fake server. Missing replay data is a test failure, never a reason to call a real API.
8. **Paper text is untrusted.** Never pass it to a shell command or `eval`. In prompts it goes only inside the `{{passages}}` slot.
9. **No secrets on disk.** API keys come from the environment variable named in settings. Never write a key to settings, project files, logs or fixtures.
10. **The UI never imports Tauri directly.** Components use `useBackend()`; only `src/lib/backend/tauri/` touches `@tauri-apps/api`.
11. **No real papers in the repository.** Only the fictional samples (`hyre-sample`, `kestrel-sample`) are committed. If you test with arXiv papers, keep them local; tests must not depend on them.

## Conventions

- **TypeScript:** strict mode, no `any` (use `unknown` and narrow it), app state in Zustand, styling with Tailwind using the tokens and component classes in `src/index.css` (`btn`, `field`, `chip`, …) instead of new one-off colours.
- **Rust:** `thiserror` error enums; Tauri commands stay thin wrappers around module functions; no `unwrap()`/`expect()` outside tests; **no `unsafe`**; logs through `tracing`.
- **Python:** 3.11+, type hints everywhere, pydantic v2, ruff (line length 120), pyright clean. Keep pipeline stages small, pure and unit-tested.
- **IDs:** match `^[a-z][a-z0-9_]*$`.
- **Prompts:** changing a prompt's wording means bumping the `version` in its header.
- **Tests:** write the test first where the behaviour is testable. A bug fix comes with a test that fails without it.

## Pull requests

- One topic per pull request; keep it small enough to review in one sitting.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages and the PR title: `feat(graph): …`, `fix(worker): …`, `docs: …`, `test(export): …`.
- Fill in what changed, why, and how you checked it. Add a screenshot for UI changes.
- All CI checks must pass. A maintainer will review; expect questions, especially on anything that touches the rules above.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.

By contributing you agree that your contributions are licensed under the project's [Apache-2.0 license](LICENSE).

## Getting help

Ask in the issue you're working on, or open a discussion issue. Include what you ran, what you expected, and what happened (full error output, OS, and versions of Node, Rust and uv).
