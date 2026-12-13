import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAccountScheduler,
  normalizeRotationConfig,
  ROTATION_MODE,
} from "../src/utils/accountScheduler.js";

let clock = 1_000_000;
const now = () => clock;

test("rotation config falls back to safe defaults", () => {
  const cfg = normalizeRotationConfig({
    mode: "nonsense",
    battles: 0,
    minutes: -3,
    rotationCooldownSec: 2,
  });
  assert.equal(cfg.mode, ROTATION_MODE.OFF);
  assert.equal(cfg.battles, 5);
  assert.equal(cfg.minutes, 1);
  assert.equal(cfg.cooldownMs, 2000);
});

test("battle-based rotation triggers exactly at the quantum", () => {
  const scheduler = createAccountScheduler({ now });
  const cfg = { mode: ROTATION_MODE.BATTLES, battles: 3 };
  scheduler.begin("A");
  for (let i = 0; i < 2; i += 1) {
    scheduler.noteBattle("A");
    assert.equal(scheduler.shouldRotate("A", cfg), false);
  }
  scheduler.noteBattle("A");
  assert.equal(scheduler.shouldRotate("A", cfg), true);
});

test("time-based rotation uses the slice start", () => {
  const scheduler = createAccountScheduler({ now });
  const cfg = { mode: ROTATION_MODE.MINUTES, minutes: 2 };
  scheduler.begin("A");
  clock += 60_000;
  assert.equal(scheduler.shouldRotate("A", cfg), false);
  clock += 60_000;
  assert.equal(scheduler.shouldRotate("A", cfg), true);
});

test("rotation is disabled in off mode", () => {
  const scheduler = createAccountScheduler({ now });
  scheduler.begin("A");
  for (let i = 0; i < 100; i += 1) scheduler.noteBattle("A");
  assert.equal(scheduler.shouldRotate("A", { mode: ROTATION_MODE.OFF }), false);
});

test("pickNext prefers never-run accounts, then the longest waiting", () => {
  const scheduler = createAccountScheduler({ now });
  ["A", "B", "C"].forEach((id) => scheduler.register(id));

  // 都没跑过时并列，按候选顺序取第一个（B），但一定不会是"跑过的"
  assert.equal(scheduler.pickNext(["B", "C", "A"]), "B");

  scheduler.begin("A");
  scheduler.end("A");
  clock += 1000;
  scheduler.begin("B");
  scheduler.end("B");

  // C 从未跑过 → 最先；其次 A（比 B 早结束）
  assert.equal(scheduler.pickNext(["A", "B", "C"]), "C");
  assert.equal(scheduler.pickNext(["A", "B"]), "A");
});

test("cooldown keeps a just-yielded account out of the next pick", () => {
  const scheduler = createAccountScheduler({ now });
  scheduler.begin("A");
  scheduler.end("A");
  clock += 1000;
  assert.equal(scheduler.pickNext(["A"], { cooldownMs: 5000 }), null);
  clock += 5000;
  assert.equal(scheduler.pickNext(["A"], { cooldownMs: 5000 }), "A");
});

test("wait time and snapshot reflect the schedule", () => {
  const scheduler = createAccountScheduler({ now });
  scheduler.begin("A");
  clock += 30_000;
  scheduler.end("A");
  clock += 5_000;
  const snap = scheduler.snapshotOf("A");
  assert.equal(snap.runs, 1);
  assert.equal(snap.waitMs, 5_000);

  scheduler.clear();
  assert.equal(scheduler.snapshotOf("A").runs, 0);
});
