import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { extractFromPdf } from "../server/extract";
import { chatCompletionsUrl, requireInferenceConfig } from "../server/inference";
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
});
