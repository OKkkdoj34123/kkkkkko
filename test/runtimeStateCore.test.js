import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BATCH_STATE_DEFAULT,
  countTokenStatus,
  createCommandBus,
  mergeBatchState,
  mergePushState,
  PUSH_STATE_DEFAULT,
} from "../src/utils/runtimeStateCore.js";

test("push state merges only the given fields and stamps the time", () => {
  const base = { ...PUSH_STATE_DEFAULT, tokens: [] };
  const next = mergePushState(
    base,
    {
      runningCount: 2,
      pausedCount: 1,
      pauseReason: "定时任务「日常」正在执行",
    },
    1000,
  );
  assert.equal(next.runningCount, 2);
  assert.equal(next.pausedCount, 1);
  assert.equal(next.pauseReason, "定时任务「日常」正在执行");
  assert.equal(next.updatedAt, 1000);
  assert.deepEqual(next.tokens, []);
});

test("push tokens are normalized and keep numbers finite", () => {
  const next = mergePushState(PUSH_STATE_DEFAULT, {
    tokens: [
      { id: 1, name: "号1", level: "42", wins: 3, losses: "2", paused: 1 },
      { id: "acc-2" },
    ],
  });
  assert.deepEqual(next.tokens[0], {
    id: "1",
    name: "号1",
    level: 42,
    wins: 3,
    losses: 2,
    retries: 0,
    countdown: 0,
    paused: true,
    phase: "idle",
    stoppedReason: "",
    waitMs: 0,
    runs: 0,
    cooldownUntil: 0,
    retryAt: 0,
    retryAttempt: 0,
  });
  assert.equal(next.tokens[1].id, "acc-2");
  assert.equal(next.tokens[1].level, 0);
});

test("batch state merges queue, tasks and status counts", () => {
  const next = mergeBatchState(
    { ...BATCH_STATE_DEFAULT, queue: [], tasks: [] },
    {
      isRunning: true,
      currentTask: "日常任务",
      queue: ["开箱", "钓鱼"],
      totalTokens: 12,
      statusCount: { running: 2, waiting: 10 },
      scheduledCount: 3,
      tasks: [
        {
          id: "t1",
          name: "早班",
          enabled: true,
          nextAt: 123,
          taskCount: 2,
          tokenCount: 5,
        },
      ],
    },
    2000,
  );
  assert.equal(next.isRunning, true);
  assert.equal(next.currentTask, "日常任务");
  assert.deepEqual(next.queue, ["开箱", "钓鱼"]);
  assert.equal(next.statusCount.waiting, 10);
  assert.equal(next.tasks[0].nextAt, 123);
  assert.equal(next.updatedAt, 2000);
});

test("batch state keeps the previous value when a field is omitted", () => {
  const base = {
    ...BATCH_STATE_DEFAULT,
    isRunning: true,
    currentTask: "A",
    queue: [],
    tasks: [],
  };
  const next = mergeBatchState(base, { totalTokens: 3 });
  assert.equal(next.isRunning, true);
  assert.equal(next.currentTask, "A");
  assert.equal(next.totalTokens, 3);
});

test("token status counting ignores unknown statuses", () => {
  const counts = countTokenStatus({
    a: "running",
    b: "running",
    c: "waiting",
    d: "completed",
    e: "weird",
    f: "failed",
  });
  assert.deepEqual(counts, {
    waiting: 1,
    running: 2,
    completed: 1,
    failed: 1,
    pending: 0,
  });
});

test("commands are isolated per channel and removed after being taken", () => {
  const bus = createCommandBus();
  bus.send("push", "stopPush");
  bus.send("batch", "runTask", { taskId: "t1" });
  bus.send("batch", "stopBatch");

  const push = bus.take("push");
  assert.deepEqual(
    push.map((item) => item.type),
    ["stopPush"],
  );
  assert.equal(bus.size, 2);

  const batch = bus.take("batch");
  assert.deepEqual(
    batch.map((item) => item.type),
    ["runTask", "stopBatch"],
  );
  assert.equal(bus.size, 0);
  assert.deepEqual(bus.take("batch"), []);
});

test("the bus rejects unknown channels and caps its backlog", () => {
  const bus = createCommandBus({ maxPending: 3 });
  assert.throws(() => bus.send("nope", "x"), /未知指令通道/);
  for (let i = 0; i < 5; i += 1) bus.send("push", `cmd-${i}`);
  const taken = bus.take("push");
  assert.equal(taken.length, 3);
  assert.equal(taken.at(-1).type, "cmd-4");
});
