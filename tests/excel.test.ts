import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { generateExcel } from "../server/excel";
import { parseJsonResponse } from "../server/parse";

describe("generateExcel", () => {
  it("writes job rows, status validation, and a summary sheet", async () => {
    const jobs = parseJsonResponse(
      '[{"organization_name":"UPSC","post_name":"Officer","application_deadline":"1 Jan"}]',
    );
    const buffer = await generateExcel(jobs, "Engineering");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    const sheet = workbook.getWorksheet("Job Notifications");
    assert.ok(sheet);
    assert.equal(sheet.getRow(1).getCell(2).value, "Organization");
    assert.equal(sheet.getRow(2).getCell(2).value, "UPSC");
    assert.equal(sheet.getRow(1).getCell(17).value, "Relevance (1-5)");
    assert.equal(sheet.getRow(2).getCell(15).dataValidation?.type, "list");

    const summary = workbook.getWorksheet("Summary");
    assert.ok(summary);
    assert.equal(summary.getCell("B4").value, 1);
    assert.equal(summary.getCell("B5").value, "Engineering");
  });
});
