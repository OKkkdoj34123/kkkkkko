import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { loadModule } from "./helpers/loadModule.js";

const lifecycleModule = await loadModule(
  new URL("../src/utils/connectionLifecycle.js", import.meta.url),
);
const connectionModule = await loadModule(
  new URL("../src/utils/batch/connectionManager.js", import.meta.url),
  { "../connectionLifecycle.js": lifecycleModule },
);

const component = await readFile(
  new URL("../src/views/BatchDailyTasks.vue", import.meta.url),
  "utf8",
);
const script = component.match(/<script setup[^>]*>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, "BatchDailyTasks must contain a setup script");
const source = ts.createSourceFile(
  "BatchDailyTasks.js",
  script,
  ts.ScriptTarget.Latest,
  true,
);
const names = new Set([
  "connectionManager",
  "waitForConnectionSlot",
  "releaseConnectionSlot",
  "ensureConnection",
  "sleep",
  "waitWithStop",
  "runDailyForToken",
  "runBatchSession",
  "startBatch",
  "startBatchInGroups",
]);

/** Collect the identifiers bound by a declaration, including destructuring. */
function boundNames(declaration) {
  if (ts.isIdentifier(declaration.name))
    return [declaration.name.getText(source)];
  return (declaration.name.elements || [])
    .map((element) => element.name)
    .filter((name) => name && ts.isIdentifier(name))
    .map((name) => name.getText(source));
}

const declarations = source.statements
  .filter(
    (statement) =>
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some((declaration) =>
        boundNames(declaration).some((name) => names.has(name)),
      ),
  )
  .map((statement) => statement.getText(source))
  .join("\n");

/** Run the component's actual batch orchestration with isolated transports and refs. */
function fixture({
  connected = true,
  connectionSucceeds = true,
  runError = null,
  incomplete = 0,
} = {}) {
  const logs = [];
  const state = { runs: 0, closed: 0, connected };
  // 共享连接预算：每个用例重置为「批量已占 1 个槽位」。
  connectionModule.resetConnectionBudget({
    used: { batch: 1 },
    quotas: { batch: 2 },
  });
  lifecycleModule.resetConnectionRefs();
  const context = {
    createConnectionManager: connectionModule.createConnectionManager,
    connectionQueue: connectionModule.connectionQueue,
    retainConnection: lifecycleModule.retainConnection,
    releaseConnectionToken: lifecycleModule.releaseConnectionToken,
    closeConnectionIfUnused: (_store, tokenId, owner) =>
      lifecycleModule.closeConnectionIfUnused(
        context.tokenStore,
        tokenId,
        owner,
      ),
    batchLeaderLock: {
      acquire: () => true,
      release: () => {},
      isLeader: () => true,
    },
    runtimeCoordinator: {
      snapshot: () => ({ taskRunning: null }),
      markTaskStart() {},
      markTaskEnd() {},
      markPushStart() {},
      markPushEnd() {},
      setScheduledTimes() {},
      canPush: () => ({
        allowed: true,
        reason: "",
        window: "idle",
        remainingMs: null,
      }),
    },
    chunkByPlan: (items, config) => ({
      config,
      groups: [
        {
          index: 0,
          delayBeforeMs: 0,
          items: Array.isArray(items) ? items.slice() : [],
        },
      ],
    }),
    selectedTokens: { value: ["account-a"] },
    tokens: {
      value: [{ id: "account-a", name: "Test account", token: "fixture" }],
    },
    tokenStatus: { value: {} },
    isRunning: { value: false },
    shouldStop: { value: false },
    currentRunningTokenId: { value: null },
    batchSettings: {
      maxActive: 2,
      reconnectDelay: 0,
      commandDelay: 0,
      taskDelay: 0,
      connectionTimeout: 1,
    },
    addLog: (log) => logs.push(log),
    message: { info() {}, warning() {}, success() {} },
    setTimeout: (callback) => {
      callback();
    },
    tokenStore: {
      getWebSocketStatus: () =>
        state.connected ? "connected" : "disconnected",
      createWebSocketConnection() {
        if (connectionSucceeds) state.connected = true;
      },
      closeWebSocketConnection() {
        state.closed++;
        state.connected = false;
      },
      sendMessageWithPromise: async () => ({}),
    },
    DailyTaskRunner: class {
      async run() {
        state.runs++;
        if (runError) throw runError;
        return { incomplete };
      }
    },
  };
  vm.createContext(context);
  vm.runInContext(
    `${declarations}\nglobalThis.api = { startBatch, startBatchInGroups, waitForConnectionSlot: connectionManager.waitForConnectionSlot };`,
    context,
  );
  return {
    context,
    state,
    logs,
    connectionQueue: connectionModule.connectionQueue,
    ...context.api,
  };
}

test("batch rate-limit failure executes once and preserves another caller's connection and slot", async () => {
  const f = fixture({ runError: new Error("200400 操作太快") });
  await f.startBatch();
  assert.equal(f.state.runs, 1);
  assert.equal(f.state.closed, 0);
  assert.equal(f.connectionQueue.active, 1);
  assert.equal(f.context.tokenStatus.value["account-a"], "failed");
  assert.equal(f.context.isRunning.value, false);
});

test("failed connection releases its slot once without releasing another account's slot", async () => {
  const f = fixture({ connected: false, connectionSucceeds: false });
  await f.startBatch();
  assert.equal(f.state.runs, 0);
  assert.equal(f.connectionQueue.active, 1);
  assert.equal(f.context.tokenStatus.value["account-a"], "failed");
  assert.equal(f.context.isRunning.value, false);
});

test("batch releases the new connection it owns and respects the runner's pending result", async () => {
  const f = fixture({ connected: false, incomplete: 2 });
  await f.startBatch();
  assert.equal(f.state.runs, 1);
  assert.equal(f.state.closed, 1);
  assert.equal(f.connectionQueue.active, 1);
  assert.equal(f.context.tokenStatus.value["account-a"], "pending");
});

test("stop while waiting for a connection slot does not acquire a slot", async () => {
  const f = fixture();
  connectionModule.resetConnectionBudget({
    used: { batch: 2 },
    quotas: { batch: 2 },
  });
  f.context.shouldStop.value = true;
  await assert.rejects(
    f.waitForConnectionSlot(),
    (error) => error.interrupted === true,
  );
  assert.equal(f.connectionQueue.active, 2);
});
