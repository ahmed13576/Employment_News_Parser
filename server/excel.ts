import ExcelJS from "exceljs";
import type { JobNotification } from "@shared/schema";

export async function generateExcel(
  jobs: JobNotification[],
  fieldFilter?: string,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Employment News Parser";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Job Notifications", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  const columns: Partial<ExcelJS.Column>[] = [
    { header: "S.No", key: "sno", width: 6 },
    { header: "Organization", key: "organizationName", width: 32 },
    { header: "Advt. No.", key: "advertisementNo", width: 20 },
    { header: "Post Name(s)", key: "postName", width: 36 },
    { header: "No. of Posts", key: "numberOfPosts", width: 15 },
    { header: "Qualifications", key: "qualifications", width: 42 },
    { header: "Eligibility", key: "eligibility", width: 36 },
    { header: "Age Limit", key: "ageLimit", width: 22 },
    { header: "Pay Scale", key: "payScale", width: 24 },
    { header: "Deadline", key: "applicationDeadline", width: 18 },
    { header: "How to Apply", key: "applicationMethod", width: 32 },
    { header: "Selection Process", key: "testOrInterviewType", width: 26 },
    { header: "Website", key: "websiteUrl", width: 32 },
    { header: "EN Ref.", key: "enReference", width: 14 },
    { header: "Application Status", key: "applicationStatus", width: 20 },
    { header: "Notes", key: "notes", width: 28 },
  ];

  if (fieldFilter) {
    columns.push({ header: "Relevance (1-5)", key: "relevanceScore", width: 16 });
  }

  sheet.columns = columns as ExcelJS.Column[];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1A365D" },
  };
  headerRow.alignment = {
    vertical: "middle",
    horizontal: "center",
    wrapText: true,
  };
  headerRow.height = 32;

  jobs.forEach((job, index) => {
    const row = sheet.addRow({ ...job, sno: index + 1 });
    row.alignment = { vertical: "top", wrapText: true };
    row.height = 60;

    row.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: index % 2 === 0 ? "FFF0F4F8" : "FFFFFFFF" },
    };

    const statusCell = row.getCell(15);
    statusCell.dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Not Applied,Applied,Shortlisted,Interview Scheduled,Selected,Rejected,Expired"'],
    };
    statusCell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFEF3C7" },
    };
  });

  const lastCol = sheet.getColumn(columns.length);
  sheet.autoFilter = {
    from: "A1",
    to: `${lastCol.letter}1`,
  };

  headerRow.eachCell((cell) => {
    cell.border = {
      bottom: { style: "medium", color: { argb: "FF2D5A8E" } },
    };
  });

  const summarySheet = workbook.addWorksheet("Summary");
  summarySheet.getColumn("A").width = 30;
  summarySheet.getColumn("B").width = 50;

  const titleCell = summarySheet.getCell("A1");
  titleCell.value = "Employment News Job Tracker";
  titleCell.font = { bold: true, size: 18, color: { argb: "FF1A365D" } };
  summarySheet.mergeCells("A1:B1");
  summarySheet.getRow(1).height = 36;

  summarySheet.getCell("A3").value = "Generated On";
  summarySheet.getCell("B3").value = new Date().toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  summarySheet.getCell("A4").value = "Total Notifications";
  summarySheet.getCell("B4").value = jobs.length;

  if (fieldFilter) {
    summarySheet.getCell("A5").value = "Field Filter";
    summarySheet.getCell("B5").value = fieldFilter;
  }

  summarySheet.getCell("A7").value = "Application Status Summary";
  summarySheet.getCell("A7").font = { bold: true, size: 12 };

  const statusCounts: Record<string, number> = {};
  jobs.forEach((job) => {
    const status = job.applicationStatus || "Not Applied";
    statusCounts[status] = (statusCounts[status] || 0) + 1;
  });
  let row = 8;
  for (const [status, count] of Object.entries(statusCounts)) {
    summarySheet.getCell(`A${row}`).value = status;
    summarySheet.getCell(`B${row}`).value = count;
    row++;
  }

  ["A3", "A4", "A5"].forEach((addr) => {
    summarySheet.getCell(addr).font = {
      bold: true,
      color: { argb: "FF1A365D" },
    };
  });

  const buf = await workbook.xlsx.writeBuffer();
  return Buffer.from(buf);
}
