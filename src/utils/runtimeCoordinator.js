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
  const onChange = options.onChange || (() => {});
  const nowFn = options.now || (() => Date.now());

  /** @type {number[]} 已启用的定时任务下次执行时间（毫秒）。 */
  let scheduledTimes = [];
  let taskRunning = null; // { name, startedAt }
  let pushSessions = 0; // 正在推关的账号数量
  let lastSnapshotKey = "";

  const nearestTime = () => {
    if (!scheduledTimes.length) return null;
    return scheduledTimes.reduce((min, t) => (t < min ? t : min), Infinity);
  };

  const snapshot = (now = nowFn()) => {
    const nextAt = nearestTime();
    const remainingMs = nextAt === null ? null : Math.max(0, nextAt - now);
    const taskBlocked = Boolean(taskRunning);
    const windowBlocked =
      remainingMs !== null && remainingMs <= pauseLeadMs && remainingMs >= 0;
    return {
      nextTaskAt: nextAt,
      remainingMs,
      taskRunning: taskRunning ? { ...taskRunning } : null,
      pushActive: pushSessions > 0,
      pauseLeadMs,
      paused: taskBlocked || windowBlocked,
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
          ? `距下一个定时任务还有 ${Math.ceil(remainingMs / 1000)} 秒`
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

    setPauseLeadMs(value) {
      if (Number.isFinite(value) && value >= 0) {
        pauseLeadMs = value;
        emitIfChanged();
      }
    },

    /**
     * 上报定时任务的下次执行时刻。
     * @param {number[]} times 毫秒时间戳数组，空数组表示没有启用的定时任务。
     */
    setScheduledTimes(times = []) {
      scheduledTimes = (Array.isArray(times) ? times : []).filter(
        (t) => Number.isFinite(t) && t > 0,
      );
      emitIfChanged();
    },

    /** 定时任务开始。 */
    markTaskStart(name) {
      taskRunning = { name: name || "定时任务", startedAt: nowFn() };
      emitIfChanged();
    },

    /** 定时任务结束（成功、失败、取消都要调用，否则推关会一直暂停）。 */
    markTaskEnd() {
      taskRunning = null;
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
     * @param {number} [now] 便于测试注入时间。
     * @returns {{ allowed: boolean, reason: string, window: string, remainingMs: number|null }} 是否允许推关及原因。
     */
    canPush(now = nowFn()) {
      const snap = snapshot(now);
      const allowed = !snap.paused;
      return {
        allowed,
        reason: snap.reason,
        window: snap.window,
        remainingMs: snap.remainingMs,
      };
    },

    snapshot,
  };
}

/** 全局单例：两个页面与调度器共用。 */
export const runtimeCoordinator = createRuntimeCoordinator();
