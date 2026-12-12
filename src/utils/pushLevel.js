/**
 * 从 `role_getroleinfo` / `fight_calcleveltime` 的响应里取"当前关卡"与"BOSS 名"。
 *
 * 踩过的坑：真实结构是 `{ role: { levelId, bossName } }`（见 tasksDungeon 的读取方式），
 * 早期代码只查了 `levelId / body.levelId / currLevel`，于是永远取不到值，
 * 表现为"未获取到推图数据（levelId 为空）"。
 * 这里把候选路径集中起来，避免以后再漏层级。
 */

const pickNumber = (...values) => {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
};

const pickString = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
};

/** 兼容 `{body: {...}}` 与已拆包的对象。 */
const unwrap = (payload) => {
  if (
    payload &&
    typeof payload === "object" &&
    payload.body &&
    typeof payload.body === "object"
  )
    return payload.body;
  return payload && typeof payload === "object" ? payload : {};
};

/**
 * 取当前关卡。
 * @param {object} payload 响应（可含 body）。
 * @returns {number|null} 关卡；无法确定时为 null。
 */
export function extractLevel(payload) {
  const body = unwrap(payload);
  // 顺序很重要：levelId 是主线关卡；role.level 可能是角色等级，放最后兜底。
  return pickNumber(
    body.role?.levelId,
    body.role?.currLevel,
    body.levelId,
    body.currLevel,
    body.body?.role?.levelId,
    body.body?.levelId,
    body.body?.currLevel,
    body.role?.level,
    body.level,
  );
}

/**
 * 取 BOSS 名。
 * @param {object} payload 响应（可含 body）。
 * @returns {string} BOSS 名；没有时为空串。
 */
export function extractBossName(payload) {
  const body = unwrap(payload);
  return pickString(
    body.role?.bossName,
    body.bossName,
    body.body?.role?.bossName,
    body.body?.bossName,
  );
}

/**
 * 取"下一关"（结算响应里可能叫 nextLevel）。
 * @param {object} payload 响应（可含 body）。
 * @returns {number|null} 关卡；无法确定时为 null。
 */
export function extractNextLevel(payload) {
  const body = unwrap(payload);
  return pickNumber(
    body.role?.levelId,
    body.nextLevel,
    body.currLevel,
    body.levelId,
    body.body?.role?.levelId,
    body.body?.nextLevel,
  );
}
