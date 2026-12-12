import assert from "node:assert/strict";
import { test } from "node:test";

const store = new Map();
let failWrites = false;
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => {
    if (failWrites) throw new Error("QuotaExceededError");
    store.set(k, String(v));
  },
  removeItem: (k) => store.delete(k),
};

const {
  backupCorrupt,
  readJson,
  readText,
  removeKey,
  setStorageErrorHandler,
  writeJson,
  writeText,
} = await import("../src/utils/safeStorage.js");

test("readText and writeText round-trip", () => {
  store.clear();
  assert.equal(writeText("k", "v"), true);
  assert.equal(readText("k"), "v");
  assert.equal(readText("missing", "fallback"), "fallback");
});

test("readJson reports corrupt data instead of throwing", () => {
  store.clear();
  store.set("bad", "{not json");
  const result = readJson("bad", []);
  assert.equal(result.corrupt, true);
  assert.deepEqual(result.value, []);
});

test("a corrupt payload can be backed up before being replaced", () => {
  store.clear();
  store.set("bad", "{not json");
  const backupKey = backupCorrupt("bad", 1234);
  assert.equal(backupKey, "bad.corrupt.1234");
  assert.equal(readText(backupKey), "{not json");
});

test("write failures return false and reach the registered handler", () => {
  store.clear();
  const seen = [];
  setStorageErrorHandler((info) => seen.push(info.action));
  failWrites = true;
  try {
    assert.equal(writeText("k", "v"), false);
    assert.equal(writeJson("k", { a: 1 }), false);
    assert.ok(seen.includes("write"));
  } finally {
    failWrites = false;
    setStorageErrorHandler(null);
  }
});

test("a handler that throws does not break the caller", () => {
  store.clear();
  setStorageErrorHandler(() => {
    throw new Error("handler boom");
  });
  failWrites = true;
  try {
    assert.equal(writeText("k", "v"), false);
  } finally {
    failWrites = false;
    setStorageErrorHandler(null);
  }
});

test("removeKey tolerates missing keys", () => {
  store.clear();
  assert.equal(removeKey("nope"), true);
  writeText("x", "1");
  assert.equal(removeKey("x"), true);
  assert.equal(readText("x"), null);
});
