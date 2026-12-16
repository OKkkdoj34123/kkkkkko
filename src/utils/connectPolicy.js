/**
 * 连接重试与恢复节奏的纯策略（不依赖浏览器）。
 *
 * 背景：日志里一次启动的重连最多 10 次、每次等待 8s + 退避 15s，
 * 单账号可能耗 3 分钟仍停在"正在连接"。这里把"何时放弃、冷却多久、
 * 任务结束后延迟多久、多个账号如何错峰"固化成可测函数。
 */

/** 单次启动的连接预算与默认参数。 */
export const CONNECT_DEFAULTS = {
  maxAttempts: 10,
  connectWaitMs: 6000,
  baseDelayMs: 800,
  maxDelayMs: 8000,
  budgetMs: 120_000,
  /** 单次建连（createWebSocketConnection）的超时：避免一次调用吃满整个预算。 */
  connectAttemptTimeoutMs: 12_000,
};

/** 放弃后的冷却：10 分钟起，连续失败翻倍，最长 60 分钟。 */
export const COOLDOWN_DEFAULTS = {
  /** 首次冷却默认 1 分钟；连续失败线性递增，封顶 min(5×基数, 10 分钟)。 */
  baseMs: 60_000,
  maxMs: 10 * 60_000,
  maxRestartsPerHour: 5,
};

/** 定时任务结束后的恢复节奏：先等 15 秒，再逐个间隔 3 秒拉起。 */
export const POST_TASK_DEFAULTS = {
  delayMs: 15_000,
  staggerMs: 3000,
};

/**
 * 第 n 次（n≥2）重连前的退避。
 * @param {number} attempt 第几次尝试（1 为首次，不退避）。
 * @param {object} [options] 参数。
 * @param {number} [options.baseMs] 基数。
 * @param {number} [options.maxMs] 上限。
 * @param {Function} [options.rng] 随机源。
 * @returns {number} 毫秒。
 */
export function backoffMs(attempt, options = {}) {
  const base = Number(options.baseMs) || CONNECT_DEFAULTS.baseDelayMs;
  const max = Number(options.maxMs) || CONNECT_DEFAULTS.maxDelayMs;
  const rng = options.rng || Math.random;
  if (attempt <= 1) return 0;
  const raw = Math.min(max, base * 2 ** (attempt - 2));
  return Math.round(raw * (0.8 + rng() * 0.4));
}

/**
 * 本次启动还剩多少连接预算。
 * @param {number} startedAt 开始时间。
 * @param {number} now 当前时间。
 * @param {number} [budgetMs] 预算。
 * @returns {number} 剩余毫秒（可为负）。
 */
export function budgetLeft(
  startedAt,
  now,
  budgetMs = CONNECT_DEFAULTS.budgetMs,
) {
  const start = Number.isFinite(Number(startedAt)) ? Number(startedAt) : now;
  return start + budgetMs - now;
}

/**
 * 是否该放弃本次重连。
 * @param {object} input 输入。
 * @param {number} input.startedAt 本次启动时间。
 * @param {number} input.now 当前时间。
 * @param {number} input.attempts 已尝试次数。
 * @param {number} [input.maxAttempts] 次数上限。
 * @param {number} [input.budgetMs] 时间预算。
 * @returns {{giveUp: boolean, reason: string}} 结论。
 */
export function shouldGiveUp(input = {}) {
  const maxAttempts = Number(input.maxAttempts) || CONNECT_DEFAULTS.maxAttempts;
  const budgetMs = Number(input.budgetMs) || CONNECT_DEFAULTS.budgetMs;
  const attempts = Number(input.attempts) || 0;
  if (attempts >= maxAttempts)
    return { giveUp: true, reason: `已重连 ${attempts} 次` };
  if (
    Number.isFinite(Number(input.startedAt)) &&
    budgetLeft(input.startedAt, input.now, budgetMs) <= 0
  )
    return {
      giveUp: true,
      reason: `连接预算用尽（${Math.round(budgetMs / 1000)}s）`,
    };
  return { giveUp: false, reason: "" };
}

/**
 * 第 n 次"放弃后冷却"应等多久（连续失败翻倍）。
 * @param {number} consecutive 连续放弃次数（1 开始）。
 * @param {object} [options] 参数。
 * @returns {number} 毫秒。
 */
export function cooldownMsFor(consecutive, options = {}) {
  const base = Number(options.baseMs) || COOLDOWN_DEFAULTS.baseMs;
  // 上限：既不超过 base×5，也不超过绝对上限（默认 10 分钟）
  const max = Math.min(
    Math.max(base, Number(options.maxMs) || COOLDOWN_DEFAULTS.maxMs),
    base * 5,
  );
  const n = Math.max(1, Math.floor(Number(consecutive) || 1));
  // 线性阶梯：1x、2x、3x、4x、5x（封顶）。原来指数翻倍会从 1 分钟跳到 20/40 分钟，
  // 一次偶然超时就把账号冻住半小时，反而放大限流雪崩。
  return Math.min(max, base * n);
}

/**
 * 批量拉起时的错峰间隔（±30% 抖动，避免整齐重连）。
 * @param {number} index 第几个账号。
 * @param {object} [options] 参数。
 * @param {number} [options.staggerMs] 基础间隔。
 * @param {Function} [options.rng] 随机源。
 * @returns {number} 毫秒。
 */
export function staggerMs(index, options = {}) {
  const base = Number(options.staggerMs) || POST_TASK_DEFAULTS.staggerMs;
  const rng = options.rng || Math.random;
  const order = Math.max(0, Math.floor(Number(index) || 0));
  if (order === 0) return 0;
  return Math.round(order * base * (0.7 + rng() * 0.6));
}

/**
 * 定时任务结束后，第 index 个账号何时允许重连。
 * @param {number} taskEndedAt 任务结束时间。
 * @param {number} index 账号序号。
 * @param {object} [options] 参数。
 * @returns {number} 时间戳。
 */
export function resumeAtAfterTask(taskEndedAt, index = 0, options = {}) {
  const delay = Number.isFinite(options.delayMs)
    ? options.delayMs
    : POST_TASK_DEFAULTS.delayMs;
  return Number(taskEndedAt || 0) + delay + staggerMs(index, options);
}

/**
 * 连接成功后应恢复的阶段：战斗中回"battling"，否则回"idle"。
 * 修复"日志已连接成功、卡片仍显示正在连接"。
 * @param {object} [input] 输入。
 * @param {number} [input.countdown] 剩余倒计时（>0 表示本场仍在进行）。
 * @param {boolean} [input.stopFlag] 是否已被停止。
 * @param {boolean} [input.userStopped] 是否用户主动停止。
 * @returns {"battling"|"idle"|"stopped"} 阶段。
 */
export function phaseAfterConnect(input = {}) {
  if (input.userStopped) return "stopped";
  if (input.stopFlag) return "stopped";
  if (Number(input.countdown) > 0) return "battling";
  return "idle";
}

/** 启动节奏：两次"开始连接"之间的最小间隔（±15% 抖动）。 */
export const START_DEFAULTS = { intervalMs: 2000 };

/**
 * 计算两次启动之间的间隔（抖动避免同刻）。
 * @param {object} [options] 参数。
 * @param {number} [options.intervalMs] 基础间隔。
 * @param {Function} [options.rng] 随机源。
 * @returns {number} 毫秒。
 */
export function startGapMs(options = {}) {
  const base = Number.isFinite(options.intervalMs)
    ? Math.max(0, options.intervalMs)
    : START_DEFAULTS.intervalMs;
  const rng = options.rng || Math.random;
  return Math.round(base * (0.85 + rng() * 0.3));
}

/**
 * 原子预约启动时隙：先占坑再等待，避免多个并发启动同时判定"间隔已过"。
 * @param {number} lastAt 上次预约时间（0 表示首次）。
 * @param {number} gapMs 最小间隔。
 * @param {number} [now] 当前时间。
 * @returns {number} 本次应开始的时间戳（≥ now）。
 */
export function reserveStartAt(lastAt, gapMs, now = Date.now()) {
  if (!lastAt) return now;
  return Math.max(now, lastAt + Math.max(0, gapMs));
}
