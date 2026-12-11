/**
 * 连接使用方登记（引用计数）。
 *
 * 需求场景：推关页与批量日常页同时使用同一账号时，任一方结束都不应该直接
 * `closeWebSocketConnection()` 把对方正在用的连接掐掉（表现为「连接反复跳动」
 * 「莫名断线」）。这里用引用计数记录「谁在用」，只有最后一个使用方释放时才真正关闭。
 */

/** tokenId -> Set<owner> */
const owners = new Map();

const normalize = (owner) => String(owner || "default");

/**
 * 登记一个使用方。
 * @param {string} tokenId 账号 id。
 * @param {string} owner 使用方标识，如 push / daily / scheduler。
 * @returns {number} 当前使用方数量。
 */
export function retainConnection(tokenId, owner) {
  const key = String(tokenId);
  const set = owners.get(key) || new Set();
  set.add(normalize(owner));
  owners.set(key, set);
  return set.size;
}

/**
 * 注销一个使用方。
 * @param {string} tokenId 账号 id。
 * @param {string} owner 使用方标识。
 * @returns {{ remaining: number, canClose: boolean }} 剩余使用方与是否可安全关闭。
 */
export function releaseConnectionToken(tokenId, owner) {
  const key = String(tokenId);
  const set = owners.get(key);
  if (!set) return { remaining: 0, canClose: true };
  set.delete(normalize(owner));
  if (set.size === 0) owners.delete(key);
  return { remaining: set.size, canClose: set.size === 0 };
}

/**
 * 查询是否仍有人在用。
 * @param {string} tokenId 账号 id。
 * @returns {boolean} 是否被占用。
 */
export function isConnectionRetained(tokenId) {
  const set = owners.get(String(tokenId));
  return Boolean(set && set.size > 0);
}

/**
 * 使用方列表（排查用）。
 * @param {string} tokenId 账号 id。
 * @returns {string[]} 使用方标识。
 */
export function listConnectionOwners(tokenId) {
  const set = owners.get(String(tokenId));
  return set ? [...set] : [];
}

/**
 * 仅当无人使用时关闭连接。
 * @param {object} tokenStore 提供 closeWebSocketConnection 的 store。
 * @param {string} tokenId 账号 id。
 * @param {string} owner 调用方标识。
 * @returns {boolean} 是否真的关闭了连接。
 */
export function closeConnectionIfUnused(tokenStore, tokenId, owner) {
  const { canClose } = releaseConnectionToken(tokenId, owner);
  if (!canClose) return false;
  try {
    tokenStore?.closeWebSocketConnection?.(tokenId);
  } catch {
    // 关闭失败不影响调用方流程，连接状态由 store 自身维护。
  }
  return true;
}

/** 测试用：清空登记表。 */
export function resetConnectionRefs() {
  owners.clear();
}
