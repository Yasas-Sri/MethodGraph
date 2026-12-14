// The reader's journey on the HyRe sample (P4-06): open → expand a stage → click a node → its
// evidence highlights in the PDF → edit → undo → export.

import { expect, test } from "@playwright/test";

test("open, explore, check evidence, edit, undo, export", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("listitem", { name: /HyRe/ }).getByRole("button").first().click();

  // Overview: stages collapsed; expand the retrieval stage in place.
  const canvas = page.locator(".react-flow");
  await expect(canvas.locator('.react-flow__node[data-id="stage_retrieval"]')).toBeVisible();
  const bm25 = canvas.locator('.react-flow__node[data-id="comp_bm25"]');
  await expect(bm25).toHaveCount(0);
  await page.getByRole("button", { name: "Expand Hybrid first-stage retrieval" }).click();
  await expect(bm25).toBeVisible();

  // Click a node: the inspector shows it; its evidence card highlights the quote in the PDF.
  await bm25.click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const name = inspector.getByRole("textbox", { name: "Name" });
  await expect(name).toHaveValue("BM25 sparse retriever");
  await inspector.getByTestId("evidence-card").first().click();
  const pdf = page.getByRole("region", { name: "PDF" });
  await expect(pdf.getByTestId("quote-mark").first()).toBeVisible();
  await expect(pdf.getByTestId("quote-mark").first()).toBeInViewport();

  // Edit: rename; the canvas follows.
  await name.fill("BM25 (Pyserini)");
  await name.press("Enter");
  await expect(bm25).toContainText("BM25 (Pyserini)");
  await expect(inspector.getByText("edited", { exact: true })).toBeVisible();

  // Undo (outside the text field, where Ctrl+Z is the field's own undo).
  await name.blur();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(bm25).toContainText("BM25 sparse retriever");
  await expect(name).toHaveValue("BM25 sparse retriever");

  // Export (the mock writes nothing and returns the path the real exporter will use).
  await page.getByRole("combobox", { name: "Export format" }).selectOption("mermaid");
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Exported to" })).toContainText(
    "graph.mmd",
  );
});
