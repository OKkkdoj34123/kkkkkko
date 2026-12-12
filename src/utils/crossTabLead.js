/**
 * 跨标签页互斥锁（基于 localStorage 心跳）。
 *
 * 多开标签页时，两个页面都会尝试推关：连接层虽然有跨页检查兜底，
 * 但表现是"连不上/互相踢"，而不是"主动只有一个在推"。
 * 这里用一把带 TTL 的租约锁，保证同一时刻只有一个标签页推关。
 */

const KEY_PREFIX = "xyzw_leader_";
const TAB_ID = `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;

/**
 * 创建一把跨页租约锁。
 * @param {string} name 锁名，如 push。
 * @param {object} [options] 配置。
 * @param {number} [options.ttlMs] 租约有效期，超时视为持有者已退出。
 * @param {number} [options.renewMs] 心跳间隔。
 * @returns {object} 锁控制器。
 */
export function createLeaderLock(name, options = {}) {
  const key = `${KEY_PREFIX}${name}`;
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : 7000;
  const renewMs = Number.isFinite(options.renewMs) ? options.renewMs : 3000;

  let timer = null;

  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  };

  const write = () => {
    try {
      localStorage.setItem(key, JSON.stringify({ id: TAB_ID, ts: Date.now() }));
    } catch {
      // 存储不可用时退化为"单页可用"（不阻塞功能）。
    }
  };

  const isHeldByOther = () => {
    const current = read();
    if (!current || !current.id) return false;
    if (current.id === TAB_ID) return false;
    return Date.now() - Number(current.ts || 0) < ttlMs;
  };

  const startRenew = () => {
    if (timer) return;
    timer = setInterval(() => {
      if (!isHeldByOther()) write();
    }, renewMs);
  };

  const stopRenew = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return {
    /** 是否有"别的标签页"正持有（本页持有时为 false）。 */
    isHeldByOther,

    /** 当前是否由本标签页持有。 */
    isLeader() {
      const current = read();
      return !current || current.id === TAB_ID;
    },

    /**
     * 尝试获取锁。
     * @returns {boolean} 是否成功获得（本页或本就无人持有）。
     */
    acquire() {
      if (isHeldByOther()) return false;
      write();
      startRenew();
      return true;
    },

    /** 释放锁（仅当自己持有时删除，避免误删他人租约）。 */
    release() {
      stopRenew();
      const current = read();
      if (current && current.id === TAB_ID) {
        try {
          localStorage.removeItem(key);
        } catch {
          // 忽略：下次租约过期后自然可用。
        }
      }
    },

    /** 当前持有者标识（排查用）。 */
    owner() {
      return read()?.id || null;
    },

    tabId: TAB_ID,
  };
}

/** 推关互斥锁：同一时刻只允许一个标签页推关。 */
export const pushLeaderLock = createLeaderLock("push");

/** 批量任务互斥锁：避免两个标签页同时操作同一批账号。 */
export const batchLeaderLock = createLeaderLock("batch");
