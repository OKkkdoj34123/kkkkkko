import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acquireConnectionSlot,
  acquireConnectPermit,
  connectionQueue,
  createConnectionManager,
  getConnectionBudget,
  releaseConnectionSlot,
  releaseConnectPermit,
  resetConnectionBudget,
  setConnectConcurrency,
  touchConnectionSlot,
} from "../src/utils/batch/connectionManager.js";

/**
 * Build a manager with a controllable transport.
 * @param {object} [options] Connection behaviour for the fake transport.
 * @param {boolean} [options.connected] Whether the account starts connected.
 * @param {boolean} [options.connectSucceeds] Whether a new socket reaches connected.
 * @param {number} [options.maxActive] Concurrent connection slot limit.
 * @returns {object} Manager plus recorded state.
 */
function setup({
  connected = false,
  connectSucceeds = true,
  maxActive = 2,
} = {}) {
  const state = { connected, closed: 0, created: 0, logs: [] };
  resetConnectionBudget({ quotas: { batch: maxActive } });
  const tokenStore = {
    getWebSocketStatus: () => (state.connected ? "connected" : "idle"),
    createWebSocketConnection() {
      state.created++;
      if (connectSucceeds) state.connected = true;
    },
    closeWebSocketConnection() {
      state.closed++;
      state.connected = false;
    },
    sendMessageWithPromise: async () => ({}),
    setBattleVersion() {},
  };
  const manager = createConnectionManager({
    tokenStore,
    batchSettings: {
      maxActive,
      reconnectDelay: 0,
      connectionTimeout: 2,
    },
    addLog: (log) => state.logs.push(log),
    shouldStop: () => state.stopped === true,
  });
  const tokens = { value: [{ id: "a", name: "Account A", token: "t" }] };
  return { manager, tokenStore, state, tokens };
}

test("an already connected account does not take a queue slot", async () => {
  const { manager, state, tokens } = setup({ connected: true });
  await manager.ensureConnection("a", tokens);
  assert.equal(connectionQueue.active, 0);
  assert.equal(state.closed, 0);
  assert.equal(state.created, 0);
});

test("a new connection keeps its slot until the caller releases it", async () => {
  const { manager, state, tokens } = setup();
  const changes = [];
  await manager.ensureConnection("a", tokens, 2, (owned) =>
    changes.push(owned),
  );
  assert.equal(connectionQueue.active, 1);
  assert.deepEqual(changes, [true]);
  manager.releaseConnectionSlot();
  assert.equal(connectionQueue.active, 0);
  assert.equal(state.closed, 0);
});

test("a failed connection closes the socket and releases its slot exactly once", async () => {
  const { manager, state, tokens } = setup({ connectSucceeds: false });
  const changes = [];
  await assert.rejects(
    manager.ensureConnection("a", tokens, 1, (owned) => changes.push(owned)),
    /连接失败/,
  );
  // One close before the retry, one on final cleanup.
  assert.equal(state.closed, 2);
  assert.equal(connectionQueue.active, 0);
  assert.deepEqual(changes, [true, false]);
});

test("release never drives the shared counter below zero", () => {
  const { manager } = setup();
  manager.releaseConnectionSlot();
  manager.releaseConnectionSlot();
  assert.equal(connectionQueue.active, 0);
});

test("stop cancels a queued connection instead of waiting forever", async () => {
  const { manager, state, tokens } = setup({ maxActive: 2 });
  resetConnectionBudget({ used: { batch: 2 }, quotas: { batch: 2 } });
  state.stopped = true;
  await assert.rejects(
    manager.waitForConnectionSlot(),
    (error) => error.interrupted === true,
  );
  assert.equal(connectionQueue.active, 2);

  await assert.rejects(
    manager.ensureConnection("a", tokens),
    (error) => error.interrupted === true,
  );
  assert.equal(state.created, 0);
  assert.equal(connectionQueue.active, 2);
});

test("a missing token is reported before any connection attempt", async () => {
  const { manager, state, tokens } = setup();
  await assert.rejects(
    manager.ensureConnection("missing", tokens),
    /Token not found/,
  );
  assert.equal(state.created, 0);
  assert.equal(connectionQueue.active, 0);
});

test("a page may borrow spare global slots while the other side is idle", async () => {
  resetConnectionBudget({
    globalMax: 3,
    quotas: { push: 1, batch: 2 },
    used: { push: 0, batch: 0 },
  });
  assert.equal(await acquireConnectionSlot({ owner: "push" }), 1);
  assert.equal(
    await acquireConnectionSlot({ owner: "push" }),
    2,
    "空闲的对方配额应可被借用",
  );
  assert.equal(await acquireConnectionSlot({ owner: "push" }), 3);
  assert.equal(getConnectionBudget().used.push, 3);

  // 全局已满 → 继续申请必须排队，释放一个后放行
  let granted = false;
  const pending = acquireConnectionSlot({ owner: "batch" }).then(() => {
    granted = true;
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(granted, false, "全局已满时应排队");
  releaseConnectionSlot("push");
  await pending;
  assert.equal(granted, true);
  releaseConnectionSlot("push");
  releaseConnectionSlot("push");
  releaseConnectionSlot("batch");
});

test("the connect gate limits simultaneous handshakes", async () => {
  setConnectConcurrency(1);
  await acquireConnectPermit();
  let second = false;
  const pending = acquireConnectPermit().then(() => {
    second = true;
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(second, false);
  releaseConnectPermit();
  await pending;
  releaseConnectPermit();
  setConnectConcurrency(2);
});

test("releasing twice is idempotent and does not free another account's slot", async () => {
  resetConnectionBudget({
    quotas: { push: 4, batch: 4 },
    used: { push: 0, batch: 0 },
  });
  await acquireConnectionSlot({ owner: "push", tokenId: "A" });
  await acquireConnectionSlot({ owner: "push", tokenId: "B" });
  releaseConnectionSlot("push", "A");
  releaseConnectionSlot("push", "A");
  const snapshot = getConnectionBudget();
  assert.equal(snapshot.used.push, 1, "重复释放不应把 B 的槽位一起释放");
  releaseConnectionSlot("push", "B");
  assert.equal(getConnectionBudget().used.push, 0);
});

test("touching a slot keeps it alive, unknown tokens return false", async () => {
  resetConnectionBudget({
    quotas: { push: 2, batch: 2 },
    used: { push: 0, batch: 0 },
  });
  await acquireConnectionSlot({ owner: "push", tokenId: "A" });
  assert.equal(touchConnectionSlot("push", "A"), true);
  assert.equal(touchConnectionSlot("push", "missing"), false);
  releaseConnectionSlot("push", "A");
});

test("a slot acquired with a token id is released by the same id", async () => {
  resetConnectionBudget({
    quotas: { push: 2, batch: 2 },
    used: { push: 0, batch: 0 },
  });
  resetConnectionBudget({ quotas: { push: 2, batch: 2 } });
  await acquireConnectionSlot({ owner: "push", tokenId: "A" });
  await acquireConnectionSlot({ owner: "push", tokenId: "B" });
  assert.equal(getConnectionBudget().used.push, 2);
  releaseConnectionSlot("push", "A");
  assert.equal(getConnectionBudget().used.push, 1, "按账号释放只应减少一格");
  releaseConnectionSlot("push", "B");
  assert.equal(getConnectionBudget().used.push, 0);
});

test("releasing an unknown token id does not corrupt the counter", async () => {
  resetConnectionBudget({ quotas: { push: 2, batch: 2 } });
  await acquireConnectionSlot({ owner: "push", tokenId: "A" });
  releaseConnectionSlot("push", "ghost");
  assert.equal(
    getConnectionBudget().used.push,
    1,
    "未知账号释放应幂等无副作用",
  );
  releaseConnectionSlot("push", "A");
});

test("queued handshakes are visible and released permits leave no residue", async () => {
  setConnectConcurrency(1);
  await acquireConnectPermit();
  const pending = acquireConnectPermit();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(
    getConnectionBudget().connect.waiters,
    1,
    "排队数应可被界面读到",
  );
  releaseConnectPermit();
  await pending;
  assert.equal(getConnectionBudget().connect.waiters, 0);
  assert.equal(getConnectionBudget().connect.active, 1);
  releaseConnectPermit();
  assert.equal(getConnectionBudget().connect.active, 0);
  setConnectConcurrency(2);
});

test("a cancelled waiter decrements the queue without granting", async () => {
  setConnectConcurrency(1);
  await acquireConnectPermit();
  let stopped = false;
  const pending = acquireConnectPermit({ shouldStop: () => stopped }).catch(
    (error) => error,
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(getConnectionBudget().connect.waiters, 1);
  stopped = true;
  const error = await pending;
  assert.equal(error.interrupted, true);
  assert.equal(getConnectionBudget().connect.waiters, 0);
  releaseConnectPermit();
  setConnectConcurrency(2);
});

test("batch tasks never exceed maxActive even when push is idle", async () => {
  resetConnectionBudget({
    globalMax: 8,
    quotas: { push: 4, batch: 4 },
    used: { push: 0, batch: 0 },
  });
  for (let i = 0; i < 4; i += 1)
    await acquireConnectionSlot({ owner: "batch", tokenId: `b${i}` });
  assert.equal(getConnectionBudget().used.batch, 4);
  let granted = false;
  const pending = acquireConnectionSlot({ owner: "batch", tokenId: "b5" }).then(
    () => {
      granted = true;
    },
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(granted, false, "第 5 个账号必须排队，不能借用全局剩余槽位");
  assert.equal(connectionQueue.active, 4);
  releaseConnectionSlot("batch");
  await pending;
  assert.equal(getConnectionBudget().used.batch, 4);
});
