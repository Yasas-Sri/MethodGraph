// ui-spec §5 "Attach to…": pick the node or edge a PDF selection supports (search by name).

import { useState } from "react";
import type { Graph } from "../../lib/types/generated/graph";

export function AttachPicker({
  graph,
  quote,
  onPick,
  onCancel,
}: {
  graph: Graph;
  quote: string;
  onPick: (targetId: string) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const name = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const items = [
    ...graph.nodes
      .filter((n) => n.review_status !== "rejected")
      .map((n) => ({ id: n.id, label: n.name, kind: n.type })),
    ...graph.edges
      .filter((e) => e.review_status !== "rejected")
      .map((e) => ({
        id: e.id,
        label: `${name.get(e.source) ?? e.source} → ${name.get(e.target) ?? e.target}`,
        kind: e.label || e.type,
      })),
  ];
  const q = query.trim().toLowerCase();
  const shown = items.filter((i) => i.label.toLowerCase().includes(q)).slice(0, 30);

  return (
    <form
      aria-label="Attach evidence"
      className="flex max-h-80 w-80 flex-col gap-2 rounded border bg-white p-2 text-sm shadow-lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (shown[0]) onPick(shown[0].id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation(); // don't clear the canvas selection too
          onCancel();
        }
      }}
    >
      <p className="line-clamp-2 text-xs text-neutral-600 italic">“{quote}”</p>
      <input
        autoFocus
        aria-label="Find node or edge"
        placeholder="Find node or edge"
        className="rounded border px-2 py-1"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className="min-h-0 overflow-y-auto">
        {shown.map((i) => (
          <li key={i.id}>
            <button
              type="button"
              className="flex w-full items-baseline gap-2 rounded px-2 py-1 text-left hover:bg-neutral-100"
              onClick={() => onPick(i.id)}
            >
              <span className="min-w-0 flex-1 truncate">{i.label}</span>
              <span className="text-xs text-neutral-500">{i.kind}</span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-1 text-neutral-500">No match.</li>}
      </ul>
      <button type="button" className="self-end rounded border px-2 py-0.5" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
