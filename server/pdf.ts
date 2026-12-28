import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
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

export async function extractPdfText(buffer: Buffer, pageNumbers?: number[]): Promise<string> {
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;

  try {
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? String(item.str) : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      const documentPage = pageNumbers?.[pageNumber - 1] ?? pageNumber;
      if (!text) {
        throw new Error(
          `Could not read text from page ${documentPage}. Try a text-based Employment News PDF.`,
        );
      }
      pages.push(`--- Page ${documentPage} ---\n${text}`);
    }
    return pages.join("\n\n").trim();
  } finally {
    await loadingTask.destroy();
  }
}
