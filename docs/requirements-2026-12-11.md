# 需求整改说明（2026-12-11）

对应审计报告：`docs/audit-2026-12-11.md`。以下按需求逐条说明落点、行为与验证方式。

## 需求 1：新账号添加、旧账号更新并继承定时任务

**改动**
- `src/utils/tokenIdentity.js`（新增）：`createTokenId()` 用 FNV-1a 对 Token 内容做指纹，同一凭据永远得到同一个 id；`isSameAccount()` 支持按 id / token / 角色+区服 判定同一账号。
- `src/stores/tokenStore.ts`：`addToken()` 改为 **upsert**——命中已有账号时就地更新（保留原 id 与 `createdAt`），不再 `push` 重复条目。
- `src/views/TokenImport/TokenImport.vue`：批量导入由"已存在就跳过"改为"已存在就更新 token 与元数据"，并在提示里区分新增/更新数量。
- `src/views/BatchDailyTasks.vue`：保存定时任务时记录 `tokenNames`（id→账号名）；执行时若发现账号 id 不存在但存在同名账号，自动回绑并写日志。

**效果**：重复导入同一账号不会产生第二条记录，账号 id 稳定，定时任务里记录的 id 继续有效；老任务（无 `tokenNames`）仍按原逻辑跳过并提示。

## 需求 2：推关与定时任务分时复用

**改动**
- `src/utils/runtimeCoordinator.js`（新增）：纯状态机，保存"下一个定时任务时刻"与"任务运行中"标记，提供 `canPush()` / `markTaskStart()` / `markTaskEnd()` / `markPushStart()` / `markPushEnd()`。
- `BatchDailyTasks.vue`：倒计时每次刷新都把启用任务的"下次执行时刻"写入协调器；队列开始/结束时打标记。
- `PushingLevels.vue`：每场战斗前 `waitForPushWindow()` —— 无任务时正常推；距任务 ≤5 分钟或任务执行中则暂停（**保持连接、不中断**），每 5 秒复查，任务结束自动续推。状态点提示"已暂停推关（临近定时任务）"。
- `DefaultLayout.vue`：对 `BatchDailyTasks` / `PushingLevels` 启用 `keep-alive`，切页时调度器与推关循环不销毁，实现"单页/tab 内两者并存"。

**注意**：调度器随批量日常页生命周期运行；首次进入该页后即使切到推关页也会继续（keep-alive）。全新刷新且未进入该页时不会触发定时任务。

## 需求 3：定时任务串行队列

**改动**
- `src/utils/batch/serialQueue.js`（新增）：单消费者 FIFO 队列，支持按键去重、取消等待项、`whenIdle()`、事件回调（enqueue/start/done/error/duplicate/cancel）。
- `BatchDailyTasks.vue`：10 秒轮询只负责"判断是否到点并入队"，执行统一走队列；A 未完成时 B 进入等待，日志写明"已排队等待「A」完成后执行（第 N 位）"。
- 手动"立即执行"同样入队；手动批量与定时任务互斥：定时任务遇到手动批次在跑时**等待**（最长 30 分钟）而不是丢弃；手动点击遇到定时任务在跑时明确提示。
- 修复去重键缺年月导致的漏跑：键改为 `taskId_YYYYMM_MMDD_HH_mm`。

## 需求 4：推关掉线 / 异常检测恢复

**改动**
- `src/utils/pushCircuit.js`（新增）：熔断器，五类触发——连续失败 30 场、累计 50 场未获胜、最近 20 场胜率 <5%、关卡连续 40 场未推进、连续 10 次拿不到战斗数据；命中即停止并写明原因。
- `PushingLevels.vue`
  - 战斗倒计时每 5 秒校验连接，断线立即暂停倒计时并重连（最多 3 次），失败则停止本账号并说明原因，不再空等整场。
  - 结算异常计入熔断（`recordError`），"没拿到战斗时长"单独计为 `recordNoBattleData`，不再伪装成"败"。
  - 启动前置校验：`role_getroleinfo` 必须返回关卡；缺失时明确报"未获取到推图数据（levelId 为空）"并停止，不再静默空推。
  - 删除了开始阶段用 `fight_level` 取 BOSS 名的错误调用（该命令是"结算主线关卡"，会真实结算一局并触发限流，是"0 胜 N 败"的重要来源）。
  - 结束日志增加胜率，便于判断是否该换阵容。

## 需求 5：全局日志中心

**改动**
- `src/utils/logCenterCore.js`（新增）：环形缓冲（默认 2000 条）+ 分类（push/daily/schedule）+ 级别过滤 + 账号过滤 + 文本导出。
- `src/stores/logCenter.js`（新增）：响应式副本（150ms 合并刷新）、IndexedDB 落盘（`globalLogCenter.v1`，最多 800 条）、启动时恢复。
- `src/components/Common/GlobalLogCenter.vue`（新增）：右下角悬浮入口 + 抽屉，支持"全部/推关/日常/定时"切换、级别/账号筛选、复制、清空、跟随最新。
- 三个来源统一写入：推关页 `addLog`、批量页 `addLog`（默认日常）、调度队列与 `executeScheduledTask`（定时）。
- 挂在 `DefaultLayout`，因此推关页与批量页都能看到同一份三类日志。

## 需求 6：连接重连健壮性

**改动**
- `PushingLevels.vue`：`ensureConnected(tokenId, { maxAttempts = 5, baseDelayMs = 1000, maxDelayMs = 15000, connectWaitMs = 8000 })`，指数退避 1s→2s→4s→8s→15s，并带 ±20% 抖动；等待连接从 3s 提升到 8s。重连次数在页面顶部可调（默认 5）。
- `src/utils/batch/connectionManager.js`：抽出模块级 `acquireConnectionSlot()`，推关页与批量页共用同一 `connectionQueue`，排队支持"停止"取消。
- `src/utils/connectionLifecycle.js`（新增）：引用计数，只有最后一个使用方释放时才真正关闭连接，避免两页互踢。

## 需求 7：定时任务分批执行

**改动**
- `src/utils/batch/batchGroups.js`（新增）：`planBatches()` / `chunkByPlan()` 计算每批范围与开始前延迟（组间延迟 + 每 N 个号的额外延迟）。
- `BatchDailyTasks.vue`
  - 新增「分批执行」按钮，与「开始执行」（一次性并行、受最大并发数限制）并存。
  - 设置面板新增：分批数量（默认 5）、组间延迟（默认 20s）、启用分批延迟、每 N 个号延迟（默认 5）、延迟秒数（默认 30s）。
  - 定时任务中的「日常任务」自动按分批设置推进（`startBatchInGroups("scheduled", ids)`），其余任务类型行为不变。
  - 分批等待可被"停止"立即打断。

## 验证

```bash
node --test test/*.test.js     # 187 项通过（新增 42 项）
pnpm run lint                  # 0 error / 0 warning
npx prettier --check ...       # 全部通过
npx vite build                 # 成功
```

新增测试文件：
`serialQueue`、`pushCircuit`、`runtimeCoordinator`、`logCenterCore`、`batchGroups`、`tokenIdentity`、`connectionLifecycle`，
以及 `batchDailyRun`（批量/分批入口，已同步更新到新实现）。

## 已知限制

- 「同时跑推关和定时」要求先进入过批量日常页（调度器随该页 keep-alive 存活）；全新刷新后直接停在推关页不会触发定时任务。
- 分时复用的暂停是**按时间窗全局生效**：即使某个定时任务只针对部分账号，临近时也会暂停所有推关账号。
- 熔断阈值目前是代码内默认值，未在 UI 暴露；如需现场调节可加到设置面板。
