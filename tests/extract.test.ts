import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { extractFromPdf } from "../server/extract";
import {
  assertSafeInferenceUrl,
  assertSafeRequestUrl,
  chatCompletionsUrl,
  requireInferenceConfig,
  postInference,
  resolveSafeTarget,
  shouldSendInferenceAuth,
  unwrapMappedIpv4,
  userEnteredLoopbackUrl,
} from "../server/inference";
import { makePdf } from "./helpers";

describe("inference config", () => {
  it("fails closed when endpoint, key, or model is missing", () => {
    assert.throws(() => requireInferenceConfig({ apiKey: "k", model: "m" }), /Base URL/);
    assert.throws(
      () => requireInferenceConfig({ baseUrl: "http://127.0.0.1:9/v1", model: "m" }),
      /API key/,
    );
    assert.throws(
      () => requireInferenceConfig({ baseUrl: "http://127.0.0.1:9/v1", apiKey: "secret-key" }),
      /Model/,
    );
  });

  it("builds a chat completions URL from a base URL", () => {
    assert.equal(chatCompletionsUrl("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1/chat/completions");
    assert.equal(
      chatCompletionsUrl("http://127.0.0.1:8080/v1/chat/completions"),
      "http://127.0.0.1:8080/v1/chat/completions",
    );
    assert.equal(
      chatCompletionsUrl("https://example.com/v1?api-version=2024-10-21"),
      "https://example.com/v1/chat/completions?api-version=2024-10-21",
    );
  });

  it("allows localhost and public hosts, and rejects private or metadata addresses", async () => {
    await assert.doesNotReject(() => assertSafeInferenceUrl("http://127.0.0.1:8080/v1"));
    await assert.doesNotReject(() => assertSafeInferenceUrl("http://localhost:8080/v1"));
    await assert.doesNotReject(() => assertSafeInferenceUrl("https://example.com/v1"));
    await assert.rejects(
      () => assertSafeInferenceUrl("http://169.254.169.254/latest"),
      /blocked address/,
    );
    await assert.rejects(() => assertSafeInferenceUrl("http://10.0.0.8/v1"), /blocked address/);
    await assert.rejects(() => assertSafeInferenceUrl("http://192.168.1.20/v1"), /blocked address/);
    await assert.rejects(
      () => assertSafeInferenceUrl("http://metadata.google.internal/"),
      /not allowed/,
    );
  });

  it("unwraps dotted and hex IPv4-mapped IPv6 addresses", () => {
    assert.equal(unwrapMappedIpv4("::ffff:169.254.169.254"), "169.254.169.254");
    assert.equal(unwrapMappedIpv4("::ffff:a9fe:a9fe"), "169.254.169.254");
    assert.equal(unwrapMappedIpv4("0:0:0:0:0:ffff:a9fe:a9fe"), "169.254.169.254");
  });

  it("rejects mapped metadata addresses and public-to-loopback hops", async () => {
    await assert.rejects(
      () => assertSafeInferenceUrl("http://[::ffff:a9fe:a9fe]/latest"),
      /blocked address/,
    );
    await assert.rejects(
      () => assertSafeRequestUrl("http://127.0.0.1:8080/v1/chat/completions", false),
      /blocked address/,
    );
    await assert.doesNotReject(() =>
      assertSafeRequestUrl("http://127.0.0.1:8080/v1/chat/completions", true),
    );
  });

  it("keeps the API key on a same-host redirect and drops it for a different host", () => {
    assert.equal(
      shouldSendInferenceAuth(
        { protocol: "http:", hostname: "api.example.com" },
        { protocol: "https:", hostname: "api.example.com" },
      ),
      true,
    );
    assert.equal(
      shouldSendInferenceAuth(
        { protocol: "https:", hostname: "api.example.com" },
        { protocol: "http:", hostname: "api.example.com" },
      ),
      false,
    );
    assert.equal(
      shouldSendInferenceAuth(
        { protocol: "https:", hostname: "api.example.com" },
        { protocol: "https:", hostname: "other.example.com" },
      ),
      false,
    );
  });

  it("allows loopback only when the entered URL is loopback", () => {
    assert.equal(userEnteredLoopbackUrl("http://127.0.0.1:8080/v1"), true);
    assert.equal(userEnteredLoopbackUrl("http://localhost:8080/v1"), true);
    assert.equal(userEnteredLoopbackUrl("https://example.com/v1"), false);
  });

  it("pins the checked address for a literal loopback host", async () => {
    const target = await resolveSafeTarget("http://127.0.0.1:8080/v1/chat/completions", true);
    assert.deepEqual(target.addresses, [{ address: "127.0.0.1", family: 4 }]);
  });
});

describe("extractFromPdf", () => {
  let server: Server;
  let endpoint: string;
  let lastBody: Record<string, unknown> | null = null;
  let lastAuth = "";

  before(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk as Buffer));
      req.on("end", () => {
        lastAuth = String(req.headers.authorization || "");
        lastBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '[{"organization_name":"UPSC","post_name":"Officer"}]',
                },
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address() as AddressInfo;
    endpoint = `http://127.0.0.1:${address.port}/v1`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("posts temperature and max_tokens to the user endpoint", async () => {
    const pdf = await makePdf(1, "UPSC recruitment Officer");
    const jobs = await extractFromPdf({
      base64Pdf: pdf.toString("base64"),
      prompt: "Extract jobs",
      inference: {
        baseUrl: endpoint,
        apiKey: "session-secret-key",
        model: "local-model",
        temperature: 0.2,
        maxTokens: 2048,
      },
    });

    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]?.organizationName, "UPSC");
    assert.equal(lastAuth, "Bearer session-secret-key");
    assert.equal(lastBody?.model, "local-model");
    assert.equal(lastBody?.temperature, 0.2);
    assert.equal(lastBody?.max_tokens, 2048);
    const messages = lastBody?.messages as Array<{ content: string }>;
    assert.match(messages[0]?.content ?? "", /UPSC recruitment Officer/);
  });

  it("does not echo an upstream error body", async () => {
    const failing = createServer((_req, res) => {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: { message: "secret-upstream-detail" } }));
    });
    await new Promise<void>((resolve) => failing.listen(0, "127.0.0.1", () => resolve()));
    const address = failing.address() as AddressInfo;
    try {
      const pdf = await makePdf(1, "UPSC recruitment Officer");
      await assert.rejects(
        () =>
          extractFromPdf({
            base64Pdf: pdf.toString("base64"),
            prompt: "Extract jobs",
            inference: {
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
              apiKey: "session-secret-key",
              model: "local-model",
              temperature: 0.2,
              maxTokens: 2048,
            },
          }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /Inference endpoint error \(401\)/);
          assert.doesNotMatch(error.message, /secret-upstream-detail/);
          return true;
        },
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        failing.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("revalidates redirects and rejects a hop to a metadata address", async () => {
    const redirector = createServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader("Location", "http://169.254.169.254/latest/meta-data");
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, "127.0.0.1", () => resolve()));
    const address = redirector.address() as AddressInfo;
    try {
      const pdf = await makePdf(1, "UPSC recruitment Officer");
      await assert.rejects(
        () =>
          extractFromPdf({
            base64Pdf: pdf.toString("base64"),
            prompt: "Extract jobs",
            inference: {
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
              apiKey: "session-secret-key",
              model: "local-model",
              temperature: 0.2,
              maxTokens: 2048,
            },
          }),
        /blocked address/,
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        redirector.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("fails a mixed batch when any page has no extractable text", async () => {
    const pdf = await makePdf(2, "UPSC recruitment Officer", [2]);
    await assert.rejects(
      () =>
        extractFromPdf({
          base64Pdf: pdf.toString("base64"),
          prompt: "Extract jobs",
          inference: {
            baseUrl: endpoint,
            apiKey: "session-secret-key",
            model: "local-model",
            temperature: 0.2,
            maxTokens: 2048,
          },
        }),
      /Could not read text from page 2/,
    );
  });

  it("names the original document page when a batch page has no text", async () => {
    const pdf = await makePdf(1, "UPSC recruitment Officer", [1]);
    await assert.rejects(
      () =>
        extractFromPdf({
          base64Pdf: pdf.toString("base64"),
          prompt: "Extract jobs",
          pageNumbers: [4],
          inference: {
            baseUrl: endpoint,
            apiKey: "session-secret-key",
            model: "local-model",
            temperature: 0.2,
            maxTokens: 2048,
          },
        }),
      /Could not read text from page 4/,
    );
  });

  it("keeps Authorization on a same-host redirect", async () => {
    let redirectedAuth = "";
    const target = createServer((req, res) => {
      redirectedAuth = String(req.headers.authorization || "");
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '[{"organization_name":"UPSC","post_name":"Officer"}]' } }],
        }),
      );
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", () => resolve()));
    const targetPort = (target.address() as AddressInfo).port;

    const redirector = createServer((_req, res) => {
      res.statusCode = 307;
      res.setHeader("Location", `http://127.0.0.1:${targetPort}/v1/chat/completions`);
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, "127.0.0.1", () => resolve()));
    const redirectPort = (redirector.address() as AddressInfo).port;

    try {
      const pdf = await makePdf(1, "UPSC recruitment Officer");
      const jobs = await extractFromPdf({
        base64Pdf: pdf.toString("base64"),
        prompt: "Extract jobs",
        inference: {
          baseUrl: `http://127.0.0.1:${redirectPort}/v1`,
          apiKey: "session-secret-key",
          model: "local-model",
          temperature: 0.2,
          maxTokens: 2048,
        },
      });
      assert.equal(jobs.length, 1);
      assert.equal(redirectedAuth, "Bearer session-secret-key");
    } finally {
      await new Promise<void>((resolve, reject) => {
        redirector.close((err) => (err ? reject(err) : resolve()));
      });
      await new Promise<void>((resolve, reject) => {
        target.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("does not send the API key to a different redirect host", async () => {
    let redirectedAuth = "unset";
    const target = createServer((req, res) => {
      redirectedAuth = String(req.headers.authorization || "");
      res.statusCode = 401;
      res.end(JSON.stringify({ error: { message: "missing key" } }));
    });
    await new Promise<void>((resolve) => target.listen(0, () => resolve()));
    const targetPort = (target.address() as AddressInfo).port;

    const redirector = createServer((_req, res) => {
      res.statusCode = 307;
      res.setHeader("Location", `http://localhost:${targetPort}/v1/chat/completions`);
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, "127.0.0.1", () => resolve()));
    const redirectPort = (redirector.address() as AddressInfo).port;

    try {
      const pdf = await makePdf(1, "UPSC recruitment Officer");
      await assert.rejects(
        () =>
          extractFromPdf({
            base64Pdf: pdf.toString("base64"),
            prompt: "Extract jobs",
            inference: {
              baseUrl: `http://127.0.0.1:${redirectPort}/v1`,
              apiKey: "session-secret-key",
              model: "local-model",
              temperature: 0.2,
              maxTokens: 2048,
            },
          }),
        /Inference endpoint error \(401\)/,
      );
      assert.equal(redirectedAuth, "");
    } finally {
      await new Promise<void>((resolve, reject) => {
        redirector.close((err) => (err ? reject(err) : resolve()));
      });
      await new Promise<void>((resolve, reject) => {
        target.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("keeps Authorization on a same-host http to https redirect", async () => {
    const certDir = mkdtempSync(join(tmpdir(), "parser-tls-"));
    const keyPath = join(certDir, "key.pem");
    const certPath = join(certDir, "cert.pem");
    execFileSync("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
    ]);

    let redirectedAuth = "";
    const httpsServer = createHttpsServer(
      { key: readFileSync(keyPath), cert: readFileSync(certPath) },
      (req, res) => {
        redirectedAuth = String(req.headers.authorization || "");
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '[{"organization_name":"UPSC","post_name":"Officer"}]' } }],
          }),
        );
      },
    );
    await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()));
    const httpsPort = (httpsServer.address() as AddressInfo).port;

    const redirector = createServer((_req, res) => {
      res.statusCode = 307;
      res.setHeader("Location", `https://127.0.0.1:${httpsPort}/v1/chat/completions`);
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, "127.0.0.1", () => resolve()));
    const redirectPort = (redirector.address() as AddressInfo).port;

    const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    try {
      const pdf = await makePdf(1, "UPSC recruitment Officer");
      const jobs = await extractFromPdf({
        base64Pdf: pdf.toString("base64"),
        prompt: "Extract jobs",
        inference: {
          baseUrl: `http://127.0.0.1:${redirectPort}/v1`,
          apiKey: "session-secret-key",
          model: "local-model",
          temperature: 0.2,
          maxTokens: 2048,
        },
      });
      assert.equal(jobs.length, 1);
      assert.equal(redirectedAuth, "Bearer session-secret-key");
    } finally {
      if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
      await new Promise<void>((resolve, reject) => {
        redirector.close((err) => (err ? reject(err) : resolve()));
      });
      await new Promise<void>((resolve, reject) => {
        httpsServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("fails a 204 response without crashing", async () => {
    const empty = createServer((_req, res) => {
      res.statusCode = 204;
      res.end();
    });
    await new Promise<void>((resolve) => empty.listen(0, "127.0.0.1", () => resolve()));
    const address = empty.address() as AddressInfo;
    try {
      const pdf = await makePdf(1, "UPSC recruitment Officer");
      await assert.rejects(
        () =>
          extractFromPdf({
            base64Pdf: pdf.toString("base64"),
            prompt: "Extract jobs",
            inference: {
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
              apiKey: "session-secret-key",
              model: "local-model",
              temperature: 0.2,
              maxTokens: 2048,
            },
          }),
        /Inference endpoint error \(204\)/,
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        empty.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("accepts a delayed header response after the connect timeout", async () => {
    const delayed = createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"choices":[{"message":{"content":"[]"}}]}');
      }, 400);
    });
    await new Promise<void>((resolve) => delayed.listen(0, "127.0.0.1", () => resolve()));
    const address = delayed.address() as AddressInfo;
    try {
      const response = await postInference(`http://127.0.0.1:${address.port}/v1`, {
        apiKey: "session-secret-key",
        body: "{}",
        timeoutMs: 2000,
        connectTimeoutMs: 150,
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /choices/);
    } finally {
      delayed.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        delayed.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("times out a stalled connection setup and does not wait for the request timeout", async () => {
    const held: Array<{ destroy: () => void }> = [];
    const stalledSetup = createTcpServer((socket) => {
      held.push(socket);
    });
    await new Promise<void>((resolve) => stalledSetup.listen(0, "127.0.0.1", () => resolve()));
    const address = stalledSetup.address() as AddressInfo;
    const started = Date.now();
    try {
      await assert.rejects(
        () =>
          postInference(`https://127.0.0.1:${address.port}/v1`, {
            apiKey: "session-secret-key",
            body: "{}",
            timeoutMs: 2000,
            connectTimeoutMs: 200,
          }),
        /timed out/,
      );
      assert.ok(Date.now() - started < 1200);
    } finally {
      for (const socket of held) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        stalledSetup.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("times out a stalled inference socket and closes it", async () => {
    let closed = false;
    const stalled = createServer((req) => {
      req.on("close", () => {
        closed = true;
      });
    });
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", () => resolve()));
    const address = stalled.address() as AddressInfo;
    try {
      await assert.rejects(
        () =>
          postInference(`http://127.0.0.1:${address.port}/v1`, {
            apiKey: "session-secret-key",
            body: "{}",
            timeoutMs: 250,
          }),
        /timed out/,
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(closed, true);
    } finally {
      await new Promise<void>((resolve, reject) => {
        stalled.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("fails immediately when the upstream response is aborted", async () => {
    const dropping = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"choices":[');
      res.destroy();
    });
    await new Promise<void>((resolve) => dropping.listen(0, "127.0.0.1", () => resolve()));
    const address = dropping.address() as AddressInfo;
    try {
      await assert.rejects(
        () =>
          postInference(`http://127.0.0.1:${address.port}/v1`, {
            apiKey: "session-secret-key",
            body: "{}",
            timeoutMs: 2000,
          }),
        /closed the connection|socket hang up|timed out/,
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        dropping.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it("does not follow an HTTPS redirect to HTTP or send the API key", async () => {
    const certDir = mkdtempSync(join(tmpdir(), "parser-downgrade-"));
    const keyPath = join(certDir, "key.pem");
    const certPath = join(certDir, "cert.pem");
    execFileSync("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
    ]);

    let httpAuth = "unset";
    let httpBody = "";
    const httpTarget = createServer((req, res) => {
      httpAuth = String(req.headers.authorization || "");
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk as Buffer));
      req.on("end", () => {
        httpBody = Buffer.concat(chunks).toString("utf8");
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => httpTarget.listen(0, "127.0.0.1", () => resolve()));
    const httpPort = (httpTarget.address() as AddressInfo).port;

    const httpsRedirector = createHttpsServer(
      { key: readFileSync(keyPath), cert: readFileSync(certPath) },
      (_req, res) => {
        res.statusCode = 307;
        res.setHeader("Location", `http://127.0.0.1:${httpPort}/v1/chat/completions`);
        res.end();
      },
    );
    await new Promise<void>((resolve) => httpsRedirector.listen(0, "127.0.0.1", () => resolve()));
    const httpsPort = (httpsRedirector.address() as AddressInfo).port;

    const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    try {
      await assert.rejects(
        () =>
          postInference(`https://127.0.0.1:${httpsPort}/v1`, {
            apiKey: "session-secret-key",
            body: '{"secret":"document-text"}',
            timeoutMs: 2000,
          }),
        /HTTPS to HTTP/,
      );
      assert.equal(httpAuth, "unset");
      assert.equal(httpBody, "");
    } finally {
      if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
      await new Promise<void>((resolve, reject) => {
        httpsRedirector.close((err) => (err ? reject(err) : resolve()));
      });
      await new Promise<void>((resolve, reject) => {
        httpTarget.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
