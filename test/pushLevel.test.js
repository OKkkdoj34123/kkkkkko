import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractBossName,
  extractLevel,
  extractNextLevel,
} from "../src/utils/pushLevel.js";

test("level is read from the real role.levelId shape", () => {
  assert.equal(extractLevel({ role: { levelId: 240527 } }), 240527);
  assert.equal(extractLevel({ body: { role: { levelId: 1234 } } }), 1234);
});

test("the older flat shapes still work", () => {
  assert.equal(extractLevel({ levelId: 88 }), 88);
  assert.equal(extractLevel({ currLevel: 99 }), 99);
  assert.equal(extractLevel({ level: 7 }), 7);
});

test("string numbers are accepted", () => {
  assert.equal(extractLevel({ role: { levelId: "42" } }), 42);
});

test("missing level yields null instead of NaN", () => {
  assert.equal(extractLevel({ role: {} }), null);
  assert.equal(extractLevel({}), null);
  assert.equal(extractLevel(null), null);
  assert.equal(extractLevel({ role: { levelId: "" } }), null);
});

test("boss name comes from role.bossName first", () => {
  assert.equal(extractBossName({ role: { bossName: "火麒麟" } }), "火麒麟");
  assert.equal(
    extractBossName({ body: { role: { bossName: "玄武" } } }),
    "玄武",
  );
  assert.equal(extractBossName({ bossName: "青龙" }), "青龙");
  assert.equal(extractBossName({}), "");
});

test("next level prefers role.levelId then nextLevel", () => {
  assert.equal(extractNextLevel({ role: { levelId: 100 } }), 100);
  assert.equal(extractNextLevel({ nextLevel: 101 }), 101);
  assert.equal(extractNextLevel({}), null);
});

test("levelId wins over a generic character level", () => {
  assert.equal(extractLevel({ role: { levelId: 125, level: 80 } }), 125);
  assert.equal(
    extractLevel({ role: { level: 80 } }),
    80,
    "没有 levelId 时才用 level",
  );
});
