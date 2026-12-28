import type { InferenceConfig, JobNotification } from "@shared/schema";
import { chatCompletionsUrl, requireInferenceConfig } from "./inference";
import { PROVIDER_RETRIES, PROVIDER_TIMEOUT_MS } from "./limits";
import { parseJsonResponse } from "./parse";
import { extractPdfText } from "./pdf";
import { publicErrorMessage } from "./redact";

export interface ExtractRequest {
  base64Pdf: string;
  prompt: string;
  inference: InferenceConfig;
}

export type Extractor = (request: ExtractRequest) => Promise<JobNotification[]>;

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), PROVIDER_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("");
}

async function extractOnce(request: ExtractRequest): Promise<JobNotification[]> {
  const inference = requireInferenceConfig(request.inference);
  const pdfBuffer = Buffer.from(request.base64Pdf, "base64");
  const documentText = await extractPdfText(pdfBuffer);
  if (!documentText.replace(/--- Page \d+ ---/g, "").trim()) {
    throw new Error("Could not read text from this PDF batch. Try a text-based Employment News PDF.");
  }

  const response = await fetch(chatCompletionsUrl(inference.baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${inference.apiKey}`,
    },
    body: JSON.stringify({
      model: inference.model,
      temperature: inference.temperature,
      max_tokens: inference.maxTokens,
      messages: [
        {
          role: "user",
          content: `${request.prompt}\n\nDocument text:\n${documentText}`,
        },
      ],
    }),
  });

  const rawBody = await response.text();
  if (!response.ok) {
    let errorMsg = `Inference endpoint error (${response.status})`;
    try {
      const parsed = JSON.parse(rawBody) as { error?: { message?: string } | string };
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        errorMsg = parsed.error;
      } else if (parsed?.error && typeof parsed.error === "object" && parsed.error.message) {
        errorMsg = parsed.error.message;
      }
    } catch {
      // Keep the status-based message.
    }
    throw new Error(publicErrorMessage(errorMsg));
  }

  let data: { choices?: Array<{ message?: { content?: unknown } }> };
  try {
    data = JSON.parse(rawBody) as { choices?: Array<{ message?: { content?: unknown } }> };
  } catch {
    throw new Error("Inference endpoint returned a non-JSON response");
  }

  const text = messageText(data?.choices?.[0]?.message?.content);
  return parseJsonResponse(text);
}

export const extractFromPdf: Extractor = async (request) => {
  requireInferenceConfig(request.inference);

  let lastError: unknown;
  for (let attempt = 0; attempt <= PROVIDER_RETRIES; attempt++) {
    try {
      return await withTimeout(extractOnce(request), "Inference request");
    } catch (error) {
      lastError = error;
      if (attempt < PROVIDER_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  throw new Error(publicErrorMessage(lastError, "Inference request failed"));
};
