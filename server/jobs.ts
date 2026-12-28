import { randomUUID } from "crypto";
import type { ProcessingJob } from "@shared/schema";
import { JOB_TTL_MS, MAX_JOBS } from "./limits";

const jobs = new Map<string, ProcessingJob>();

function isActive(job: ProcessingJob): boolean {
  return job.status === "uploaded" || job.status === "processing";
}

function activeJobCount(): number {
  let count = 0;
  for (const job of Array.from(jobs.values())) {
    if (isActive(job)) count += 1;
  }
  return count;
}

export function createJob(pdfBuffer: Buffer): { jobId: string; job: ProcessingJob } {
  sweepExpiredJobs();
  if (activeJobCount() >= MAX_JOBS) {
    throw Object.assign(new Error("Too many jobs in progress. Try again later."), { status: 429 });
  }

  const jobId = randomUUID();
  const job: ProcessingJob = {
    pdfBuffer,
    status: "uploaded",
    progress: 0,
    totalPages: 0,
    currentPage: 0,
    results: [],
    progressListeners: new Set(),
    pageErrors: [],
    createdAt: Date.now(),
  };
  jobs.set(jobId, job);
  return { jobId, job };
}

export function getJob(jobId: string): ProcessingJob | undefined {
  sweepExpiredJobs();
  return jobs.get(jobId);
}

export function deleteJob(jobId: string): void {
  jobs.delete(jobId);
}

export function jobCount(): number {
  return jobs.size;
}

export function sendProgress(job: ProcessingJob, event: string, data: object): void {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const listener of Array.from(job.progressListeners)) {
    listener(msg);
  }
}

export function sweepExpiredJobs(now = Date.now()): void {
  for (const [jobId, job] of Array.from(jobs.entries())) {
    if (now - job.createdAt > JOB_TTL_MS) {
      jobs.delete(jobId);
    }
  }
}

export function resetJobsForTests(): void {
  jobs.clear();
}
