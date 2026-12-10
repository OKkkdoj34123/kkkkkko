# XYZW Web Helper

<div align="center">

<img src="public/xiaoyugan.png" width="96" alt="logo" />

**基于 Vue 3 + WebSocket 的游戏辅助控制台**

![Vue](https://img.shields.io/badge/Vue-3.5-4FC08D?style=flat&logo=vue.js&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-5-646CFF?style=flat&logo=vite&logoColor=white)
![Naive UI](https://img.shields.io/badge/Naive%20UI-2.43-18A058?style=flat)
![License](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-lightgrey?style=flat)

</div>

---

## 免责声明

本项目仅用于**个人学习与技术研究**，与游戏官方及任何发行商无关联、未获授权。

- 使用本项目可能违反游戏用户协议，并可能导致账号被限制或封禁，**一切后果由使用者自行承担**。
- 仓库仅用于代码交流，不提供账号、代练、充值或任何形式的商业服务。
- 若权利人认为仓库内容侵犯其权益，请通过 Issue 联系，将立即移除相关内容。

---

## 功能

| 模块 | 说明 | 前置条件 |
| --- | --- | --- |
| Token 管理 | Base64 / bin 文件 / URL / 微信扫码 / 手机号验证码 多种导入方式，数据保存在本地 IndexedDB | 无 |
| 单角色控制台 | 日常任务、爬塔、竞技场、黑市、宝库等功能的可视化操作 | 有效 Token |
| 批量多开 | 多账号并发执行，基于 `p-queue` 限流 | 多个有效 Token |
| 军团 / 活动 | 军团战、赛程、排行榜、竞猜等数据视图 | 有效 Token |
| 云端定时任务 | 服务端按 cron 执行任务并回传日志 | 自建后端 + Supabase |
| 主题 / 国际化 | 深浅色切换、中英文 | 无 |

## 架构

```
浏览器 (Vue 3 + Vite)
  ├── Pinia stores        状态、连接生命周期、跨标签页互斥
  ├── BON 协议层          二进制消息编解码（LX / X / XTM）
  ├── WebSocket 客户端    直连游戏网关，含重连与消息队列
  └── /api/*              代理转发（Vite dev proxy / Cloudflare Worker / nginx）
                            ↓
                      游戏服务端（第三方）

可选：render-backend（Express）── Supabase ── 定时任务 + 日志
```

## 目录结构

```
src/
├── api/             与可选后端通信
├── components/      业务组件（cards / Club / Apex / Tower / Team …）
├── composables/     组合式函数（主题等）
├── hooks/           IndexedDB 等底层封装
├── layout/          页面骨架
├── locales/         中英文文案
├── router/          路由与守卫
├── stores/          Pinia（tokenStore 为核心）
├── utils/           协议、命令、任务调度、批量任务
├── views/           页面
└── xyzw/            游戏引擎产物（第三方，见下文）

render-backend/      可选后端：Express + Supabase + node-cron
edge-functions/      边缘函数代理（与 worker.js 功能重叠）
worker.js            Cloudflare Pages 代理，构建时复制为 dist/_worker.js
docker/              nginx 配置与镜像脚本
test/                node --test 单元测试
docs/                开发与验证记录
```

## 快速开始

环境要求：

| 项 | 版本 |
| --- | --- |
| Node.js | 22 LTS（见 `.nvmrc`） |
| pnpm | 10.19.0（`packageManager` 字段锁定） |

```bash
corepack enable
corepack prepare pnpm@10.19.0 --activate

git clone https://github.com/OKkkdoj34123/kkkkkko.git
cd kkkkkko
pnpm install
pnpm dev          # http://localhost:3000
```

常用命令：

```bash
pnpm dev            # 开发服务器（端口 3000，自动打开浏览器）
pnpm build          # 生产构建
pnpm preview        # 静态预览（不含 worker 代理）
pnpm lint           # ESLint 检查
pnpm format         # Prettier 格式化
pnpm test           # node --test 单元测试
```

> `pnpm install` 会通过 `postinstall` 为 `render-backend` 安装依赖。

## 环境变量

前端（`.env.local`，仅 `VITE_` 前缀会注入前端代码）：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `VITE_RAILWAY_API_BASE` | 否 | 可选后端地址，例如 `http://localhost:3001` |

后端（`render-backend/.env`，样例见 `render-backend/.env.example`）：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `SUPABASE_URL` | 是 | Supabase 项目地址 |
| `SUPABASE_KEY` | 是 | Supabase 密钥（需读写权限） |
| `API_KEY` | 是 | `/api/*` 共享密钥，支持 `x-api-key` 或 `Authorization: Bearer` |
| `PORT` | 否 | 默认 3000，与前端 dev 端口冲突，建议改为 3001 |

## 部署

### 1. Python Token 服务（可选）

`server/` 目录预留了 Flask 服务的依赖清单（`requirements.txt`），用于管理 bin 文件并生成 Token 访问链接。该服务需自行实现入口文件后使用。

### 2. Cloudflare Pages（推荐，含代理）

1. 在 Cloudflare Dashboard 连接本仓库；
2. 构建命令 `pnpm build`，输出目录 `dist`；
3. `vite build` 会自动把 `worker.js` 复制为 `dist/_worker.js`，Pages 识别为 Advanced Mode；
4. 本地全功能预览：`pnpm build && npx wrangler pages dev dist`（端口 8787）。

> `pnpm preview` 只托管静态文件，**不会执行** `worker.js` 中的代理逻辑，这是"本地正常、线上 404"的常见原因。

### 3. Docker（本地部署）

```bash
docker compose up -d --build                      # 仅前端，http://localhost:8080
docker compose --profile backend up -d --build     # 前端 + 后端（先填 render-backend/.env）
```

镜像为多阶段构建（Node 构建 → nginx 托管）；`docker/nginx.conf` 已包含 `/api` 反代与 SPA 回退。

### 4. 带后端（Supabase）

```bash
cd render-backend
cp .env.example .env    # 填写三项必填配置
npm install && npm start
```

后端依赖 Supabase 中的 `tokens`、`tasks`、`logs` 等表；空库启动不会报错，但接口会返回错误。

### 5. GitHub Pages（纯静态）

仓库已内置 `.github/workflows/pages.yml`，推送到 `main` 后自动构建并发布到
`https://OKkkdoj34123.github.io/kkkkkko/`。

**线上地址**：https://okkkdoj34123.github.io/kkkkkko/

推送到 `main` 即自动构建发布，无需手动操作。若 Fork 后要发布到自己的站点，请在 `Settings → Pages → Source` 选择 **GitHub Actions**，并把 `pages.yml` 里两处 `kkkkkko` 改成自己的仓库名。

部署流程做三件事：

| 步骤 | 说明 |
| --- | --- |
| `vite build --base=/kkkkkko/` | 子路径部署，资源引用带仓库名前缀 |
| `node scripts/prepare-pages.mjs /kkkkkko/` | 重写模板中 150+ 处 `/icons/`、`/team/` 等绝对路径 |
| 复制 `404.html` | history 路由直接刷新子页面时由 SPA 接管 |

**能力边界**：Pages 只托管静态文件，**没有 `/api` 代理**。

- 可用：手动输入 / bin 文件导入 Token、WebSocket 直连、任务面板、排行与军团视图
- 不可用：微信扫码登录、手机号验证码登录（依赖 `/api/weixin*`、`/api/hortor-ucenter`）
- 若需要完整功能，请用 Cloudflare Pages 或 Docker 方案

> 修改仓库名时，需同步修改 `.github/workflows/pages.yml` 中两处 `--base=/kkkkkko/` 与 `prepare-pages.mjs /kkkkkko/`。

## 第三方资源说明

以下内容来自游戏客户端，**版权归原权利人所有，不在本仓库的 LICENSE 覆盖范围内**：

- `src/xyzw/`：引擎与解包脚本
- `public/game/`：游戏运行资源与补丁脚本（含 `sh1.js`、`xh.js`、`patch*.js` 等）

本仓库不对上述文件授予任何许可，仅为本地运行所需的兼容层而保留。若权利人提出异议，将立即移除。

## 协议版本与升级

本项目接口依赖游戏客户端协议，客户端更新后可能失效。更换版本的流程：

1. 替换 `public/game/` 与 `src/xyzw/` 下的资源；
2. 对照 `src/utils/gameCommands.js`、`src/utils/batch/*.js` 检查命令名与参数；
3. 执行 `pnpm test`，重点关注 `bonProtocol`、`dailyTaskRunner`、`batchDailyRun`；
4. 手工验证：导入 Token → 建立连接 → 查询角色信息 → 执行一个只读任务。

## 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `/api/weixin/*` 返回 404 | 部署环境没有代理 | 使用 Cloudflare Pages 或 nginx 反代；`pnpm preview` 不含代理 |
| 所有 `/api/*` 返回 401 | 后端 `API_KEY` 未配置或不匹配 | 检查 `render-backend/.env` 与请求头 |
| 启动端口被占用 | 前端与后端默认都用 3000 | 后端设置 `PORT=3001` |
| 连接后立即断开 | Token 过期或协议已变更 | 重新导入 Token，核对协议版本 |
| 后台标签页任务停摆 | 浏览器对后台定时器有节流 | 长任务交给后端调度 |
| 主题样式错乱 | naive-ui 与 Arco 样式同时生效 | 检查 `main.js` 中的样式引入 |

## 安全提示

- Token 以明文保存在浏览器 IndexedDB 中，**不要在公共电脑上使用**，也不要分享带 Token 的链接（路由支持 `?token=` 传参）。
- 后端所有 `/api/*` 接口需要 `API_KEY`；`/health` 为公开健康检查。
- 发现安全问题请通过 Issue 反馈，不要在公开 Issue 中贴出 Token。

## 许可

代码部分采用 [CC BY-NC-SA 4.0](LICENSE)，禁止商业使用。
第三方游戏资源不适用该许可，详见上文「第三方资源说明」。
