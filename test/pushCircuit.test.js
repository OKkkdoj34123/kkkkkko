import assert from "node:assert/strict";
import { test } from "node:test";
import { CIRCUIT_REASON, createPushCircuit } from "../src/utils/pushCircuit.js";

test("consecutive server failures stop the run instead of looping forever", () => {
  const circuit = createPushCircuit({
    maxConsecutiveLoss: 5,
    maxPlayedWithoutWin: 1000,
    maxNoProgress: 1000,
    winRateWindow: 1000,
  });
  for (let i = 0; i < 4; i++) assert.equal(circuit.recordLoss().stop, false);
  const decision = circuit.recordLoss();
  assert.equal(decision.stop, true);
  assert.equal(decision.reason, CIRCUIT_REASON.CONSECUTIVE_LOSS);
  assert.match(decision.message, /连续失败 5 场/);
});

test("a win resets the consecutive-loss streak", () => {
  const circuit = createPushCircuit({
    maxConsecutiveLoss: 3,
    maxPlayedWithoutWin: 1000,
    maxNoProgress: 1000,
    winRateWindow: 1000,
  });
  circuit.recordLoss();
  circuit.recordLoss();
  circuit.recordWin(101);
  assert.equal(circuit.recordLoss().stop, false);
  assert.equal(circuit.summary().consecutiveLoss, 1);
});

test("zero wins over many battles is caught even when losses are interrupted", () => {
  const circuit = createPushCircuit({
    maxConsecutiveLoss: 1000,
    maxPlayedWithoutWin: 6,
    maxNoProgress: 1000,
    winRateWindow: 1000,
  });
  let decision = { stop: false };
  for (let i = 0; i < 6; i++) decision = circuit.recordLoss();
  assert.equal(decision.stop, true);
  assert.equal(decision.reason, CIRCUIT_REASON.NO_WIN_TOTAL);
});

test("a very low win rate inside the window stops the run", () => {
  const circuit = createPushCircuit({
    maxConsecutiveLoss: 1000,
    maxPlayedWithoutWin: 1000,
    maxNoProgress: 1000,
    winRateWindow: 10,
    minWinRate: 0.1,
  });
  let decision = { stop: false };
  for (let i = 0; i < 10; i++) decision = circuit.recordLoss(i);
  assert.equal(decision.stop, true);
  assert.equal(decision.reason, CIRCUIT_REASON.LOW_WIN_RATE);
});

test("missing battle data is reported as its own reason", () => {
  const circuit = createPushCircuit({ maxNoBattleData: 3 });
  assert.equal(circuit.recordNoBattleData().stop, false);
  assert.equal(circuit.recordNoBattleData().stop, false);
  const decision = circuit.recordNoBattleData();
  assert.equal(decision.stop, true);
  assert.equal(decision.reason, CIRCUIT_REASON.NO_BATTLE_DATA);
  assert.match(decision.message, /无法获取推图数据/);
});

test("level progress clears the no-progress counter", () => {
  const circuit = createPushCircuit({
    maxConsecutiveLoss: 1000,
    maxPlayedWithoutWin: 1000,
    maxNoProgress: 3,
    winRateWindow: 1000,
  });
  circuit.recordLoss(10);
  circuit.recordLoss(10);
  circuit.recordWin(11);
  assert.equal(circuit.summary().noProgressLosses, 0);
  circuit.recordLoss(11);
  circuit.recordLoss(11);
  assert.equal(circuit.recordLoss(11).stop, true);
});

test("summary exposes the numbers used in the end-of-run log", () => {
  const circuit = createPushCircuit();
  circuit.recordWin(1);
  circuit.recordLoss(1);
  const summary = circuit.summary();
  assert.equal(summary.battles, 2);
  assert.equal(summary.wins, 1);
  assert.equal(summary.losses, 1);
  assert.equal(summary.winRate, 0.5);
});

test("win rate is null before any battle", () => {
  const circuit = createPushCircuit({ winRateWindow: 10 });
  assert.equal(circuit.summary().winRate, null, "0 场不应显示 100%");
});
