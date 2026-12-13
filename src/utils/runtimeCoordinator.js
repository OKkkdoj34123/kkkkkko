/**
 * 推关与定时任务的分时复用协调器。
 *
 * 需求：没有定时任务时推关；临近定时任务时暂停推关；定时任务跑完继续推关；
 * 同一个页面（tab）里两者可以共存。
 *
 * 实现方式：定时任务调度侧每次计算倒计时时把「下一个执行时刻」写进来，
 * 任务开始/结束时写「任务运行中」标记；推关循环每场战斗前询问 `canPush()`。
 * 这是一个纯状态机，不依赖 Vue，便于单测。
 */

export const RUNTIME_WINDOW = {
  IDLE: "idle",
  PUSH: "push",
  TASK: "task",
  PAUSED: "paused",
};

/** 默认提前量：5 分钟。 */
export const DEFAULT_PAUSE_LEAD_MS = 5 * 60 * 1000;

/** 任务心跳超时：这么久没有心跳视为任务已经死了（页面销毁/异常中止）。 */
export const TASK_BEAT_TIMEOUT_MS = 3 * 60 * 1000;

/** 任务占用的绝对上限：即使一直有心跳，也不允许超过这个时长。 */
export const TASK_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * @param {object} [options] 协调配置。
 * @param {number} [options.pauseLeadMs] 提前多少毫秒暂停推关。
 * @param {Function} [options.onChange] 状态变化回调。
 * @param {Function} [options.now] 时间源（测试可注入）。
 * @returns {object} 协调器。
 */
export function createRuntimeCoordinator(options = {}) {
  let pauseLeadMs = Number.isFinite(options.pauseLeadMs)
    ? options.pauseLeadMs
    : DEFAULT_PAUSE_LEAD_MS;
  const taskBeatTimeoutMs = Number.isFinite(options.taskBeatTimeoutMs)
    ? options.taskBeatTimeoutMs
    : TASK_BEAT_TIMEOUT_MS;
  const taskMaxMs = Number.isFinite(options.taskMaxMs)
    ? options.taskMaxMs
    : TASK_MAX_MS;
  const onChange = options.onChange || (() => {});
  const nowFn = options.now || (() => Date.now());

  /**
   * 已启用的定时任务窗口。
   * `tokenIds` 为空表示"全账号型任务"（例如全员签到），会暂停所有推关；
   * 有明确账号时只暂停被点名的账号。
   * @type {Array<{at: number, tokenIds: string[]|null, name: string}>}
   */
  let scheduledScopes = [];
  let taskRunning = null;
  /** 最近一次"任务心跳超时/超上限"的自动解除记录（供界面提示）。 */
  let taskExpired = null; // { name, startedAt, tokenIds }
  let taskWaiting = null; // { name, since } —— 排队/等待中，不阻塞推关
  let pushSessions = 0; // 正在推关的账号数量
  let linkedEnabled = true; // 定时任务与推关是否联动（关闭后推关永不让路）
  let lastSnapshotKey = "";

  const nearestTime = () => {
    if (!scheduledScopes.length) return null;
    return scheduledScopes.reduce(
      (min, scope) => (scope.at < min ? scope.at : min),
      Infinity,
    );
  };

  const normalizeTokenIds = (ids) =>
    Array.isArray(ids) && ids.length ? ids.map(String) : null;

  /**
   * 某个账号在给定时间点是否被"临近窗口"覆盖。
   * @param {number} now 当前时间。
   * @param {string} [tokenId] 账号 id；不传表示只关心全局窗口。
   * @returns {{blocked: boolean, reason: string, remainingMs: number|null}} 判定结果。
   */
  const evaluateWindow = (now, tokenId) => {
    let blockedScope = null;
    for (const scope of scheduledScopes) {
      const remaining = scope.at - now;
      if (remaining < 0 || remaining > pauseLeadMs) continue;
      if (
        !scope.tokenIds ||
        (tokenId && scope.tokenIds.includes(String(tokenId)))
      ) {
        if (!blockedScope || remaining < blockedScope.remaining)
          blockedScope = { scope, remaining };
      }
    }
    if (!blockedScope) return { blocked: false, reason: "", remainingMs: null };
    return {
      blocked: true,
      reason: `距定时任务「${blockedScope.scope.name || "定时任务"}」还有 ${Math.ceil(blockedScope.remaining / 1000)} 秒`,
      remainingMs: blockedScope.remaining,
    };
  };

  /**
   * 本账号相关的最早任务剩余时间：只算包含该账号（或全账号）的任务。
   * 不在任何任务范围内 → 0，表示"没有属于它的窗口"，不该拿来限制它。
   * @param {string} tokenId 账号 id。
   * @param {number} now 当前时间。
   * @returns {number} 毫秒；无相关任务为 0。
   */
  const scopedRemaining = (tokenId, now) => {
    let best = 0;
    for (const scope of scheduledScopes) {
      const remaining = scope.at - now;
      if (remaining <= 0) continue;
      if (
        scope.tokenIds &&
        scope.tokenIds.length &&
        tokenId &&
        !scope.tokenIds.includes(String(tokenId))
      )
        continue;
      if (!best || remaining < best) best = remaining;
    }
    return best;
  };

  /**
   * 任务心跳：批量页执行期间定期调用，证明"任务还活着"。
   * 心跳中断（页面销毁/异常）才会触发超时解除，长任务不会被误杀。
   * @returns {boolean} 是否有正在执行的任务被续期。
   */
  const markTaskHeartbeat = () => {
    if (!taskRunning) return false;
    taskRunning.lastBeatAt = nowFn();
    return true;
  };

  /**
   * 任务占用是否已失效：心跳超过 3 分钟，或总时长超过 6 小时。
   * 失效则解除并记录原因，避免异常任务永久冻结推关。
   * @param {number} now 当前时间。
   * @returns {boolean} 本次是否发生了自动解除。
   */
  const expireTaskIfStale = (now) => {
    if (!taskRunning) return false;
    const beatAge =
      now - (taskRunning.lastBeatAt || taskRunning.startedAt || now);
    const total = now - (taskRunning.startedAt || now);
    if (beatAge <= taskBeatTimeoutMs && total <= taskMaxMs) return false;
    const name = taskRunning.name;
    taskRunning = null;
    taskExpired = {
      name,
      at: now,
      reason:
        beatAge > taskBeatTimeoutMs
          ? `定时任务「${name}」已 ${Math.round(beatAge / 1000)} 秒没有心跳（可能异常中止），已自动解除暂停`
          : `定时任务「${name}」执行超过 ${Math.round(taskMaxMs / 60000)} 分钟，已自动解除暂停`,
    };
    emitIfChanged();
    return true;
  };

  const snapshot = (now = nowFn()) => {
    expireTaskIfStale(now);
    const nextAt = nearestTime();
    const remainingMs = nextAt === null ? null : Math.max(0, nextAt - now);
    const taskBlocked = Boolean(taskRunning);
    const windowBlocked = evaluateWindow(now).blocked;
    return {
      nextTaskAt: nextAt,
      remainingMs,
      taskRunning: taskRunning ? { ...taskRunning } : null,
      taskExpired: taskExpired ? { ...taskExpired } : null,
      taskWaiting: taskWaiting ? { ...taskWaiting } : null,
      scheduledScopes: scheduledScopes.length,
      pushActive: pushSessions > 0,
      pauseLeadMs,
      linkedEnabled,
      paused: linkedEnabled && (taskBlocked || windowBlocked),
      window: taskBlocked
        ? RUNTIME_WINDOW.TASK
        : windowBlocked
          ? RUNTIME_WINDOW.PAUSED
          : pushSessions > 0
            ? RUNTIME_WINDOW.PUSH
            : RUNTIME_WINDOW.IDLE,
      reason: taskBlocked
        ? `定时任务「${taskRunning.name}」正在执行`
        : windowBlocked
          ? evaluateWindow(now).reason
          : "",
    };
  };

  const emitIfChanged = () => {
    const snap = snapshot();
    const key = `${snap.window}|${snap.nextTaskAt}|${snap.reason}`;
    if (key === lastSnapshotKey) return snap;
    lastSnapshotKey = key;
    onChange(snap);
    return snap;
  };

  return {
    get pauseLeadMs() {
      return pauseLeadMs;
    },

    /** 是否启用"定时任务 ↔ 推关"联动（默认开）。 */
    get linkedEnabled() {
      return linkedEnabled;
    },

    /**
     * 开关联动：关闭后推关不会因定时任务暂停（仅记录状态）。
     * @param {boolean} value 是否启用。
     */
    setLinkedEnabled(value) {
      linkedEnabled = Boolean(value);
      emitIfChanged();
    },

    setPauseLeadMs(value) {
      if (Number.isFinite(value) && value >= 0) {
        pauseLeadMs = value;
        emitIfChanged();
      }
    },

    /**
     * 上报定时任务窗口（推荐）。
     * @param {Array<{at: number, tokenIds?: string[]|null, name?: string}>} scopes 窗口列表。
     */
    setScheduledScopes(scopes = []) {
      scheduledScopes = (Array.isArray(scopes) ? scopes : [])
        .filter((scope) => Number.isFinite(scope?.at) && scope.at > 0)
        .map((scope) => ({
          at: Number(scope.at),
          name: scope.name || "定时任务",
          tokenIds: normalizeTokenIds(scope.tokenIds),
        }));
      emitIfChanged();
    },

    /**
     * 兼容旧调用：只上报时刻，视为"全账号型任务"。
     * @param {number[]} times 毫秒时间戳数组。
     */
    setScheduledTimes(times = []) {
      this.setScheduledScopes(
        (Array.isArray(times) ? times : [])
          .filter((t) => Number.isFinite(t) && t > 0)
          .map((at) => ({ at, name: "定时任务", tokenIds: null })),
      );
    },

    /**
     * 标记"定时任务已到点但还在排队/等待"，这不会阻塞推关。
     * @param {string} name 任务名。
     */
    markTaskWaiting(name) {
      taskWaiting = { name: name || "定时任务", since: nowFn() };
      emitIfChanged();
    },

    /** 清除等待状态。 */
    clearTaskWaiting() {
      taskWaiting = null;
      emitIfChanged();
    },

    /**
     * 定时任务真正开始执行（此后才阻塞推关）。
     * @param {string} name 任务名。
     * @param {string[]|null} [tokenIds] 该任务涉及的账号；空表示全账号任务。
     * @param {object} [options] 资源声明。
     * @param {number} [options.slotDemand] 任务需要占用的连接槽数量。
     */
    markTaskStart(name, tokenIds, options = {}) {
      taskWaiting = null;
      taskRunning = {
        name: name || "定时任务",
        startedAt: nowFn(),
        tokenIds: normalizeTokenIds(tokenIds),
        slotDemand: Math.max(0, Math.floor(Number(options.slotDemand) || 0)),
        lastBeatAt: nowFn(),
      };
      emitIfChanged();
    },

    /**
     * 任务进行中调整槽位需求（分批推进、或按剩余批次收缩）。
     * @param {number} slotDemand 需要的槽位数。
     * @returns {void}
     */
    updateTaskSlotDemand(slotDemand) {
      if (!taskRunning) return;
      taskRunning.slotDemand = Math.max(0, Math.floor(Number(slotDemand) || 0));
      emitIfChanged();
    },

    /** 定时任务结束（成功、失败、取消都要调用，否则推关会一直暂停）。 */
    /** 续期任务心跳（批量页执行期间每 30 秒调用）。 */
    markTaskHeartbeat,

    markTaskEnd() {
      taskRunning = null;
      taskWaiting = null;
      emitIfChanged();
    },

    /** 推关会话开始/结束，用于状态展示与「无推关」判断。 */
    markPushStart() {
      pushSessions += 1;
      emitIfChanged();
    },

    markPushEnd() {
      pushSessions = Math.max(0, pushSessions - 1);
      emitIfChanged();
    },

    /**
     * 推关每一步之前调用。
     * @param {string} [tokenId] 账号 id；传入后只按与该账号相关的窗口判定。
     * @param {number} [now] 便于测试注入时间。
     * @returns {{ allowed: boolean, reason: string, window: string, remainingMs: number|null }} 是否允许推关及原因。
     */
    canPush(tokenId, now = nowFn()) {
      // 兼容 canPush(now) 的旧调用
      if (typeof tokenId === "number") {
        now = tokenId;
        tokenId = undefined;
      }
      expireTaskIfStale(now);
      if (!linkedEnabled)
        return {
          allowed: true,
          reason: "",
          window: pushSessions > 0 ? RUNTIME_WINDOW.PUSH : RUNTIME_WINDOW.IDLE,
          remainingMs: snapshot(now).remainingMs,
          scopedRemainingMs: scopedRemaining(tokenId, now),
        };
      if (taskRunning) {
        // 执行期同样按账号范围判定：任务只管 A 时，B 可以继续推。
        const scoped = taskRunning.tokenIds;
        const blocked =
          !scoped || (tokenId ? scoped.includes(String(tokenId)) : true);
        if (blocked)
          return {
            allowed: false,
            reason: `定时任务「${taskRunning.name}」正在执行`,
            window: RUNTIME_WINDOW.TASK,
            remainingMs: 0,
            scopedRemainingMs: 0,
          };
      }
      const windowState = evaluateWindow(now, tokenId);
      if (windowState.blocked)
        return {
          allowed: false,
          reason: windowState.reason,
          window: RUNTIME_WINDOW.PAUSED,
          remainingMs: windowState.remainingMs,
          scopedRemainingMs: windowState.remainingMs || 0,
        };
      const snap = snapshot(now);
      return {
        allowed: true,
        reason: "",
        window: snap.window,
        remainingMs: snap.remainingMs,
        scopedRemainingMs: scopedRemaining(tokenId, now),
      };
    },

    snapshot,
  };
}

/** 全局单例：两个页面与调度器共用。 */
export const runtimeCoordinator = createRuntimeCoordinator();
