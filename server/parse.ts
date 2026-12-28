import type { JobNotification } from "@shared/schema";

function asText(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "Not specified";
}

function asScore(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.min(5, Math.max(1, Math.round(n)));
}

function isPlaceholder(value: string): boolean {
  return !value.trim() || value.trim().toLowerCase() === "not specified";
}

function isNoJobsResponse(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return true;
  if (
    /\b(cannot|cant|could not|couldnt|unable|failed|failure|error|unreadable|not readable|blurry|illegible|unread)\b/.test(
      normalized,
    )
  ) {
    return false;
  }
  return (
    /^(there are )?no (job notifications?|jobs?|recruitment ads?|advertisements?|ads)( (were |was )?(found|present|detected))?( on this page)?$/.test(
      normalized,
    ) || normalized === "none"
  );
}

export function parseJsonResponse(text: string): JobNotification[] {
  let cleaned = text.trim();
  if (!cleaned) {
    return [];
  }

  if (cleaned.startsWith("```")) {
    cleaned = cleaned
      .replace(/^```(?:json)?\n?/, "")
      .replace(/\n?```$/, "")
      .trim();
  }

  const startIdx = cleaned.indexOf("[");
  const endIdx = cleaned.lastIndexOf("]");
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    if (isNoJobsResponse(cleaned)) {
      return [];
    }
    throw new Error("Model response did not contain a JSON array");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1));
  } catch {
    throw new Error("Model response was not valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("Model response was not a JSON array");
  }

  return parsed.map((item: unknown, idx: number) => {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    return {
      sno: idx + 1,
      organizationName: asText(row.organization_name),
      advertisementNo: asText(row.advertisement_no),
      postName: asText(row.post_name),
      numberOfPosts: asText(row.number_of_posts),
      qualifications: asText(row.qualifications),
      eligibility: asText(row.eligibility),
      ageLimit: asText(row.age_limit),
      payScale: asText(row.pay_scale),
      applicationDeadline: asText(row.application_deadline),
      applicationMethod: asText(row.application_method),
      testOrInterviewType: asText(row.test_or_interview_type),
      websiteUrl: asText(row.website_url),
      enReference: asText(row.en_reference),
      applicationStatus: "Not Applied",
      notes: "",
      relevanceScore: asScore(row.relevance_score),
    };
  });
}

export function dedupeJobs(jobs: JobNotification[]): JobNotification[] {
  const seen = new Set<string>();
  const unique: JobNotification[] = [];

  for (const job of jobs) {
    const identifiersMissing =
      isPlaceholder(job.organizationName) &&
      isPlaceholder(job.advertisementNo) &&
      isPlaceholder(job.enReference);
    if (identifiersMissing) {
      unique.push(job);
      continue;
    }

    const key = [
      job.organizationName,
      job.advertisementNo,
      job.postName,
      job.enReference,
    ]
      .map((part) => part.toLowerCase())
      .join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(job);
  }

  return unique.map((job, index) => ({ ...job, sno: index + 1 }));
}
