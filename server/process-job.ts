import type { InferenceConfig, JobNotification, PageError, ProcessingJob } from "@shared/schema";
import { generateExcel } from "./excel";
import { extractFromPdf, type Extractor } from "./extract";
import { getJob, sendProgress } from "./jobs";
import { BATCH_SIZE } from "./limits";
import { dedupeJobs } from "./parse";
import { extractPageBatch, loadPdf } from "./pdf";
import { buildExtractionPrompt } from "./prompt";
import { publicErrorMessage } from "./redact";

function pageBatches(totalPages: number, onlyPages?: number[]): number[][] {
  const wanted = onlyPages ? new Set(onlyPages) : null;
  const batches: number[][] = [];
  for (let pageIdx = 0; pageIdx < totalPages; pageIdx += BATCH_SIZE) {
    const batchEnd = Math.min(pageIdx + BATCH_SIZE, totalPages);
    const batchPageNums: number[] = [];
    for (let page = pageIdx; page < batchEnd; page++) batchPageNums.push(page + 1);
    if (!wanted || batchPageNums.some((page) => wanted.has(page))) {
      batches.push(batchPageNums);
    }
  }
  return batches;
}

async function runBatches(options: {
  job: ProcessingJob;
  pdfDoc: Awaited<ReturnType<typeof loadPdf>>;
  prompt: string;
  inference: InferenceConfig;
  extractor: Extractor;
  batches: number[][];
  startingResults: JobNotification[];
}): Promise<{ results: JobNotification[]; pageErrors: PageError[]; successfulBatches: number }> {
  const { job, pdfDoc, prompt, inference, extractor, batches } = options;
  const allResults = [...options.startingResults];
  const pageErrors: PageError[] = [];
  let successfulBatches = 0;
  const totalPages = job.totalPages;

  for (let index = 0; index < batches.length; index++) {
    const batchPageNums = batches[index];
    const batchPdf = await extractPageBatch(
      pdfDoc,
      batchPageNums.map((n) => n - 1),
    );
    const base64Pdf = batchPdf.toString("base64");
    const processedPages = batchPageNums[batchPageNums.length - 1] ?? 0;
    const progress = Math.round((processedPages / Math.max(totalPages, 1)) * 90);
    job.currentPage = batchPageNums[0] ?? 0;
    job.progress = progress;

    sendProgress(job, "status", {
      status: "processing",
      progress,
      currentPage: batchPageNums[0] ?? 0,
      totalPages,
      jobsFound: allResults.length,
      message: `Processing pages ${batchPageNums[0]}–${batchPageNums[batchPageNums.length - 1]} of ${totalPages}...`,
    });

    try {
      const pageResults = await extractor({
        base64Pdf,
        prompt,
        inference,
        pageNumbers: batchPageNums,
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
      pageErrors.push({ pages: batchPageNums, message });
      sendProgress(job, "pageError", {
        pages: batchPageNums,
        message,
      });
    }

    if (index < batches.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  return { results: allResults, pageErrors, successfulBatches };
}

async function finishJob(
  job: ProcessingJob,
  results: JobNotification[],
  pageErrors: PageError[],
  fieldFilter?: string,
): Promise<void> {
  let filteredResults = dedupeJobs(results);
  if (fieldFilter) {
    filteredResults = [...filteredResults].sort((a, b) => {
      const scoreA = a.relevanceScore ?? 0;
      const scoreB = b.relevanceScore ?? 0;
      return scoreB - scoreA;
    });
    filteredResults = filteredResults.map((result, index) => ({ ...result, sno: index + 1 }));
  }

  job.results = filteredResults;
  job.pageErrors = pageErrors;
  job.fieldFilter = fieldFilter;
  job.progress = 95;

  sendProgress(job, "status", {
    status: "processing",
    progress: 95,
    currentPage: job.totalPages,
    totalPages: job.totalPages,
    jobsFound: filteredResults.length,
    message: "Generating Excel file...",
  });

  job.excelBuffer = await generateExcel(filteredResults, fieldFilter);
  job.status = "completed";
  job.progress = 100;
  if (pageErrors.length === 0) {
    job.pdfBuffer = Buffer.alloc(0);
  }

  sendProgress(job, "complete", {
    totalJobs: filteredResults.length,
    fieldFilter,
    pageErrors: job.pageErrors.length,
  });
}

export async function processJobAsync(
  jobId: string,
  inference: InferenceConfig,
  fieldFilter?: string,
  extractor: Extractor = extractFromPdf,
): Promise<void> {
  const job = getJob(jobId);
  if (!job) return;

  try {
    const pdfDoc = await loadPdf(job.pdfBuffer);
    const totalPages = pdfDoc.getPageCount();
    job.totalPages = totalPages;
    job.pageErrors = [];
    job.fieldFilter = fieldFilter;

    sendProgress(job, "status", {
      status: "processing",
      progress: 0,
      currentPage: 0,
      totalPages,
      jobsFound: 0,
      message: `PDF loaded — ${totalPages} pages found`,
    });

    const prompt = buildExtractionPrompt(fieldFilter);
    const batches = pageBatches(totalPages);
    const outcome = await runBatches({
      job,
      pdfDoc,
      prompt,
      inference,
      extractor,
      batches,
      startingResults: [],
    });

    if (outcome.successfulBatches === 0) {
      throw new Error(
        outcome.pageErrors[0]?.message || "Every page batch failed. Check the endpoint, API key, and model.",
      );
    }

    await finishJob(job, outcome.results, outcome.pageErrors, fieldFilter);
  } catch (err: unknown) {
    failJob(job, err);
    throw err;
  }
}

export async function retryFailedPagesAsync(
  jobId: string,
  inference: InferenceConfig,
  fieldFilter?: string,
  extractor: Extractor = extractFromPdf,
): Promise<void> {
  const job = getJob(jobId);
  if (!job) return;

  try {
    if (!job.pdfBuffer.length) {
      throw new Error("The source PDF is no longer available for retry.");
    }
    if (job.pageErrors.length === 0) {
      throw new Error("There are no failed pages to retry.");
    }

    const pdfDoc = await loadPdf(job.pdfBuffer);
    job.totalPages = pdfDoc.getPageCount();
    const failedPages = job.pageErrors.flatMap((item) => item.pages);
    const previousErrors = job.pageErrors;
    job.pageErrors = [];

    sendProgress(job, "status", {
      status: "processing",
      progress: 0,
      currentPage: 0,
      totalPages: job.totalPages,
      jobsFound: job.results.length,
      message: `Retrying ${failedPages.length} failed page${failedPages.length === 1 ? "" : "s"}...`,
    });

    job.fieldFilter = fieldFilter;
    const prompt = buildExtractionPrompt(fieldFilter);
    const batches = pageBatches(job.totalPages, failedPages);
    const outcome = await runBatches({
      job,
      pdfDoc,
      prompt,
      inference,
      extractor,
      batches,
      startingResults: job.results,
    });

    if (outcome.successfulBatches === 0) {
      job.pageErrors = outcome.pageErrors.length > 0 ? outcome.pageErrors : previousErrors;
      job.status = "completed";
      sendProgress(job, "complete", {
        totalJobs: job.results.length,
        fieldFilter,
        pageErrors: job.pageErrors.length,
      });
      return;
    }

    await finishJob(job, outcome.results, outcome.pageErrors, fieldFilter);
  } catch (err: unknown) {
    failJob(job, err);
    throw err;
  }
}

function failJob(job: ProcessingJob, err: unknown): void {
  job.status = "error";
  job.error = publicErrorMessage(err);
  sendProgress(job, "error", { message: job.error });
}
