import { useCallback, useEffect, useRef, useState } from "react";
import { Circle, CircleCheck, LoaderCircle } from "lucide-react";
import type { ExtractionStarted, OpenProject, RunInfo } from "../../lib/backend/Backend";
import { useBackend } from "../../lib/backend/backendContext";
import { backendError } from "../../lib/backend/errors";
import { useJob } from "../jobs/useJob";

/** The worker's progress stages, in order (extraction-pipeline.md E3–E10). */
const STAGES = [
  ["select_passages", "Select passages"],
  ["extract_nodes", "Extract components"],
  ["group_stages", "Group into stages"],
  ["extract_edges", "Extract connections"],
  ["extract_reproducibility", "Fill in the checklist"],
  ["assemble", "Assemble graph"],
] as const;

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

interface Summary {
  info: RunInfo;
  project: OpenProject;
}

/** ui-spec §1.4: the extraction drawer. Runs the pipeline on mount; a cancelled or failed run can
 * be resumed (a new run that gets the answers already received from the project's cache). On
 * success the candidate is promoted and the summary offers to open the graph. */
export function ExtractionPanel({
  projectId,
  onOpen,
}: {
  projectId: string;
  onOpen: (p: OpenProject) => void;
}) {
  const backend = useBackend();
  const [run, setRun] = useState<ExtractionStarted | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const job = useJob(run?.jobId ?? null);
  const started = useRef(false);
  const promoted = useRef<string | null>(null);

  const start = useCallback(async () => {
    setError(null);
    try {
      const r = await backend.startExtraction(projectId, {});
      setStartedAt(Date.now());
      setNow(Date.now());
      setRun(r);
    } catch (e) {
      setError(backendError(e).message);
    }
  }, [backend, projectId]);

  useEffect(() => {
    if (started.current) return; // StrictMode mounts twice; one run only
    started.current = true;
    void start();
  }, [start]);

  const status = job?.status;
  useEffect(() => {
    if (status !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [status]);

  useEffect(() => {
    if (status !== "succeeded" || !run || promoted.current === run.runId) return;
    promoted.current = run.runId;
    void (async () => {
      try {
        await backend.promoteCandidate(projectId, run.runId);
        const [info, project] = await Promise.all([
          backend.getRun(projectId, run.runId),
          backend.openProject(projectId),
        ]);
        setSummary({ info, project });
      } catch (e) {
        setError(backendError(e).message);
      }
    })();
  }, [status, run, backend, projectId]);

  const active = STAGES.findIndex(([id]) => id === job?.progress?.stage);
  const stageState = (i: number) =>
    status === "succeeded" || i < active ? "done" : i === active ? "running" : "waiting";
  const stopped = status === "cancelled" || status === "failed";

  return (
    <section
      aria-label="Extraction"
      className="mx-auto mt-[12vh] flex w-full max-w-md flex-col gap-4 rounded-lg border border-line bg-surface p-5 shadow-sm"
    >
      <div>
        <h2 className="text-[15px] font-semibold">Extraction</h2>
        <p className="text-xs text-ink-3">
          The model reads the paper in passages; every quote is checked against the text.
        </p>
      </div>
      {run && (
        <ol className="space-y-0.5">
          {STAGES.map(([id, label], i) => {
            const state = stageState(i);
            const p = i === active && state === "running" ? job?.progress : null;
            return (
              <li
                key={id}
                aria-label={`${label}: ${state}`}
                className={`flex h-7 items-center gap-2.5 rounded-md px-2 ${state === "running" ? "bg-subtle" : ""}`}
              >
                {state === "done" ? (
                  <CircleCheck className="size-4 text-ok" aria-hidden />
                ) : state === "running" ? (
                  <LoaderCircle className="size-4 animate-spin text-accent" aria-hidden />
                ) : (
                  <Circle className="size-4 text-line-strong" aria-hidden />
                )}
                <span className={state === "waiting" ? "text-ink-3" : "font-medium"}>{label}</span>
                {p?.total ? (
                  <span className="ml-auto text-xs text-ink-2 tabular-nums">
                    {p.current} / {p.total}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {run && !summary && (
        <p className="text-xs text-ink-3 tabular-nums">
          Elapsed {clock(now - startedAt)}
          {status === "succeeded" && " · saving the graph…"}
        </p>
      )}
      {status === "running" && (
        <button
          type="button"
          className="btn self-start"
          onClick={() => run && void backend.cancelJob(run.jobId)}
        >
          Cancel
        </button>
      )}
      {(error || stopped) && (
        <p role="alert" className="text-danger">
          {error ??
            (status === "cancelled"
              ? "Extraction was cancelled."
              : `Extraction failed: ${job?.error?.message ?? "unknown error"}`)}
        </p>
      )}
      {stopped && (
        <div className="flex items-center gap-3">
          <button type="button" className="btn" onClick={() => void start()}>
            Resume
          </button>
          <span className="text-ink-2">Answers already received come from the cache.</span>
        </div>
      )}
      {summary && <RunSummary summary={summary} onOpen={() => onOpen(summary.project)} />}
    </section>
  );
}

function RunSummary({ summary, onOpen }: { summary: Summary; onOpen: () => void }) {
  const { info, project } = summary;
  const q = info.quotes;
  const rows: [string, string | number][] = [
    ["Nodes", project.graph?.nodes.length ?? 0],
    ["Edges", project.graph?.edges.length ?? 0],
    ["Quotes", q ? `${q.exact} exact · ${q.fuzzy} fuzzy · ${q.failed} failed` : "–"],
    ["Demoted to inferred", info.demoted_to_inferred?.length ?? 0],
    ["Dropped", info.dropped?.length ?? 0],
    ["Model calls", info.calls],
    ["Cache hits", info.cache_hits],
    ["Repairs", info.repairs ?? 0],
    ["Failed batches", info.failed_batches?.length ?? 0],
  ];
  return (
    <section aria-label="Extraction summary" className="space-y-4 border-t border-line pt-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd className="tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <button type="button" className="btn btn-primary" onClick={onOpen}>
        Open in Review
      </button>
    </section>
  );
}
