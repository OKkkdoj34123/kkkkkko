import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backoffMs,
  budgetLeft,
  CONNECT_DEFAULTS,
  cooldownMsFor,
  phaseAfterConnect,
  POST_TASK_DEFAULTS,
  reserveStartAt,
  resumeAtAfterTask,
  shouldGiveUp,
  staggerMs,
  startGapMs,
} from "../src/utils/connectPolicy.js";

const fixed = () => 0.5; // 抖动系数恰好 1.0

test("backoff grows exponentially and is capped", () => {
  const seq = [1, 2, 3, 4, 5, 6, 7].map((n) =>
    backoffMs(n, { baseMs: 800, maxMs: 8000, rng: fixed }),
  );
  assert.deepEqual(seq, [0, 800, 1600, 3200, 6400, 8000, 8000]);
});

test("backoff jitter stays inside ±20%", () => {
  const low = backoffMs(3, { baseMs: 1000, maxMs: 8000, rng: () => 0 });
  const high = backoffMs(3, { baseMs: 1000, maxMs: 8000, rng: () => 1 });
  assert.equal(low, 1600);
  assert.equal(high, 2400);
});

test("give up after the attempt limit", () => {
  const result = shouldGiveUp({ startedAt: 0, now: 1000, attempts: 10 });
  assert.equal(result.giveUp, true);
  assert.match(result.reason, /10 次/);
});

test("give up when the time budget is exhausted", () => {
  const result = shouldGiveUp({
    startedAt: 0,
    now: CONNECT_DEFAULTS.budgetMs + 1,
    attempts: 3,
  });
  assert.equal(result.giveUp, true);
  assert.match(result.reason, /预算用尽/);
});

test("no give up while budget and attempts remain", () => {
  assert.equal(
    shouldGiveUp({ startedAt: 0, now: 1000, attempts: 3 }).giveUp,
    false,
  );
});

test("budgetLeft reports remaining time and can go negative", () => {
  assert.equal(budgetLeft(0, 0, 60_000), 60_000);
  assert.equal(budgetLeft(0, 70_000, 60_000), -10_000);
});

test("cooldown grows linearly from 1 minute and is capped at 5x", () => {
  const minutes = [1, 2, 3, 4, 5, 9].map((n) => cooldownMsFor(n) / 60_000);
  assert.deepEqual(minutes, [1, 2, 3, 4, 5, 5]);
  assert.equal(cooldownMsFor(9) / 60_000, 5, "base 1 分钟时封顶 5 分钟");
  assert.equal(
    cooldownMsFor(3, { baseMs: 10 * 60_000 }) / 60_000,
    10,
    "基数 10 分钟也不会超过绝对上限 10 分钟",
  );
});

test("stagger is zero for the first account and grows afterwards", () => {
  assert.equal(staggerMs(0, { rng: fixed }), 0);
  const second = staggerMs(1, { staggerMs: 3000, rng: fixed });
  const fifth = staggerMs(4, { staggerMs: 3000, rng: fixed });
  assert.equal(second, 3000);
  assert.equal(fifth, 12_000);
  assert.ok(
    staggerMs(2, { staggerMs: 3000, rng: () => 0 }) <
      staggerMs(2, { staggerMs: 3000, rng: () => 1 }),
  );
});

test("post-task resume waits the delay plus per-account stagger", () => {
  assert.equal(
    resumeAtAfterTask(1_000_000, 0, { delayMs: 15_000, rng: fixed }),
    1_015_000,
  );
  assert.equal(
    resumeAtAfterTask(1_000_000, 2, {
      delayMs: 15_000,
      staggerMs: POST_TASK_DEFAULTS.staggerMs,
      rng: fixed,
    }),
    1_021_000,
  );
});

test("phase restores to battling after a mid-battle reconnect", () => {
  assert.equal(phaseAfterConnect({ countdown: 42 }), "battling");
  assert.equal(phaseAfterConnect({ countdown: 0 }), "idle");
  assert.equal(phaseAfterConnect({ countdown: 42, stopFlag: true }), "stopped");
  assert.equal(phaseAfterConnect({ userStopped: true }), "stopped");
});

test("start gap keeps a minimum spacing with jitter", () => {
  assert.equal(startGapMs({ intervalMs: 2000, rng: () => 0.5 }), 2000);
  assert.equal(startGapMs({ intervalMs: 2000, rng: () => 0 }), 1700);
  assert.equal(startGapMs({ intervalMs: 2000, rng: () => 1 }), 2300);
  assert.equal(startGapMs({ intervalMs: 0 }), 0);
});

test("start slots are reserved atomically for concurrent callers", () => {
  const now = 100_000;
  const first = reserveStartAt(0, 2000, now);
  const second = reserveStartAt(first, 2000, now);
  const third = reserveStartAt(second, 2000, now);
  assert.equal(first, now);
  assert.equal(second, now + 2000);
  assert.equal(third, now + 4000);
});

test("a late caller starts immediately when the slot is already free", () => {
  const now = 100_000;
  assert.equal(reserveStartAt(now - 5000, 2000, now), now);
});
