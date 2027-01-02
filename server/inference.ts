import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { LookupFunction, Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import type { InferenceConfig } from "@shared/schema";
import {
  DEFAULT_MAX_TOKENS,
  DEFAULT_TEMPERATURE,
  processRequestSchema,
} from "@shared/schema";
import { PROVIDER_TIMEOUT_MS } from "./limits";

const BLOCKED_HOSTS = new Set(["metadata.google.internal", "metadata"]);
const MAX_REDIRECTS = 3;
const CONNECT_TIMEOUT_MS = 10_000;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export interface SafeTarget {
  url: string;
  hostname: string;
  addresses: Array<{ address: string; family: 4 | 6 }>;
  allowLoopback: boolean;
}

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

function hexPairToIpv4(high: string, low: string): string {
  const hi = Number.parseInt(high, 16);
  const lo = Number.parseInt(low, 16);
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

export function unwrapMappedIpv4(address: string): string | null {
  const lower = address.toLowerCase().replace(/^\[|\]$/g, "");
  const dotted = lower.match(/^(?:(?:0:){5}|::)ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted && isIP(dotted[1]) === 4) return dotted[1];

  const hex = lower.match(/^(?:(?:0:){5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) return hexPairToIpv4(hex[1], hex[2]);
  return null;
}

function canonicalAddress(address: string): string {
  return unwrapMappedIpv4(address) ?? address.toLowerCase().replace(/^\[|\]$/g, "");
}

export function isLoopbackAddress(address: string): boolean {
  const value = canonicalAddress(address);
  if (value === "::1") return true;
  const octets = ipv4Octets(value);
  return Boolean(octets && octets[0] === 127);
}

export function isBlockedAddress(address: string, allowLoopback: boolean): boolean {
  if (isLoopbackAddress(address)) return !allowLoopback;

  const value = canonicalAddress(address);
  const octets = ipv4Octets(value);
  if (octets) {
    const [a, b] = octets;
    if (a === 0 || a === 10) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (value === "::") return true;
  if (value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd")) return true;
  if (value.startsWith("ff")) return true;
  return false;
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || isLoopbackAddress(host);
}

export function userEnteredLoopbackUrl(baseUrl: string): boolean {
  return isLoopbackHostname(hostnameOf(new URL(chatCompletionsUrl(baseUrl))));
}

export function shouldSendInferenceAuth(
  original: { protocol: string; hostname: string },
  next: { protocol: string; hostname: string },
): boolean {
  const sameHost =
    original.hostname.replace(/^\[|\]$/g, "").toLowerCase() ===
    next.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!sameHost) return false;
  if (original.protocol === "https:" && next.protocol === "http:") return false;
  return true;
}

export function isHttpsDowngrade(originalProtocol: string, nextProtocol: string): boolean {
  return originalProtocol === "https:" && nextProtocol === "http:";
}

async function resolveHostAddresses(host: string): Promise<Array<{ address: string; family: 4 | 6 }>> {
  if (isIP(host)) {
    return [{ address: host, family: isIP(host) as 4 | 6 }];
  }
  const entries = await dnsLookup(host, { all: true });
  return entries.map((entry) => ({
    address: entry.address,
    family: (entry.family === 6 ? 6 : 4) as 4 | 6,
  }));
}

export async function resolveSafeTarget(
  requestUrl: string,
  allowLoopback: boolean,
): Promise<SafeTarget> {
  const url = new URL(requestUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Base URL must use http or https");
  }
  if (url.username || url.password) {
    throw new Error("Base URL must not include credentials");
  }

  const host = hostnameOf(url);
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".internal")) {
    throw new Error("Base URL host is not allowed");
  }

  const addresses = await resolveHostAddresses(host);
  if (addresses.length === 0 || addresses.some((entry) => isBlockedAddress(entry.address, allowLoopback))) {
    throw new Error("Base URL resolves to a blocked address");
  }

  return {
    url: url.toString(),
    hostname: host,
    addresses,
    allowLoopback,
  };
}

export async function assertSafeRequestUrl(
  requestUrl: string,
  allowLoopback = true,
): Promise<string> {
  const target = await resolveSafeTarget(requestUrl, allowLoopback);
  return target.url;
}

export async function assertSafeInferenceUrl(baseUrl: string): Promise<string> {
  return assertSafeRequestUrl(chatCompletionsUrl(baseUrl), userEnteredLoopbackUrl(baseUrl));
}

function redirectTarget(currentUrl: string, location: string | null): string {
  if (!location) {
    throw new Error("Inference endpoint redirected without a Location header");
  }
  return new URL(location, currentUrl).toString();
}

function pinnedLookup(address: string, family: 4 | 6): LookupFunction {
  return (_hostname, options, callback) => {
    if (typeof options === "object" && options?.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

function headersFromIncoming(headers: http.IncomingHttpHeaders): Headers {
  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") responseHeaders.set(key, value);
    else if (Array.isArray(value)) responseHeaders.set(key, value.join(", "));
  }
  return responseHeaders;
}

function responseFromIncoming(status: number, headers: Headers, body: Buffer): Response {
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    throw new Error("Inference endpoint returned an invalid status");
  }
  if (NULL_BODY_STATUSES.has(status)) {
    return new Response(null, { status, headers });
  }
  return new Response(body, { status, headers });
}

function socketSetupComplete(socket: Socket, httpsRequest: boolean): boolean {
  if (httpsRequest) {
    const tlsSocket = socket as TLSSocket & { secureConnecting?: boolean };
    return !socket.connecting && tlsSocket.secureConnecting === false;
  }
  return !socket.connecting;
}

function requestPinnedAddress(
  target: SafeTarget,
  pinned: { address: string; family: 4 | 6 },
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  signal?: AbortSignal,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
): Promise<Response> {
  const url = new URL(target.url);
  const transport = url.protocol === "https:" ? https : http;
  const requestOptions: https.RequestOptions = {
    protocol: url.protocol,
    hostname: target.hostname,
    port: url.port || (url.protocol === "https:" ? 443 : 80),
    path: `${url.pathname}${url.search}`,
    method: "POST",
    headers: {
      ...headers,
      "Content-Length": Buffer.byteLength(body),
    },
    lookup: pinnedLookup(pinned.address, pinned.family),
  };
  if (!isIP(target.hostname)) {
    requestOptions.servername = target.hostname;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let connectTimer: NodeJS.Timeout | undefined;
    let requestTimer: NodeJS.Timeout | undefined;
    const req = transport.request(requestOptions);

    const clearConnectTimer = () => {
      if (!connectTimer) return;
      clearTimeout(connectTimer);
      connectTimer = undefined;
    };

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearConnectTimer();
      if (requestTimer) clearTimeout(requestTimer);
      signal?.removeEventListener("abort", onAbort);
      action();
    };

    const fail = (error: Error) => {
      finish(() => {
        req.destroy();
        reject(error);
      });
    };

    const onAbort = () => fail(new Error("Inference request timed out"));

    if (signal?.aborted) {
      fail(new Error("Inference request timed out"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    connectTimer = setTimeout(() => {
      fail(new Error("Inference request timed out"));
    }, Math.min(connectTimeoutMs, timeoutMs));

    requestTimer = setTimeout(() => {
      fail(new Error("Inference request timed out"));
    }, timeoutMs);

    const httpsRequest = url.protocol === "https:";
    req.on("socket", (socket) => {
      const onConnected = () => clearConnectTimer();
      if (socketSetupComplete(socket, httpsRequest)) {
        onConnected();
        return;
      }
      socket.once(httpsRequest ? "secureConnect" : "connect", onConnected);
    });

    req.on("response", (res) => {
      clearConnectTimer();

      const remote = res.socket.remoteAddress;
      if (!remote || isBlockedAddress(remote, target.allowLoopback)) {
        res.resume();
        fail(new Error("Base URL resolves to a blocked address"));
        return;
      }

      const chunks: Buffer[] = [];
      const onDrop = () => fail(new Error("Inference endpoint closed the connection"));
      res.on("data", (chunk) => chunks.push(chunk as Buffer));
      res.on("aborted", onDrop);
      res.on("error", onDrop);
      res.on("close", () => {
        if (!res.complete) onDrop();
      });
      res.on("end", () => {
        try {
          const response = responseFromIncoming(
            res.statusCode ?? 502,
            headersFromIncoming(res.headers),
            Buffer.concat(chunks),
          );
          finish(() => resolve(response));
        } catch (error) {
          fail(error instanceof Error ? error : new Error("Inference endpoint returned an invalid status"));
        }
      });
    });
    req.on("timeout", () => fail(new Error("Inference request timed out")));
    req.on("error", (error) => fail(error));
    req.setTimeout(timeoutMs);
    req.write(body);
    req.end();
  });
}

async function requestPinned(
  target: SafeTarget,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  signal?: AbortSignal,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (const pinned of target.addresses) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal?.aborted) {
      throw new Error("Inference request timed out");
    }
    try {
      return await requestPinnedAddress(
        target,
        pinned,
        headers,
        body,
        remaining,
        signal,
        connectTimeoutMs,
      );
    } catch (error) {
      lastError = error;
      if (error instanceof Error && /blocked address/.test(error.message)) {
        throw error;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Inference request failed");
}

export async function postInference(
  baseUrl: string,
  init: {
    apiKey: string;
    body: string;
    timeoutMs?: number;
    connectTimeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<Response> {
  const allowLoopback = userEnteredLoopbackUrl(baseUrl);
  let currentUrl = chatCompletionsUrl(baseUrl);
  const original = new URL(currentUrl);
  const timeoutMs = init.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || init.signal?.aborted) {
      throw new Error("Inference request timed out");
    }

    const current = new URL(currentUrl);
    if (isHttpsDowngrade(original.protocol, current.protocol)) {
      throw new Error("Inference endpoint redirected from HTTPS to HTTP");
    }

    const target = await resolveSafeTarget(currentUrl, allowLoopback);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (
      shouldSendInferenceAuth(
        { protocol: original.protocol, hostname: hostnameOf(original) },
        { protocol: current.protocol, hostname: target.hostname },
      )
    ) {
      headers.Authorization = `Bearer ${init.apiKey}`;
    }

    const response = await requestPinned(
      target,
      headers,
      init.body,
      remaining,
      init.signal,
      init.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
    );
    if (response.status < 300 || response.status >= 400) {
      return response;
    }

    if (hop === MAX_REDIRECTS) {
      throw new Error("Inference endpoint redirected too many times");
    }

    currentUrl = redirectTarget(currentUrl, response.headers.get("location"));
  }

  throw new Error("Inference endpoint redirected too many times");
}
