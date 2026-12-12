/**
 * localStorage 安全读写。
 *
 * 问题：项目里多处直接 `localStorage.setItem` / `JSON.parse`，
 * 配额满、隐私模式、配置被写坏时会静默失败或把整份配置当成空数组，
 * 用户会以为"任务还在"，实际已经丢了。
 *
 * 这里统一成"返回结果 + 错误回调"，由调用方决定提示方式。
 */

let errorHandler = null;

/**
 * 注册错误处理（页面可传一个 toast 函数）。
 * @param {(info: {action: string, key: string, error: Error}) => void} handler 处理器。
 * @returns {void}
 */
export function setStorageErrorHandler(handler) {
  errorHandler = typeof handler === "function" ? handler : null;
}

const notify = (action, key, error) => {
  if (errorHandler) {
    try {
      errorHandler({ action, key, error });
    } catch {
      // 提示本身失败不应影响业务流程
    }
  }
  console.warn(`[storage] ${action} ${key} 失败:`, error?.message || error);
};

/**
 * 读取字符串。
 * @param {string} key 键名。
 * @param {string|null} [fallback] 读取失败时的回退值。
 * @returns {string|null} 值或回退值。
 */
export function readText(key, fallback = null) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch (error) {
    notify("read", key, error);
    return fallback;
  }
}

/**
 * 写入字符串。
 * @param {string} key 键名。
 * @param {string} value 值。
 * @returns {boolean} 是否成功。
 */
export function writeText(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    notify("write", key, error);
    return false;
  }
}

/**
 * 删除键。
 * @param {string} key 键名。
 * @returns {boolean} 是否成功。
 */
export function removeKey(key) {
  try {
    localStorage.removeItem(key);
    return true;
  } catch (error) {
    notify("remove", key, error);
    return false;
  }
}

/**
 * 读取 JSON。
 * @param {string} key 键名。
 * @param {*} fallback 解析失败/不存在时的回退值。
 * @returns {{ value: *, ok: boolean, corrupt: boolean }} 读取结果；
 * `corrupt` 表示存在原始数据但无法解析。
 */
export function readJson(key, fallback = null) {
  const raw = readText(key, null);
  if (raw === null) return { value: fallback, ok: true, corrupt: false };
  try {
    return { value: JSON.parse(raw), ok: true, corrupt: false };
  } catch (error) {
    notify("parse", key, error);
    return { value: fallback, ok: false, corrupt: true };
  }
}

/**
 * 写入 JSON。
 * @param {string} key 键名。
 * @param {*} value 值。
 * @returns {boolean} 是否成功。
 */
export function writeJson(key, value) {
  try {
    return writeText(key, JSON.stringify(value));
  } catch (error) {
    notify("stringify", key, error);
    return false;
  }
}

/**
 * 把损坏的原始串备份到另一个键，避免用户数据直接消失。
 * @param {string} key 原键名。
 * @param {number} [now] 时间源。
 * @returns {string|null} 备份键名；没有可备份内容时为 null。
 */
export function backupCorrupt(key, now = Date.now()) {
  const raw = readText(key, null);
  if (!raw) return null;
  const backupKey = `${key}.corrupt.${now}`;
  return writeText(backupKey, raw) ? backupKey : null;
}
