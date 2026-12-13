/**
 * 未定义符号检查（no-undef）。
 *
 * 项目启用 unplugin-auto-import，基础 eslint 配置关闭了 no-undef，
 * 于是"用了但没 import/没声明"的符号只在运行时炸（整页空白）。
 * 这里对长期维护的文件单独开启该规则，并避开自动导入的干扰：
 * 通过命令行额外传 --rule，而不是新增配置文件。
 */
import { spawnSync } from "node:child_process";
import process from "node:process";

const FILES = [
  "src/views/PushingLevels.vue",
  "src/views/BatchDailyTasks.vue",
  "src/views/TokenImport",
  "src/components/cards",
  "src/components/Console",
  "src/components/Common/RuntimeStatusBar.vue",
  "src/composables/useSchedulerHost.js",
];

const rule = JSON.stringify({ "no-undef": "error" });
// 直接调用本地 eslint（不经 npx）：与 package.json 的 lint 一致提高栈上限，
// 否则体积较大的单文件组件会让 ESLint 默认栈溢出（与本检查无关）。
const eslintBin = "node_modules/eslint/bin/eslint.js";
const result = spawnSync(
  process.execPath,
  ["--stack-size=8000", eslintBin, "--rule", rule, ...FILES],
  { stdio: "inherit" },
);

if (result.error) {
  console.error("检查脚本执行失败：", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
