import assert from "node:assert/strict";
import { test } from "node:test";
import {
  closeConnectionIfUnused,
  isConnectionRetained,
  listConnectionOwners,
  releaseConnectionToken,
  resetConnectionRefs,
  retainConnection,
} from "../src/utils/connectionLifecycle.js";

const fakeStore = () => {
  const closed = [];
  return {
    closed,
    closeWebSocketConnection(tokenId) {
      closed.push(tokenId);
    },
  };
};

test("a connection is only closed when the last owner releases it", () => {
  resetConnectionRefs();
  const store = fakeStore();
  retainConnection("acc", "push");
  retainConnection("acc", "daily");

  assert.equal(closeConnectionIfUnused(store, "acc", "daily"), false);
  assert.deepEqual(store.closed, []);
  assert.equal(isConnectionRetained("acc"), true);

  assert.equal(closeConnectionIfUnused(store, "acc", "push"), true);
  assert.deepEqual(store.closed, ["acc"]);
  assert.equal(isConnectionRetained("acc"), false);
});

test("releasing an unregistered token is treated as safe to close", () => {
  resetConnectionRefs();
  const store = fakeStore();
  const result = releaseConnectionToken("ghost", "push");
  assert.deepEqual(result, { remaining: 0, canClose: true });
  assert.equal(closeConnectionIfUnused(store, "ghost", "push"), true);
  assert.deepEqual(store.closed, ["ghost"]);
});

test("the same owner retaining twice does not double count", () => {
  resetConnectionRefs();
  retainConnection("acc", "push");
  assert.equal(retainConnection("acc", "push"), 1);
  assert.deepEqual(listConnectionOwners("acc"), ["push"]);
  const result = releaseConnectionToken("acc", "push");
  assert.equal(result.canClose, true);
});

test("closing tolerates a store without the close method", () => {
  resetConnectionRefs();
  retainConnection("acc", "push");
  assert.equal(closeConnectionIfUnused({}, "acc", "push"), true);
});
