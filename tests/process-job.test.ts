import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createJob, getJob, resetJobsForTests } from "../server/jobs";
import { processJobAsync } from "../server/process-job";
import { parseJsonResponse } from "../server/parse";
import { makePdf } from "./helpers";

describe("processJobAsync", () => {
  it("completes with injected extractor results and writes Excel", async () => {
    resetJobsForTests();
    const pdf = await makePdf(2);
    const { jobId } = createJob(pdf);

    await processJobAsync(jobId, "test-key-123", "google", undefined, "gemini-2.5-flash", async () =>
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
        processJobAsync(jobId, "test-key-123", "anthropic", undefined, undefined, async () => {
          throw new Error("provider down");
        }),
      /provider down/,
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
        processJobAsync(jobId, "bad-key-123", "google", undefined, undefined, async () => {
          throw new Error("API key not valid");
        }),
      /API key not valid/,
    );

    await processJobAsync(jobId, "good-key-123", "google", undefined, undefined, async () =>
      parseJsonResponse('[{"organization_name":"UPSC","post_name":"Officer"}]'),
    );

    const job = getJob(jobId);
    assert.equal(job?.status, "completed");
    assert.equal(job?.results.length, 1);
  });
});
