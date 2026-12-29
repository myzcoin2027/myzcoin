import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveConfig } from "../src/deployments";

test("VITE_BACKEND_URL=/ targets the same origin", () => {
  assert.equal(resolveConfig({ VITE_NETWORK: "arbitrumOne", VITE_BACKEND_URL: "/" }).backendUrl, "");
  assert.equal(resolveConfig({ VITE_BACKEND_URL: "https://api.example/" }).backendUrl, "https://api.example");
});

test("VITE_BACKEND_URL is required", () => {
  assert.throws(() => resolveConfig({ VITE_NETWORK: "arbitrumOne" }), /VITE_BACKEND_URL is required/);
});
