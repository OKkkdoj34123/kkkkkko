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
// Windows 下 npx 是 .cmd，必须经 shell 调用；shell 下参数用引号包裹避免被拆开
const isWin = process.platform === "win32";
const result = spawnSync(
  isWin
    ? `npx eslint --rule "${rule.replace(/"/g, '\\"')}" ${FILES.join(" ")}`
    : "npx",
  isWin ? [] : ["eslint", "--rule", rule, ...FILES],
  { stdio: "inherit", shell: isWin },
);

if (result.error) {
  console.error("检查脚本执行失败：", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
