<template>
  <div class="bc-content">
    <div class="bc-summary">
      <n-statistic label="推关账号" :value="pushRuntime.runningCount" />
      <n-statistic label="暂停账号" :value="pushRuntime.pausedCount" />
      <n-statistic label="等待连接" :value="pushRuntime.queuedCount" />
      <n-statistic label="日常执行中" :value="batchRuntime.isRunning ? 1 : 0" />
      <div class="bc-budget">
        <div class="bc-budget-label">连接占用</div>
        <div class="bc-budget-value">
          {{ budget.total
          }}<span class="bc-budget-max">/{{ budget.globalMax }}</span>
        </div>
        <div class="bc-budget-detail">
          推关 {{ budget.used.push }}/{{ budget.quotas.push }} · 日常
          {{ budget.used.batch }}/{{ budget.quotas.batch }} · 握手
          {{ budget.connect.active }}/{{ budget.connect.max }}
        </div>
      </div>
    </div>

    <div v-if="pushRuntime.unlimited" class="bc-rotation bc-unlimited">
      不限并发模式：推关连接不受全局上限约束（当前
      {{ pushRuntime.runningCount }} 个），服务器可能限流，掉线属预期代价
    </div>
    <div v-if="pushRuntime.rotationEnabled" class="bc-rotation">
      轮转：{{ pushRuntime.rotationLabel }} · 已让出
      {{ pushRuntime.handoffs }} 次 · 槽位上限由「同时推关 / 全局上限」共同决定
    </div>
    <n-alert
      v-if="pushRuntime.pauseReason"
      type="warning"
      :bordered="false"
      style="margin-bottom: 12px"
    >
      {{ pushRuntime.pauseReason }}
    </n-alert>
    <n-alert
      v-if="pushRuntime.stoppedReason"
      type="error"
      :bordered="false"
      style="margin-bottom: 12px"
    >
      推关已因异常停止：{{ pushRuntime.stoppedReason }}
    </n-alert>

    <div class="bc-columns">
      <section class="bc-panel">
        <header class="bc-panel-title">
          <span>主线推关</span>
          <n-button size="tiny" quaternary @click="goPush">打开推关页</n-button>
        </header>
        <n-scrollbar style="max-height: 340px">
          <div v-if="!pushRuntime.tokens.length" class="bc-empty">
            当前没有正在推关的账号
          </div>
          <div v-for="token in sortedPushTokens" :key="token.id" class="bc-row">
            <span class="bc-name" :title="token.name">{{
              token.name || token.id
            }}</span>
            <span class="bc-meta">{{
              token.level > 0 ? `Lv.${token.level}` : "关卡 --"
            }}</span>
            <span class="bc-meta">{{ token.wins }}胜{{ token.losses }}败</span>
            <span
              v-if="token.waitMs > 0"
              class="bc-meta"
              :title="`累计轮次 ${token.runs}`"
              >{{ formatWait(token.waitMs) }}</span
            >
            <n-tag
              size="tiny"
              :type="phaseTagType(token)"
              :bordered="false"
              :title="token.stoppedReason || ''"
            >
              {{ phaseLabel(token) }}
            </n-tag>
            <n-button
              size="tiny"
              quaternary
              type="error"
              @click="stopToken(token.id)"
            >
              停止
            </n-button>
          </div>
        </n-scrollbar>
        <n-button
          size="tiny"
          type="error"
          ghost
          style="margin-top: 8px"
          :disabled="!pushRuntime.tokens.length"
          @click="stopAllPush"
        >
          停止全部推关
        </n-button>
      </section>

      <section class="bc-panel">
        <header class="bc-panel-title">
          <span>定时任务</span>
          <n-button size="tiny" quaternary @click="goBatch"
            >打开批量页</n-button
          >
        </header>
        <n-scrollbar style="max-height: 340px">
          <div v-if="!batchRuntime.tasks.length" class="bc-empty">
            还没有配置定时任务
          </div>
          <div v-for="task in batchRuntime.tasks" :key="task.id" class="bc-row">
            <span class="bc-name" :title="task.name">{{ task.name }}</span>
            <span class="bc-meta">{{
              task.enabled ? nextRunText(task) : "已禁用"
            }}</span>
            <span class="bc-meta">{{ task.tokenCount }}号</span>
            <n-button
              size="tiny"
              quaternary
              :disabled="!task.enabled || batchRuntime.isRunning"
              @click="runTask(task)"
            >
              立即执行
            </n-button>
          </div>
        </n-scrollbar>

        <div v-if="batchRuntime.queue.length" class="bc-queue">
          <span class="bc-meta">排队：</span>
          <n-tag
            v-for="(name, index) in batchRuntime.queue"
            :key="`${name}-${index}`"
            size="tiny"
            :bordered="false"
          >
            {{ index + 1 }}. {{ name }}
          </n-tag>
        </div>
        <n-button
          size="tiny"
          type="error"
          ghost
          style="margin-top: 8px"
          :disabled="!batchRuntime.isRunning"
          @click="stopBatch"
        >
          停止当前批量
        </n-button>
      </section>
    </div>

    <n-divider title-placement="left" style="margin: 14px 0 8px 0">
      统一日志
    </n-divider>
    <div class="bc-log-head">
      <n-tabs v-model:value="logCategory" type="segment" size="small">
        <n-tab-pane name="all" tab="全部" />
        <n-tab-pane name="push" tab="推关" />
        <n-tab-pane name="daily" tab="日常" />
        <n-tab-pane name="schedule" tab="定时" />
      </n-tabs>
      <span class="bc-log-cap">每账号最多保留 2000 条，超出按先进先出覆盖</span>
    </div>
    <div class="bc-log-toolbar">
      <n-switch v-model:value="autoScroll" size="small">
        <template #checked>自动滚动</template>
        <template #unchecked>已暂停滚动</template>
      </n-switch>
      <n-button
        v-if="!autoScroll"
        size="tiny"
        quaternary
        @click="scrollToBottom"
      >
        回到底部
      </n-button>
      <span class="bc-log-cap">显示最近 {{ visibleLogs.length }} 条</span>
    </div>
    <div ref="logScrollRef" class="bc-logs" @scroll.passive="onLogScroll">
      <div
        v-for="entry in visibleLogs"
        :key="entry.id"
        class="bc-log-row"
        :class="`lv-${entry.level}`"
      >
        <span class="bc-log-time">{{ formatTime(entry.ts) }}</span>
        <span class="bc-log-cat">{{ categoryLabel(entry.category) }}</span>
        <span class="bc-log-msg"
          >{{ entry.tokenName ? `${entry.tokenName}: ` : ""
          }}{{ entry.message }}</span
        >
      </div>
      <div v-if="!visibleLogs.length" class="bc-empty">暂无日志</div>
    </div>
  </div>
</template>

<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { useRouter } from "vue-router";
import { LOG_CATEGORY_LABELS, logEntries } from "@/stores/logCenter";
import {
  batchRuntime,
  pushRuntime,
  sendRuntimeCommand,
} from "@/stores/runtimeState";
import { getConnectionBudget } from "@/utils/batch/connectionManager";

const router = useRouter();
const logCategory = ref("all");
const now = ref(Date.now());
const budget = ref(getConnectionBudget());
let timer = null;

onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
    budget.value = getConnectionBudget();
  }, 1000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  timer = null;
});

const visibleLogs = computed(() => {
  const list = logEntries.value || [];
  const filtered =
    logCategory.value === "all"
      ? list
      : list.filter((entry) => entry.category === logCategory.value);
  return filtered.slice(-200);
});

const PHASE_LABELS = {
  battling: "战斗中",
  "waiting-slot": "排队中",
  connecting: "连接中",
  reconnecting: "重连中",
  "waiting-window": "等定时任务",
  "rotation-wait": "等下一轮",
  "retry-wait": "等待自动重试",
  cooldown: "冷却中",
  stopped: "已停止",
  idle: "准备中",
};

const PHASE_ORDER = {
  battling: 0,
  connecting: 1,
  reconnecting: 1,
  "waiting-window": 2,
  "waiting-slot": 3,
  "rotation-wait": 4,
  idle: 5,
  stopped: 6,
};

/**
 * 账号阶段的展示文案。
 * @param {object} token 账号快照。
 * @returns {string} 文案。
 */
const phaseLabel = (token) => {
  if (token.stoppedReason) return "已停止";
  if (token.paused) return "等定时任务";
  if (token.phase === "battling" && token.countdown > 0)
    return `战斗中 ${token.countdown}s`;
  return PHASE_LABELS[token.phase] || "进行中";
};

/**
 * 阶段对应的标签颜色。
 * @param {object} token 账号快照。
 * @returns {"default"|"success"|"warning"|"error"|"info"} 标签类型。
 */
const phaseTagType = (token) => {
  if (token.stoppedReason) return "error";
  if (token.paused || token.phase === "waiting-window") return "warning";
  if (token.phase === "waiting-slot") return "default";
  if (token.phase === "battling") return "success";
  return "info";
};

// 排序：在打/在连的排前面，排队与已停止靠后
const sortedPushTokens = computed(() =>
  [...(pushRuntime.tokens || [])].sort(
    (a, b) => (PHASE_ORDER[a.phase] ?? 9) - (PHASE_ORDER[b.phase] ?? 9),
  ),
);

/**
 * 把等待毫秒格式化成 m/s。
 * @param {number} ms 毫秒。
 * @returns {string} 形如 3m12s。
 */
const formatWait = (ms) => {
  const total = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m${seconds}s`;
};

// ---- 日志自动滚动 ----
const LOG_AUTOSCROLL_KEY = "battleConsole.autoScroll";
const logScrollRef = ref(null);
const autoScroll = ref(true);
let autoScrollTouched = false; // 用户手动关过就尊重其选择，不再自动开启

/** 滚到最底部（自动滚动时每来一条日志调用）。 */
const scrollToBottom = async () => {
  await nextTick();
  const el = logScrollRef.value;
  if (el) el.scrollTop = el.scrollHeight;
};

/** 用户滚动时：接近底部则恢复自动滚动，向上翻则暂停。 */
const onLogScroll = () => {
  const el = logScrollRef.value;
  if (!el) return;
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  if (!atBottom && autoScroll.value) {
    autoScroll.value = false;
    autoScrollTouched = true;
  } else if (atBottom && !autoScroll.value && !autoScrollTouched) {
    autoScroll.value = true;
  }
  saveAutoScroll();
};

/** 持久化开关（存储不可用时静默降级为本次会话有效）。 */
const saveAutoScroll = () => {
  try {
    localStorage.setItem(LOG_AUTOSCROLL_KEY, String(autoScroll.value));
  } catch {}
};

onMounted(() => {
  try {
    const saved = localStorage.getItem(LOG_AUTOSCROLL_KEY);
    if (saved === "false") {
      autoScroll.value = false;
      autoScrollTouched = true;
    }
  } catch {}
  scrollToBottom();
});

watch(autoScroll, (value) => {
  autoScrollTouched = true;
  if (value) scrollToBottom();
  saveAutoScroll();
});

// 新日志到达（或切换分类）时跟随到底部
watch(
  () => visibleLogs.value.at(-1)?.id,
  () => {
    if (autoScroll.value) scrollToBottom();
  },
);

const formatTime = (ts) => new Date(ts).toLocaleTimeString();
const categoryLabel = (value) => LOG_CATEGORY_LABELS[value] || value;

/**
 * 把"多少秒后"格式化成易读文本。
 * @param {object} task 定时任务快照。
 * @returns {string} 倒计时文本。
 */
const nextRunText = (task) => {
  if (!Number.isFinite(task.nextAt)) return "未排期";
  const diff = Math.max(0, task.nextAt - now.value);
  const totalSeconds = Math.floor(diff / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return `${hours}h${minutes}m 后`;
  if (minutes > 0) return `${minutes}m 后`;
  return `${totalSeconds}s 后`;
};

const stopAllPush = () => sendRuntimeCommand("push", "stopAll");
const stopToken = (tokenId) =>
  sendRuntimeCommand("push", "stopToken", { tokenId });
const runTask = (task) =>
  sendRuntimeCommand("batch", "runTask", { taskId: task.id });
const stopBatch = () => sendRuntimeCommand("batch", "stopBatch");

const goPush = () => router.push("/admin/PushingLevels");
const goBatch = () => router.push("/admin/batch-daily-tasks");
</script>

<style scoped>
.bc-content {
  display: flex;
  flex-direction: column;
}

.bc-summary {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}

.bc-rotation {
  font-size: 12px;
  color: #1677ff;
  background: rgba(22, 119, 255, 0.08);
  border-radius: 6px;
  padding: 6px 10px;
  margin-bottom: 8px;
}

.bc-unlimited {
  color: #f0a020;
  background: rgba(240, 160, 32, 0.1);
}

.bc-budget {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bc-budget-label {
  font-size: 12px;
  color: #86909c;
}

.bc-budget-value {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.1;
}

.bc-budget-max {
  font-size: 14px;
  color: #86909c;
  font-weight: 400;
}

.bc-budget-detail {
  font-size: 11px;
  color: #86909c;
  white-space: nowrap;
}

.bc-log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.bc-log-cap {
  font-size: 11px;
  color: #86909c;
  white-space: nowrap;
}

.bc-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

.bc-panel {
  border: 1px solid rgba(128, 128, 128, 0.16);
  border-radius: 8px;
  padding: 10px;
  min-width: 0;
}

.bc-panel-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 6px;
}

.bc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px dashed rgba(128, 128, 128, 0.12);
  font-size: 12px;
}

.bc-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bc-meta {
  color: #86909c;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.bc-empty {
  padding: 18px 0;
  text-align: center;
  color: #86909c;
  font-size: 12px;
}

.bc-queue {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: 12px;
}

.bc-log-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
}

.bc-logs {
  max-height: 300px;
  overflow-y: auto;
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
}

.bc-log-row {
  display: grid;
  grid-template-columns: 64px 40px 1fr;
  gap: 8px;
  border-bottom: 1px dashed rgba(128, 128, 128, 0.12);
  padding: 2px 0;
}

.bc-log-time,
.bc-log-cat {
  color: #86909c;
  font-variant-numeric: tabular-nums;
}

.bc-log-msg {
  word-break: break-all;
}

.bc-log-row.lv-success .bc-log-msg {
  color: #18a058;
}

.bc-log-row.lv-warning .bc-log-msg {
  color: #f0a020;
}

.bc-log-row.lv-error .bc-log-msg {
  color: #d03050;
}

@media (max-width: 900px) {
  .bc-rotation {
    font-size: 12px;
    color: #1677ff;
    background: rgba(22, 119, 255, 0.08);
    border-radius: 6px;
    padding: 6px 10px;
    margin-bottom: 8px;
  }

  .bc-unlimited {
    color: #f0a020;
    background: rgba(240, 160, 32, 0.1);
  }

  .bc-budget {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .bc-budget-label {
    font-size: 12px;
    color: #86909c;
  }

  .bc-budget-value {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.1;
  }

  .bc-budget-max {
    font-size: 14px;
    color: #86909c;
    font-weight: 400;
  }

  .bc-budget-detail {
    font-size: 11px;
    color: #86909c;
    white-space: nowrap;
  }

  .bc-log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .bc-log-cap {
    font-size: 11px;
    color: #86909c;
    white-space: nowrap;
  }

  .bc-columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .bc-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
