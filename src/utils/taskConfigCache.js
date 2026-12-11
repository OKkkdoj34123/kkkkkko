/**
 * Persist the *validated task subset* of the official config, not the 15 MB bundle.
 *
 * Why: the daily-task definitions only need four tables (task targets, daily and
 * weekly point rewards, hang-up claim interval). Keeping that compact snapshot in
 * IndexedDB lets a later run start instantly and still execute when the CDN is
 * unreachable. Role progress is never cached — it must come from a live response.
 */

import { getKV, setKV } from "./tokenDb.js";

const CACHE_KEY = "officialTaskConfig.v1";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** @type {{config: object, version: string, savedAt: number} | null} */
let memorySnapshot = null;

const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

const hasValidRewards = (rewards) =>
  Array.isArray(rewards) &&
  rewards.length > 0 &&
  rewards.every(
    (reward) =>
      isPositiveInteger(reward?.id) &&
      Number.isFinite(reward?.limit) &&
      reward.limit >= 0,
  ) &&
  new Set(rewards.map((reward) => reward.id)).size === rewards.length;

/**
 * @param {unknown} config Candidate task subset.
 * @returns {boolean} Whether the subset can drive daily tasks safely.
 */
export function isUsableTaskConfigSnapshot(config) {
  if (!config || typeof config !== "object") return false;
  const tasks = config.tasks;
  if (
    !Array.isArray(tasks) ||
    tasks.length === 0 ||
    !tasks.every(
      (task) =>
        isPositiveInteger(task?.id) &&
        isPositiveInteger(task?.completeCondition) &&
        isPositiveInteger(task?.completeValue),
    ) ||
    new Set(tasks.map((task) => task.id)).size !== tasks.length ||
    new Set(tasks.map((task) => task.completeCondition)).size !== tasks.length
  )
    return false;
  if (!hasValidRewards(config.dailyRewards)) return false;
  if (!hasValidRewards(config.weeklyRewards)) return false;
  return (
    config.hangUpClaimInterval === undefined ||
    (Number.isFinite(config.hangUpClaimInterval) &&
      config.hangUpClaimInterval > 0)
  );
}

function normalizeSnapshot(value, fallbackVersion = "") {
  if (!value || typeof value !== "object") return null;
  if (!isUsableTaskConfigSnapshot(value.config)) return null;
  const savedAt = Number.isFinite(value.savedAt) ? value.savedAt : 0;
  if (savedAt && Date.now() - savedAt > MAX_AGE_MS) return null;
  return {
    config: value.config,
    version:
      typeof value.version === "string" && value.version
        ? value.version
        : fallbackVersion,
    savedAt,
  };
}

/**
 * Read the last validated snapshot.
 * Falls back to the in-memory copy when IndexedDB is unavailable or empty.
 * @returns {Promise<{config: object, version: string, savedAt: number} | null>} Snapshot or null.
 */
export async function readCachedTaskConfig() {
  if (memorySnapshot) return memorySnapshot;
  if (typeof indexedDB === "undefined") return null;
  try {
    const stored = normalizeSnapshot(await getKV(CACHE_KEY));
    if (stored) memorySnapshot = stored;
    return stored;
  } catch (error) {
    console.warn("读取官方任务配置缓存失败:", error?.message || error);
    return null;
  }
}

/**
 * Store the validated snapshot. Storage failures are non-fatal.
 * @param {object} options Snapshot inputs.
 * @param {object} options.config Validated task subset.
 * @param {string} options.version Resolved config version.
 * @returns {Promise<void>} Resolves even when persistence is unavailable.
 */
export async function writeCachedTaskConfig({ config, version }) {
  if (!isUsableTaskConfigSnapshot(config)) return;
  const snapshot = {
    config,
    version: typeof version === "string" ? version : "",
    savedAt: Date.now(),
  };
  memorySnapshot = snapshot;
  if (typeof indexedDB === "undefined") return;
  try {
    await setKV(CACHE_KEY, snapshot);
  } catch (error) {
    console.warn("写入官方任务配置缓存失败:", error?.message || error);
  }
}

/** Test helper: clear the in-memory copy between cases. */
export function resetTaskConfigCache() {
  memorySnapshot = null;
}
