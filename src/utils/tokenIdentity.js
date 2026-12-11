/**
 * 账号身份：为同一份 Token 生成稳定 id。
 *
 * 需求：旧账号重新导入应更新原记录并继承原有定时任务。原实现中手动导入不带 id，
 * 每次都生成 `token_<时间戳>_<随机>`，导致定时任务里的 tokenId 直接失效。
 * 这里改为对 Token 内容做指纹，同一账号永远得到同一个 id。
 */

/**
 * FNV-1a 32 位哈希，输出 base36 字符串。
 * @param {string} input 待哈希文本。
 * @returns {string} 稳定短哈希。
 */
export function hashString(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * 由 Token 生成稳定账号 id。
 * @param {string} token Base64 Token 字符串。
 * @returns {string} 形如 `token_1a2b3c4d` 的 id。
 */
export function createTokenId(token) {
  const raw = typeof token === "string" ? token.trim() : "";
  if (!raw) return `token_${Date.now().toString(36)}`;
  return `token_${hashString(raw)}`;
}

/**
 * 判断新导入的数据是否与已有账号是同一份凭据。
 * @param {object} existing 已存账号。
 * @param {object} candidate 待写入账号。
 * @returns {boolean} 是否同一账号。
 */
export function isSameAccount(existing, candidate) {
  if (!existing || !candidate) return false;
  if (candidate.id && existing.id === candidate.id) return true;
  if (candidate.token && existing.token === candidate.token) return true;
  if (
    candidate.roleId != null &&
    existing.roleId != null &&
    String(existing.roleId) === String(candidate.roleId) &&
    candidate.serverId != null &&
    String(existing.serverId ?? "") === String(candidate.serverId ?? "")
  )
    return true;
  return false;
}
