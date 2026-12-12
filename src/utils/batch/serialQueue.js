/**
 * 定时任务串行队列。
 *
 * 需求：A 任务执行中时，B 任务时间到了不应并发执行，也不应被静默丢弃，
 * 而是排队等待 A 完成后按入队顺序执行。
 *
 * 设计要点：
 * - 单消费者：同一时刻最多一个任务在跑，避免共享状态（selectedTokens/
 *   shouldStop/tokenStatus）被并发写入。
 * - 按键去重：同一任务在同一时间窗内重复入队会被忽略，防止 10s 轮询重复触发。
 * - 状态可观测：队列长度、当前任务、等待原因都通过回调上报，便于写日志。
 */

/** 任务状态。 */
export const QUEUE_ITEM_STATUS = {
  PENDING: "pending",
  RUNNING: "running",
  DONE: "done",
  FAILED: "failed",
  SKIPPED: "skipped",
  CANCELLED: "cancelled",
};

/**
 * 创建串行队列。
 * @param {object} [options] 队列配置。
 * @param {Function} [options.onEvent] 事件回调：`{ type, item, queue, message }`。
 * @param {Function} [options.onLog] 简化日志回调 `(message, level)`。
 * @returns {object} 队列控制器。
 */
export function createSerialQueue(options = {}) {
  const { onEvent = () => {}, onLog = () => {} } = options;

  /** @type {Array<{key: string, name: string, run: Function, enqueuedAt: number}>} */
  const pending = [];
  let current = null;
  let draining = false;
  let cancelled = false;
  let idleResolvers = [];

  const snapshot = () => ({
    current: current
      ? { key: current.key, name: current.name, startedAt: current.startedAt }
      : null,
    pending: pending.map((item) => ({ key: item.key, name: item.name })),
    size: pending.length + (current ? 1 : 0),
  });

  const emit = (type, item, message) =>
    onEvent({ type, item, message, queue: snapshot() });

  const settleIdle = () => {
    if (current || pending.length) return;
    const resolvers = idleResolvers;
    idleResolvers = [];
    for (const resolve of resolvers) resolve(true);
  };

  /**
   * 入队一个任务。
   * @param {object} task 任务描述。
   * @param {string} task.key 去重键（通常是任务 id）。
   * @param {string} task.name 展示名。
   * @param {Function} task.run 实际执行体，返回 Promise 即可。
   * @returns {{ status: string, position: number }} 入队结果。
   */
  function enqueue({ key, name, run }) {
    if (typeof run !== "function")
      throw new TypeError("enqueue 需要可执行的 run 函数");
    const dedupeKey = String(key ?? name ?? "");
    const exists =
      (current && current.key === dedupeKey) ||
      pending.some((item) => item.key === dedupeKey);
    if (exists) {
      emit(
        "duplicate",
        { key: dedupeKey, name },
        "任务已在队列中，忽略重复入队",
      );
      return { status: QUEUE_ITEM_STATUS.SKIPPED, position: 0 };
    }

    const item = {
      key: dedupeKey,
      name: name || dedupeKey,
      run,
      enqueuedAt: Date.now(),
      status: QUEUE_ITEM_STATUS.PENDING,
    };
    pending.push(item);
    const position = pending.length + (current ? 1 : 0);
    emit(
      "enqueue",
      item,
      current
        ? `已排队等待「${current.name}」完成后执行（第 ${position} 位）`
        : "已入队，即将执行",
    );
    void drain();
    return { status: QUEUE_ITEM_STATUS.PENDING, position };
  }

  /** 单消费者循环。 */
  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (pending.length) {
        if (cancelled) break;
        const item = pending.shift();
        item.status = QUEUE_ITEM_STATUS.RUNNING;
        item.startedAt = Date.now();
        current = item;
        emit("start", item, `开始执行「${item.name}」`);
        try {
          const result = await item.run();
          if (result && result.status === "skipped") {
            item.status = QUEUE_ITEM_STATUS.SKIPPED;
            emit(
              "skipped",
              item,
              `「${item.name}」未执行：${result.reason || "条件不满足"}`,
            );
          } else if (result && result.status === "failed") {
            item.status = QUEUE_ITEM_STATUS.FAILED;
            emit(
              "error",
              item,
              `「${item.name}」执行失败：${result.reason || "未知原因"}`,
            );
          } else {
            item.status = QUEUE_ITEM_STATUS.DONE;
            emit(
              "done",
              item,
              `「${item.name}」执行完成（耗时 ${Math.round((Date.now() - item.startedAt) / 1000)}s）`,
            );
          }
        } catch (error) {
          item.status = QUEUE_ITEM_STATUS.FAILED;
          emit(
            "error",
            item,
            `「${item.name}」执行失败：${error?.message || error}`,
          );
        } finally {
          current = null;
        }
      }
    } finally {
      draining = false;
      settleIdle();
    }
  }

  /** 取消尚未开始的任务（正在执行的任务不受影响）。 */
  function cancelPending(reason = "已取消") {
    if (!pending.length) return 0;
    const count = pending.length;
    for (const item of pending) {
      item.status = QUEUE_ITEM_STATUS.CANCELLED;
      emit("cancel", item, `「${item.name}」${reason}`);
    }
    pending.length = 0;
    settleIdle();
    return count;
  }

  /** 停止队列：取消等待项，并拒绝后续入队。 */
  function stop(reason = "队列已停止") {
    cancelled = true;
    const count = cancelPending(reason);
    onLog(`串行队列已停止（取消 ${count} 个等待任务）`, "warning");
    return count;
  }

  /** 恢复：允许继续入队（用于下一次批量开始）。 */
  function resume() {
    cancelled = false;
  }

  /** 等待队列彻底空闲。 */
  function whenIdle() {
    if (!current && !pending.length) return Promise.resolve(true);
    return new Promise((resolve) => idleResolvers.push(resolve));
  }

  return {
    enqueue,
    cancelPending,
    stop,
    resume,
    whenIdle,
    snapshot,
    get isBusy() {
      return Boolean(current) || pending.length > 0;
    },
    get pendingCount() {
      return pending.length;
    },
  };
}
