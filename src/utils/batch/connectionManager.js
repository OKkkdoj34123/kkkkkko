/**
 * WebSocket connection manager for batch task runs.
 *
 * Owns the shared connection slot queue, connection establishment with one retry,
 * and the post-connect session warm-up. Cancellation is cooperative: `shouldStop`
 * is polled while waiting, so a stopped batch can never block on a full queue.
 */

// 全局连接队列控制 - 限制并发连接数
export const connectionQueue = { active: 0 };

const SLOT_POLL_MS = 1000;
const CONNECTION_POLL_MS = 500;

/**
 * 申请一个连接槽位（推关页与批量页共用同一队列）。
 * @param {object} [options] 参数。
 * @param {number} [options.maxActive] 允许的最大并发连接数。
 * @param {Function} [options.shouldStop] 返回 true 时放弃等待并抛出 interrupted 错误。
 * @returns {Promise<number>} 当前占用的槽位数量。
 * @throws {Error} 取消时抛出带 interrupted 标记的错误。
 */
export async function acquireConnectionSlot({
  maxActive = 2,
  shouldStop = () => false,
} = {}) {
  const assertNotStopped = () => {
    if (shouldStop()) {
      const error = new Error("任务已停止，取消等待连接");
      error.interrupted = true;
      throw error;
    }
  };

  while (connectionQueue.active >= maxActive) {
    assertNotStopped();
    await new Promise((r) => setTimeout(r, SLOT_POLL_MS));
  }
  assertNotStopped();
  connectionQueue.active++;
  return connectionQueue.active;
}

/**
 * 释放一个连接槽位（重复释放不会把计数压成负数）。
 * @returns {number} 释放后的占用数量。
 */
export function releaseConnectionSlot() {
  if (connectionQueue.active > 0) connectionQueue.active--;
  return connectionQueue.active;
}

/**
 * 创建连接管理器
 * @param {object} options - 配置选项
 * @param {object} options.tokenStore - Token存储
 * @param {object} options.batchSettings - 批量设置
 * @param {function} options.addLog - 日志添加函数
 * @param {function} [options.shouldStop] - 返回 true 时放弃等待连接槽位
 * @returns {object} - 连接管理器对象
 */
export function createConnectionManager({
  tokenStore,
  batchSettings,
  addLog,
  shouldStop = () => false,
}) {
  const log = (message, type = "info") => {
    addLog?.({ time: new Date().toLocaleTimeString(), message, type });
  };

  /**
   * 等待连接槽位（与推关页共用同一全局队列）
   * @returns {Promise<number>} 当前占用的槽位数量。
   */
  const waitForConnectionSlot = () =>
    acquireConnectionSlot({
      maxActive: batchSettings.maxActive,
      shouldStop,
    });

  /**
   * 等待连接建立
   * @param {string} tokenId - Token ID
   * @param {number} timeout - 超时时间
   * @returns {Promise<boolean>} 是否在超时内连上
   */
  const waitForConnection = async (
    tokenId,
    timeout = batchSettings.connectionTimeout,
  ) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const status = tokenStore.getWebSocketStatus(tokenId);
      if (status === "connected") return true;
      await new Promise((r) => setTimeout(r, CONNECTION_POLL_MS));
    }
    return false;
  };

  /**
   * 确保连接建立并完成会话初始化。
   * 成功的连接会持续占用槽位，由调用方在任务结束时释放。
   * @param {string} tokenId - Token ID
   * @param {Array|object} tokens - Token 列表或其响应式引用
   * @param {number} maxRetries - 最大重试次数
   * @param {function} [onSlotChange] - 槽位占用变化通知
   * @returns {Promise<boolean>} 连接可用时返回 true
   * @throws {Error} 微信停止、Token 缺失或重试后仍超时
   */
  const ensureConnection = async (
    tokenId,
    tokens,
    maxRetries = 2,
    onSlotChange = null,
  ) => {
    const tokenList = Array.isArray(tokens) ? tokens : tokens?.value || [];
    const latestToken = tokenList.find((t) => t.id === tokenId);
    if (!latestToken) {
      throw new Error(`Token not found: ${tokenId}`);
    }

    const status = tokenStore.getWebSocketStatus(tokenId);
    let connected = status === "connected";

    if (!connected) {
      // 等待连接槽位，限制并发连接数
      await waitForConnectionSlot();
      onSlotChange?.(true);

      log(
        `正在连接... (队列: ${connectionQueue.active}/${batchSettings.maxActive})`,
      );

      tokenStore.createWebSocketConnection(
        tokenId,
        latestToken.token,
        latestToken.wsUrl,
      );
      connected = await waitForConnection(tokenId);

      if (!connected && maxRetries > 0) {
        log("连接超时，尝试重连...", "warning");

        tokenStore.closeWebSocketConnection(tokenId);
        await new Promise((r) => setTimeout(r, batchSettings.reconnectDelay));

        log("正在重连...");

        const refreshedToken = tokenList.find((t) => t.id === tokenId);
        tokenStore.createWebSocketConnection(
          tokenId,
          refreshedToken.token,
          refreshedToken.wsUrl,
        );

        connected = await waitForConnection(tokenId);
      }

      if (!connected) {
        // 连接失败：关闭半开连接并释放槽位，避免句柄与计数残留
        try {
          tokenStore.closeWebSocketConnection(tokenId);
        } finally {
          releaseConnectionSlot();
          onSlotChange?.(false);
        }
        throw new Error("连接失败 (重试后仍超时)");
      }
    }

    // 连接成功，槽位保持占用，直到任务完成后手动释放

    // Initialize Game Data (Critical for Battle Version and Session)
    try {
      // Fetch Role Info first (Standard flow)
      await tokenStore.sendMessageWithPromise(
        tokenId,
        "role_getroleinfo",
        {},
        5000,
      );

      // Fetch Battle Version
      const res = await tokenStore.sendMessageWithPromise(
        tokenId,
        "fight_startlevel",
        {},
        5000,
      );
      if (res?.battleData?.version) {
        tokenStore.setBattleVersion(res.battleData.version);
      }
    } catch (e) {
      log(`初始化数据失败: ${e.message}`, "warning");
    }

    return true;
  };

  /**
   * 关闭连接并释放槽位
   * @param {string} tokenId - Token ID
   * @param {string} tokenName - Token名称
   * @param {string} [label] - 日志尾部说明
   */
  const closeConnection = (tokenId, tokenName, label = "连接已关闭") => {
    tokenStore.closeWebSocketConnection(tokenId);
    releaseConnectionSlot();
    log(
      `${tokenName} ${label}  (队列: ${connectionQueue.active}/${batchSettings.maxActive})`,
    );
  };

  return {
    connectionQueue,
    waitForConnectionSlot,
    releaseConnectionSlot,
    waitForConnection,
    ensureConnection,
    closeConnection,
  };
}

/**
 * 活动状态辅助函数
 * @returns {object} - 活动状态
 */
export const getActivityStatus = () => {
  const now = new Date();
  const day = now.getDay();
  const hour = now.getHours();

  // 计算当前活动周
  const start = new Date("2025-12-12T12:00:00"); // 起始时间：黑市周开始
  const weekDuration = 7 * 24 * 60 * 60 * 1000; // 一周毫秒数
  const cycleDuration = 3 * weekDuration; // 三周期毫秒数

  const elapsed = now - start;
  let currentActivityWeek = null;

  if (elapsed >= 0) {
    const cyclePosition = elapsed % cycleDuration;
    if (cyclePosition < weekDuration) {
      currentActivityWeek = "黑市周";
    } else if (cyclePosition < 2 * weekDuration) {
      currentActivityWeek = "招募周";
    } else {
      currentActivityWeek = "宝箱周";
    }
  }

  return {
    // 梦境活动开放 (周日、周一、周三、周四)
    ismengjingActivityOpen: day === 0 || day === 1 || day === 3 || day === 4,
    // 宝库活动开放 (非周一、周二)
    isbaokuActivityOpen: day !== 1 && day !== 2,
    // 竞技场活动开放 (6点到22点)
    isarenaActivityOpen: hour >= 6 && hour < 22,
    // 当前活动周
    currentActivityWeek,
    // 怪异塔活动开放 (黑市周)
    isWeirdTowerActivityOpen: currentActivityWeek === "黑市周",
  };
};

/**
 * 日期辅助函数
 * @returns {number} - 今日开始时间戳（秒）
 */
export const getTodayStartSec = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
};

/**
 * 检查今日是否可用
 * @param {number} lastTimeSec - 上次使用时间戳（秒）
 * @returns {boolean} - 今日是否可用
 */
export const isTodayAvailable = (lastTimeSec) => {
  if (!lastTimeSec || typeof lastTimeSec !== "number") return true;
  return lastTimeSec < getTodayStartSec();
};

/**
 * 计算月度任务进度
 * @returns {number} - 进度百分比（0-1）
 */
export const calculateMonthProgress = () => {
  const now = new Date();
  const daysInMonth = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0,
  ).getDate();
  const dayOfMonth = now.getDate();
  return Math.min(1, Math.max(0, dayOfMonth / daysInMonth));
};

/**
 * 竞技场目标ID选择
 * @param {object} targets - 目标列表
 * @returns {number|null} - 目标ID
 */
export const pickArenaTargetId = (targets) => {
  const candidate =
    targets?.rankList?.[0] ||
    targets?.roleList?.[0] ||
    targets?.targets?.[0] ||
    targets?.targetList?.[0] ||
    targets?.list?.[0];

  if (candidate?.roleId) return candidate.roleId;
  if (candidate?.id) return candidate.id;
  return targets?.roleId || targets?.id;
};
