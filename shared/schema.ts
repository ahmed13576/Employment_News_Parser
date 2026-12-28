import { z } from "zod";

export const apiProviderSchema = z.enum(["openai", "anthropic", "google"]);
export type ApiProvider = z.infer<typeof apiProviderSchema>;

export const GEMINI_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "gemini-2.0-flash",
  "gemini-2.5-flash-lite",
] as const;

export const geminiModelSchema = z.enum(GEMINI_MODELS);
export type GeminiModel = z.infer<typeof geminiModelSchema>;

export const processRequestSchema = z.object({
  apiKey: z.string().trim().min(8).max(256),
  provider: apiProviderSchema,
  fieldFilter: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((value) => (value ? value : undefined)),
  geminiModel: geminiModelSchema.optional(),
});
export type ProcessRequest = z.infer<typeof processRequestSchema>;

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
