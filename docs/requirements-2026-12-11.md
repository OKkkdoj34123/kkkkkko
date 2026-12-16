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

## 第二轮优化（同日，针对运行期缺陷）

| # | 问题 | 改法 | 落点 |
| --- | --- | --- | --- |
| 1 | "每 N 个号延迟"与批次边界绑定，`batchSize` 与 N 不整除时永不触发（10/批 + 每 4 个 = 完全失效） | 改为按**累计完成数**滚动判定：`shouldPauseAfter(done, cfg)` + `batchDelayMs(cfg)`，在 `runDailyForToken` 完成后插入等待 | `src/utils/batch/batchGroups.js`、`BatchDailyTasks.vue` |
| 2 | 推关/批量各自用自己的阈值比对同一计数器，配额大的一方可把另一方饿死，总连接数也可能超任一上限 | 引入**连接预算**：`globalMax`（默认 6）+ `quotas{push,batch}`，超限时分别提示"配额满/全局满" | `connectionManager.js`（`configureConnectionBudget` / `getConnectionBudget` / `acquireConnectionSlot({owner})`） |
| 3 | 定时任务排队等待手动批量时就被标记为"运行中"，推关被冻结最多 30 分钟 | 队列 `start` 只记 `markTaskWaiting`（不阻塞），真正进入执行体才 `markTaskStart` | `runtimeCoordinator.js`、`BatchDailyTasks.vue` |
| 4 | 任意定时任务进入窗口就暂停**全部**推关账号 | 窗口携带 `tokenIds`，`canPush(tokenId)` 只拦被点名的账号；空列表视为全账号任务 | `runtimeCoordinator.js`（`setScheduledScopes`）、`PushingLevels.vue` |
| 5 | 暂停只发生在开新场前，可能超窗一整场 | 用 `battleTime` 预估：`预计结束 > 剩余窗口` 就不开新场，返回 `deferred`（不计入熔断） | `PushingLevels.vue` |
| 6 | 调度器在批量页内，刷新后没进该页则定时任务不触发、窗口也拿不到 | 抽出 `useSchedulerHost`：布局级 10s 轮询 + 统一发布窗口；无执行器时记 `pendingDue`（15 分钟内补跑） | `src/composables/useSchedulerHost.js`、`DefaultLayout.vue` |
| 7 | 多标签页各跑一份推关，互相抢连接 | `crossTabLead` 租约锁（localStorage 心跳 + TTL），推关启动前抢锁，最后一个账号结束释放 | `src/utils/crossTabLead.js`、`PushingLevels.vue` |

附带调整：
- 批量页"最大重试(999999)"改为"连败上限"（默认 30），真正接到熔断器；
- 连接日志从"队列 x/maxActive"改为"连接 total/globalMax（批量配额 used/quota）"；
- 批量设置新增"全局连接上限"，避免两页叠加。

### 预期效果

- 分批延迟在任意 `batchSize / N` 组合下都精确生效；
- 总连接数有硬上限，两个页面不再互相饿死或叠加超限；
- 定时任务排队期间推关照常进行，不再出现"等 30 分钟也暂停"；
- 单账号任务不再冻结全体推关，推关有效时长提升；
- 超窗从"一整场战斗"降到 0；
- 刷新后直接停在推关页也能触发定时任务；无批量页时明确告警并补跑；
- 多标签页只有一个在推关。

### 验证

`node --test test/*.test.js` → **194 项通过**（新增 crossTabLead 4 项、协调器账号级窗口/等待态 3 项、分批滚动判定改写 3 项）；
`eslint src test --max-warnings 0`、`prettier --check`、默认与 `--base=/kkkkkko/` 两种 `vite build` 均通过。

## 第三轮：分时复用两处缺口补齐

### 缺口 1：非「日常任务」类型的定时任务不暂停推关

- **原因**：`markTaskStart` 只写在 `runBatchSession`（日常任务的分批执行）里。开箱、钓鱼、爬塔、竞技场等任务走的是
  `getScheduledTask(taskName)` 分支，从不通知协调器"我开始占用这些账号了"，于是推关继续在同一账号上跑，两条链路共用一条 WebSocket。
- **修改位置**：`src/views/BatchDailyTasks.vue` 的 `executeScheduledTask()` 非日常分支，调用前补
  `runtimeCoordinator.markTaskStart(task.name, scheduledTokenIds)`；
  `src/utils/runtimeCoordinator.js` 的 `markTaskStart(name, tokenIds)` 记录账号范围，
  `canPush(tokenId)` 在执行期也按范围判定（空范围=全员任务）。
- **效果**：任何类型的定时任务执行期间，只有被点名的账号暂停推关，其余账号不受影响。

### 缺口 2：推关状态只在内存，刷新后不会自动续推

- **原因**：`runningStates` 是组件内存对象；任务期间刷新页面，会话丢失，任务结束后没有任何"待恢复"信息。
- **修改位置**：
  - 新增 `src/utils/pushSessionStore.js`：会话快照（账号列表 + 参数）与参数单独落盘，TTL 30 分钟；
  - `PushingLevels.vue`：开始/结束推关时 `persistPushSession()`，清空选择时 `clearPushSession()`；
    挂载时读回参数并用 `loadPushSession()` 恢复未结束会话（逐个延迟 2s 启动，记一条"自动恢复"日志）。
- **附带修复**：`startOne` 在建连之前先 `waitForPushWindow()`。否则自动恢复（或手动点在任务执行中）会
  新建 WebSocket，把定时任务正在用的 socket 替换掉，导致任务侧在途请求失败。
- **效果**：刷新后（30 分钟内）自动续推；若此时任务在跑，会先等任务结束再建连，不会互相踩连接。

### 验证

新增 7 项单测（协调器执行期范围 2、会话快照 5），全量 **201 项通过**；
ESLint 0/0、Prettier 通过、默认与子路径两种构建成功。

## 第四轮：任务级分批延迟（三态）+ 联动开关

### 任务级分批延迟

- 数据结构：任务对象新增 `batchDelay`：`null`（跟随全局）/ `{ mode: "on", every, seconds }` / `{ mode: "off" }`。
- 合并函数：`resolveBatchConfig(globalSettings, override)`（`src/utils/batch/batchGroups.js`），
  三态语义为「跟随全局 / 用任务值 / 该任务不延迟」，非法值回落到全局。
- 执行链路：`startBatchInGroups(source, tokenIds, batchOverride)` → `chunkByPlan(tokens, resolveBatchConfig(...))`；
  `executeScheduledTask` 传 `task.batchDelay`，手动执行不传（沿用全局）。
- UI：任务弹窗在「选择任务」下方新增「分批延迟设置」——三态单选（跟随全局/自定义/关闭延迟），
  自定义时显示「每N个号延迟」「延迟秒数」；跟随全局时提示当前全局值。编辑任务自动回填。
- 兼容：老任务无该字段 → `null` → 行为不变；导出导入 JSON 自带新字段。

### 联动开关

- `runtimeCoordinator` 新增 `linkedEnabled` 与 `setLinkedEnabled()`；关闭时 `canPush()` 恒为允许，
  但仍记录 `taskRunning` 供界面展示。
- 批量设置新增「推关联动」：定时任务时暂停推关（默认开）+ 提前量（默认 5 分钟）；
  `applyPushLinkSettings()` 在读取/保存设置时同步到协调器。

### 验证

单测 201 → **207 项通过**（新增 `resolveBatchConfig` 5 项、联动开关 1 项）；
ESLint 0/0、Prettier 通过、默认与子路径两种构建成功。

## 第五轮：统一作战台（状态条 + 全局面板 + 运行态外置）

### 目标与取舍

把"主线推关"和"定时任务"放进同一个界面观察与轻操作，**不合并两个 7k 行 SFC**
（合并需要拆分 state、双份定时器、keep-alive 失效，回归风险过高）。做法是把运行态外置 + 面板化。

### 新增

- `src/utils/runtimeStateCore.js`：运行态合并（`mergePushState` / `mergeBatchState`）、
  账号状态计数、**命令总线**（按 push/batch 分通道，容量上限 50）。
- `src/stores/runtimeState.js`：响应式包装 + `reportPushState` / `reportBatchState` /
  `sendRuntimeCommand` / `takeRuntimeCommands`。
- `src/components/Common/RuntimeStatusBar.vue`：布局顶部状态条——推关 x 个 / 暂停 y（含原因）、
  定时执行中或下一任务倒计时、队列长度、打开作战台。
- `src/components/Common/BattleConsolePanel.vue`：右侧抽屉作战台——四宫格汇总、推关账号表
  （停止单号/全部）、定时任务表（立即执行/停止批量/下次执行倒计时）、排队列表、统一日志
  （全部/推关/日常/定时）。

### 改造

- `DefaultLayout.vue`：状态条置于 `.main` 顶部；作战台挂布局级。
- `PushingLevels.vue`：1s tick 内 `publishPushRuntime()` + `handlePushCommands()`
  （支持 `stopAll` / `stopToken`）。
- `BatchDailyTasks.vue`：倒计时循环内 `publishBatchRuntime()` + `handleBatchCommands()`
  （支持 `runTask` / `stopBatch`）。
- `useSchedulerHost.js`：每 10s 也发布任务列表，保证**没打开批量页**时状态条与作战台仍能列出任务。

### 保留的行为（回归基线）

- 定时调度仍在布局层 10s 轮询，执行器仍由批量页注册（未改动）。
- 推关暂停/恢复、连接预算、引用计数、日志中心、会话快照逻辑均未改。
- 作战台只发指令，不直接操作连接或战斗循环；页面未挂载时指令会等待被消费。

### 验证

- 新增 7 项单测（`runtimeStateCore`），全量 **214 项通过**。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功、dev server 编译四个新文件均 200。

## 第六轮：作战台独立路由页

### 需求与预期输出

把作战台从"布局级抽屉"改为**左侧菜单可进入的独立页面**：可收藏、可刷新、整屏使用；
状态条保留但改为跳转；空数据时给出明确引导而不是空白页。

### 实现

- 抽取共用视图 `src/components/Console/BattleConsoleContent.vue`（原抽屉内容，去掉抽屉壳）：
  四宫格 + 连接占用、推关账号表、定时任务表、排队列表、统一日志四分类。
- 新增页面 `src/views/BattleConsole.vue`：页头（更新时间 + 跳转按钮）、空态引导、
  资源占用（`getConnectionBudget()`）、正文内容组件；`defineOptions({name:"BattleConsole"})`。
- 路由：由 `unplugin-vue-router` 依据 `src/views/BattleConsole.vue` 自动生成
  `/BattleConsole`，随既有 `generatedRoutes` 挂到 `/admin` 下 → `/admin/BattleConsole`；
  `src/typed-router.d.ts` 已包含该路由，无需手写 router。
- 菜单：`DefaultLayout.vue` 在「主线推关」后新增「作战台」（`Speedometer` 图标）。
- 状态条：`RuntimeStatusBar` 的「作战台」按钮改为 `router.push('/admin/BattleConsole')`，
  不再打开抽屉；原 `BattleConsolePanel.vue` 删除，避免双实现。

### 异常与空态处理

- 两个页面都没打开过（`updatedAt === 0`）时显示引导卡片：一键打开主线推关/批量日常，
  并说明"打开后切回来即可看到数据，任务不会中断"。
- 没有任何推关账号 / 没有配置定时任务时，各自面板显示占位文案。
- 日志为空时显示占位；分类切换不影响全局日志缓冲。
- 页面卸载清理 1s 定时器（预算与倒计时刷新），不会泄漏。

### 保留行为

- 状态条、运行态上报、命令总线、调度宿主、推关/批量逻辑均未改动语义；
  唯一变化是抽屉入口变为页面入口，命令仍由页面消费。
- 菜单新增项不影响既有路由与权限（沿用 `requiresToken` 的父级守卫）。

### 验证

- 单测 **214 项通过**（本轮无逻辑新增，回归为主）。
- ESLint 0/0、Prettier 通过。
- 默认与 `--base=/kkkkkko/` 两种构建成功；`typed-router.d.ts` 已生成 `/BattleConsole`。
- dev server 编译 `BattleConsole.vue`、`BattleConsoleContent.vue`、状态条、布局均 200。

## 第七轮：已知缺陷修复（B1–B8）

| 编号 | 原因 | 修改 | 位置 |
| --- | --- | --- | --- |
| B1 | 定时任务用 `HH:mm` 全等匹配，后台节流/休眠跨过整分钟即永久漏跑 | 改为「计划时刻 + 5 分钟窗 + 按计划分钟去重」，跨零点回看前一天；cron 回溯 5 分钟找命中分钟 | 新增 `src/utils/scheduleDue.js`；`useSchedulerHost.js` |
| B2 | 只有推关有跨标签锁，两个标签可同时跑批量 | 新增 `batchLeaderLock`；批量会话开始抢锁、结束释放；非日常定时任务若发现别的标签页在跑批量则跳过 | `crossTabLead.js`、`BatchDailyTasks.vue` |
| B3 | 任务可重名、名称不去空格、`refreshInterval=0`、账号名可空 | 保存时 trim + 重名校验；设置保存统一 clamp（并发数/分批/提前量/刷新间隔）；账号名为空回退为 id | `BatchDailyTasks.vue`、`tokenStore.ts` |
| B4 | `localStorage` 写入失败与 JSON 损坏被静默吞掉 | 新增 `safeStorage`（读/写/解析失败回调），任务与设置损坏时备份原文并提示 | 新增 `src/utils/safeStorage.js`；两处加载/保存 |
| B5 | 删除定时任务无确认 | 加确认对话框（`useDialog`），确认后才删除 | `BatchDailyTasks.vue` |
| B6 | 定时任务"提前返回"被队列当成功；单个账号异常会中断整批 | 执行体返回 `{status: skipped/failed/done}`，队列分别记 skipped/error；并发改用 `allSettled` | `serialQueue.js`、`BatchDailyTasks.vue` |
| B7 | 推关会话 30 分钟静默过期 | 过期时写一条明确日志（最后记录时间 + 需手动开始） | `pushSessionStore.js`（`readPushSessionRaw`）、`PushingLevels.vue` |
| B8 | 熔断后界面看起来像掉线 | 新增 `stoppedReason`，账号 tag 变红显示"已停止"（title 为原因），作战台顶部展示整体原因 | `runtimeStateCore.js`、`PushingLevels.vue`、`BattleConsoleContent.vue` |

### 边界验证

- 到点窗口：准点、窗口内、超窗、跨零点、禁用、非法时间、cron 回溯（`scheduleDue.test.js` 8 例）。
- 队列：skipped 不计 done、failed 记 error（`serialQueue.test.js`）。
- 存储：读写失败、解析损坏、损坏备份、handler 抛错不影响调用方（`safeStorage.test.js` 6 例）。
- 跨页锁：他人持有/过期抢占/自持不算他人（`crossTabLead.test.js` 5 例）。

全量单测 **230 项通过**；ESLint 0/0；Prettier 通过；默认与子路径构建成功。

## 第八轮：修复「未获取到推图数据」与作战台 404

### 问题 1：主线推关 `levelId 为空`

- **根因**：`role_getroleinfo` 的真实响应是 `{ role: { levelId, bossName, ... } }`（`src/utils/batch/tasksDungeon.js:312` 就是按 `roleInfo.role.levelId` 读取的），
  而推关页前置校验只查了 `levelId / body.levelId / currLevel`，三层全落空 → 一律判定"无推图数据"并停止。
- **修复**：
  - 新增 `src/utils/pushLevel.js`：`extractLevel / extractBossName / extractNextLevel`，集中维护候选路径
    （`role.levelId` → `role.currLevel` → `levelId` → `currLevel` → `role.level` 兜底），并兼容 `{body:{...}}` 与已拆包对象。
  - `PushingLevels.vue` 前置校验改用 `extractLevel`；仍为空时用 `fight_calcleveltime` 兜底再取一次；
    取不到才停止（保留原有保护）。
  - 战斗中等级同步、结算后下一关同步同样改用工具，避免"前 3 场正常、结算后关卡不前进"。
  - 优先级刻意把 `levelId` 放最前：`role.level` 可能是角色等级，不能当主线关卡。

### 问题 2：作战台 `/admin/BattleConsole` 404

- **根因**：`BattleConsole.vue` 放在 `src/views`，`unplugin-vue-router` 生成的自动路由是**绝对路径** `/BattleConsole`；
  它被 `...generatedRoutes` 同时展开到 `/admin` children 与顶层，绝对路径不会继承 `/admin` 前缀，
  因此 `/admin/BattleConsole` 这条从未存在（页面显示的是应用自己的 404）。
- **修复**：
  - 页面移到 `src/components/Console/BattleConsolePage.vue`（不在自动路由扫描目录）。
  - `router/index.js` 显式注册 `{ path: "battle-console", name: "BattleConsole" }`（相对路径 → `/admin/battle-console`）。
  - 旧地址 `/admin/BattleConsole` 与 `/BattleConsole` 均 302 到新地址。
  - 菜单与状态条入口改为 `/admin/battle-console`；`typed-router.d.ts` 已不再包含自动路由项。

### 验证

- 单测 **230 → 237 项通过**（新增 `pushLevel` 7 项：role 层级、扁平结构、字符串数字、缺失、优先级、BOSS、下一关）。
- `typed-router.d.ts` 中 `BattleConsole` 自动路由项为 0；产物含 `BattleConsolePage` 分包与 `battle-console` 路由串。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功。

## 第八轮：修复「未获取到推图数据」与作战台 404

### 问题 1：主线推关 `levelId 为空`

- **根因**：`role_getroleinfo` 的真实响应是 `{ role: { levelId, bossName, ... } }`（`src/utils/batch/tasksDungeon.js:312` 就是按 `roleInfo.role.levelId` 读取的），
  而推关页前置校验只查了 `levelId / body.levelId / currLevel`，三层全落空 → 一律判定"无推图数据"并停止。
- **修复**：
  - 新增 `src/utils/pushLevel.js`：`extractLevel / extractBossName / extractNextLevel`，集中维护候选路径
    （`role.levelId` → `role.currLevel` → `levelId` → `currLevel` → `role.level` 兜底），并兼容 `{body:{...}}` 与已拆包对象。
  - `PushingLevels.vue` 前置校验改用 `extractLevel`；仍为空时用 `fight_calcleveltime` 兜底再取一次；
    取不到才停止（保留原有保护）。
  - 战斗中等级同步、结算后下一关同步同样改用工具，避免"前 3 场正常、结算后关卡不前进"。
  - 优先级刻意把 `levelId` 放最前：`role.level` 可能是角色等级，不能当主线关卡。

### 问题 2：作战台 `/admin/BattleConsole` 404

- **根因**：`BattleConsole.vue` 放在 `src/views`，`unplugin-vue-router` 生成的自动路由是**绝对路径** `/BattleConsole`；
  它被 `...generatedRoutes` 同时展开到 `/admin` children 与顶层，绝对路径不会继承 `/admin` 前缀，
  因此 `/admin/BattleConsole` 这条从未存在（页面显示的是应用自己的 404）。
- **修复**：
  - 页面移到 `src/components/Console/BattleConsolePage.vue`（不在自动路由扫描目录）。
  - `router/index.js` 显式注册 `{ path: "battle-console", name: "BattleConsole" }`（相对路径 → `/admin/battle-console`）。
  - 旧地址 `/admin/BattleConsole` 与 `/BattleConsole` 均 302 到新地址。
  - 菜单与状态条入口改为 `/admin/battle-console`；`typed-router.d.ts` 已不再包含自动路由项。

### 验证

- 单测 **230 → 237 项通过**（新增 `pushLevel` 7 项：role 层级、扁平结构、字符串数字、缺失、优先级、BOSS、下一关）。
- `typed-router.d.ts` 中 `BattleConsole` 自动路由项为 0；产物含 `BattleConsolePage` 分包与 `battle-console` 路由串。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功。

## 第九轮：连接占用语义、展示修复、日志上限、可读性、卡 0 秒

### 1）连接占用 6/6 的含义与"卡住"原因

- **指标定义**：`getConnectionBudget()` 的 `total/globalMax`，即"推关 + 日常"当前占用的
  WebSocket 数 / 全局上限（默认 6，可在设置里改）。
- **为什么一直 6/6**：不是显示写死，而是**容量真的被占满**——推关「同时推关」被设成 6，
  等于把全局 6 个槽位全占；其余 4 个账号只能排队（日志 `推关配额已满（6/6）`）。
  旧实现在"超出配额"时一律等待，配额=全局上限时对方永远拿不到槽位，看起来像卡死。
- **修改**：配额改为"保底份额"，对方 5 秒内无需求时可借用剩余全局槽位；
  `getConnectionBudget()` 增加 `waiters/connect`，"连接占用"改为
  `总数/上限 + 推关 x/配额 · 日常 y/配额 · 握手 a/b`，不再只给一个 6/6。

### 2）界面显示问题

- 现象：状态条出现「定时任务定时任务1 还有 270 秒」与「下一任务 … 4m28s 后」两套倒计时；
  历史版本把任务名前缀重复拼接。复现：配置任一启用任务并停留在推关/批量页。
- 修改：状态条与批量页统一 `mm:ss` 格式；任务名不再拼「定时任务」前缀；
  状态条改为 `推关 N · 暂停 M · 排队 K | 下一任务 名称 · 04:28`，
  暂停原因移入 title，避免与倒计时重复。

### 3）每账号 2000 条日志上限

- 实现：`logCenterCore` 增加 `perTokenCapacity`（默认 2000）与 `perToken` 桶，
  单账号超出按 FIFO 覆盖；全局视图被裁剪时同步从账号桶移除，避免"看不见仍占内存"。
- `query({tokenId})` 直接读账号桶，最多可取 2000 条。
- 界面上日志中心标题旁显示 `单账号 x/2000`，作战台日志区注明策略。
- 开销评估：单条约 150–200B，10 账号 ≈ 3–4MB 内存，纯前端对象，无磁盘 IO；
  落盘仍只保留全局最近 500 条（IndexedDB），不会撑爆配额。

### 4）可读性优化

- 概览拆成"推关/暂停/等待连接/日常执行中/连接占用（含拆分）"；
- 账号行按阶段排序（战斗 → 连接 → 等窗口 → 排队 → 停止），标签显示
  「战斗中 25s / 连接中 / 重连中 / 排队中 / 等定时任务 / 已停止」；
- 关卡缺失显示"关卡 --"而不是 `Lv.0`；日志区加容量说明。

### 5）"战斗剩余 0 秒"与"未连接"

- 根因一：卡片把"未开始战斗"直接渲染成 `战斗剩余 0s`（此时在排队/连网/等定时任务）。
- 根因二：推关与日常同时建连，6 条 WebSocket 并发握手触发服务器限流，
  日志表现为「第 N 次连接超时（8000ms 内未就绪）」→ 最终 `WebSocket 未连接`。
- 修改：引入 `phase` 状态机（排队/连接/重连/等窗口/战斗/停止），卡片按阶段显示，
  进度条仅战斗中展示；新增**握手闸门**（同时最多 2 条在握手，推关与日常共用），
  连接失败时写入 `stoppedReason` 并结束该账号，避免"进行中 + 未连接"并存。

## 第九轮：连接占用语义、展示修复、日志上限、可读性、卡 0 秒

### 1）连接占用 6/6 的含义与"卡住"原因

- **指标定义**：`getConnectionBudget()` 的 `total/globalMax`，即"推关 + 日常"当前占用的
  WebSocket 数 / 全局上限（默认 6，可在设置里改）。
- **为什么一直 6/6**：不是显示写死，而是**容量真的被占满**——推关「同时推关」被设成 6，
  等于把全局 6 个槽位全占；其余 4 个账号只能排队（日志 `推关配额已满（6/6）`）。
  旧实现在"超出配额"时一律等待，配额=全局上限时对方永远拿不到槽位，看起来像卡死。
- **修改**：配额改为"保底份额"，对方 5 秒内无需求时可借用剩余全局槽位；
  `getConnectionBudget()` 增加 `waiters/connect`，"连接占用"改为
  `总数/上限 + 推关 x/配额 · 日常 y/配额 · 握手 a/b`，不再只给一个 6/6。

### 2）界面显示问题

- 现象：状态条出现「定时任务定时任务1 还有 270 秒」与「下一任务 … 4m28s 后」两套倒计时；
  历史版本把任务名前缀重复拼接。复现：配置任一启用任务并停留在推关/批量页。
- 修改：状态条与批量页统一 `mm:ss` 格式；任务名不再拼「定时任务」前缀；
  状态条改为 `推关 N · 暂停 M · 排队 K | 下一任务 名称 · 04:28`，
  暂停原因移入 title，避免与倒计时重复。

### 3）每账号 2000 条日志上限

- 实现：`logCenterCore` 增加 `perTokenCapacity`（默认 2000）与 `perToken` 桶，
  单账号超出按 FIFO 覆盖；全局视图被裁剪时同步从账号桶移除，避免"看不见仍占内存"。
- `query({tokenId})` 直接读账号桶，最多可取 2000 条。
- 界面上日志中心标题旁显示 `单账号 x/2000`，作战台日志区注明策略。
- 开销评估：单条约 150–200B，10 账号 ≈ 3–4MB 内存，纯前端对象，无磁盘 IO；
  落盘仍只保留全局最近 500 条（IndexedDB），不会撑爆配额。

### 4）可读性优化

- 概览拆成"推关/暂停/等待连接/日常执行中/连接占用（含拆分）"；
- 账号行按阶段排序（战斗 → 连接 → 等窗口 → 排队 → 停止），标签显示
  「战斗中 25s / 连接中 / 重连中 / 排队中 / 等定时任务 / 已停止」；
- 关卡缺失显示"关卡 --"而不是 `Lv.0`；日志区加容量说明。

### 5）"战斗剩余 0 秒"与"未连接"

- 根因一：卡片把"未开始战斗"直接渲染成 `战斗剩余 0s`（此时在排队/连网/等定时任务）。
- 根因二：推关与日常同时建连，6 条 WebSocket 并发握手触发服务器限流，
  日志表现为「第 N 次连接超时（8000ms 内未就绪）」→ 最终 `WebSocket 未连接`。
- 修改：引入 `phase` 状态机（排队/连接/重连/等窗口/战斗/停止），卡片按阶段显示，
  进度条仅战斗中展示；新增**握手闸门**（同时最多 2 条在握手，推关与日常共用），
  连接失败时写入 `stoppedReason` 并结束该账号，避免"进行中 + 未连接"并存。

### 验证

- 单测 **237 → 243 项通过**（新增：每账号 FIFO 4 项、预算借用 1 项、握手闸门 1 项）。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功。

## 第十轮：50 账号轮转与定时任务整合

### 需求覆盖

| 编号 | 需求 | 实现 | 位置 |
| --- | --- | --- | --- |
| P0-1 | 任务到点推关让出槽位 | 战斗循环每轮检查 `used.push > pushSlotCap()` → `yieldForRotation()`：等当前场次结算后关闭连接、归还槽位；`finally` 归还后再拉起下一个 | `PushingLevels.vue`（`pushSlotCap` / `yieldForRotation` / finally 顺序） |
| P0-2 | 任务声明槽位需求 | `markTaskStart(name, tokenIds, {slotDemand})`；每批结束后 `updateTaskSlotDemand(剩余)` 收缩，让推关可用空闲槽 | `runtimeCoordinator.js`、`BatchDailyTasks.vue` |
| P0-3 | 推关轮转 | 新增账号级调度器（老化选号）；按场次/按时长分片；让出后冷却再排队；`startSelected` 只拉起额度内账号，其余排队 | `utils/accountScheduler.js`、`PushingLevels.vue` |
| P1-1 | 账号级调度（统一） | `pushScheduler` 统一管理"谁先跑、谁等待、等多久"；批量侧仍由连接预算 + 串行队列负责（见下方"未统一"说明） | `accountScheduler.js` |
| P1-2 | 任务时间片 | 分批任务每批结束后收缩 `slotDemand`，推关可在任务进行中使用空闲槽 | `BatchDailyTasks.vue` |
| P1-3 | 槽位租约 + 看门狗 | 每次 acquire 生成租约，`touchConnectionSlot` 续期，60s 未续期由 15s 轮询的看门狗回收并记 `leaked`；`used` 改为由租约推导，使释放幂等 | `connectionManager.js` |
| P2-1 | 交接成本控制 | 交接节流：每 1.5s 最多拉起一个账号；握手闸门 2；`reconnectAttempts` 退避保持 | `PushingLevels.vue`（`lastLaunchAt`） |
| P2-2 | 可观测性 | 作战台展示轮转模式、让出次数、每号等待时长与累计轮次；账号行按阶段排序 | `BattleConsoleContent.vue`、`runtimeStateCore.js` |
| P3-1 | 配置与文档 | 推关页"轮转"弹出层（关闭/按场次/按时长 + 数值），随 `pushSettings` 持久化；本文档说明 | `PushingLevels.vue` |

### 行为核对

- 默认 `rotationMode = off`：`startSelected` 走旧路径、`launchQueued` 直接返回，行为与上一版完全一致。
- 开启轮转后：50 个账号只有"额度内"的账号在跑，其余显示"准备中/等下一轮"，每片结束自动让位。
- 任务窗口：先让当前战斗结算（不丢结算），再按 `slotDemand` 预留，任务结束 5s 内推关恢复（泵每 5s 一次）。
- 槽位守恒：全部停止后 `getConnectionBudget().total` 必为 0；重复释放不会误伤他人槽位（单测覆盖）。

### 仍需确认的假设

1. **服务器对重连频率的容忍度未知**：轮转必然增加握手次数，若被限流需把每片调大（≥10 场）或降低并发。
2. **"保持连接但切换活跃会话"未验证**：若游戏协议允许闲置连接，可省掉重连开销，需抓包确认。
3. **批量侧未接入 `accountScheduler`**：批次内部的账号顺序仍按选择顺序，没有做老化排序（对日常任务影响较小，因为每号只跑一次）。
4. **`slotDemand` 以 `maxActive` 近似**：实际瞬时占用可能小于该值，属保守估计。

### 验证

- 单测 **243 → 254 项通过**（新增账号调度器 7 项、槽位租约 2 项、任务槽位声明 2 项）。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功。

## 第十一轮：修复"主线推关整页空白"

### 现象与根因

- 现象：`/admin/PushingLevels` 整页空白，只有顶部菜单与状态条（`推关 0`、`连接 0/6`），无法开始推关。
- 根因：本轮新增的 `ROTATION_MODE`、`getConnectionBudget`、`touchConnectionSlot` **使用但未导入**。
  其中 `ROTATION_MODE` 在 setup 顶层被执行（`ref(ROTATION_MODE.OFF)`），
  抛 `ReferenceError` → 组件未创建 → 整页空白；keep-alive 缓存了失败实例，再次进入仍是空白。
- 为何没被拦住：项目启用 `unplugin-auto-import`，基础 ESLint 的 `no-undef` 是关闭的；构建期也不会报未定义全局。

### 修复

- `PushingLevels.vue` 补齐导入：`accountScheduler` 三个符号、`connectionManager` 的
  `getConnectionBudget` / `touchConnectionSlot`、`connectionLifecycle` 的 `releaseConnectionToken`。
- 新增防回归测试 `test/importGuard.test.js`：扫描 5 个核心文件的 `<script setup>`，
  比对 `src/utils`、`src/stores`、`src/composables` 的具名导出，发现"用了但没导入"直接失败。

### 验证

- 单测 **254 → 260 项通过**（新增 importGuard 6 项，其中一项会在导入缺失时给出具体符号名）。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功。

## 第十一轮：修复"主线推关整页空白"

### 现象与根因

- 现象：`/admin/PushingLevels` 整页空白，只有顶部菜单与状态条（`推关 0`、`连接 0/6`），无法开始推关。
- 根因：本轮新增的 `ROTATION_MODE`、`getConnectionBudget`、`touchConnectionSlot` **使用但未导入**。
  其中 `ROTATION_MODE` 在 setup 顶层被执行（`ref(ROTATION_MODE.OFF)`），
  抛 `ReferenceError` → 组件未创建 → 整页空白；keep-alive 缓存了失败实例，再次进入仍是空白。
- 为何没被拦住：项目启用 `unplugin-auto-import`，基础 ESLint 的 `no-undef` 是关闭的；构建期也不会报未定义全局。

### 修复

- `PushingLevels.vue` 补齐导入：`accountScheduler` 三个符号、`connectionManager` 的
  `getConnectionBudget` / `touchConnectionSlot`、`connectionLifecycle` 的 `releaseConnectionToken`。
- 新增防回归测试 `test/importGuard.test.js`：扫描 5 个核心文件的 `<script setup>`，
  比对 `src/utils`、`src/stores`、`src/composables` 的具名导出，发现"用了但没导入"直接失败。

### 验证

- 单测 **254 → 260 项通过**（新增 importGuard 6 项，其中一项会在导入缺失时给出具体符号名）。
- ESLint 0/0、Prettier 通过、默认与子路径构建成功。

## 第十二轮：补齐三处"用了但没定义"

| 位置 | 问题 | 修法 |
| --- | --- | --- |
| `src/views/TokenImport/TokenImport.vue:1126` | "重新导入"确认框里直接给 `importForm` 赋值，但该对象实际定义在子组件 `ManualTokenForm.vue` 里，父组件根本没有它 → 点确定抛 ReferenceError | 父组件改为维护 `manualPrefill` 并通过 `:prefill` 传入；子组件新增 `prefill` prop + watch，仅在字段为空时回填名称/区服/WS 地址（Token 字符串仍需用户粘贴） |
| `src/components/cards/GoldRankListPageCard.vue` | `finally` 里恢复 `originalHeight/originalOverflow`，但两个变量从未声明（注释写了"保存原始样式"却没代码） | 在 `try` **之前**声明并保存原样式（放在 try 内会因块级作用域在 finally 不可见） |
| `src/components/cards/TopClubListPageCard.vue` | 同上 | 同上 |

### 工具

- 新增 `scripts/check-undef.mjs` + `pnpm run lint:undef`：对长期维护的文件单独开启 `no-undef`，
  绕开 unplugin-auto-import 的噪音；已验证故意插入未定义符号会返回 1。
- `test/importGuard.test.js` 继续覆盖"工具函数用了没导入"这一类问题。

### 验证

- `pnpm run lint:undef` 通过；`eslint src test scripts` 0/0；单测 **260 项通过**；双 base 构建成功。

## 第十三轮：连接占用恒为 0、并发超限与数值跳动

### 根因链（一处缺陷引发三处现象）

1. **推关申请槽位时没传 `tokenId`**：`acquireConnectionSlot({ owner: "push" })`，
   但释放时传了 `tokenId`。租约只能按 owner 推导占用，无法按账号定位。
2. **租约 TTL 只有 60s**：这类关卡单场 3–6 分钟，租约在战斗中途被看门狗判定"超时"回收，
   `used` 归零 → 状态条显示 `连接 0/6`（连接其实还在）。
3. **归零后并发闸门失效**：新账号以为有空位，继续建连；`同时推关=10` 时实际连接数
   超过全局 6 → 服务器限流 → 大量 `8000ms 内未就绪`。
4. **重连必然重开战斗**：断线后只能重新 `fight_startlevel`，倒计时回到满值，
   于是出现 `剩余 12s → 3m30s`、场次/关卡来回跳、`当前关卡 --`。

### 修复

- `acquireConnectionSlot` 补 `tokenId`，与 `release`/`touch` 对齐。
- 租约 TTL 60s → **300s**（覆盖 6 分钟长战斗）；推关倒计时循环**每 10 秒续租**一次。
- 释放改为"按账号定向 + 幂等"：未知账号释放不产生副作用（单测覆盖）。

### 配置层建议（未改代码）

- `同时推关` 应 ≤ `全局连接上限 - 1`（当前 6 → 建议 4–5），否则必然互相抢连接。
- 长战斗场景下"提前量"应 ≥ 单场时长，否则暂停指令来不及生效。

## 第十三轮：连接占用恒为 0、并发超限与数值跳动

### 根因链（一处缺陷引发三处现象）

1. **推关申请槽位时没传 `tokenId`**：`acquireConnectionSlot({ owner: "push" })`，
   但释放时传了 `tokenId`。租约只能按 owner 推导占用，无法按账号定位。
2. **租约 TTL 只有 60s**：这类关卡单场 3–6 分钟，租约在战斗中途被看门狗判定"超时"回收，
   `used` 归零 → 状态条显示 `连接 0/6`（连接其实还在）。
3. **归零后并发闸门失效**：新账号以为有空位，继续建连；`同时推关=10` 时实际连接数
   超过全局 6 → 服务器限流 → 大量 `8000ms 内未就绪`。
4. **重连必然重开战斗**：断线后只能重新 `fight_startlevel`，倒计时回到满值，
   于是出现 `剩余 12s → 3m30s`、场次/关卡来回跳、`当前关卡 --`。

### 修复

- `acquireConnectionSlot` 补 `tokenId`，与 `release`/`touch` 对齐。
- 租约 TTL 60s → **300s**（覆盖 6 分钟长战斗）；推关倒计时循环**每 10 秒续租**一次。
- 释放改为"按账号定向 + 幂等"：未知账号释放不产生副作用（单测覆盖）。

### 配置层建议（未改代码）

- `同时推关` 应 ≤ `全局连接上限 - 1`（当前 6 → 建议 4–5），否则必然互相抢连接。
- 长战斗场景下"提前量"应 ≥ 单场时长，否则暂停指令来不及生效。

## 第十四轮：补齐"全局连接上限"设置项

- 现象：设置弹窗里只有「最大并发数」，找不到"全局连接上限"。
- 原因：`batchSettings.globalMaxConnections` 只存在于默认值，**既没有 UI，也从未被应用**
  （`configureConnectionBudget` 从未收到 `globalMax`），所以实际一直是写死的 6。
  「最大并发数」是日常任务并发（`maxActive`），不是推关/全局上限。
- 修复：
  - 连接设置新增「全局连接上限」输入框（1–20，默认 6），并加说明文案；
  - `applyPushLinkSettings()` 读取/保存设置时调用 `configureConnectionBudget({ globalMax })`，
    使其真正生效；
  - 保存时仍保证 `globalMax ≥ maxActive`，且配额会被钳制到全局上限以内。

## 第十五轮：勾选分组后推关自动开跑

- 现象：只点分组/勾账号，没点「开始推图」，账号却开始连接并战斗。
- 原因：上一轮加入的"轮转补位泵"每 5 秒执行 `launchQueued()`，它只看
  "候选账号（已勾选且未在跑）"和"是否开启轮转"，**没有判断用户是否真的启动过推关**。
  于是勾选动作 = 候选集合变化 → 5 秒内被自动拉起。
- 修复：新增会话开关 `pushSessionActive`：
  - 只有「开始推图」/ 卡片「启动」/ 刷新后自动恢复会话 才会置位；
  - 「停止」「全部停止」「清空选择」以及作战台的 stopAll 会清位；
  - `launchQueued()` 在未置位时直接返回，轮转泵不再"自作主张"。
- 预期：勾选分组只改变候选范围，界面保持"等待推图"，必须显式开始才会连号。

## 第十五轮：勾选分组后推关自动开跑

- 现象：只点分组/勾账号，没点「开始推图」，账号却开始连接并战斗。
- 原因：上一轮加入的"轮转补位泵"每 5 秒执行 `launchQueued()`，它只看
  "候选账号（已勾选且未在跑）"和"是否开启轮转"，**没有判断用户是否真的启动过推关**。
  于是勾选动作 = 候选集合变化 → 5 秒内被自动拉起。
- 修复：新增会话开关 `pushSessionActive`：
  - 只有「开始推图」/ 卡片「启动」/ 刷新后自动恢复会话 才会置位；
  - 「停止」「全部停止」「清空选择」以及作战台的 stopAll 会清位；
  - `launchQueued()` 在未置位时直接返回，轮转泵不再"自作主张"。
- 预期：勾选分组只改变候选范围，界面保持"等待推图"，必须显式开始才会连号。

## 第十六轮：不限并发模式（所选账号全部同时推关）

### 需求与实现范围

- 新增开关「不限并发」（推关页顶部，默认**关闭**）：
  - 关闭：沿用槽位闸门（`同时推关` + `全局连接上限`）。
  - 开启：跳过 `acquireConnectionSlot`，所选账号全部建连；`同时推关` 输入框置灰。
- 实现点：
  - `unlimitedConcurrency` 持久化在 `pushSettings`；
  - `startSelected` 走 `launchUnlimited()`：全部拉起，错峰 300ms 防握手洪峰；
  - `pushSlotCap()/canLaunchMore()` 在开启时按"已选账号数"放开；
  - 轮转让出在开启时自动失效（否则"全部同时推"不成立）；
  - 状态条显示「不限并发 · 推关 N」，作战台显示橙色提示条。
- 仍保留的约束：握手闸门（同时最多 2 条在握手）、单账号重连次数、熔断规则、
  任务窗口暂停（若开启"定时任务时暂停推关"）。

### 预期行为

| 场景 | 受限并发（默认） | 不限并发 |
| --- | --- | --- |
| 勾选 29 个账号并开始 | 最多 8 个在跑，其余"排队等待连接" | 29 个全部建连（约 300ms 一个，9 秒内起完） |
| 状态条 | `连接 x/10` | `不限并发 · 推关 29` |
| 轮转 | 按 10 分钟/片换人 | 不换人，持续推 |
| 定时任务 | 预留槽位、推关让出 | 任务可自行抢连接，但推关不再让位 |

### 边界与代价（必须知道的）

1. **服务器限流**：50 个连接同时握手/战斗，很可能出现 `8000ms 未就绪`、被动断线，
   断线重连会重开该账号当前这场（倒计时回满）——这是协议限制，不是前端 bug。
2. **资源占用**：29–50 个 WS + 每秒状态刷新，低配机器可能卡顿；日志量也会上升。
3. **定时任务互相争抢**：不限并发下推关不再让位，任务只能靠"任务窗口暂停"（提前量）
   来避让；若提前量小于单场时长，任务到点仍可能抢不到连接。
4. **无排队反馈**：不再有"排队等待连接"，取而代之的是直接失败/重连，排查时看每号
   `最近错误` 与日志中的"连接超时"。

## 第十七轮：批量启用卡在「正在连接」+ 作战台日志自动滚动

### 一、批量启用卡在「正在连接…」

- **成因（时序/并发/状态三类叠加）**：
  1. **握手闸门排队**：同一时刻最多 2 条在建连（`acquireConnectPermit`），
     一批 29–30 个号在 300ms 间隔下瞬间挤入队列，后面的号要等前面握手结束；
  2. **单次握手最长 8s**：`connectWaitMs`，失败还会指数退避重试 5 次，
     一个号最多占用数十秒；排队人数越多，"正在连接"停留越久；
  3. **界面无进度**：阶段只显示"正在连接…"，看不到已等待时长与排队人数，
     于是被用户理解为"卡死"；
  4. **极端情况**：若某次 `createWebSocketConnection` 挂起不返回，
     许可不会归还 → 后续账号**永久**停在"正在连接"。
- **为什么"停止再启用"能恢复**：重启时已在跑的号被跳过，队列缩小，
  很快轮到；且挂起的那次调用被 `shouldStop` 打断，许可回收。
- **修复**：
  - 许可排队数、卡死数纳入 `getConnectionBudget().connect`；
  - **20 秒许可看门狗**：超时未归还强制回收（`connect.stalled` 计数 + 控制台告警），
    杜绝永久卡死；
  - 卡片显示「正在连接…（已 12s · 握手排队 24）」；
  - 不限并发模式把握手并发放宽到 3（停止后回落 2），并保留 300ms 错峰。

### 二、作战台统一日志自动滚动

- 新增日志工具条：`自动滚动` 开关 + 暂停时出现「回到底部」+「显示最近 N 条」。
- 实现要点：
  - `watch(最后一条日志 id)` → `nextTick` 后 `scrollTop = scrollHeight`；
  - `scroll.passive` 监听：距底部 > 24px 视为用户向上翻 → 暂停自动滚动；
  - 用户手动关过开关则记住选择（`battleConsole.autoScroll`），
    未手动关过时回到底部会自动恢复；
  - 切换分类（全部/推关/日常/定时）同样触发跟随。
- 可配置项：开关状态（持久化）、跟随阈值 24px、显示条数（当前 200，
  由 `visibleLogs` 截断，可后续做成输入项）。

## 第十七轮：批量启用卡在「正在连接」+ 作战台日志自动滚动

### 一、批量启用卡在「正在连接…」

- **成因（时序/并发/状态三类叠加）**：
  1. **握手闸门排队**：同一时刻最多 2 条在建连（`acquireConnectPermit`），
     一批 29–30 个号在 300ms 间隔下瞬间挤入队列，后面的号要等前面握手结束；
  2. **单次握手最长 8s**：`connectWaitMs`，失败还会指数退避重试 5 次，
     一个号最多占用数十秒；排队人数越多，"正在连接"停留越久；
  3. **界面无进度**：阶段只显示"正在连接…"，看不到已等待时长与排队人数，
     于是被用户理解为"卡死"；
  4. **极端情况**：若某次 `createWebSocketConnection` 挂起不返回，
     许可不会归还 → 后续账号**永久**停在"正在连接"。
- **为什么"停止再启用"能恢复**：重启时已在跑的号被跳过，队列缩小，
  很快轮到；且挂起的那次调用被 `shouldStop` 打断，许可回收。
- **修复**：
  - 许可排队数、卡死数纳入 `getConnectionBudget().connect`；
  - **20 秒许可看门狗**：超时未归还强制回收（`connect.stalled` 计数 + 控制台告警），
    杜绝永久卡死；
  - 卡片显示「正在连接…（已 12s · 握手排队 24）」；
  - 不限并发模式把握手并发放宽到 3（停止后回落 2），并保留 300ms 错峰。

### 二、作战台统一日志自动滚动

- 新增日志工具条：`自动滚动` 开关 + 暂停时出现「回到底部」+「显示最近 N 条」。
- 实现要点：
  - `watch(最后一条日志 id)` → `nextTick` 后 `scrollTop = scrollHeight`；
  - `scroll.passive` 监听：距底部 > 24px 视为用户向上翻 → 暂停自动滚动；
  - 用户手动关过开关则记住选择（`battleConsole.autoScroll`），
    未手动关过时回到底部会自动恢复；
  - 切换分类（全部/推关/日常/定时）同样触发跟随。
- 可配置项：开关状态（持久化）、跟随阈值 24px、显示条数（当前 200，
  由 `visibleLogs` 截断，可后续做成输入项）。

## 第十八轮：任务暂停时两类账号表现不同 + 400340 刷屏

### 现象对应

- **A 类（在任务账号范围内）**：卡片"等待定时任务结束"，日志"暂停推关：距定时任务「x」还有 N 秒（连接保持…）"——正常。
- **B 类（不在该任务范围）**：卡片反复"正在连接/战斗剩余 0s"，日志每秒多条
  `本场预计 xxxs，但距定时任务仅剩 253s，暂不开新场`，并夹着
  `计算战斗时间失败：服务器错误：400340 - 未知错误`。

### 根因

1. **窗口判定用了全局剩余时间**：`runOneBattle` 的"本场会超窗"检查读
   `runtimeCoordinator.canPush(tokenId).remainingMs`；对 B 类账号 `allowed === true`
   （任务不管它），但 `remainingMs` 仍返回**全局下一任务**的 253s，于是永远判定
   "本场会超窗"。
2. **延后分支没有退避**：`waitForPushWindow` 因 `allowed` 立即返回 → 返回 `deferred`
   → 外层 `continue` 立刻重来 → 形成**紧循环**：每秒多次
   `fight_calcleveltime` + 多条日志。
3. **会话夹击**：初始化阶段 `fight_startlevel`/`initializeBattleData` 也可能
   与这轮高频 `fight_calcleveltime` 交叉，服务器判定状态不一致。
4. **400340**：WebSocket 业务错误码（日志"服务器错误：400340 - 未知错误"，
   不是 HTTP 400）。`fight_calcleveltime` 在短时间内被同一账号重复调用、
   或上一场尚未结算就请求下一场时长时返回。`fight_level`（结算）同样可能返回。

### 修复

- 协调器新增 `scopedRemainingMs`：只统计**包含该账号**的任务；不在任何任务范围的账号为 0；
  `runOneBattle` 用它判定是否延后，B 类账号不再被误挡。
- 延后分支：日志 **30 秒节流** + `sleep(2s)`；外层 `deferred` 同样退避 2s。
- 战斗时长请求 **1.2 秒节流**（同账号），避免高频调用触发 400340。
- 服务器错误日志 **15 秒节流**，熔断计数照常累加（不会因为刷屏把日志冲掉）。
- 卡片在倒计时归零后显示"结算中…（见日志）"，不再显示"战斗剩余 0s"。

## 第二十轮：三项问题复核与修复（心跳版）

| 编号 | 当前版本是否存在 | 原因 | 修复 |
| --- | --- | --- | --- |
| ① 任务占用无超时 | **存在**（回滚后撤销） | `taskRunning` 只在 `markTaskEnd` 时清除，任务异常中止（页面销毁、异常被吞）就永久存在 | 改为**心跳超时**：`markTaskStart` 记录 `startedAt/lastBeatAt`，批量页每 30s `markTaskHeartbeat()`；**3 分钟无心跳**或**总时长超 6 小时**自动解除，写 `taskExpired.reason` |
| ② 批量页销毁不释放 | **存在** | `onBeforeUnmount` 只清定时器，不 `markTaskEnd` | 卸载时若 `snapshot().taskRunning` 存在 → `markTaskEnd()` |
| ③ 恢复依赖"轮转开启" | **存在** | 补位泵首行 `if (!rotationEnabled.value) return;`，任务让出的账号无人拉起 | 去掉该门槛，但**只恢复"因让位退出"的账号**（`yieldedTokens`），不自动重试连接失败的账号；启动成功/手动停止/清空时清理集合 |

### 与上一版（被回滚的 33a2028）的差异

- 超时机制由"固定 30 分钟"改为"**心跳 3 分钟 + 绝对 6 小时**"：
  50 号长任务持续心跳不会被误杀；只有真正死掉的任务才解除。
- 恢复补位只作用于 `yieldedTokens`，避免"连接失败账号被无限自动重试"。
- 轮转模式的首次拉起单独处理（`startSelected` 内按额度拉起），不依赖补位泵。

### 验证

- 单测 268 → **270 项通过**（新增：心跳超时解除、有心跳持续阻断、无任务时心跳无效、绝对上限）。
- ESLint 0/0；`lint:undef` 通过；默认与子路径构建成功。

## 第二十一轮：失败账号"保持已停止"的复核与自动重开评估

### 现状复核（是否存在自动拉起失败账号）

| 路径 | 是否会拉起失败账号 | 说明 |
| --- | --- | --- |
| 补位泵 `launchQueued` | ❌ 不会 | 只恢复 `yieldedTokens`（因让位退出），失败账号不进集合 |
| 轮转换成 | ❌ 不会 | 只挑"未在跑"的候选，但仅由补位泵驱动；失败账号不在集合 |
| 刷新恢复会话 | ⚠️ **曾经会** | 快照按 `running` 过滤，但停止/失败前生成的快照仍包含该账号；现已修复：`finally` 里立即回写快照 |
| 手动「开始推图」/「启动」 | ✅ 会 | 这是期望行为（人工触发） |

- 结论：**失败账号默认停在"已停止"，不会被自动重试**；本次修掉了"停止后刷新被自动恢复"的边界。
- 新增：推关页顶部「重试失败账号（N）」按钮 = 人工一键重试（错峰 1.5 秒、受额度/轮转约束）。

### 能否做到"自动判定何时可重新启用"

可以，但**不建议默认开启**。可行设计如下：

- **触发条件**（全部满足）：账号处于"已停止（连接失败类）"；非用户主动停止；距上次失败 ≥ 退避时间；
  当天自动重试次数 < 上限；全局握手成功率 ≥ 90%；全局连接占用 < 80%；不在定时任务窗口内。
- **判定依据（按错误分类）**：
  - 可自动重试：`WebSocket 断开/未就绪`、`请求超时`、`8000ms 内未就绪`、服务端 5xx；
  - **不可**自动重试：`token 无效/鉴权失败`、`角色信息不存在`、`账号被顶下线/封禁`、业务错误码（如 400340 连续出现）；
  - 依据来源：目前只有字符串错误，需要先把 `stopReason` 结构化为 `{ code, kind }`。
- **退避策略**：5 分钟 → 15 分钟 → 45 分钟 → 2 小时；单账号每小时 ≤ 2 次、每天 ≤ 6 次；连续 3 次失败转为"需人工"。
- **实现代价**：错误码分类表（~20–40 条）+ 每账号重试状态持久化 + 退避调度器 + "退避中 04:32（2/4）"状态 + 取消按钮 + 日志与单测，约 300–500 行，1–2 天。
- **风险**：错误分类依赖经验值，误判会把"账号级故障"当网络抖动反复重连；多账号同 IP 时失败高度相关，自动重试容易叠加成风控。

### 更保守的替代（推荐先做）

1. **手动一键重试**（已实现）：失败账号保持"已停止"，用户点一下批量重试；
2. **建议式提示**：卡片显示"连接超时，建议 5 分钟后重试"并给单卡「重试」，不自动动作；
3. **探测优先**：重试前先做一次 8s 握手探测，探测不通过就不进入推图（避免"重试即失败"的噪音）；
4. **任务结束提示**：定时任务结束后若存在失败账号，日志提示"有 N 个账号需手动重试"。

### 验证

- 单测 270 通过；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第二十二轮：失败账号自动恢复（策略层 → 页面接入）

### 第一次提交（策略层，无行为变化）

`src/utils/autoRecover.js` + `test/autoRecover.test.js`：分类、退避、门控、队列、统计。

### 第二次提交（页面接入）

| 能力 | 实现 |
| --- | --- |
| 开关 | 推关页「自动恢复」switch，默认**关闭**，随 `pushSettings` 持久化 |
| 失败归类 | `runOneBattle` 的 `finally`：`classifyStop(stoppedReason)`；`userStopped`/`yielded`/熔断/鉴权/业务一律不排队 |
| 排队 | 仅开关开启时 `autoStore.schedule`，卡片进入 `retry-wait`，日志一行“x 分钟后自动重试” |
| 自动尝试 | 每 10 秒 `maybeAutoRetry()`：全局 20 秒节流 → 额度 → 占用 <80% → 握手成功率 ≥90% → 任务窗口 → 单账号 3 次/全局 6 次/小时；**一次只放一个** |
| 廉价探测 | 自动尝试走 `startOne(id,{auto:true})`：重连 **1 次**、等 **5 秒**（正常是 5 次/8 秒） |
| 恢复/取消 | 战斗胜利即 `noteSuccess` 清零；卡片「取消自动重试」、手动「启动/重试失败」都会 `cancel` |
| 展示 | 卡片“等待自动重试 04:32 后（第 2/3 次）”；作战台 phase「等待自动重试」 |
| 健康度 | 近 5 分钟握手成功/尝试滚动统计（`noteConnectStat`） |

### 工程备注

- 该单文件组件（≈2900 行）会让 ESLint 默认栈溢出（`RangeError: Maximum call stack size exceeded`，
  与代码正确性无关）。`lint`/`lint:fix`/`lint:undef` 改为以 `--stack-size=8000` 运行，
  规则与退出码不变。
- 开关关闭时：失败账号照旧“已停止”，不排队、不自动重试（与上一版行为一致）。

### 验证

- 单测 **286 项通过**；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第二十三轮：重连上限 / 冷却重启 / 任务后启用时机

### 参数（默认值，均可调）

| 项 | 默认 | 位置 | 说明 |
| --- | --- | --- | --- |
| 重连次数 | **10**（1–10） | 推关页顶部 | 单次启动内的尝试上限 |
| 单次等待 | **6s** | 代码 `CONNECT_DEFAULTS.connectWaitMs` | 原 8s，减少单次卡顿 |
| 退避 | 800ms → 8s（×2，±20%） | 同上 | 原 1s→15s；10 次总耗时≈90s |
| 连接预算 | **120s** | `connectPolicy.budgetLeft` | 超预算即使次数没用完也放弃 |
| 冷却时长 | **10 分钟**起，连续失败 ×2，上限 60 分钟 | 「重连策略」 | 可配 1–120 分钟 |
| 冷却重启上限 | **5 次/小时** | `COOLDOWN_DEFAULTS` | 超过转"需人工启动" |
| 任务后延迟 | **15s** | 「重连策略」 | 任务结束先冷却 15 秒再恢复 |
| 启用错峰 | **3s/个**（±30%） | 「重连策略」 | 任务后 2 分钟内用大间隔逐个拉起 |

### 放弃与重启条件

1. 连续尝试达 `重连次数`（10）**或** 累计耗时超 120 秒 → 放弃本次连接；
2. 非用户停止、非熔断 → `phase='cooldown'`，卡片显示"冷却中 09:12 后自动重启"；
3. 冷却结束 → `maybeCooldownResume()`：会话已开始、非任务窗口、有额度、3s 错峰 → `startOne(auto)`；
4. 冷却期间每小时已重启 5 次 → 转"已停止 + 需人工启动"；
5. 任一连接成功 / 一场胜利 / 手动启动 / 一键重试 → 立即清除冷却与计数。

### 与定时任务的关系

- 任务**执行中**：不重启（`taskRunning` 门控），避免抢同一 socket；
- 任务**结束**：记录 `postTaskResumeAt = now + 任务后延迟`，期间补位泵与冷却泵都不动作；
- 之后 2 分钟内使用 `启用错峰`（3s/个）逐个拉起，`launchQueued` 与冷却泵共用该节流。

### 长时间"正在连接"的治理

- 单次等待 8s→6s、退避上限 15s→8s：10 次总耗时从 ~178s 降到 ~90s；
- 120 秒硬预算兜底，杜绝"次数没到但一直连"；
- 卡片显示 `正在连接…（已 42s · 握手排队 N）`，冷却阶段显示倒计时与「立即重连」；
- 冷却与"自动恢复"互斥：进冷却即 `autoStore.cancel`，避免两套机制互相拉起。

### 验证

- 单测 286 → **295 项通过**（新增 connectPolicy 9 项：退避、预算、放弃、冷却翻倍、错峰、任务后时间点）。
- ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第二十四轮：连接成功仍显示"正在连接" / 定时任务与推关抢 socket

### 一、"连接成功但卡片仍在正在连接"

- **根因**：`ensureConnected` 成功时只清了 `connectStartedAt` 与冷却，
  **没有把 `phase` 从 connecting/reconnecting 改回去**。战斗计时循环每 5 秒做一次
  连接检查，一旦短暂断线就把 phase 置为 reconnecting；重连成功后 phase 永久停在
  reconnecting（卡片文案"正在连接/重连中"），而实际倒计时仍在走、日志也显示成功。
- **修复**：新增 `phaseAfterConnect({countdown, stopFlag, userStopped})`：
  倒计时 >0 → `battling`，否则 `idle`，停止态 → `stopped`；
  `ensureConnected` 成功与"重连成功，继续本场战斗"两处都调用它。

### 二、定时任务是否会遗漏个人账号

**不会漏选**：任务名单来自任务配置（`tokenIds`/分组），推关侧的所有改动
（让位、轮转、冷却、自动恢复）只影响"推关是否占用连接"，**没有任何过滤任务名单的代码**。

**但会"漏执行/失败"**（本次修复的三条）：

| 现象 | 原因 | 修复 |
| --- | --- | --- |
| 任务日志 `初始化数据失败：200350`、随后该账号步骤失败 | 任务建连时推关仍持有同一 socket，双方互相替换；`fight_startlevel` 因上一场未结算而报错 | 推关在 `canPush().window === 'task'` 时**主动 yield**（关 socket + 还槽位）；`ensureConnected` 在任务窗口内**拒绝重连**；任务建连前最多等 15 秒推关释放 |
| 任务开始瞬间多账号同时建连 | 推关恢复与任务建连撞在一起 | 任务后延迟 15s + 3s 错峰（上一轮）；补位泵跳过 `canPush().allowed === false` 的账号 |
| 任务步骤失败即放弃 | `fight_startlevel` 只试一次 | 失败后等 1.5s 重试一次，日志明确提示"若该账号正在推关战斗中，属正常的会话冲突" |

### 验证

- 单测 295 → **296 项通过**（新增 `phaseAfterConnect` 用例）；
- ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第二十五轮：点击"开始推关"启动过快（触发服务器限流）

### 根因（两处叠加）

1. **握手许可提前归还**：`acquireConnectPermit()` 拿到许可后，只要
   `createWebSocketConnection()` 返回就 `releaseConnectPermit()`，
   而握手实际在后台进行（`waitConnected` 才是真正等待）。
   于是"并发 2"只限制了调用次数，**没限制同时在途的握手**——
   29 个账号几乎同一秒向服务器发起握手。
2. **启动入口没有节流**：`startSelected` 对每个账号 `void startOne()`，
   轮转模式 1.5s 一个、不限并发 300ms 一个；而 `startOne` 内部立刻建连 +
   登录 + `role_getroleinfo` + `fight_startlevel`，形成"连接+请求"双重洪峰。

表现为日志里同一秒多条 `第 1 次连接超时（8000ms 内未就绪）`，
以及 `WebSocket 连接成功` 紧接 `初始化战斗数据失败：WebSocket 连接已关闭`。

### 修复

| 改动 | 说明 |
| --- | --- |
| 许可覆盖真正握手 | `acquire` 后先建连、再 `waitConnected`，**完成才释放**；同时在途握手严格 ≤ 2 |
| 启动间隔 | 新增「启动间隔(秒/个)」默认 **2s**（±15% 抖动），在 `startOne` 入口统一生效，覆盖手动/轮转/不限并发/冷却重启/自动恢复所有路径 |
| 不限并发收敛 | 不再放宽到 3，固定 2 |
| 连接后立即断 | `initializeBattleData` 报 WebSocket 关闭时，判定为疑似限流，进 **60 秒短冷却**（不是 10 分钟），避免判死与重试风暴 |

### 参数建议

| 账号规模 | 启动间隔 | 预期铺满时间 |
| --- | --- | --- |
| ≤10 | 2s | ~20s |
| 20–30 | **2–3s** | 40–90s |
| 服务器已出现超时 | **3–5s** | 100–150s |

### 验证

- 单测 296 → **297 项通过**（新增 `startGapMs` 抖动用例）；
- ESLint 0/0；`lint:undef` 通过；双 base 构建成功。
- 现场验证：日志中同一秒的连接尝试应 ≤1 条；`连接超时` 应显著减少；
  若仍有，调大启动间隔至 3–5 秒。

## 第二十六轮：失败判定修正（单元一）与营地挑战策略（单元二）

### 单元一（提交 6aba210，可独立回滚）

| 问题 | 修复 |
| --- | --- |
| 任务占用被当成连接失败（日志：暂不重连 → 冷却 10 分钟 → 0胜0败耗时 1s） | `ensureConnected` 返回 false 后再看 `canPush()`：被任务挡住则 `phase=waiting-window`、清 `stoppedReason`、加入 `yieldedTokens` 等任务结束恢复；`finally` 打印"已让给定时任务"而不是战绩总结 |
| 一次建连挂起吃满 120s 预算 | `createWebSocketConnection` 套 12s 超时（`connectAttemptTimeoutMs`） |
| 0 场 0 胜 0 负显示"胜率 100.0%" | `pushCircuit.winRate()` 无样本返回 `null`，`summary().winRate` 同步为 `null`，日志省略胜率；低胜率熔断加 null 保护 |

### 单元二（本次提交，可独立回滚）

新增 `src/utils/batch/campChallengePolicy.js`（11 条单测）并接入 `tasksCampChallenge`：

- **规则**：最多 10 次；累计 3 胜即停；累计 10 负 → 转宠物挑战 3 轮；次数用尽即停。
- **随机选取**：优先未击败且本次未打过；按防守战力升序取前 5 随机，避免总撞同一目标。
- **计数**：`attempts/wins/losses/errors/seen`；异常不计胜负，连续 3 次异常跳过账号。
- **限流防护**：两场之间 3.5–5 秒（±20%）；异常退避 2s→4s→8s（封顶）；单账号串行，禁止并行打两场。
- **宠物衔接**：命中 10 负的账号登记到 `petNeeded`，整批挑战结束后统一跑 3 轮宠物挑战（复用现有实现）。
- **日志**：每场输出 `进度 x胜y负 (n/10)`，结束时输出总战绩与是否转宠物。

## 第二十七轮：定时任务未分批 & 并发超过最大并发数

### 根因

1. **只有「日常任务(startBatch)」走了分批**：`executeScheduledTask` 里 `startBatch`
   走 `startBatchInGroups → runBatchSession(groups)`；其余任务（营地挑战、宝库…）
   直接把整份 `scheduledTokenIds` 塞进 `selectedTokens` 后 `taskFunction()`，
   任务内部 `Promise.all(selectedTokens.map(...))` 同时拉起所有人 → 分批/延迟完全不生效。
2. **batch 可借用全局槽位**：`acquireConnectionSlot` 里 `canBorrow` 对任何 owner 生效；
   推关空闲 5 秒后 batch 可超出自身配额（maxActive=4）一路用到 globalMax=6，
   日志因此出现 `正在连接... (队列: 6/4)`。

### 修复

- `BatchDailyTasks.executeScheduledTask`：非 startBatch 任务也按 `resolveBatchConfig`
  + `chunkByPlan` 规则分批；开启「每 N 个号延迟」时每批最多 N 个（`step=min(batchSize,every)`），
  批间按 `groupDelaySec + (启用时)batchDelaySec` 等待，逐批更新 `selectedTokens` 与 `slotDemand`，
  每批打印「第 x/y 批」，结束恢复完整账号列表。
- `connectionManager.acquireConnectionSlot`：**仅 push 可借用**，batch 严格受 `quotas.batch`（=maxActive）限制。
- 连接日志改为「本任务并发: used.batch/maxActive」，不再用全局总数误导读数。
- 新增单测：batch 第 5 个账号必须排队、不能借用全局剩余槽位（连接测试 14→15）。

### 验证

- 单测 309 → **310 项通过**；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。
- 预期日志：`分批计划：6 批 × 1 个，每批后延迟 2s，组间至少 20s`、`=== 第 1/6 批：1 个账号 ===`；
  连接日志最多 `本任务并发: 4/4`。

## 第二十九轮：三项一致化修复（连上即断 / 战斗中任务让位 / 建连挂起）

三处都集中在 `PushingLevels.vue`，共享同一套"失败/让位"判定，互不冲突：

| # | 改动 | 一致化点 |
| --- | --- | --- |
| 1 | `initializeBattleData` 不再吞连接异常：连接关闭/断开/未连接类错误向上抛出（其他错误返回 false 保持原行为） | 与 startOne 既有的"连上即断 → 60 秒短冷却"分支接通；`finally` 对 `phase==='cooldown'` 打印"推图暂停：连接失败，冷却 N 分钟后自动重试"，不再打印 0胜0败 |
| 2 | 战斗中（倒计时循环）重连失败前先看 `canPush(tokenId).allowed`：被任务占用 → 标 `deferredByTask` + `stopFlag` + 入 `yieldedTokens`，返回 `deferred` | 与 startOne 开头"任务让位"同一语义：不算失败、不进冷却、不打战绩；由 `finally` 统一打印让位，补位泵在任务结束后按错峰恢复 |
| 4 | 建连超时（12s）时 `closeWebSocketConnection` 清理半开 socket；**连续 2 次**挂起即放弃进入冷却（`connectTimeoutGiveUp` → startOne 给 60 秒短冷却），普通失败会重置连续计数 | 与冷却/自动恢复统一：`finally` 中已在冷却的账号不再叠加 `autoStore` 排队 |

- `finally` 中自动恢复排队条件增加 `!connectCooldowns.has(tokenId)`：冷却优先，避免两套计时器同时拉起。
- 单测维持 310 项通过；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第三十轮：开始推图后大面积握手超时（启动节拍竞态 + 半开连接残留）

### 根因

1. **启动节拍竞态（主因）**：`startOne` 原先 `await sleep(gap - since)` 之后才写
   `lastStartOneAt = Date.now()`。`不限并发/全量拉起` 每 300ms 并发调用多个
   `startOne` 时，多个调用同时读到"间隔已过"，并在几乎同一时刻醒来 → 一批 5–7 个账号
   同一秒发起握手 → 服务器限流（连上即被关/握手无响应）。
2. **超时未清理半开连接（放大器）**：`waitConnected` 8 秒超时只打日志继续重试，
   旧 socket/连接锁仍在 → 后续尝试实际没发握手也只等 8 秒（日志成片 `8000ms 内未就绪`）。
3. **新版短冷却让现象更"像进不去"**：上一轮让 `initializeBattleData` 抛连接异常后，
   首个"连上即被关"直接进 60 秒冷却并打印"推图暂停"，用户看到的是连上→断开→冷却。

### 修复

- 新增 `connectPolicy.reserveStartAt(lastAt, gap, now)`：**先原子预约时隙再等待**，
  并发调用也严格按 2s 间隔依次开始。
- `waitConnected` 超时后先 `closeWebSocketConnection` 清理半开连接再重试。
- `startOne` 连接等待统一用 `CONNECT_DEFAULTS.connectWaitMs`（6s，原硬编码 8s）。
- 单测 +2（并发预约、迟到立即开始）：310 → **312 项通过**。

## 第三十轮：开始推图后大面积握手超时（启动节拍竞态 + 半开连接残留）

### 根因

1. **启动节拍竞态（主因）**：`startOne` 原先 `await sleep(gap - since)` 之后才写
   `lastStartOneAt = Date.now()`。`不限并发/全量拉起` 每 300ms 并发调用多个
   `startOne` 时，多个调用同时读到"间隔已过"，并在几乎同一时刻醒来 → 一批 5–7 个账号
   同一秒发起握手 → 服务器限流（连上即被关/握手无响应）。
2. **超时未清理半开连接（放大器）**：`waitConnected` 8 秒超时只打日志继续重试，
   旧 socket/连接锁仍在 → 后续尝试实际没发握手也只等 8 秒（日志成片 `8000ms 内未就绪`）。
3. **新版短冷却让现象更"像进不去"**：上一轮让 `initializeBattleData` 抛连接异常后，
   首个"连上即被关"直接进 60 秒冷却并打印"推图暂停"，用户看到的是连上→断开→冷却。

### 修复

- 新增 `connectPolicy.reserveStartAt(lastAt, gap, now)`：**先原子预约时隙再等待**，
  并发调用也严格按 2s 间隔依次开始。
- `waitConnected` 超时后先 `closeWebSocketConnection` 清理半开连接再重试。
- `startOne` 连接等待统一用 `CONNECT_DEFAULTS.connectWaitMs`（6s，原硬编码 8s）。
- 单测 +2（并发预约、迟到立即开始）：310 → **312 项通过**。

## 第三十一轮：集中修复（全局准入/熔断、冷却泵、任务健壮性、导入继承）

| 问题 | 修复 |
| --- | --- |
| 连上即被服务器关闭反复出现 | 新增 **在线上限 `onlineCap`**（默认 12，重连策略可调）作为全局准入：`pushActiveCount ≥ 生效上限` 时新启动排队（`已达在线上限 N，排队等待空位…`），不再无限往外送连接；**全局熔断**：60 秒内 ≥3 次"连上即被关闭" → 暂停新增连接 60 秒并把上限收缩到当前在线数（`dynamicOnlineCap`），之后每 5 分钟无异常 +1 逐级恢复 |
| 冷却泵重复触发（`该账号已在推图中`、配额被刷光） | `maybeCooldownResume`：跳过 `state.running`；到点发起前先把条目移出待重启队列、只在真正发起时记 restart；统计独立放 `cooldownStats`，不再因删除队列条目丢失每小时 5 次上限 |
| 冷却重启只给 1 次/5 秒，失败就跳 20 分钟 | 冷却重启改走普通 `startOne()`（正常重试 10 次、6 秒等待）；冷却算法由"指数翻倍最多 60 分钟"改为**线性 1x→5x 且绝对上限 10 分钟**（默认首次 1 分钟），设置页上限收紧到 10 |
| 无法获取推图数据后永久停住 | `level === null` 改为记录错误并进入 60 秒冷却自动重试（原来直接 return 不冷却不重试） |
| 首包风暴（onConnect 已发 role_getroleinfo，推关又连发 2 条） | `initializeBattleData` 先等 200–400ms 让首包落定再发业务请求 |
| 手动批量/手动营地挑战不通知推关 | `runBatchSession` 手动来源也 `markTaskStart/markTaskEnd`；`createTasksCampChallenge` 三个任务函数外包 `withTaskGuard`（定时任务已登记则不重复登记） |
| 任务连接仅重试 1 次且第二次绕过握手许可 | `connectionManager.ensureConnection` 改为循环最多 `maxRetries+1`（默认 3 次）尝试，每次 `acquireConnectPermit`，指数退避（reconnectDelay 起，上限 8s，±20% 抖动），每次先关旧连接 |
| 重新导入不更新旧账号、任务不继承 | `ManualTokenForm` 支持 `prefill.replaceId`：原地 `updateToken` 保留 id（定时任务引用不变）；普通手动导入时清空 prefill 防误改 |
| 回绑结果不持久化、老任务无 tokenNames | 执行时缺 `tokenNames` 先按当前账号补齐；回绑/补齐后 `saveScheduledTasks()` 写回 |
| 熔断计数随自动重启清零（"0胜N败"难触发） | `pushCircuit` 增加 `exportSnapshot/hydrate`；推关页 `circuitHistory` 跨会话保留，手动停止/清空才清 |
| ESLint 在大 SFC 上栈溢出 | 定位到 `no-useless-return` 规则的代码路径图递归，配置中关闭该规则；移除临时 `--stack-size` 写法 |

验证：单测 312 项通过；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第三十二轮：修复准入计数错误导致"只剩 2 个在连、28 个卡在已达在线上限 12"

### 现象

日志：2 号、3 号 正在反复重试握手；4 号起每隔 2 秒一个，但全部在"开始推图"后
立刻打印 `已达在线上限 12，排队等待空位…`，页面 28 张卡片停在"排队等待连接"，
实际在线连接只有 2 个。

### 根因

上一轮新增的全局准入用了错误的计数口径：

```js
function pushActiveCount(excludeId) {
  return ...item.running && !["cooldown","waiting-window","waiting-slot"].includes(item.phase)
}
```

它以 `running` 标志为准，而不是"WebSocket 真的连上"，于是把三类**尚未在线**的账号都算进了在线上限：

1. `initState` 刚建好、仍在启动节拍 `sleep` 中的状态（`phase` 还是 `idle`）；
2. `ensureConnected` 反复重试握手、从未连上的状态（`phase=connecting/reconnecting`，单号最多 10 次 × 6s ≈ 90s）；
3. 停止后异步流程尚未收尾的残留状态。

结果计数一上来就 ≥ 12，所有后来账号都被挡在门外；而真正在线的账号断线/冷却时
名额又不能准确释放 → 互相等待，形成准入死锁。

### 修复

- `pushActiveCount` 改为 `pushOnlineCount`：只统计 `isConnected(tokenId)` 为真的
  已连接账号（并且排除冷却中的）。未连上的尝试不占在线上限，握手并发继续由
  `acquireConnectPermit`（同时 ≤ 2 条）单独约束。
- `ensureConnected` 每次尝试握手前**再次**复核在线容量：满则暂时等待（日志只打一次
  "已达在线上限 N，排队等待空位…"）并让出给真正需要的重试；`stopFlag` 时立即退出。
- 冷却重启泵、`noteAcceptThenClose` 收缩上限同步改用在线连接数。

### 验证

- 单测 312 项通过；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。

## 第三十三轮：熔断后"在线上限"被压到 2，导致只能启用 2 个账号

### 根因

全局熔断触发时：

```js
dynamicOnlineCap = Math.max(2, pushOnlineCount(tokenId)); // 当时往往只连上 1–2 个
```

- 一次"连上即被关"风暴后，在线上限被直接压到 **2**，其余账号全部卡在
  `已达在线上限 2，排队等待空位…`；
- 恢复条件要等 **5 分钟**没有任何异常；只要期间再出现一次连上即断，又重置为 2，
  于是长期看起来"只能启用 2 个，其他都不动了"。

### 修复

- 熔断收缩改为温和：每次 `-2`，且不低于 `min(4, 配置值)`（配置 12 时最多降到 4）；
- 恢复条件改为 **60 秒**无"连上即被关"即恢复到配置值（不再 5 分钟、逐秒累积）；
- 用户在「重连策略」里修改「在线上限」时清掉临时收缩，立即按新值生效。

### 验证

单测 312 项通过；ESLint 0/0；`lint:undef` 通过；双 base 构建成功。
