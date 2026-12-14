import { create } from "zustand";
import type { Graph } from "../../lib/types/generated/graph";
import type { PhaseFilter } from "./graphView";

export type Selection = { kind: "node"; id: string } | { kind: "edge"; ids: string[] } | null;

/** How the PDF panel placed the focused evidence (ui-spec §5 steps 3–5). */
export type Located = "found" | "approximate" | "unknown";

interface ReaderState {
  selection: Selection;
  /** Evidence the PDF panel scrolls to and highlights. */
  focusedEvidenceId: string | null;
  /** Bumped on every focus request, so clicking the same card again re-scrolls. */
  focusSeq: number;
  located: Located | null;
  /** Outline click: scroll the PDF to a page and y (points from the top). `seq` re-triggers. */
  pdfJump: { page: number; y: number; seq: number } | null;
  /** "Edit graph" (ui-spec §4/§7): structural editing on the canvas and in the inspector. */
  editingGraph: boolean;
  setEditingGraph: (on: boolean) => void;
  /** ui-spec §1: Read (default) or Review. Review turns structural editing on (ui-spec §7). */
  mode: "read" | "review";
  setMode: (mode: "read" | "review") => void;
  /** ui-spec §3.3 phase filter; exports follow it too (P5-02). */
  phase: PhaseFilter;
  setPhase: (phase: PhaseFilter) => void;
  select: (selection: Selection) => void;
  focusEvidence: (id: string) => void;
  setLocated: (located: Located) => void;
  jumpTo: (page: number, y: number) => void;
}

export const useReaderStore = create<ReaderState>((set) => ({
  selection: null,
  focusedEvidenceId: null,
  focusSeq: 0,
  located: null,
  editingGraph: false,
  setEditingGraph: (editingGraph) => set({ editingGraph }),
  mode: "read",
  setMode: (mode) => set({ mode, editingGraph: mode === "review" }),
  phase: "all",
  setPhase: (phase) => set({ phase }),
  select: (selection) => set({ selection }),
  focusEvidence: (id) =>
    set((s) => ({ focusedEvidenceId: id, focusSeq: s.focusSeq + 1, located: null })),
  setLocated: (located) => set({ located }),
  pdfJump: null,
  jumpTo: (page, y) => set((s) => ({ pdfJump: { page, y, seq: (s.pdfJump?.seq ?? 0) + 1 } })),
}));

/** What owns a piece of evidence: the first node citing it (directly, via an attribute or notation), else its edges. */
export function ownerOf(graph: Graph, evidenceId: string): Selection {
  const node = graph.nodes.find(
    (n) =>
      n.evidence_ids.includes(evidenceId) ||
      n.attributes.some((a) => a.evidence_ids.includes(evidenceId)) ||
      n.notation.some((s) => s.evidence_ids.includes(evidenceId)),
  );
  if (node) return { kind: "node", id: node.id };
  const edges = graph.edges.filter((e) => e.evidence_ids.includes(evidenceId)).map((e) => e.id);
  return edges.length > 0 ? { kind: "edge", ids: edges } : null;
}
