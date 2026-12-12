<template>
  <div class="runtime-bar">
    <div class="rb-group">
      <n-tag size="small" :type="pushTagType" :bordered="false">
        推关 {{ pushRuntime.runningCount }}
        <template v-if="pushRuntime.pausedCount > 0">
          · 暂停 {{ pushRuntime.pausedCount }}
        </template>
      </n-tag>
      <span
        v-if="pushRuntime.pausedCount > 0 && pushRuntime.pauseReason"
        class="rb-hint"
        :title="pushRuntime.pauseReason"
      >
        {{ pushRuntime.pauseReason }}
      </span>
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
      <n-tag v-else size="small" :bordered="false" type="default">
        <template v-if="nextTask"
          >下一任务 {{ nextTask.name }} {{ countdownText }}</template
        >
        <template v-else>无待执行定时任务</template>
      </n-tag>
      <span v-if="batchRuntime.queue.length" class="rb-hint">
        队列 {{ batchRuntime.queue.length }}
      </span>
    </div>

    <div class="rb-spacer"></div>

    <n-button size="tiny" quaternary @click="openConsole">作战台</n-button>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { batchRuntime, pushRuntime } from "@/stores/runtimeState";

const router = useRouter();

const now = ref(Date.now());
let timer = null;

onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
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

const countdownText = computed(() => {
  if (!nextTask.value) return "";
  const diff = Math.max(0, nextTask.value.nextAt - now.value);
  const totalSeconds = Math.floor(diff / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const time = new Date(nextTask.value.nextAt).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  if (hours > 0) return `${time}（${hours}h${minutes}m 后）`;
  if (minutes > 0) return `${time}（${minutes}m${seconds}s 后）`;
  return `${time}（${seconds}s 后）`;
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
}

.rb-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rb-hint {
  color: #86909c;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}

.rb-spacer {
  flex: 1;
}
</style>
