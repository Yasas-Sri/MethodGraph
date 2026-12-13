// Inspector panel (docs/ui-spec.md §4). Sections in spec order; empty ones are hidden.

import { FileSearch, TriangleAlert, User } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import type { EditOp } from "../../lib/backend/editOps";
import type { Edge, Evidence, Graph, Node } from "../../lib/types/generated/graph";
import { EDGE_TAG, TYPE_ICON } from "./encoding";
import { type Selection, useReaderStore } from "./readerStore";
import { TexSymbol } from "./TexSymbol";

/** Read-mode light editing (ui-spec §4): present when the inspector may edit. */
const EditContext = createContext<((ops: EditOp[]) => void) | null>(null);

export function Inspector({
  graph,
  selection,
  onEdit,
}: {
  graph: Graph;
  selection: Selection;
  onEdit?: (ops: EditOp[]) => void;
}) {
  return (
    <EditContext.Provider value={onEdit ?? null}>
      <Selected graph={graph} selection={selection} />
    </EditContext.Provider>
  );
}

function Selected({ graph, selection }: { graph: Graph; selection: Selection }) {
  if (!selection) {
    return <p className="p-4 text-sm text-neutral-500">Select a node or edge to inspect it.</p>;
  }
  if (selection.kind === "node") {
    const node = graph.nodes.find((n) => n.id === selection.id);
    return node ? <NodeInspector graph={graph} node={node} /> : null;
  }
  const edges = selection.ids.flatMap((id) => graph.edges.filter((e) => e.id === id));
  return (
    <div className="divide-y">
      {edges.map((e) => (
        <EdgeInspector key={e.id} graph={graph} edge={e} />
      ))}
    </div>
  );
}

/**
 * A text field that sends its value when it loses focus (or on Enter, single-line); Escape
 * reverts. The parent keys it by item and value, so an undo shows the restored text.
 */
function TextField({
  label,
  value,
  multiline,
  placeholder,
  className = "",
  onCommit,
}: {
  label: string;
  value: string;
  multiline?: boolean;
  placeholder?: string;
  className?: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  const props = {
    "aria-label": label,
    value: draft,
    placeholder,
    className: `w-full rounded border border-transparent bg-transparent px-1 hover:border-neutral-300 focus:border-neutral-500 focus:bg-white focus:outline-none ${className}`,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === "Escape") {
        // Revert only: the canvas's Escape would blur the field (committing the draft) and
        // clear the selection.
        e.stopPropagation();
        setDraft(value);
      }
      if (e.key === "Enter" && !multiline) commit();
    },
  };
  return multiline ? <textarea rows={2} {...props} /> : <input type="text" {...props} />;
}

function Picker<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onPick: (value: T) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      className="rounded bg-neutral-100 px-1 py-0.5 text-xs"
      onChange={(e) => onPick(e.target.value as T)}
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

/** The note field: editable when the inspector may edit, otherwise shown only if set. */
function NoteSection({
  id,
  note,
  patch,
}: {
  id: string;
  note: string | null | undefined;
  patch: (p: object) => void;
}) {
  const edit = useContext(EditContext);
  if (!edit) {
    return note ? (
      <Section title="Note">
        <p className="text-sm whitespace-pre-wrap">{note}</p>
      </Section>
    ) : null;
  }
  return (
    <Section title="Note">
      <TextField
        key={`${id}:${note ?? ""}`}
        label="Note"
        multiline
        value={note ?? ""}
        placeholder="Add a note"
        className="text-sm"
        onCommit={(v) => patch({ user_note: v.trim() ? v : null })}
      />
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t px-4 py-3" aria-label={title}>
      <h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-500 uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Chip({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span className={`rounded bg-neutral-100 px-1.5 py-0.5 text-xs ${className}`}>{children}</span>
  );
}

function nodeName(graph: Graph, id: string): string {
  return graph.nodes.find((n) => n.id === id)?.name ?? id;
}

function evidenceById(graph: Graph, ids: string[]): Evidence[] {
  return ids.flatMap((id) => graph.evidence.filter((e) => e.id === id));
}

/** Small "jump to source" button for attributes, notation and edges. */
function EvidenceLink({ graph, ids }: { graph: Graph; ids: string[] }) {
  const focusEvidence = useReaderStore((s) => s.focusEvidence);
  const [first] = evidenceById(graph, ids);
  if (!first) return null;
  return (
    <button
      type="button"
      className="rounded p-0.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
      title={`“${first.quote}”`}
      aria-label="Show source"
      onClick={() => focusEvidence(first.id)}
    >
      <FileSearch className="size-3.5" />
    </button>
  );
}

const VERIFICATION_STYLE: Record<Evidence["verification"], string> = {
  exact: "bg-emerald-100 text-emerald-800",
  fuzzy: "bg-sky-100 text-sky-800",
  manual: "bg-violet-100 text-violet-800",
  failed: "bg-red-100 text-red-800",
};

function EvidenceCard({ ev }: { ev: Evidence }) {
  const focusEvidence = useReaderStore((s) => s.focusEvidence);
  const located = useReaderStore((s) => (s.focusedEvidenceId === ev.id ? s.located : null));
  return (
    <li>
      <button
        type="button"
        data-testid="evidence-card"
        className="w-full rounded border bg-white p-2 text-left text-sm hover:border-neutral-500"
        onClick={() => focusEvidence(ev.id)}
      >
        <span className="mb-1 flex items-center gap-2 text-xs text-neutral-500">
          <span className="truncate">
            {ev.section ?? "unknown section"} ·{" "}
            {ev.page !== null ? `p. ${ev.page}` : "page unknown"}
          </span>
          <span className={`ml-auto rounded px-1.5 ${VERIFICATION_STYLE[ev.verification]}`}>
            {ev.verification}
          </span>
        </span>
        <q className="text-neutral-800">{ev.quote}</q>
        {located === "approximate" && (
          <span className="mt-1 block text-xs text-amber-700">approximate location</span>
        )}
        {located === "unknown" && ev.page !== null && (
          <span className="mt-1 block text-xs text-amber-700">location unknown</span>
        )}
      </button>
    </li>
  );
}

function EvidenceSection({ graph, ids }: { graph: Graph; ids: string[] }) {
  const all = evidenceById(graph, ids);
  if (all.length === 0) return null;
  const verified = all.filter((e) => e.verification !== "failed");
  const failed = all.filter((e) => e.verification === "failed");
  return (
    <Section title="Evidence">
      <ul className="space-y-2">
        {verified.map((ev) => (
          <EvidenceCard key={ev.id} ev={ev} />
        ))}
      </ul>
      {failed.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-red-700">
            Unverified quotes ({failed.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {failed.map((ev) => (
              <EvidenceCard key={ev.id} ev={ev} />
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}

function ProvenanceChip({ item }: { item: Pick<Node, "provenance"> }) {
  if (item.provenance === "user_added")
    return (
      <Chip>
        <User className="inline size-3" /> user added
      </Chip>
    );
  return (
    <Chip className={item.provenance === "inferred" ? "border border-dashed" : ""}>
      {item.provenance}
    </Chip>
  );
}

function NodeInspector({ graph, node }: { graph: Graph; node: Node }) {
  const select = useReaderStore((s) => s.select);
  const edit = useContext(EditContext);
  const patch = (p: Partial<Node>) => edit?.([{ op: "update_node", id: node.id, patch: p }]);
  const editingGraph = useReaderStore((s) => s.editingGraph);
  const Icon = TYPE_ICON[node.type];
  const live = graph.edges.filter((e) => e.review_status !== "rejected");
  const incoming = live.filter((e) => e.target === node.id);
  const outgoing = live.filter((e) => e.source === node.id);
  const children = graph.nodes.filter(
    (n) => n.parent_id === node.id && n.review_status !== "rejected",
  );
  const symbols = new Set(node.notation.map((s) => s.symbol));

  const edgeRow = (e: Edge, dir: "in" | "out") => {
    const other = dir === "in" ? e.source : e.target;
    const what = e.label || EDGE_TAG[e.type];
    return (
      <li key={e.id}>
        <button
          type="button"
          className="text-left hover:underline"
          onClick={() => select({ kind: "node", id: other })}
        >
          {dir === "in" ? "←" : "→"} {what} {dir === "in" ? "from" : "to"} {nodeName(graph, other)}
        </button>
      </li>
    );
  };

  return (
    <article aria-label={`Inspector: ${node.name}`}>
      <header className="px-4 py-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Icon className="size-4 shrink-0" aria-hidden />
          {edit ? (
            <TextField
              key={`${node.id}:${node.name}`}
              label="Name"
              value={node.name}
              onCommit={(name) => name.trim() && patch({ name: name.trim() })}
            />
          ) : (
            node.name
          )}
        </h2>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <Chip>{node.type}</Chip>
          {edit ? (
            <Picker
              label="Contribution"
              value={node.contribution}
              options={["novel", "reused", "unknown"] as const}
              // Only a reused component keeps its citation (V010); undo brings it back.
              onPick={(contribution) =>
                patch(
                  contribution === "reused"
                    ? { contribution }
                    : { contribution, reused_from: null },
                )
              }
            />
          ) : (
            node.contribution === "novel" && (
              <Chip className="bg-violet-100 text-violet-800">novel ★</Chip>
            )
          )}
          {node.contribution === "reused" && (
            <Chip>reused{node.reused_from ? ` · ${node.reused_from}` : ""}</Chip>
          )}
          {!edit && node.contribution === "unknown" && <Chip>contribution unknown</Chip>}
          {edit ? (
            <Picker
              label="Phase"
              value={node.phase}
              options={["training", "inference", "both", "unknown"] as const}
              onPick={(phase) => patch({ phase })}
            />
          ) : (
            <Chip>{node.phase}</Chip>
          )}
          <ProvenanceChip item={node} />
          <Chip>{node.review_status}</Chip>
        </div>
        {edit && editingGraph && (
          // The keyboard way to re-parent (ui-spec §11); the canvas way is dragging onto a stage.
          <label className="mt-2 flex items-center gap-2 text-xs text-neutral-600">
            Stage
            <select
              aria-label="Stage"
              value={node.parent_id ?? ""}
              className="rounded bg-neutral-100 px-1 py-0.5"
              onChange={(e) => patch({ parent_id: e.target.value || null })}
            >
              <option value="">(none)</option>
              {graph.nodes
                .filter((n) => n.type === "stage" && n.id !== node.id)
                .map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
            </select>
          </label>
        )}
      </header>

      {edit ? (
        <Section title="Description">
          <TextField
            key={`${node.id}:${node.description}`}
            label="Description"
            multiline
            value={node.description}
            placeholder="Add a description"
            className="text-sm"
            onCommit={(description) => patch({ description })}
          />
        </Section>
      ) : (
        node.description && (
          <Section title="Description">
            <p className="text-sm">{node.description}</p>
          </Section>
        )
      )}

      {(node.inputs.length > 0 ||
        node.outputs.length > 0 ||
        incoming.length > 0 ||
        outgoing.length > 0) && (
        <Section title="Inputs → Outputs">
          {(node.inputs.length > 0 || node.outputs.length > 0) && (
            <p className="mb-2 text-sm">
              {node.inputs.join(", ") || "—"} → {node.outputs.join(", ") || "—"}
            </p>
          )}
          <ul className="space-y-1 text-sm text-neutral-700">
            {incoming.map((e) => edgeRow(e, "in"))}
            {outgoing.map((e) => edgeRow(e, "out"))}
          </ul>
        </Section>
      )}

      {node.attributes.length > 0 && (
        <Section title="Attributes">
          <table className="w-full text-sm">
            <tbody>
              {node.attributes.map((a) => {
                const quote = evidenceById(graph, a.evidence_ids)[0]?.quote;
                return (
                  <tr key={`${a.key}=${String(a.value)}`} title={quote ? `“${quote}”` : undefined}>
                    <td className="w-px py-0.5 pr-2 whitespace-nowrap text-neutral-600">
                      {symbols.has(`\\${a.key}`) ? <TexSymbol tex={`\\${a.key}`} /> : a.key}
                    </td>
                    <td className="py-0.5">
                      = {String(a.value)}
                      {a.unit ? ` ${a.unit}` : ""}
                    </td>
                    <td className="w-6 text-right">
                      <EvidenceLink graph={graph} ids={a.evidence_ids} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Section>
      )}

      {node.notation.length > 0 && (
        <Section title="Notation">
          <ul className="space-y-1 text-sm">
            {node.notation.map((s) => (
              <li key={s.symbol} className="flex items-baseline gap-2" data-testid="notation-row">
                <TexSymbol tex={s.symbol} />
                <span className="flex-1">{s.meaning}</span>
                <EvidenceLink graph={graph} ids={s.evidence_ids} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {node.missing.length > 0 && (
        <Section title="Missing details">
          <ul className="space-y-1 text-sm">
            {node.missing.map((m) => (
              <li
                key={m.field}
                className="flex gap-2 rounded bg-amber-50 p-1.5 text-amber-900"
                data-testid="missing-row"
              >
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  <strong>{m.field}</strong>
                  {m.note ? ` — ${m.note}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <EvidenceSection graph={graph} ids={node.evidence_ids} />

      {children.length > 0 && (
        <Section title="Children">
          <ul className="space-y-1 text-sm">
            {children.map((c) => {
              const ChildIcon = TYPE_ICON[c.type];
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    className="flex items-center gap-2 hover:underline"
                    onClick={() => select({ kind: "node", id: c.id })}
                  >
                    <ChildIcon className="size-3.5" aria-label={c.type} />
                    {c.name}
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <NoteSection id={node.id} note={node.user_note} patch={patch} />
    </article>
  );
}

function EdgeInspector({ graph, edge }: { graph: Graph; edge: Edge }) {
  const select = useReaderStore((s) => s.select);
  const edit = useContext(EditContext);
  const patch = (p: Partial<Edge>) => edit?.([{ op: "update_edge", id: edge.id, patch: p }]);
  const endpoint = (id: string) => (
    <button
      type="button"
      className="font-medium hover:underline"
      onClick={() => select({ kind: "node", id })}
    >
      {nodeName(graph, id)}
    </button>
  );
  return (
    <article aria-label={`Inspector: edge ${edge.id}`}>
      <header className="px-4 py-3">
        <h2 className="text-base font-semibold">{EDGE_TAG[edge.type]}</h2>
        <p className="mt-1 text-sm">
          {endpoint(edge.source)} → {endpoint(edge.target)}
        </p>
        <div className="mt-2 flex flex-wrap gap-1">
          <ProvenanceChip item={edge} />
          <Chip>{edge.review_status}</Chip>
        </div>
      </header>
      {edge.label && (
        <Section title="Label">
          <p className="text-sm">{edge.label}</p>
        </Section>
      )}
      <EvidenceSection graph={graph} ids={edge.evidence_ids} />
      <NoteSection id={edge.id} note={edge.user_note} patch={patch} />
    </article>
  );
}
