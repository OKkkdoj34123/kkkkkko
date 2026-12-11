import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chunkByPlan,
  normalizeBatchConfig,
  planBatches,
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
  const { batches } = planBatches(12, {
    batchSize: 5,
    groupDelaySec: 20,
    enableBatchDelay: false,
  });
  assert.deepEqual(
    batches.map((batch) => batch.delayBeforeMs),
    [0, 20000, 20000],
  );
});

test("the extra batch delay is added when the processed count hits every N", () => {
  const { batches } = planBatches(15, {
    batchSize: 5,
    groupDelaySec: 20,
    batchDelayEvery: 5,
    batchDelaySec: 30,
    enableBatchDelay: true,
  });
  // 第二批开始前已处理 5 个 -> 20s + 30s；第三批开始前 10 个 -> 同上
  assert.deepEqual(
    batches.map((batch) => batch.delayBeforeMs),
    [0, 50000, 50000],
  );
});

test("the extra delay is skipped when disabled", () => {
  const { batches } = planBatches(15, {
    batchSize: 5,
    groupDelaySec: 20,
    batchDelayEvery: 5,
    batchDelaySec: 30,
    enableBatchDelay: false,
  });
  assert.deepEqual(
    batches.map((batch) => batch.delayBeforeMs),
    [0, 20000, 20000],
  );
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

test("total delay is the sum of per-batch delays", () => {
  const plan = planBatches(15, {
    batchSize: 5,
    groupDelaySec: 10,
    batchDelayEvery: 5,
    batchDelaySec: 0,
  });
  assert.equal(plan.totalDelayMs, 20000);
});
