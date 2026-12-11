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
 * 计算分批计划。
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
    let delayBeforeMs = 0;

    if (index > 0) {
      delayBeforeMs = config.groupDelaySec * 1000;
      if (
        config.enableBatchDelay &&
        start > 0 &&
        start % config.batchDelayEvery === 0
      )
        delayBeforeMs += config.batchDelaySec * 1000;
    }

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
