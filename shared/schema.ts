import { z } from "zod";

export const apiProviderSchema = z.enum(["openai", "anthropic", "google"]);
export type ApiProvider = z.infer<typeof apiProviderSchema>;

export const processRequestSchema = z.object({
  apiKey: z.string().min(1),
  provider: apiProviderSchema,
  fieldFilter: z.string().optional(),
  geminiModel: z.string().optional(),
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
}
