<template>
  <div class="runtime-bar">
    <div class="rb-group">
      <n-tag
        size="small"
        :type="pushTagType"
        :bordered="false"
        :title="pauseTitle"
      >
        推关 {{ pushRuntime.runningCount }}
      </n-tag>
      <n-tag
        v-if="pushRuntime.pausedCount > 0"
        size="small"
        type="warning"
        :bordered="false"
      >
        暂停 {{ pushRuntime.pausedCount }}
      </n-tag>
      <n-tag v-if="pushRuntime.queuedCount > 0" size="small" :bordered="false">
        排队 {{ pushRuntime.queuedCount }}
      </n-tag>
    </div>

    <n-divider vertical />

    <div class="rb-group">
      <n-tag
        v-if="batchRuntime.isRunning"
        size="small"
        type="warning"
        :bordered="false"
      >
        定时执行中：{{ batchRuntime.currentTask || "任务" }}
      </n-tag>
      <n-tag v-else size="small" :bordered="false" :title="nextTaskTitle">
        <template v-if="nextTask">
          下一任务 {{ nextTask.name }} · {{ nextCountdown }}
        </template>
        <template v-else>无待执行定时任务</template>
      </n-tag>
      <n-tag v-if="batchRuntime.queue.length" size="small" :bordered="false">
        队列 {{ batchRuntime.queue.length }}
      </n-tag>
    </div>

    <div class="rb-spacer"></div>

    <n-tag
      size="small"
      :type="pushRuntime.unlimited ? 'warning' : 'default'"
      :bordered="false"
      :title="budgetTitle"
    >
      <template v-if="pushRuntime.unlimited">
        不限并发 · 推关 {{ pushRuntime.runningCount }}
      </template>
      <template v-else>连接 {{ budget.total }}/{{ budget.globalMax }}</template>
    </n-tag>
    <n-button size="tiny" quaternary @click="openConsole">作战台</n-button>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { batchRuntime, pushRuntime } from "@/stores/runtimeState";
import { getConnectionBudget } from "@/utils/batch/connectionManager";

const router = useRouter();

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

const openConsole = () => router.push("/admin/battle-console");

const pushTagType = computed(() => {
  if (pushRuntime.pausedCount > 0) return "warning";
  return pushRuntime.runningCount > 0 ? "success" : "default";
});

const nextTask = computed(() => {
  const tasks = (batchRuntime.tasks || []).filter(
    (task) => task.enabled && Number.isFinite(task.nextAt),
  );
  if (!tasks.length) return null;
  return tasks.reduce((min, task) => (task.nextAt < min.nextAt ? task : min));
});

/** 统一 mm:ss，避免同一屏出现「270 秒」「4m28s 后」两种写法。 */
const formatClock = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mmss = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
};

const nextCountdown = computed(() => {
  if (!nextTask.value) return "";
  const at = new Date(nextTask.value.nextAt).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${at}（${formatClock(nextTask.value.nextAt - now.value)} 后）`;
});

const nextTaskTitle = computed(() =>
  nextTask.value ? `下次执行：${nextTask.value.name}` : "没有启用的定时任务",
);

const pauseTitle = computed(() => pushRuntime.pauseReason || "推关未暂停");

const budgetTitle = computed(() => {
  const b = budget.value;
  return `全局 ${b.total}/${b.globalMax}（推关 ${b.used.push}/${b.quotas.push}，日常 ${b.used.batch}/${b.quotas.batch}，握手 ${b.connect.active}/${b.connect.max}）`;
});
</script>

<style scoped>
.runtime-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 14px;
  margin-bottom: 8px;
  border-radius: 8px;
  background: rgba(128, 128, 128, 0.06);
  border: 1px solid rgba(128, 128, 128, 0.12);
  font-size: 12px;
  overflow: hidden;
}

.rb-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-shrink: 0;
}

.rb-spacer {
  flex: 1;
}
</style>
