import type { ApiProvider, GeminiModel, JobNotification } from "@shared/schema";
import { PROVIDER_RETRIES, PROVIDER_TIMEOUT_MS } from "./limits";
import { parseJsonResponse } from "./parse";
import { publicErrorMessage } from "./redact";

export interface ExtractRequest {
  base64Pdf: string;
  prompt: string;
  apiKey: string;
  provider: ApiProvider;
  geminiModel?: GeminiModel;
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

async function extractWithAnthropic(
  base64Pdf: string,
  prompt: string,
  apiKey: string,
): Promise<JobNotification[]> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey });

  const response = await client.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 8192,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "document",
            source: {
              type: "base64",
              media_type: "application/pdf",
              data: base64Pdf,
            },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  });

  const text = response.content[0]?.type === "text" ? response.content[0].text : "";
  return parseJsonResponse(text);
}

async function extractWithGemini(
  base64Pdf: string,
  prompt: string,
  apiKey: string,
  geminiModel?: GeminiModel,
): Promise<JobNotification[]> {
  const modelName = geminiModel || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              inline_data: {
                mime_type: "application/pdf",
                data: base64Pdf,
              },
            },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        maxOutputTokens: 8192,
        temperature: 0.1,
      },
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    let errorMsg = `Gemini API error (${response.status})`;
    try {
      const parsed = JSON.parse(errorBody);
      errorMsg = parsed?.error?.message || errorMsg;
    } catch {
      // Keep the status-based message.
    }
    throw new Error(publicErrorMessage(errorMsg));
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";

  if (!text) {
    const finishReason = data?.candidates?.[0]?.finishReason;
    if (finishReason === "SAFETY") {
      throw new Error("Gemini blocked the request due to safety filters. Try a different model.");
    }
    return [];
  }

  return parseJsonResponse(text);
}

async function extractWithOpenAI(
  base64Pdf: string,
  prompt: string,
  apiKey: string,
): Promise<JobNotification[]> {
  const { default: OpenAI } = await import("openai");
  const client = new OpenAI({ apiKey });

  const pdfBuffer = Buffer.from(base64Pdf, "base64");
  const blob = new Blob([pdfBuffer], { type: "application/pdf" });
  const file = await client.files.create({
    file: new File([blob], "page.pdf", { type: "application/pdf" }),
    purpose: "assistants",
  });

  try {
    const response = await client.responses.create({
      model: "gpt-4o",
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_file",
              file_id: file.id,
            },
            { type: "input_text", text: prompt },
          ],
        },
      ],
    });
    const output = response.output[0];
    const text =
      output && "content" in output && Array.isArray(output.content)
        ? ((output.content[0] as { text?: string } | undefined)?.text ?? "")
        : "";
    return parseJsonResponse(text);
  } finally {
    await client.files.delete(file.id).catch(() => {});
  }
}

async function extractOnce(request: ExtractRequest): Promise<JobNotification[]> {
  switch (request.provider) {
    case "anthropic":
      return extractWithAnthropic(request.base64Pdf, request.prompt, request.apiKey);
    case "google":
      return extractWithGemini(
        request.base64Pdf,
        request.prompt,
        request.apiKey,
        request.geminiModel,
      );
    case "openai":
      return extractWithOpenAI(request.base64Pdf, request.prompt, request.apiKey);
    default: {
      const exhaustive: never = request.provider;
      throw new Error(`Unsupported provider: ${exhaustive}`);
    }
  }
}

export const extractFromPdf: Extractor = async (request) => {
  let lastError: unknown;
  for (let attempt = 0; attempt <= PROVIDER_RETRIES; attempt++) {
    try {
      return await withTimeout(extractOnce(request), "Provider request");
    } catch (error) {
      lastError = error;
      if (attempt < PROVIDER_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  throw new Error(publicErrorMessage(lastError, "Provider request failed"));
};
