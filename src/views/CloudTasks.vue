<template>
  <div class="cloud-tasks-page">
    <h2 class="page-title">☁️ 云端定时任务管理</h2>
    <p class="page-desc">
      通过 Railway 后端 7×24 小时自动执行游戏任务，无需本地电脑运行
    </p>

    <!-- 同步区域 -->
    <div class="sync-section">
      <div class="sync-info">
        <span class="sync-badge">{{ localTokenCount }}</span>
        <span>本地角色 token</span>
      </div>
      <n-button
        type="success"
        size="large"
        :loading="syncingTokens"
        @click="handleSyncTokens"
      >
        <template #icon><NIcon><SyncOutline /></NIcon></template>
        一键同步 Token 到云端
      </n-button>
      <n-button
        type="warning"
        size="large"
        :loading="syncingTasks"
        @click="handleSyncScheduledTasks"
      >
        <template #icon><NIcon><SyncOutline /></NIcon></template>
        同步批量日常定时任务
      </n-button>
      <n-button
        type="primary"
        size="large"
        :loading="refreshing"
        @click="loadAll"
      >
        <template #icon><NIcon><RefreshOutline /></NIcon></template>
        刷新
      </n-button>
    </div>

    <!-- 统计概览 -->
    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-value">{{ tasks.length }}</div>
        <div class="stat-label">定时任务总数</div>
      </div>
      <div class="stat-card enabled">
        <div class="stat-value">{{ enabledCount }}</div>
        <div class="stat-label">已启用</div>
      </div>
      <div class="stat-card recent">
        <div class="stat-value">{{ recentLogs.length }}</div>
        <div class="stat-label">最近日志</div>
      </div>
    </div>

    <!-- 任务列表 -->
    <n-card>
      <template #header>
        <div class="card-header">
          <span>📋 定时任务列表</span>
          <n-button type="primary" size="small" @click="openCreateDialog">
            <template #icon><NIcon><Add /></NIcon></template>
            新建定时任务
          </n-button>
        </div>
      </template>

      <n-data-table
        :columns="taskColumns"
        :data="tasks"
        :loading="refreshing"
        :row-key="(row) => row.id"
        size="medium"
        :pagination="false"
      >
        <!-- 任务名 -->
        <template #name="{ row }">
          <div class="task-name-cell">
            <n-tag v-if="row.enabled" type="success" size="small">启用</n-tag>
            <n-tag v-else type="default" size="small">禁用</n-tag>
            <span class="task-name">{{ row.name }}</span>
          </div>
        </template>

        <!-- 执行的任务类型 -->
        <template #selected_tasks="{ row }">
          <div class="task-tags">
            <n-tag
              v-for="t in parseSelectedTasks(row.selected_tasks)"
              :key="t"
              size="small"
              type="info"
            >
              {{ taskDefLabels[t] || t }}
            </n-tag>
          </div>
        </template>

        <!-- Cron 表达式 -->
        <template #cron_expr="{ row }">
          <code class="cron-code">{{ row.cron_expr || row.cron_expression }}</code>
        </template>

        <!-- Token 数量 -->
        <template #selected_tokens="{ row }">
          <span>{{ parseTokenIds(row.selected_tokens || row.tokenIds).length }} 个角色</span>
        </template>

        <!-- 操作 -->
        <template #actions="{ row }">
          <n-space>
            <n-button size="small" type="primary" @click="runTask(row)">
              立即执行
            </n-button>
            <n-button size="small" @click="toggleEnable(row)">
              {{ row.enabled ? '禁用' : '启用' }}
            </n-button>
            <n-button size="small" type="info" @click="openEditDialog(row)">
              编辑
            </n-button>
            <n-popconfirm @positive-click="deleteTask(row)">
              <n-button size="small" type="error">删除</n-button>
              <template #trigger>
                <n-button size="small" type="error" quaternary>删除</n-button>
              </template>
              确认删除？
            </n-popconfirm>
          </n-space>
        </template>
      </n-data-table>

      <div v-if="tasks.length === 0 && !refreshing" class="empty-tip">
        暂无定时任务，点右上角"新建定时任务"添加
      </div>
    </n-card>

    <!-- 执行日志 -->
    <n-card title="📋 最近执行日志" class="logs-card">
      <n-data-table
        :columns="logColumns"
        :data="recentLogs"
        :loading="loadingLogs"
        :row-key="(row) => row.id"
        size="small"
        :pagination="{ pageSize: 20 }"
      >
        <template #status="{ row }">
          <n-tag :type="logStatusMeta(row.status).type" size="small">
            {{ logStatusMeta(row.status).label }}
          </n-tag>
        </template>
      </n-data-table>

      <div v-if="recentLogs.length === 0 && !loadingLogs" class="empty-tip">
        暂无执行日志
      </div>
    </n-card>

    <!-- 新建/编辑对话框 -->
    <n-modal
      v-model:show="dialogVisible"
      :title="editingTask ? '编辑定时任务' : '新建定时任务'"
      preset="dialog"
      style="width: 640px"
      :mask-closable="false"
    >
      <n-form :model="form" label-placement="left" label-width="120px">
        <n-form-item label="任务名称">
          <n-input v-model:value="form.name" placeholder="如：每日签到+邮件" />
        </n-form-item>

        <n-form-item label="执行任务">
          <div class="field-wrap">
            <n-select
              v-model:value="form.selected_tasks"
              multiple
              :options="taskDefOptions"
              :max-height="320"
              placeholder="选择要自动执行的游戏功能"
            />
            <div v-if="hasSignupTask" class="field-hint">
              报名前会自动校验账号是否为团长/副团长；非团长/副团长、已报名、不在报名时段都只记一条「跳过」日志，不报错。<br />
              已核实的时间（来自代码常量）：盐场 <b>周六 / 每月第四个周日 19:55 开战</b>（19:55-21:00，周日 19:55-21:30）；蟠桃 <b>周日 18:00 开战</b>（18:00-20:30）；营地 <b>周三至周五有比赛</b>（代码里没有具体时刻）。<br />
              报名窗口的起止时刻在游戏代码里查不到（只有错误码 4800080「不在规定时间内或未到报名阶段」可用于判断是否开放），因此预设统一取「开赛前约 2 小时」= 17:50：盐场/蟠桃选「报名·周六/周日17:50」，营地选「报名·周三~周五17:50」。非报名时段会自动跳过。
            </div>
          </div>
        </n-form-item>

        <n-form-item label="Cron 表达式">
          <div class="cron-input-wrap">
            <n-input v-model:value="form.cron_expr" placeholder="如：0 8 * * *" />
            <div class="cron-presets">
              <n-tag
                v-for="p in cronPresets"
                :key="p.expr"
                size="small"
                class="preset-tag"
                @click="form.cron_expr = p.expr"
              >
                {{ p.label }}
              </n-tag>
            </div>
          </div>
        </n-form-item>

        <n-form-item label="执行角色">
          <n-select
            v-model:value="form.tokenIds"
            multiple
            :options="tokenOptions"
            placeholder="选择哪些角色执行此任务"
          />
        </n-form-item>

        <n-form-item label="启用">
          <n-switch v-model:value="form.enabled" />
        </n-form-item>
      </n-form>

      <template #action>
        <n-space justify="end">
          <n-button @click="dialogVisible = false">取消</n-button>
          <n-button type="primary" :loading="saving" @click="saveTask">
            保存
          </n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, h, watch } from "vue";
import { NButton, NIcon, NModal, NForm, NFormItem, NInput, NSelect, NSwitch, NTag, NSpace, NPopconfirm, NCard, useMessage } from "naive-ui";
import { SyncOutline, RefreshOutline, Add } from "@vicons/ionicons5";
import { NDataTable } from "naive-ui";
import { useTokenStore } from "@/stores/tokenStore";
import { availableTasks } from "@/utils/batch/constants";
import {
  syncTokensToCloud,
  syncScheduledTasksToCloud,
  fetchCloudTasks,
  fetchTokensFromCloud,
  runCloudTask,
  fetchCloudLogs,
  RAILWAY_API_BASE,
  API_KEY,
  FRONTEND_TO_BACKEND_TASK_KEY,
} from "@/utils/syncToCloud.js";

const message = useMessage();
const tokenStore = useTokenStore();

// ========== 状态 ==========
const refreshing = ref(false);
const syncingTokens = ref(false);
const syncingTasks = ref(false);
const loadingLogs = ref(false);
const saving = ref(false);
const tasks = ref([]);
const cloudTokens = ref([]);
const recentLogs = ref([]);
const editingTask = ref(null);
const dialogVisible = ref(false);
const form = ref({
  name: "",
  selected_tasks: [],
  cron_expr: "",
  tokenIds: [],
  enabled: true,
});

// ========== 数据映射 ==========
// 下拉选项用 batch/constants.js 的 availableTasks（39 个全量任务）
// 用户在前端选的是前端函数名（如 "batchTopUpFish"），同步到后端时 syncToCloud.js 会做映射
const taskDefOptions = availableTasks.map((t) => ({
  label: t.label,
  value: t.value,
}));

// 标签映射：前端函数名或后端 key → 中文名
// 既能显示 availableTasks 的前端函数名，也能显示后端已存的旧 key
const taskDefLabels = {};
availableTasks.forEach((t) => {
  taskDefLabels[t.value] = t.label;
});
// 后端旧 key 映射（兼容已存的历史数据）
const BACKEND_KEY_LABELS = {
  signIn: "签到",
  claimHangup: "领取挂机奖励",
  claimDaily: "领取日常奖励",
  claimDailyPoint: "领取每日积分",
  climbTower: "一键爬塔",
  climbWeirdTower: "一键爬怪异塔",
  arenaFight: "一键竞技场战斗",
  claimMail: "领取邮件附件",
  legacyHangup: "功法挂机",
  heroRecruit: "批量招募",
  studyGame: "一键答题",
  genieSweep: "一键扫荡灯神",
  openBox: "批量开箱",
  legionSignIn: "一键俱乐部签到",
  bossTower: "一键宝库",
  mergeBox: "一键怪异塔合成",
  dailyBundle: "日常任务",
  clubSignupCamp: "营地挑战",
  clubSignupSalt: "自动报名盐场",
  clubSignupPeach: "一键领取蟠桃园任务",
};
Object.assign(taskDefLabels, BACKEND_KEY_LABELS);

// 报名类任务在「报名截止前」跑一次即可，时刻按开赛时间倒推（详见下方提示文案）
const cronPresets = [
  { label: "报名·周六/周日17:50", expr: "50 17 * * 0,6" },
  { label: "报名·周日17:50(蟠桃)", expr: "50 17 * * 0" },
  { label: "报名·周六17:50(盐场)", expr: "50 17 * * 6" },
  { label: "报名·周三~周五17:50(营地)", expr: "50 17 * * 3-5" },
  { label: "每天17:50", expr: "50 17 * * *" },
  { label: "每天08:00", expr: "0 8 * * *" },
  { label: "每天12:00", expr: "0 12 * * *" },
  { label: "每天20:00", expr: "0 20 * * *" },
  { label: "每6小时", expr: "0 */6 * * *" },
];

// 报名类任务：后端会先校验团长/副团长职位，报名时段外自动跳过
const hasSignupTask = computed(() =>
  (form.value.selected_tasks || []).some((k) => k.startsWith("clubSignup")),
);

// 选中报名任务且 cron 还是新建默认值时，自动改成「截止前 17:50」
watch(
  () => form.value.selected_tasks,
  (keys) => {
    const isSignup = (keys || []).some((k) =>
      String(k).startsWith("clubSignup"),
    );
    if (!isSignup) return;
    if (!form.value.cron_expr || form.value.cron_expr === "0 8 * * *") {
      form.value.cron_expr = "50 17 * * *";
    }
  },
  { deep: true },
);

// 云端 token 的 roleid ↔ uuid 映射（cron_tasks 存 uuid，表单用 roleId）
const roleIdToUuid = computed(
  () => new Map((cloudTokens.value || []).map((t) => [String(t.roleid), t.id])),
);
const uuidToRoleId = computed(
  () => new Map((cloudTokens.value || []).map((t) => [t.id, String(t.roleid)])),
);

function logStatusMeta(status) {
  if (status === "success") return { label: "成功", type: "success" };
  if (status === "skipped") return { label: "跳过", type: "warning" };
  return { label: "失败", type: "error" };
}

async function ensureCloudTokens() {
  if (cloudTokens.value.length > 0) return;
  try {
    cloudTokens.value = await fetchTokensFromCloud();
  } catch {
    cloudTokens.value = [];
  }
}

const localTokenCount = computed(
  () => (tokenStore.gameTokens || []).length,
);

const enabledCount = computed(() => tasks.value.filter((t) => t.enabled).length);

const tokenOptions = computed(() =>
  (tokenStore.gameTokens || []).map((t) => ({
    label: `${t.roleName || t.name || t.roleId || "?"} (${t.server || ""})`,
    value: String(t.roleId),
  })),
);

// ========== 工具函数 ==========
function parseSelectedTasks(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // 不是 JSON，继续尝试按分隔符拆分
    }
    // 兼容逗号分隔 和 Supabase 返回的 Postgres array 空格分隔
    return val.split(/[\s,]+/).filter(Boolean);
  }
  return [];
}

function parseTokenIds(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // 不是 JSON，继续尝试按分隔符拆分
    }
    // 兼容逗号分隔 和 Supabase 返回的 Postgres array 空格分隔
    return val.split(/[\s,]+/).filter(Boolean);
  }
  return [];
}

// ========== 列定义 ==========
// NaiveUI 2.45+ render 签名是 (row, index, column) — 不传 h！
// h 是 Vue 全局导入的函数，直接用就行
const taskColumns = [
  {
    title: "任务名",
    key: "name",
    width: 180,
    render: (row) =>
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px" },
        [
          h(NTag, {
            type: row.enabled ? "success" : "default",
            size: "small",
            bordered: false,
          }, { default: () => (row.enabled ? "启用" : "禁用") }),
          h("span", row.name),
        ],
      ),
  },
  {
    title: "执行任务",
    key: "selected_tasks",
    width: 280,
    render: (row) =>
      h(
        "div",
        { style: "display:flex;flex-wrap:wrap;gap:4px" },
        parseSelectedTasks(row.selected_tasks).map((t) =>
          h(NTag, { size: "small", type: "info", bordered: false }, {
            default: () => taskDefLabels[t] || t,
          }),
        ),
      ),
  },
  {
    title: "Cron",
    key: "cron_expr",
    width: 140,
    render: (row) =>
      h("code", { style: "font-size:12px;color:#666" }, row.cron_expr || row.cron_expression || ""),
  },
  {
    title: "角色",
    key: "selected_tokens",
    width: 120,
    render: (row) =>
      h("span", `${parseTokenIds(row.selected_tokens || row.tokenIds).length} 个角色`),
  },
  {
    title: "操作",
    key: "actions",
    width: 320,
    fixed: "right",
    render: (row) =>
      h(NSpace, { size: "small" }, {
        default: () => [
          h(NButton, { size: "small", type: "primary", onClick: () => runTask(row) }, { default: () => "立即执行" }),
          h(NButton, { size: "small", onClick: () => toggleEnable(row) }, { default: () => (row.enabled ? "禁用" : "启用") }),
          h(NButton, { size: "small", type: "info", onClick: () => openEditDialog(row) }, { default: () => "编辑" }),
          h(NPopconfirm, { onPositiveClick: () => deleteTask(row) }, {
            default: () => h(NButton, { size: "small", type: "error" }, { default: () => "删除" }),
            trigger: () => h(NButton, { size: "small", type: "error", quaternary: true }, { default: () => "删除" }),
          }),
        ],
      }),
  },
];

const logColumns = [
  { title: "时间", key: "created_at", width: 180 },
  { title: "任务", key: "task_name", width: 120 },
  { title: "角色", key: "token_name", width: 120 },
  { title: "命令", key: "task_type", width: 200 },
  {
    title: "状态",
    key: "status",
    width: 80,
    render: (row) =>
      h(NTag, { type: logStatusMeta(row.status).type, size: "small", bordered: false }, {
        default: () => logStatusMeta(row.status).label,
      }),
  },
  { title: "消息", key: "message" },
];

// ========== 操作 ==========
async function loadAll() {
  // 诊断：直接打印本地 token 状态
  const localTokens = tokenStore.gameTokens;
  console.log("[CloudTasks] tokenStore.gameTokens 类型:", Array.isArray(localTokens) ? "数组" : typeof localTokens);
  console.log("[CloudTasks] tokenStore.gameTokens 数量:", Array.isArray(localTokens) ? localTokens.length : Object.keys(localTokens || {}).length);
  if (localTokens && (Array.isArray(localTokens) ? localTokens.length > 0 : Object.keys(localTokens).length > 0)) {
    console.log("[CloudTasks] 第一个 token:", JSON.stringify(Array.isArray(localTokens) ? localTokens[0] : Object.values(localTokens)[0]).substring(0, 200));
  }

  refreshing.value = true;
  loadingLogs.value = true;
  try {
    tasks.value = await fetchCloudTasks();
  } catch (e) {
    message.error(`拉取任务失败: ${e.message}`);
  } finally {
    refreshing.value = false;
  }
  try {
    cloudTokens.value = await fetchTokensFromCloud();
  } catch {
    cloudTokens.value = [];
  }
  try {
    recentLogs.value = await fetchCloudLogs(50);
  } catch (e) {
    // 日志失败不影响主流程
  } finally {
    loadingLogs.value = false;
  }
}

async function handleSyncTokens() {
  const count = (tokenStore.gameTokens || []).length;
  if (count === 0) {
    message.warning("本地没有 token，先在 Token 管理里添加吧");
    return;
  }
  syncingTokens.value = true;
  try {
    // ========== 调试：先看 tokenStore 里到底有什么 ==========
    console.log("=== tokenStore.gameTokens 完整 dump ===");
    for (const t of tokenStore.gameTokens) {
      console.log(`\n--- ${t.name} ---`);
      console.log("  id:", t.id);
      console.log("  roleId:", t.roleId);
      console.log("  importMethod:", t.importMethod, "(type:", typeof t.importMethod, ")");
      console.log("  所有 keys:", Object.keys(t).join(", "));
    }

    // ========== 调试：看 IndexedDB ==========
    let binMap = null;
    try {
      const { useIndexedDB } = await import("@/hooks/useIndexedDB.ts");
      const { getArrayBuffer, getAllKeys } = useIndexedDB();
      await new Promise(r => setTimeout(r, 300)); // 等 initDB
      
      const allKeys = await getAllKeys();
      console.log("\n=== IndexedDB 'xyzw' -> tokens store 所有 keys ===");
      console.log(allKeys);
      
      binMap = {};
      for (const t of tokenStore.gameTokens) {
        if (!t.id) {
          console.warn(`  ⚠️ token ${t.name} 没有 id 字段！`);
          continue;
        }
        const buf = await getArrayBuffer(t.id);
        if (buf) {
          binMap[t.id] = buf;
          console.log(`  ✅ 找到 BIN: ${t.name} (id=${t.id}, size=${buf.byteLength} bytes)`);
        } else {
          console.log(`  ❌ IndexedDB 没有 id=${t.id} 的数据`);
        }
      }
      const binCount = Object.keys(binMap).length;
      if (binCount === 0) {
        console.warn("\n⚠️ 没有拿到任何 BIN 凭据！binMap 是空的");
        binMap = null;
      } else {
        console.log(`\n✅ 共加载 ${binCount} 个 BIN 凭据`);
      }
    } catch (e) {
      console.warn("[sync] 取 IndexedDB BIN 失败:", e.message, e.stack);
      binMap = null;
    }

    const result = await syncTokensToCloud(tokenStore.gameTokens, binMap);
    message.success(`已同步 ${result.synced} 个 token 到云端 ✅`);
  } catch (e) {
    message.error(`同步失败: ${e.message}`);
  } finally {
    syncingTokens.value = false;
  }
}

async function handleSyncScheduledTasks() {
  // 1. 从 localStorage 读批量日常的 scheduledTasks
  const raw = localStorage.getItem("scheduledTasks");
  let localTasks = [];
  try {
    localTasks = raw ? JSON.parse(raw) : [];
  } catch {
    localTasks = [];
  }
  if (!Array.isArray(localTasks) || localTasks.length === 0) {
    message.warning("本地没有批量日常定时任务，先去 批量日常 页面创建吧");
    return;
  }

  // 2. 把 selectedTokens 从前端内部 ID（token.id）转成游戏真实 roleId
  // BatchDailyTasks 保存定时任务时存的是 token.id（前端内部标识，如 "token_xxx"）
  // 但云端 Supabase tokens 表的 roleid 列存的是游戏真实角色 ID（9位数字）
  // syncScheduledTasksToCloud 内部用云端 roleid 做映射，所以必须先转换
  const localTokens = tokenStore.gameTokens || [];
  const frontendIdToRoleId = new Map();
  for (const t of localTokens) {
    if (t.id && t.roleId !== undefined && t.roleId !== null) {
      frontendIdToRoleId.set(String(t.id), String(t.roleId));
    }
  }

  const convertedTasks = localTasks.map((task) => ({
    ...task,
    selectedTokens: (task.selectedTokens || [])
      .map((id) => {
        const converted = frontendIdToRoleId.get(String(id));
        return converted || String(id); // 找不到映射就保留原值（可能已经是 roleId）
      })
      .filter(Boolean),
  }));

  console.log("[CloudTasks] 定时任务 roleId 转换:", {
    前端token数: localTokens.length,
    建立映射数: frontendIdToRoleId.size,
    转换前selectedTokens样例: localTasks[0]?.selectedTokens?.slice(0, 3),
    转换后selectedTokens样例: convertedTasks[0]?.selectedTokens?.slice(0, 3),
  });

  syncingTasks.value = true;
  try {
    const result = await syncScheduledTasksToCloud(convertedTasks);
    const msg = `${result.synced} 个已同步（新增 ${result.created} / 更新 ${result.updated}，云端其他任务保留）`;
    if (result.skipped > 0) {
      message.warning(`${msg}，${result.skipped} 个跳过（可能是无匹配 token）`);
    } else {
      message.success(`${msg} ✅`);
    }
    // 刷新云端任务列表
    await loadAll();
  } catch (e) {
    message.error(`同步失败: ${e.message}`);
  } finally {
    syncingTasks.value = false;
  }
}

function openCreateDialog() {
  editingTask.value = null;
  form.value = {
    name: "",
    selected_tasks: ["dailyBundle"],
    cron_expr: "0 8 * * *",
    tokenIds: (tokenStore.gameTokens || []).map((t) => String(t.roleId)),
    enabled: true,
  };
  dialogVisible.value = true;
}

// 前端函数名 → 后端 key（从 syncToCloud 导入）
// 反向映射（用于编辑已有任务时把后端 key 转回前端函数名）
const BACKEND_TO_FRONTEND = {};
for (const [fk, bk] of Object.entries(FRONTEND_TO_BACKEND_TASK_KEY)) {
  if (bk) BACKEND_TO_FRONTEND[bk] = fk;
}

async function openEditDialog(row) {
  await ensureCloudTokens();
  editingTask.value = row;
  // 后端存的是 TASK_DEFINITIONS key（如 dailyBundle），
  // 下拉选项 value 是前端函数名（如 startBatch），需要反向映射
  const backendKeys = parseSelectedTasks(row.selected_tasks);
  const frontendKeys = backendKeys.map((bk) => BACKEND_TO_FRONTEND[bk] || bk);
  form.value = {
    name: row.name || "",
    selected_tasks: frontendKeys,
    cron_expr: row.cron_expr || row.cron_expression || "",
    // 云端存的是 uuid，表单展示 roleId
    tokenIds: parseTokenIds(row.selected_tokens || row.tokenIds).map(
      (id) => uuidToRoleId.value.get(id) || String(id),
    ),
    enabled: row.enabled ?? true,
  };
  dialogVisible.value = true;
}

async function saveTask() {
  if (!form.value.name.trim()) {
    message.warning("请填写任务名称");
    return;
  }
  if (!form.value.selected_tasks || form.value.selected_tasks.length === 0) {
    message.warning("请选择要执行的任务");
    return;
  }
  if (!form.value.cron_expr.trim()) {
    message.warning("请填写 Cron 表达式");
    return;
  }
  if (!form.value.tokenIds || form.value.tokenIds.length === 0) {
    message.warning("请选择至少一个角色");
    return;
  }

  saving.value = true;
  try {
    await ensureCloudTokens();

    // 前端函数名 → 后端 TASK_DEFINITIONS key 转换
    // 映射上的转后端 key，映射不上的保留前端函数名原样存（列表能显示中文名）
    const frontendKeys = form.value.selected_tasks || [];
    const backendKeys = [];
    const unsupportedKeys = [];
    for (const fk of frontendKeys) {
      const bk = FRONTEND_TO_BACKEND_TASK_KEY[fk];
      if (bk) backendKeys.push(bk);          // 映射上：转后端 key
      else if (bk === null) {
        unsupportedKeys.push(fk);             // 明确不支持
        backendKeys.push(fk);                 // 但仍然存进去！列表能显示
      } else backendKeys.push(fk);            // 不在映射表，原样保留
    }
    if (unsupportedKeys.length > 0) {
      message.warning(
        `以下功能后端暂不支持（本地浏览器专属），定时执行时会跳过: ${unsupportedKeys.join(", ")}`,
      );
    }

    const body = {
      name: form.value.name.trim(),
      selected_tasks: JSON.stringify(backendKeys),
      cron_expr: form.value.cron_expr.trim(),
      // 后端按 uuid 匹配 token，未同步到的角色退回 roleId（后端同样兼容）
      selected_tokens: JSON.stringify(
        form.value.tokenIds.map(
          (rid) => roleIdToUuid.value.get(String(rid)) || String(rid),
        ),
      ),
      enabled: form.value.enabled,
    };

    const headers = { "Content-Type": "application/json", "x-api-key": API_KEY };

    let res;
    if (editingTask.value) {
      res = await fetch(`${RAILWAY_API_BASE}/tasks/${editingTask.value.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
      });
    } else {
      res = await fetch(`${RAILWAY_API_BASE}/tasks`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `保存失败: ${res.status}`);
    }

    message.success(editingTask.value ? "已更新" : "已创建");
    dialogVisible.value = false;
    await loadAll();
  } catch (e) {
    message.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function deleteTask(row) {
  const headers = { "x-api-key": API_KEY };
  const res = await fetch(`${RAILWAY_API_BASE}/tasks/${row.id}`, {
    method: "DELETE",
    headers,
  });
  if (!res.ok) {
    message.error("删除失败");
    return;
  }
  message.success("已删除");
  await loadAll();
}

async function toggleEnable(row) {
  const headers = { "Content-Type": "application/json", "x-api-key": API_KEY };
  const res = await fetch(`${RAILWAY_API_BASE}/tasks/${row.id}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ enabled: !row.enabled }),
  });
  if (!res.ok) {
    message.error("操作失败");
    return;
  }
  message.success(row.enabled ? "已禁用" : "已启用");
  await loadAll();
}

async function runTask(row) {
  try {
    await runCloudTask(row.id);
    message.success("已触发执行，稍后查看日志");
    setTimeout(loadAll, 2000);
  } catch (e) {
    message.error(`触发失败: ${e.message}`);
  }
}

onMounted(loadAll);
</script>

<style scoped>
.cloud-tasks-page {
  padding: 16px;
  max-width: 1200px;
  margin: 0 auto;
}
.page-title {
  font-size: 22px;
  margin: 0 0 4px;
}
.page-desc {
  color: #666;
  margin: 0 0 16px;
  font-size: 14px;
}

.sync-section {
  display: flex;
  gap: 12px;
  align-items: center;
  margin-bottom: 20px;
  padding: 12px 16px;
  background: #f5f9ff;
  border-radius: 8px;
  border: 1px solid #d0e3ff;
}
.sync-info {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #333;
  font-size: 14px;
}
.sync-badge {
  background: #18a058;
  color: white;
  padding: 2px 10px;
  border-radius: 12px;
  font-weight: bold;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 20px;
}
.stat-card {
  background: white;
  border: 1px solid #eee;
  border-radius: 8px;
  padding: 16px;
  text-align: center;
}
.stat-card.enabled .stat-value {
  color: #18a058;
}
.stat-card.recent .stat-value {
  color: #2080f0;
}
.stat-value {
  font-size: 28px;
  font-weight: bold;
  color: #333;
}
.stat-label {
  font-size: 13px;
  color: #888;
  margin-top: 4px;
}

.task-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}
.task-name {
  font-weight: 500;
}

.task-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.cron-code {
  background: #f5f5f5;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 13px;
}

.cron-input-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.cron-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.preset-tag {
  cursor: pointer;
  user-select: none;
}
.preset-tag:hover {
  background: #e0e0e0;
}

.empty-tip {
  text-align: center;
  color: #999;
  padding: 24px;
  font-size: 14px;
}

.field-wrap {
  width: 100%;
}
.field-hint {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: #888;
}

.logs-card {
  margin-top: 16px;
}
</style>
