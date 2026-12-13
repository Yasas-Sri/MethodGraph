// Review mode queue (ui-spec §7): sections of unreviewed items with Accept (A), Reject (R),
// Edit (E), Next (J) and Previous (K). Accept/Reject go through the edit ops, so they undo.

import { useEffect, useMemo, useState } from "react";
import type { RunInfo } from "../../lib/backend/Backend";
import type { EditOp } from "../../lib/backend/editOps";
import type { Graph } from "../../lib/types/generated/graph";
import { addNodeOps } from "../editing/structural";
import { useReaderStore } from "../reader/readerStore";
import { buildQueue, type Row } from "./reviewQueue";

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function ReviewQueue({
  graph,
  run,
  onEdit,
}: {
  graph: Graph;
  run: RunInfo | null;
  onEdit: (ops: EditOp[]) => void;
}) {
  const select = useReaderStore((s) => s.select);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [index, setIndex] = useState(0);
  const sections = useMemo(() => buildQueue(graph, run, dismissed), [graph, run, dismissed]);
  const rows = sections.flatMap((s) => s.rows);
  // A reviewed row leaves the list, so the same index is the next row.
  const at = Math.min(index, rows.length - 1);
  const current: Row | undefined = rows[at];

  const show = (row: Row | undefined) => {
    if (row?.item.kind === "node") select({ kind: "node", id: row.item.id });
    if (row?.item.kind === "edge") select({ kind: "edge", ids: [row.item.id] });
  };

  const act = (key: string, row: Row | undefined = current) => {
    if (!row) return;
    const { item } = row;
    if (key === "j" || key === "k") {
      const next = Math.max(0, Math.min(rows.length - 1, at + (key === "j" ? 1 : -1)));
      setIndex(next);
      show(rows[next]);
    } else if (item.kind === "suggestion") {
      if (key === "a") {
        // The user adds it; the model's suggestion alone never does (extraction-pipeline.md E8).
        const { id, ops } = addNodeOps(graph, "component");
        onEdit([...ops, { op: "update_node", id, patch: { name: item.name } }]);
      }
      if (key === "a" || key === "r")
        setDismissed((d) => new Set(d).add(item.name.trim().toLowerCase()));
    } else if (key === "a" || key === "r") {
      const status = key === "a" ? "accepted" : "rejected";
      onEdit([{ op: "set_review_status", ids: [item.id], status }]);
    } else if (key === "e") {
      show(row);
      // The inspector renders the selection on the next frame; its first field is the name (or note).
      setTimeout(() =>
        document
          .querySelector<HTMLElement>(
            '[aria-label="Inspector"] input, [aria-label="Inspector"] textarea',
          )
          ?.focus(),
      );
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      const key = e.key.toLowerCase();
      if (!"arejk".includes(key) || key.length !== 1) return;
      e.preventDefault();
      act(key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (rows.length === 0)
    return (
      <section aria-label="Review queue" className="p-4 text-sm text-neutral-500">
        Nothing left to review.
      </section>
    );

  return (
    <section aria-label="Review queue" className="text-sm">
      <p className="border-b px-4 py-1.5 text-xs text-neutral-500">
        A accept · R reject · E edit · J next · K previous
      </p>
      {sections.map((s) => (
        <section key={s.title} aria-label={s.title} className="border-b px-2 py-1.5">
          <h3 className="px-2 text-xs font-semibold text-neutral-600 uppercase">
            {s.title} ({s.rows.length})
          </h3>
          <ul>
            {s.rows.map((row) => (
              <li
                key={row.key}
                aria-current={row === current}
                className={`flex items-center gap-2 rounded px-2 py-1 ${row === current ? "bg-sky-50 ring-1 ring-sky-300" : ""}`}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => {
                    setIndex(rows.indexOf(row));
                    show(row);
                  }}
                >
                  <span className="block truncate font-medium">{row.label}</span>
                  <span className="block truncate text-xs text-neutral-500">{row.reason}</span>
                </button>
                <button
                  type="button"
                  className="rounded border px-1.5 text-xs"
                  onClick={() => act("a", row)}
                >
                  {row.item.kind === "suggestion" ? "Add" : "Accept"}
                </button>
                <button
                  type="button"
                  className="rounded border px-1.5 text-xs"
                  onClick={() => act("r", row)}
                >
                  {row.item.kind === "suggestion" ? "Dismiss" : "Reject"}
                </button>
                {row.item.kind !== "suggestion" && (
                  <button
                    type="button"
                    className="rounded border px-1.5 text-xs"
                    onClick={() => act("e", row)}
                  >
                    Edit
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
