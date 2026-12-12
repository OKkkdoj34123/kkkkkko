<template>
  <div class="battle-console-page">
    <header class="bc-page-header">
      <div>
        <h2>作战台</h2>
        <p>主线推关与定时任务的统一运行视图</p>
      </div>
      <div class="bc-page-actions">
        <n-tag size="small" :bordered="false">
          更新于 {{ updatedAtText }}
        </n-tag>
        <n-button size="small" @click="goPush">主线推关</n-button>
        <n-button size="small" @click="goBatch">批量日常</n-button>
      </div>
    </header>

    <n-alert
      v-if="needsWarmup"
      type="info"
      :bordered="false"
      title="还没有运行数据"
      style="margin-bottom: 12px"
    >
      推关与批量的实时状态由对应页面发布。先打开一次「主线推关」或「批量日常」，
      之后切回本页即可看到数据（页面会保持存活，不会中断任务）。
      <div style="margin-top: 8px">
        <n-space size="small">
          <n-button size="small" type="primary" ghost @click="goPush">
            打开主线推关
          </n-button>
          <n-button size="small" type="primary" ghost @click="goBatch">
            打开批量日常
          </n-button>
        </n-space>
      </div>
    </n-alert>

    <n-card :bordered="false" class="bc-page-card">
      <BattleConsoleContent />
    </n-card>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { useRouter } from "vue-router";
import BattleConsoleContent from "@/components/Console/BattleConsoleContent.vue";
import { batchRuntime, pushRuntime } from "@/stores/runtimeState";

defineOptions({ name: "BattleConsolePage" });

const router = useRouter();

const updatedAtText = computed(() => {
  const ts = Math.max(pushRuntime.updatedAt, batchRuntime.updatedAt);
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString();
});

// 两端都没上报过 = 两个页面还没打开过；给出明确引导，避免"空白页"。
const needsWarmup = computed(
  () =>
    pushRuntime.updatedAt === 0 &&
    batchRuntime.updatedAt === 0 &&
    pushRuntime.runningCount === 0,
);

const goPush = () => router.push("/admin/PushingLevels");
const goBatch = () => router.push("/admin/batch-daily-tasks");
</script>

<style scoped>
.battle-console-page {
  padding: 16px 20px 24px;
  height: 100%;
  overflow-y: auto;
  box-sizing: border-box;
}

.bc-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}

.bc-page-header h2 {
  margin: 0 0 4px 0;
  font-size: 18px;
}

.bc-page-header p {
  margin: 0;
  color: #86909c;
  font-size: 12px;
}

.bc-page-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.bc-page-card {
  border-radius: 10px;
}
</style>
