/**
 * 失败账号的"自动重新启用"策略（纯逻辑，不依赖 Vue/浏览器）。
 *
 * 设计原则（见设计稿）：
 * 1. 只对**临时性**故障自动重试：网络 / 资源；
 * 2. 鉴权、账号级、熔断一律人工；
 * 3. 单账号最多 3 次、间隔 5/15/45 分钟（±20% 抖动）；
 * 4. 全局每小时最多 6 次自动尝试，避免批量重连触发风控；
 * 5. 任何手动操作都会取消排队。
 */

export const STOP_KINDS = {
  NETWORK: "network",
  RESOURCE: "resource",
  AUTH: "auth",
  BUSINESS: "business",
  CIRCUIT: "circuit",
  MANUAL: "manual",
  UNKNOWN: "unknown",
};

/** 第一版允许自动重试的分类（business 观察一周后再决定是否纳入）。 */
export const AUTO_RETRY_KINDS = [STOP_KINDS.NETWORK, STOP_KINDS.RESOURCE];

export const AUTO_MAX_ATTEMPTS = 3;
/** 第 1/2/3 次尝试前的等待：5 / 15 / 45 分钟。 */
export const AUTO_DELAYS_MS = [5 * 60_000, 15 * 60_000, 45 * 60_000];
export const AUTO_MAX_PER_HOUR = 6;
/** 抖动比例：±20%，避免多账号同一秒重连。 */
export const AUTO_JITTER = 0.2;

const KIND_LABELS = {
  network: "网络/连接异常",
  resource: "连接资源不足",
  auth: "Token/鉴权异常",
  business: "账号或关卡数据异常",
  circuit: "触发熔断",
  manual: "手动停止",
  unknown: "原因未知",
};

/** 判定顺序很重要：先排除人工与鉴权，最后才落到网络。 */
// 中文关键字与 ASCII 混排：i 用于 WebSocket/Token/401 等大小写差异。
/* eslint-disable regexp/no-useless-flag -- 上面已说明 i 的必要性 */
const PATTERNS = [
  [
    STOP_KINDS.AUTH,
    /token.{0,8}(无效|过期|失效)|鉴权|登录失败|401|403|unauthori[sz]ed|forbidden|被顶|顶号|封禁/i,
  ],
  [STOP_KINDS.CIRCUIT, /熔断/],
  [STOP_KINDS.RESOURCE, /等待连接槽位|配额|连接已满|排队|握手/i],
  [
    STOP_KINDS.NETWORK,
    /websocket|未就绪|断开|网络|超时|timeout|连接失败|重连/i,
  ],
  [STOP_KINDS.BUSINESS, /400340|服务器错误|角色|关卡|结算|未获取到|战斗时间/i],
];

/**
 * 把"停止原因"归类，并判断能否自动重试。
 * @param {object} [input] 输入。
 * @param {string} [input.reason] stoppedReason 文案。
 * @param {boolean} [input.userStopped] 是否用户手动停止。
 * @param {boolean} [input.yielded] 是否因让位退出（轮转/定时任务），不属于失败。
 * @returns {{kind: string, label: string, autoAllowed: boolean, manualRetryOnly: boolean}} 分类结果。
 */
export function classifyStop(input = {}) {
  const reason = String(input.reason || "");
  if (input.yielded)
    return {
      kind: STOP_KINDS.MANUAL,
      label: "让位退出",
      autoAllowed: false,
      manualRetryOnly: false,
    };
  if (input.userStopped)
    return {
      kind: STOP_KINDS.MANUAL,
      label: KIND_LABELS.manual,
      autoAllowed: false,
      manualRetryOnly: false,
    };

  let kind = STOP_KINDS.UNKNOWN;
  for (const [candidate, pattern] of PATTERNS) {
    if (pattern.test(reason)) {
      kind = candidate;
      break;
    }
  }
  const autoAllowed = AUTO_RETRY_KINDS.includes(kind);
  return {
    kind,
    label: KIND_LABELS[kind] || KIND_LABELS.unknown,
    autoAllowed,
    manualRetryOnly: !autoAllowed,
  };
}

/**
 * 第 n 次（从 0 开始）自动尝试前的等待时间。
 * @param {number} attempt 已完成次数（0 表示第 1 次尝试）。
 * @param {Function} [rng] 随机源（测试注入）。
 * @returns {number|null} 毫秒；超出次数返回 null。
 */
export function nextDelayMs(attempt, rng = Math.random) {
  const base = AUTO_DELAYS_MS[attempt];
  if (!Number.isFinite(base)) return null;
  const factor = 1 - AUTO_JITTER + rng() * AUTO_JITTER * 2;
  return Math.max(1000, Math.round(base * factor));
}

/**
 * 握手成功率（近窗口）；没有样本时视为健康。
 * @param {{success: number, total: number}} stats 统计。
 * @returns {number} 0–1。
 */
export function handshakeSuccessRate(stats = {}) {
  const total = Number(stats.total) || 0;
  if (total <= 0) return 1;
  return Math.max(0, Math.min(1, (Number(stats.success) || 0) / total));
}

/**
 * 综合判断现在能否对某个账号发起自动重试。
 * @param {object} item 队列项 `{id, kind, attempt, dueAt}`。
 * @param {object} ctx 上下文。
 * @param {boolean} ctx.enabled 开关。
 * @param {number} ctx.now 当前时间。
 * @param {boolean} [ctx.running] 账号正在跑。
 * @param {boolean} [ctx.userStopped] 用户已停止。
 * @param {boolean} [ctx.taskBlocked] 处于定时任务窗口。
 * @param {number} [ctx.usageRatio] 全局连接占用比（0–1）。
 * @param {number} [ctx.handshakeRate] 握手成功率（0–1）。
 * @param {number} [ctx.attemptsLastHour] 近一小时自动尝试次数。
 * @param {number} [ctx.maxPerHour] 每小时上限。
 * @param {number} [ctx.maxAttempts] 单账号上限。
 * @returns {{ok: boolean, waitMs: number, why: string}} 判定结果。
 */
export function shouldAttempt(item, ctx = {}) {
  const now = Number(ctx.now) || Date.now();
  const maxAttempts = Number(ctx.maxAttempts) || AUTO_MAX_ATTEMPTS;
  const maxPerHour = Number(ctx.maxPerHour) || AUTO_MAX_PER_HOUR;

  if (!ctx.enabled) return { ok: false, waitMs: 0, why: "未开启自动恢复" };
  if (!item) return { ok: false, waitMs: 0, why: "无待重试项" };
  if (item.attempt >= maxAttempts)
    return { ok: false, waitMs: 0, why: "已达重试上限" };
  if (ctx.running) return { ok: false, waitMs: 0, why: "账号正在运行" };
  if (ctx.userStopped) return { ok: false, waitMs: 0, why: "已手动停止" };
  if (!AUTO_RETRY_KINDS.includes(item.kind))
    return { ok: false, waitMs: 0, why: "该故障需人工处理" };
  if (ctx.taskBlocked) return { ok: false, waitMs: 0, why: "定时任务窗口内" };
  if (Number(ctx.attemptsLastHour) >= maxPerHour)
    return { ok: false, waitMs: 0, why: "本小时自动重试次数已用尽" };
  if (Number(ctx.usageRatio) >= 0.8)
    return { ok: false, waitMs: 0, why: "连接占用过高" };
  if (Number(ctx.handshakeRate) < 0.9)
    return { ok: false, waitMs: 0, why: "握手成功率过低" };

  const waitMs = Math.max(0, Number(item.dueAt) - now);
  if (waitMs > 0) return { ok: false, waitMs, why: "退避未到期" };
  return { ok: true, waitMs: 0, why: "" };
}

/**
 * 自动重试队列。
 * @param {object} [options] 选项。
 * @param {Function} [options.now] 时间源。
 * @param {number} [options.maxAttempts] 单账号上限。
 * @param {number} [options.maxPerHour] 每小时上限。
 * @param {Function} [options.rng] 抖动随机源。
 * @returns {object} 队列实例。
 */
export function createAutoRecoverStore(options = {}) {
  const now = options.now || (() => Date.now());
  const maxAttempts = Number(options.maxAttempts) || AUTO_MAX_ATTEMPTS;
  const maxPerHour = Number(options.maxPerHour) || AUTO_MAX_PER_HOUR;
  const rng = options.rng || Math.random;

  /** @type {Map<string, {id: string, kind: string, attempt: number, dueAt: number, lastAt: number, terminal: boolean}>} */
  const items = new Map();
  /** @type {number[]} 近一小时的尝试时间戳 */
  let attemptTimes = [];
  const stats = { scheduled: 0, cancelled: 0, attempts: 0, exhausted: 0 };

  const prune = () => {
    const cutoff = now() - 60 * 60_000;
    attemptTimes = attemptTimes.filter((at) => at >= cutoff);
  };

  return {
    /**
     * 安排一次自动重试（自动分类不允许时直接拒绝）。
     * @param {string} id 账号 id。
     * @param {object} [info] 分类信息（classifyStop 的结果）。
     * @returns {{scheduled: boolean, reason: string, dueAt: number}} 结果。
     */
    schedule(id, info = {}) {
      const key = String(id);
      if (!info.autoAllowed)
        return {
          scheduled: false,
          reason: info.manualRetryOnly ? "该故障需人工处理" : "不可自动重试",
          dueAt: 0,
        };
      const existing = items.get(key);
      const attempt = existing ? existing.attempt : 0;
      if (attempt >= maxAttempts) {
        items.set(key, {
          id: key,
          kind: info.kind || STOP_KINDS.UNKNOWN,
          attempt,
          dueAt: 0,
          lastAt: existing?.lastAt || now(),
          terminal: true,
        });
        return { scheduled: false, reason: "已达重试上限", dueAt: 0 };
      }
      const delay = nextDelayMs(attempt, rng);
      const dueAt = now() + (delay === null ? 0 : delay);
      items.set(key, {
        id: key,
        kind: info.kind || STOP_KINDS.UNKNOWN,
        attempt,
        dueAt,
        lastAt: existing?.lastAt || 0,
        terminal: false,
      });
      stats.scheduled += 1;
      return { scheduled: true, reason: "", dueAt };
    },

    /** 到期待重试的项（不含已终结）。 */
    pending() {
      const ts = now();
      return [...items.values()].filter(
        (item) =>
          !item.terminal && item.attempt < maxAttempts && item.dueAt <= ts,
      );
    },

    /** 全部排队项（含未到期），用于界面展示。 */
    all() {
      return [...items.values()].filter((item) => !item.terminal);
    },

    /** 记录一次已发起的尝试，并安排下一次的退避。 */
    noteAttempt(id) {
      const key = String(id);
      const item = items.get(key);
      if (!item) return null;
      item.attempt += 1;
      item.lastAt = now();
      attemptTimes.push(now());
      stats.attempts += 1;
      const delay = nextDelayMs(item.attempt, rng);
      if (delay === null) {
        item.terminal = true;
        item.dueAt = 0;
        stats.exhausted += 1;
      } else {
        item.dueAt = now() + delay;
      }
      return item;
    },

    /** 成功恢复：清零计数（成功一场或手动启动后调用）。 */
    noteSuccess(id) {
      return items.delete(String(id));
    },

    /** 取消（用户手动操作/账号不再需要）。 */
    cancel(id) {
      const existed = items.delete(String(id));
      if (existed) stats.cancelled += 1;
      return existed;
    },

    /** 清空全部。 */
    clear() {
      items.clear();
      attemptTimes = [];
    },

    /** 近一小时已发起的自动尝试次数。 */
    attemptsLastHour() {
      prune();
      return attemptTimes.length;
    },

    /** 某个账号的排队信息（界面展示用）。 */
    snapshotOf(id) {
      const item = items.get(String(id));
      if (!item || item.terminal) return null;
      return {
        kind: item.kind,
        attempt: item.attempt,
        dueAt: item.dueAt,
        waitMs: Math.max(0, item.dueAt - now()),
        maxAttempts,
      };
    },

    /** 汇总统计（含已终结数量，用于界面/日志）。 */
    stats() {
      prune();
      return {
        ...stats,
        pending: this.pending().length,
        queued: this.all().length,
        attemptsLastHour: attemptTimes.length,
        maxAttempts,
        maxPerHour,
      };
    },
  };
}
