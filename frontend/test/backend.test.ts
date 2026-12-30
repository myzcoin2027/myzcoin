import { test } from "node:test";
import assert from "node:assert/strict";
import { post } from "../src/lib/backend";

function stubFetch(responses: Array<number | "network">) {
  let calls = 0;
  globalThis.fetch = (async () => {
    const r = responses[Math.min(calls++, responses.length - 1)];
    if (r === "network") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(r === 200 ? { ok: 1 } : { error: `status ${r}` }), { status: r });
  }) as typeof fetch;
  return () => calls;
}

test("post retries cold-start 502 and network errors, then succeeds", async () => {
  const calls = stubFetch(["network", 502, 503, 200]);
  assert.deepEqual(await post("http://x/auth/challenge", {}, [0, 0, 0, 0]), { ok: 1 });
  assert.equal(calls(), 4);
});

test("post does not retry client errors", async () => {
  const calls = stubFetch([400, 200]);
  await assert.rejects(post("http://x/auth/attest", {}, [0, 0]), /status 400/);
  assert.equal(calls(), 1);
});

test("post gives up after the retry budget", async () => {
  const calls = stubFetch(["network"]);
  await assert.rejects(post("http://x/auth/challenge", {}, [0, 0]), /Cannot reach the attestation server/);
  assert.equal(calls(), 3);
});
