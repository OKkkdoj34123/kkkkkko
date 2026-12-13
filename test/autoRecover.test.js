import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTO_DELAYS_MS,
  AUTO_MAX_ATTEMPTS,
  classifyStop,
  createAutoRecoverStore,
  handshakeSuccessRate,
  nextDelayMs,
  shouldAttempt,
  STOP_KINDS,
} from "../src/utils/autoRecover.js";

let clock = 1_700_000_000_000;
const now = () => clock;
const noJitter = () => 0.5; // 抖动系数恰好 1.0

test("network and resource failures are auto-retryable", () => {
  for (const reason of [
    "连接失败（重试 5 次）",
    "WebSocket 未连接",
    "第 2 次连接超时（8000ms 内未就绪）",
    "等待连接槽位被取消",
    "握手指纹排队超时",
  ]) {
    const result = classifyStop({ reason });
    assert.equal(result.autoAllowed, true, reason);
  }
});

test("auth, circuit and business failures stay manual", () => {
  assert.equal(
    classifyStop({ reason: "Token 已过期，请重新导入" }).kind,
    STOP_KINDS.AUTH,
  );
  assert.equal(
    classifyStop({ reason: "401 Unauthorized" }).kind,
    STOP_KINDS.AUTH,
  );
  assert.equal(
    classifyStop({ reason: "触发熔断：连续 20 场失败" }).kind,
    STOP_KINDS.CIRCUIT,
  );
  assert.equal(
    classifyStop({ reason: "服务器错误：400340 - 未知错误" }).kind,
    STOP_KINDS.BUSINESS,
  );
  for (const reason of ["401 Unauthorized", "触发熔断", "400340 未知错误"])
    assert.equal(classifyStop({ reason }).autoAllowed, false, reason);
});

test("user stop and yield are never treated as failures", () => {
  assert.equal(
    classifyStop({ reason: "连接失败", userStopped: true }).kind,
    STOP_KINDS.MANUAL,
  );
  assert.equal(
    classifyStop({ reason: "连接失败", yielded: true }).autoAllowed,
    false,
  );
});

test("unknown reasons are not auto-retried", () => {
  const result = classifyStop({ reason: "某些没人见过的错误" });
  assert.equal(result.kind, STOP_KINDS.UNKNOWN);
  assert.equal(result.autoAllowed, false);
});

test("backoff is 5/15/45 minutes with jitter and then stops", () => {
  const minutes = [0, 1, 2].map((i) => nextDelayMs(i, noJitter) / 60_000);
  assert.deepEqual(minutes, [5, 15, 45]);
  assert.equal(nextDelayMs(3, noJitter), null);
  const fast = nextDelayMs(0, () => 0);
  const slow = nextDelayMs(0, () => 1);
  assert.ok(fast < slow, "抖动应产生不同间隔");
  assert.ok(fast >= AUTO_DELAYS_MS[0] * 0.8 - 1);
  assert.ok(slow <= AUTO_DELAYS_MS[0] * 1.2 + 1);
});

test("handshake rate defaults to healthy without samples", () => {
  assert.equal(handshakeSuccessRate({ success: 0, total: 0 }), 1);
  assert.equal(handshakeSuccessRate({ success: 9, total: 10 }), 0.9);
  assert.equal(handshakeSuccessRate({ success: 3, total: 10 }), 0.3);
});

const baseCtx = {
  enabled: true,
  running: false,
  userStopped: false,
  taskBlocked: false,
  usageRatio: 0.3,
  handshakeRate: 0.98,
  attemptsLastHour: 0,
  maxPerHour: 6,
  maxAttempts: AUTO_MAX_ATTEMPTS,
};

test("shouldAttempt passes when everything is healthy and the delay elapsed", () => {
  const item = {
    id: "A",
    kind: STOP_KINDS.NETWORK,
    attempt: 0,
    dueAt: clock - 1,
  };
  assert.deepEqual(shouldAttempt(item, { ...baseCtx, now: clock }), {
    ok: true,
    waitMs: 0,
    why: "",
  });
});

test("gates block the attempt with a readable reason", () => {
  const item = {
    id: "A",
    kind: STOP_KINDS.NETWORK,
    attempt: 0,
    dueAt: clock - 1,
  };
  const cases = [
    [{ enabled: false }, "未开启自动恢复"],
    [{ taskBlocked: true }, "定时任务窗口内"],
    [{ usageRatio: 0.85 }, "连接占用过高"],
    [{ handshakeRate: 0.5 }, "握手成功率过低"],
    [{ attemptsLastHour: 6 }, "本小时自动重试次数已用尽"],
    [{ userStopped: true }, "已手动停止"],
    [{ running: true }, "账号正在运行"],
  ];
  for (const [patch, why] of cases) {
    const result = shouldAttempt(item, { ...baseCtx, now: clock, ...patch });
    assert.equal(result.ok, false, why);
    assert.equal(result.why, why);
  }
});

test("a non-retryable kind never passes", () => {
  const item = { id: "A", kind: STOP_KINDS.AUTH, attempt: 0, dueAt: 0 };
  assert.equal(shouldAttempt(item, { ...baseCtx, now: clock }).ok, false);
});

test("waiting for the backoff window is reported, not granted", () => {
  const item = {
    id: "A",
    kind: STOP_KINDS.NETWORK,
    attempt: 0,
    dueAt: clock + 4000,
  };
  const result = shouldAttempt(item, { ...baseCtx, now: clock });
  assert.equal(result.ok, false);
  assert.equal(result.waitMs, 4000);
  assert.equal(result.why, "退避未到期");
});

test("store schedules with delay and only exposes due items", () => {
  clock = 1_700_000_000_000;
  const store = createAutoRecoverStore({ now, rng: noJitter });
  const info = classifyStop({ reason: "连接失败" });
  const scheduled = store.schedule("A", info);
  assert.equal(scheduled.scheduled, true);
  assert.equal(scheduled.dueAt, clock + 5 * 60_000);
  assert.deepEqual(store.pending(), []);
  clock += 5 * 60_000;
  assert.equal(store.pending().length, 1);
});

test("store refuses manual-only kinds", () => {
  clock = 1_700_000_000_000;
  const store = createAutoRecoverStore({ now });
  const result = store.schedule("A", classifyStop({ reason: "401" }));
  assert.equal(result.scheduled, false);
  assert.match(result.reason, /人工/);
  assert.equal(store.pending().length, 0);
});

test("three attempts then terminal, and success resets", () => {
  clock = 1_700_000_000_000;
  const store = createAutoRecoverStore({ now, rng: noJitter });
  store.schedule("A", classifyStop({ reason: "连接失败" }));
  clock += 5 * 60_000; // 第一次退避到期
  for (let i = 0; i < AUTO_MAX_ATTEMPTS; i += 1) {
    assert.equal(store.pending().length, 1, `第 ${i + 1} 次应到期`);
    store.noteAttempt("A");
    clock += 60 * 60_000; // 跨越下一次退避
  }
  assert.equal(store.pending().length, 0, "三次用尽不应再排队");
  assert.equal(store.stats().exhausted, 1);

  store.schedule("B", classifyStop({ reason: "连接失败" }));
  store.noteSuccess("B");
  assert.equal(store.snapshotOf("B"), null);
});

test("cancel is idempotent and counted", () => {
  clock = 1_700_000_000_000;
  const store = createAutoRecoverStore({ now });
  store.schedule("A", classifyStop({ reason: "连接失败" }));
  assert.equal(store.cancel("A"), true);
  assert.equal(store.cancel("A"), false);
  assert.equal(store.stats().cancelled, 1);
});

test("attemptsLastHour prunes old timestamps", () => {
  clock = 1_700_000_000_000;
  const store = createAutoRecoverStore({ now });
  store.schedule("A", classifyStop({ reason: "连接失败" }));
  store.noteAttempt("A");
  assert.equal(store.attemptsLastHour(), 1);
  clock += 61 * 60_000;
  assert.equal(store.attemptsLastHour(), 0);
});

test("snapshotOf reports wait time and max attempts", () => {
  clock = 1_700_000_000_000;
  const store = createAutoRecoverStore({ now, rng: noJitter });
  store.schedule("A", classifyStop({ reason: "连接失败" }));
  const snap = store.snapshotOf("A");
  assert.equal(snap.attempt, 0);
  assert.equal(snap.maxAttempts, AUTO_MAX_ATTEMPTS);
  assert.ok(snap.waitMs > 0);
});
