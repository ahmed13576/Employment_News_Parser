import type { Express } from "express";
import { createServer, type Server } from "http";
import multer from "multer";
import { PDFDocument } from "pdf-lib";
import ExcelJS from "exceljs";
import { type ProcessingJob, type JobNotification } from "@shared/schema";

// In-memory job store
const jobs = new Map<string, ProcessingJob>();

// Multer config — store in memory
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "application/pdf") {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files are accepted"));
    }
  },
});

function generateJobId(): string {
  return `job_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function sendProgress(job: ProcessingJob, event: string, data: object) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const listenersArr = Array.from(job.progressListeners);
  for (const listener of listenersArr) {
    listener(msg);
  }
}

function buildExtractionPrompt(fieldFilter?: string): string {
  return `You are an expert OCR and data extraction system analyzing pages from India's "Employment News" weekly government publication.

Analyze the provided PDF page(s) and extract ALL job notifications/recruitment advertisements found.

IMPORTANT RULES:
- ONLY extract actual job/recruitment advertisements. Skip editorial articles, opinion pieces, career guidance articles, and general informational content.
- Each distinct organization's recruitment ad should be a separate entry.
- If a single ad lists multiple posts, create ONE entry with all posts listed in post_name.
- Extract every detail available, even if some fields are partially visible.
- If a field is not mentioned or not applicable, use "Not specified" as the value.

For each job notification found, extract these fields exactly:
1. organization_name: Full name of the recruiting organization
2. advertisement_no: Advertisement/notification number (e.g., "Advt. No. 23/2025", "EN 27/34")
3. post_name: Name(s) of the post(s) being recruited for
4. number_of_posts: Total number of vacancies (include category-wise breakdown if available, e.g., "31 total: UR-15, OBC-8, SC-5, ST-3")
5. qualifications: Required educational qualifications (degrees, certifications)
6. eligibility: Other eligibility requirements (experience, specific skills, registration requirements)
7. age_limit: Age limit details including relaxation information
8. pay_scale: Pay scale, grade pay, or salary details
9. application_deadline: Last date for application submission
10. application_method: How to apply (online/offline, website URL, postal address)
11. test_or_interview_type: Selection process (written test, interview, walk-in, etc.)
12. website_url: Official website for more details
13. en_reference: Employment News reference number (e.g., "EN 27/34")
${fieldFilter ? `\n14. relevance_score: How relevant is this job to "${fieldFilter}"? (1=not relevant, 5=highly relevant)` : ""}

Respond ONLY with a valid JSON array of objects. No markdown, no code blocks, no explanations. Just the raw JSON array.
If no job notifications are found on this page, respond with an empty array: []

Example format:
[
  {
    "organization_name": "Central University of Jharkhand",
    "advertisement_no": "CUJ/Advt./2025-26/03",
    "post_name": "Professor (09), Associate Professor (16), Assistant Professor (06)",
    "number_of_posts": "31 total",
    "qualifications": "As per UGC regulations for respective positions",
    "eligibility": "Eligible Indian Citizens and Overseas Citizens of India (OCIs)",
    "age_limit": "As per UGC/University norms",
    "pay_scale": "As per 7th CPC Pay Matrix",
    "application_deadline": "30 days from publication",
    "application_method": "Online at www.cuj.ac.in",
    "test_or_interview_type": "Interview",
    "website_url": "www.cuj.ac.in",
    "en_reference": "EN 27/34"${fieldFilter ? ',\n    "relevance_score": 3' : ""}
  }
]`;
}

async function extractWithAnthropic(
  base64Pdf: string,
  prompt: string,
  apiKey: string
): Promise<JobNotification[]> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey });

  const response = await client.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 8192,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "document",
            source: {
              type: "base64",
              media_type: "application/pdf",
              data: base64Pdf,
            },
          } as any,
          { type: "text", text: prompt },
        ],
      },
    ],
  });

  const text =
    response.content[0].type === "text" ? response.content[0].text : "";
  return parseJsonResponse(text);
}

async function extractWithGemini(
  base64Pdf: string,
  prompt: string,
  apiKey: string,
  geminiModel?: string
): Promise<JobNotification[]> {
  // Use direct REST API call for maximum compatibility
  const modelName = geminiModel || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;

  const requestBody = {
    contents: [
      {
        parts: [
          {
            inline_data: {
              mime_type: "application/pdf",
              data: base64Pdf,
            },
          },
          {
            text: prompt,
          },
        ],
      },
    ],
    generationConfig: {
      maxOutputTokens: 8192,
      temperature: 0.1,
    },
  };

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    let errorMsg = `Gemini API error (${response.status})`;
    try {
      const parsed = JSON.parse(errorBody);
      errorMsg = parsed?.error?.message || errorMsg;
    } catch {}
    throw new Error(errorMsg);
  }

  const data = await response.json();

  // Extract text from response
  const text =
    data?.candidates?.[0]?.content?.parts?.[0]?.text || "";

  if (!text) {
    const finishReason = data?.candidates?.[0]?.finishReason;
    if (finishReason === "SAFETY") {
      throw new Error("Gemini blocked the request due to safety filters. Try a different model.");
    }
    return [];
  }

  return parseJsonResponse(text);
}

async function extractWithOpenAI(
  base64Pdf: string,
  prompt: string,
  apiKey: string
): Promise<JobNotification[]> {
  const { default: OpenAI } = await import("openai");
  const client = new OpenAI({ apiKey });

  // Upload PDF as file, then use responses API
  const pdfBuffer = Buffer.from(base64Pdf, "base64");
  const blob = new Blob([pdfBuffer], { type: "application/pdf" });
  const file = await client.files.create({
    file: new File([blob], "page.pdf", { type: "application/pdf" }),
    purpose: "assistants",
  });

  try {
    const response = await client.responses.create({
      model: "gpt-4o",
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_file",
              file_id: file.id,
            } as any,
            { type: "input_text", text: prompt },
          ],
        },
      ],
    });
    const text = (response.output[0] as any)?.content?.[0]?.text || "";
    return parseJsonResponse(text);
  } finally {
    // Clean up uploaded file
    await client.files.delete(file.id).catch(() => {});
  }
}

function parseJsonResponse(text: string): JobNotification[] {
  try {
    // Strip markdown code blocks if present
    let cleaned = text.trim();
    if (cleaned.startsWith("```")) {
      cleaned = cleaned
        .replace(/^```(?:json)?\n?/, "")
        .replace(/\n?```$/, "")
        .trim();
    }

    // Find JSON array
    const startIdx = cleaned.indexOf("[");
    const endIdx = cleaned.lastIndexOf("]");
    if (startIdx === -1 || endIdx === -1) return [];

    const jsonStr = cleaned.slice(startIdx, endIdx + 1);
    const parsed = JSON.parse(jsonStr);

    if (!Array.isArray(parsed)) return [];

    return parsed.map((item: any, idx: number) => ({
      sno: idx + 1, // Will be reassigned later
      organizationName: item.organization_name || "Not specified",
      advertisementNo: item.advertisement_no || "Not specified",
      postName: item.post_name || "Not specified",
      numberOfPosts: item.number_of_posts || "Not specified",
      qualifications: item.qualifications || "Not specified",
      eligibility: item.eligibility || "Not specified",
      ageLimit: item.age_limit || "Not specified",
      payScale: item.pay_scale || "Not specified",
      applicationDeadline: item.application_deadline || "Not specified",
      applicationMethod: item.application_method || "Not specified",
      testOrInterviewType: item.test_or_interview_type || "Not specified",
      websiteUrl: item.website_url || "Not specified",
      enReference: item.en_reference || "Not specified",
      applicationStatus: "Not Applied",
      notes: "",
      relevanceScore: item.relevance_score || undefined,
    }));
  } catch {
    return [];
  }
}

async function generateExcel(
  jobs: JobNotification[],
  fieldFilter?: string
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Employment News Parser";
  workbook.created = new Date();

  // Sheet 1: Job Notifications
  const sheet = workbook.addWorksheet("Job Notifications", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  const columns: ExcelJS.Column[] = [
    { header: "S.No", key: "sno", width: 6 } as ExcelJS.Column,
    { header: "Organization", key: "organizationName", width: 32 } as ExcelJS.Column,
    { header: "Advt. No.", key: "advertisementNo", width: 20 } as ExcelJS.Column,
    { header: "Post Name(s)", key: "postName", width: 36 } as ExcelJS.Column,
    { header: "No. of Posts", key: "numberOfPosts", width: 15 } as ExcelJS.Column,
    { header: "Qualifications", key: "qualifications", width: 42 } as ExcelJS.Column,
    { header: "Eligibility", key: "eligibility", width: 36 } as ExcelJS.Column,
    { header: "Age Limit", key: "ageLimit", width: 22 } as ExcelJS.Column,
    { header: "Pay Scale", key: "payScale", width: 24 } as ExcelJS.Column,
    { header: "Deadline", key: "applicationDeadline", width: 18 } as ExcelJS.Column,
    { header: "How to Apply", key: "applicationMethod", width: 32 } as ExcelJS.Column,
    { header: "Selection Process", key: "testOrInterviewType", width: 26 } as ExcelJS.Column,
    { header: "Website", key: "websiteUrl", width: 32 } as ExcelJS.Column,
    { header: "EN Ref.", key: "enReference", width: 14 } as ExcelJS.Column,
    { header: "Application Status", key: "applicationStatus", width: 20 } as ExcelJS.Column,
    { header: "Notes", key: "notes", width: 28 } as ExcelJS.Column,
  ];

  if (fieldFilter) {
    columns.push({ header: "Relevance (1-5)", key: "relevanceScore", width: 16 } as ExcelJS.Column);
  }

  sheet.columns = columns;

  // Style header row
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

  // Add data rows
  jobs.forEach((job, index) => {
    const rowData: any = { ...job, sno: index + 1 };
    const row = sheet.addRow(rowData);
    row.alignment = { vertical: "top", wrapText: true };
    row.height = 60;

    // Alternating row colors
    if (index % 2 === 0) {
      row.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFF0F4F8" },
      };
    } else {
      row.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFFFFFFF" },
      };
    }

    // Data validation for Application Status (column 15)
    const statusCell = row.getCell(15);
    statusCell.dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Not Applied,Applied,Shortlisted,Interview Scheduled,Selected,Rejected,Expired"'],
    };

    // Color-code status
    statusCell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFEF3C7" },
    };
  });

  // Auto filter
  const lastCol = sheet.getColumn(columns.length);
  sheet.autoFilter = {
    from: "A1",
    to: `${lastCol.letter}1`,
  };

  // Add borders to header
  headerRow.eachCell((cell) => {
    cell.border = {
      bottom: { style: "medium", color: { argb: "FF2D5A8E" } },
    };
  });

  // Sheet 2: Summary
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
  jobs.forEach((j) => {
    const s = j.applicationStatus || "Not Applied";
    statusCounts[s] = (statusCounts[s] || 0) + 1;
  });
  let row = 8;
  for (const [status, count] of Object.entries(statusCounts)) {
    summarySheet.getCell(`A${row}`).value = status;
    summarySheet.getCell(`B${row}`).value = count;
    row++;
  }

  // Style summary labels
  ["A3", "A4", "A5"].forEach((addr) => {
    summarySheet.getCell(addr).font = {
      bold: true,
      color: { argb: "FF1A365D" },
    };
  });

  const buf = await workbook.xlsx.writeBuffer();
  return Buffer.from(buf);
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // POST /api/upload — accept PDF, store in memory, return jobId
  app.post("/api/upload", upload.single("pdf"), (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No PDF file uploaded" });
      }

      const jobId = generateJobId();
      const job: ProcessingJob = {
        pdfBuffer: req.file.buffer,
        status: "uploaded",
        progress: 0,
        totalPages: 0,
        currentPage: 0,
        results: [],
        progressListeners: new Set(),
      };
      jobs.set(jobId, job);

      // Auto-cleanup after 1 hour
      setTimeout(() => jobs.delete(jobId), 60 * 60 * 1000);

      return res.json({ jobId, size: req.file.size });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  // POST /api/process/:jobId — start processing
  app.post("/api/process/:jobId", async (req, res) => {
    const { jobId } = req.params;
    const job = jobs.get(jobId);

    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }

    if (job.status === "processing") {
      return res.status(409).json({ error: "Job already processing" });
    }

    const { apiKey, provider, fieldFilter, geminiModel } = req.body;

    if (!apiKey || !provider) {
      return res.status(400).json({ error: "apiKey and provider are required" });
    }

    if (!["openai", "anthropic", "google"].includes(provider)) {
      return res.status(400).json({ error: "Invalid provider" });
    }

    job.status = "processing";
    job.fieldFilter = fieldFilter;
    job.results = [];

    // Start processing asynchronously
    processJobAsync(jobId, apiKey, provider, fieldFilter, geminiModel).catch((err) => {
      const j = jobs.get(jobId);
      if (j) {
        j.status = "error";
        j.error = err.message;
        sendProgress(j, "error", { message: err.message });
      }
    });

    return res.json({ status: "started" });
  });

  // GET /api/progress/:jobId — SSE progress stream
  app.get("/api/progress/:jobId", (req, res) => {
    const { jobId } = req.params;
    const job = jobs.get(jobId);

    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    // If already completed/errored, send final state immediately
    if (job.status === "completed") {
      res.write(
        `event: complete\ndata: ${JSON.stringify({
          totalJobs: job.results.length,
          fieldFilter: job.fieldFilter,
        })}\n\n`
      );
      res.end();
      return;
    }

    if (job.status === "error") {
      res.write(`event: error\ndata: ${JSON.stringify({ message: job.error })}\n\n`);
      res.end();
      return;
    }

    // Send current state
    res.write(
      `event: status\ndata: ${JSON.stringify({
        status: job.status,
        progress: job.progress,
        currentPage: job.currentPage,
        totalPages: job.totalPages,
        jobsFound: job.results.length,
      })}\n\n`
    );

    const listener = (data: string) => {
      res.write(data);
    };

    job.progressListeners.add(listener);

    req.on("close", () => {
      job.progressListeners.delete(listener);
    });
  });

  // GET /api/download/:jobId — download generated Excel
  app.get("/api/download/:jobId", (req, res) => {
    const { jobId } = req.params;
    const job = jobs.get(jobId);

    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }

    if (job.status !== "completed" || !job.excelBuffer) {
      return res.status(400).json({ error: "Excel not ready yet" });
    }

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="employment-news-jobs-${Date.now()}.xlsx"`
    );
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.send(job.excelBuffer);
  });

  // GET /api/results/:jobId — get extracted job results as JSON
  app.get("/api/results/:jobId", (req, res) => {
    const { jobId } = req.params;
    const job = jobs.get(jobId);

    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }

    return res.json({
      status: job.status,
      results: job.results,
      totalPages: job.totalPages,
      error: job.error,
    });
  });

  return httpServer;
}

async function processJobAsync(
  jobId: string,
  apiKey: string,
  provider: string,
  fieldFilter?: string,
  geminiModel?: string
) {
  const job = jobs.get(jobId);
  if (!job) return;

  try {
    // Load PDF and get page count
    const pdfDoc = await PDFDocument.load(job.pdfBuffer);
    const totalPages = pdfDoc.getPageCount();
    job.totalPages = totalPages;

    sendProgress(job, "status", {
      status: "processing",
      progress: 0,
      currentPage: 0,
      totalPages,
      jobsFound: 0,
      message: `PDF loaded — ${totalPages} pages found`,
    });

    const prompt = buildExtractionPrompt(fieldFilter);
    const allResults: JobNotification[] = [];

    // Process pages in batches of 3
    const batchSize = 3;

    for (let pageIdx = 0; pageIdx < totalPages; pageIdx += batchSize) {
      const batchEnd = Math.min(pageIdx + batchSize, totalPages);
      const batchPageNums = [];
      for (let p = pageIdx; p < batchEnd; p++) batchPageNums.push(p + 1);

      // Create a sub-PDF with just these pages
      const subDoc = await PDFDocument.create();
      const pageIndices = batchPageNums.map((n) => n - 1);
      const copiedPages = await subDoc.copyPages(pdfDoc, pageIndices);
      for (const page of copiedPages) subDoc.addPage(page);

      const subPdfBytes = await subDoc.save();
      const base64Pdf = Buffer.from(subPdfBytes).toString("base64");

      const progress = Math.round((pageIdx / totalPages) * 90); // reserve last 10% for Excel gen
      job.currentPage = pageIdx + 1;
      job.progress = progress;

      sendProgress(job, "status", {
        status: "processing",
        progress,
        currentPage: pageIdx + 1,
        totalPages,
        jobsFound: allResults.length,
        message: `Processing pages ${batchPageNums[0]}–${batchPageNums[batchPageNums.length - 1]} of ${totalPages}...`,
      });

      try {
        let pageResults: JobNotification[] = [];

        if (provider === "anthropic") {
          pageResults = await extractWithAnthropic(base64Pdf, prompt, apiKey);
        } else if (provider === "google") {
          pageResults = await extractWithGemini(base64Pdf, prompt, apiKey, geminiModel);
        } else if (provider === "openai") {
          pageResults = await extractWithOpenAI(base64Pdf, prompt, apiKey);
        }

        if (pageResults.length > 0) {
          allResults.push(...pageResults);

          sendProgress(job, "jobsFound", {
            count: allResults.length,
            newJobs: pageResults.map((j) => ({
              organizationName: j.organizationName,
              postName: j.postName,
              numberOfPosts: j.numberOfPosts,
              applicationDeadline: j.applicationDeadline,
              relevanceScore: j.relevanceScore,
            })),
          });
        }
      } catch (pageErr: any) {
        // Log error but continue with other pages
        console.error(`Error processing pages ${batchPageNums.join('-')}:`, pageErr.message);
        sendProgress(job, "pageError", {
          pages: batchPageNums,
          message: pageErr.message,
        });
      }

      // Small delay between batches to avoid rate limiting
      if (pageIdx + batchSize < totalPages) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    // Number the results
    let filteredResults = allResults;
    if (fieldFilter) {
      // Sort by relevance score descending (if present)
      filteredResults = [...allResults].sort((a, b) => {
        const scoreA = a.relevanceScore ?? 0;
        const scoreB = b.relevanceScore ?? 0;
        return scoreB - scoreA;
      });
    }

    filteredResults = filteredResults.map((r, i) => ({ ...r, sno: i + 1 }));

    job.results = filteredResults;
    job.progress = 95;

    sendProgress(job, "status", {
      status: "processing",
      progress: 95,
      currentPage: totalPages,
      totalPages,
      jobsFound: filteredResults.length,
      message: "Generating Excel file...",
    });

    // Generate Excel
    const excelBuffer = await generateExcel(filteredResults, fieldFilter);
    job.excelBuffer = excelBuffer;
    job.status = "completed";
    job.progress = 100;

    sendProgress(job, "complete", {
      totalJobs: filteredResults.length,
      fieldFilter,
    });
  } catch (err: any) {
    job.status = "error";
    job.error = err.message;
    sendProgress(job, "error", { message: err.message });
    throw err;
  }
}
