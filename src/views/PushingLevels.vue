<template>
  <div class="pushing-levels-page">
    <div class="pl-header">
      <div>
        <h2>战斗推关</h2>
        <p>主线推图</p>
      </div>
      <div class="pl-header-actions">
        <n-switch v-model:value="autoContinue" size="small">
          <template #checked>自动继续</template>
          <template #unchecked>手动停止</template>
        </n-switch>
        <n-input-number
          v-model:value="maxConsecutiveLoss"
          :min="1"
          :max="200"
          size="small"
          class="retry-input"
        />
        <span class="retry-label">连败上限</span>
        <n-input-number
          v-model:value="maxConcurrent"
          :min="1"
          :max="10"
          :disabled="unlimitedConcurrency"
          size="small"
          class="retry-input"
        />
        <n-tooltip>
          <template #trigger>
            <n-switch v-model:value="unlimitedConcurrency" size="small">
              <template #checked>不限并发</template>
              <template #unchecked>受限并发</template>
            </n-switch>
          </template>
          开启后不再受"同时推关"和"全局连接上限"限制，所选账号全部同时推关；
          服务器可能限流，出现掉线属正常代价。
        </n-tooltip>
        <span class="retry-label">同时推关</span>
        <n-input-number
          v-model:value="reconnectAttempts"
          :min="1"
          :max="10"
          size="small"
          class="retry-input"
        />
        <span class="retry-label">重连次数</span>
        <n-popover trigger="click" placement="bottom-end">
          <template #trigger>
            <n-button size="small" quaternary>
              重连策略：冷却 {{ cooldownMinutes }} 分
            </n-button>
          </template>
          <div class="rotation-panel">
            <div class="rotation-row">
              <span>冷却时长(分钟)</span>
              <n-input-number
                v-model:value="cooldownMinutes"
                :min="1"
                :max="10"
                size="small"
                style="width: 110px"
              />
            </div>
            <div class="rotation-row">
              <span>任务后延迟(秒)</span>
              <n-input-number
                v-model:value="postTaskDelaySec"
                :min="0"
                :max="300"
                size="small"
                style="width: 110px"
              />
            </div>
            <div class="rotation-row">
              <span>在线上限(个)</span>
              <n-input-number
                v-model:value="onlineCap"
                :min="1"
                :max="50"
                size="small"
                style="width: 110px"
              />
            </div>
            <div class="rotation-row">
              <span>启动间隔(秒/个)</span>
              <n-input-number
                v-model:value="startIntervalSec"
                :min="0"
                :max="10"
                :step="0.5"
                size="small"
                style="width: 110px"
              />
            </div>
            <div class="rotation-row">
              <span>启用错峰(秒/个)</span>
              <n-input-number
                v-model:value="resumeStaggerSec"
                :min="0"
                :max="60"
                size="small"
                style="width: 110px"
              />
            </div>
            <div class="rotation-tip">
              连接 10 次（或 120
              秒预算）仍失败即放弃进入冷却；冷却自「冷却时长」 起线性递增至 5
              倍，每小时最多自动重启 5 次。在线上限控制同时推关的
              账号数（超过时报"已达在线上限"排队）；60 秒内连续 3
              次"连上即被关闭" 会触发全局熔断 60 秒并自动收缩上限。
              启动间隔控制两个账号开始连接的最小间隔，服务器限流时调到 3–5 秒。
            </div>
          </div>
        </n-popover>
        <n-button
          v-if="failedTokenIds.length"
          size="small"
          type="warning"
          secondary
          @click="retryFailed"
        >
          重试失败账号（{{ failedTokenIds.length }}）
        </n-button>
        <n-popover trigger="click" placement="bottom-end">
          <template #trigger>
            <n-button size="small" quaternary
              >轮转：{{ rotationLabel }}</n-button
            >
          </template>
          <div class="rotation-panel">
            <div class="rotation-row">
              <span>轮转模式</span>
              <n-select
                v-model:value="rotationMode"
                size="small"
                style="width: 130px"
                :options="rotationModeOptions"
              />
            </div>
            <div v-if="rotationMode === 'battles'" class="rotation-row">
              <span>每片场次</span>
              <n-input-number
                v-model:value="rotationBattles"
                :min="1"
                :max="100"
                size="small"
                style="width: 110px"
              />
            </div>
            <div v-if="rotationMode === 'minutes'" class="rotation-row">
              <span>每片分钟</span>
              <n-input-number
                v-model:value="rotationMinutes"
                :min="1"
                :max="180"
                size="small"
                style="width: 110px"
              />
            </div>
            <div class="rotation-tip">
              让出连接后需重连（约 2–5 秒），建议每片 ≥5 场或 ≥10 分钟。
            </div>
          </div>
        </n-popover>
      </div>
    </div>

    <!-- 账号列表（上方，勾选模式，4个一行，简洁） -->
    <n-card class="account-card-top" :content-style="{ padding: '12px 16px' }">
      <div class="account-toolbar">
        <n-input
          v-model:value="searchKeyword"
          clearable
          size="tiny"
          placeholder="搜索账号"
          class="search-input"
        />
        <n-checkbox
          :checked="allVisibleSelected"
          :indeterminate="someVisibleSelected"
          @update:checked="toggleAllVisible"
        >
          全选
        </n-checkbox>
        <div v-if="tokenGroups.length" class="group-list-inline">
          <button
            v-for="group in tokenGroups"
            :key="group.id"
            class="group-chip"
            :class="{ selected: selectedGroupIds.includes(group.id) }"
            :style="groupChipStyle(group)"
            @click="toggleGroup(group)"
          >
            {{ group.name }}
          </button>
        </div>
      </div>

      <div v-if="filteredTokens.length" class="token-grid">
        <div
          v-for="gameToken in filteredTokens"
          :key="gameToken.id"
          class="token-cell"
          :class="{ selected: selectedTokenIds.includes(gameToken.id) }"
        >
          <n-checkbox
            :checked="selectedTokenIds.includes(gameToken.id)"
            @update:checked="(checked) => toggleToken(gameToken.id, checked)"
            @click.stop
          />
          <span class="token-server" :title="gameToken.server || '未知区服'">
            {{ gameToken.server || "未知区服" }}
          </span>
          <span class="token-sep">-</span>
          <span class="token-name" :title="gameToken.name || gameToken.id">
            {{ gameToken.name || gameToken.id }}
          </span>
          <span
            class="status-dot"
            :class="getStatusClass(gameToken.id)"
            :title="getStatusTitle(gameToken.id)"
          ></span>
        </div>
      </div>
      <n-empty v-else description="暂无账号" size="small" />
    </n-card>

    <!-- 操作区：火把配置 + 控制按钮（同行） -->
    <n-card class="control-card" :content-style="{ padding: '12px 16px' }">
      <div class="control-row">
        <div class="torch-field">
          <span class="torch-label">火把类型</span>
          <n-select
            v-model:value="torchItemId"
            :options="torchOptions"
            size="small"
            class="torch-select"
          />
        </div>
        <div class="torch-field">
          <span class="torch-label">使用数量（1-999）</span>
          <n-input-number
            v-model:value="torchQuantity"
            :min="1"
            :max="999"
            size="small"
            class="torch-input"
          />
        </div>
        <n-button
          size="small"
          type="primary"
          :disabled="!selectedTokenIds.length || !hasAnyRunning"
          :loading="torchRunning"
          @click="useTorchForSelected"
        >
          使用火把
        </n-button>
        <n-button
          type="primary"
          size="small"
          :disabled="!selectedTokenIds.length || allSelectedRunning"
          @click="startSelected"
        >
          开始推图
        </n-button>
        <n-button
          type="error"
          size="small"
          :disabled="!hasSelectedRunning"
          @click="stopSelected"
        >
          全部停止
        </n-button>
        <div class="control-spacer"></div>
        <span class="status-text"
          >已选择 {{ selectedTokenIds.length }} 个账号，正在推图
          {{ runningCount }} 个账号</span
        >
        <n-button size="small" @click="clearSelection">清除选择</n-button>
      </div>
    </n-card>

    <!-- 推图卡片区 -->
    <div v-if="runningCards.length" class="running-section">
      <n-card
        v-for="card in runningCards"
        :key="card.tokenId"
        class="running-card"
        :class="{ active: card.running }"
      >
        <div class="running-head">
          <div class="card-title">
            <strong :title="card.tokenName">{{ card.tokenName }}</strong>
            <span
              class="status-dot small"
              :class="getStatusClass(card.tokenId)"
              :title="getStatusTitle(card.tokenId)"
            ></span>
          </div>
          <n-space size="small">
            <n-tag size="small" type="success">{{ card.wins }}胜</n-tag>
            <n-tag size="small" type="error">{{ card.losses }}负</n-tag>
            <n-tag
              size="small"
              type="warning"
              title="连续失败次数：自上次胜利起累计，达到最大失败次数后自动停止推图"
            >
              连败 {{ card.retries }}
            </n-tag>
          </n-space>
        </div>
        <div class="level-line">
          当前关卡：{{ card.level > 0 ? `${card.level}关` : "--" }}
        </div>
        <div class="level-line">boss：{{ card.bossName || "--" }}</div>
        <div class="level-line torch-line">{{ card.torchLabel }}</div>
        <div class="running-body">
          <template v-if="card.running">
            <div class="countdown-row">
              <span class="countdown-text" :title="phaseText(card)">{{
                phaseText(card)
              }}</span>
              <n-progress
                v-if="card.phase === 'battling'"
                class="inline-progress"
                type="line"
                :percentage="progressPercent(card)"
                :show-indicator="false"
                :height="8"
                status="success"
              />
            </div>
            <div class="card-actions">
              <span>已战斗 {{ card.battles }} 场</span>
              <n-button size="tiny" type="error" @click="stopOne(card.tokenId)"
                >停止</n-button
              >
            </div>
          </template>
          <template v-else>
            <div v-if="card.phase === 'cooldown'">
              <div class="waiting-line">
                冷却中：{{ cooldownText(card) }} 后自动重启
              </div>
              <div class="card-actions">
                <span
                  class="err-text"
                  :title="card.stoppedReason || card.lastError"
                >
                  {{ card.stoppedReason || card.lastError || "连接失败" }}
                </span>
                <n-button
                  size="tiny"
                  type="primary"
                  @click="startSingle(card.tokenId)"
                >
                  立即重连
                </n-button>
              </div>
            </div>
            <div v-else-if="card.phase === 'retry-wait'">
              <div class="waiting-line">
                等待自动重试：{{ retryCountdownText(card) }}（第
                {{ card.retryAttempt }}/3 次）
              </div>
              <div class="card-actions">
                <span class="err-text" :title="card.lastError || '无'">
                  最近错误：{{ card.lastError || "无" }}
                </span>
                <n-button size="tiny" @click="cancelAutoRetry(card.tokenId)">
                  取消自动重试
                </n-button>
              </div>
            </div>
            <div v-else>
              <div class="waiting-line">等待推图</div>
              <div class="card-actions">
                <span class="err-text" :title="card.lastError || '无'">
                  最近错误：{{ card.lastError || "无" }}
                </span>
                <n-button
                  size="tiny"
                  type="primary"
                  @click="startSingle(card.tokenId)"
                  >启动</n-button
                >
              </div>
            </div>
          </template>
        </div>
      </n-card>
    </div>

    <!-- 推图日志区 -->
    <n-card class="log-card" :content-style="{ padding: '12px 16px' }">
      <template #header>
        <div class="log-header">
          <div>
            推图日志
            <n-tag size="small">{{ logs.length }}/2000 条</n-tag>
          </div>
          <div class="log-actions">
            <n-checkbox v-model:checked="autoScroll" size="small"
              >自动滚动</n-checkbox
            >
            <n-checkbox v-model:checked="onlyErrors" size="small"
              >只看错误</n-checkbox
            >
            <n-button size="tiny" @click="clearLogs">清空</n-button>
          </div>
        </div>
      </template>
      <div class="log-filter">
        <span class="log-filter-label">筛选账号：</span>
        <n-select
          v-model:value="logFilterTokenId"
          :options="logFilterOptions"
          size="small"
          clearable
          placeholder="全部账号"
          class="log-filter-select"
        />
        <n-button
          size="tiny"
          :disabled="!logFilterTokenId"
          @click="logFilterTokenId = null"
        >
          清除筛选
        </n-button>
        <span class="log-filter-count">共 {{ visibleLogs.length }} 条</span>
      </div>
      <div ref="logsContainer" class="log-container">
        <div
          v-for="(log, logIndex) in visibleLogs"
          :key="logIndex"
          class="log-item"
          :class="log.type"
        >
          <span class="log-time">{{ log.time }}</span>
          <span class="log-name">[{{ log.tokenName }}]</span>
          <span class="log-msg">{{ log.msg }}</span>
        </div>
        <n-empty
          v-if="!visibleLogs.length"
          description="暂无日志"
          size="small"
        />
      </div>
    </n-card>
  </div>
</template>

<script setup>
import { useMessage } from "naive-ui";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import { pushGlobalLog } from "@/stores/logCenter";
import { reportPushState, takeRuntimeCommands } from "@/stores/runtimeState";
import { useTokenStore } from "@/stores/tokenStore";
import {
  createAccountScheduler,
  normalizeRotationConfig,
  ROTATION_MODE,
} from "@/utils/accountScheduler";
import {
  classifyStop,
  createAutoRecoverStore,
  handshakeSuccessRate,
  shouldAttempt,
} from "@/utils/autoRecover";
import {
  acquireConnectionSlot,
  acquireConnectPermit,
  configureConnectionBudget,
  getConnectionBudget,
  releaseConnectionSlot,
  releaseConnectPermit,
  setConnectConcurrency,
  touchConnectionSlot,
} from "@/utils/batch/connectionManager";
import {
  closeConnectionIfUnused,
  releaseConnectionToken,
  retainConnection,
} from "@/utils/connectionLifecycle";
import {
  budgetLeft,
  CONNECT_DEFAULTS,
  COOLDOWN_DEFAULTS,
  cooldownMsFor,
  phaseAfterConnect,
  reserveStartAt,
  startGapMs,
} from "@/utils/connectPolicy";
import { pushLeaderLock } from "@/utils/crossTabLead";
import { LOG_CATEGORY } from "@/utils/logCenterCore";
import { createPushCircuit } from "@/utils/pushCircuit";
import {
  extractBossName,
  extractLevel,
  extractNextLevel,
} from "@/utils/pushLevel";
import {
  clearPushSession,
  loadPushSession,
  loadPushSettings,
  readPushSessionRaw,
  savePushSession,
  savePushSettings,
} from "@/utils/pushSessionStore";
import { runtimeCoordinator } from "@/utils/runtimeCoordinator";
import { BOSS_NAMES } from "./boss_names.js";

defineOptions({ name: "PushingLevels" });
const MAX_LOGS = 2000;
const KNOWLEDGE_COIN_ITEM_ID = 1024;
// 火把信息刷新间隔（毫秒）
const TORCH_REFRESH_INTERVAL = 30000;

const message = useMessage();
/** 推关时同时保持的 WebSocket 数量（与批量页共用同一全局槽位）。 */
const maxConcurrent = ref(2);
// 不限并发：跳过连接槽位闸门，所选账号全部同时推关（默认关闭）
const unlimitedConcurrency = ref(false);
// 自动恢复：失败账号按 5/15/45 分钟退避自动重试（默认关闭，只对网络/资源类生效）
const autoRecover = ref(false);
// 重连策略：放弃后的冷却时长、任务结束后的恢复延迟与逐个错峰
const cooldownMinutes = ref(1);
const postTaskDelaySec = ref(15);
const resumeStaggerSec = ref(3);
// 启动节奏：两次"开始连接"的最小间隔（秒），避免点开始瞬间几十个号一起握手
const startIntervalSec = ref(2);
/** @type {Map<string, {until: number, consecutive: number, restarts: number[]}>} */
const connectCooldowns = new Map();
/** 冷却统计单独存放，避免"发出重启后删队列"把连续次数/小时计数一起清掉。 */
const cooldownStats = new Map();
/** 同时在线上限：防止超过服务器并发能力出现"连上即被踢"。 */
const onlineCap = ref(12);
/** 全局自适应熔断：≥3 次"连上即被关闭"→ 暂停新增连接 60s 并把在线上限压到当前在线数。 */
const acceptClosedTimes = [];
let globalPauseUntil = 0;
let dynamicOnlineCap = 0;
let lastAcceptClosedAt = 0;
/** 熔断计数跨会话保留：自动重启不清零，手动停止/清空才清。 */
const circuitHistory = new Map();
let postTaskResumeAt = 0;
let prevTaskRunning = false;
let lastStaggerLaunchAt = 0;
let lastStartOneAt = 0;
const autoStore = createAutoRecoverStore();
let lastAutoRetryAt = 0;
// 近 5 分钟握手统计（成功/尝试），用于"全局健康度"门控
const connectStats = ref({ windowStart: Date.now(), success: 0, total: 0 });

/**
 * 记录一次握手结果（滚动 5 分钟窗口）。
 * @param {boolean} ok 是否成功。
 * @returns {void}
 */
function noteConnectStat(ok) {
  const now = Date.now();
  if (now - connectStats.value.windowStart > 5 * 60_000)
    connectStats.value = { windowStart: now, success: 0, total: 0 };
  connectStats.value.total += 1;
  if (ok) connectStats.value.success += 1;
}
/** 单次断线的最大重连尝试次数（指数退避）。 */
const reconnectAttempts = ref(10);
const tokenStore = useTokenStore();

const selectedTokenIds = ref([]);
const selectedGroupIds = ref([]);
const searchKeyword = ref("");
const autoContinue = ref(true);
const maxConsecutiveLoss = ref(30);
// 轮转（时间片）配置：关闭时行为与旧版一致
const rotationMode = ref(ROTATION_MODE.OFF);
const rotationBattles = ref(5);
const rotationMinutes = ref(10);
const rotationModeOptions = [
  { label: "关闭", value: ROTATION_MODE.OFF },
  { label: "按场次", value: ROTATION_MODE.BATTLES },
  { label: "按时长", value: ROTATION_MODE.MINUTES },
];

const pushScheduler = createAccountScheduler();
// 握手排队情况（每 10 秒刷新一次显示即可）
const connectMeta = ref({ waiters: 0, active: 0 });
const rotationConfig = computed(() =>
  normalizeRotationConfig({
    mode: rotationMode.value,
    battles: rotationBattles.value,
    minutes: rotationMinutes.value,
  }),
);
const rotationEnabled = computed(
  () => rotationConfig.value.mode !== ROTATION_MODE.OFF,
);
const rotationLabel = computed(() => {
  if (!rotationEnabled.value) return "关闭";
  return rotationConfig.value.mode === ROTATION_MODE.BATTLES
    ? `${rotationConfig.value.battles} 场/片`
    : `${rotationConfig.value.minutes} 分/片`;
});
const autoScroll = ref(true);
const onlyErrors = ref(false);
const logsContainer = ref(null);
const logs = ref([]);
const runningStates = reactive({});
const torchRunning = ref(false);
const torchItemId = ref(1008);
const torchQuantity = ref(150);
const logFilterTokenId = ref(null);
// 倒计时刷新（用于火把时间），每秒更新一次显示
const tickNow = ref(Date.now());
let tickTimer = null;
let rotationTimer = null;
let lastLaunchAt = 0; // 交接节流：避免一批账号同时重连
// 用户是否已显式启动推关：勾选账号/分组只改变"候选集合"，不应自动开跑
let pushSessionActive = false;
/** 因让位（轮转 / 定时任务）而退出的账号：任务结束后只恢复这些，不自动重试失败账号。 */
const yieldedTokens = new Set();
let rotationYieldCount = 0;

const torchOptions = [
  { label: "木材火把", value: 1008 },
  { label: "青铜火把", value: 1009 },
  { label: "咸神火把", value: 1010 },
];

const tokens = computed(() => tokenStore.gameTokens || []);
const tokenGroups = computed(() => tokenStore.tokenGroups || []);

const filteredTokens = computed(() => {
  const keyword = searchKeyword.value.trim().toLowerCase();
  const list = [...tokens.value].sort((a, b) => {
    const left = new Date(
      a.lastUsed || a.updatedAt || a.createdAt || 0,
    ).getTime();
    const right = new Date(
      b.lastUsed || b.updatedAt || b.createdAt || 0,
    ).getTime();
    return left - right;
  });

  if (!keyword) return list;
  return list.filter((token) => {
    return [token.name, token.server, token.remark, token.id]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword));
  });
});

const runningCount = computed(() => {
  return Object.values(runningStates).filter(
    (state) => state?.running && !state.stopFlag,
  ).length;
});

const allVisibleSelected = computed(() => {
  return (
    filteredTokens.value.length > 0 &&
    filteredTokens.value.every((token) =>
      selectedTokenIds.value.includes(token.id),
    )
  );
});

const someVisibleSelected = computed(() => {
  return (
    filteredTokens.value.some((token) =>
      selectedTokenIds.value.includes(token.id),
    ) && !allVisibleSelected.value
  );
});

const allSelectedRunning = computed(() => {
  return (
    selectedTokenIds.value.length > 0 &&
    selectedTokenIds.value.every((tokenId) => isRunning(tokenId))
  );
});

const hasSelectedRunning = computed(() => {
  return selectedTokenIds.value.some((tokenId) => isRunning(tokenId));
});

const hasAnyRunning = computed(() => {
  return Object.values(runningStates).some(
    (state) => state?.running && !state.stopFlag,
  );
});

function getTorchLabel(state) {
  if (!state) return "火把 无";
  const remaining = computeTorchRemaining(state);
  if (state.torchType > 0 && remaining > 0) {
    const name = state.torchTypeName || getTorchName(state.torchType);
    return `${name} ${formatTorchTime(remaining)}`;
  }
  return "火把 无";
}

/** 需要用户手动重试的账号（连接失败/异常停止，且不是主动停止）。 */
const failedTokenIds = computed(() =>
  selectedTokenIds.value.filter((tokenId) => {
    const state = runningStates[tokenId];
    return (
      state &&
      !state.running &&
      !state.userStopped &&
      Boolean(state.stoppedReason)
    );
  }),
);

/**
 * 手动批量重试失败账号：清掉失败标记后交给补位泵按额度拉起（错峰）。
 * @returns {void}
 */
function retryFailed() {
  const targets = failedTokenIds.value;
  if (!targets.length) return;
  pushSessionActive = true;
  targets.forEach((tokenId) => {
    autoStore.cancel(tokenId);
    const state = runningStates[tokenId];
    if (state) {
      state.userStopped = false;
      state.stoppedReason = "";
      state.stopFlag = false;
    }
    // 标记为"让位待恢复"，补位泵按 1.5 秒间隔、受额度约束逐个拉起
    yieldedTokens.add(String(tokenId));
  });
  message.info(`已加入重试队列：${targets.length} 个账号`);
}

const runningCards = computed(() => {
  // 读取 tickNow 让"已等待 Ns"每秒刷新
  void tickNow.value;
  const ids = new Set(selectedTokenIds.value);
  Object.values(runningStates).forEach((state) => {
    if (state?.tokenId) ids.add(state.tokenId);
  });

  return [...ids]
    .filter((tokenId) => tokens.value.some((token) => token.id === tokenId))
    .map((tokenId) => {
      const token = getToken(tokenId);
      const state = runningStates[tokenId] || {};
      const level = Number(state.level || 0);
      return {
        tokenId,
        tokenName: token?.name || tokenId,
        running: Boolean(state.running && !state.stopFlag),
        level,
        bossName:
          state.bossName && Number(state.bossLevel || 0) === level
            ? state.bossName
            : getBossName(level),
        wins: state.wins || 0,
        losses: state.losses || 0,
        battles: state.battles || 0,
        // 连续失败次数：自上次胜利起累计（胜利清零、失败与异常累加）
        retries: state.retries || 0,
        countdown: state.countdown || 0,
        totalTime: state.totalTime || 0,
        lastError: state.lastError || "",
        phase: state.phase || "idle",
        connectStartedAt: state.connectStartedAt || 0,
        cooldownUntil: state.cooldownUntil || 0,
        retryAt: autoStore.snapshotOf(tokenId)?.dueAt || 0,
        retryAttempt: (autoStore.snapshotOf(tokenId)?.attempt || 0) + 1,
        stoppedReason: state.stoppedReason || "",
        torchLabel: getTorchLabel(state),
      };
    });
});

const visibleLogs = computed(() => {
  let list = logs.value;
  if (logFilterTokenId.value) {
    list = list.filter((log) => log.tokenId === logFilterTokenId.value);
  }
  if (onlyErrors.value) {
    list = list.filter((log) => log.type === "error");
  }
  return list;
});

const logFilterOptions = computed(() => {
  const map = new Map();
  logs.value.forEach((log) => {
    if (!map.has(log.tokenId)) {
      map.set(log.tokenId, { label: log.tokenName, value: log.tokenId });
    }
  });
  selectedTokenIds.value.forEach((id) => {
    if (!map.has(id)) {
      const t = getToken(id);
      map.set(id, { label: t?.name || id, value: id });
    }
  });
  Object.values(runningStates).forEach((state) => {
    if (state?.tokenId && !map.has(state.tokenId)) {
      map.set(state.tokenId, {
        label: state.tokenName || state.tokenId,
        value: state.tokenId,
      });
    }
  });
  return Array.from(map.values());
});

watch(
  () => [visibleLogs.value.length, onlyErrors.value, logFilterTokenId.value],
  () => {
    if (!autoScroll.value) return;
    nextTick(() => {
      const el = logsContainer.value;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  },
);

function getToken(tokenId) {
  return tokens.value.find((token) => token.id === tokenId);
}

function getTokenName(tokenId) {
  return getToken(tokenId)?.name || tokenId;
}

function getWebSocketStatus(tokenId) {
  return tokenStore.getWebSocketStatus(tokenId) || "disconnected";
}

function isConnected(tokenId) {
  return getWebSocketStatus(tokenId) === "connected";
}

function isRunning(tokenId) {
  const state = runningStates[tokenId];
  return Boolean(state?.running && !state.stopFlag);
}

function getStatusClass(tokenId) {
  const status = getWebSocketStatus(tokenId);
  if (status === "connected") return "status-green";
  if (status === "connecting") return "status-blue";
  if (status === "error") return "status-red";
  return "status-gray";
}

function getStatusTitle(tokenId) {
  const state = runningStates[tokenId];
  if (state?.paused) return "已暂停推关（临近定时任务）";
  if (state?.running) return "推图中";
  const status = getWebSocketStatus(tokenId);
  const map = {
    connected: "已连接",
    connecting: "连接中",
    disconnected: "未连接",
    error: "连接异常",
    disconnecting: "断开中",
  };
  return map[status] || "未连接";
}

function toggleToken(tokenId, checked) {
  if (checked) {
    selectedTokenIds.value = [...new Set([...selectedTokenIds.value, tokenId])];
  } else {
    selectedTokenIds.value = selectedTokenIds.value.filter(
      (id) => id !== tokenId,
    );
  }
}

function toggleAllVisible(checked) {
  const visibleIds = filteredTokens.value.map((token) => token.id);
  if (checked) {
    selectedTokenIds.value = [
      ...new Set([...selectedTokenIds.value, ...visibleIds]),
    ];
    return;
  }

  const visibleSet = new Set(visibleIds);
  selectedTokenIds.value = selectedTokenIds.value.filter(
    (id) => !visibleSet.has(id),
  );
}

function toggleGroup(group) {
  const index = selectedGroupIds.value.indexOf(group.id);
  const validIds = (group.tokenIds || []).filter((tokenId) =>
    getToken(tokenId),
  );

  if (index >= 0) {
    selectedGroupIds.value.splice(index, 1);
    const groupSet = new Set(validIds);
    selectedTokenIds.value = selectedTokenIds.value.filter(
      (tokenId) => !groupSet.has(tokenId),
    );
  } else {
    selectedGroupIds.value.push(group.id);
    selectedTokenIds.value = [
      ...new Set([...selectedTokenIds.value, ...validIds]),
    ];
  }
}

function groupChipStyle(group) {
  const selected = selectedGroupIds.value.includes(group.id);
  return selected
    ? { backgroundColor: group.color, borderColor: group.color, color: "#fff" }
    : { borderColor: group.color, color: group.color };
}

function clearSelection() {
  pushSessionActive = false;
  autoStore.clear();
  cooldownStats.clear();
  circuitHistory.clear();
  yieldedTokens.clear();
  pushScheduler.clear();
  clearPushSession();
  Object.keys(runningStates).forEach((tokenId) => {
    stopOne(tokenId);
  });
  Object.keys(runningStates).forEach((tokenId) => {
    delete runningStates[tokenId];
  });
  selectedTokenIds.value = [];
  selectedGroupIds.value = [];
}

function initState(tokenId, tokenName) {
  runningStates[tokenId] = {
    tokenId,
    tokenName,
    running: true,
    stopFlag: false,
    level: 0,
    bossName: "",
    bossLevel: 0, // bossName 对应的关卡，用于判断名称是否过期
    wins: 0,
    losses: 0,
    retries: 0,
    battles: 0,
    countdown: 0,
    totalTime: 0,
    lastError: "",
    startTime: Date.now(),
    consecutiveErrors: 0,
    maxConsecutiveErrors: 5,
    // 熔断器：连续失败/零胜/胜率过低/无推图数据/关卡停滞
    circuit: createPushCircuit({
      maxConsecutiveLoss: Math.max(1, maxConsecutiveLoss.value),
      maxPlayedWithoutWin: 50,
      minWinRate: 0.05,
      winRateWindow: 20,
      maxNoProgress: 40,
      maxNoBattleData: 10,
    }),
    paused: false, // 因临近定时任务而暂停推关
    stoppedReason: "", // 熔断/异常终止原因，用于界面留痕
    phase: "idle", // idle|waiting-slot|waiting-window|connecting|reconnecting|battling|rotation-wait|stopped
    userStopped: false, // 用户主动停止，轮转不再自动拉起
    yielded: false, // 本轮因轮转/任务让出
    unlimited: false, // 本次会话未参与共享预算（不限并发）
    connectStartedAt: 0, // 本轮开始建连的时间，用于显示"已等待 Ns"
    deferredByTask: false, // 因定时任务占用而让出，不算失败
    ownsSlot: false, // 是否占用了全局连接槽位
    // 火把相关
    torchType: 0,
    torchTypeName: "",
    torchRemaining: 0,
    torchSettleTime: 0,
    torchActive: false,
    torchBaseTimestamp: 0,
    torchBaseRemaining: 0,
    lastTorchFetch: 0,
  };
  // 自动重启会重建 state：把上次会话的熔断计数恢复回来，
  // 避免"0胜N败"因为每次重启清零而永远触发不了熔断。
  const history = circuitHistory.get(String(tokenId));
  if (history) runningStates[tokenId].circuit.hydrate(history);
}

function addLog(tokenId, tokenName, msg, type = "info") {
  try {
    pushGlobalLog({
      category: LOG_CATEGORY.PUSH,
      level: type,
      tokenId,
      tokenName,
      message: msg,
    });
  } catch {
    // 日志中心异常不影响推关。
  }
  logs.value.push({
    time: new Date().toLocaleTimeString(),
    tokenId,
    tokenName,
    msg,
    type,
  });

  if (logs.value.length > MAX_LOGS) {
    const overflow = logs.value.length - MAX_LOGS;
    logs.value.splice(0, overflow);
  }
}

function clearLogs() {
  logs.value = [];
}

/** 当前推关参数（随会话一起持久化）。 */
function currentPushSettings() {
  return {
    autoContinue: autoContinue.value,
    maxConcurrent: maxConcurrent.value,
    reconnectAttempts: reconnectAttempts.value,
    maxConsecutiveLoss: maxConsecutiveLoss.value,
    unlimitedConcurrency: unlimitedConcurrency.value,
    autoRecover: autoRecover.value,
    cooldownMinutes: cooldownMinutes.value,
    postTaskDelaySec: postTaskDelaySec.value,
    resumeStaggerSec: resumeStaggerSec.value,
    startIntervalSec: startIntervalSec.value,
    onlineCap: onlineCap.value,
    rotationMode: rotationMode.value,
    rotationBattles: rotationBattles.value,
    rotationMinutes: rotationMinutes.value,
  };
}

/** 正在推关的账号列表（用于会话快照）。 */
function runningTokenEntries() {
  return Object.values(runningStates)
    .filter((state) => state?.running)
    .map((state) => ({ id: state.tokenId, name: state.tokenName }));
}

/** 把运行态发布给状态条 / 作战台（每秒一次，数据量很小）。 */
function publishPushRuntime() {
  const states = Object.values(runningStates).filter((state) => state?.running);
  const paused = states.filter((state) => state.paused);
  reportPushState({
    runningCount: states.length,
    pausedCount: paused.length,
    queuedCount: states.filter((state) => state.phase === "waiting-slot")
      .length,
    pauseReason: paused.length
      ? runtimeCoordinator.canPush(paused[0].tokenId).reason || "已暂停推关"
      : "",
    stoppedReason:
      states.find((state) => state.stoppedReason)?.stoppedReason || "",
    leader: pushLeaderLock.isLeader(),
    rotationEnabled: rotationEnabled.value,
    unlimited: unlimitedConcurrency.value,
    rotationLabel: rotationLabel.value,
    handoffs: rotationYieldCount,
    tokens: states.map((state) => ({
      id: state.tokenId,
      name: state.tokenName,
      level: state.level,
      wins: state.wins,
      losses: state.losses,
      retries: state.retries,
      countdown: state.countdown,
      paused: Boolean(state.paused),
      phase: state.phase || "idle",
      stoppedReason: state.stoppedReason || "",
      waitMs: pushScheduler.waitMs(state.tokenId),
      cooldownUntil: state.cooldownUntil || 0,
      retryAt: autoStore.snapshotOf(state.tokenId)?.dueAt || 0,
      retryAttempt: (autoStore.snapshotOf(state.tokenId)?.attempt || 0) + 1,
      runs: pushScheduler.snapshotOf(state.tokenId).runs,
    })),
  });
}

/** 处理作战台下发的推关指令。 */
function handlePushCommands() {
  const commands = takeRuntimeCommands("push");
  for (const command of commands) {
    if (command.type === "stopAll") {
      pushSessionActive = false;
      Object.values(runningStates)
        .filter((state) => state?.running)
        .forEach((state) => stopOne(state.tokenId));
    } else if (command.type === "stopToken" && command.payload?.tokenId) {
      stopOne(command.payload.tokenId);
    }
  }
}

/** 持久化当前推关会话，刷新后可自动恢复。 */
function persistPushSession() {
  const entries = runningTokenEntries();
  if (!entries.length) {
    clearPushSession();
    return;
  }
  savePushSession({ tokens: entries, settings: currentPushSettings() });
}

function sanitizeError(error) {
  return String(error?.message || error || "")
    .replace(/请求超时: \w+(\s*\(\d+ms\))?/g, "请求超时")
    .replace(/\b\w[\dA-Za-z]*_\w+\b(\s*\(\d+ms\))?/g, "")
    .trim();
}

function pickNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function responseBody(response) {
  if (response?.body && typeof response.body === "object") return response.body;
  return response || {};
}

function getTorchName(torchType) {
  if (!torchType || torchType === 0) return "";
  const option = torchOptions.find((item) => item.value === torchType);
  return option ? option.label : `火把(${torchType})`;
}

function applyTorchInfo(state, info) {
  if (!state || !info) return;
  const type = Number(info.torchType || 0);
  const remaining = Number(info.torchRemaining || 0);
  const settleTime = Number(info.torchSettleTime || 0);

  state.torchType = type;
  state.torchTypeName = getTorchName(type);
  state.torchRemaining = remaining;
  state.torchSettleTime = settleTime;
  state.torchActive = type > 0 && remaining > 0;
  state.torchBaseTimestamp = Date.now();
  state.torchBaseRemaining = remaining;
  state.lastTorchFetch = Date.now();
}

function readTorchFromResponse(response) {
  const body = responseBody(response);
  const role = body.role || body.body?.role || {};
  return {
    torchType: pickNumber(role.autoClickType, body.autoClickType) || 0,
    torchRemaining: pickNumber(role.autoClickTime, body.autoClickTime) || 0,
    torchSettleTime:
      pickNumber(role.autoClickSettleTime, body.autoClickSettleTime) || 0,
  };
}

function computeTorchRemaining(state) {
  if (!state) return 0;
  // settleTime 是绝对时间戳时才使用它计算倒计时
  if (state.torchSettleTime > 0) {
    const settleMs =
      state.torchSettleTime < 1e12
        ? state.torchSettleTime * 1000
        : state.torchSettleTime;
    if (settleMs > tickNow.value) {
      return Math.max(0, Math.floor((settleMs - tickNow.value) / 1000));
    }
  }
  // 否则用基础值做本地倒计时
  if (state.torchBaseTimestamp && state.torchBaseRemaining) {
    const diff =
      state.torchBaseRemaining -
      Math.floor((tickNow.value - state.torchBaseTimestamp) / 1000);
    return Math.max(0, diff);
  }
  return Number(state.torchRemaining || 0);
}

function formatTorchTime(seconds) {
  if (!seconds || seconds <= 0) return "0分钟";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}小时${m}分钟`;
  return `${m}分钟`;
}

function getBossName(level) {
  if (!level || level <= 0) return "";
  return BOSS_NAMES[level] || "";
}

/**
 * 更新关卡并同步 BOSS 名称。
 * 服务器返回名称时优先使用，否则按当前关卡从 BOSS_NAMES 重新取值，
 * 避免关卡推进后仍显示启动时那一关的 BOSS。
 */
function applyLevel(state, level, serverBossName = "") {
  if (!state) return;
  const nextLevel = Number(level) || 0;
  if (nextLevel > 0) state.level = nextLevel;

  if (serverBossName) {
    state.bossName = serverBossName;
    state.bossLevel = state.level;
    return;
  }
  if (state.bossLevel !== state.level || !state.bossName) {
    state.bossName = getBossName(state.level);
    state.bossLevel = state.level;
  }
}

/**
 * 把内部运行阶段转成给用户看的文案（避免"战斗剩余 0 秒"这类误导）。
 * @param {object} card 卡片数据。
 * @returns {string} 阶段文案。
 */
function phaseText(card) {
  switch (card.phase) {
    case "battling":
      // 倒计时归零后还在等结算：不要显示"剩余 0s"（看起来像卡死）
      return card.countdown > 0
        ? `战斗剩余 ${formatDuration(card.countdown)}`
        : "结算中…（见日志）";
    case "waiting-slot":
      return "排队等待连接";
    case "connecting": {
      const waited = card.connectStartedAt
        ? Math.max(0, Math.round((Date.now() - card.connectStartedAt) / 1000))
        : 0;
      const queue = connectMeta.value.waiters
        ? ` · 握手排队 ${connectMeta.value.waiters}`
        : "";
      return waited ? `正在连接…（已 ${waited}s${queue}）` : "正在连接…";
    }
    case "reconnecting": {
      const waited = card.connectStartedAt
        ? Math.max(0, Math.round((Date.now() - card.connectStartedAt) / 1000))
        : 0;
      return waited
        ? `连接断开，重连中…（已 ${waited}s）`
        : "连接断开，重连中…";
    }
    case "waiting-window":
      return "等待定时任务结束";
    case "rotation-wait":
      return "本轮结束，排队等下一轮";
    case "cooldown":
      return `冷却中：${cooldownText(card)} 后自动重启`;
    case "stopped":
      return card.stoppedReason || "已停止";
    default:
      return "准备中…";
  }
}

/**
 * 自动重试倒计时文案（mm:ss）。
 * @param {object} card 卡片数据。
 * @returns {string} 文案。
 */
/**
 * 冷却剩余时间文案。
 * @param {object} card 卡片数据。
 * @returns {string} 形如 09:12。
 */
function cooldownText(card) {
  const remain = Math.max(0, (card.cooldownUntil || 0) - Date.now());
  const mm = String(Math.floor(remain / 60000)).padStart(2, "0");
  const ss = String(Math.floor((remain % 60000) / 1000)).padStart(2, "0");
  return `${mm}:${ss}`;
}

function retryCountdownText(card) {
  if (!card.retryAt) return "排队中";
  const remain = Math.max(0, card.retryAt - Date.now());
  const mm = String(Math.floor(remain / 60000)).padStart(2, "0");
  const ss = String(Math.floor((remain % 60000) / 1000)).padStart(2, "0");
  return `${mm}:${ss} 后`;
}

function formatDuration(seconds) {
  const safeSeconds = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(safeSeconds / 60);
  const rest = safeSeconds % 60;
  return minutes > 0 ? `${minutes}m${rest}s` : `${rest}s`;
}

function progressPercent(card) {
  if (!card.totalTime) return 0;
  return Math.max(
    0,
    Math.min(100, Math.round((1 - card.countdown / card.totalTime) * 100)),
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等待连接建立（默认 8 秒，慢网下比原来的 3 秒更宽容）。 */
async function waitConnected(tokenId, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (isConnected(tokenId)) return true;
    await sleep(200);
  }
  return isConnected(tokenId);
}

/**
 * 确保连接可用：带指数退避的多次重连。
 * 原来的 `retryCount = 2` 等于只重连 1 次，网络抖动时几乎必然放弃。
 * @param {string} tokenId 账号 id。
 * @param {object} [options] 重试参数。
 * @param {number} [options.maxAttempts] 最大尝试次数。
 * @param {number} [options.baseDelayMs] 首次退避基数。
 * @param {number} [options.maxDelayMs] 退避上限。
 * @param {number} [options.connectWaitMs] 单次连接等待时间。
 * @returns {Promise<boolean>} 是否连接成功。
 */
async function ensureConnected(tokenId, options = {}) {
  const {
    maxAttempts = CONNECT_DEFAULTS.maxAttempts,
    baseDelayMs = CONNECT_DEFAULTS.baseDelayMs,
    maxDelayMs = CONNECT_DEFAULTS.maxDelayMs,
    connectWaitMs = CONNECT_DEFAULTS.connectWaitMs,
  } = options;
  const budgetMs = Number(options.budgetMs) || CONNECT_DEFAULTS.budgetMs;
  const startedAt = Date.now();
  if (isConnected(tokenId)) return true;

  const token = getToken(tokenId);
  const tokenName = token?.name || tokenId;
  if (!token) {
    addLog(tokenId, tokenName, "重连失败：未找到账号数据", "error");
    return false;
  }
  // 定时任务正在使用该账号时不要抢连接：否则两边互相替换 socket
  if (runtimeCoordinator.canPush(tokenId).window === "task") {
    addLog(tokenId, tokenName, "定时任务正在使用该账号，暂不重连", "info");
    return false;
  }

  let connectTimeouts = 0;
  let attemptsDone = 0;
  const initialSt = runningStates[tokenId];
  if (initialSt) initialSt.connectTimeoutGiveUp = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsDone = attempt;
    const state = runningStates[tokenId];
    if (state?.stopFlag) return false;
    // 时间预算：10 次 × 6 秒等待 + 退避最多 2 分钟，超了就放弃进冷却
    if (budgetLeft(startedAt, Date.now(), budgetMs) <= 0) {
      addLog(
        tokenId,
        tokenName,
        `连接预算用尽（${Math.round(budgetMs / 1000)}s，已试 ${attempt - 1} 次），放弃本次重连`,
        "warning",
      );
      return false;
    }
    // 在线容量已满时等待：retry 期间别人可能已把在线数占满，
    // 每次握手前复核，避免通过入口闸门后再重试时挤爆服务器上限。
    if (pushOnlineCount(tokenId) >= effectiveOnlineCap()) {
      let capLogged = false;
      while (
        !runningStates[tokenId]?.stopFlag &&
        !runningStates[tokenId]?.userStopped &&
        pushOnlineCount(tokenId) >= effectiveOnlineCap()
      ) {
        if (state) state.phase = "waiting-slot";
        if (!capLogged) {
          capLogged = true;
          addLog(
            tokenId,
            tokenName,
            `已达在线上限 ${effectiveOnlineCap()}，排队等待空位…`,
            "info",
          );
        }
        await sleep(1000);
      }
      if (runningStates[tokenId]?.stopFlag) return false;
    }
    if (state) {
      state.phase = attempt > 1 ? "reconnecting" : "connecting";
      if (!state.connectStartedAt) state.connectStartedAt = Date.now();
    }

    if (attempt > 1) {
      // 指数退避 + ±20% 抖动，避免多账号同时重连打爆服务器
      const raw = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 2));
      const delay = Math.round(raw * (0.8 + Math.random() * 0.4));
      addLog(
        tokenId,
        tokenName,
        `第 ${attempt}/${maxAttempts} 次重连，等待 ${(delay / 1000).toFixed(1)}s…`,
        "warning",
      );
      await sleep(delay);
      if (state?.stopFlag) return false;
    } else {
      addLog(tokenId, tokenName, "WebSocket 断开，尝试连接...", "info");
    }

    try {
      // 握手也有并发闸门：同时拉起 6 条连接时服务器容易直接超时
      await acquireConnectPermit({
        shouldStop: () => Boolean(runningStates[tokenId]?.stopFlag),
      });
      // 许可必须覆盖"握手真正完成"（waitConnected）：
      // 原来 createWebSocketConnection 一返回就归还，等于没限流，
      // 30 个账号会同时向服务器发起握手 → 触发频率限制/超时。
      let handshakeOk = false;
      try {
        // 单次建连也要有上限：挂起的调用不能吃掉整段连接预算。
        // 超时后要关闭半开 socket（否则残留连接会干扰后续重试），并打标供 catch 识别。
        let attemptTimer = null;
        await Promise.race([
          tokenStore.createWebSocketConnection(
            tokenId,
            token.token,
            token.wsUrl,
          ),
          new Promise((_, reject) => {
            attemptTimer = setTimeout(() => {
              const timeoutError = new Error("建连超时（连接调用未返回）");
              timeoutError.connectTimeout = true;
              reject(timeoutError);
            }, CONNECT_DEFAULTS.connectAttemptTimeoutMs);
          }),
        ]).finally(() => clearTimeout(attemptTimer));
        handshakeOk = await waitConnected(tokenId, connectWaitMs);
      } finally {
        releaseConnectPermit();
      }
      if (handshakeOk) {
        noteConnectStat(true);
        addLog(tokenId, tokenName, "WebSocket 连接成功", "success");
        const okState = runningStates[tokenId];
        if (okState) {
          okState.connectStartedAt = 0;
          // 关键：连接成功必须离开 connecting/reconnecting，
          // 否则日志已成功、卡片仍停在"正在连接"。
          okState.phase = phaseAfterConnect({
            countdown: okState.countdown,
            stopFlag: okState.stopFlag,
            userStopped: okState.userStopped,
          });
        }
        connectCooldowns.delete(String(tokenId));
        cooldownStats.delete(String(tokenId));
        return true;
      }
      // 超时未就绪：关闭半开 socket，避免旧连接/连接锁残留让后续重试"只等不连"
      try {
        tokenStore.closeWebSocketConnection(tokenId);
      } catch {}
      addLog(
        tokenId,
        tokenName,
        `第 ${attempt} 次连接超时（${connectWaitMs}ms 内未就绪），已清理半开连接`,
        "warning",
      );
    } catch (error) {
      if (error?.connectTimeout) {
        connectTimeouts += 1;
        // 挂起的建连调用超时：关掉半开连接，避免残留 socket 干扰下一次尝试
        try {
          tokenStore.closeWebSocketConnection(tokenId);
        } catch {}
        addLog(
          tokenId,
          tokenName,
          `建连调用挂起超时（${CONNECT_DEFAULTS.connectAttemptTimeoutMs / 1000}s），已关闭半开连接（连续 ${connectTimeouts} 次）`,
          "error",
        );
        // 连续 2 次调用不返回说明服务器/网络已不响应：直接放弃，不再空转 10 次
        if (connectTimeouts >= 2) {
          const hungState = runningStates[tokenId];
          if (hungState) hungState.connectTimeoutGiveUp = true;
          addLog(
            tokenId,
            tokenName,
            "连续 2 次建连调用未返回，放弃本次重连并进入冷却",
            "warning",
          );
          break;
        }
        continue;
      }
      // 普通失败打断"连续挂起"计数（只有连续超时才算）
      connectTimeouts = 0;
      addLog(tokenId, tokenName, `连接失败：${sanitizeError(error)}`, "error");
    }
  }

  noteConnectStat(false);
  const failedState = runningStates[tokenId];
  const hungGiveUp = Boolean(failedState?.connectTimeoutGiveUp);
  addLog(
    tokenId,
    tokenName,
    hungGiveUp
      ? `建连连续挂起（已试 ${attemptsDone}/${maxAttempts} 次），放弃该账号`
      : `重连 ${attemptsDone} 次仍失败，放弃该账号`,
    "error",
  );
  if (failedState) {
    failedState.phase = "stopped";
    failedState.stoppedReason = hungGiveUp
      ? "连续 2 次建连调用未返回（连接挂起）"
      : `连接失败（重试 ${attemptsDone} 次）`;
    failedState.connectStartedAt = 0;
    failedState.lastError = hungGiveUp
      ? "连续 2 次建连调用未返回（连接挂起）"
      : "WebSocket 未连接";
  }
  return false;
}

async function fetchTorchInfo(tokenId, tokenName, { silent = false } = {}) {
  if (!isConnected(tokenId)) return null;
  try {
    const response = await tokenStore.sendMessageWithPromise(
      tokenId,
      "role_getroleinfo",
      {},
      10000,
    );
    const info = readTorchFromResponse(response);
    const state = runningStates[tokenId] || initState(tokenId, tokenName);
    if (state !== runningStates[tokenId]) runningStates[tokenId] = state;
    applyTorchInfo(state, info);
    if (!silent) {
      if (info.torchType > 0) {
        addLog(
          tokenId,
          tokenName,
          `火把状态：${state.torchTypeName} ${formatTorchTime(state.torchRemaining)}`,
          "info",
        );
      } else {
        addLog(tokenId, tokenName, "当前没有使用中的火把", "info");
      }
    }
    return state;
  } catch (error) {
    if (!silent) {
      addLog(
        tokenId,
        tokenName,
        `获取火把信息失败：${sanitizeError(error)}`,
        "warning",
      );
    }
    return null;
  }
}

async function initializeBattleData(tokenId, tokenName) {
  // 建连成功后 onConnect 会自动发一次 role_getroleinfo；先稍等再发业务请求，
  // 避免刚被限流时首包密集触发服务器直接断连。
  await sleep(200 + Math.round(Math.random() * 200));
  try {
    await tokenStore.sendMessageWithPromise(
      tokenId,
      "role_getroleinfo",
      {},
      10000,
    );
    const response = await tokenStore.sendMessageWithPromise(
      tokenId,
      "fight_startlevel",
      {},
      10000,
    );
    const version =
      response?.battleData?.version || response?.body?.battleData?.version;
    if (version) {
      tokenStore.setBattleVersion(version);
      addLog(tokenId, tokenName, `battleVersion: ${version}`, "info");
    }
  } catch (error) {
    addLog(
      tokenId,
      tokenName,
      `初始化战斗数据失败：${sanitizeError(error)}`,
      "warning",
    );
    const message = sanitizeError(error);
    // 连接已被关闭/断开必须上抛：否则调用方只能等到下一个请求才以
    // "WebSocket未连接"结束，走不到"连上即断 → 60 秒短冷却"分支。
    if (/websocket|closed|关闭|断开|未连接/i.test(message)) throw error;
    return false;
  }
  return true;
}

async function upgradeHangupReward(tokenId, tokenName) {
  try {
    const roleInfo = await tokenStore.sendMessageWithPromise(
      tokenId,
      "role_getroleinfo",
      {},
      5000,
    );
    const items =
      roleInfo?.role?.items ||
      roleInfo?.body?.role?.items ||
      roleInfo?.items ||
      [];
    let coinCount = 0;

    if (Array.isArray(items)) {
      const coin = items.find(
        (entry) => Number(entry.id ?? entry.itemId) === KNOWLEDGE_COIN_ITEM_ID,
      );
      coinCount = Number(coin?.num ?? coin?.count ?? coin?.quantity ?? 0);
    } else if (items && typeof items === "object") {
      coinCount = Number(
        items[KNOWLEDGE_COIN_ITEM_ID]?.num ??
          items[KNOWLEDGE_COIN_ITEM_ID] ??
          0,
      );
    }

    if (coinCount <= 0) {
      addLog(tokenId, tokenName, "知识币不足，跳过升级挂机奖励", "info");
      return;
    }

    addLog(
      tokenId,
      tokenName,
      `知识币剩余：${coinCount}，开始升级挂机奖励`,
      "info",
    );
    let used = 0;
    while (coinCount > 0) {
      const state = runningStates[tokenId];
      if (!state || state.stopFlag) break;

      const upgradeNum = coinCount >= 50 ? 50 : coinCount >= 10 ? 10 : 1;
      try {
        await tokenStore.sendMessageWithPromise(
          tokenId,
          "system_hangupupgrade",
          { upgradeNum },
          5000,
        );
        coinCount -= upgradeNum;
        used += upgradeNum;
        addLog(
          tokenId,
          tokenName,
          `升级挂机 +${upgradeNum}，剩余 ${coinCount}`,
          "success",
        );
      } catch (error) {
        addLog(
          tokenId,
          tokenName,
          `升级挂机失败 (${upgradeNum})：${sanitizeError(error)}`,
          "warning",
        );
        break;
      }
      await sleep(1200);
    }

    if (used > 0) {
      addLog(
        tokenId,
        tokenName,
        `升级挂机奖励完成，共用 ${used} 个知识币`,
        "success",
      );
    }
  } catch (error) {
    addLog(
      tokenId,
      tokenName,
      `升级挂机奖励异常：${sanitizeError(error)}`,
      "warning",
    );
  }
}

/**
 * 分时复用：定时任务运行中或临近时暂停推关（保持连接，不硬断）。
 * @param {object} state 账号运行状态。
 * @param {string} tokenId 账号 id。
 * @param {string} tokenName 账号名。
 * @returns {Promise<boolean>} true 表示可以继续推关；false 表示已停止。
 */
async function waitForPushWindow(state, tokenId, tokenName) {
  if (!state) return false;
  // 账号级判定：只有被定时任务点名的账号才需要让路。
  let decision = runtimeCoordinator.canPush(tokenId);
  if (decision.allowed) {
    if (state.paused) {
      state.paused = false;
      addLog(tokenId, tokenName, "定时任务已结束，恢复推关", "success");
    }
    return true;
  }

  if (!state.paused) {
    state.paused = true;
    state.phase = "waiting-window";
    addLog(
      tokenId,
      tokenName,
      `暂停推关：${decision.reason}（连接保持，定时任务结束后自动继续）`,
      "warning",
    );
  }

  while (!state.stopFlag) {
    await sleep(5000);
    decision = runtimeCoordinator.canPush(tokenId);
    if (decision.allowed) {
      state.paused = false;
      addLog(tokenId, tokenName, "定时任务窗口结束，恢复推关", "success");
      return true;
    }
  }
  return false;
}

/**
 * 按熔断器的结论更新状态并写日志。
 * @param {object} state 账号运行状态。
 * @param {{stop: boolean, message: string}} decision 熔断结果。
 * @param {string} tokenId 账号 id。
 * @param {string} tokenName 账号名。
 */
function applyCircuitDecision(state, decision, tokenId, tokenName) {
  if (!decision?.stop) return;
  state.stopFlag = true;
  // 留痕：卡片和作战台会显示"已熔断 + 原因"，避免看起来像掉线
  state.stoppedReason = decision.message;
  addLog(tokenId, tokenName, decision.message, "error");
}

/**
 * 打一场：计算时长 → 等待 → 结算，全程受连接、定时任务窗口与熔断器约束。
 * @param {string} tokenId 账号 id。
 * @param {string} tokenName 账号名。
 * @returns {Promise<{success?: boolean, stopped?: boolean, error?: string}>} 单场结果。
 */
async function runOneBattle(tokenId, tokenName) {
  const state = runningStates[tokenId];
  if (!state || state.stopFlag) return { stopped: true };

  // 任务已开始并包含本账号：先把连接让给任务（关 socket + 还槽位）。
  // 只暂停不释放，任务建连时会把我们顶下线（服务器 200350）。
  if (runtimeCoordinator.canPush(tokenId).window === "task") {
    yieldForRotation(
      state,
      tokenId,
      tokenName,
      "定时任务需要该账号，让出连接（任务结束后自动恢复）",
    );
    return { stopped: true };
  }

  // 分时复用：临近/正在执行定时任务时先暂停，任务结束后自动继续。
  if (!(await waitForPushWindow(state, tokenId, tokenName)))
    return { stopped: true };

  let battleTime = 0;
  // 节流：同一账号 1.2s 内不重复请求战斗时长（服务器对高频调用返回 400340）
  const sinceCalc = Date.now() - (state.lastCalcAt || 0);
  if (sinceCalc < 1200) await sleep(1200 - sinceCalc);
  state.lastCalcAt = Date.now();

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await tokenStore.sendMessageWithPromise(
        tokenId,
        "fight_calcleveltime",
        {},
        15000,
      );
      const body = responseBody(response);
      battleTime = pickNumber(body.battleTime, body.body?.battleTime) || 0;
      const syncedLevel = extractLevel(body);
      const syncedBossName = extractBossName(body);

      if (syncedLevel !== null && syncedLevel !== state.level) {
        applyLevel(state, syncedLevel, syncedBossName);
        addLog(tokenId, tokenName, `等级同步：${syncedLevel}`, "info");
        if (state.bossName) {
          addLog(tokenId, tokenName, `BOSS：${state.bossName}`, "info");
        }
      } else if (syncedBossName && syncedBossName !== state.bossName) {
        applyLevel(state, state.level, syncedBossName);
        addLog(tokenId, tokenName, `BOSS同步：${syncedBossName}`, "info");
      } else {
        applyLevel(state, state.level);
      }
      if (battleTime > 0) break;

      state.lastError = "服务器未返回战斗时间";
      const noData = state.circuit.recordNoBattleData();
      addLog(
        tokenId,
        tokenName,
        `服务器未返回有效战斗时间（第 ${state.circuit.summary().noBattleData} 次）`,
        "warning",
      );
      applyCircuitDecision(state, noData, tokenId, tokenName);
      if (state.stopFlag) return { success: false, error: state.lastError };
    } catch (error) {
      if (String(error?.message || "").includes("WebSocket") && attempt === 0) {
        if (await ensureConnected(tokenId)) continue;
      }

      state.lastError = sanitizeError(error);
      // 服务器错误（如 400340）可能高频返回：同一个账号 15 秒内只留一条
      if (Date.now() - (state.lastCalcErrorAt || 0) > 15_000) {
        state.lastCalcErrorAt = Date.now();
        addLog(
          tokenId,
          tokenName,
          `计算战斗时间失败：${state.lastError}`,
          "error",
        );
      }
      const failure = state.circuit.recordError();
      applyCircuitDecision(state, failure, tokenId, tokenName);
      return { success: false, error: state.lastError };
    }
  }

  if (battleTime <= 0) {
    return { success: false, error: state.lastError || "未获取到战斗时长" };
  }

  // 窗口剩余不足一场战斗时不开新场。
  // 关键：只认"包含本账号"的任务窗口——此前取全局 remainingMs，
  // 会把不在任务范围内的账号也一直挡住，配合外层立即重试形成刷屏与 400340。
  const windowDecision = runtimeCoordinator.canPush(tokenId);
  const windowLeft = windowDecision.allowed
    ? windowDecision.scopedRemainingMs
    : windowDecision.remainingMs;
  if (
    typeof windowLeft === "number" &&
    windowLeft > 0 &&
    battleTime * 1000 > windowLeft - 3000
  ) {
    // 同一账号 30 秒内只提示一次，避免刷屏
    if (Date.now() - (state.lastDeferLogAt || 0) > 30_000) {
      state.lastDeferLogAt = Date.now();
      addLog(
        tokenId,
        tokenName,
        `本场预计 ${battleTime}s，但距定时任务仅剩 ${Math.max(0, Math.round(windowLeft / 1000))}s，暂不开新场`,
        "info",
      );
    }
    if (!(await waitForPushWindow(state, tokenId, tokenName)))
      return { stopped: true };
    await sleep(2000);
    return { success: false, deferred: true };
  }

  state.totalTime = battleTime;
  state.countdown = battleTime;
  state.phase = "battling";
  state.battles += 1;
  addLog(
    tokenId,
    tokenName,
    `开始关卡 ${state.level || 0}，预计 ${battleTime}s`,
    "info",
  );

  if (state.level > 0 && state.level % 100 === 1) {
    addLog(
      tokenId,
      tokenName,
      `通过逢100关卡 ${state.level - 1}，自动升级挂机奖励`,
      "info",
    );
    await upgradeHangupReward(tokenId, tokenName);
  }

  const startedAt = Date.now();
  let tick = 0;
  while (state.countdown > 0 && !state.stopFlag) {
    await sleep(1000);
    tick += 1;
    state.countdown = Math.max(
      0,
      Math.ceil((battleTime * 1000 - (Date.now() - startedAt)) / 1000),
    );

    // 心跳同时用于保活；每 10 秒续租一次槽位（长战斗会持续数分钟）
    if (tick % 10 === 0) touchConnectionSlot("push", tokenId);
    if (tick % 25 === 0) {
      try {
        tokenStore.sendMessage(tokenId, "heart_beat");
      } catch {}
    }

    // 每 5 秒校验一次连接：断线立即暂停倒计时并重连，不再空等整场。
    if (tick % 5 === 0 && !isConnected(tokenId)) {
      addLog(
        tokenId,
        tokenName,
        "战斗等待期间检测到连接断开，暂停倒计时并重连…",
        "warning",
      );
      const recovered = await ensureConnected(tokenId, { maxAttempts: 3 });
      if (!recovered) {
        // 任务占用导致重连被拒：按"让位"处理，不算失败，任务结束后由补位泵恢复
        const windowDecision = runtimeCoordinator.canPush(tokenId);
        if (!windowDecision.allowed) {
          state.lastError = "";
          state.stoppedReason = "";
          state.phase = "waiting-window";
          state.deferredByTask = true;
          state.stopFlag = true;
          yieldedTokens.add(String(tokenId));
          // 由 finally 统一打印"本次推图已让给定时任务，任务结束后自动恢复"
          return { success: false, deferred: true };
        }
        state.lastError = "推图过程中连接断开且重连失败";
        addLog(tokenId, tokenName, state.lastError, "error");
        state.stopFlag = true;
        return { success: false, error: state.lastError };
      }
      addLog(tokenId, tokenName, "重连成功，继续本场战斗", "success");
      state.phase = "battling";
      // 重新对齐倒计时，避免把重连耗时算进战斗等待
      state.countdown = Math.max(
        1,
        Math.ceil((battleTime * 1000 - (Date.now() - startedAt)) / 1000),
      );
    }
  }

  if (state.stopFlag) return { stopped: true };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await tokenStore.sendMessageWithPromise(
        tokenId,
        "fight_level",
        {},
        15000,
      );
      const body = responseBody(response);
      const success = Boolean(body.success || body.isWin);
      const nextLevel = extractNextLevel(body);
      const nextBossName = extractBossName(body);

      if (success) {
        state.wins += 1;
        state.retries = 0;
        autoStore.noteSuccess(tokenId);
        clearCooldown(tokenId);
        state.consecutiveErrors = 0;
        applyLevel(state, nextLevel || state.level + 1, nextBossName);
        addLog(
          tokenId,
          tokenName,
          `胜利，当前关卡 ${state.level}${state.bossName ? `，BOSS：${state.bossName}` : ""}`,
          "success",
        );
        applyCircuitDecision(
          state,
          state.circuit.recordWin(state.level),
          tokenId,
          tokenName,
        );
        // 战斗结束后刷新火把状态
        fetchTorchInfo(tokenId, tokenName, { silent: true }).catch(() => {});
        return { success: true };
      }

      state.losses += 1;
      state.retries += 1;
      state.lastError = body.code || body.msg || "服务器判定失败";
      applyCircuitDecision(
        state,
        state.circuit.recordLoss(state.level),
        tokenId,
        tokenName,
      );
      if (!state.stopFlag) {
        addLog(
          tokenId,
          tokenName,
          `失败，重试 ${state.retries} 次：${state.lastError}`,
          "warning",
        );
      }
      return { success: false, error: state.lastError };
    } catch (error) {
      const errorMessage = sanitizeError(error);
      if (String(error?.message || "").includes("WebSocket") && attempt === 0) {
        if (await ensureConnected(tokenId)) continue;
      }

      state.losses += 1;
      state.retries += 1;
      state.consecutiveErrors += 1;
      state.lastError = errorMessage;

      if (state.consecutiveErrors >= state.maxConsecutiveErrors) {
        addLog(
          tokenId,
          tokenName,
          `连续战斗异常 ${state.consecutiveErrors} 次，尝试断开重连...`,
          "warning",
        );
        if (await ensureConnected(tokenId, { maxAttempts: 3 })) {
          state.consecutiveErrors = 0;
          addLog(tokenId, tokenName, "重连成功，继续推图", "success");
          if (attempt === 0) continue;
        }
      }

      applyCircuitDecision(
        state,
        state.circuit.recordError(),
        tokenId,
        tokenName,
      );
      if (!state.stopFlag) {
        addLog(
          tokenId,
          tokenName,
          `战斗异常，重试 ${state.retries} 次：${errorMessage}`,
          "error",
        );
      }
      return { success: false, error: errorMessage };
    }
  }

  return { success: false, error: "未知战斗异常" };
}

/**
 * 启动单个账号的推关会话。
 * @param {string} tokenId 账号 id。
 * @returns {Promise<void>}
 */
/** 当前允许推关占用的槽位上限（任务期间先给任务预留，剩下的才给推关）。 */
function pushSlotCap() {
  if (unlimitedConcurrency.value)
    return Math.max(1, selectedTokenIds.value.length);
  const b = getConnectionBudget();
  const snap = runtimeCoordinator.snapshot();
  const demand = snap.taskRunning?.slotDemand || 0;
  const reserved = Math.max(0, demand - b.used.batch);
  return Math.max(0, Math.min(maxConcurrent.value, b.globalMax - reserved));
}

/** 还有没有余量再拉起一个账号。 */
function canLaunchMore() {
  if (unlimitedConcurrency.value) return true;
  const b = getConnectionBudget();
  return b.total < b.globalMax && b.used.push < pushSlotCap();
}

/** 按老化顺序把空闲槽位填满（仅轮转开启时生效）。 */
/**
 * 自动恢复泵：每 10 秒检查一次到期项，满足全部门控后只发起**一个**尝试。
 * 门控：开关、账号状态、任务窗口、全局占用 <80%、握手成功率 ≥90%、每小时 6 次。
 * @returns {void}
 */
function maybeAutoRetry() {
  if (!autoRecover.value || !pushSessionActive) return;
  if (Date.now() - lastAutoRetryAt < 20_000) return; // 全局节流：一次只放一个
  if (!canLaunchMore()) return;
  const pending = autoStore.pending();
  if (!pending.length) return;

  const budget = getConnectionBudget();
  const usageRatio = budget.globalMax > 0 ? budget.total / budget.globalMax : 0;
  if (usageRatio >= 0.8) return;
  if (handshakeSuccessRate(connectStats.value) < 0.9) return;
  if (autoStore.attemptsLastHour() >= 6) return;

  const coordinator = runtimeCoordinator.snapshot();
  for (const item of pending) {
    const state = runningStates[item.id];
    if (!state || state.running || state.userStopped || !getToken(item.id)) {
      autoStore.cancel(item.id);
      continue;
    }
    const decision = runtimeCoordinator.canPush(item.id);
    const verdict = shouldAttempt(item, {
      enabled: true,
      now: Date.now(),
      running: state.running,
      userStopped: state.userStopped,
      taskBlocked: Boolean(coordinator.taskRunning) || !decision.allowed,
      usageRatio,
      handshakeRate: handshakeSuccessRate(connectStats.value),
      attemptsLastHour: autoStore.attemptsLastHour(),
    });
    if (!verdict.ok) continue;

    lastAutoRetryAt = Date.now();
    state.stopFlag = false;
    state.stoppedReason = "";
    state.userStopped = false;
    state.phase = "connecting";
    const queued = autoStore.snapshotOf(item.id);
    autoStore.noteAttempt(item.id);
    addLog(
      item.id,
      state.tokenName || item.id,
      `自动恢复：第 ${(queued?.attempt ?? 0) + 1} 次尝试开始`,
      "warning",
    );
    void startOne(item.id, { auto: true });
    return; // 一次只放一个，避免批量重连
  }
}

/**
 * 冷却结束后的自动重启：逐个、错峰，且遵守任务窗口与额度。
 * @returns {void}
 */
function maybeCooldownResume() {
  if (!pushSessionActive || !connectCooldowns.size) return;
  const now = Date.now();
  if (now < globalPauseUntil) return; // 全局熔断期间不拉起
  if (now < postTaskResumeAt) return; // 任务刚结束：先等恢复延迟
  if (now - lastStaggerLaunchAt < Math.max(0, resumeStaggerSec.value) * 1000)
    return;
  if (!canLaunchMore()) return;
  if (runtimeCoordinator.snapshot().taskRunning) return;

  if (pushOnlineCount() >= effectiveOnlineCap()) return;

  for (const [id, item] of [...connectCooldowns.entries()]) {
    const state = runningStates[id];
    if (!state || state.userStopped || !getToken(id)) {
      connectCooldowns.delete(id);
      cooldownStats.delete(id);
      continue;
    }
    // 已经在跑（手动点了启动/其他地方已拉起）：移除冷却条目即可，
    // 不能每 10 秒重复"重启"一次刷屏并消耗每小时配额。
    if (state.running) {
      connectCooldowns.delete(id);
      continue;
    }
    if (now < item.until) continue;

    // 真正发起才记一次重启；从待重启队列移除（统计留在 cooldownStats）
    const stats = cooldownStats.get(id) || {
      consecutive: item.consecutive || 1,
      restarts: [...item.restarts, now],
    };
    cooldownStats.set(id, {
      consecutive: stats.consecutive,
      restarts: [...stats.restarts, now].slice(-50),
    });
    connectCooldowns.delete(id);
    state.cooldownUntil = 0;
    lastStaggerLaunchAt = now;
    addLog(
      id,
      state.tokenName || id,
      `冷却结束，自动重启连接（本小时第 ${stats.restarts.length + 1}/${COOLDOWN_DEFAULTS.maxRestartsPerHour} 次）`,
      "info",
    );
    // 正常参数（正常重试次数/6s 等待），不再用"便宜探测"的 1 次 5 秒
    void startOne(id);
    return;
  }
}

let autoRetryTimer = null;

function launchQueued() {
  if (!pushSessionActive) return; // 没点过"开始推图"就不自动拉起账号
  // 注意：不再要求"轮转开启"。定时任务到点让出的账号，任务结束后
  // 即使没开轮转也必须能回到推关；但只恢复"让位退出"的账号，
  // 不把"连接失败的账号"也自动重试（否则会无限重连）。
  const now = Date.now();
  if (now < postTaskResumeAt) return; // 定时任务刚结束：延迟 + 错峰后再拉起
  // 任务结束后的 2 分钟内用更大的错峰间隔，避免几十个号同时握手
  const launchGap =
    now - postTaskResumeAt < 120_000
      ? Math.max(1500, resumeStaggerSec.value * 1000)
      : 1500;
  if (now - lastLaunchAt < launchGap) return;
  if (!canLaunchMore()) return;
  const candidates = [...yieldedTokens].filter((tokenId) => {
    const state = runningStates[tokenId];
    if (!getToken(tokenId) || state?.running || state?.userStopped)
      return false;
    // 任务窗口内不拉起：等任务结束再恢复
    return runtimeCoordinator.canPush(tokenId).allowed;
  });
  if (!candidates.length) return;
  const next = rotationEnabled.value
    ? pushScheduler.pickNext(candidates, {
        cooldownMs: rotationConfig.value.cooldownMs,
      })
    : candidates[0];
  if (!next) return;
  yieldedTokens.delete(String(next));
  lastLaunchAt = Date.now();
  void startOne(next);
}

/**
 * 让出当前时间片：关闭连接、归还槽位，交给排队最久的账号。
 * @param {object} state 账号状态。
 * @param {string} tokenId 账号 id。
 * @param {string} tokenName 账号名。
 * @param {string} reason 日志文案。
 * @returns {void}
 */
function yieldForRotation(state, tokenId, tokenName, reason) {
  if (!state) return;
  state.yielded = true;
  state.phase = "rotation-wait";
  yieldedTokens.add(String(tokenId));
  rotationYieldCount += 1;
  state.stopFlag = true; // 让当前循环退出；finally 里会归还槽位并重新排队
  addLog(tokenId, tokenName, reason, "info");
}

async function startOne(tokenId, options = {}) {
  const tokenName = getTokenName(tokenId);
  if (isRunning(tokenId)) {
    addLog(tokenId, tokenName, "该账号已在推图中", "warning");
    return;
  }

  // 多开标签页时只允许一个页面推关，避免两边抢同一个账号的连接。
  if (!pushLeaderLock.acquire()) {
    addLog(
      tokenId,
      tokenName,
      "另一个标签页正在推关，本页已跳过（避免重复操作同一账号）",
      "warning",
    );
    return;
  }

  initState(tokenId, tokenName);
  const state = runningStates[tokenId];
  // 启动节奏：全局最小间隔（默认 2s，±15% 抖动），
  // 让"点开始后几十个号"逐个进入握手，而不是同一秒打满服务器。
  const gap = startGapMs({
    intervalMs: Math.max(0, startIntervalSec.value) * 1000,
  });
  // 先原子占坑再等待：原来等完 sleep 才写 lastStartOneAt，
  // 并发 startOne（不限并发 300ms 一个的循环）会同时算出"间隔已过"，
  // 一批 5–7 个账号同一秒发起握手 → 服务器限流，全部 8s 超时进不去推图。
  const now = Date.now();
  const startAt = reserveStartAt(lastStartOneAt, gap, now);
  lastStartOneAt = startAt;
  if (startAt > now) await sleep(startAt - now);

  pushScheduler.register(tokenId);
  pushScheduler.begin(tokenId);
  yieldedTokens.delete(String(tokenId));
  persistPushSession();
  addLog(tokenId, tokenName, "开始推图", "success");

  // 与批量页共用连接槽位，避免「推关 + 定时任务」把连接数顶爆。
  try {
    configureConnectionBudget({
      quotas: { push: Math.max(1, maxConcurrent.value) },
    });
    if (unlimitedConcurrency.value) {
      // 不限并发：不参与共享预算，直接建连（仍保留握手闸门，避免瞬间同时握手）
      state.phase = "connecting";
      state.ownsSlot = false;
      state.unlimited = true;
    } else {
      state.phase = "waiting-slot";
      await acquireConnectionSlot({
        owner: "push",
        tokenId,
        shouldStop: () => Boolean(runningStates[tokenId]?.stopFlag),
        onWait: ({ reason, budget }) =>
          addLog(
            tokenId,
            tokenName,
            reason === "quota"
              ? `推关配额已满（推关 ${budget.used.push}/${budget.quotas.push}，全局 ${budget.total}/${budget.globalMax}），排队等待…`
              : `全局连接已满（${budget.total}/${budget.globalMax}），排队等待…`,
            "warning",
          ),
      });
      state.ownsSlot = true;
      state.unlimited = false;
      state.phase = "connecting";
    }
  } catch (error) {
    state.running = false;
    state.lastError = error?.message || "等待连接槽位被取消";
    addLog(tokenId, tokenName, state.lastError, "warning");
    return;
  }
  retainConnection(tokenId, "push");
  runtimeCoordinator.markPushStart();

  try {
    // 定时任务正在使用该账号时先等它结束：否则新建连接会把任务正在用的
    // socket 替换掉（daily 侧的在途请求会失败）。
    if (!(await waitForPushWindow(state, tokenId, tokenName))) return;

    // 全局准入：超过"在线上限"或处于全局熔断暂停期间，先等待，不发起握手。
    // 这是避免撞服务器并发上限（连上即被踢）的核心闸门。
    let gateLogged = false;
    while (!state.stopFlag && !state.userStopped) {
      const now = Date.now();
      const pauseLeft = globalPauseUntil - now;
      const overCap = pushOnlineCount(tokenId) >= effectiveOnlineCap();
      if (pauseLeft <= 0 && !overCap) break;
      state.phase = pauseLeft > 0 ? "waiting-window" : "waiting-slot";
      if (!gateLogged) {
        gateLogged = true;
        addLog(
          tokenId,
          tokenName,
          pauseLeft > 0
            ? `全局熔断中，暂停新增连接（${Math.ceil(pauseLeft / 1000)}s 后继续）`
            : `已达在线上限 ${effectiveOnlineCap()}，排队等待空位…`,
          "info",
        );
      }
      await sleep(pauseLeft > 0 ? Math.min(pauseLeft, 1000) : 1000);
    }
    if (state.stopFlag || state.userStopped) return;
    // 立刻占位：避免多个排队账号在同一时刻同时判定"有空位"而一起冲出去
    state.phase = "connecting";

    if (
      !(await ensureConnected(tokenId, {
        // 自动尝试必须便宜：只试 1 次、等 5 秒，失败就退回退避队列
        maxAttempts: options.auto ? 1 : reconnectAttempts.value,
        connectWaitMs: options.auto ? 5000 : CONNECT_DEFAULTS.connectWaitMs,
      }))
    ) {
      // 任务占用 ≠ 连接失败：只让位，不进冷却、不写失败原因
      const windowDecision = runtimeCoordinator.canPush(tokenId);
      if (!windowDecision.allowed) {
        state.lastError = "";
        state.stoppedReason = "";
        state.phase = "waiting-window";
        state.deferredByTask = true;
        yieldedTokens.add(String(tokenId));
        addLog(
          tokenId,
          tokenName,
          "定时任务正在使用该账号，已让出连接（任务结束后自动恢复）",
          "info",
        );
        return;
      }
      // 保留 ensureConnected 写入的具体原因（连接挂起 vs 普通失败）
      if (!state.lastError) state.lastError = "WebSocket 未连接";
      const quickCooldown =
        Boolean(state.connectTimeoutGiveUp) ||
        /建连调用未返回|建连超时/.test(state.lastError || "");
      state.connectTimeoutGiveUp = false;
      // 用户主动停止不进冷却；其余进入冷却，连接挂起/连上即断用 60 秒短冷却
      if (!state.stopFlag && !state.userStopped)
        enterConnectCooldown(tokenId, tokenName, quickCooldown ? 60_000 : 0);
      return;
    }

    try {
      await initializeBattleData(tokenId, tokenName);
    } catch (error) {
      const message = sanitizeError(error);
      if (/websocket|closed|关闭/i.test(message)) {
        // 记录到全局"连上即断"窗口：短时间多次出现说明触到服务器并发上限
        noteAcceptThenClose(tokenId, tokenName);
        addLog(
          tokenId,
          tokenName,
          "连接建立后立即断开（可能触发服务器频率限制），60 秒后重试",
          "warning",
        );
        enterConnectCooldown(tokenId, tokenName, 60_000);
        return;
      }
      throw error;
    }

    // 前置校验：拿不到关卡数据就不该"空推"。
    const roleInfo = await tokenStore.sendMessageWithPromise(
      tokenId,
      "role_getroleinfo",
      {},
      10000,
    );
    // 真实结构是 { role: { levelId, bossName } }，统一由 pushLevel 工具解析。
    let level = extractLevel(roleInfo);
    const bossName = extractBossName(roleInfo);

    // 兜底：个别服 role_getroleinfo 不带关卡，用 calcleveltime 的角色信息再取一次。
    if (level === null) {
      try {
        const calc = await tokenStore.sendMessageWithPromise(
          tokenId,
          "fight_calcleveltime",
          {},
          10000,
        );
        level = extractLevel(calc);
      } catch (error) {
        addLog(
          tokenId,
          tokenName,
          `获取关卡兜底失败：${sanitizeError(error)}`,
          "warning",
        );
      }
    }
    if (level === null) {
      state.lastError = "未获取到推图数据（缺少关卡信息）";
      addLog(
        tokenId,
        tokenName,
        "未获取到推图数据（levelId 为空），60 秒后自动重试",
        "error",
      );
      // 以前这里直接 return：不冷却、不重试、卡片停在"等待推图"永远不动。
      enterConnectCooldown(tokenId, tokenName, 60_000);
      return;
    }
    applyLevel(state, level, bossName);
    addLog(tokenId, tokenName, `当前关卡：${level}`, "info");
    if (bossName) addLog(tokenId, tokenName, `BOSS：${bossName}`, "info");

    await fetchTorchInfo(tokenId, tokenName, { silent: true });

    while (runningStates[tokenId] && !runningStates[tokenId].stopFlag) {
      const current = runningStates[tokenId];
      // 定时任务需要槽位时，推关按配额让出
      if (getConnectionBudget().used.push > pushSlotCap()) {
        yieldForRotation(
          current,
          tokenId,
          tokenName,
          "定时任务需要连接，按轮转让出槽位",
        );
        break;
      }
      if (Date.now() - (current.lastTorchFetch || 0) > TORCH_REFRESH_INTERVAL) {
        fetchTorchInfo(tokenId, tokenName, { silent: true }).catch(() => {});
      }

      const result = await runOneBattle(tokenId, tokenName);
      if (result.stopped) break;
      if (!runningStates[tokenId] || runningStates[tokenId].stopFlag) break;
      // 因窗口不足而推迟：不算失败、不触发熔断，退避后进入下一轮（避免紧循环刷日志/刷接口）。
      if (result.deferred) {
        await sleep(2000);
        continue;
      }

      touchConnectionSlot("push", tokenId);
      pushScheduler.noteBattle(tokenId);
      if (
        !unlimitedConcurrency.value &&
        pushScheduler.shouldRotate(tokenId, rotationConfig.value)
      ) {
        yieldForRotation(
          current,
          tokenId,
          tokenName,
          rotationConfig.value.mode === "battles"
            ? `已打满 ${rotationConfig.value.battles} 场，按轮转让出连接`
            : `已推 ${rotationConfig.value.minutes} 分钟，按轮转让出连接`,
        );
        break;
      }

      if (!result.success) {
        await sleep(3000);
      } else if (!autoContinue.value) {
        addLog(tokenId, tokenName, "自动继续已关闭，推图暂停", "warning");
        current.stopFlag = true;
        break;
      }

      await sleep(2000);
    }
  } catch (error) {
    addLog(tokenId, tokenName, `推图异常：${sanitizeError(error)}`, "error");
  } finally {
    const finalState = runningStates[tokenId];
    if (finalState?.deferredByTask) {
      finalState.deferredByTask = false;
      finalState.running = false;
      finalState.phase = "waiting-window";
      finalState.countdown = 0;
      addLog(
        tokenId,
        tokenName,
        "本次推图已让给定时任务，任务结束后自动恢复",
        "info",
      );
    } else if (finalState?.phase === "cooldown") {
      // 连接失败进入冷却：打印暂停原因而不是"推图结束 0胜0败"
      finalState.running = false;
      finalState.paused = false;
      finalState.countdown = 0;
      addLog(
        tokenId,
        tokenName,
        `推图暂停：${finalState.stoppedReason || "连接失败，冷却后自动重试"}（冷却结束自动重试）`,
        "warning",
      );
    } else if (finalState) {
      finalState.running = false;
      finalState.paused = false;
      finalState.countdown = 0;
      const elapsed = Math.round((Date.now() - finalState.startTime) / 1000);
      const summary = finalState.circuit?.summary?.() || {};
      addLog(
        tokenId,
        tokenName,
        `推图结束：${finalState.wins}胜 ${finalState.losses}败，共 ${finalState.battles} 场，耗时 ${elapsed}s${
          typeof summary.winRate === "number"
            ? `（胜率 ${(summary.winRate * 100).toFixed(1)}%）`
            : ""
        }`,
        finalState.wins > 0 ? "success" : "warning",
      );
      try {
        if (isConnected(tokenId)) {
          await fetchTorchInfo(tokenId, tokenName, { silent: true });
        }
      } catch {}
    }

    // 保存熔断计数：冷却/自动恢复/任务让位后的重启不应把连败清零；
    // 但用户手动停止时要清空历史（下次开始算新账）。
    if (finalState?.circuit) {
      if (finalState.resetCircuitHistory) {
        finalState.resetCircuitHistory = false;
        circuitHistory.delete(String(tokenId));
      } else {
        circuitHistory.set(
          String(tokenId),
          finalState.circuit.exportSnapshot(),
        );
      }
    }
    pushScheduler.end(tokenId);
    const yielded = Boolean(finalState?.yielded);
    if (finalState) finalState.yielded = false;
    runtimeCoordinator.markPushEnd();
    persistPushSession();
    const stillRunning = Object.values(runningStates).some(
      (item) => item?.running && item.tokenId !== tokenId,
    );
    if (!stillRunning) pushLeaderLock.release();
    if (finalState?.ownsSlot) {
      releaseConnectionSlot("push", tokenId);
      closeConnectionIfUnused(tokenStore, tokenId, "push");
    } else {
      releaseConnectionToken(tokenId, "push");
    }
    // 失败归类：只有"网络/资源"类才进自动恢复队列；
    // 用户手动停止、让位退出、鉴权/熔断/业务错误都不排队。
    if (
      finalState?.stoppedReason &&
      !finalState.userStopped &&
      !yielded &&
      // 已在冷却中：冷却优先，不再叠加"自动恢复"排队
      !connectCooldowns.has(String(tokenId))
    ) {
      const verdict = classifyStop({ reason: finalState.stoppedReason });
      finalState.lastStop = { ...verdict, at: Date.now() };
      // 开关关闭时不排队：以后开启也只对"之后发生的失败"生效，不会突然重试旧故障
      if (verdict.autoAllowed && autoRecover.value) {
        const queued = autoStore.schedule(tokenId, verdict);
        if (queued.scheduled) {
          finalState.phase = "retry-wait";
          addLog(
            tokenId,
            tokenName,
            `${verdict.label}，${Math.round((queued.dueAt - Date.now()) / 60000)} 分钟后自动重试`,
            "info",
          );
        }
      }
    }
    // 快照只保留"仍在跑"的账号：停止/失败后立刻回写，
    // 否则刷新页面会把它当成"上次未结束"自动恢复（违反"失败需手动启动"）。
    persistPushSession();
    // 槽位归还之后再拉起下一个，否则 canLaunchMore 永远为 false
    if (yielded) launchQueued();
  }
}

/**
 * 不限并发：把所选账号全部拉起（错峰 300ms，避免瞬间同时握手）。
 * @returns {Promise<void>} 拉起动作发起后即返回。
 */
async function launchUnlimited() {
  // 全量拉起时也不放宽握手并发：真正防限流靠"启动间隔"
  setConnectConcurrency(2);
  for (const tokenId of selectedTokenIds.value) {
    if (runningStates[tokenId]?.running || runningStates[tokenId]?.userStopped)
      continue;
    pushScheduler.register(tokenId);
    void startOne(tokenId);
    await sleep(300);
  }
}

async function startSelected() {
  pushSessionActive = true;
  if (unlimitedConcurrency.value) {
    await launchUnlimited();
    return;
  }
  if (rotationEnabled.value) {
    // 轮转模式：先把额度拉满，其余按老化顺序排队；后续由补位泵换人
    for (const tokenId of selectedTokenIds.value)
      pushScheduler.register(tokenId);
    for (const tokenId of selectedTokenIds.value) {
      if (!canLaunchMore()) break;
      if (
        runningStates[tokenId]?.running ||
        runningStates[tokenId]?.userStopped
      )
        continue;
      void startOne(tokenId);
      await sleep(1500);
    }
    return;
  }
  for (const tokenId of selectedTokenIds.value) {
    if (!isRunning(tokenId)) {
      startOne(tokenId);
      await sleep(2000);
    }
  }
}

/** 单号启动（卡片按钮）：同样视为本轮会话已开始，轮转才会补位。 */
function startSingle(tokenId) {
  pushSessionActive = true;
  autoStore.cancel(tokenId);
  clearCooldown(tokenId);
  pushScheduler.register(tokenId);
  void startOne(tokenId);
}

/**
 * 放弃本次重连，进入冷却：10 分钟起、连续失败翻倍、最长 60 分钟；
 * 每小时最多自动重启 5 次，超过则转"需人工"。
 * @param {string} tokenId 账号 id。
 * @param {string} tokenName 账号名。
 * @returns {void}
 */
/**
 * 当前真正"在线"的推关账号数：只统计 WebSocket 已连接的账号。
 *
 * 之前按 `running` 状态计数，把尚未在线的账号也算进去了：
 *   1) 刚 initState、还在启动节拍里等待的（phase=idle）；
 *   2) 正在反复重试握手、一直没连上的（phase=connecting/reconnecting）；
 *   3) 被停掉但异步流程未收尾的残留状态。
 * 结果只有 2 个账号在连，其余 28 个却全被判"已达在线上限 12"卡在排队，
 * 形成准入死锁。改为直接看 tokenStore 的真实连接状态：未连上不占名额，
 * 同时握手并发仍由 acquireConnectPermit（2 条）单独约束。
 * @param {string} excludeId 需要排除的账号（判断自己能否进入时用）。
 * @returns {number} 在线账号数。
 */
function pushOnlineCount(excludeId = "") {
  return Object.values(runningStates).filter(
    (item) =>
      item &&
      item.running &&
      String(item.tokenId) !== String(excludeId) &&
      item.phase !== "cooldown" &&
      isConnected(item.tokenId),
  ).length;
}

/** 生效的在线上限（全局熔断后按当前在线数收缩，逐级恢复）。 */
function effectiveOnlineCap() {
  const cap = Math.max(1, Number(onlineCap.value) || 12);
  return Math.max(1, dynamicOnlineCap || cap);
}

/**
 * 记录一次"连接刚建立就被服务器关闭"。
 * 60 秒内累计 ≥3 次说明是服务器侧并发/风控拒绝，不是单账号故障：
 * 立刻全局暂停新增连接 60 秒，并把在线上限压到当前在线数（AIMD 式探测）。
 * @param {string} tokenId 账号 id。
 * @param {string} tokenName 账号名。
 * @returns {void}
 */
function noteAcceptThenClose(tokenId, tokenName) {
  const now = Date.now();
  lastAcceptClosedAt = now;
  acceptClosedTimes.push(now);
  while (acceptClosedTimes.length && now - acceptClosedTimes[0] > 60_000)
    acceptClosedTimes.shift();
  const hits = acceptClosedTimes.length;
  if (hits >= 3 && now >= globalPauseUntil) {
    globalPauseUntil = now + 60_000;
    // 之前把"在线上限"直接收缩到当前在线数（往往只有 1–2），结果熔断一次后
    // 整页被永久压到只剩 2 个名额，其余账号全部卡在"已达在线上限 2"。
    // 改为温和收缩：每次 -2，且不低于 min(4, 配置值)；60 秒无异常后恢复配置值。
    const baseCap = Math.max(1, Number(onlineCap.value) || 12);
    const curCap = dynamicOnlineCap || baseCap;
    const nextCap = Math.max(Math.min(4, baseCap), curCap - 2);
    dynamicOnlineCap = nextCap >= baseCap ? 0 : nextCap;
    acceptClosedTimes.length = 0;
    addLog(
      tokenId,
      tokenName,
      `全局熔断：60 秒内 ${hits} 次"连上即被关闭"，暂停新增连接 60 秒${
        dynamicOnlineCap ? `，在线上限临时收缩到 ${dynamicOnlineCap}` : ""
      }`,
      "error",
    );
  }
}

function enterConnectCooldown(tokenId, tokenName, overrideMs = 0) {
  const state = runningStates[tokenId];
  if (!state || state.userStopped) return;
  const key = String(tokenId);
  const prevStats = cooldownStats.get(key);
  const now = Date.now();
  const consecutive = (prevStats?.consecutive || 0) + 1;
  const restarts = (prevStats?.restarts || []).filter(
    (at) => now - at < 3_600_000,
  );
  if (restarts.length >= COOLDOWN_DEFAULTS.maxRestartsPerHour) {
    connectCooldowns.delete(key);
    cooldownStats.delete(key);
    state.phase = "stopped";
    state.cooldownUntil = 0;
    state.stoppedReason = `冷却重启次数已用尽（${COOLDOWN_DEFAULTS.maxRestartsPerHour} 次/小时），需人工启动`;
    addLog(tokenId, tokenName, state.stoppedReason, "error");
    return;
  }
  const wait =
    Number(overrideMs) > 0
      ? Number(overrideMs)
      : cooldownMsFor(consecutive, {
          baseMs: Math.max(1, cooldownMinutes.value) * 60_000,
        });
  cooldownStats.set(key, { consecutive, restarts });
  connectCooldowns.set(key, { until: now + wait, consecutive, restarts });
  state.phase = "cooldown";
  state.cooldownUntil = now + wait;
  state.stoppedReason = `连接失败，冷却 ${Math.round(wait / 60_000)} 分钟后自动重启`;
  // 冷却优先于"自动恢复"排队，避免两套机制同时拉起
  autoStore.cancel(tokenId);
  addLog(
    tokenId,
    tokenName,
    `放弃本次重连，冷却 ${Math.round(wait / 60_000)} 分钟后自动重启（第 ${consecutive} 次）`,
    "warning",
  );
}

/**
 * 清除冷却（手动启动/连接成功/用户取消时）。
 * @param {string} tokenId 账号 id。
 * @returns {void}
 */
function clearCooldown(tokenId) {
  connectCooldowns.delete(String(tokenId));
  cooldownStats.delete(String(tokenId));
  const state = runningStates[tokenId];
  if (state) state.cooldownUntil = 0;
}

/**
 * 取消某个账号的自动恢复排队（它保持"已停止"，需要时再手动启动）。
 * @param {string} tokenId 账号 id。
 * @returns {void}
 */
function cancelAutoRetry(tokenId) {
  autoStore.cancel(tokenId);
  const state = runningStates[tokenId];
  if (state) state.phase = "stopped";
  addLog(tokenId, getTokenName(tokenId), "已取消自动恢复", "info");
}

function stopOne(tokenId) {
  const tokenName = getTokenName(tokenId);
  const state = runningStates[tokenId];
  if (state) {
    state.stopFlag = true;
    state.userStopped = true; // 轮转/任务结束后都不再自动拉起该账号
    autoStore.cancel(tokenId); // 手动停止同时取消"自动恢复"排队
    cooldownStats.delete(String(tokenId));
    state.resetCircuitHistory = true;
    yieldedTokens.delete(String(tokenId));
    addLog(tokenId, tokenName, "手动停止推图", "warning");
    // 连接立即释放，让停止操作不必等当前这场战斗结束；
    // 但若批量页/其他页面仍在使用同一连接，则保留。
    if (state.ownsSlot) {
      releaseConnectionSlot("push", tokenId);
      state.ownsSlot = false;
    }
    closeConnectionIfUnused(tokenStore, tokenId, "push");
  }
}

function stopSelected() {
  pushSessionActive = false;
  setConnectConcurrency(2);
  selectedTokenIds.value.forEach((tokenId) => {
    if (isRunning(tokenId)) stopOne(tokenId);
  });
}

async function useTorchForSelected() {
  if (!selectedTokenIds.value.length) return;

  const option = torchOptions.find((item) => item.value === torchItemId.value);
  const itemName = option?.label || `#${torchItemId.value}`;
  const quantity = torchQuantity.value || 1;
  torchRunning.value = true;

  let successCount = 0;
  let failCount = 0;

  for (const tokenId of selectedTokenIds.value) {
    const tokenName = getTokenName(tokenId);
    addLog(tokenId, tokenName, `开始使用 ${itemName} x${quantity}`, "info");
    try {
      if (!(await ensureConnected(tokenId))) {
        addLog(tokenId, tokenName, `连接失败，跳过使用 ${itemName}`, "error");
        failCount += 1;
        continue;
      }

      // 1. 使用火把
      await tokenStore.sendMessageWithPromise(
        tokenId,
        "item_consume",
        { itemId: torchItemId.value, quantity },
        10000,
      );
      // 2. 同一连接下立刻查询最新火把状态（不关闭连接）
      try {
        const state = runningStates[tokenId] || initState(tokenId, tokenName);
        if (state !== runningStates[tokenId]) runningStates[tokenId] = state;
        const roleInfo = await tokenStore.sendMessageWithPromise(
          tokenId,
          "role_getroleinfo",
          {},
          10000,
        );
        applyTorchInfo(state, readTorchFromResponse(roleInfo));
      } catch (fetchError) {
        addLog(
          tokenId,
          tokenName,
          `刷新火把状态失败：${sanitizeError(fetchError)}`,
          "warning",
        );
      }

      addLog(
        tokenId,
        tokenName,
        `使用 ${itemName} x${quantity} 完成`,
        "success",
      );
      successCount += 1;
    } catch (error) {
      addLog(
        tokenId,
        tokenName,
        `使用 ${itemName} 失败：${sanitizeError(error)}`,
        "error",
      );
      failCount += 1;
    } finally {
      try {
        tokenStore.closeWebSocketConnection(tokenId);
      } catch {}
    }
  }

  torchRunning.value = false;
  message.success(
    `使用 ${itemName} 完成：成功 ${successCount} 个，失败 ${failCount} 个`,
  );
}

onMounted(() => {
  tickTimer = setInterval(() => {
    tickNow.value = Date.now();
    connectMeta.value = getConnectionBudget().connect;
    // 任务结束 → 记录恢复时间点，等 postTaskDelay 后再拉起账号（错峰起点）
    // 全局熔断后：连续 60 秒没有再出现"连上即被关"，直接恢复为配置值
    if (dynamicOnlineCap && Date.now() - lastAcceptClosedAt > 60_000) {
      const cap = Math.max(1, Number(onlineCap.value) || 12);
      dynamicOnlineCap = 0;
      addLog("", "系统", `在线上限已恢复到配置值 ${cap}`, "info");
    }
    const taskRunning = Boolean(runtimeCoordinator.snapshot().taskRunning);
    if (prevTaskRunning && !taskRunning)
      postTaskResumeAt =
        Date.now() + Math.max(0, postTaskDelaySec.value) * 1000;
    prevTaskRunning = taskRunning;
    publishPushRuntime();
    handlePushCommands();
  }, 1000);

  // 轮转泵：每 5 秒把空闲额度填满（关闭轮转时 launchQueued 内部直接返回）
  rotationTimer = setInterval(launchQueued, 5000);
  // 自动恢复泵：每 10 秒检查退避到期的失败账号
  autoRetryTimer = setInterval(() => {
    maybeAutoRetry();
    maybeCooldownResume();
  }, 10_000);

  // 恢复上次的推关参数（与是否有未结束会话无关）
  const savedSettings = loadPushSettings();
  if (typeof savedSettings.autoContinue === "boolean")
    autoContinue.value = savedSettings.autoContinue;
  if (Number.isFinite(savedSettings.maxConcurrent))
    maxConcurrent.value = Math.min(
      10,
      Math.max(1, savedSettings.maxConcurrent),
    );
  if (Number.isFinite(savedSettings.reconnectAttempts))
    reconnectAttempts.value = Math.min(
      10,
      Math.max(1, savedSettings.reconnectAttempts),
    );
  if (Number.isFinite(savedSettings.maxConsecutiveLoss))
    maxConsecutiveLoss.value = Math.min(
      200,
      Math.max(1, savedSettings.maxConsecutiveLoss),
    );
  if (typeof savedSettings.unlimitedConcurrency === "boolean")
    unlimitedConcurrency.value = savedSettings.unlimitedConcurrency;
  if (typeof savedSettings.autoRecover === "boolean")
    autoRecover.value = savedSettings.autoRecover;
  if (Number.isFinite(savedSettings.cooldownMinutes))
    cooldownMinutes.value = Math.min(
      10,
      Math.max(1, savedSettings.cooldownMinutes),
    );
  if (Number.isFinite(savedSettings.postTaskDelaySec))
    postTaskDelaySec.value = Math.min(
      300,
      Math.max(0, savedSettings.postTaskDelaySec),
    );
  if (Number.isFinite(savedSettings.resumeStaggerSec))
    resumeStaggerSec.value = Math.min(
      60,
      Math.max(0, savedSettings.resumeStaggerSec),
    );
  if (Number.isFinite(savedSettings.startIntervalSec))
    startIntervalSec.value = Math.min(
      10,
      Math.max(0, savedSettings.startIntervalSec),
    );
  if (Number.isFinite(savedSettings.onlineCap))
    onlineCap.value = Math.min(50, Math.max(1, savedSettings.onlineCap));
  if (Object.values(ROTATION_MODE).includes(savedSettings.rotationMode))
    rotationMode.value = savedSettings.rotationMode;
  if (Number.isFinite(savedSettings.rotationBattles))
    rotationBattles.value = Math.min(
      100,
      Math.max(1, savedSettings.rotationBattles),
    );
  if (Number.isFinite(savedSettings.rotationMinutes))
    rotationMinutes.value = Math.min(
      180,
      Math.max(1, savedSettings.rotationMinutes),
    );

  // 恢复未结束的推关会话（任务期间刷新/关页后续推）
  const session = loadPushSession();
  if (!session) {
    // 有快照但已过期：明确告知，避免用户以为还在推
    const stale = readPushSessionRaw();
    if (stale?.tokens?.length) {
      const minutes = Math.max(
        1,
        Math.round((Date.now() - stale.savedAt) / 60000),
      );
      pushGlobalLog({
        category: LOG_CATEGORY.PUSH,
        level: "warning",
        message: `上次推关会话已过期（最后记录于 ${minutes} 分钟前），未自动恢复；如需继续请手动开始`,
      });
    }
    return;
  }
  const resumable = session.tokens
    .map((item) => item.id)
    .filter((tokenId) => Boolean(getToken(tokenId)));
  if (!resumable.length) {
    clearPushSession();
    return;
  }
  pushGlobalLog({
    category: LOG_CATEGORY.PUSH,
    level: "warning",
    message: `检测到上次未结束的推关（${resumable.length} 个账号），自动恢复`,
  });
  pushSessionActive = true;
  resumable.forEach((tokenId, index) => {
    setTimeout(() => {
      if (runningStates[tokenId]?.running) return;
      addLog(
        tokenId,
        getTokenName(tokenId),
        "检测到上次未结束的推关会话，自动恢复（如定时任务正在执行会等待其结束）",
        "warning",
      );
      void startOne(tokenId);
    }, index * 2000);
  });
});

// 参数变化时落盘，刷新后不用重新调
// 用户调整「在线上限」时清掉熔断期的临时收缩，以新配置为准
watch(onlineCap, () => {
  dynamicOnlineCap = 0;
});

watch(
  [
    autoContinue,
    maxConcurrent,
    reconnectAttempts,
    maxConsecutiveLoss,
    unlimitedConcurrency,
    autoRecover,
    cooldownMinutes,
    postTaskDelaySec,
    resumeStaggerSec,
    startIntervalSec,
    onlineCap,
    rotationMode,
    rotationBattles,
    rotationMinutes,
  ],
  () => {
    savePushSettings(currentPushSettings());
    persistPushSession();
  },
);

onBeforeUnmount(() => {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  if (rotationTimer) {
    clearInterval(rotationTimer);
    rotationTimer = null;
  }
  if (autoRetryTimer) {
    clearInterval(autoRetryTimer);
    autoRetryTimer = null;
  }
  Object.values(runningStates).forEach((state) => {
    if (state?.running) {
      state.stopFlag = true;
      try {
        tokenStore.closeWebSocketConnection(state.tokenId);
      } catch {}
    }
  });
});
</script>

<style scoped>
.pushing-levels-page {
  height: 100%;
  min-height: 0;
  padding: 16px;
  background: #f6f8fb;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pl-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.pl-header h2 {
  margin: 0;
  color: #1f2937;
  font-size: 22px;
  font-weight: 700;
}

.pl-header p {
  margin: 2px 0 0;
  color: #667085;
  font-size: 13px;
}

.pl-header-actions,
.account-toolbar,
.log-header,
.log-actions,
.control-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.retry-input {
  width: 110px;
}

.retry-label {
  color: #667085;
  font-size: 13px;
}

.account-card-top,
.control-card,
.log-card,
.running-card {
  border-radius: 8px;
}

.account-card-top :deep(.n-card__content) {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
}

.search-input {
  width: 180px;
}

.group-list-inline {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.group-chip {
  border: 1px solid;
  border-radius: 999px;
  padding: 2px 8px;
  background: #fff;
  font-size: 11px;
  cursor: pointer;
  line-height: 1.4;
}

.token-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 1100px) {
  .token-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .token-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 480px) {
  .token-grid {
    grid-template-columns: 1fr;
  }
}

.token-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid #e4e7ec;
  background: #fff;
  font-size: 12px;
  line-height: 1.4;
  transition:
    border-color 0.2s,
    background 0.2s;
  cursor: pointer;
  min-height: 0;
}

.token-cell:hover {
  border-color: #98a2b3;
}

.token-cell.selected {
  background: #eef2ff;
  border-color: #c7d2fe;
}

.token-server {
  color: #667085;
  font-weight: 500;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.token-sep {
  color: #98a2b3;
}

.token-name {
  color: #101828;
  font-weight: 600;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #d0d5dd;
  display: inline-block;
  flex-shrink: 0;
  border: 1px solid rgba(0, 0, 0, 0.05);
  transition: background 0.2s;
}

.status-dot.small {
  width: 10px;
  height: 10px;
}

.status-gray {
  background: #d0d5dd;
}

.status-green {
  background: #12b76a;
}

.status-red {
  background: #f04438;
}

.status-blue {
  background: #2e90fa;
  box-shadow: 0 0 0 3px rgba(46, 144, 250, 0.2);
  animation: pulse 1.2s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    box-shadow: 0 0 0 3px rgba(46, 144, 250, 0.2);
  }
  50% {
    box-shadow: 0 0 0 6px rgba(46, 144, 250, 0.05);
  }
}

.control-row {
  align-items: flex-end;
}

.torch-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: #344054;
  font-size: 11px;
}

.torch-label {
  color: #667085;
}

.torch-select,
.torch-input {
  width: 120px;
}

.control-spacer {
  flex: 1;
}

.status-text {
  font-size: 13px;
  color: #666;
  white-space: nowrap;
}

.running-section {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}

.running-card {
  min-height: 160px;
  border: 1px solid #e4e7ec;
}

.running-card.active {
  border-color: #12b76a;
}

.running-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
  margin-bottom: 6px;
}

.card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.card-title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 140px;
}

.level-line,
.waiting-line,
.countdown-text,
.card-actions {
  color: #667085;
  font-size: 12px;
  line-height: 1.6;
}

.level-line {
  color: #344054;
}

.torch-line {
  color: #b54708;
  font-weight: 500;
}

.running-body {
  margin-top: 8px;
}

.countdown-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.countdown-text {
  color: #1d2939;
  font-weight: 600;
  white-space: nowrap;
}

.inline-progress {
  flex: 1;
  min-width: 0;
}

.card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}

.err-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 160px;
}

.log-card {
  min-height: 320px;
}

.log-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.log-filter-label {
  color: #667085;
  font-size: 12px;
  flex-shrink: 0;
}

.log-filter-select {
  width: 200px;
}

.log-filter-count {
  color: #98a2b3;
  font-size: 11px;
}

.log-container {
  height: 300px;
  overflow-y: auto;
  padding: 2px;
  font-family: Consolas, "Courier New", monospace;
  font-size: 12px;
}

.log-item {
  display: grid;
  grid-template-columns: 74px minmax(110px, 180px) minmax(0, 1fr);
  gap: 8px;
  padding: 3px 6px;
  border-radius: 4px;
  color: #344054;
}

.log-item.success {
  color: #047857;
}

.log-item.warning {
  color: #b54708;
}

.log-item.error {
  background: #fff1f3;
  color: #b42318;
}

.log-name,
.log-msg {
  overflow-wrap: anywhere;
}

@media (max-width: 640px) {
  .pushing-levels-page {
    padding: 10px;
  }

  .pl-header {
    align-items: flex-start;
    flex-direction: column;
  }

  .log-item {
    grid-template-columns: 64px minmax(80px, 110px) minmax(0, 1fr);
  }

  .torch-select,
  .torch-input,
  .log-filter-select {
    width: 100px;
  }
}
</style>

<style scoped>
.rotation-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 240px;
  font-size: 12px;
}

.rotation-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.rotation-tip {
  color: #86909c;
  font-size: 11px;
  line-height: 1.5;
}
</style>
