import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { InferenceConfig } from "@shared/schema";
import {
  DEFAULT_MAX_TOKENS,
  DEFAULT_TEMPERATURE,
  processRequestSchema,
} from "@shared/schema";

const BLOCKED_HOSTS = new Set(["metadata.google.internal", "metadata"]);
const MAX_REDIRECTS = 3;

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
  const url = new URL(baseUrl.trim());
  const path = url.pathname.replace(/\/+$/, "") || "";
  if (!path.toLowerCase().endsWith("/chat/completions")) {
    url.pathname = `${path}/chat/completions`;
  } else {
    url.pathname = path;
  }
  return url.toString();
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function mappedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  if (!lower.startsWith("::ffff:")) return null;
  const rest = lower.slice("::ffff:".length);
  return isIP(rest) === 4 ? rest : null;
}

function isLoopbackAddress(address: string): boolean {
  const mapped = mappedIpv4(address);
  const value = (mapped ?? address).toLowerCase();
  if (value === "::1") return true;
  const octets = ipv4Octets(value);
  return Boolean(octets && octets[0] === 127);
}

function isBlockedAddress(address: string): boolean {
  if (isLoopbackAddress(address)) return false;

  const mapped = mappedIpv4(address);
  const value = (mapped ?? address).toLowerCase();
  const octets = ipv4Octets(value);
  if (octets) {
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (value === "::" || value === "::1") return value !== "::1";
  if (value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd")) return true;
  if (value.startsWith("ff")) return true;
  return false;
}

export async function assertSafeRequestUrl(requestUrl: string): Promise<string> {
  const url = new URL(requestUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Base URL must use http or https");
  }
  if (url.username || url.password) {
    throw new Error("Base URL must not include credentials");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".internal")) {
    throw new Error("Base URL host is not allowed");
  }

  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true })).map((entry) => entry.address);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
    throw new Error("Base URL resolves to a blocked address");
  }

  return url.toString();
}

export async function assertSafeInferenceUrl(baseUrl: string): Promise<string> {
  return assertSafeRequestUrl(chatCompletionsUrl(baseUrl));
}

function redirectTarget(currentUrl: string, location: string | null): string {
  if (!location) {
    throw new Error("Inference endpoint redirected without a Location header");
  }
  return new URL(location, currentUrl).toString();
}

export async function postInference(
  baseUrl: string,
  init: { apiKey: string; body: string },
): Promise<Response> {
  let currentUrl = await assertSafeInferenceUrl(baseUrl);
  const original = new URL(currentUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const current = new URL(currentUrl);
    const sameOrigin =
      current.protocol === original.protocol &&
      current.hostname === original.hostname &&
      current.port === original.port;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (sameOrigin) {
      headers.Authorization = `Bearer ${init.apiKey}`;
    }

    const response = await fetch(currentUrl, {
      method: "POST",
      redirect: "manual",
      headers,
      body: init.body,
    });

    if (response.status < 300 || response.status >= 400) {
      return response;
    }

    if (hop === MAX_REDIRECTS) {
      throw new Error("Inference endpoint redirected too many times");
    }

    currentUrl = await assertSafeRequestUrl(redirectTarget(currentUrl, response.headers.get("location")));
  }

  throw new Error("Inference endpoint redirected too many times");
}
