import { randomUUID } from "crypto";
import type { ProcessingJob } from "@shared/schema";
import { JOB_TTL_MS, MAX_JOBS } from "./limits";

const jobs = new Map<string, ProcessingJob>();

function isFinished(job: ProcessingJob): boolean {
  return job.status === "completed" || job.status === "error";
}

function evictFinishedJobsIfNeeded(): void {
  if (jobs.size < MAX_JOBS) return;

  const finished = Array.from(jobs.entries())
    .filter(([, job]) => isFinished(job))
    .sort((left, right) => left[1].createdAt - right[1].createdAt);

  for (const [jobId] of finished) {
    if (jobs.size < MAX_JOBS) break;
    jobs.delete(jobId);
  }
}

export function createJob(pdfBuffer: Buffer): { jobId: string; job: ProcessingJob } {
  sweepExpiredJobs();
  evictFinishedJobsIfNeeded();
  if (jobs.size >= MAX_JOBS) {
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
