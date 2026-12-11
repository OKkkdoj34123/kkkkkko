// 线上自检：用真实的服务器版本号走一遍官方配置解析，验证回退链路是否生效。
// 用法: node scripts/verify-live-task-config.mjs [dataBundleVer]
import process from "node:process";
import { validateDailyTaskConfig } from "../src/utils/dailyTaskState.js";
import {
  describeConfigError,
  downloadOfficialConfig,
} from "../src/utils/officialTaskConfig.js";

const serverVersion = process.argv[2] ?? "159b7a5224";
const started = Date.now();
const diagnostics = [];

try {
  const result = await downloadOfficialConfig({
    serverVersion,
    timeoutMs: 180_000,
    onDiagnostic: (event) => diagnostics.push(event),
  });
  const validated = validateDailyTaskConfig(result.config);
  console.log("RESULT", {
    serverVersion,
    resolvedVersion: result.version,
    source: result.source,
    url: result.url,
    tasks: validated.tasks.length,
    dailyRewards: validated.dailyRewards.length,
    weeklyRewards: validated.weeklyRewards.length,
    hangUpClaimInterval: validated.hangUpClaimInterval,
    elapsedMs: Date.now() - started,
    diagnostics,
  });
} catch (error) {
  console.log("FAILED", describeConfigError(error), error.code);
  process.exitCode = 1;
}
