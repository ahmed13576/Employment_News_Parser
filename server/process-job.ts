import type { ApiProvider, GeminiModel, JobNotification, ProcessingJob } from "@shared/schema";
import { generateExcel } from "./excel";
import { extractFromPdf, type Extractor } from "./extract";
import { getJob, sendProgress } from "./jobs";
import { BATCH_SIZE } from "./limits";
import { dedupeJobs } from "./parse";
import { extractPageBatch, loadPdf } from "./pdf";
import { buildExtractionPrompt } from "./prompt";
import { publicErrorMessage } from "./redact";

export async function processJobAsync(
  jobId: string,
  apiKey: string,
  provider: ApiProvider,
  fieldFilter?: string,
  geminiModel?: GeminiModel,
  extractor: Extractor = extractFromPdf,
): Promise<void> {
  const job = getJob(jobId);
  if (!job) return;

  try {
    const pdfDoc = await loadPdf(job.pdfBuffer);
    const totalPages = pdfDoc.getPageCount();
    job.totalPages = totalPages;
    job.pageErrors = [];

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
    let successfulBatches = 0;

    for (let pageIdx = 0; pageIdx < totalPages; pageIdx += BATCH_SIZE) {
      const batchEnd = Math.min(pageIdx + BATCH_SIZE, totalPages);
      const batchPageNums: number[] = [];
      for (let page = pageIdx; page < batchEnd; page++) batchPageNums.push(page + 1);

      const batchPdf = await extractPageBatch(
        pdfDoc,
        batchPageNums.map((n) => n - 1),
      );
      const base64Pdf = batchPdf.toString("base64");

      const progress = Math.round((pageIdx / totalPages) * 90);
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
        const pageResults = await extractor({
          base64Pdf,
          prompt,
          apiKey,
          provider,
          geminiModel,
        });
        successfulBatches += 1;

        if (pageResults.length > 0) {
          allResults.push(...pageResults);
          sendProgress(job, "jobsFound", {
            count: allResults.length,
            newJobs: pageResults.map((item) => ({
              organizationName: item.organizationName,
              postName: item.postName,
              numberOfPosts: item.numberOfPosts,
              applicationDeadline: item.applicationDeadline,
              relevanceScore: item.relevanceScore,
            })),
          });
        }
      } catch (pageErr: unknown) {
        const message = publicErrorMessage(pageErr, "Page batch failed");
        job.pageErrors.push({ pages: batchPageNums, message });
        sendProgress(job, "pageError", {
          pages: batchPageNums,
          message,
        });
      }

      if (pageIdx + BATCH_SIZE < totalPages) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    if (successfulBatches === 0) {
      throw new Error(
        job.pageErrors[0]?.message || "Every page batch failed. Check the API key and provider.",
      );
    }

    let filteredResults = dedupeJobs(allResults);
    if (fieldFilter) {
      filteredResults = [...filteredResults].sort((a, b) => {
        const scoreA = a.relevanceScore ?? 0;
        const scoreB = b.relevanceScore ?? 0;
        return scoreB - scoreA;
      });
      filteredResults = filteredResults.map((result, index) => ({ ...result, sno: index + 1 }));
    }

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

    job.excelBuffer = await generateExcel(filteredResults, fieldFilter);
    job.status = "completed";
    job.progress = 100;
    job.pdfBuffer = Buffer.alloc(0);

    sendProgress(job, "complete", {
      totalJobs: filteredResults.length,
      fieldFilter,
      pageErrors: job.pageErrors.length,
    });
  } catch (err: unknown) {
    failJob(job, err);
    throw err;
  }
}

function failJob(job: ProcessingJob, err: unknown): void {
  job.status = "error";
  job.error = publicErrorMessage(err);
  job.pdfBuffer = Buffer.alloc(0);
  sendProgress(job, "error", { message: job.error });
}
