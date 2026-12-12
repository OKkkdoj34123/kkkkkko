/**
 * 定时任务调度宿主（布局级单例）。
 *
 * 之前调度器的 10s 轮询写在 BatchDailyTasks 组件里：一旦刷新后没进过该页，
 * 定时任务根本不会被触发，推关协调器也拿不到"下一个任务时刻"。
 * 这里把"到点判定 + 去重"提到应用布局层，页面只负责注册执行器。
 *
 * 没有执行器（批量页没打开）时不静默丢弃：写入 pendingDue，
 * 下次进入批量页的 15 分钟内补执行一次，并明确告警。
 */

import { ref } from "vue";
import { reportBatchState } from "@/stores/runtimeState";
import {
  calculateNextExecutionTime,
  matchesCronExpression,
  validateCronExpression,
} from "@/utils/batch";
import { runtimeCoordinator } from "@/utils/runtimeCoordinator";

const TICK_MS = 10_000;
const TASKS_KEY = "scheduledTasks";
const PENDING_KEY = "schedulerPendingDue";
const PENDING_TTL_MS = 15 * 60 * 1000;
const PENDING_MAX = 20;

export const schedulerHostState = ref({
  running: false,
  lastTickAt: 0,
  lastTaskName: "",
  pendingCount: 0,
  hasExecutor: false,
});

let timer = null;
let executor = null;
let warnedNoExecutor = false;

const readTasks = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(TASKS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const readPending = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writePending = (list) => {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-PENDING_MAX)));
  } catch {
    // 存储不可用时只影响补执行能力。
  }
};

/** 记录一次"到点了但没人执行"。 */
const rememberPending = (task, dueAt) => {
  const now = Date.now();
  const list = readPending().filter(
    (item) => now - item.dueAt < PENDING_TTL_MS,
  );
  if (list.some((item) => item.taskId === task.id && item.dueAt === dueAt))
    return;
  list.push({ taskId: task.id, name: task.name, dueAt });
  writePending(list);
  schedulerHostState.value = {
    ...schedulerHostState.value,
    pendingCount: list.length,
  };
  if (!warnedNoExecutor) {
    warnedNoExecutor = true;
    console.warn(
      "[scheduler] 定时任务已到点，但批量日常页未打开；已记为待执行，打开后 15 分钟内会自动补跑。",
    );
  }
};

/** 计算去重键（必须与页面原有格式保持一致，避免历史记录失效）。 */
const executionKey = (task, now) => {
  const month = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  const day = String(now.getDate()).padStart(2, "0");
  const hour = String(now.getHours()).padStart(2, "0");
  const minute = String(now.getMinutes()).padStart(2, "0");
  return `${task.id}_${month}_${day}_${hour}_${minute}`;
};

/** 判断任务此刻是否到点。 */
const isDue = (task, now) => {
  if (task.runType === "cron") {
    if (!task.cronExpression) return false;
    if (!validateCronExpression(task.cronExpression).valid) return false;
    return matchesCronExpression(task.cronExpression, now);
  }
  const nowTime = now.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  return nowTime === task.runTime;
};

/**
 * 把"下次执行时刻 + 涉及账号"同步给推关协调器。
 * 由宿主统一发布，任何页面（哪怕没打开批量页）都能拿到窗口。
 * @param {Array<object>} tasks 定时任务列表。
 * @returns {void}
 */
const publishScopes = (tasks) => {
  const scopes = tasks
    .filter((task) => task.enabled && task.id)
    .map((task) => {
      const next = calculateNextExecutionTime(task);
      return {
        at: Number(next),
        name: task.name,
        tokenIds: task.connectedTokens || task.selectedTokens || [],
      };
    })
    .filter((scope) => Number.isFinite(scope.at) && scope.at > 0);
  runtimeCoordinator.setScheduledScopes(scopes);
};

const tick = () => {
  const now = new Date();
  schedulerHostState.value = {
    ...schedulerHostState.value,
    lastTickAt: now.getTime(),
    hasExecutor: Boolean(executor),
  };
  const tasks = readTasks();
  publishScopes(tasks);
  // 没打开批量页时也要让状态条/作战台看得到任务与下次执行时间
  reportBatchState({
    scheduledCount: tasks.filter((task) => task.enabled).length,
    tasks: tasks.map((task) => ({
      id: task.id,
      name: task.name,
      enabled: Boolean(task.enabled),
      nextAt: task.enabled ? Number(calculateNextExecutionTime(task)) || null : null,
      taskCount: (task.selectedTasks || []).length,
      tokenCount: (task.connectedTokens || task.selectedTokens || []).length,
    })),
  });
  for (const task of tasks) {
    if (!task.enabled || !task.id) continue;
    if (!isDue(task, now)) continue;

    const key = executionKey(task, now);
    const storageKey = `lastTaskExecution_${task.id}`;
    if (localStorage.getItem(storageKey) === key) continue;
    localStorage.setItem(storageKey, key);

    schedulerHostState.value = {
      ...schedulerHostState.value,
      lastTaskName: task.name || task.id,
    };

    if (executor) {
      try {
        executor(task);
      } catch (error) {
        console.error("[scheduler] 执行器调用失败:", error);
      }
    } else {
      rememberPending(task, now.getTime());
    }
  }
};

/**
 * 启动调度宿主（幂等）。
 * @returns {void}
 */
export function startSchedulerHost() {
  if (timer) return;
  tick();
  timer = setInterval(tick, TICK_MS);
  schedulerHostState.value = { ...schedulerHostState.value, running: true };
}

/** 停止调度宿主（页面整体卸载时调用）。 */
export function stopSchedulerHost() {
  if (timer) clearInterval(timer);
  timer = null;
  warnedNoExecutor = false;
  schedulerHostState.value = { ...schedulerHostState.value, running: false };
}

/**
 * 注册任务执行器（批量日常页挂载时调用）。
 * @param {Function} fn 接收 task 对象的执行函数。
 * @returns {void}
 */
export function registerTaskExecutor(fn) {
  executor = typeof fn === "function" ? fn : null;
  schedulerHostState.value = {
    ...schedulerHostState.value,
    hasExecutor: Boolean(executor),
  };
}

/** 注销执行器（批量日常页卸载时调用）。 */
export function unregisterTaskExecutor() {
  executor = null;
  schedulerHostState.value = {
    ...schedulerHostState.value,
    hasExecutor: false,
  };
}

/**
 * 取出未执行的到点任务（有效期内），用于进入批量页时补跑。
 * @returns {Array<{taskId: string, name: string, dueAt: number}>} 待执行列表。
 */
export function takePendingDue() {
  const now = Date.now();
  const fresh = readPending().filter(
    (item) => now - item.dueAt < PENDING_TTL_MS,
  );
  writePending([]);
  schedulerHostState.value = { ...schedulerHostState.value, pendingCount: 0 };
  return fresh;
}
