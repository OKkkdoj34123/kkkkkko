/**
 * 账号级轮转调度器（纯逻辑）。
 *
 * 解决的问题：50 个账号共享 N 个连接槽时，谁先拿到就一直占着，其余账号永远排队。
 * 这里提供"时间片 + 老化（等待越久优先级越高）"的判定，页面只负责真正的连接动作。
 */

export const ROTATION_MODE = {
  OFF: "off",
  BATTLES: "battles",
  MINUTES: "minutes",
};

const normalizeMode = (mode) =>
  Object.values(ROTATION_MODE).includes(mode) ? mode : ROTATION_MODE.OFF;

/**
 * 规范化轮转配置。
 * @param {object} [config] 配置。
 * @returns {{mode: string, battles: number, minutes: number, cooldownMs: number}} 规范化结果。
 */
export function normalizeRotationConfig(config = {}) {
  return {
    mode: normalizeMode(config.mode ?? config.rotationMode),
    battles: Math.max(
      1,
      Math.floor(Number(config.battles ?? config.rotationBattles) || 5),
    ),
    minutes: Math.max(
      1,
      Number(config.minutes ?? config.rotationMinutes) || 10,
    ),
    // 让出后的冷却：避免刚让出就立刻抢回，给排队的号一个机会
    cooldownMs: Math.max(
      0,
      Number(config.cooldownMs ?? config.rotationCooldownSec * 1000) || 5000,
    ),
  };
}

/**
 * 创建调度器。
 * @param {object} [options] 选项。
 * @param {Function} [options.now] 时间源（测试注入）。
 * @returns {object} 调度器。
 */
export function createAccountScheduler(options = {}) {
  const now = options.now || (() => Date.now());
  /** @type {Map<string, {lastRunAt: number, waitSince: number, runs: number, sliceStartedAt: number, sliceBattles: number, totalBattles: number}>} */
  const accounts = new Map();

  const ensure = (id) => {
    const key = String(id);
    if (!accounts.has(key))
      accounts.set(key, {
        lastRunAt: 0,
        waitSince: now(),
        runs: 0,
        sliceStartedAt: 0,
        sliceBattles: 0,
        totalBattles: 0,
      });
    return accounts.get(key);
  };

  return {
    /**
     * 登记账号（幂等）。
     * @param {string} id 账号 id。
     * @returns {void}
     */
    register(id) {
      ensure(id);
    },

    /**
     * 开始一轮执行（记录本轮起点，清空等待计时）。
     * @param {string} id 账号 id。
     * @returns {void}
     */
    begin(id) {
      const entry = ensure(id);
      entry.sliceStartedAt = now();
      entry.sliceBattles = 0;
      entry.waitSince = 0;
      entry.runs += 1;
    },

    /**
     * 记一场战斗。
     * @param {string} id 账号 id。
     * @returns {void}
     */
    noteBattle(id) {
      const entry = ensure(id);
      entry.sliceBattles += 1;
      entry.totalBattles += 1;
    },

    /**
     * 本轮是否该让出槽位。
     * @param {string} id 账号 id。
     * @param {object} config 轮转配置（会被规范化）。
     * @returns {boolean} 是否让出。
     */
    shouldRotate(id, config) {
      const settings = normalizeRotationConfig(config);
      if (settings.mode === ROTATION_MODE.OFF) return false;
      const entry = ensure(id);
      if (settings.mode === ROTATION_MODE.BATTLES)
        return entry.sliceBattles >= settings.battles;
      const elapsed = entry.sliceStartedAt ? now() - entry.sliceStartedAt : 0;
      return elapsed >= settings.minutes * 60 * 1000;
    },

    /**
     * 结束一轮（记录最后执行时间，用于老化排序）。
     * @param {string} id 账号 id。
     * @returns {void}
     */
    end(id) {
      const entry = ensure(id);
      entry.lastRunAt = now();
      entry.sliceStartedAt = 0;
      entry.sliceBattles = 0;
      entry.waitSince = now();
    },

    /**
     * 按老化顺序挑下一个该跑的账号：从未跑 > 等得最久 > 其余。
     * @param {string[]} candidates 候选账号。
     * @param {object} [pickOptions] 选项。
     * @param {number} [pickOptions.cooldownMs] 刚让出的冷却时间。
     * @returns {string|null} 选中的账号。
     */
    pickNext(candidates = [], pickOptions = {}) {
      const cooldown = Math.max(0, Number(pickOptions.cooldownMs) || 0);
      let best = null;
      let bestKey = Infinity;
      for (const id of candidates) {
        const entry = ensure(id);
        // 冷却期内不参与竞争，避免"刚让出就抢回"
        if (
          cooldown > 0 &&
          entry.lastRunAt &&
          now() - entry.lastRunAt < cooldown
        )
          continue;
        const key = entry.lastRunAt || 0;
        if (key < bestKey) {
          bestKey = key;
          best = String(id);
        }
      }
      return best;
    },

    /**
     * 账号已等待时长（未在跑时为当前时间差）。
     * @param {string} id 账号 id。
     * @returns {number} 毫秒。
     */
    waitMs(id) {
      const entry = ensure(id);
      if (!entry.waitSince) return 0;
      return Math.max(0, now() - entry.waitSince);
    },

    /**
     * 账号快照（供界面展示）。
     * @param {string} id 账号 id。
     * @returns {object} 快照。
     */
    snapshotOf(id) {
      const entry = ensure(id);
      return {
        runs: entry.runs,
        sliceBattles: entry.sliceBattles,
        totalBattles: entry.totalBattles,
        lastRunAt: entry.lastRunAt,
        waitMs: this.waitMs(id),
      };
    },

    /** 清空（停止全部推关时调用）。 */
    clear() {
      accounts.clear();
    },
  };
}
