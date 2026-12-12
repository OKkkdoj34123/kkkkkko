/**
 * 定时任务"到点"判定（纯逻辑，便于单测）。
 *
 * 旧实现用 `HH:mm` 全等匹配：后台标签被节流、机器休眠、或一次 tick 跨过整分钟时，
 * 任务会被永久跳过且只留下一个去重键，用户完全无从察觉。
 * 这里改成"时间窗 + 按计划分钟去重"：只要当前时间落在计划时刻后 5 分钟内，
 * 且这个计划分钟还没执行过，就补跑一次。
 */

/** 允许补跑的时间窗（毫秒）。 */
export const CATCH_UP_MS = 5 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * 取某个时刻所在分钟的开始时间。
 * @param {Date|number} time 时间。
 * @returns {Date} 该分钟起点。
 */
export function minuteStart(time) {
  const date = time instanceof Date ? time : new Date(time);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    0,
    0,
  );
}

/**
 * 当日计划时刻。
 * @param {object} task 任务定义（runTime 形如 "08:00"）。
 * @param {Date} now 当前时间。
 * @returns {Date|null} 计划时刻；格式非法时为 null。
 */
export function dailyScheduledAt(task, now) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(task.runTime || ""));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  return at;
}

/**
 * 在最近几分钟里找到最近一次命中 cron 的计划分钟。
 * @param {object} task 任务定义。
 * @param {Date} now 当前时间。
 * @param {Function} matcher cron 匹配函数 `(expr, date) => boolean`。
 * @param {number} [lookbackMinutes] 回溯分钟数。
 * @returns {Date|null} 命中的计划分钟；无命中时为 null。
 */
export function cronScheduledAt(
  task,
  now,
  matcher,
  lookbackMinutes = Math.ceil(CATCH_UP_MS / MINUTE_MS),
) {
  if (!task.cronExpression || typeof matcher !== "function") return null;
  const base = minuteStart(now).getTime();
  for (let i = 0; i <= lookbackMinutes; i += 1) {
    const candidate = new Date(base - i * MINUTE_MS);
    try {
      if (matcher(task.cronExpression, candidate)) return candidate;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 计算"现在应该执行的那个计划时刻"。
 *
 * 规则：
 * - 落在 [计划时刻, 计划时刻 + 补跑窗口] 内 → 返回该计划时刻；
 * - `daily` 任务跨零点时，回看到前一天的计划时刻；
 * - 超出窗口视为错过（不再补跑，避免开机后一次性补一堆）。
 *
 * @param {object} task 任务定义。
 * @param {Date} now 当前时间。
 * @param {object} [options] 选项。
 * @param {Function} [options.cronMatcher] cron 匹配函数。
 * @param {number} [options.catchUpMs] 补跑窗口。
 * @returns {Date|null} 需要执行的计划时刻。
 */
export function resolveDueAt(task, now, options = {}) {
  const catchUpMs = Number.isFinite(options.catchUpMs)
    ? options.catchUpMs
    : CATCH_UP_MS;
  if (!task || !task.enabled) return null;

  let at = null;
  if (task.runType === "cron") {
    at = cronScheduledAt(
      task,
      now,
      options.cronMatcher,
      Math.ceil(catchUpMs / MINUTE_MS),
    );
  } else {
    at = dailyScheduledAt(task, now);
    // 跨零点：00:0x 时仍应补跑前一天 23:5x 的任务
    if (at && at.getTime() > now.getTime()) {
      const previous = new Date(at.getTime() - DAY_MS);
      if (now.getTime() - previous.getTime() <= catchUpMs) at = previous;
    }
  }
  if (!at) return null;

  const diff = now.getTime() - at.getTime();
  if (diff < 0 || diff > catchUpMs) return null;
  return at;
}

/**
 * 去重键：按"计划分钟"而不是"当前分钟"，保证补跑不会重复执行。
 * @param {object} task 任务定义。
 * @param {Date} at 计划时刻。
 * @returns {string} 形如 `任务id_YYYYMM_DD_HH_mm`。
 */
export function executionKey(task, at) {
  const date = at instanceof Date ? at : new Date(at);
  const month = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}`;
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${task.id}_${month}_${day}_${hour}_${minute}`;
}
