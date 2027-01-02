import type { InferenceConfig, JobNotification } from "@shared/schema";
import { postInference, requireInferenceConfig } from "./inference";
import { PROVIDER_RETRIES, PROVIDER_TIMEOUT_MS } from "./limits";
import { parseJsonResponse } from "./parse";
import { extractPdfText } from "./pdf";
import { publicErrorMessage } from "./redact";

export interface ExtractRequest {
  base64Pdf: string;
  prompt: string;
  inference: InferenceConfig;
  pageNumbers?: number[];
}

export type Extractor = (request: ExtractRequest) => Promise<JobNotification[]>;

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, label: string): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`${label} timed out`));
        }, PROVIDER_TIMEOUT_MS);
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

async function extractOnce(request: ExtractRequest, signal: AbortSignal): Promise<JobNotification[]> {
  const inference = requireInferenceConfig(request.inference);
  const pdfBuffer = Buffer.from(request.base64Pdf, "base64");
  const documentText = await extractPdfText(pdfBuffer, request.pageNumbers);
  if (!documentText.replace(/--- Page \d+ ---/g, "").trim()) {
    throw new Error("Could not read text from this PDF batch. Try a text-based Employment News PDF.");
  }

  const response = await postInference(inference.baseUrl, {
    apiKey: inference.apiKey,
    timeoutMs: PROVIDER_TIMEOUT_MS,
    signal,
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
  if (!response.ok || response.status === 204 || response.status === 205 || response.status === 304) {
    throw new Error(`Inference endpoint error (${response.status})`);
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
      return await withTimeout((signal) => extractOnce(request, signal), "Inference request");
    } catch (error) {
      lastError = error;
      if (attempt < PROVIDER_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  throw new Error(publicErrorMessage(lastError, "Inference request failed"));
};
