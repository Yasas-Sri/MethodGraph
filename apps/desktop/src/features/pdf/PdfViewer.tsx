// PDF panel (docs/ui-spec.md §5): continuous scroll, zoom, text layer, evidence highlighting,
// and "Attach to…" for a text selection.

import { FileText, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EditOp } from "../../lib/backend/editOps";
import type { Document } from "../../lib/types/generated/document";
import type { Evidence, Graph } from "../../lib/types/generated/graph";
import { AttachPicker } from "./AttachPicker";
import { manualEvidence, type PdfSelection } from "./manualEvidence";
import { ownerOf, useReaderStore } from "../reader/readerStore";
import { type Rect, type TextRun, locateQuote, toRuns } from "./locateQuote";
import { type PDFDocumentProxy, type PDFPageProxy, TextLayer, loadPdf } from "./pdfjs";

interface Highlight {
  evidence: Evidence;
  page: number;
  region: Rect | null;
  rects: Rect[];
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Where a selection's "Attach to…" button sits, and whether its picker is open. */
interface Pending {
  sel: PdfSelection;
  at: { x: number; y: number };
  picking: boolean;
}

/**
 * `graph` is null before a project has one: the PDF still shows, with nothing to highlight.
 * With `onEdit`, selected text can be attached to a node or edge as `manual` evidence.
 */
export function PdfViewer({
  bytes,
  graph,
  document = null,
  onEdit,
}: {
  bytes: Uint8Array;
  graph: Graph | null;
  document?: Document | null;
  onEdit?: (ops: EditOp[]) => void;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(2); // index into ZOOMS
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const runsCache = useRef(new Map<number, Promise<TextRun[]>>());
  const scroller = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const { focusedEvidenceId, focusSeq, setLocated, select, focusEvidence, pdfJump } =
    useReaderStore();
  const scale = ZOOMS[zoom] ?? 1;

  useEffect(() => {
    let cancelled = false;
    runsCache.current.clear();
    const task = loadPdf(bytes);
    task.promise.then(
      (d) => !cancelled && setDoc(d),
      (e: unknown) => !cancelled && setError(String(e)),
    );
    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [bytes]);

  const runsFor = useMemo(
    () => (n: number) => {
      let p = runsCache.current.get(n);
      if (!p && doc) {
        p = doc
          .getPage(n)
          .then(async (page) => toRuns((await page.getTextContent()).items, page.view[3] ?? 0));
        runsCache.current.set(n, p);
      }
      return p ?? Promise.resolve([]);
    },
    [doc],
  );

  // ui-spec §5: scroll to the page, draw the block rectangle, search the text for the quote.
  useEffect(() => {
    const evidence = graph?.evidence.find((e) => e.id === focusedEvidenceId);
    if (!doc || !evidence) return;
    const page = evidence.page ?? evidence.bbox?.page ?? null;
    let cancelled = false;
    void (page === null ? Promise.resolve(null) : runsFor(page)).then((runs) => {
      if (cancelled) return;
      if (page === null || runs === null) {
        setHighlight(null); // step 5: location unknown, don't scroll
        setLocated("unknown");
        return;
      }
      const match = locateQuote(runs, evidence.quote, evidence.bbox);
      setHighlight({ evidence, page, region: evidence.bbox ?? null, rects: match?.rects ?? [] });
      setLocated(match ? "found" : evidence.bbox ? "approximate" : "unknown");
    });
    return () => {
      cancelled = true;
    };
  }, [doc, graph, focusedEvidenceId, focusSeq, runsFor, setLocated]);

  // Scroll after the overlay is drawn at the current zoom.
  useEffect(() => {
    if (!highlight) return;
    const el =
      scroller.current?.querySelector<HTMLElement>(
        `[data-page="${highlight.page}"] [data-highlight] > *`,
      ) ?? scroller.current?.querySelector<HTMLElement>(`[data-page="${highlight.page}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlight, focusSeq]);

  // Outline clicks.
  useEffect(() => {
    const box = scroller.current;
    const pageEl = box?.querySelector<HTMLElement>(`[data-page="${pdfJump?.page}"]`);
    if (!box || !pageEl || !pdfJump) return;
    box.scrollTo({
      top: pageEl.offsetTop - box.offsetTop + pdfJump.y * scale - 12,
      behavior: "smooth",
    });
  }, [pdfJump, scale]);

  if (error) return <p className="p-4 text-danger">Could not open the PDF: {error}</p>;
  if (!doc) return <p className="p-4 text-ink-3">Loading PDF…</p>;

  // ui-spec §5 Attach evidence: a selection within one page's text layer offers "Attach to…".
  const onMouseUp = () => {
    if (!graph || !onEdit) return;
    const s = window.getSelection();
    const range = s && !s.isCollapsed && s.rangeCount > 0 ? s.getRangeAt(0) : null;
    const pageOf = (n: Node) =>
      (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-page]");
    const pageEl = range && pageOf(range.startContainer);
    const text = s?.toString() ?? "";
    if (
      !range ||
      !pageEl ||
      pageEl !== pageOf(range.endContainer) ||
      !pageEl.querySelector(".textLayer")?.contains(range.commonAncestorContainer) ||
      !text.trim()
    ) {
      setPending((p) => (p?.picking ? p : null));
      return;
    }
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rects.length === 0 || !wrapper.current) return;
    const page = pageEl.getBoundingClientRect();
    const wrap = wrapper.current.getBoundingClientRect();
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    setPending({
      sel: {
        page: Number(pageEl.dataset.page),
        rect: {
          x0: (Math.min(...rects.map((r) => r.left)) - page.left) / scale,
          y0: (Math.min(...rects.map((r) => r.top)) - page.top) / scale,
          x1: (right - page.left) / scale,
          y1: (bottom - page.top) / scale,
        },
        text,
      },
      at: {
        x: Math.max(0, Math.min(right - wrap.left, wrap.width - 330)),
        y: Math.min(bottom - wrap.top + 4, wrap.height - 40),
      },
      picking: false,
    });
  };

  const attach = (targetId: string) => {
    if (!graph || !onEdit || !pending) return;
    const evidence = manualEvidence(graph, document, pending.sel);
    onEdit([{ op: "attach_evidence", target_id: targetId, evidence }]);
    setPending(null);
    window.getSelection()?.removeAllRanges();
    select(
      graph.nodes.some((n) => n.id === targetId)
        ? { kind: "node", id: targetId }
        : { kind: "edge", ids: [targetId] },
    );
    focusEvidence(evidence.id); // highlights once the graph with it comes back
  };

  const onRegionClick = () => {
    const owner = highlight && graph && ownerOf(graph, highlight.evidence.id);
    if (owner) select(owner);
  };

  return (
    <div ref={wrapper} className="relative flex h-full flex-col">
      <div className="panel-bar h-9 gap-1 px-2">
        <FileText className="ml-1 size-3.5 text-ink-3" aria-hidden />
        <span className="text-xs text-ink-2">
          {doc.numPages} {doc.numPages === 1 ? "page" : "pages"}
        </span>
        <button
          type="button"
          aria-label="Zoom out"
          className="btn btn-ghost btn-sm btn-icon ml-auto"
          disabled={zoom === 0}
          onClick={() => setZoom((z) => z - 1)}
        >
          <Minus />
        </button>
        <span className="w-11 text-center text-xs text-ink-2 tabular-nums">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          aria-label="Zoom in"
          className="btn btn-ghost btn-sm btn-icon"
          disabled={zoom === ZOOMS.length - 1}
          onClick={() => setZoom((z) => z + 1)}
        >
          <Plus />
        </button>
      </div>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-auto bg-[#e9e8e4] p-4"
        onMouseUp={onMouseUp}
        onScroll={() => setPending((p) => (p?.picking ? p : null))}
      >
        {Array.from({ length: doc.numPages }, (_, i) => (
          <PdfPage
            key={i + 1}
            doc={doc}
            number={i + 1}
            scale={scale}
            highlight={highlight?.page === i + 1 ? highlight : null}
            onHighlightClick={onRegionClick}
          />
        ))}
      </div>
      {pending && graph && (
        <div className="absolute z-20" style={{ left: pending.at.x, top: pending.at.y }}>
          {pending.picking ? (
            <AttachPicker
              graph={graph}
              quote={pending.sel.text.replace(/\s+/g, " ").trim()}
              onPick={attach}
              onCancel={() => setPending(null)}
            />
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm shadow-md"
              onMouseDown={(e) => e.preventDefault()} // keep the text selected
              onClick={() => setPending({ ...pending, picking: true })}
            >
              Attach to…
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function PdfPage(props: {
  doc: PDFDocumentProxy;
  number: number;
  scale: number;
  highlight: Highlight | null;
  onHighlightClick: () => void;
}) {
  const { doc, number, scale, highlight, onHighlightClick } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let page: PDFPageProxy | null = null;
    let cancelRender = () => {};
    void doc.getPage(number).then(async (p) => {
      page = p;
      if (cancelled || !canvas.current || !text.current) return;
      const viewport = p.getViewport({ scale });
      const ratio = window.devicePixelRatio || 1;
      canvas.current.width = Math.floor(viewport.width * ratio);
      canvas.current.height = Math.floor(viewport.height * ratio);
      setSize({ width: viewport.width, height: viewport.height });
      const task = p.render({
        canvas: canvas.current,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      cancelRender = () => task.cancel();
      text.current.replaceChildren();
      text.current.style.setProperty("--scale-factor", String(scale));
      // pdf.js 6 sizes text-layer spans by this; its CSS only sets it under `.pdfViewer .page`.
      text.current.style.setProperty("--total-scale-factor", String(scale));
      const layer = new TextLayer({
        textContentSource: p.streamTextContent(),
        container: text.current,
        viewport,
      });
      await Promise.all([task.promise, layer.render()]).catch(() => {}); // cancelled on zoom/unmount
    });
    return () => {
      cancelled = true;
      cancelRender();
      page?.cleanup();
    };
  }, [doc, number, scale]);

  const box = (r: Rect) => ({
    left: r.x0 * scale,
    top: r.y0 * scale,
    width: (r.x1 - r.x0) * scale,
    height: (r.y1 - r.y0) * scale,
  });

  return (
    <div
      data-page={number}
      className="relative mx-auto mb-3 bg-surface shadow"
      style={
        size
          ? { width: size.width, height: size.height }
          : { height: 792 * scale, width: 612 * scale }
      }
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      <div ref={text} className="textLayer" />
      {highlight && (
        <div data-highlight className="contents">
          {highlight.region && (
            <button
              type="button"
              aria-label="Select the node this evidence belongs to"
              className="absolute rounded-sm bg-accent/10 outline outline-accent/50"
              style={box(highlight.region)}
              onClick={onHighlightClick}
            />
          )}
          {highlight.rects.map((r, i) => (
            <button
              key={i}
              type="button"
              tabIndex={-1}
              aria-hidden
              data-testid="quote-mark"
              className="absolute bg-yellow-300/50 mix-blend-multiply"
              style={box(r)}
              onClick={onHighlightClick}
            />
          ))}
        </div>
      )}
    </div>
  );
}
