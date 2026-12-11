import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadDailyTaskConfig,
  validateDailyTaskConfig,
} from "../src/utils/dailyTaskState.js";
import {
  isUsableTaskConfigSnapshot,
  readCachedTaskConfig,
  resetTaskConfigCache,
  writeCachedTaskConfig,
} from "../src/utils/taskConfigCache.js";

function officialConfig() {
  return {
    DailyTaskConf: {
      1: { id: 1, completeCondition: 6, completeValue: 3 },
      2: { id: 2, completeCondition: 13, completeValue: 1 },
    },
    DayLimitConf: { 1: { id: 1, limit: 20 } },
    WeekLimitConf: { 1: { id: 1, limit: 100 } },
    ConstantConf: { stayRewardTime: 5 },
  };
}

const storeFor = (versionByToken) => ({
  async sendMessageWithPromise(tokenId) {
    return { dataBundleVer: versionByToken[tokenId] };
  },
});

const okFetch = async () => ({ ok: true, json: async () => officialConfig() });
const missingFetch = async () => ({ ok: false, status: 404 });

test("a failed CDN read keeps the run alive from the last validated snapshot only when allowed", async () => {
  resetTaskConfigCache();
  const store = storeFor({ first: "snap-v1", second: "snap-v2" });

  const fresh = await loadDailyTaskConfig(store, "first", okFetch);
  assert.equal(fresh.degraded, undefined);
  assert.equal(fresh.configVersion, "snap-v1");
  assert.equal(fresh.hangUpClaimInterval, 5000);
  assert.equal(
    isUsableTaskConfigSnapshot(
      await readCachedTaskConfig().then((s) => s?.config),
    ),
    true,
  );

  // Default behaviour still fails loudly: uncertain data must not be trusted.
  await assert.rejects(
    loadDailyTaskConfig(store, "second", missingFetch),
    /官方任务配置读取失败/,
  );

  const degraded = await loadDailyTaskConfig(store, "second", missingFetch, {
    allowCachedConfig: true,
  });
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.configSource, "cache");
  assert.equal(degraded.configVersion, "snap-v1");
  assert.match(degraded.degradedReason, /官方任务配置读取失败/);
  assert.deepEqual(degraded.tasks, fresh.tasks);
  assert.deepEqual(degraded.weeklyRewards, fresh.weeklyRewards);
  resetTaskConfigCache();
});

test("snapshot validation rejects collections that could schedule wrong commands", () => {
  const valid = validateDailyTaskConfig(officialConfig());
  assert.equal(isUsableTaskConfigSnapshot(valid), true);
  assert.equal(isUsableTaskConfigSnapshot({ ...valid, tasks: [] }), false);
  assert.equal(
    isUsableTaskConfigSnapshot({
      ...valid,
      tasks: [
        { id: 1, completeCondition: 6, completeValue: 3 },
        { id: 2, completeCondition: 7, completeValue: 1 },
      ],
    }),
    true,
  );
  assert.equal(
    isUsableTaskConfigSnapshot({
      ...valid,
      tasks: [
        { id: 1, completeCondition: 6, completeValue: 3 },
        { id: 1, completeCondition: 7, completeValue: 1 },
      ],
    }),
    false,
  );
  assert.equal(
    isUsableTaskConfigSnapshot({
      ...valid,
      dailyRewards: [{ id: 0, limit: 10 }],
    }),
    false,
  );
  assert.equal(
    isUsableTaskConfigSnapshot({ ...valid, hangUpClaimInterval: -1 }),
    false,
  );
  assert.equal(isUsableTaskConfigSnapshot(null), false);
});

test("a snapshot written without a validated shape is ignored", async () => {
  resetTaskConfigCache();
  await writeCachedTaskConfig({
    config: { tasks: [{ id: 1 }] },
    version: "bad",
  });
  assert.equal(await readCachedTaskConfig(), null);
  resetTaskConfigCache();
});
