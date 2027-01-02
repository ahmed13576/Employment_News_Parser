import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../server/app";
import { resetJobsForTests } from "../server/jobs";
import { makePdf } from "./helpers";

let server: Server;
let baseUrl: string;

before(async () => {
  resetJobsForTests();
  const created = await createApp();
  server = created.httpServer;
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

async function uploadPdf() {
  const pdf = await makePdf(1);
  const form = new FormData();
  form.append("pdf", new Blob([pdf], { type: "application/pdf" }), "issue.pdf");
  const upload = await fetch(`${baseUrl}/api/upload`, { method: "POST", body: form });
  assert.equal(upload.status, 200);
  return upload.json() as Promise<{ jobId: string }>;
}

describe("HTTP API", () => {
  it("reports health", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "ok");
  });

  it("rejects a non-PDF upload", async () => {
    const form = new FormData();
    form.append("pdf", new Blob(["hello"], { type: "application/pdf" }), "notes.pdf");
    const res = await fetch(`${baseUrl}/api/upload`, { method: "POST", body: form });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /PDF/);
  });

  it("uploads a PDF and rejects process without endpoint, key, or model", async () => {
    const { jobId } = await uploadPdf();
    assert.match(jobId, /^[0-9a-f-]{36}$/i);

    const missingAll = await fetch(`${baseUrl}/api/process/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingAll.status, 400);

    const missingKey = await fetch(`${baseUrl}/api/process/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "http://127.0.0.1:9/v1",
        model: "test-model",
      }),
    });
    assert.equal(missingKey.status, 400);

    const missingModel = await fetch(`${baseUrl}/api/process/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "test-key-123",
      }),
    });
    assert.equal(missingModel.status, 400);
  });

  it("rejects a non-http base URL", async () => {
    const { jobId } = await uploadPdf();
    const processRes = await fetch(`${baseUrl}/api/process/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "file:///etc/passwd",
        apiKey: "test-key-123",
        model: "test-model",
      }),
    });
    assert.equal(processRes.status, 400);
  });

  it("returns 404 for unknown jobs", async () => {
    const res = await fetch(`${baseUrl}/api/results/not-a-job`);
    assert.equal(res.status, 404);
  });
});
