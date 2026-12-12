/**
 * 推关会话快照（跨刷新恢复）。
 *
 * 之前推关状态只存在 `runningStates` 内存对象里：任务期间刷新页面，
 * 会话就丢了，任务结束后也不会自动续推。这里把"哪些账号在推 + 推关参数"
 * 落一份轻量快照，刷新后按有效期自动恢复。
 *
 * 只存必要信息，不存战斗中间态（关卡/胜负以服务器返回为准）。
 */

const SESSION_KEY = "pushSession.v1";
const SETTINGS_KEY = "pushSettings.v1";
const DEFAULT_TTL_MS = 30 * 60 * 1000;

const readJson = (key) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeJson = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

/**
 * 读取快照。
 * @param {object} [options] 读取选项。
 * @param {number} [options.ttlMs] 有效期，超时视为不再恢复。
 * @param {number} [options.now] 时间源（测试注入）。
 * @returns {{tokens: Array<{id: string, name: string}>, settings: object, savedAt: number}|null} 快照或 null。
 */
export function loadPushSession({
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now(),
} = {}) {
  const data = readJson(SESSION_KEY);
  if (!data || !Array.isArray(data.tokens)) return null;
  const savedAt = Number(data.savedAt || 0);
  if (!savedAt || now - savedAt > ttlMs) return null;
  const tokens = data.tokens.filter((item) => item && item.id);
  if (!tokens.length) return null;
  return {
    tokens,
    settings:
      data.settings && typeof data.settings === "object" ? data.settings : {},
    savedAt,
  };
}

/**
 * 读取原始快照（不判断有效期），用于提示"会话已过期"。
 * @returns {{tokens: Array<{id: string, name: string}>, savedAt: number}|null} 原始快照。
 */
export function readPushSessionRaw() {
  const data = readJson(SESSION_KEY);
  if (!data || !Array.isArray(data.tokens)) return null;
  return {
    tokens: data.tokens.filter((item) => item && item.id),
    savedAt: Number(data.savedAt || 0),
  };
}

/**
 * 写入快照。
 * @param {object} payload 快照内容。
 * @param {Array<{id: string, name?: string}>} payload.tokens 正在推关的账号。
 * @param {object} [payload.settings] 推关参数。
 * @param {number} [payload.now] 时间源（测试注入）。
 * @returns {boolean} 是否写入成功。
 */
export function savePushSession({
  tokens = [],
  settings = {},
  now = Date.now(),
}) {
  const list = (Array.isArray(tokens) ? tokens : [])
    .filter((item) => item && item.id)
    .map((item) => ({ id: String(item.id), name: item.name || "" }));
  if (!list.length) return clearPushSession();
  return writeJson(SESSION_KEY, { tokens: list, settings, savedAt: now });
}

/** 清空快照（全部停止或清空选择时调用）。 */
export function clearPushSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * 增量更新账号列表。
 * @param {string} tokenId 账号 id。
 * @param {object} [meta] 附加信息。
 * @param {object} [meta.name] 账号名。
 * @param {boolean} [meta.remove] 为 true 表示移除。
 * @param {object} [meta.settings] 顺带更新的参数。
 * @returns {boolean} 是否写入成功。
 */
export function upsertPushSessionToken(tokenId, meta = {}) {
  if (!tokenId) return false;
  const current = readJson(SESSION_KEY) || { tokens: [], settings: {} };
  const tokens = Array.isArray(current.tokens) ? current.tokens : [];
  const exists = tokens.some((item) => item?.id === tokenId);
  let next;
  if (meta.remove) next = tokens.filter((item) => item?.id !== tokenId);
  else if (exists)
    next = tokens.map((item) =>
      item.id === tokenId ? { ...item, name: meta.name ?? item.name } : item,
    );
  else next = [...tokens, { id: tokenId, name: meta.name || "" }];

  const settings = { ...(current.settings || {}), ...(meta.settings || {}) };
  if (!next.length) return clearPushSession();
  return writeJson(SESSION_KEY, {
    tokens: next,
    settings,
    savedAt: Date.now(),
  });
}

/**
 * 读取推关参数（与会话独立保存，没有会话时也能恢复上次配置）。
 * @returns {object} 参数对象，可能为空对象。
 */
export function loadPushSettings() {
  const data = readJson(SETTINGS_KEY);
  return data && typeof data === "object" ? data : {};
}

/**
 * 保存推关参数。
 * @param {object} settings 参数对象。
 * @returns {boolean} 是否写入成功。
 */
export function savePushSettings(settings = {}) {
  return writeJson(
    SETTINGS_KEY,
    settings && typeof settings === "object" ? settings : {},
  );
}
