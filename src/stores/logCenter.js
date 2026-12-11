/**
 * 全局日志中心（Vue 侧）。
 *
 * 推关页、批量日常页、定时调度器都写这里，切换页面不会丢日志，
 * 并在 IndexedDB 落盘一份，刷新后仍可回看。
 */

import { computed, ref } from "vue";
import {
  createLogRing,
  LOG_CATEGORY,
  LOG_CATEGORY_LABELS,
  LOG_LEVEL,
} from "@/utils/logCenterCore";
import { getKV, setKV } from "@/utils/tokenDb";

const CACHE_KEY = "globalLogCenter.v1";
const PERSIST_LIMIT = 500;
const PERSIST_DEBOUNCE_MS = 5000;

const ring = createLogRing({ capacity: 2000 });

/** 供模板使用的响应式副本（环形缓冲本身保持纯函数）。 */
export const logEntries = ref([]);
export const logStats = ref(ring.stats());
export const logRestored = ref(false);

let persistTimer = null;
let hydrating = false;

const sync = () => {
  logEntries.value = ring.all();
  logStats.value = ring.stats();
};

// 高频日志（推关每场数条）下避免每条都整表复制：150ms 合并一次刷新。
let syncTimer = null;
const scheduleSync = () => {
  if (syncTimer) return;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    sync();
  }, 150);
};

const persist = () => {
  if (typeof indexedDB === "undefined") return;
  try {
    const payload = {
      savedAt: Date.now(),
      entries: ring
        .all()
        .slice(-PERSIST_LIMIT)
        .map((entry) => ({
          ts: entry.ts,
          category: entry.category,
          level: entry.level,
          tokenId: entry.tokenId,
          tokenName: entry.tokenName,
          message: entry.message,
        })),
    };
    void setKV(CACHE_KEY, payload);
  } catch (error) {
    console.warn("全局日志落盘失败:", error?.message || error);
  }
};

const schedulePersist = () => {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persist();
  }, PERSIST_DEBOUNCE_MS);
};

/**
 * 写入一条全局日志。
 * @param {object} entry 日志内容。
 * @param {string} entry.category push/daily/schedule。
 * @param {string} [entry.level] info/success/warning/error。
 * @param {string} [entry.tokenId] 账号 id。
 * @param {string} [entry.tokenName] 账号名。
 * @param {string} entry.message 文本。
 * @returns {object} 写入后的条目。
 */
export function pushGlobalLog(entry) {
  if (hydrating) return null;
  const normalized = ring.push(entry);
  scheduleSync();
  schedulePersist();
  return normalized;
}

/** 便捷包装：推关日志。 */
export const pushPushLog = (entry) =>
  pushGlobalLog({ ...entry, category: LOG_CATEGORY.PUSH });

/** 便捷包装：日常日志。 */
export const pushDailyLog = (entry) =>
  pushGlobalLog({ ...entry, category: LOG_CATEGORY.DAILY });

/** 便捷包装：定时任务日志。 */
export const pushScheduleLog = (entry) =>
  pushGlobalLog({ ...entry, category: LOG_CATEGORY.SCHEDULE });

/** 清空全局日志（同时清掉落盘副本）。 */
export function clearGlobalLogs() {
  ring.clear();
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  sync();
  if (typeof indexedDB !== "undefined") {
    try {
      void setKV(CACHE_KEY, { savedAt: Date.now(), entries: [] });
    } catch {
      // 清空失败不影响内存日志。
    }
  }
}

/** 导出文本。 */
export function exportGlobalLogs(filter = {}) {
  return ring.toText(filter);
}

/** 按条件查询。 */
export function queryGlobalLogs(filter = {}) {
  return ring.query(filter);
}

/** 从 IndexedDB 恢复上次日志（只恢复一次）。 */
export async function hydrateGlobalLogs() {
  if (logRestored.value) return;
  logRestored.value = true;
  if (typeof indexedDB === "undefined") return;
  try {
    const stored = await getKV(CACHE_KEY);
    const entries = Array.isArray(stored?.entries) ? stored.entries : [];
    if (!entries.length) return;
    hydrating = true;
    for (const entry of entries)
      ring.push({ ...entry, ts: entry.ts || Date.now() });
    hydrating = false;
    sync();
  } catch (error) {
    hydrating = false;
    console.warn("恢复全局日志失败:", error?.message || error);
  }
}

/** 分类选项（给筛选器用）。 */
export const logCategoryOptions = computed(() =>
  Object.entries(LOG_CATEGORY_LABELS).map(([value, label]) => ({
    value,
    label,
  })),
);

export { LOG_CATEGORY, LOG_CATEGORY_LABELS, LOG_LEVEL };
