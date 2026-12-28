const SECRET_PATTERNS = [
  /sk-ant-[a-zA-Z0-9_-]+/g,
  /sk-proj-[a-zA-Z0-9_-]+/g,
  /sk-[a-zA-Z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /Bearer\s+[A-Za-z0-9._\-]+/gi,
  /key=[^&\s]+/gi,
];

export function redactSecrets(value: string): string {
  let output = value;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, "[redacted]");
  }
  return output;
}

export function publicErrorMessage(error: unknown, fallback = "Processing failed"): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : fallback;
  const redacted = redactSecrets(raw).trim();
  return redacted || fallback;
}
