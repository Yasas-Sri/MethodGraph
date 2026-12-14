// Reproducibility tab (docs/ui-spec.md §6).
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import type { Graph } from "../../lib/types/generated/graph";
import { checklistMarkdown, itemLabel, STATUS_MARK, summary } from "./checklist";
import { useReaderStore } from "./readerStore";

const STATUS_STYLE = {
  found: "bg-ok-soft text-ok",
  partial: "bg-warn-soft text-warn",
  not_found: "bg-danger-soft text-danger",
};

export function ReproducibilityTab({ graph }: { graph: Graph }) {
  const [gapsOnly, setGapsOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const { select, focusEvidence } = useReaderStore();
  const page = new Map(graph.evidence.map((e) => [e.id, e.page]));
  const name = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const items = graph.reproducibility.filter((c) => !gapsOnly || c.status !== "found");

  const copy = () =>
    navigator.clipboard.writeText(checklistMarkdown(graph)).then(
      () => setCopied(true),
      (e: unknown) => console.error("copy failed", e),
    );

  return (
    <div className="h-full overflow-auto px-5 py-4">
      <div className="mb-3 flex items-center gap-4">
        <strong data-testid="checklist-summary" className="font-semibold">
          {summary(graph.reproducibility)}
        </strong>
        <label className="flex items-center gap-1.5 text-ink-2">
          <input
            type="checkbox"
            checked={gapsOnly}
            onChange={(e) => setGapsOnly(e.target.checked)}
          />
          Show only gaps
        </label>
        <button type="button" className="btn ml-auto" onClick={() => void copy()}>
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy as Markdown"}
        </button>
      </div>
      <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-lg border border-line bg-surface [&_tr:last-child>td]:border-b-0">
        <thead className="eyebrow bg-canvas/60 text-left">
          <tr>
            <th className="border-b p-2">Item</th>
            <th className="border-b p-2">Status</th>
            <th className="border-b p-2">Value</th>
            <th className="border-b p-2">Evidence</th>
            <th className="border-b p-2">Nodes</th>
          </tr>
        </thead>
        <tbody>
          {items.map((c, i) => (
            <tr key={`${c.key}-${i}`} className="align-top">
              <td className="border-b p-2 font-medium">{itemLabel(c)}</td>
              <td className="border-b p-2 whitespace-nowrap">
                <span className={`chip ${STATUS_STYLE[c.status]}`}>{STATUS_MARK[c.status]}</span>
              </td>
              <td className="border-b p-2">{c.value ?? "—"}</td>
              <td className="border-b p-2 whitespace-nowrap">
                {c.evidence_ids.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="mr-1 mb-1 rounded-[3px] bg-accent-soft px-1.5 text-xs font-medium text-accent hover:bg-[#d6e3f1]"
                    onClick={() => focusEvidence(id)}
                  >
                    p. {page.get(id) ?? "?"}
                  </button>
                ))}
              </td>
              <td className="border-b p-2">
                {(c.node_ids ?? []).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="mr-2 text-left text-accent hover:underline"
                    onClick={() => select({ kind: "node", id })}
                  >
                    {name.get(id) ?? id}
                  </button>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
