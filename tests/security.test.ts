import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../server/app";

let server: Server;
let baseUrl: string;
const originalTrustProxy = process.env.TRUST_PROXY;

before(async () => {
  delete process.env.TRUST_PROXY;
  const created = await createApp();
  server = created.httpServer;
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (originalTrustProxy === undefined) {
    delete process.env.TRUST_PROXY;
  } else {
    process.env.TRUST_PROXY = originalTrustProxy;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe("rate limit", () => {
  it("ignores spoofed X-Forwarded-For when TRUST_PROXY is unset", async () => {
    let lastStatus = 0;
    for (let i = 0; i < 41; i++) {
      const res = await fetch(`${baseUrl}/api/health`, {
        headers: { "X-Forwarded-For": `203.0.113.${i}` },
      });
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);
  });
});
