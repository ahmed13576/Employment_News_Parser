import { PDFDocument, StandardFonts } from "pdf-lib";

export async function makePdf(
  pageCount = 1,
  text = "Employment News sample",
  blankPages: number[] = [],
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 400]);
    if (!blankPages.includes(i + 1)) {
      page.drawText(`${text} page ${i + 1}`, { x: 40, y: 340, size: 12, font });
    }
  }
  return Buffer.from(await doc.save());
}
