import assert from "node:assert/strict";
import { test } from "node:test";

// 最小 localStorage 实现：模块只在函数内访问，注入即可。
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { createLeaderLock } = await import("../src/utils/crossTabLead.js");

const KEY = "xyzw_leader_test-lock";

const foreignLease = (ageMs = 0) =>
  store.set(KEY, JSON.stringify({ id: "other-tab", ts: Date.now() - ageMs }));

test("acquire succeeds when nobody holds the lease", () => {
  store.clear();
  const lock = createLeaderLock("test-lock", { ttlMs: 5000, renewMs: 60000 });
  assert.equal(lock.acquire(), true);
  assert.equal(lock.isLeader(), true);
  lock.release();
});

test("acquire fails while another tab holds a fresh lease", () => {
  store.clear();
  const lock = createLeaderLock("test-lock", { ttlMs: 5000, renewMs: 60000 });
  foreignLease(0);
  assert.equal(lock.acquire(), false);
  assert.equal(lock.isLeader(), false);
  assert.equal(lock.owner(), "other-tab");
});

test("an expired lease can be taken over", () => {
  store.clear();
  const lock = createLeaderLock("test-lock", { ttlMs: 5000, renewMs: 60000 });
  foreignLease(10_000);
  assert.equal(lock.acquire(), true);
  assert.equal(JSON.parse(store.get(KEY)).id, lock.tabId);
  lock.release();
});

test("release only removes the lease owned by this tab", () => {
  store.clear();
  const lock = createLeaderLock("test-lock", { ttlMs: 5000, renewMs: 60000 });
  foreignLease(0);
  lock.release();
  assert.ok(store.has(KEY), "不应删除其他标签页的租约");

  store.clear();
  lock.acquire();
  lock.release();
  assert.equal(store.has(KEY), false);
});

test("isHeldByOther reports a foreign lease without acquiring", () => {
  store.clear();
  const lock = createLeaderLock("test-lock", { ttlMs: 5000, renewMs: 60000 });
  assert.equal(lock.isHeldByOther(), false);
  foreignLease(0);
  assert.equal(lock.isHeldByOther(), true);
  assert.equal(lock.isLeader(), false);
  store.clear();
  lock.acquire();
  assert.equal(lock.isHeldByOther(), false, "自己持有不算他人");
  lock.release();
});
