import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createJob, getJob, jobCount, resetJobsForTests } from "../server/jobs";
import { MAX_JOBS } from "../server/limits";
import { makePdf } from "./helpers";

describe("job capacity", () => {
  it("evicts finished jobs so new uploads are not blocked", async () => {
    resetJobsForTests();
    const pdf = await makePdf(1);

    for (let i = 0; i < MAX_JOBS; i++) {
      const { job } = createJob(pdf);
      job.status = "completed";
    }

    assert.equal(jobCount(), MAX_JOBS);
    const { jobId } = createJob(pdf);
    assert.ok(getJob(jobId));
    assert.equal(jobCount(), MAX_JOBS);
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
