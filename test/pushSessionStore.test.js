import assert from "node:assert/strict";
import { test } from "node:test";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const {
  clearPushSession,
  loadPushSession,
  loadPushSettings,
  savePushSession,
  savePushSettings,
  upsertPushSessionToken,
} = await import("../src/utils/pushSessionStore.js");

const NOW = 1_700_000_000_000;

test("a saved session is restored with its settings", () => {
  store.clear();
  savePushSession({
    tokens: [{ id: "acc-1", name: "号1" }, { id: "acc-2" }],
    settings: { maxConcurrent: 3, autoContinue: false },
    now: NOW,
  });
  const session = loadPushSession({ now: NOW + 1000 });
  assert.deepEqual(
    session.tokens.map((item) => item.id),
    ["acc-1", "acc-2"],
  );
  assert.equal(session.settings.maxConcurrent, 3);
  assert.equal(session.settings.autoContinue, false);
});

test("a session is restored within the TTL but not after it", () => {
  store.clear();
  savePushSession({ tokens: [{ id: "acc-1" }], now: NOW });
  assert.ok(loadPushSession({ now: NOW + 60_000 }), "1 分钟内应当可恢复");
  assert.equal(
    loadPushSession({ now: NOW + 31 * 60 * 1000, ttlMs: 30 * 60 * 1000 }),
    null,
  );
});

test("saving an empty token list clears the session", () => {
  store.clear();
  savePushSession({ tokens: [{ id: "acc-1" }], now: NOW });
  assert.ok(loadPushSession({ now: NOW }));
  savePushSession({ tokens: [], now: NOW });
  assert.equal(loadPushSession({ now: NOW }), null);
});

test("settings survive without an active session", () => {
  store.clear();
  clearPushSession();
  savePushSettings({ reconnectAttempts: 7, maxConsecutiveLoss: 12 });
  assert.deepEqual(loadPushSettings(), {
    reconnectAttempts: 7,
    maxConsecutiveLoss: 12,
  });
  assert.equal(loadPushSession(), null);
});

test("upsert adds, renames and removes tokens", () => {
  store.clear();
  upsertPushSessionToken("acc-1", { name: "号1" });
  upsertPushSessionToken("acc-2", { name: "号2" });
  let session = loadPushSession();
  assert.equal(session.tokens.length, 2);

  upsertPushSessionToken("acc-1", { name: "改名" });
  session = loadPushSession();
  assert.equal(session.tokens.find((item) => item.id === "acc-1").name, "改名");

  upsertPushSessionToken("acc-2", { remove: true });
  session = loadPushSession();
  assert.deepEqual(
    session.tokens.map((item) => item.id),
    ["acc-1"],
  );

  upsertPushSessionToken("acc-1", { remove: true });
  assert.equal(loadPushSession(), null);
});
