import { z } from "zod";

export const DEFAULT_TEMPERATURE = 0.1;
export const DEFAULT_MAX_TOKENS = 8192;
export const MAX_BASE_URL_LENGTH = 500;
export const MAX_API_KEY_LENGTH = 512;
export const MAX_MODEL_LENGTH = 160;
export const MAX_FIELD_FILTER_LENGTH = 120;

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, "Base URL is required")
  .max(MAX_BASE_URL_LENGTH)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "Base URL must be a valid http or https URL")
  .refine((value) => {
    try {
      const url = new URL(value);
      return !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Base URL must not include credentials");

export const processRequestSchema = z.object({
  baseUrl: httpUrlSchema,
  apiKey: z.string().trim().min(1, "API key is required").max(MAX_API_KEY_LENGTH),
  model: z.string().trim().min(1, "Model is required").max(MAX_MODEL_LENGTH),
  temperature: z.coerce.number().min(0).max(2).default(DEFAULT_TEMPERATURE),
  maxTokens: z.coerce.number().int().min(1).max(128_000).default(DEFAULT_MAX_TOKENS),
  fieldFilter: z
    .string()
    .trim()
    .max(MAX_FIELD_FILTER_LENGTH)
    .optional()
    .transform((value) => (value ? value : undefined)),
});
export type ProcessRequest = z.infer<typeof processRequestSchema>;

export interface InferenceConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

export const jobNotificationSchema = z.object({
  sno: z.number(),
  organizationName: z.string(),
  advertisementNo: z.string(),
  postName: z.string(),
  numberOfPosts: z.string(),
  qualifications: z.string(),
  eligibility: z.string(),
  ageLimit: z.string(),
  payScale: z.string(),
  applicationDeadline: z.string(),
  applicationMethod: z.string(),
  testOrInterviewType: z.string(),
  websiteUrl: z.string(),
  enReference: z.string(),
  applicationStatus: z.string().default("Not Applied"),
  notes: z.string().default(""),
  relevanceScore: z.number().optional(),
});
export type JobNotification = z.infer<typeof jobNotificationSchema>;

export interface PageError {
  pages: number[];
  message: string;
}

export interface ProcessingJob {
  pdfBuffer: Buffer;
  status: "uploaded" | "processing" | "completed" | "error";
  progress: number;
  totalPages: number;
  currentPage: number;
  results: JobNotification[];
  excelBuffer?: Buffer;
  error?: string;
  progressListeners: Set<(data: string) => void>;
  fieldFilter?: string;
  pageErrors: PageError[];
  createdAt: number;
}
