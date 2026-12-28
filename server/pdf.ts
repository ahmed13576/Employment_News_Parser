import { PDFDocument } from "pdf-lib";
import { MAX_PDF_PAGES } from "./limits";

export function isPdfBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString("latin1") === "%PDF-";
}

export async function loadPdf(buffer: Buffer): Promise<PDFDocument> {
  if (!isPdfBuffer(buffer)) {
    throw new Error("File is not a valid PDF");
  }

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: false });
  } catch {
    throw new Error("Could not read this PDF. It may be corrupt or password-protected.");
  }

  const pageCount = pdfDoc.getPageCount();
  if (pageCount < 1) {
    throw new Error("PDF has no pages");
  }
  if (pageCount > MAX_PDF_PAGES) {
    throw new Error(`PDF has ${pageCount} pages. Maximum is ${MAX_PDF_PAGES}.`);
  }

  return pdfDoc;
}

export async function extractPageBatch(
  pdfDoc: PDFDocument,
  pageIndices: number[],
): Promise<Buffer> {
  const subDoc = await PDFDocument.create();
  const copiedPages = await subDoc.copyPages(pdfDoc, pageIndices);
  for (const page of copiedPages) {
    subDoc.addPage(page);
  }
  const bytes = await subDoc.save();
  return Buffer.from(bytes);
}
