// ui-spec §5 "Attach evidence": a PDF text selection → `manual` evidence. Pure, so it is tested
// against the real PDF's text runs.

import type { Document } from "../../lib/types/generated/document";
import type { Evidence, Graph } from "../../lib/types/generated/graph";
import type { Rect } from "./locateQuote";

/** What the user selected: page, bounding rectangle in page points (top-left origin), text. */
export interface PdfSelection {
  page: number;
  rect: Rect;
  text: string;
}

const SLACK = 2; // points: selection rects poke slightly past a parser's block box

export function newEvidenceId(graph: Graph): string {
  const used = new Set(graph.evidence.map((e) => e.id));
  let i = Math.max(0, ...graph.evidence.map((e) => Number(/^ev_(\d+)$/.exec(e.id)?.[1] ?? 0))) + 1;
  while (used.has(`ev_${String(i).padStart(2, "0")}`)) i++;
  return `ev_${String(i).padStart(2, "0")}`;
}

/** The smallest block on the page whose bbox contains the selection, if any. */
export function enclosingBlock(document: Document | null, page: number, r: Rect) {
  const inside = (document?.blocks ?? []).filter((b) => {
    const bb = b.bbox;
    return (
      bb?.page === page &&
      bb.x0 - SLACK <= r.x0 &&
      bb.y0 - SLACK <= r.y0 &&
      bb.x1 + SLACK >= r.x1 &&
      bb.y1 + SLACK >= r.y1
    );
  });
  const area = (b: (typeof inside)[number]) =>
    b.bbox ? (b.bbox.x1 - b.bbox.x0) * (b.bbox.y1 - b.bbox.y0) : 0;
  return inside.sort((a, b) => area(a) - area(b))[0] ?? null;
}

export function manualEvidence(
  graph: Graph,
  document: Document | null,
  sel: PdfSelection,
): Evidence {
  const block = enclosingBlock(document, sel.page, sel.rect);
  const sec = document?.sections.find((s) => s.id === block?.section_id);
  return {
    id: newEvidenceId(graph),
    kind: "manual",
    block_id: block?.id ?? null,
    quote: sel.text.replace(/\s+/g, " ").trim().slice(0, 300).trimEnd(),
    page: sel.page,
    section: sec ? (sec.number ? `${sec.number} ${sec.heading}` : sec.heading) : null,
    char_start: null,
    char_end: null,
    // The block's box like extracted evidence, else the selection itself, so highlighting has a region.
    bbox: block?.bbox ?? { page: sel.page, ...sel.rect },
    verification: "manual",
  };
}
