import assert from "node:assert/strict";
import { test } from "node:test";
import { createLogRing, LOG_CATEGORY } from "../src/utils/logCenterCore.js";

test("entries keep insertion order and are capped by the ring size", () => {
  const ring = createLogRing({ capacity: 3, now: () => 1 });
  for (let i = 0; i < 5; i++) ring.push({ message: `m${i}` });
  assert.deepEqual(
    ring.all().map((entry) => entry.message),
    ["m2", "m3", "m4"],
  );
  assert.equal(ring.stats().dropped, 2);
});

test("three categories are stored side by side and filterable", () => {
  const ring = createLogRing({ capacity: 20, now: () => 1 });
  ring.push({ category: "push", message: "推关日志" });
  ring.push({ category: "daily", message: "日常日志" });
  ring.push({ category: "schedule", message: "定时日志" });
  ring.push({ category: "push", message: "推关2", level: "error" });

  assert.equal(ring.query({ category: LOG_CATEGORY.PUSH }).length, 2);
  assert.equal(ring.query({ category: "daily" }).length, 1);
  assert.equal(ring.query({ category: "schedule" }).length, 1);
  assert.equal(ring.query({ level: "error" }).length, 1);
  assert.deepEqual(ring.stats().byCategory, {
    push: 2,
    daily: 1,
    schedule: 1,
  });
});

test("an unknown category falls back to the daily bucket instead of being lost", () => {
  const ring = createLogRing({ now: () => 1 });
  const entry = ring.push({ category: "nope", message: "x" });
  assert.equal(entry.category, "daily");
});

test("filtering by account and limiting to the newest entries works", () => {
  const ring = createLogRing({ capacity: 20, now: () => 1 });
  ring.push({ tokenId: "a", message: "a1" });
  ring.push({ tokenId: "b", message: "b1" });
  ring.push({ tokenId: "a", message: "a2" });
  assert.deepEqual(
    ring.query({ tokenId: "a" }).map((entry) => entry.message),
    ["a1", "a2"],
  );
  assert.deepEqual(
    ring.query({ limit: 1 }).map((entry) => entry.message),
    ["a2"],
  );
});

test("toText produces one tagged line per entry for copying", () => {
  const ring = createLogRing({ now: () => 1 });
  ring.push({ category: "push", tokenName: "号1", message: "胜利" });
  const text = ring.toText();
  assert.match(text, /\[推关\] 号1: 胜利/);
});

test("clear resets entries and dropped counters", () => {
  const ring = createLogRing({ capacity: 2, now: () => 1 });
  ring.push({ message: "a" });
  ring.push({ message: "b" });
  ring.push({ message: "c" });
  ring.clear();
  assert.equal(ring.all().length, 0);
  assert.equal(ring.stats().dropped, 0);
});

test("each account keeps at most its own cap and drops oldest first", () => {
  const ring = createLogRing({ capacity: 10000, perTokenCapacity: 3 });
  for (let i = 1; i <= 5; i += 1)
    ring.push({ category: "push", message: `A-${i}`, tokenId: "A" });
  const kept = ring.query({ tokenId: "A" });
  assert.deepEqual(
    kept.map((item) => item.message),
    ["A-3", "A-4", "A-5"],
  );
  assert.equal(ring.stats().perToken.max, 3);
  assert.equal(ring.stats().perToken.dropped, 2);
});

test("per-account caps are independent", () => {
  const ring = createLogRing({ capacity: 10000, perTokenCapacity: 2 });
  for (let i = 0; i < 3; i += 1) {
    ring.push({ category: "push", message: `A${i}`, tokenId: "A" });
    ring.push({ category: "push", message: `B${i}`, tokenId: "B" });
  }
  assert.equal(ring.countOf("A"), 2);
  assert.equal(ring.countOf("B"), 2);
});

test("trimming the global view also removes it from the account bucket", () => {
  const ring = createLogRing({ capacity: 2, perTokenCapacity: 10 });
  ring.push({ category: "push", message: "A1", tokenId: "A" });
  ring.push({ category: "push", message: "A2", tokenId: "A" });
  ring.push({ category: "push", message: "A3", tokenId: "A" });
  assert.equal(ring.countOf("A"), 2, "全局裁剪后账号桶不应残留");
  assert.deepEqual(
    ring.query({ tokenId: "A" }).map((item) => item.message),
    ["A2", "A3"],
  );
});

test("logs without a token are only bounded by the global cap", () => {
  const ring = createLogRing({ capacity: 3, perTokenCapacity: 2 });
  for (let i = 0; i < 5; i += 1)
    ring.push({ category: "schedule", message: `S${i}` });
  assert.equal(ring.all().length, 3);
  assert.equal(ring.stats().perToken.accounts, 0);
});
