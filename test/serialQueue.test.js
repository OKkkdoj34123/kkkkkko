import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSerialQueue,
  QUEUE_ITEM_STATUS,
} from "../src/utils/batch/serialQueue.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("task B waits for task A and runs in FIFO order", async () => {
  const order = [];
  const queue = createSerialQueue();
  let releaseA;
  const aDone = new Promise((resolve) => {
    releaseA = resolve;
  });

  queue.enqueue({
    key: "A",
    name: "A",
    run: async () => {
      order.push("A-start");
      await aDone;
      order.push("A-end");
    },
  });

  await tick();
  assert.equal(queue.snapshot().current.name, "A");

  const resultB = queue.enqueue({
    key: "B",
    name: "B",
    run: async () => {
      order.push("B-start");
      order.push("B-end");
    },
  });
  assert.equal(resultB.status, QUEUE_ITEM_STATUS.PENDING);
  assert.equal(resultB.position, 2);

  await tick();
  assert.deepEqual(order, ["A-start"]);

  releaseA();
  await queue.whenIdle();
  assert.deepEqual(order, ["A-start", "A-end", "B-start", "B-end"]);
});

test("a duplicate key is ignored while it is queued or running", async () => {
  const events = [];
  const queue = createSerialQueue({
    onEvent: (event) => events.push(event.type),
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  queue.enqueue({ key: "daily", name: "日常", run: () => gate });
  await tick();

  const duplicate = queue.enqueue({
    key: "daily",
    name: "日常",
    run: async () => {},
  });
  assert.equal(duplicate.status, QUEUE_ITEM_STATUS.SKIPPED);
  assert.ok(events.includes("duplicate"));
  release();
  await queue.whenIdle();
});

test("a failing task does not block the following one", async () => {
  const queue = createSerialQueue();
  const done = [];
  queue.enqueue({
    key: "A",
    name: "A",
    run: async () => {
      throw new Error("boom");
    },
  });
  queue.enqueue({
    key: "B",
    name: "B",
    run: async () => done.push("B"),
  });
  await queue.whenIdle();
  assert.deepEqual(done, ["B"]);
});

test("cancelPending reports how many waiting tasks were dropped", async () => {
  const queue = createSerialQueue();
  let release;
  queue.enqueue({
    key: "A",
    name: "A",
    run: () => new Promise((resolve) => (release = resolve)),
  });
  await tick();
  queue.enqueue({ key: "B", name: "B", run: async () => {} });
  queue.enqueue({ key: "C", name: "C", run: async () => {} });
  assert.equal(queue.pendingCount, 2);
  assert.equal(queue.cancelPending("已取消"), 2);
  release();
  await queue.whenIdle();
  assert.equal(queue.pendingCount, 0);
});

test("stop prevents further execution until resume", async () => {
  const queue = createSerialQueue();
  queue.stop();
  queue.enqueue({ key: "A", name: "A", run: async () => {} });
  await tick();
  assert.equal(queue.isBusy, true);
  queue.cancelPending();
  queue.resume();
  let ran = false;
  queue.enqueue({
    key: "B",
    name: "B",
    run: async () => {
      ran = true;
    },
  });
  await queue.whenIdle();
  assert.equal(ran, true);
});

test("a task reporting skipped is not counted as done", async () => {
  const events = [];
  const queue = createSerialQueue({
    onEvent: (event) => events.push(event.type),
  });
  queue.enqueue({
    key: "A",
    name: "A",
    run: async () => ({ status: "skipped", reason: "没有可用账号" }),
  });
  await queue.whenIdle();
  assert.deepEqual(events, ["enqueue", "start", "skipped"]);
});
