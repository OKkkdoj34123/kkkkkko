<template>
  <n-drawer v-model:show="visible" :width="drawerWidth" placement="right">
    <n-drawer-content closable>
      <template #header>
        <div class="bc-header">
          <span>作战台</span>
          <n-tag size="small" :bordered="false">
            更新于 {{ updatedAtText }}
          </n-tag>
        </div>
      </template>

      <div class="bc-summary">
        <n-statistic label="推关账号" :value="pushRuntime.runningCount" />
        <n-statistic label="暂停账号" :value="pushRuntime.pausedCount" />
        <n-statistic
          label="日常执行中"
          :value="batchRuntime.isRunning ? 1 : 0"
        />
        <n-statistic label="排队任务" :value="batchRuntime.queue.length" />
      </div>
      <n-alert
        v-if="pushRuntime.pauseReason"
        type="warning"
        :bordered="false"
        style="margin-bottom: 12px"
      >
        {{ pushRuntime.pauseReason }}
      </n-alert>

      <div class="bc-columns">
        <section class="bc-panel">
          <header class="bc-panel-title">
            <span>主线推关</span>
            <n-button size="tiny" quaternary @click="goPush"
              >打开推关页</n-button
            >
          </header>
          <n-scrollbar style="max-height: 320px">
            <div v-if="!pushRuntime.tokens.length" class="bc-empty">
              当前没有正在推关的账号
            </div>
            <div
              v-for="token in pushRuntime.tokens"
              :key="token.id"
              class="bc-row"
            >
              <span class="bc-name" :title="token.name">{{
                token.name || token.id
              }}</span>
              <span class="bc-meta">Lv.{{ token.level }}</span>
              <span class="bc-meta"
                >{{ token.wins }}胜{{ token.losses }}败</span
              >
              <n-tag
                size="tiny"
                :type="token.paused ? 'warning' : 'success'"
                :bordered="false"
              >
                {{
                  token.paused
                    ? "暂停"
                    : token.countdown > 0
                      ? `${token.countdown}s`
                      : "进行中"
                }}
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
          <n-scrollbar style="max-height: 320px">
            <div v-if="!batchRuntime.tasks.length" class="bc-empty">
              还没有配置定时任务
            </div>
            <div
              v-for="task in batchRuntime.tasks"
              :key="task.id"
              class="bc-row"
            >
              <span class="bc-name" :title="task.name">{{ task.name }}</span>
              <span class="bc-meta">
                {{ task.enabled ? nextRunText(task) : "已禁用" }}
              </span>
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
      <n-tabs v-model:value="logCategory" type="segment" size="small">
        <n-tab-pane name="all" tab="全部" />
        <n-tab-pane name="push" tab="推关" />
        <n-tab-pane name="daily" tab="日常" />
        <n-tab-pane name="schedule" tab="定时" />
      </n-tabs>
      <div class="bc-logs">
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
    </n-drawer-content>
  </n-drawer>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { LOG_CATEGORY_LABELS, logEntries } from "@/stores/logCenter";
import {
  batchRuntime,
  pushRuntime,
  sendRuntimeCommand,
} from "@/stores/runtimeState";

const props = defineProps({
  show: { type: Boolean, default: false },
});
const emit = defineEmits(["update:show"]);

const router = useRouter();
const logCategory = ref("all");
const now = ref(Date.now());
let timer = null;

const visible = computed({
  get: () => props.show,
  set: (value) => emit("update:show", value),
});

const drawerWidth = computed(() =>
  typeof window !== "undefined" && window.innerWidth < 1000 ? "94vw" : "960px",
);

onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  timer = null;
});

const updatedAtText = computed(() => {
  const ts = Math.max(pushRuntime.updatedAt, batchRuntime.updatedAt);
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString();
});

const visibleLogs = computed(() => {
  const list = logEntries.value || [];
  const filtered =
    logCategory.value === "all"
      ? list
      : list.filter((entry) => entry.category === logCategory.value);
  return filtered.slice(-200);
});

const formatTime = (ts) => new Date(ts).toLocaleTimeString();
const categoryLabel = (value) => LOG_CATEGORY_LABELS[value] || value;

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

const goPush = () => {
  visible.value = false;
  router.push("/admin/PushingLevels");
};

const goBatch = () => {
  visible.value = false;
  router.push("/admin/batch-daily-tasks");
};
</script>

<style scoped>
.bc-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.bc-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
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

.bc-logs {
  max-height: 240px;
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
  .bc-columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .bc-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
