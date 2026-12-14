/**
 * 营地挑战策略（纯逻辑）：最多 10 次、累计 3 胜即停、
 * 累计 10 负后转为宠物挑战 3 轮。
 *
 * 与具体协议解耦，便于单测；执行器只负责发请求与打日志。
 */

export const CAMP_DEFAULTS = {
  /** 单次运行最多挑战次数。 */
  maxAttempts: 10,
  /** 累计多少胜停止。 */
  winTarget: 3,
  /** 累计多少负转宠物挑战。 */
  lossLimit: 10,
  /** 宠物挑战轮数。 */
  petRounds: 3,
  /** 两场之间的间隔（毫秒），避免触发限流。 */
  fightIntervalMs: [3500, 5000],
  /** 单场异常（200350/超时）的最大重试次数。 */
  maxErrorRetries: 3,
  /** 异常退避基数（毫秒）。 */
  errorBackoffBaseMs: 2000,
  /** 异常退避上限（毫秒）。 */
  errorBackoffMaxMs: 8000,
};

export const CAMP_ACTIONS = {
  CONTINUE: "continue",
  WIN_DONE: "win-done",
  ATTEMPTS_DONE: "attempts-done",
  PET: "pet",
  RETRY: "retry",
  SKIP: "skip",
};

/**
 * 创建一次挑战运行状态。
 * @param {object} [options] 覆盖默认值。
 * @returns {object} 运行状态。
 */
export function createCampRun(options = {}) {
  const maxAttempts = Math.max(
    1,
    Number(options.maxAttempts) || CAMP_DEFAULTS.maxAttempts,
  );
  return {
    maxAttempts,
    winTarget: Number(options.winTarget) || CAMP_DEFAULTS.winTarget,
    lossLimit: Number(options.lossLimit) || CAMP_DEFAULTS.lossLimit,
    attempts: 0,
    wins: 0,
    losses: 0,
    errors: 0,
    seen: new Set(),
    done: false,
    petPending: false,
  };
}

/**
 * 记录一场结果并给出下一步动作。
 * @param {object} run 运行状态。
 * @param {object} result 结果。
 * @param {boolean} result.win 是否胜利。
 * @returns {{action: string, attempts: number, wins: number, losses: number}} 下一步。
 */
export function applyFightResult(run, result = {}) {
  run.attempts += 1;
  if (result.win) run.wins += 1;
  else run.losses += 1;

  const snapshot = {
    attempts: run.attempts,
    wins: run.wins,
    losses: run.losses,
  };

  if (run.wins >= run.winTarget) {
    run.done = true;
    return { action: CAMP_ACTIONS.WIN_DONE, ...snapshot };
  }
  if (run.losses >= run.lossLimit) {
    run.done = true;
    run.petPending = true;
    return { action: CAMP_ACTIONS.PET, ...snapshot };
  }
  if (run.attempts >= run.maxAttempts) {
    run.done = true;
    return { action: CAMP_ACTIONS.ATTEMPTS_DONE, ...snapshot };
  }
  return { action: CAMP_ACTIONS.CONTINUE, ...snapshot };
}

/**
 * 记录一次异常（不计胜负），决定重试还是跳过该账号。
 * @param {object} run 运行状态。
 * @returns {{action: string, errors: number}} 下一步。
 */
export function applyError(run) {
  run.errors += 1;
  if (run.errors > CAMP_DEFAULTS.maxErrorRetries) {
    run.done = true;
    return { action: CAMP_ACTIONS.SKIP, errors: run.errors };
  }
  return { action: CAMP_ACTIONS.RETRY, errors: run.errors };
}

/**
 * 两场之间的间隔（±20% 抖动）。
 * @param {Function} [rng] 随机源。
 * @returns {number} 毫秒。
 */
export function nextFightDelayMs(rng = Math.random) {
  const [min, max] = CAMP_DEFAULTS.fightIntervalMs;
  const base = min + rng() * (max - min);
  return Math.round(base * (0.8 + rng() * 0.4));
}

/**
 * 异常退避：2s → 4s → 8s（封顶），±20% 抖动。
 * @param {number} attempt 第几次异常（1 起）。
 * @param {Function} [rng] 随机源。
 * @returns {number} 毫秒。
 */
export function errorBackoffMs(attempt, rng = Math.random) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const raw = Math.min(
    CAMP_DEFAULTS.errorBackoffMaxMs,
    CAMP_DEFAULTS.errorBackoffBaseMs * 2 ** (n - 1),
  );
  return Math.round(raw * (0.8 + rng() * 0.4));
}

/**
 * 选一个挑战目标：优先未击败、且本次未打过；候选多时在"战力最低的前 5 个"里随机，
 * 避免总撞同一个目标被风控，也避免随机到必输的最高战力。
 * @param {Array<object>} targets 候选（含 defeated / nodeId / defender）。
 * @param {object} [run] 运行状态（提供 seen）。
 * @param {Function} [rng] 随机源。
 * @returns {object|null} 目标。
 */
export function pickTarget(targets = [], run = null, rng = Math.random) {
  const alive = targets.filter((item) => item && !item.defeated);
  if (!alive.length) return null;
  const unseen = alive.filter(
    (item) => !run?.seen || !run.seen.has(String(item.nodeId)),
  );
  const pool = unseen.length ? unseen : alive;
  const ranked = [...pool].sort(
    (a, b) =>
      Number(a.defender?.power || a.defender?.defense || 0) -
      Number(b.defender?.power || b.defender?.defense || 0),
  );
  const candidates = ranked.slice(0, Math.min(5, ranked.length));
  const picked = candidates[Math.floor(rng() * candidates.length)];
  if (run?.seen) run.seen.add(String(picked.nodeId));
  return picked;
}
