import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractPageBatch, extractPdfText, isPdfBuffer, loadPdf } from "../server/pdf";
import { makePdf } from "./helpers";

describe("PDF helpers", () => {
  it("accepts a real PDF header", async () => {
    const pdf = await makePdf(2);
    assert.equal(isPdfBuffer(pdf), true);
    const doc = await loadPdf(pdf);
    assert.equal(doc.getPageCount(), 2);
  });

  it("rejects non-PDF bytes", async () => {
    assert.equal(isPdfBuffer(Buffer.from("not a pdf")), false);
    await assert.rejects(() => loadPdf(Buffer.from("not a pdf")), /valid PDF/);
  });

  it("extracts a page batch", async () => {
    const pdf = await makePdf(3);
    const doc = await loadPdf(pdf);
    const batch = await extractPageBatch(doc, [0, 1]);
    const batchDoc = await loadPdf(batch);
    assert.equal(batchDoc.getPageCount(), 2);
  });

  it("extracts text from PDF pages", async () => {
    const pdf = await makePdf(1, "Employment News sample");
    const text = await extractPdfText(pdf);
    assert.match(text, /Employment News sample/);
  });

  it("fails when a page has no extractable text", async () => {
    const pdf = await makePdf(2, "Employment News sample", [2]);
    await assert.rejects(() => extractPdfText(pdf), /Could not read text from page 2/);
  });

  it("reports the original document page for a textless batch page", async () => {
    const pdf = await makePdf(4, "Employment News sample", [4]);
    const doc = await loadPdf(pdf);
    const batch = await extractPageBatch(doc, [3]);
    await assert.rejects(() => extractPdfText(batch, [4]), /Could not read text from page 4/);
  });
});
