import type { InferenceConfig } from "@shared/schema";
import {
  DEFAULT_MAX_TOKENS,
  DEFAULT_TEMPERATURE,
  processRequestSchema,
} from "@shared/schema";

export function requireInferenceConfig(input: Partial<InferenceConfig> | undefined): InferenceConfig {
  const parsed = processRequestSchema.safeParse({
    baseUrl: input?.baseUrl ?? "",
    apiKey: input?.apiKey ?? "",
    model: input?.model ?? "",
    temperature: input?.temperature ?? DEFAULT_TEMPERATURE,
    maxTokens: input?.maxTokens ?? DEFAULT_MAX_TOKENS,
  });
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(first?.message || "Inference endpoint, API key, and model are required");
  }
  return {
    baseUrl: parsed.data.baseUrl,
    apiKey: parsed.data.apiKey,
    model: parsed.data.model,
    temperature: parsed.data.temperature,
    maxTokens: parsed.data.maxTokens,
  };
}

export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.toLowerCase().endsWith("/chat/completions")) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}
