/**
 * 运行态汇总 + 命令总线的纯逻辑。
 *
 * 目标：让"推关"和"定时任务"这两个各自封闭的页面，能把运行状态发布出来，
 * 也能接收来自统一面板（作战台）的指令，而不需要把两个 7k 行的 SFC 合并。
 *
 * 这里只做数据与队列，不依赖 Vue，便于单测；响应式包装在 stores/runtimeState.js。
 */

export const PUSH_STATE_DEFAULT = {
  runningCount: 0,
  pausedCount: 0,
  queuedCount: 0,
  pauseReason: "",
  stoppedReason: "",
  leader: true,
  rotationEnabled: false,
  unlimited: false,
  rotationLabel: "",
  handoffs: 0,
  tokens: [],
  updatedAt: 0,
};

export const BATCH_STATE_DEFAULT = {
  isRunning: false,
  currentTask: "",
  queue: [],
  totalTokens: 0,
  statusCount: { waiting: 0, running: 0, completed: 0, failed: 0, pending: 0 },
  scheduledCount: 0,
  tasks: [],
  updatedAt: 0,
};

const CHANNELS = ["push", "batch"];

const numeric = (value, fallback = 0) =>
  Number.isFinite(Number(value)) ? Number(value) : fallback;

/**
 * 创建命令总线。
 * @param {object} [options] 配置。
 * @param {number} [options.maxPending] 最多保留多少条未取走指令（防止无人消费时堆积）。
 * @returns {object} 总线控制器。
 */
export function createCommandBus({ maxPending = 50 } = {}) {
  let seq = 0;
  /** @type {Array<{id: number, channel: string, type: string, payload: object, at: number}>} */
  let items = [];

  return {
    /**
     * 发送一条指令。
     * @param {"push"|"batch"} channel 目标通道。
     * @param {string} type 指令类型。
     * @param {object} [payload] 附加参数。
     * @param {number} [now] 时间源。
     * @returns {object} 指令对象。
     */
    send(channel, type, payload = {}, now = Date.now()) {
      if (!CHANNELS.includes(channel))
        throw new Error(`未知指令通道: ${channel}`);
      seq += 1;
      const command = { id: seq, channel, type, payload, at: now };
      items.push(command);
      if (items.length > maxPending) items = items.slice(-maxPending);
      return command;
    },

    /**
     * 取走某个通道的全部指令。
     * @param {"push"|"batch"} channel 通道。
     * @returns {Array<object>} 指令列表（已从队列移除）。
     */
    take(channel) {
      const hit = items.filter((item) => item.channel === channel);
      if (hit.length) items = items.filter((item) => item.channel !== channel);
      return hit;
    },

    /** 查看未消费指令（排查用）。 */
    peek() {
      return items.slice();
    },

    /** 清空。 */
    clear() {
      items = [];
    },

    get size() {
      return items.length;
    },
  };
}

/**
 * 合并推关状态（只覆盖传入字段，时间戳自动更新）。
 * @param {object} base 当前状态。
 * @param {object} patch 增量。
 * @param {number} [now] 时间源。
 * @returns {object} 合并后的新对象。
 */
export function mergePushState(base, patch = {}, now = Date.now()) {
  const tokens = Array.isArray(patch.tokens)
    ? patch.tokens.map((token) => ({
        id: String(token.id),
        name: token.name || "",
        level: numeric(token.level),
        wins: numeric(token.wins),
        losses: numeric(token.losses),
        retries: numeric(token.retries),
        countdown: numeric(token.countdown),
        paused: Boolean(token.paused),
        phase: String(token.phase || "idle"),
        stoppedReason: String(token.stoppedReason || ""),
        waitMs: numeric(token.waitMs),
        runs: numeric(token.runs),
        cooldownUntil: numeric(token.cooldownUntil),
        retryAt: numeric(token.retryAt),
        retryAttempt: numeric(token.retryAttempt),
      }))
    : base.tokens;
  return {
    ...base,
    ...patch,
    runningCount: numeric(patch.runningCount, base.runningCount),
    pausedCount: numeric(patch.pausedCount, base.pausedCount),
    queuedCount: numeric(patch.queuedCount, base.queuedCount),
    pauseReason: patch.pauseReason ?? base.pauseReason,
    stoppedReason: patch.stoppedReason ?? base.stoppedReason,
    unlimited:
      patch.unlimited === undefined ? base.unlimited : Boolean(patch.unlimited),
    rotationEnabled:
      patch.rotationEnabled === undefined
        ? base.rotationEnabled
        : Boolean(patch.rotationEnabled),
    rotationLabel: patch.rotationLabel ?? base.rotationLabel,
    handoffs: numeric(patch.handoffs, base.handoffs),
    tokens,
    updatedAt: now,
  };
}

/**
 * 合并批量/定时状态。
 * @param {object} base 当前状态。
 * @param {object} patch 增量。
 * @param {number} [now] 时间源。
 * @returns {object} 合并后的新对象。
 */
export function mergeBatchState(base, patch = {}, now = Date.now()) {
  const tasks = Array.isArray(patch.tasks)
    ? patch.tasks.map((task) => ({
        id: String(task.id),
        name: task.name || "",
        enabled: Boolean(task.enabled),
        nextAt: Number.isFinite(Number(task.nextAt))
          ? Number(task.nextAt)
          : null,
        taskCount: numeric(task.taskCount),
        tokenCount: numeric(task.tokenCount),
      }))
    : base.tasks;
  return {
    ...base,
    ...patch,
    isRunning:
      patch.isRunning === undefined ? base.isRunning : Boolean(patch.isRunning),
    currentTask: patch.currentTask ?? base.currentTask,
    queue: Array.isArray(patch.queue) ? patch.queue.slice() : base.queue,
    totalTokens: numeric(patch.totalTokens, base.totalTokens),
    statusCount: { ...base.statusCount, ...(patch.statusCount || {}) },
    scheduledCount: numeric(patch.scheduledCount, base.scheduledCount),
    tasks,
    updatedAt: now,
  };
}

/**
 * 把任务状态计数成汇总（供状态条展示）。
 * @param {Record<string, string>} tokenStatus 账号状态表。
 * @returns {{waiting: number, running: number, completed: number, failed: number, pending: number}} 计数。
 */
export function countTokenStatus(tokenStatus = {}) {
  const result = {
    waiting: 0,
    running: 0,
    completed: 0,
    failed: 0,
    pending: 0,
  };
  for (const status of Object.values(tokenStatus)) {
    if (status in result) result[status] += 1;
  }
  return result;
}
