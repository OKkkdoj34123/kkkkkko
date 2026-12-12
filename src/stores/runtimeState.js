/**
 * 共享运行态（推关 / 定时）+ 命令总线，供统一面板与状态条消费。
 *
 * 写入方：PushingLevels（推关快照）、BatchDailyTasks（批量/队列/任务快照）
 * 读取方：RuntimeStatusBar、BattleConsolePanel
 * 指令：作战台 → 各页面（停止推关、立即执行任务等），最多 1 秒内被取走。
 */

import { reactive } from "vue";
import {
  BATCH_STATE_DEFAULT,
  createCommandBus,
  mergeBatchState,
  mergePushState,
  PUSH_STATE_DEFAULT,
} from "@/utils/runtimeStateCore";

/** 推关侧发布的状态。 */
export const pushRuntime = reactive({ ...PUSH_STATE_DEFAULT, tokens: [] });

/** 批量/定时侧发布的状态。 */
export const batchRuntime = reactive({
  ...BATCH_STATE_DEFAULT,
  queue: [],
  tasks: [],
  statusCount: { ...BATCH_STATE_DEFAULT.statusCount },
});

const bus = createCommandBus();
/** 指令版本号：每次发送自增，供页面 watch 触发消费。 */
export const commandVersion = reactive({ value: 0 });

/**
 * 发布推关状态（节流由调用方控制）。
 * @param {object} patch 增量状态。
 * @returns {void}
 */
export function reportPushState(patch) {
  const merged = mergePushState(pushRuntime, patch);
  Object.assign(pushRuntime, merged);
}

/**
 * 发布批量/定时状态。
 * @param {object} patch 增量状态。
 * @returns {void}
 */
export function reportBatchState(patch) {
  const merged = mergeBatchState(batchRuntime, patch);
  Object.assign(batchRuntime, merged);
}

/**
 * 从作战台发送指令。
 * @param {"push"|"batch"} channel 目标页面。
 * @param {string} type 指令类型，如 stopPush / stopToken / runTask / stopBatch。
 * @param {object} [payload] 参数。
 * @returns {void}
 */
export function sendRuntimeCommand(channel, type, payload = {}) {
  bus.send(channel, type, payload);
  commandVersion.value += 1;
}

/**
 * 页面取走本通道指令。
 * @param {"push"|"batch"} channel 通道。
 * @returns {Array<{type: string, payload: object}>} 指令列表。
 */
export function takeRuntimeCommands(channel) {
  return bus.take(channel);
}

/** 当前待处理指令（排查/展示用）。 */
export function pendingRuntimeCommands() {
  return bus.peek();
}

/** 账号状态计数（转发自 core，供页面直接引用）。 */
export { countTokenStatus } from "@/utils/runtimeStateCore";
