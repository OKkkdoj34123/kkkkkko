import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRuntimeCoordinator,
  RUNTIME_WINDOW,
} from "../src/utils/runtimeCoordinator.js";

const NOW = 1_700_000_000_000;

test("pushing is allowed when no scheduled task is configured", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  const decision = coordinator.canPush(NOW);
  assert.equal(decision.allowed, true);
  assert.equal(decision.window, RUNTIME_WINDOW.IDLE);
});

test("pushing pauses inside the lead window before a scheduled task", () => {
  const coordinator = createRuntimeCoordinator({
    pauseLeadMs: 5 * 60 * 1000,
    now: () => NOW,
  });
  coordinator.setScheduledTimes([NOW + 2 * 60 * 1000]);
  const decision = coordinator.canPush(NOW);
  assert.equal(decision.allowed, false);
  assert.equal(decision.window, RUNTIME_WINDOW.PAUSED);
  assert.match(decision.reason, /定时任务「.*」还有 120 秒/);
});

test("pushing resumes once the scheduled task is far enough away", () => {
  const coordinator = createRuntimeCoordinator({
    pauseLeadMs: 5 * 60 * 1000,
    now: () => NOW,
  });
  coordinator.setScheduledTimes([NOW + 30 * 60 * 1000]);
  assert.equal(coordinator.canPush(NOW).allowed, true);
});

test("a running task blocks pushing and clearing it resumes", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.markPushStart();
  coordinator.markTaskStart("日常任务");
  const blocked = coordinator.canPush(NOW);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /日常任务/);

  coordinator.markTaskEnd();
  assert.equal(coordinator.canPush(NOW).allowed, true);
  coordinator.markPushEnd();
});

test("the nearest scheduled time wins when several are configured", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.setScheduledTimes([NOW + 60 * 60 * 1000, NOW + 10 * 60 * 1000]);
  assert.equal(coordinator.snapshot(NOW).nextTaskAt, NOW + 10 * 60 * 1000);
});

test("emptying the schedule restores pushing", () => {
  const coordinator = createRuntimeCoordinator({
    pauseLeadMs: 5 * 60 * 1000,
    now: () => NOW,
  });
  coordinator.setScheduledTimes([NOW + 60 * 1000]);
  assert.equal(coordinator.canPush(NOW).allowed, false);
  coordinator.setScheduledTimes([]);
  assert.equal(coordinator.canPush(NOW).allowed, true);
  assert.equal(coordinator.snapshot(NOW).nextTaskAt, null);
});

test("state changes are reported once per transition", () => {
  const seen = [];
  const coordinator = createRuntimeCoordinator({
    onChange: (snap) => seen.push(snap.window),
    now: () => NOW,
  });
  coordinator.setScheduledTimes([NOW + 60 * 60 * 1000]);
  coordinator.markPushStart();
  coordinator.markPushEnd();
  assert.deepEqual(seen, [
    RUNTIME_WINDOW.IDLE,
    RUNTIME_WINDOW.PUSH,
    RUNTIME_WINDOW.IDLE,
  ]);
});

test("a task that only targets one account does not pause the others", () => {
  const coordinator = createRuntimeCoordinator({
    pauseLeadMs: 5 * 60 * 1000,
    now: () => NOW,
  });
  coordinator.setScheduledScopes([
    { at: NOW + 60 * 1000, tokenIds: ["acc-1"], name: "单号任务" },
  ]);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);
  assert.equal(coordinator.canPush("acc-2", NOW).allowed, true);
  // 不传账号 = "还有账号可以推"，因此对单号任务返回允许
  assert.equal(coordinator.canPush(NOW).allowed, true);
});

test("a global task still pauses every account", () => {
  const coordinator = createRuntimeCoordinator({
    pauseLeadMs: 5 * 60 * 1000,
    now: () => NOW,
  });
  coordinator.setScheduledScopes([{ at: NOW + 60 * 1000, tokenIds: [] }]);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);
  assert.equal(coordinator.canPush("acc-9", NOW).allowed, false);
});

test("waiting for a slot does not block pushing until the task really starts", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.markTaskWaiting("日常任务");
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, true);
  assert.equal(coordinator.snapshot(NOW).taskWaiting.name, "日常任务");

  coordinator.markTaskStart("日常任务");
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);
  coordinator.markTaskEnd();
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, true);
  assert.equal(coordinator.snapshot(NOW).taskWaiting, null);
});

test("a running task only blocks the accounts it names", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.markTaskStart("单号任务", ["acc-1"]);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);
  assert.equal(coordinator.canPush("acc-2", NOW).allowed, true);
  // 不传账号（UI 汇总展示）时按阻塞处理
  assert.equal(coordinator.canPush(NOW).allowed, false);
  assert.deepEqual(coordinator.snapshot(NOW).taskRunning.tokenIds, ["acc-1"]);

  coordinator.markTaskEnd();
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, true);
});

test("a running global task still blocks every account", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.markTaskStart("全员任务", []);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);
  assert.equal(coordinator.snapshot(NOW).taskRunning.tokenIds, null);
});

test("the linkage switch can let pushing ignore scheduled tasks", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.setScheduledScopes([{ at: NOW + 60_000, tokenIds: ["acc-1"] }]);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);

  coordinator.setLinkedEnabled(false);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, true);
  coordinator.markTaskStart("日常任务", ["acc-1"]);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, true);
  assert.equal(coordinator.snapshot(NOW).taskRunning.name, "日常任务");

  coordinator.setLinkedEnabled(true);
  assert.equal(coordinator.canPush("acc-1", NOW).allowed, false);
});

test("a running task can declare how many connection slots it needs", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.markTaskStart("日常任务", ["acc-1"], { slotDemand: 4 });
  assert.equal(coordinator.snapshot(NOW).taskRunning.slotDemand, 4);
  coordinator.updateTaskSlotDemand(2);
  assert.equal(coordinator.snapshot(NOW).taskRunning.slotDemand, 2);
  coordinator.markTaskEnd();
  assert.equal(coordinator.snapshot(NOW).taskRunning, null);
});

test("slot demand is clamped to a non-negative integer", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.markTaskStart("x", null, { slotDemand: -3 });
  assert.equal(coordinator.snapshot(NOW).taskRunning.slotDemand, 0);
  coordinator.updateTaskSlotDemand("7");
  assert.equal(coordinator.snapshot(NOW).taskRunning.slotDemand, 7);
});

test("scopedRemaining only counts tasks that include this account", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.setScheduledScopes([
    { at: NOW + 10 * 60_000, name: "全量", tokenIds: [] },
    { at: NOW + 3 * 60_000, name: "只带A", tokenIds: ["A"] },
  ]);
  assert.equal(coordinator.canPush("A").scopedRemainingMs, 3 * 60_000);
  assert.equal(
    coordinator.canPush("B").scopedRemainingMs,
    10 * 60_000,
    "B 不在「只带A」范围，应取下一个含它的任务",
  );
});

test("an account outside every task has no scoped window", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  coordinator.setScheduledScopes([
    { at: NOW + 2 * 60_000, name: "只带A", tokenIds: ["A"] },
  ]);
  assert.equal(coordinator.canPush("B").scopedRemainingMs, 0);
  assert.equal(coordinator.canPush("B").allowed, true);
});

test("a task without heartbeat is released after the beat timeout", () => {
  let clock = NOW;
  const coordinator = createRuntimeCoordinator({
    now: () => clock,
    taskBeatTimeoutMs: 60_000,
  });
  coordinator.markTaskStart("异常任务", ["A"]);
  assert.equal(coordinator.canPush("A").allowed, false);
  clock += 61_000;
  assert.equal(coordinator.canPush("A").allowed, true, "心跳超时应自动解除");
  assert.match(coordinator.snapshot().taskExpired.reason, /没有心跳/);
});

test("a live task keeps blocking push as long as it beats", () => {
  let clock = NOW;
  const coordinator = createRuntimeCoordinator({
    now: () => clock,
    taskBeatTimeoutMs: 60_000,
  });
  coordinator.markTaskStart("长任务", ["A"]);
  for (let i = 0; i < 10; i += 1) {
    clock += 50_000;
    assert.equal(coordinator.markTaskHeartbeat(), true);
    assert.equal(coordinator.canPush("A").allowed, false, "有心跳不应被解除");
  }
  coordinator.markTaskEnd();
  assert.equal(coordinator.canPush("A").allowed, true);
});

test("heartbeat does nothing when no task is running", () => {
  const coordinator = createRuntimeCoordinator({ now: () => NOW });
  assert.equal(coordinator.markTaskHeartbeat(), false);
});

test("the absolute task cap still applies even with heartbeats", () => {
  let clock = NOW;
  const coordinator = createRuntimeCoordinator({
    now: () => clock,
    taskMaxMs: 120_000,
  });
  coordinator.markTaskStart("超长任务", ["A"]);
  clock += 60_000;
  coordinator.markTaskHeartbeat();
  clock += 61_000;
  coordinator.markTaskHeartbeat();
  assert.equal(coordinator.canPush("A").allowed, true);
  assert.match(coordinator.snapshot().taskExpired.reason, /执行超过/);
});
