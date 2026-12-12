import assert from "node:assert/strict";
import { test } from "node:test";
import {
  connectionQueue,
  createConnectionManager,
  resetConnectionBudget,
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
