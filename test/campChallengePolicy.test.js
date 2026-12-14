import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyError,
  applyFightResult,
  CAMP_ACTIONS,
  CAMP_DEFAULTS,
  createCampRun,
  errorBackoffMs,
  nextFightDelayMs,
  pickTarget,
} from "../src/utils/batch/campChallengePolicy.js";

test("stops right after the third win", () => {
  const run = createCampRun();
  const results = [
    applyFightResult(run, { win: true }).action,
    applyFightResult(run, { win: false }).action,
    applyFightResult(run, { win: true }).action,
    applyFightResult(run, { win: true }).action,
  ];
  assert.deepEqual(results, [
    CAMP_ACTIONS.CONTINUE,
    CAMP_ACTIONS.CONTINUE,
    CAMP_ACTIONS.CONTINUE,
    CAMP_ACTIONS.WIN_DONE,
  ]);
  assert.equal(run.attempts, 4);
  assert.equal(run.wins, 3);
});

test("stops at the attempt cap when there are not enough wins", () => {
  const run = createCampRun({ maxAttempts: 10 });
  let action = CAMP_ACTIONS.CONTINUE;
  let count = 0;
  while (action === CAMP_ACTIONS.CONTINUE) {
    action = applyFightResult(run, { win: false }).action;
    count += 1;
    assert.ok(count <= 10, "不能在 10 次之后继续");
  }
  assert.equal(count, 10);
  assert.equal(action, CAMP_ACTIONS.PET, "10 负应先触发宠物挑战");
  assert.equal(run.petPending, true);
});

test("ten losses with fewer attempts still triggers pet phase", () => {
  const run = createCampRun({ maxAttempts: 12, lossLimit: 10 });
  let action = CAMP_ACTIONS.CONTINUE;
  for (let i = 0; i < 10; i += 1)
    action = applyFightResult(run, { win: false }).action;
  assert.equal(action, CAMP_ACTIONS.PET);
});

test("a single win blocks the pet phase", () => {
  const run = createCampRun({ maxAttempts: 10 });
  applyFightResult(run, { win: true });
  let action = CAMP_ACTIONS.CONTINUE;
  for (let i = 0; i < 9; i += 1)
    action = applyFightResult(run, { win: false }).action;
  assert.equal(action, CAMP_ACTIONS.ATTEMPTS_DONE);
  assert.equal(run.petPending, false);
  assert.equal(run.losses, 9);
});

test("errors do not count as losses and retry three times then skip", () => {
  const run = createCampRun();
  const actions = [1, 2, 3, 4].map(() => applyError(run).action);
  assert.deepEqual(actions, [
    CAMP_ACTIONS.RETRY,
    CAMP_ACTIONS.RETRY,
    CAMP_ACTIONS.RETRY,
    CAMP_ACTIONS.SKIP,
  ]);
  assert.equal(run.losses, 0);
  assert.equal(run.attempts, 0);
  assert.equal(run.done, true);
});

test("fight interval stays inside 3.5–5s with jitter", () => {
  const low = nextFightDelayMs(() => 0);
  const high = nextFightDelayMs(() => 1);
  assert.ok(low >= CAMP_DEFAULTS.fightIntervalMs[0] * 0.8 - 1);
  assert.ok(high <= CAMP_DEFAULTS.fightIntervalMs[1] * 1.2 + 1);
  assert.ok(low < high);
});

test("error backoff doubles and is capped", () => {
  const seq = [1, 2, 3, 4].map((n) => errorBackoffMs(n, () => 0.5));
  assert.deepEqual(seq, [2000, 4000, 8000, 8000]);
});

const targets = [
  { nodeId: 1, defender: { name: "a", power: 100 } },
  { nodeId: 2, defender: { name: "b", power: 50 } },
  { nodeId: 3, defender: { name: "c", power: 300 }, defeated: true },
  { nodeId: 4, defender: { name: "d", power: 10 } },
];

test("defeated targets are never picked", () => {
  const run = createCampRun();
  for (let i = 0; i < 12; i += 1) {
    const picked = pickTarget(targets, run, () => 0.1);
    assert.ok(picked, "应总能挑到目标");
    assert.notEqual(picked.nodeId, 3);
  }
});

test("unseen targets are preferred over already fought ones", () => {
  const run = createCampRun();
  run.seen.add("1");
  const picked = pickTarget(targets, run);
  assert.notEqual(picked.nodeId, 1);
});

test("all targets defeated yields null", () => {
  const run = createCampRun();
  assert.equal(
    pickTarget([{ nodeId: 9, defender: {}, defeated: true }], run),
    null,
  );
});

test("picking records the target as seen", () => {
  const run = createCampRun();
  const picked = pickTarget(targets, run);
  assert.equal(run.seen.has(String(picked.nodeId)), true);
});
