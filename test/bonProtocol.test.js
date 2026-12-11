import assert from "node:assert/strict";
import test from "node:test";
import { bon } from "../src/utils/bonProtocol.js";

test("BON preserves nested arrays, repeated strings, and dates", () => {
  const original = {
    values: ["repeated", "repeated", [0, false, null]],
    created: new Date("2026-01-01T00:00:00.000Z"),
  };
  assert.deepEqual(bon.decode(bon.encode(original)), original);
});
