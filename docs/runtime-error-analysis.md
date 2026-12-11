# 运行时错误分析：官方任务配置读取失败

## 1. 现象

批量日常任务面板中出现如下日志（红字为报错）：

```
19:59:20 连接超时，尝试重连...
19:59:22 正在重连...
19:59:23 二阶导数4-区服16680：读取服务器任务配置与当前任务列表...
19:59:23 二阶导数4-区服16680：官方任务配置读取失败
19:59:23 二阶导数4-区服16680 连接清理结束 (队列: 0/1)
```

关键点在时间：从"读取服务器任务配置"到"读取失败"只隔了不到 1 秒。这说明失败不是超时（原实现允许 30 秒），而是**请求立刻拿到了非 2xx 响应**。

## 2. 调用链

| 步骤 | 代码位置 |
| --- | --- |
| 批量面板逐账号执行 | `src/views/BatchDailyTasks.vue`（`startBatch` → `DailyTaskRunner.run`） |
| 任务运行器读取配置 | `src/utils/dailyTaskRunner.js` `runTasks()`，日志 `读取服务器任务配置与当前任务列表...` |
| 配置加载 | `src/utils/dailyTaskState.js` `loadDailyTaskConfig()` |
| 取版本号 | WebSocket 命令 `system_getdatabundlever` → 响应字段 `dataBundleVer` |
| 下载整表 | `GET https://xxz-xyzw-res.hortorgames.com/data/<dataBundleVer>/config.json` |
| 判定失败 | `if (!response.ok) throw new Error("官方任务配置读取失败")` |

## 3. 根因

**服务器返回的数据包版本号，与资源 CDN 上的目录名不是同一套编号。**

原实现把 `dataBundleVer` 直接拼进 CDN 路径，而这个版本号在当前环境下并不存在对应目录，于是请求 404，`response.ok === false`，抛出通用文案，整个账号的任务链被中断（连带连接清理）。

复现证据（2026-12-11 实测）：

```
POST https://xxz-xyzw.hortorgames.com/login/manifest?platform=hortor&version=0.32.0-android
  → 200，body.dataBundleVer = "159b7a5224"，body.dataVers = "159b7a5224"

GET https://xxz-xyzw-res.hortorgames.com/data/159b7a5224/config.json
  → 404，耗时 0.12s          ← 与日志中 1 秒内失败完全吻合

GET https://xxz-xyzw-res.hortorgames.com/data/version.json
  → 200 {"version":"da6870e190"}   ← CDN 自己公布的目录版本

GET https://xxz-xyzw-res.hortorgames.com/data/da6870e190/config.json
  → 200，14,976,008 字节，Content-Type: application/json，Access-Control-Allow-Origin: *
```

也就是说：网络、跨域（CORS）与权限都正常，**唯一的问题是用错了版本号**。CDN 上真正可用的目录由 `data/version.json` 索引。镜像域名 `xxz-xyzw-alires.hortorgames.com` 的 `data/version.json` 同样返回 `da6870e190`。

这也解释了为什么"重连"之后依然失败：重连修的是 WebSocket，配置下载是另一条 HTTP 链路，不受影响。

## 4. 同一处的其他缺陷

| 问题 | 影响 |
| --- | --- |
| 只信任服务器版本号，没有回退来源 | CDN 与服务器版本不同步时必然失败 |
| 只有单一域名 | 主域名异常时无镜像可用 |
| 超时固定 30s，而整表约 15 MB | 慢速移动网络下会误判为失败 |
| 5xx / 网络抖动不重试 | 瞬时故障直接中断账号 |
| 错误文案没有状态码、版本号、地址 | 无法定位是 404 还是超时还是断网 |
| 每次冷启动都重新下载 15 MB 并在主线程 `JSON.parse` | 首屏卡顿、流量浪费；实际只需要 4 张表 |
| 失败直接冒泡中断整轮任务 | 一个纯网络问题被当成业务失败 |

## 5. 修复方案

1. **多来源版本解析**（`src/utils/officialTaskConfig.js`）
   - 先按服务器版本号下载 → 404 时读取 `data/version.json` 得到 CDN 实际目录版本再下载；
   - 版本清单与服务器版本一致时不再重复尝试，避免死循环；
   - 主域名出现网络错误 / 超时 / 5xx 时切换到镜像域名。
2. **错误分类与可读诊断**：`NOT_FOUND / HTTP_ERROR / BAD_JSON / TIMEOUT / NETWORK / BAD_VERSION / ALL_SOURCES_FAILED`，最终抛出的消息带 HTTP 状态、版本号与地址，例如
   `官方任务配置读取失败：官方配置来源全部失败：NOT_FOUND 404，版本 159b7a5224，https://.../data/159b7a5224/config.json`
3. **超时与重试**：下载超时提升到 120s（可用 `timeoutMs` 覆盖），仅对 5xx / 超时重试一次，404 不做无意义重试。
4. **只缓存任务子集**（`src/utils/taskConfigCache.js`）：15 MB 里只保留 `DailyTaskConf / DayLimitConf / WeekLimitConf / stayRewardTime` 校验后的结果（几 KB）写入 IndexedDB，后续启动秒开；角色进度永不缓存。
5. **可选降级**：默认仍然"失败即报错"（避免用过期配置调度错误任务）；批量页显式开启 `allowCachedConfig`，在 CDN 完全不可用时用上一次校验过的快照继续跑，并在日志里明确告警。
6. **顺手修掉的结构问题**：`BatchDailyTasks.vue` 与 `src/utils/batch/connectionManager.js` 各有一份连接实现，已合并到后者，并让排队支持"停止"取消（原实现可能在队列满时永久等待）。

## 6. 验证

- 线上自检：`node scripts/verify-live-task-config.mjs 159b7a5224` —— 用截图里失败的那个服务器版本号跑真实解析，实际输出
  `resolvedVersion: da6870e190 / source: published-manifest / tasks: 10 / dailyRewards: 5 / weeklyRewards: 5`，耗时约 0.6s。
- 单元测试：`test/officialTaskConfig.test.js`（版本回退、镜像、超时重试、错误分类、非法版本）、`test/taskConfigFallback.test.js`（快照校验与降级开关）、`test/connectionManager.test.js`（槽位、取消、失败清理）。
- 全量：`node --test test/*.test.js` → 145 项通过；`eslint --max-warnings 0` 与 `prettier --check` 均通过；`vite build` 成功。
- 线上比对：用第 3 节的两条 curl 命令即可复核版本号与目录是否仍然错位。
