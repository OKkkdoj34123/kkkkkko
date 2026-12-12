import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CATCH_UP_MS,
  executionKey,
  minuteStart,
  resolveDueAt,
} from "../src/utils/scheduleDue.js";

const at = (h, m, base = new Date(2026, 11, 12, 0, 0, 0, 0)) => {
  const d = new Date(base);
  d.setHours(h, m, 0, 0);
  return d;
};

const dailyTask = (runTime) => ({
  id: "t1",
  name: "早班",
  enabled: true,
  runType: "daily",
  runTime,
});

test("a daily task is due exactly on its minute", () => {
  const due = resolveDueAt(dailyTask("08:00"), at(8, 0));
  assert.ok(due);
  assert.equal(due.getHours(), 8);
  assert.equal(due.getMinutes(), 0);
});

test("a daily task is still due inside the catch-up window", () => {
  const due = resolveDueAt(dailyTask("08:00"), at(8, 4));
  assert.ok(due, "4 分钟内应当补跑");
  assert.equal(due.getMinutes(), 0);
  assert.equal(resolveDueAt(dailyTask("08:00"), at(8, 6)), null);
});

test("a task scheduled before midnight is caught up after midnight", () => {
  const now = new Date(2026, 11, 13, 0, 2, 0, 0);
  const due = resolveDueAt(dailyTask("23:59"), now);
  assert.ok(due, "跨零点仍应补跑");
  assert.equal(due.getDate(), 12);
  assert.equal(due.getHours(), 23);
});

test("a task later today is not due yet", () => {
  assert.equal(resolveDueAt(dailyTask("23:00"), at(8, 0)), null);
});

test("disabled tasks and invalid times never fire", () => {
  assert.equal(
    resolveDueAt({ ...dailyTask("08:00"), enabled: false }, at(8, 0)),
    null,
  );
  assert.equal(resolveDueAt(dailyTask("25:99"), at(8, 0)), null);
  assert.equal(resolveDueAt(dailyTask(""), at(8, 0)), null);
});

test("cron tasks are caught up when a tick skips their minute", () => {
  // 每分钟都命中的表达式：8:02 检查时应命中 8:00/8:01/8:02 中的最近一个
  const task = {
    id: "c1",
    name: "每分钟",
    enabled: true,
    runType: "cron",
    cronExpression: "* * * * *",
  };
  const due = resolveDueAt(task, at(8, 2), {
    cronMatcher: () => true,
  });
  assert.ok(due);
  assert.equal(due.getMinutes(), 2);
  assert.equal(
    resolveDueAt(task, at(8, 2), { cronMatcher: () => false }),
    null,
  );
});

test("the dedupe key follows the scheduled minute, not the current one", () => {
  const task = dailyTask("08:00");
  const keyOnTime = executionKey(task, resolveDueAt(task, at(8, 0)));
  const keyLate = executionKey(task, resolveDueAt(task, at(8, 4)));
  assert.equal(keyOnTime, keyLate, "补跑与准点必须是同一个键，避免重复执行");
  assert.equal(keyOnTime, "t1_202612_12_08_00");
  assert.equal(resolveDueAt(task, at(8, 6)), null, "超过 5 分钟窗口不再补跑");
});

test("the catch-up window and minute helper behave as documented", () => {
  assert.equal(CATCH_UP_MS, 5 * 60 * 1000);
  const start = minuteStart(new Date(2026, 11, 12, 8, 4, 37, 500));
  assert.equal(start.getSeconds(), 0);
  assert.equal(start.getMilliseconds(), 0);
  assert.equal(start.getMinutes(), 4);
});
