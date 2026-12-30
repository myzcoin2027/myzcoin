import { test } from "node:test";
import assert from "node:assert/strict";
import { isMobileBrowser, walletDeepLinks } from "../src/lib/walletLinks";

test("wallet deep links reopen the same page", () => {
  const links = Object.fromEntries(walletDeepLinks("https://d2zv3901x64rgv.cloudfront.net/?ref=1").map((l) => [l.name, l.href]));
  assert.equal(links.MetaMask, "https://metamask.app.link/dapp/d2zv3901x64rgv.cloudfront.net/?ref=1");
  assert.equal(links["Coinbase Wallet"], "https://go.cb-w.com/dapp?cb_url=https%3A%2F%2Fd2zv3901x64rgv.cloudfront.net%2F%3Fref%3D1");
  assert.equal(links["Trust Wallet"], "https://link.trustwallet.com/open_url?coin_id=60&url=https%3A%2F%2Fd2zv3901x64rgv.cloudfront.net%2F%3Fref%3D1");
});

test("mobile detection", () => {
  assert.ok(isMobileBrowser("Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537.36"));
  assert.ok(!isMobileBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/131 Safari/537.36"));
});
