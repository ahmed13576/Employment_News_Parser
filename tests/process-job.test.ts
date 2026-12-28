import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createJob, getJob, resetJobsForTests } from "../server/jobs";
import { processJobAsync, retryFailedPagesAsync } from "../server/process-job";
import { parseJsonResponse } from "../server/parse";
import { makePdf } from "./helpers";

const inference = {
  baseUrl: "http://127.0.0.1:9/v1",
  apiKey: "test-key-123",
  model: "test-model",
  temperature: 0.1,
  maxTokens: 1024,
};

describe("processJobAsync", () => {
  it("completes with injected extractor results and writes Excel", async () => {
    resetJobsForTests();
    const pdf = await makePdf(2);
    const { jobId } = createJob(pdf);

    await processJobAsync(jobId, inference, undefined, async () =>
      parseJsonResponse('[{"organization_name":"UPSC","post_name":"Officer"}]'),
    );

    const job = getJob(jobId);
    assert.ok(job);
    assert.equal(job.status, "completed");
    assert.equal(job.results.length, 1);
    assert.ok(job.excelBuffer && job.excelBuffer.length > 0);
    assert.equal(job.pdfBuffer.length, 0);
  });

  it("fails the job when every batch fails", async () => {
    resetJobsForTests();
    const pdf = await makePdf(1);
    const { jobId } = createJob(pdf);

    await assert.rejects(
      () =>
        processJobAsync(jobId, inference, undefined, async () => {
          throw new Error("endpoint down");
        }),
      /endpoint down/,
    );

    const job = getJob(jobId);
    assert.equal(job?.status, "error");
    assert.ok(job?.pdfBuffer.length);
  });

  it("retries a failed job after the API key is corrected", async () => {
    resetJobsForTests();
    const pdf = await makePdf(1);
    const { jobId } = createJob(pdf);

    await assert.rejects(
      () =>
        processJobAsync(jobId, { ...inference, apiKey: "bad-key-123" }, undefined, async () => {
          throw new Error("API key not valid");
        }),
      /API key not valid/,
    );

    await processJobAsync(jobId, inference, undefined, async () =>
      parseJsonResponse('[{"organization_name":"UPSC","post_name":"Officer"}]'),
    );

    const job = getJob(jobId);
    assert.equal(job?.status, "completed");
    assert.equal(job?.results.length, 1);
  });

  it("keeps the PDF buffer when some pages fail and retries those pages", async () => {
    resetJobsForTests();
    const pdf = await makePdf(4);
    const { jobId } = createJob(pdf);
    let calls = 0;

    await processJobAsync(jobId, inference, undefined, async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("batch timed out");
      }
      return parseJsonResponse('[{"organization_name":"UPSC","post_name":"Officer"}]');
    });

    let job = getJob(jobId);
    assert.equal(job?.status, "completed");
    assert.ok(job?.pageErrors.length);
    assert.ok(job?.pdfBuffer.length);

    await retryFailedPagesAsync(jobId, inference, undefined, async () =>
      parseJsonResponse('[{"organization_name":"ISRO","post_name":"Scientist"}]'),
    );

    job = getJob(jobId);
    assert.equal(job?.status, "completed");
    assert.equal(job?.pageErrors.length, 0);
    assert.ok((job?.results.length ?? 0) >= 2);
    assert.equal(job?.pdfBuffer.length, 0);
  });

  it("passes original document page numbers into each batch extract", async () => {
    resetJobsForTests();
    const pdf = await makePdf(4);
    const { jobId } = createJob(pdf);
    const seen: number[][] = [];

    await processJobAsync(jobId, inference, undefined, async (request) => {
      seen.push(request.pageNumbers ?? []);
      return parseJsonResponse('[{"organization_name":"UPSC","post_name":"Officer"}]');
    });

    assert.deepEqual(seen, [
      [1, 2, 3],
      [4],
    ]);
  });

  it("clears a field filter on retry when the request omits it", async () => {
    resetJobsForTests();
    const pdf = await makePdf(4);
    const { jobId } = createJob(pdf);
    let calls = 0;

    await processJobAsync(jobId, inference, "UPSC", async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("batch timed out");
      }
      return parseJsonResponse('[{"organization_name":"UPSC","post_name":"Officer"}]');
    });

    let job = getJob(jobId);
    assert.equal(job?.fieldFilter, "UPSC");
    assert.ok(job?.pageErrors.length);

    await retryFailedPagesAsync(jobId, inference, undefined, async () =>
      parseJsonResponse('[{"organization_name":"ISRO","post_name":"Scientist"}]'),
    );

    job = getJob(jobId);
    assert.equal(job?.fieldFilter, undefined);
    assert.equal(job?.pageErrors.length, 0);
  });
});
