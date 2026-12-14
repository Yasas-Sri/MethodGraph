// @vitest-environment node
/// <reference types="node" />
// Acceptance (P4-04): text selected in the HyRe PDF and attached to a node becomes `manual`
// evidence with its block, and it highlights the selected text afterwards.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { beforeAll, expect, test } from "vitest";
import hyreDocument from "../../../../../fixtures/papers/hyre-sample/normalized-document.json";
import hyre from "../../../../../fixtures/expected-graphs/hyre-sample.graph.json";
import { applyEditOps } from "../../lib/backend/editOps";
import type { Document } from "../../lib/types/generated/document";
import type { Graph } from "../../lib/types/generated/graph";
import { locateQuote, type Rect, type TextRun, toRuns } from "./locateQuote";
import { manualEvidence, newEvidenceId } from "./manualEvidence";

const graph = hyre as unknown as Graph;
const document = hyreDocument as unknown as Document;
let page1: TextRun[] = [];

beforeAll(async () => {
  const path = fileURLToPath(
    new URL("../../../../../fixtures/papers/hyre-sample/paper.pdf", import.meta.url),
  );
  const standardFontDataUrl = fileURLToPath(
    new URL("../../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url),
  );
  const doc = await getDocument({ data: new Uint8Array(readFileSync(path)), standardFontDataUrl })
    .promise;
  const page = await doc.getPage(1);
  page1 = toRuns((await page.getTextContent()).items, page.getViewport({ scale: 1 }).height);
});

const union = (rs: Rect[]): Rect => ({
  x0: Math.min(...rs.map((r) => r.x0)),
  y0: Math.min(...rs.map((r) => r.y0)),
  x1: Math.max(...rs.map((r) => r.x1)),
  y1: Math.max(...rs.map((r) => r.y1)),
});
const rectOf = (r: TextRun): Rect => ({ x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height });

/** What the browser gives for a drag over runs i..j: their text (line breaks at EOL) and box. */
function select(i: number, j: number) {
  const runs = page1.slice(i, j + 1);
  return {
    page: 1,
    rect: union(runs.map(rectOf)),
    text: runs.map((r) => r.str + (r.hasEOL ? "\n" : "")).join(""),
  };
}

test("a selection inside a paragraph attaches as manual evidence with that block, and highlights", () => {
  // Two lines of §2.2's first paragraph (block b_2_2_1).
  const block = document.blocks.find((b) => b.id === "b_2_2_1");
  const inBlock = page1
    .map((r, i) => [r, i] as const)
    .filter(([r]) => block?.bbox && r.y >= block.bbox.y0 - 1 && r.y + r.height <= block.bbox.y1 + 1)
    .map(([, i]) => i);
  const sel = select(inBlock[0] ?? 0, inBlock[1] ?? 0);
  expect(sel.text.length).toBeGreaterThan(20);

  const ev = manualEvidence(graph, document, sel);
  expect(ev).toMatchObject({
    id: newEvidenceId(graph),
    kind: "manual",
    verification: "manual",
    block_id: "b_2_2_1",
    page: 1,
    section: "2.2 Hybrid First-Stage Retrieval",
    bbox: block?.bbox,
  });
  expect(ev.quote).not.toMatch(/\s{2}|\n/);

  const g = applyEditOps(graph, [{ op: "attach_evidence", target_id: "comp_bm25", evidence: ev }]);
  expect(g.nodes.find((n) => n.id === "comp_bm25")?.evidence_ids).toContain(ev.id);

  // The viewer's highlight (ui-spec §5) finds the quote, in full, over the selected text.
  const match = locateQuote(page1, ev.quote, ev.bbox);
  expect(match?.partial).toBe(false);
  expect(match?.inRegion).toBe(true);
  const hit = union(match?.rects ?? []);
  expect(Math.abs(hit.y0 - sel.rect.y0)).toBeLessThan(2);
  expect(Math.abs(hit.y1 - sel.rect.y1)).toBeLessThan(3); // marks are drawn 1.2 lines tall
  expect(hit.x1).toBeCloseTo(sel.rect.x1);
});

test("outside every block: no block id, the selection is the region; quotes stop at 300 chars", () => {
  const sel = { page: 1, rect: { x0: 1, y0: 1, x1: 5, y1: 5 }, text: `  a\n b ${"x".repeat(400)}` };
  const ev = manualEvidence(graph, document, sel);
  expect(ev.block_id).toBeNull();
  expect(ev.section).toBeNull();
  expect(ev.bbox).toEqual({ page: 1, x0: 1, y0: 1, x1: 5, y1: 5 });
  expect(ev.quote.startsWith("a b x")).toBe(true);
  expect(ev.quote).toHaveLength(300);
});
