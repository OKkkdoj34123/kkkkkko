import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

/**
 * 防回归：页面里"用了但没 import"的工具符号会让组件在 setup 阶段抛
 * ReferenceError，表现为整页空白（线上真实事故：ROTATION_MODE 漏导入）。
 *
 * 项目开启 unplugin-auto-import，基础 eslint 的 no-undef 是关闭的，
 * 这里用一个轻量静态检查兜住这类问题：只比对 src/utils 与 src/stores
 * 的具名导出，噪声可控。
 */

const ROOT = resolve(import.meta.dirname, "..");
const UTIL_DIRS = [
  "src/utils",
  "src/stores",
  "src/utils/batch",
  "src/composables",
];
const TARGET_FILES = [
  "src/views/PushingLevels.vue",
  "src/views/BatchDailyTasks.vue",
  "src/components/Console/BattleConsoleContent.vue",
  "src/components/Common/RuntimeStatusBar.vue",
  "src/composables/useSchedulerHost.js",
];

const readText = (rel) => readFileSync(join(ROOT, rel), "utf8");

const listSource = (dir) => {
  try {
    return readdirSync(join(ROOT, dir))
      .filter(
        (name) => /\.(?:js|ts|vue)$/.test(name) && !name.includes(".test."),
      )
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
};

/** 收集 src/utils 等目录下的具名导出。 */
const collectExports = () => {
  const exports = new Set();
  for (const dir of UTIL_DIRS) {
    for (const file of listSource(dir)) {
      const text = readText(file);
      for (const match of text.matchAll(/export function ([A-Za-z_$][\w$]*)/g))
        exports.add(match[1]);
      for (const match of text.matchAll(/export const ([A-Za-z_$][\w$]*)/g))
        exports.add(match[1]);
      for (const match of text.matchAll(/export \{([^}]+)\}/g)) {
        for (const part of match[1].split(",")) {
          const name = part
            .trim()
            .split(/\s+as\s+/)
            .pop();
          if (name) exports.add(name);
        }
      }
    }
  }
  return exports;
};

/** 取出 <script setup> 段（没有则整份文件）。 */
const scriptBlock = (text) => {
  const start = text.indexOf("<script");
  if (start < 0) return text;
  const bodyStart = text.indexOf(">", start) + 1;
  const end = text.indexOf("</script>", bodyStart);
  return end < 0 ? text.slice(bodyStart) : text.slice(bodyStart, end);
};

/** 收集 import 进来的名字（含 default/namespace 不计）。 */
const collectImports = (script) => {
  const names = new Set();
  for (const match of script.matchAll(/import\s*\{([\s\S]*?)\}\s*from/g)) {
    // 导入列表里可能夹注释（// Task factories），先剥掉再按逗号切分
    const cleaned = match[1].replace(/\/\/[^\n]*/g, "");
    for (const part of cleaned.split(",")) {
      const name = part
        .trim()
        .split(/\s+as\s+/)[0]
        ?.trim();
      if (name) names.add(name);
    }
  }
  return names;
};

/** 收集本文件里声明的名字。 */
const collectDeclarations = (script) => {
  const names = new Set();
  const patterns = [
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /function\s+([A-Za-z_$][\w$]*)/g,
  ];
  for (const pattern of patterns) {
    for (const match of script.matchAll(pattern)) names.add(match[1]);
  }
  // 解构声明：const { a, b } = xxx
  for (const match of script.matchAll(/(?:const|let|var)\s*\{([^}]+)\}\s*=/g)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(":").pop()?.trim();
      if (name && /^[A-Z_$][\w$]*$/i.test(name)) names.add(name);
    }
  }
  return names;
};

const EXPORTS = collectExports();

test("utility exports were discovered", () => {
  assert.ok(
    EXPORTS.size > 30,
    `只发现 ${EXPORTS.size} 个导出，检查逻辑可能失效`,
  );
});

for (const file of TARGET_FILES) {
  test(`${file} imports every utility symbol it uses`, () => {
    const script = scriptBlock(readText(file));
    const imported = collectImports(script);
    const declared = collectDeclarations(script);
    const missing = [];

    for (const name of EXPORTS) {
      if (imported.has(name) || declared.has(name)) continue;
      // 只在"被当作函数调用/属性访问"时判定为使用
      const usage = new RegExp(`(?<![.\\w$])${name}\\s*[.(]`, "g");
      const matches = script.match(usage);
      if (matches && matches.length > 0) missing.push(name);
    }

    assert.deepEqual(
      missing,
      [],
      `${file} 使用了未导入的符号：${missing.join(", ")}（会导致整页 ReferenceError）`,
    );
  });
}
