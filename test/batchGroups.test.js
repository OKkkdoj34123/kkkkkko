import assert from "node:assert/strict";
import { test } from "node:test";
import {
  batchDelayMs,
  chunkByPlan,
  normalizeBatchConfig,
  planBatches,
  shouldPauseAfter,
} from "../src/utils/batch/batchGroups.js";

test("23 accounts with batch size 5 become five batches", () => {
  const { batches } = planBatches(23, { batchSize: 5, groupDelaySec: 20 });
  assert.equal(batches.length, 5);
  assert.deepEqual(
    batches.map((batch) => [batch.start, batch.end]),
    [
      [0, 5],
      [5, 10],
      [10, 15],
      [15, 20],
      [20, 23],
    ],
  );
});

test("group delay is applied between batches but not before the first one", () => {
  const { batches } = planBatches(12, { batchSize: 5, groupDelaySec: 20 });
  assert.deepEqual(
    batches.map((batch) => batch.delayBeforeMs),
    [0, 20000, 20000],
  );
});

test("the rolling pause fires every N accounts whatever the batch size is", () => {
  const cases = [
    { batchSize: 5, every: 3, expected: [3, 6, 9, 12, 15, 18] },
    { batchSize: 10, every: 4, expected: [4, 8, 12, 16, 20] },
    { batchSize: 3, every: 5, expected: [5, 10, 15, 20] },
  ];
  for (const { batchSize, every, expected } of cases) {
    const settings = {
      batchSize,
      batchDelayEvery: every,
      batchDelaySec: 30,
      enableBatchDelay: true,
    };
    const marks = [];
    for (let i = 1; i <= 20; i += 1)
      if (shouldPauseAfter(i, settings)) marks.push(i);
    assert.deepEqual(marks, expected, `batchSize=${batchSize} every=${every}`);
  }
});

test("the rolling pause can be disabled or set to zero seconds", () => {
  assert.equal(
    shouldPauseAfter(5, { batchDelayEvery: 5, enableBatchDelay: false }),
    false,
  );
  assert.equal(
    shouldPauseAfter(5, { batchDelayEvery: 5, batchDelaySec: 0 }),
    false,
  );
  assert.equal(shouldPauseAfter(0, { batchDelayEvery: 5 }), false);
  assert.equal(batchDelayMs({ batchDelaySec: 30 }), 30000);
  assert.equal(batchDelayMs({ batchDelaySec: 30, enableBatchDelay: false }), 0);
});

test("invalid settings fall back to safe defaults", () => {
  const config = normalizeBatchConfig({
    batchSize: 0,
    groupDelaySec: -5,
    batchDelayEvery: 0,
    batchDelaySec: -1,
  });
  assert.equal(config.batchSize, 5);
  assert.equal(config.groupDelaySec, 0);
  assert.equal(config.batchDelayEvery, 5);
  assert.equal(config.batchDelaySec, 0);
});

test("zero accounts produce no batches and chunkByPlan keeps items intact", () => {
  assert.deepEqual(planBatches(0).batches, []);
  const { groups, config } = chunkByPlan(["a", "b", "c"], { batchSize: 2 });
  assert.deepEqual(
    groups.map((group) => group.items),
    [["a", "b"], ["c"]],
  );
  assert.equal(config.batchSize, 2);
});

test("total delay only counts inter-batch waits", () => {
  const plan = planBatches(15, {
    batchSize: 5,
    groupDelaySec: 10,
    batchDelayEvery: 5,
    batchDelaySec: 30,
  });
  assert.equal(plan.totalDelayMs, 20000);
});
