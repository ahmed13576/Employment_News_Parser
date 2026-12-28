import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { publicErrorMessage, redactSecrets } from "../server/redact";

describe("redactSecrets", () => {
  it("strips provider keys from error text", () => {
    const text = redactSecrets("bad key sk-ant-api03-abcdefghijklmnop and AIzaSyDummyKeyValue1234567890");
    assert.equal(text.includes("sk-ant-"), false);
    assert.equal(text.includes("AIza"), false);
    assert.match(text, /\[redacted\]/);
  });

  it("returns a fallback for empty errors", () => {
    assert.equal(publicErrorMessage(""), "Processing failed");
  });
});
