import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createJob, getJob, jobCount, resetJobsForTests } from "../server/jobs";
import { MAX_JOBS } from "../server/limits";
import { makePdf } from "./helpers";

describe("job capacity", () => {
  it("keeps finished jobs available while allowing a new upload", async () => {
    resetJobsForTests();
    const pdf = await makePdf(1);
    const finishedIds: string[] = [];

    for (let i = 0; i < MAX_JOBS; i++) {
      const { jobId, job } = createJob(pdf);
      job.status = "completed";
      finishedIds.push(jobId);
    }

    assert.equal(jobCount(), MAX_JOBS);
    const { jobId } = createJob(pdf);
    assert.ok(getJob(jobId));
    assert.ok(getJob(finishedIds[0]));
    assert.equal(jobCount(), MAX_JOBS + 1);
  });

  it("keeps failed jobs retryable after capacity is full of finished jobs", async () => {
    resetJobsForTests();
    const pdf = await makePdf(1);
    const { jobId: failedId, job: failedJob } = createJob(pdf);
    failedJob.status = "error";

    for (let i = 1; i < MAX_JOBS; i++) {
      const { job } = createJob(pdf);
      job.status = "completed";
    }

    createJob(pdf);
    const kept = getJob(failedId);
    assert.ok(kept);
    assert.equal(kept?.status, "error");
    assert.ok(kept?.pdfBuffer.length);
  });

  it("still rejects uploads when every slot is active", async () => {
    resetJobsForTests();
    const pdf = await makePdf(1);

    for (let i = 0; i < MAX_JOBS; i++) {
      createJob(pdf);
    }

    assert.throws(() => createJob(pdf), /Too many jobs/);
  });
});
