<template>
  <div class="global-log-entry">
    <n-badge
      :value="errorCount"
      :max="99"
      :show="errorCount > 0"
      type="error"
      :offset="[-4, 4]"
    >
      <n-button circle type="primary" secondary @click="open">
        <template #icon>
          <n-icon><DocumentText /></n-icon>
        </template>
      </n-button>
    </n-badge>
  </div>

  <n-drawer v-model:show="visible" :width="drawerWidth" placement="right">
    <n-drawer-content title="全局日志中心" closable>
      <template #header>
        <div class="glc-header">
          <span>全局日志中心</span>
          <n-tag size="small" :bordered="false">
            共 {{ logStats.total }} 条（推关 {{ logStats.byCategory.push }} /
            日常 {{ logStats.byCategory.daily }} / 定时
            {{ logStats.byCategory.schedule }}）
          </n-tag>
          <n-tag
            size="small"
            :bordered="false"
            :title="`每个账号独立保留 ${logStats.perToken.limit} 条，超出后覆盖最早的记录；当前账号数 ${logStats.perToken.accounts}`"
          >
            单账号 {{ logStats.perToken.max }}/{{ logStats.perToken.limit }}
          </n-tag>
        </div>
      </template>

      <div class="glc-toolbar">
        <n-radio-group v-model:value="category" size="small">
          <n-radio-button value="all">全部</n-radio-button>
          <n-radio-button value="push">推关</n-radio-button>
          <n-radio-button value="daily">日常</n-radio-button>
          <n-radio-button value="schedule">定时</n-radio-button>
        </n-radio-group>

        <n-select
          v-model:value="level"
          size="small"
          style="width: 120px"
          :options="levelOptions"
          placeholder="全部级别"
          clearable
        />

        <n-select
          v-model:value="tokenFilter"
          size="small"
          style="width: 180px"
          :options="tokenOptions"
          placeholder="全部账号"
          clearable
          filterable
        />

        <n-switch v-model:value="autoScroll" size="small">
          <template #checked>跟随最新</template>
          <template #unchecked>不跟随</template>
        </n-switch>

        <n-button size="small" @click="copyLogs">复制</n-button>
        <n-button size="small" type="error" ghost @click="clearLogs">
          清空
        </n-button>
      </div>

      <div ref="listRef" class="glc-list">
        <div
          v-for="entry in filteredLogs"
          :key="entry.id"
          class="glc-row"
          :class="`level-${entry.level}`"
        >
          <span class="glc-time">{{ formatTime(entry.ts) }}</span>
          <n-tag
            size="tiny"
            :bordered="false"
            :type="categoryType(entry.category)"
          >
            {{ categoryLabel(entry.category) }}
          </n-tag>
          <span class="glc-who">{{ entry.tokenName || "" }}</span>
          <span class="glc-msg">{{ entry.message }}</span>
        </div>
        <div v-if="filteredLogs.length === 0" class="glc-empty">
          暂无日志。推关、批量日常与定时任务执行时会写入这里。
        </div>
      </div>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup>
import { DocumentText } from "@vicons/ionicons5";
import { useMessage } from "naive-ui";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import {
  clearGlobalLogs,
  exportGlobalLogs,
  hydrateGlobalLogs,
  LOG_CATEGORY_LABELS,
  logEntries,
  logStats,
} from "@/stores/logCenter";
import { gameTokens } from "@/stores/tokenStore";

const message = useMessage();
const visible = ref(false);
const category = ref("all");
const level = ref(null);
const tokenFilter = ref(null);
const autoScroll = ref(true);
const listRef = ref(null);
const drawerWidth = computed(() =>
  typeof window !== "undefined" && window.innerWidth < 900 ? "92vw" : "680px",
);

const levelOptions = [
  { label: "信息", value: "info" },
  { label: "成功", value: "success" },
  { label: "警告", value: "warning" },
  { label: "错误", value: "error" },
];

const tokenOptions = computed(() =>
  (gameTokens.value || []).map((token) => ({
    label: token.name || token.id,
    value: token.id,
  })),
);

const filteredLogs = computed(() => {
  let list = logEntries.value || [];
  if (category.value !== "all")
    list = list.filter((entry) => entry.category === category.value);
  if (level.value) list = list.filter((entry) => entry.level === level.value);
  if (tokenFilter.value)
    list = list.filter((entry) => entry.tokenId === tokenFilter.value);
  // 只渲染最近 500 条，避免上千行 DOM 在 150ms 刷新节奏下卡顿。
  return list.slice(-500);
});

const errorCount = computed(
  () => filteredLogs.value.filter((entry) => entry.level === "error").length,
);

const categoryLabel = (value) => LOG_CATEGORY_LABELS[value] || value;
const categoryType = (value) =>
  value === "push" ? "info" : value === "schedule" ? "warning" : "default";
const formatTime = (ts) => new Date(ts).toLocaleTimeString();

const scrollToBottom = () => {
  nextTick(() => {
    if (listRef.value) listRef.value.scrollTop = listRef.value.scrollHeight;
  });
};

watch(
  () => [filteredLogs.value.length, visible.value],
  () => {
    if (visible.value && autoScroll.value) scrollToBottom();
  },
);

const open = () => {
  visible.value = true;
  scrollToBottom();
};

const copyLogs = async () => {
  const filter = {
    category: category.value === "all" ? undefined : category.value,
    level: level.value || undefined,
    tokenId: tokenFilter.value || undefined,
  };
  const text = exportGlobalLogs(filter);
  try {
    await navigator.clipboard.writeText(text);
    message.success(`已复制 ${filteredLogs.value.length} 条日志`);
  } catch (error) {
    message.error(`复制失败：${error.message}`);
  }
};

const clearLogs = () => {
  clearGlobalLogs();
  message.success("全局日志已清空");
};

onMounted(() => {
  void hydrateGlobalLogs();
});
</script>

<style scoped>
.global-log-entry {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2000;
}

.glc-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.glc-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--n-border-color, #eee);
}

.glc-list {
  height: calc(100vh - 180px);
  overflow-y: auto;
  padding-top: 8px;
  font-size: 12px;
  line-height: 1.6;
}

.glc-row {
  display: grid;
  grid-template-columns: 72px 44px 96px 1fr;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px dashed rgba(128, 128, 128, 0.15);
  word-break: break-all;
}

.glc-time {
  color: #888;
  font-variant-numeric: tabular-nums;
}

.glc-who {
  color: #666;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.glc-msg {
  color: #222;
}

.glc-row.level-success .glc-msg {
  color: #18a058;
}

.glc-row.level-warning .glc-msg {
  color: #f0a020;
}

.glc-row.level-error .glc-msg {
  color: #d03050;
}

.glc-empty {
  padding: 40px 0;
  text-align: center;
  color: #999;
}
</style>
