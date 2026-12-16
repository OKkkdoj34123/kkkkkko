/**
 * 推关熔断器。
 *
 * 需求场景：「0 胜 219 败」这种连续快速失败必须被识别并停止，而不是无限刷。
 * 原实现只有 `maxRetries`（默认 999999）与「连续异常 5 次」两个开关，前者等于没有，
 * 后者只统计异常、且重连成功就清零，对「服务器正常返回失败」「拿不到战斗时长」
 * 完全无效。
 *
 * 这里把判定逻辑抽成纯函数对象，便于单测，也避免再往 SFC 里堆状态。
 */

export const CIRCUIT_REASON = {
  CONSECUTIVE_LOSS: "consecutive-loss",
  NO_WIN_TOTAL: "no-win-total",
  LOW_WIN_RATE: "low-win-rate",
  NO_PROGRESS: "no-progress",
  NO_BATTLE_DATA: "no-battle-data",
};

const DEFAULTS = {
  /** 连续失败多少场停止。 */
  maxConsecutiveLoss: 30,
  /** 累计多少场仍未获胜停止（用于「偶尔赢一场但其实没在推进」的场景）。 */
  maxPlayedWithoutWin: 50,
  /** 最近窗口内的最低胜率，低于它停止。 */
  minWinRate: 0.05,
  /** 胜率窗口大小。 */
  winRateWindow: 20,
  /** 关卡连续多少场未变化停止。 */
  maxNoProgress: 40,
  /** 连续多少场拿不到战斗数据（battleTime/levelId）停止。 */
  maxNoBattleData: 10,
};

/**
 * @param {object} [options] 阈值覆盖。
 * @returns {object} 熔断器：记录战绩并给出是否应停止。
 */
export function createPushCircuit(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  let consecutiveLoss = 0;
  let playedWithoutWin = 0;
  let noProgressLosses = 0;
  let noBattleData = 0;
  let battles = 0;
  let wins = 0;
  let lastLevel = null;
  /** @type {boolean[]} */
  const window = [];

  const resetStreak = () => {
    consecutiveLoss = 0;
  };

  const pushWindow = (win) => {
    window.push(win);
    if (window.length > cfg.winRateWindow) window.shift();
  };

  /**
   * 近期胜率；没有样本时返回 null（0 场不该显示 100%）。
   * @returns {number|null} 0–1，或 null。
   */
  const winRate = () => {
    if (!window.length) return null;
    return window.filter(Boolean).length / window.length;
  };

  const summary = () => ({
    battles,
    wins,
    losses: battles - wins,
    consecutiveLoss,
    playedWithoutWin,
    noProgressLosses,
    noBattleData,
    // 无样本时保持 null，日志端按"未产生数据"处理
    winRate: window.length ? Number(winRate().toFixed(3)) : null,
  });

  const decide = () => {
    if (noBattleData >= cfg.maxNoBattleData)
      return {
        stop: true,
        reason: CIRCUIT_REASON.NO_BATTLE_DATA,
        message: `连续 ${noBattleData} 次无法获取推图数据（战斗时长/关卡信息），已停止推图`,
      };
    if (consecutiveLoss >= cfg.maxConsecutiveLoss)
      return {
        stop: true,
        reason: CIRCUIT_REASON.CONSECUTIVE_LOSS,
        message: `连续失败 ${consecutiveLoss} 场，已停止推图`,
      };
    if (playedWithoutWin >= cfg.maxPlayedWithoutWin)
      return {
        stop: true,
        reason: CIRCUIT_REASON.NO_WIN_TOTAL,
        message: `累计 ${playedWithoutWin} 场未获胜（关卡未推进），已停止推图`,
      };
    if (
      window.length >= cfg.winRateWindow &&
      winRate() !== null &&
      winRate() < cfg.minWinRate
    )
      return {
        stop: true,
        reason: CIRCUIT_REASON.LOW_WIN_RATE,
        message: `最近 ${window.length} 场胜率 ${(winRate() * 100).toFixed(1)}% 低于 ${cfg.minWinRate * 100}%，已停止推图`,
      };
    if (noProgressLosses >= cfg.maxNoProgress)
      return {
        stop: true,
        reason: CIRCUIT_REASON.NO_PROGRESS,
        message: `关卡连续 ${noProgressLosses} 场未变化，已停止推图`,
      };
    return { stop: false, reason: null, message: "" };
  };

  return {
    /** 记录一次胜利（可带新关卡用于推进判定）。 */
    recordWin(level = null) {
      battles += 1;
      wins += 1;
      playedWithoutWin = 0;
      resetStreak();
      noBattleData = 0;
      if (Number.isFinite(level)) {
        if (lastLevel !== null && level > lastLevel) noProgressLosses = 0;
        lastLevel = level;
      }
      pushWindow(true);
      return decide();
    },

    /** 记录一次服务器判定的失败。 */
    recordLoss(level = null) {
      battles += 1;
      consecutiveLoss += 1;
      playedWithoutWin += 1;
      noBattleData = 0;
      if (Number.isFinite(level)) {
        if (lastLevel !== null && level > lastLevel) noProgressLosses = 0;
        lastLevel = level;
      }
      noProgressLosses += 1;
      pushWindow(false);
      return decide();
    },

    /** 记录一次「没拿到战斗数据」（不计入胜负，但单独计数）。 */
    recordNoBattleData() {
      noBattleData += 1;
      return decide();
    },

    /** 记录一次传输/协议异常（按失败处理，但不清零无数据计数）。 */
    recordError() {
      battles += 1;
      consecutiveLoss += 1;
      playedWithoutWin += 1;
      noProgressLosses += 1;
      pushWindow(false);
      return decide();
    },

    /** 传输恢复后允许继续（仍保留窗口胜率，不重置战绩）。 */
    noteTransferRecovered() {
      noBattleData = 0;
    },

    summary,
    decide,
    /** 导出内部计数（供跨会话恢复，避免自动重启后熔断清零）。 */
    exportSnapshot() {
      return {
        battles,
        wins,
        consecutiveLoss,
        playedWithoutWin,
        noProgressLosses,
        noBattleData,
        lastLevel,
        window: [...window],
      };
    },
    /** 恢复内部计数（initState 时调用）。 */
    hydrate(snapshot) {
      if (!snapshot || typeof snapshot !== "object") return;
      battles = Number(snapshot.battles) || 0;
      wins = Number(snapshot.wins) || 0;
      consecutiveLoss = Number(snapshot.consecutiveLoss) || 0;
      playedWithoutWin = Number(snapshot.playedWithoutWin) || 0;
      noProgressLosses = Number(snapshot.noProgressLosses) || 0;
      noBattleData = Number(snapshot.noBattleData) || 0;
      lastLevel = snapshot.lastLevel ?? null;
      window.length = 0;
      if (Array.isArray(snapshot.window)) window.push(...snapshot.window);
    },
    get isFresh() {
      return battles === 0;
    },
  };
}
