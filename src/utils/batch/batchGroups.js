/**
 * 分批执行规划（需求：定时任务/批量日常支持分批执行与分批延迟）。
 *
 * 语义与设置面板一致：
 * - 分批数量 batchSize：每批处理多少个账号；
 * - 组间延迟 groupDelaySec：两批之间至少等待多少秒；
 * - 分批延迟（每 N 个号延迟 M 秒）：累计处理量每到 N 的整数倍，
 *   在下一次开始前额外等待 M 秒，避免长时间高频请求。
 */

const DEFAULT_CONFIG = {
  batchSize: 5,
  groupDelaySec: 20,
  batchDelayEvery: 5,
  batchDelaySec: 30,
  enableBatchDelay: true,
};

const toPositiveInt = (value, fallback) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
};

/**
 * 规范化分批配置。
 * @param {object} [settings] 用户设置。
 * @returns {object} 可直接使用的配置。
 */
export function normalizeBatchConfig(settings = {}) {
  return {
    batchSize: toPositiveInt(settings.batchSize, DEFAULT_CONFIG.batchSize),
    groupDelaySec: Math.max(
      0,
      Number.isFinite(Number(settings.groupDelaySec))
        ? Number(settings.groupDelaySec)
        : DEFAULT_CONFIG.groupDelaySec,
    ),
    batchDelayEvery: toPositiveInt(
      settings.batchDelayEvery,
      DEFAULT_CONFIG.batchDelayEvery,
    ),
    batchDelaySec: Math.max(
      0,
      Number.isFinite(Number(settings.batchDelaySec))
        ? Number(settings.batchDelaySec)
        : DEFAULT_CONFIG.batchDelaySec,
    ),
    enableBatchDelay:
      settings.enableBatchDelay === undefined
        ? DEFAULT_CONFIG.enableBatchDelay
        : Boolean(settings.enableBatchDelay),
  };
}

/**
 * 计算分批计划（只负责"切批"与组间延迟）。
 * "每 N 个号延迟"不再放在批边界上判定——批次起点是 batchSize 的倍数，
 * 当 N 与 batchSize 不整除时永远不会命中（例如 10/批 + 每 4 个，永远不会触发）。
 * 该延迟改由 `shouldPauseAfter()` 按累计完成数滚动判定。
 * @param {number} total 账号总数。
 * @param {object} [settings] 分批配置。
 * @returns {{ batches: Array<{index: number, start: number, end: number, delayBeforeMs: number}>, config: object, totalDelayMs: number }} 每批的范围、开始前延迟与总延迟。
 */
export function planBatches(total, settings = {}) {
  const config = normalizeBatchConfig(settings);
  const count = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  const batches = [];
  let totalDelayMs = 0;

  for (
    let start = 0, index = 0;
    start < count;
    start += config.batchSize, index++
  ) {
    const end = Math.min(count, start + config.batchSize);
    const delayBeforeMs = index > 0 ? config.groupDelaySec * 1000 : 0;
    totalDelayMs += delayBeforeMs;
    batches.push({ index, start, end, delayBeforeMs });
  }

  return { batches, config, totalDelayMs };
}

/**
 * 把数组按计划切片（便于直接 map 执行）。
 * @param {Array} items 待处理列表。
 * @param {object} [settings] 分批配置。
 * @returns {{ config: object, groups: Array<{index: number, delayBeforeMs: number, items: Array}> }} 规范化配置与分组结果。
 */
export function chunkByPlan(items, settings = {}) {
  const list = Array.isArray(items) ? items : [];
  const { batches, config } = planBatches(list.length, settings);
  return {
    config,
    groups: batches.map((batch) => ({
      index: batch.index,
      delayBeforeMs: batch.delayBeforeMs,
      items: list.slice(batch.start, batch.end),
    })),
  };
}

/**
 * 累计完成 count 个账号后是否需要插入"分批延迟"。
 * @param {number} completedCount 累计已完成账号数（含当前这个）。
 * @param {object} [settings] 分批配置。
 * @returns {boolean} 是否需要等待 batchDelaySec。
 */
export function shouldPauseAfter(completedCount, settings = {}) {
  const config = normalizeBatchConfig(settings);
  if (!config.enableBatchDelay) return false;
  if (!Number.isFinite(completedCount) || completedCount <= 0) return false;
  if (config.batchDelaySec <= 0) return false;
  return completedCount % config.batchDelayEvery === 0;
}

/**
 * "每 N 个号延迟"的等待毫秒数。
 * @param {object} [settings] 分批配置。
 * @returns {number} 毫秒；未启用时返回 0。
 */
export function batchDelayMs(settings = {}) {
  const config = normalizeBatchConfig(settings);
  if (!config.enableBatchDelay) return 0;
  return config.batchDelaySec * 1000;
}

/** 任务级分批延迟策略。 */
export const BATCH_DELAY_MODE = {
  INHERIT: "inherit",
  ON: "on",
  OFF: "off",
};

/**
 * 合并"全局分批配置"与"任务级覆盖"。
 *
 * 三态语义：
 * - `inherit`（或未配置）：完全使用全局设置；
 * - `on`：使用任务自己的 N/秒数；
 * - `off`：该任务不插延迟，即使全局开着。
 *
 * @param {object} [globalSettings] 全局分批配置。
 * @param {object|null} [override] 任务级覆盖，形如 `{mode, every, seconds}`。
 * @returns {object} 可直接用于 chunkByPlan 的配置。
 */
export function resolveBatchConfig(globalSettings = {}, override = null) {
  const base = normalizeBatchConfig(globalSettings);
  if (!override || typeof override !== "object") return base;

  const mode =
    override.mode ||
    (override.enabled === false
      ? BATCH_DELAY_MODE.OFF
      : override.enabled === true
        ? BATCH_DELAY_MODE.ON
        : BATCH_DELAY_MODE.INHERIT);

  if (mode === BATCH_DELAY_MODE.INHERIT) return base;
  if (mode === BATCH_DELAY_MODE.OFF)
    return { ...base, enableBatchDelay: false };

  return {
    ...base,
    enableBatchDelay: true,
    batchDelayEvery: toPositiveInt(override.every, base.batchDelayEvery),
    batchDelaySec: Math.max(
      0,
      Number.isFinite(Number(override.seconds))
        ? Number(override.seconds)
        : base.batchDelaySec,
    ),
  };
}
