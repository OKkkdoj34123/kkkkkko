/**
 * WebSocket connection manager for batch task runs.
 *
 * Owns the shared connection slot queue, connection establishment with one retry,
 * and the post-connect session warm-up. Cancellation is cooperative: `shouldStop`
 * is polled while waiting, so a stopped batch can never block on a full queue.
 */

import { listConnectionOwners } from "../connectionLifecycle.js";

// 全局连接占用（展示用，等于 push + batch 之和）
export const connectionQueue = { active: 0 };

const SLOT_POLL_MS = 500;
/** 任务建连前最多等推关释放该账号的时间。 */
const PUSH_RELEASE_WAIT_MS = 15_000;

/**
 * 等推关把某个账号的连接让出来（推关在任务窗口会主动 yield）。
 * 不让出就硬连，会把推关的 socket 顶掉，服务器返回 200350 之类的错误。
 * @param {string} tokenId 账号 id。
 * @param {number} [timeoutMs] 最长等待。
 * @returns {Promise<boolean>} 是否已释放（超时返回 false，调用方可继续但会记录告警）。
 */
async function waitForPushRelease(tokenId, timeoutMs = PUSH_RELEASE_WAIT_MS) {
  const start = Date.now();
  for (;;) {
    if (!listConnectionOwners(tokenId).includes("push")) return true;
    if (Date.now() - start >= timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
const CONNECTION_POLL_MS = 500;
const OWNERS = ["push", "batch"];

/**
 * 连接预算：一个全局上限 + 各使用方配额。
 *
 * 旧实现让两个页面各自拿自己的 maxActive 去比对同一个计数器，
 * 结果配额大的可以先占满、配额小的长期饥饿，且总连接数可能超过任一上限。
 */
const budget = {
  globalMax: 6,
  quotas: { push: 2, batch: 4 },
  used: { push: 0, batch: 0 },
  // 最近一次"想用槽位"的时间与排队人数，用于判断对端是否真的空闲
  demand: { push: 0, batch: 0 },
  waiters: { push: 0, batch: 0 },
};

// 槽位租约：持有者需定期 touch，超时未续期由看门狗回收，避免交接异常导致槽位永久泄漏
const SLOT_LEASE_MS = 300_000;
const WATCHDOG_MS = 15_000;
/** @type {Array<{owner: string, tokenId: string, at: number, touchedAt: number}>} */
let leases = [];
let leakedSlots = 0;
let watchdogTimer = null;

const dropLease = (owner, tokenId) => {
  for (let i = leases.length - 1; i >= 0; i -= 1) {
    const lease = leases[i];
    if (lease.owner !== owner) continue;
    if (tokenId && String(lease.tokenId) !== String(tokenId)) continue;
    leases.splice(i, 1);
    return true;
  }
  return false;
};

const startWatchdog = () => {
  if (watchdogTimer || typeof window === "undefined") return;
  watchdogTimer = setInterval(() => {
    const now = Date.now();
    const expired = leases.filter(
      (lease) => now - lease.touchedAt > SLOT_LEASE_MS,
    );
    if (!expired.length) return;
    for (const lease of expired) {
      dropLease(lease.owner, lease.tokenId);
      leakedSlots += 1;
    }
    syncUsed();
    console.warn(
      `[conn] 回收 ${expired.length} 个超时槽位（持有超过 ${SLOT_LEASE_MS / 1000}s 未续期）`,
    );
  }, WATCHDOG_MS);
};

// 新建 WebSocket 的并发闸门：配额再大，同一时刻也只允许 N 条在握手，
// 否则服务器侧容易直接超时（表现为"重连 9 次全部 8000ms 未就绪"）。
const connectGate = { active: 0, max: 2, waiters: 0, stalled: 0 };
// 每个许可的发放时间：超过 20 秒仍未归还视为卡死，强制回收，避免整批账号永远停在"正在连接"
const PERMIT_MAX_HOLD_MS = 20_000;
/** @type {number[]} */
const permitHeldAt = [];
let permitWatchdog = null;

const startPermitWatchdog = () => {
  if (permitWatchdog || typeof window === "undefined") return;
  permitWatchdog = setInterval(() => {
    const now = Date.now();
    let recovered = 0;
    while (permitHeldAt.length && now - permitHeldAt[0] > PERMIT_MAX_HOLD_MS) {
      permitHeldAt.shift();
      if (connectGate.active > 0) connectGate.active -= 1;
      recovered += 1;
    }
    if (!recovered) return;
    connectGate.stalled += recovered;
    console.warn(`[conn] 回收 ${recovered} 个卡死的握手许可`);
  }, 10_000);
};
const CONNECT_POLL_MS = 200;

const normalizeOwner = (owner) => (OWNERS.includes(owner) ? owner : "batch");

const totalUsed = () => budget.used.push + budget.used.batch;

/** 用租约重新推导占用数：唯一的真相来源，释放天然幂等。 */
const syncUsed = () => {
  budget.used.push = leases.filter((lease) => lease.owner === "push").length;
  budget.used.batch = leases.filter((lease) => lease.owner === "batch").length;
  connectionQueue.active = totalUsed();
  return connectionQueue.active;
};

/**
 * 配置连接预算。只覆盖传入的字段，其余保持不变。
 * @param {object} [options] 预算配置。
 * @param {number} [options.globalMax] 全局最大并发连接数。
 * @param {object} [options.quotas] 各使用方配额，如 `{ push: 2, batch: 4 }`。
 * @returns {{globalMax: number, quotas: object, used: object, total: number}} 生效后的预算快照。
 */
export function configureConnectionBudget({ globalMax, quotas } = {}) {
  if (Number.isFinite(globalMax) && globalMax > 0)
    budget.globalMax = Math.floor(globalMax);
  if (quotas && typeof quotas === "object") {
    for (const owner of OWNERS) {
      const value = Number(quotas[owner]);
      if (Number.isFinite(value) && value >= 0)
        budget.quotas[owner] = Math.floor(value);
    }
  }
  // 单方配额不允许超过全局上限，避免配置自相矛盾
  for (const owner of OWNERS)
    budget.quotas[owner] = Math.min(budget.quotas[owner], budget.globalMax);
  return getConnectionBudget();
}

/**
 * 当前预算与占用快照。
 * @returns {{globalMax: number, quotas: object, used: object, total: number}} 快照。
 */
export function getConnectionBudget() {
  return {
    globalMax: budget.globalMax,
    quotas: { ...budget.quotas },
    used: { ...budget.used },
    waiters: { ...budget.waiters },
    total: totalUsed(),
    connect: { ...connectGate },
    leases: leases.length,
    leaked: leakedSlots,
  };
}

/**
 * 配置"同时握手"的并发上限。
 * @param {number} value 允许同时建立的连接数（1-10）。
 * @returns {void}
 */
export function setConnectConcurrency(value) {
  const next = Math.floor(Number(value));
  if (Number.isFinite(next) && next > 0)
    connectGate.max = Math.min(10, Math.max(1, next));
}

/**
 * 申请一个"可以开始握手"的许可。
 * @param {object} [options] 选项。
 * @param {Function} [options.shouldStop] 返回 true 时抛 interrupted。
 * @returns {Promise<void>} 获得许可后 resolve。
 */
export async function acquireConnectPermit({ shouldStop = () => false } = {}) {
  startPermitWatchdog();
  let waiting = false;
  for (;;) {
    if (shouldStop()) {
      if (waiting && connectGate.waiters > 0) connectGate.waiters -= 1;
      const error = new Error("任务已停止，取消连接");
      error.interrupted = true;
      throw error;
    }
    if (connectGate.active < connectGate.max) {
      connectGate.active += 1;
      permitHeldAt.push(Date.now());
      if (waiting && connectGate.waiters > 0) connectGate.waiters -= 1;
      return;
    }
    if (!waiting) {
      waiting = true;
      connectGate.waiters += 1;
    }
    await new Promise((r) => setTimeout(r, CONNECT_POLL_MS));
  }
}

/** 释放握手许可。 */
export function releaseConnectPermit() {
  if (connectGate.active > 0) connectGate.active -= 1;
  permitHeldAt.shift();
}

/**
 * 测试/重置用：清空占用并可指定初始占用与配额。
 * @param {object} [initial] 初始状态。
 * @param {object} [initial.used] 各使用方已占用数。
 * @param {object} [initial.quotas] 配额覆盖。
 * @param {number} [initial.globalMax] 全局上限覆盖。
 */
export function resetConnectionBudget(initial = {}) {
  leases = [];
  leakedSlots = 0;
  permitHeldAt.length = 0;
  connectGate.active = 0;
  connectGate.waiters = 0;
  connectGate.stalled = 0;
  budget.used = { push: 0, batch: 0 };
  if (initial.used) {
    for (const owner of OWNERS) {
      const value = Number(initial.used[owner]);
      if (Number.isFinite(value) && value >= 0)
        budget.used[owner] = Math.floor(value);
    }
  }
  configureConnectionBudget(initial);
  // 用初始占用造出等量"占位租约"，保证 used 与 leases 一致
  for (const owner of OWNERS) {
    for (let i = 0; i < budget.used[owner]; i += 1) {
      leases.push({
        owner,
        tokenId: `seed_${owner}_${i}`,
        at: Date.now(),
        touchedAt: Date.now(),
      });
    }
  }
  syncUsed();
}

/**
 * 申请一个连接槽位：先看本方配额，再看全局上限。
 * @param {object} [options] 参数。
 * @param {"push"|"batch"} [options.owner] 使用方。
 * @param {string} [options.tokenId] 账号 id（用于租约与定向释放）。
 * @param {Function} [options.shouldStop] 返回 true 时放弃等待并抛出 interrupted 错误。
 * @param {Function} [options.onWait] 首次进入等待时回调，便于记一次日志。
 * @returns {Promise<number>} 当前总占用数。
 * @throws {Error} 取消时抛出带 interrupted 标记的错误。
 */
export async function acquireConnectionSlot({
  owner = "batch",
  tokenId = "",
  shouldStop = () => false,
  onWait,
} = {}) {
  const ownerKey = normalizeOwner(owner);
  const assertNotStopped = () => {
    if (shouldStop()) {
      const error = new Error("任务已停止，取消等待连接");
      error.interrupted = true;
      throw error;
    }
  };

  const otherKey = ownerKey === "push" ? "batch" : "push";
  let notified = false;
  let waiting = false;
  try {
    for (;;) {
      assertNotStopped();
      budget.demand[ownerKey] = Date.now();

      const globalLeft = totalUsed() < budget.globalMax;
      const quotaLeft = budget.used[ownerKey] < budget.quotas[ownerKey];
      // 超出本方配额时允许"借用"剩余全局槽位，但仅当对方最近 5 秒没有需求；
      // **仅推关可借用**：日常任务必须严格遵守「最大并发数(maxActive)」，
      // 否则推关空闲时 batch 会一路涨到全局上限（日志出现 队列 6/4）。
      const otherIdle = Date.now() - (budget.demand[otherKey] || 0) > 5000;
      const otherFull = budget.used[otherKey] >= budget.quotas[otherKey];
      const canBorrow =
        ownerKey === "push" && globalLeft && (otherIdle || otherFull);

      if (globalLeft && (quotaLeft || canBorrow)) {
        leases.push({
          owner: ownerKey,
          tokenId: tokenId ? String(tokenId) : "",
          at: Date.now(),
          touchedAt: Date.now(),
        });
        startWatchdog();
        return syncUsed();
      }

      if (!waiting) {
        waiting = true;
        budget.waiters[ownerKey] += 1;
      }
      if (!notified) {
        notified = true;
        onWait?.({
          owner: ownerKey,
          reason: quotaLeft ? "global" : "quota",
          budget: getConnectionBudget(),
        });
      }
      await new Promise((r) => setTimeout(r, SLOT_POLL_MS));
    }
  } finally {
    if (waiting && budget.waiters[ownerKey] > 0) budget.waiters[ownerKey] -= 1;
  }
}

/**
 * 释放一个连接槽位（重复释放不会把计数压成负数）。
 * @param {"push"|"batch"} [owner] 使用方。
 * @returns {number} 释放后的总占用数。
 */
export function releaseConnectionSlot(owner = "batch", tokenId = "") {
  const ownerKey = normalizeOwner(owner);
  // 只有确实存在租约才回收，重复释放是幂等的
  if (!dropLease(ownerKey, tokenId)) {
    // 指定了账号但租约不存在（已超时回收/重复释放）→ 幂等返回
    if (tokenId) return syncUsed();
    // 未指定账号时按"该 owner 最旧的一条"回收，兼容旧调用
    const fallback = leases.find((lease) => lease.owner === ownerKey);
    if (!fallback) return syncUsed();
    dropLease(ownerKey, fallback.tokenId);
  }
  return syncUsed();
}

/**
 * 续期槽位租约（战斗中每次循环调用）。
 * @param {"push"|"batch"} owner 使用方。
 * @param {string} [tokenId] 账号 id。
 * @returns {boolean} 是否找到并续期。
 */
export function touchConnectionSlot(owner = "batch", tokenId = "") {
  const ownerKey = normalizeOwner(owner);
  const lease = leases.find(
    (item) =>
      item.owner === ownerKey && (!tokenId || item.tokenId === String(tokenId)),
  );
  if (!lease) return false;
  lease.touchedAt = Date.now();
  return true;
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
   * 等待连接槽位（与推关页共用同一全局预算；配额取自批量设置）
   * @returns {Promise<number>} 当前占用的槽位数量。
   */
  const waitForConnectionSlot = () => {
    configureConnectionBudget({
      quotas: { batch: batchSettings.maxActive },
      globalMax: batchSettings.globalMaxConnections,
    });
    return acquireConnectionSlot({
      owner: "batch",
      shouldStop,
      onWait: ({ reason, budget: snapshot }) => {
        if (reason === "quota")
          log(
            `批量连接配额已满（${snapshot.used.batch}/${snapshot.quotas.batch}），等待其他账号结束…`,
            "warning",
          );
        else
          log(
            `全局连接数已达上限（${snapshot.total}/${snapshot.globalMax}），等待中…`,
            "warning",
          );
      },
    });
  };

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
      // 推关在任务窗口会主动让出；这里再等最多 15 秒，避免两边互相顶 socket
      const released = await waitForPushRelease(tokenId);
      if (!released)
        log(
          "推关仍占用该账号（已等 15s），继续连接可能触发服务器 200350",
          "warning",
        );

      // 等待连接槽位，限制并发连接数
      await waitForConnectionSlot();
      onSlotChange?.(true);

      // 显示本任务（batch）占用而非全局总数，避免"6/4"这种误导读数
      log(
        `正在连接... (本任务并发: ${getConnectionBudget().used.batch}/${batchSettings.maxActive})`,
      );

      // 任务侧连接也要有"多次 + 退避 + 每次过握手闸门"的健壮重试：
      // 原来只重连 1 次、固定等待，且第二次建连绕过了 connectPermit。
      // maxRetries 语义保持"重试次数"：总尝试 = maxRetries + 1（默认 2 次重试 = 3 次尝试）
      const attempts = Math.max(1, (Number(maxRetries) || 0) + 1);
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (attempt > 1) {
          tokenStore.closeWebSocketConnection(tokenId);
          const base = Number(batchSettings.reconnectDelay) || 1000;
          const raw = Math.min(8000, base * 2 ** (attempt - 2));
          const delay = Math.round(raw * (0.8 + Math.random() * 0.4));
          log(
            `第 ${attempt}/${attempts} 次重连，等待 ${(delay / 1000).toFixed(1)}s…`,
            "warning",
          );
          await new Promise((r) => setTimeout(r, delay));
          log("正在重连...");
        }
        await acquireConnectPermit({ shouldStop });
        try {
          const fresh = tokenList.find((t) => t.id === tokenId) || latestToken;
          tokenStore.createWebSocketConnection(
            tokenId,
            fresh.token,
            fresh.wsUrl,
          );
        } finally {
          releaseConnectPermit();
        }
        connected = await waitForConnection(tokenId);
        if (connected) break;
        log(`第 ${attempt}/${attempts} 次连接超时`, "warning");
      }

      if (!connected) {
        // 连接失败：关闭半开连接并释放槽位，避免句柄与计数残留
        try {
          tokenStore.closeWebSocketConnection(tokenId);
        } finally {
          releaseConnectionSlot("batch");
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
      // 常见于"该账号上一场战斗尚未结算"（如推关正在打），等 1.5s 再试一次
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        const retry = await tokenStore.sendMessageWithPromise(
          tokenId,
          "fight_startlevel",
          {},
          5000,
        );
        if (retry?.battleData?.version)
          tokenStore.setBattleVersion(retry.battleData.version);
      } catch (retryError) {
        log(
          `初始化数据失败: ${retryError.message}（若该账号正在推关战斗中，属正常的会话冲突）`,
          "warning",
        );
      }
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
    releaseConnectionSlot("batch");
    const snapshot = getConnectionBudget();
    log(
      `${tokenName} ${label}  (连接: ${snapshot.total}/${snapshot.globalMax})`,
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
