// ============ 云端同步工具 ============
// 把前端 IndexedDB 里的 token 同步到 Railway 后端 Supabase
// 独立模块，不碰原有 tokenStore 核心逻辑

export const RAILWAY_API_BASE =
  (import.meta.env.VITE_RAILWAY_API_BASE ||
    "https://positive-communication-production-2573197c.up.railway.app") +
  "/api";

export const API_KEY = import.meta.env.VITE_API_KEY || "lbcabc123xyz789";

/**
 * 把前端 token 转换为后端 Supabase tokens 表格式
 * 同时兼容两种存储格式：
 *   - useTokenStore: gameTokens 是 TokenData[] 数组
 *   - localTokenStore: gameTokens 是 { roleId: token } 对象
 * @param {Array|Object} gameTokens
 * @param {Object} [binMap] - 可选: { [tokenId]: ArrayBuffer } BIN 凭据映射
 * @returns {Array} Supabase tokens 表的行数组
 */
export function convertToSupabaseTokens(gameTokens, binMap = null) {
  if (!gameTokens) {
    console.warn("[sync] gameTokens 为空:", gameTokens);
    return [];
  }

  // 统一转成数组
  let list;
  if (Array.isArray(gameTokens)) {
    list = gameTokens;
  } else if (typeof gameTokens === "object") {
    list = Object.values(gameTokens);
  } else {
    console.warn("[sync] gameTokens 类型不匹配:", typeof gameTokens);
    return [];
  }

  console.log("[sync] 原始 token 数量:", list.length);
  if (list.length > 0) {
    console.log("[sync] 第一个 token 结构:", JSON.stringify(list[0], null, 2).substring(0, 300));
  }

  const result = list
    .filter((t) => t) // 过滤空值
    .map((t) => {
      const row = {
        roleid: String(t.roleId ?? t.roleid ?? t.id ?? ""),
        name: t.roleName || t.name || String(t.roleId ?? ""),
        // token 字段可能是 roleToken、token、或者嵌套在 base64/dataURL 里
        token: t.token || t.roleToken || t.gameToken || t.base64Token || "",
        ws_url: t.wsUrl || null,
        enabled: true,
        // 新字段：如果有 BIN 凭据，一起同步（base64 编码）
        import_method: t.importMethod || null,
      };

      // 从 binMap 取 BIN bytes → base64
      if (binMap) {
        const binBuf = binMap[t.id];
        if (binBuf instanceof ArrayBuffer || binBuf instanceof Uint8Array) {
          const bytes = binBuf instanceof ArrayBuffer ? new Uint8Array(binBuf) : binBuf;
          // ArrayBuffer → base64
          let binary = "";
          for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
          row.bin_credential = btoa(binary);
        }
      }

      return row;
    })
    .filter((t) => t.roleid && t.token); // 必须有 roleid 和 token

  console.log("[sync] 转换后可同步数量:", result.length);
  const hasBin = result.filter((t) => t.bin_credential).length;
  if (hasBin > 0) console.log("[sync] 其中", hasBin, "个带 BIN 凭据");
  if (result.length === 0 && list.length > 0) {
    console.warn("[sync] 没有可同步的 token！检查每个 token 的 roleId 和 token 字段。");
    console.warn("[sync] token 里字段名可能是:", Object.keys(list[0] || {}));
  }

  return result;
}

/**
 * 同步所有本地 token 到云端（覆盖式 upsert）
 * @param {Object} gameTokens - tokenStore.gameTokens（Array of TokenData）
 * @param {Object} [binMap] - { [tokenId]: ArrayBuffer } 从 IndexedDB 取的 BIN 凭据
 * @returns {Promise<{synced: number}>}
 */
export async function syncTokensToCloud(gameTokens, binMap = null) {
  const tokens = convertToSupabaseTokens(gameTokens, binMap);
  if (tokens.length === 0) {
    return { synced: 0, message: "没有 token 需要同步" };
  }

  const res = await fetch(`${RAILWAY_API_BASE}/tokens/sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
    },
    body: JSON.stringify(tokens),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `同步失败: ${res.status}`);
  }

  const data = await res.json();
  return { synced: data.synced || tokens.length };
}

/**
 * 从云端拉取所有 token
 * @returns {Promise<Array>} Supabase tokens 表的行数组
 */
export async function fetchTokensFromCloud() {
  const res = await fetch(`${RAILWAY_API_BASE}/tokens`, {
    headers: {
      "x-api-key": API_KEY,
    },
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `拉取失败: ${res.status}`);
  }

  return res.json();
}

/**
 * 拉取云端 cron 任务列表
 */
export async function fetchCloudTasks() {
  const res = await fetch(`${RAILWAY_API_BASE}/tasks`, {
    headers: { "x-api-key": API_KEY },
  });
  if (!res.ok) throw new Error(`拉取任务失败: ${res.status}`);
  return res.json();
}

/**
 * 手动触发一次云端任务
 */
export async function runCloudTask(taskId) {
  const res = await fetch(`${RAILWAY_API_BASE}/tasks/${taskId}/run`, {
    method: "POST",
    headers: { "x-api-key": API_KEY },
  });
  if (!res.ok) throw new Error(`触发任务失败: ${res.status}`);
  return res.json();
}

/**
 * 拉取云端执行日志
 */
export async function fetchCloudLogs(limit = 50) {
  const res = await fetch(`${RAILWAY_API_BASE}/logs/db?limit=${limit}`, {
    headers: { "x-api-key": API_KEY },
  });
  if (!res.ok) throw new Error(`拉取日志失败: ${res.status}`);
  return res.json();
}

// ============ 定时任务同步 ============

/**
 * 前端 availableTasks 的 value（函数名）→ 后端 TASK_DEFINITIONS 的 key（命令名）
 * 前端批量日常页面存的是函数名（如 "startBatch", "batchStudy"）
 * 后端 cron_tasks 执行需要 TASK_DEFINITIONS 的 key（如 "dailyBundle", "studyGame"）
 * 下面是能映射上的，映射不上的后端没有实现，执行时会跳过
 */
export const FRONTEND_TO_BACKEND_TASK_KEY = {
  startBatch: "dailyBundle",
  claimHangUpRewards: "claimHangup",
  climbTower: "climbTower",
  climbWeirdTower: "climbWeirdTower",
  batchStudy: "studyGame",
  batchOpenBox: "openBox",
  batchRecruit: "heroRecruit",
  batchRedeemCodes: "redeemCodes",
  batchLegacyClaim: "legacyHangup",
  batchGenieSweep: "genieSweep",
  batchbaoku13: "bossTower",
  batchMergeItems: "mergeBox",
  batchClaimFreeEnergy: "mergeBox",
  batchclubsign: "legionSignIn",
  batchApplyLegion: "clubSignupSalt",
  batchCampChallenge: "clubSignupCamp",
  batchClaimPeachTasks: "clubSignupPeach",
  batcharenafight: "arenaFight",
  // ============== 核心定时任务（已实现！） ==============
  resetBottles: "resetBottles",
  batchAddHangUpTime: "fillHangup",
  batchTopUpFish: "topUpFish",
  batchTopUpArena: "topUpArena",
  legion_storebuygoods: "legionStoreBuyGoods",
  bottleClaim: "bottleClaim",
  // 下面这些后端 TASK_DEFINITIONS 没有实现，会被标记为 unsupported
  batchlingguanzi: null,
  batchFish: null,
  batchmengjing: null,
  skinChallenge: null,
  batchOpenBoxByPoints: null,
  batchClaimBoxPointReward: null,
  batchLegacyGiftSendEnhanced: null,
  batchCampChallengePet: null,
  batchCampClaimTasks: null,
  batchBuyDreamItems: null,
  batchUseItems: null,
  batchXuanwuBlessing: null,
  store_syncpurchaseconfig: null,
  store_purchase: null,
  collection_claimfreereward: null,
  batchbaoku45: null,
};

/** 后端 key → 中文名（来自 TASK_DEFINITIONS.name），用于前端显示 */
export const BACKEND_TASK_LABELS = {
  signIn: "签到",
  claimHangup: "领取挂机奖励",
  claimDaily: "领取日常奖励",
  claimDailyPoint: "领取每日积分",
  climbTower: "一键爬塔",
  climbWeirdTower: "怪异塔",
  arenaFight: "竞技场",
  claimMail: "领取邮件附件",
  legacyHangup: "功法挂机",
  heroRecruit: "武将招募",
  studyGame: "学习问答",
  genieSweep: "灯神",
  openBox: "一键开箱",
  legionSignIn: "军团签到",
  bossTower: "宝库",
  mergeBox: "魔盒/怪异塔",
  clubSignupCamp: "自动报名营地",
  clubSignupSalt: "自动报名盐场",
  clubSignupPeach: "自动报名蟠桃",
  dailyBundle: "一键日常",
  redeemCodes: "兑换码",
};

/**
 * 把 runType + runTime 转成 cron 表达式
 * 本地格式: "daily" + "08:00" → "0 8 * * *"
 *          "cron" + "0 8 * * *" → 直接用
 */
export function toCronExpr(task) {
  if (task.runType === "cron" && task.cronExpression) {
    return task.cronExpression;
  }
  if (task.runType === "daily" && task.runTime) {
    // "08:00" → ["08", "00"] → "0 8 * * *"
    const [hh, mm] = task.runTime.split(":");
    return `${mm || "0"} ${parseInt(hh || "0", 10)} * * *`;
  }
  return "";
}

/**
 * 同步本地批量日常的定时任务到云端 cron_tasks 表
 * 按任务名增量 upsert，绝不删除云端已有任务
 * 需要依赖: tokens 已同步（才能 roleId → uuid 映射）
 * @param {Array} localTasks - scheduledTasks 数组（从 localStorage 读）
 * @returns {Promise<{synced: number, skipped: number, created: number, updated: number}>}
 */
export async function syncScheduledTasksToCloud(localTasks) {
  if (!Array.isArray(localTasks) || localTasks.length === 0) {
    return { synced: 0, skipped: 0, message: "本地没有定时任务" };
  }

  console.log("[syncTasks] 开始同步, 本地任务数:", localTasks.length);

  // 1. 先拉云端 tokens，建立 roleId → uuid 映射
  const cloudTokens = await fetchTokensFromCloud();
  const roleIdToUuid = new Map();
  for (const t of cloudTokens) {
    if (t.roleid && t.id) {
      roleIdToUuid.set(String(t.roleid), t.id);
    }
  }
  console.log("[syncTasks] 云端 tokens 映射:", roleIdToUuid.size, "个");

  // 2. 转换每个任务
  const converted = [];
  let skipped = 0;
  for (const task of localTasks) {
    const cronExpr = toCronExpr(task);
    if (!cronExpr) {
      console.warn("[syncTasks] 跳过无 cron 表达式的任务:", task.name);
      skipped++;
      continue;
    }

    // roleId → uuid 映射
    const uuids = (task.selectedTokens || [])
      .map((rid) => roleIdToUuid.get(String(rid)))
      .filter(Boolean);

    if (uuids.length === 0) {
      console.warn(
        "[syncTasks] 跳过无匹配 token 的任务:",
        task.name,
        "(选中的 roleIds:",
        task.selectedTokens,
        "但云端只有:",
        Array.from(roleIdToUuid.keys()),
        ")",
      );
      skipped++;
      continue;
    }

    // 前端函数名 → 后端 TASK_DEFINITIONS key 映射
    // 映射不上的后端没有实现，不存进 selected_tasks（避免后端执行时报错/无效）
    const backendKeys = [];
    const unsupportedKeys = [];
    for (const frontendKey of task.selectedTasks || []) {
      const backendKey = FRONTEND_TO_BACKEND_TASK_KEY[frontendKey];
      if (backendKey) {
        backendKeys.push(backendKey);
      } else if (backendKey === null) {
        unsupportedKeys.push(frontendKey); // 明确标记不支持
      } else {
        // 不在映射表里，保留原样（可能用户本地加了新任务）
        backendKeys.push(frontendKey);
      }
    }

    if (unsupportedKeys.length > 0) {
      console.warn(
        "[syncTasks] 任务 '" + task.name + "' 中以下任务后端暂不支持，已跳过:",
        unsupportedKeys.join(", "),
        "→ 这些功能是纯本地批量功能（罐子/钓鱼/宝库等），云端后端没有实现对应命令",
      );
    }

    converted.push({
      name: task.name,
      cron_expr: cronExpr,
      selected_tokens: uuids,
      selected_tasks: backendKeys,
      enabled: task.enabled ?? true,
    });
  }

  console.log("[syncTasks] 转换后可同步:", converted.length, "跳过:", skipped);

  // 全部任务都被跳过时，云端保持原样（绝不因为本地没数据就清空云端）
  if (converted.length === 0) {
    console.warn("[syncTasks] 没有可同步的任务，云端不做任何修改");
    return { synced: 0, skipped, created: 0, updated: 0 };
  }

  // 3. 增量同步：按任务名匹配云端已有任务，存在则更新、不存在则新增
  //    绝不能"先删后插"——历史上这种覆盖式同步会把云端所有任务清空，
  //    本地任务一旦因 token 未匹配被跳过，云端就只剩少数行甚至清空
  const existing = await fetchCloudTasks();
  console.log("[syncTasks] 云端现有 cron 任务:", existing.length, "个");

  const byName = new Map();
  for (const t of existing) {
    byName.set(String(t.name || "").trim(), t);
  }

  let created = 0;
  let updated = 0;
  for (const t of converted) {
    const key = String(t.name).trim();
    const matched = byName.get(key);
    if (matched) {
      const res = await fetch(`${RAILWAY_API_BASE}/tasks/${matched.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": API_KEY,
        },
        body: JSON.stringify(t),
      });
      if (res.ok) {
        updated++;
      } else {
        const err = await res.json().catch(() => ({}));
        console.warn("[syncTasks] 更新失败:", t.name, err.error);
      }
      continue;
    }

    const res = await fetch(`${RAILWAY_API_BASE}/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": API_KEY,
      },
      body: JSON.stringify(t),
    });
    if (res.ok) {
      created++;
      const data = await res.json().catch(() => []);
      if (Array.isArray(data) && data[0]) byName.set(key, data[0]);
    } else {
      const err = await res.json().catch(() => ({}));
      console.warn("[syncTasks] 插入失败:", t.name, err.error);
    }
  }

  console.log(
    `[syncTasks] 同步完成: 新增 ${created} 个, 更新 ${updated} 个, 云端任务未删除`,
  );
  return { synced: created + updated, skipped, created, updated };
}
