// Notation tab (docs/ui-spec.md §2): every symbol in the graph, alphabetised.
import type { Graph } from "../../lib/types/generated/graph";
import { useReaderStore } from "./readerStore";
import { TexSymbol } from "./TexSymbol";

const sortKey = (symbol: string) => symbol.replace(/[\\{}^_]/g, "").toLowerCase();

export function NotationTab({ graph }: { graph: Graph }) {
  const { select, focusEvidence } = useReaderStore();
  const rows = graph.nodes
    .filter((n) => n.review_status !== "rejected")
    .flatMap((n) => n.notation.map((s) => ({ ...s, node: n })))
    .sort((a, b) => sortKey(a.symbol).localeCompare(sortKey(b.symbol)));

  if (rows.length === 0) return <p className="p-4 text-ink-3">No notation in this graph.</p>;
  return (
    <div className="h-full overflow-auto p-4">
      <table className="w-full border-collapse bg-surface">
        <thead className="text-left text-xs text-ink-3 uppercase">
          <tr>
            <th className="border-b p-2">Symbol</th>
            <th className="border-b p-2">Meaning</th>
            <th className="border-b p-2">Node</th>
            <th className="border-b p-2">Evidence</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.node.id}:${r.symbol}`} data-testid="notation-entry">
              <td className="border-b p-2">
                <TexSymbol tex={r.symbol} />
              </td>
              <td className="border-b p-2">{r.meaning}</td>
              <td className="border-b p-2">
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => select({ kind: "node", id: r.node.id })}
                >
                  {r.node.name}
                </button>
              </td>
              <td className="border-b p-2">
                {r.evidence_ids.slice(0, 1).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="text-accent hover:underline"
                    onClick={() => focusEvidence(id)}
                  >
                    Show source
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
