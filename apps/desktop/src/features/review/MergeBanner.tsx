// ui-spec §7: after re-extraction, a "Merge report" banner listing kept, replaced, removed and
// added items (extraction-pipeline.md §8).

import type { MergeReport } from "../../lib/backend/Backend";
import type { Graph } from "../../lib/types/generated/graph";

const PARTS = [
  ["kept", "kept as you reviewed them (the new run differs)"],
  ["replaced", "replaced by the new run"],
  ["removed", "removed (not in the new run)"],
  ["added", "added for review"],
] as const;

export function MergeBanner({
  report,
  graph,
  onDismiss,
}: {
  report: MergeReport;
  graph: Graph;
  onDismiss: () => void;
}) {
  const name = new Map<string, string>(graph.nodes.map((n) => [n.id, n.name]));
  for (const e of graph.edges)
    name.set(e.id, `${name.get(e.source) ?? e.source} → ${name.get(e.target) ?? e.target}`);
  return (
    <section
      role="status"
      aria-label="Merge report"
      className="border-b border-line bg-accent-soft px-4 py-2 text-ink"
    >
      <div className="flex items-center gap-2">
        <strong>Re-extraction merged.</strong>
        <span>{PARTS.map(([k]) => `${report[k].length} ${k}`).join(" · ")}</span>
        <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
      <details className="mt-1 max-h-40 overflow-y-auto">
        <summary className="cursor-pointer text-xs">Details</summary>
        {PARTS.filter(([k]) => report[k].length > 0).map(([k, label]) => (
          <p key={k} className="mt-1 text-xs">
            <span className="font-medium">{label}:</span>{" "}
            {report[k].map((id) => name.get(id) ?? id).join(", ")}
          </p>
        ))}
      </details>
    </section>
  );
}
