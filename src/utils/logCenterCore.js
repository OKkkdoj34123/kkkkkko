/**
 * 全局日志中心的纯逻辑（环形缓冲 + 过滤），不依赖 Vue 与浏览器 API。
 *
 * 需求：推关页、批量日常页、定时调度器写同一份日志，且三类日志可分别查看。
 */

export const LOG_CATEGORY = {
  PUSH: "push",
  DAILY: "daily",
  SCHEDULE: "schedule",
};

export const LOG_CATEGORY_LABELS = {
  push: "推关",
  daily: "日常",
  schedule: "定时",
};

export const LOG_LEVEL = {
  INFO: "info",
  SUCCESS: "success",
  WARNING: "warning",
  ERROR: "error",
};

const DEFAULT_CAPACITY = 2000;

const normalizeEntry = (entry, seq, now) => ({
  id: `log_${seq}`,
  seq,
  ts: Number.isFinite(entry.ts) ? entry.ts : now,
  category: Object.values(LOG_CATEGORY).includes(entry.category)
    ? entry.category
    : LOG_CATEGORY.DAILY,
  level: Object.values(LOG_LEVEL).includes(entry.level)
    ? entry.level
    : LOG_LEVEL.INFO,
  tokenId: entry.tokenId ?? null,
  tokenName: entry.tokenName ?? "",
  message: String(entry.message ?? ""),
});

/**
 * @param {object} [options] 配置。
 * @param {number} [options.capacity] 保留条数。
 * @param {Function} [options.now] 时间源（测试可注入）。
 * @returns {object} 环形日志缓冲。
 */
export function createLogRing(options = {}) {
  const capacity =
    Number.isInteger(options.capacity) && options.capacity > 0
      ? options.capacity
      : DEFAULT_CAPACITY;
  const now = options.now || (() => Date.now());

  /** @type {Array<object>} */
  let entries = [];
  let seq = 0;
  let dropped = 0;

  const stats = () => {
    const byCategory = { push: 0, daily: 0, schedule: 0 };
    const byLevel = { info: 0, success: 0, warning: 0, error: 0 };
    for (const entry of entries) {
      byCategory[entry.category] += 1;
      byLevel[entry.level] += 1;
    }
    return { total: entries.length, byCategory, byLevel, dropped, capacity };
  };

  return {
    /**
     * 写入一条日志。
     * @param {object} entry 日志内容。
     * @returns {object} 规范化后的条目。
     */
    push(entry) {
      seq += 1;
      const normalized = normalizeEntry(entry, seq, now());
      entries.push(normalized);
      if (entries.length > capacity) {
        const overflow = entries.length - capacity;
        entries.splice(0, overflow);
        dropped += overflow;
      }
      return normalized;
    },

    /**
     * 查询日志。
     * @param {object} [filter] 过滤条件。
     * @param {string} [filter.category] 分类（push/daily/schedule）。
     * @param {string} [filter.level] 级别。
     * @param {string} [filter.tokenId] 账号。
     * @param {number} [filter.limit] 最近 N 条。
     * @returns {Array<object>} 命中的日志（按时间正序）。
     */
    query(filter = {}) {
      let result = entries;
      if (filter.category)
        result = result.filter((entry) => entry.category === filter.category);
      if (filter.level)
        result = result.filter((entry) => entry.level === filter.level);
      if (filter.tokenId)
        result = result.filter((entry) => entry.tokenId === filter.tokenId);
      if (Number.isInteger(filter.limit) && filter.limit > 0)
        result = result.slice(-filter.limit);
      return result.slice();
    },

    all() {
      return entries.slice();
    },

    clear() {
      entries = [];
      dropped = 0;
    },

    /** 导出为纯文本，便于复制排查。 */
    toText(filter = {}) {
      return this.query(filter)
        .map((entry) => {
          const time = new Date(entry.ts).toLocaleTimeString();
          const who = entry.tokenName ? `${entry.tokenName}: ` : "";
          const tag = LOG_CATEGORY_LABELS[entry.category] || entry.category;
          return `[${time}][${tag}] ${who}${entry.message}`;
        })
        .join("\n");
    },

    stats,
  };
}
