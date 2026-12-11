# 更新日志

## [2.3.0] - 2026-12-11

### 变更：全面回归纯本地

本项目不再需要、也不再提供任何跨设备同步能力，数据仅存在于本机浏览器。

### 移除

- **云端同步模块**：删除 `src/utils/syncToCloud.js`，其中包含云端 token 上传、云端任务拉取、云端日志读取。
- **云端任务页面**：删除 `src/views/CloudTasks.vue` 及其路由与侧边栏入口。
- **界面入口**：移除「同步到云端」「云端立即执行」按钮（`TokenManager.vue`、`BatchDailyTasks.vue`）。
- **后端服务**：删除整个 `render-backend/`（Express + Supabase + node-cron）与 `deploy.cmd`。
- **后端保活**：删除 `.github/workflows/keep-awake.yml`。
- **后端依赖的测试**：删除 `test/apiKeyAuth.test.js`、`test/backendGameClient.test.js`；`test/bonProtocol.test.js` 改为只校验前端实现。
- **环境变量**：删除 `.env.example`（项目不再读取任何环境变量）。
- **容器编排**：`docker-compose.yml` 移除 backend 服务，`docker/dockerfile` 移除后端依赖复制，`docker/nginx.conf` 移除后端反代段。
- **脚本**：`package.json` 移除 `postinstall`、`start`，lint/format 不再包含 `render-backend`。

### 安全

- 随后端一并移除的是此前硬编码在前端的共享 API Key 与其指向的后端地址；该类凭据不再随构建产物分发。

### 说明

- 本地定时任务（浏览器内 cron 调度）保持不变，页面关闭后不再执行，此为设计边界。
- 如需在新设备使用，走「导出配置 / 导入配置」的手动迁移。

## [2.2.0] - 2026-12-10

### 安全

- **调试接口加固**：`/api/debug/ws-test` 与 `/api/debug/real-token` 原先注册在 API Key 中间件之前，可被未授权调用并触发真实账号连接。现改为默认关闭（`ENABLE_DEBUG=true` 才启用），且必须携带与 `/api` 其余路由一致的 API Key。

### 部署

- **GitHub Pages 支持**：新增 `.github/workflows/pages.yml`，推送到 `main` 自动构建并发布到 `https://<user>.github.io/kkkkkko/`。
- **子路径适配**：新增 `scripts/prepare-pages.mjs`，构建后重写模板中 74 处 `/icons/`、`/team/` 等绝对路径；构建使用 `--base=/kkkkkko/`。
- **SPA 回退**：部署时复制 `index.html` 为 `404.html`，并为 Pages 生成 `.nojekyll`、剔除仅 Cloudflare 需要的 `_worker.js`。
- **路由 base**：`createWebHistory()` 改为 `createWebHistory(import.meta.env.BASE_URL)`，根路径部署行为不变。

### 修复

- `index.html` 的 favicon 指向不存在的 `/vite.svg`，改为 `public/xiaoyugan.png`。

## [2.1.0] - 2026-12-10

### 仓库与发布工程

- **文档入库**：修正 `.gitignore` 中误将 `*.md` 全部忽略的规则，README、CHANGELOG 与 `docs/` 现可正常纳入版本管理。
- **README 重写**：补充免责声明、真实目录结构、环境变量表、四条部署路径与协议升级步骤，移除与代码不符的内容。
- **环境变量样例**：新增 `.env.example`（前端）与 `render-backend/.env.example`（后端），避免新环境因缺少配置启动失败。
- **Docker 修复**：`docker/dockerfile` 基础镜像由不存在的 `nginx:xyzw` 改为多阶段构建（Node 构建 + `nginx:alpine` 托管）。
- **代理修复**：`docker/nginx.conf` 补齐 `/api/hortor*`、`/api/weixin*` 四段反代，解决 Docker 部署下扫码与手机号登录 404 的问题。
- **编排文件**：新增根目录 `docker-compose.yml` 与 `render-backend/Dockerfile`，支持一键本地部署。
- **编辑器配置**：修复 `.vscode/settings.json` 中的 JSON 语法错误（末尾多余逗号）。

### 移除

- 个人收款码图片不再纳入仓库（已从版本控制移除，本地文件保留）。

## [2.0.0] - 2024-01-20

### 🎉 重大更新 - Token管理系统重构

#### ✨ 新增功能
- **Base64 Token导入**: 支持多种格式的Base64编码Token解析
- **可视化Token管理**: 名称-Token列表形式管理多个游戏角色
- **WebSocket连接管理**: 自动建立和监控WebSocket连接状态
- **批量操作功能**: 导入/导出、清理过期Token等批量功能
- **响应式Token界面**: 完美适配桌面和移动设备的Token管理界面

#### 🗑️ 移除功能
- **登录注册系统**: 完全移除传统的用户认证流程
- **用户管理**: 不再需要用户账户系统
- **API依赖**: 移除所有后端接口依赖

#### 🔄 重大变更
- **入口页面**: 从登录页面改为Token导入页面 (`/tokens`)
- **路由结构**: 重构路由，旧路由自动重定向到Token管理
- **数据结构**: 全新的Token数据结构，支持自定义名称和完整信息
- **访问控制**: 基于Token存在性而非用户认证状态

#### 🛠️ 技术改进
- **本地存储**: 所有数据完全本地化存储
- **智能解析**: 自动识别和解析各种Base64格式
- **连接监控**: 实时WebSocket连接状态显示
- **容错处理**: 完善的错误处理和用户提示

#### 📱 用户体验
- **简化流程**: 无需注册登录，直接导入Token使用
- **直观管理**: 卡片式Token列表，状态一目了然
- **快速操作**: 一键选择、连接、管理Token
- **数据安全**: 本地存储，Token信息脱敏显示

---

## [1.x.x] - 历史版本

### 特性
- 基于用户认证的传统系统
- API接口依赖的数据管理
- 游戏角色CRUD操作
- 日常任务管理功能

---

## 升级指南

### 从1.x版本升级到2.0
1. **数据迁移**: 
   - 导出现有游戏角色数据
   - 获取每个角色对应的Token
   - 将Token转换为Base64格式后导入新系统

2. **使用变更**:
   - 不再需要注册登录
   - 直接访问 `/tokens` 页面导入Token
   - 通过Token名称管理多个游戏角色

3. **功能对照**:
   - 游戏角色管理 → Token管理
   - 用户认证 → Token导入
   - 角色选择 → Token选择

### 兼容性说明
- 旧版本路由会自动重定向到新系统
- 本地存储数据需要手动迁移
- WebSocket连接方式保持兼容