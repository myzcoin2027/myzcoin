import { test } from "node:test";
import assert from "node:assert/strict";
import { isNewYear2027 } from "../src/lib/seasonal";

test("New Year theme runs from 1 Jan 2027 00:00 to 2 Jan 2027 00:00 (UTC+7)", () => {
  assert.equal(isNewYear2027(Date.parse("2026-12-31T23:59:59.999+07:00")), false);
  assert.equal(isNewYear2027(Date.parse("2027-01-01T00:00:00+07:00")), true);
  assert.equal(isNewYear2027(Date.parse("2027-01-01T23:59:59+07:00")), true);
  assert.equal(isNewYear2027(Date.parse("2027-01-02T00:00:00+07:00")), false);
});
