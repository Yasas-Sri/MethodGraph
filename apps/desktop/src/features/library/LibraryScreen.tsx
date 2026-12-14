// Library (ui-spec §1): a list of projects with title, authors, status and last opened, plus
// New project, Open, Reveal folder and Remove (deleting files needs a second confirmation).

import { FileText, FolderOpen, Plus, Settings, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ProjectStatus, ProjectSummary } from "../../lib/backend/Backend";
import { useBackend } from "../../lib/backend/backendContext";
import { backendError } from "../../lib/backend/errors";
import { RemoteBadge } from "../settings/RemoteBadge";
import { nameFromPath } from "./nameFromPath";

const STATUS_STYLE: Record<ProjectStatus, string> = {
  parsing: "bg-warn-soft text-warn",
  ready: "bg-subtle text-ink-2",
  extracting: "bg-accent-soft text-accent",
  extracted: "bg-ok-soft text-ok",
};

function opened(iso: string | null): string {
  if (!iso) return "Never opened";
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function LibraryScreen({
  onOpen,
  onSettings,
}: {
  onOpen: (id: string) => void;
  onSettings: () => void;
}) {
  const backend = useBackend();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(
    () =>
      backend
        .listProjects()
        .then(setProjects)
        .catch((e: unknown) => setError(backendError(e).message)),
    [backend],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function newProject() {
    setError(null);
    setBusy(true);
    try {
      const path = await backend.pickPdf();
      if (!path) return;
      const created = await backend.createProject(nameFromPath(path), path);
      onOpen(created.id);
    } catch (e) {
      setError(backendError(e).message);
    } finally {
      setBusy(false);
    }
  }

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(backendError(e).message);
    }
    await refresh();
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-4">
        <h1>
          <Brand />
        </h1>
        <span className="h-4 w-px bg-line" aria-hidden />
        <span className="text-ink-2">Library</span>
        <span className="ml-auto" />
        <RemoteBadge />
        <button type="button" className="btn btn-ghost" onClick={onSettings}>
          <Settings />
          Settings
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void newProject()}
        >
          <Plus />
          New project
        </button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-6 py-6">
          {error && (
            <p
              role="alert"
              className="mb-4 rounded-md border border-danger/20 bg-danger-soft px-3 py-2 text-danger"
            >
              {error}
            </p>
          )}
          {projects?.length === 0 && (
            <div className="mt-16 flex flex-col items-center gap-3 text-center">
              <span className="flex size-10 items-center justify-center rounded-lg border border-line bg-surface text-ink-3">
                <FileText className="size-5" />
              </span>
              <p className="text-[15px] font-semibold">No projects yet</p>
              <p className="max-w-sm text-ink-2">
                Choose <strong className="font-medium text-ink">New project</strong> to import a
                paper PDF. MethodGraph parses it and builds a graph of its method.
              </p>
            </div>
          )}
          {projects && projects.length > 0 && (
            <>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <h2 className="eyebrow">Papers</h2>
                <span className="text-xs text-ink-3 tabular-nums">{projects.length}</span>
              </div>
              <ul
                className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface"
                aria-label="Projects"
              >
                {projects.map((p) => (
                  <ProjectCard
                    key={p.id}
                    project={p}
                    onOpen={() => onOpen(p.id)}
                    onReveal={() => void run(() => backend.revealProject(p.id))}
                    onRemove={(deleteFiles) =>
                      void run(() => backend.removeProject(p.id, deleteFiles))
                    }
                  />
                ))}
              </ul>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

/** Wordmark: a small graph glyph and the name. */
export function Brand() {
  return (
    <span className="flex items-center gap-2 font-semibold tracking-tight">
      <svg viewBox="0 0 20 20" className="size-[18px]" aria-hidden>
        <rect
          x="1.5"
          y="7.5"
          width="5"
          height="5"
          rx="1.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <rect
          x="13.5"
          y="2.5"
          width="5"
          height="5"
          rx="1.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <rect
          x="13.5"
          y="12.5"
          width="5"
          height="5"
          rx="1.2"
          fill="var(--color-novel)"
          stroke="var(--color-novel)"
          strokeWidth="1.5"
        />
        <path
          d="M6.5 10H10M10 10V5H13.5M10 10V15H13.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
      MethodGraph
    </span>
  );
}

function ProjectCard({
  project: p,
  onOpen,
  onReveal,
  onRemove,
}: {
  project: ProjectSummary;
  onOpen: () => void;
  onReveal: () => void;
  onRemove: (deleteFiles: boolean) => void;
}) {
  const [confirm, setConfirm] = useState<null | "remove" | "delete">(null);
  const title = p.paperTitle ?? p.name;
  return (
    <li aria-label={title} className="group px-4 py-3 hover:bg-canvas/60">
      <div className="flex items-start gap-3">
        <FileText className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            className="text-left font-medium text-ink hover:text-accent"
            onClick={onOpen}
          >
            {title}
          </button>
          {p.authors.length > 0 && (
            <p className="mt-0.5 truncate text-xs text-ink-3">{p.authors.join(", ")}</p>
          )}
        </div>
        <span className={`chip mt-0.5 ${STATUS_STYLE[p.status]}`}>{p.status}</span>
        <span className="mt-0.5 w-24 shrink-0 text-right text-xs text-ink-3 tabular-nums">
          {opened(p.lastOpened)}
        </span>
        {confirm === null && (
          <div className="-my-0.5 flex shrink-0 items-center gap-1">
            <button type="button" className="btn btn-sm" onClick={onOpen}>
              Open
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              aria-label="Reveal folder"
              title="Reveal folder"
              onClick={onReveal}
            >
              <FolderOpen />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon hover:!text-danger"
              aria-label="Remove…"
              title="Remove…"
              onClick={() => setConfirm("remove")}
            >
              <Trash2 />
            </button>
          </div>
        )}
      </div>
      {confirm === "remove" && (
        <div
          className="mt-3 ml-7 flex flex-wrap items-center gap-2 rounded-md border border-line bg-canvas px-3 py-2"
          role="group"
          aria-label="Remove project"
        >
          <span className="mr-auto text-ink-2">Remove from the library? Files stay on disk.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => setConfirm("delete")}
          >
            Delete files…
          </button>
          <button type="button" className="btn btn-sm" onClick={() => onRemove(false)}>
            Remove from library
          </button>
        </div>
      )}
      {confirm === "delete" && (
        <div
          className="mt-3 ml-7 flex flex-wrap items-center gap-2 rounded-md border border-danger/25 bg-danger-soft px-3 py-2"
          role="group"
          aria-label="Delete project files"
        >
          <span className="mr-auto min-w-0 text-danger">
            Permanently delete <code className="font-mono text-xs break-all">{p.path}</code>,
            including your edits?
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-sm border-danger bg-danger text-white hover:!bg-[#9a1d13]"
            onClick={() => onRemove(true)}
          >
            Delete permanently
          </button>
        </div>
      )}
    </li>
  );
}
