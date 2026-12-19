# AGENTS.md — ME 智能体平台

> 项目知识核实日期：2026-12-16（全栈服务端位于 `packages/webapp`，包名 `@repo/webapp`，已迁移为 TanStack Start + Vue 3 + 原生 TanStack Start Server Routes API、PostgreSQL `pgvector` RAG、持久化后台任务 `background_jobs` 与完整计费退款闭环）。本文是后续代理的工作入口，不是运行验证报告。
> 优先使用本文定位相关模块，再读本次修改涉及的实现；不要每次重新扫描整个仓库。
> 当代码与本文或 README 冲突时，以当前源码、包脚本和配置为准，并在相关任务中更新本文。

## 1. 工作方式与边界

- 默认使用中文沟通。先理解用户要的是分析还是修改；分析任务不顺手改业务代码。
- 开始先检查 `git status --short`，保留已有未提交修改。不要重置、覆盖或把无关变更一起提交。
- 使用 pnpm workspace，不混用 npm/yarn 安装，不为了排障无差别升级依赖或重建锁文件。
- 按任务范围查找文件，排除 `node_modules`、`.git`、`.tanstack`、`.nuxt`、`.output`、`dist`；在 Windows PowerShell 中勿对根目录直接使用 `Get-ChildItem -Recurse -Exclude`（会先遍历 `node_modules`），优先 `git grep`、`git ls-files` 或限定子目录查找。
- 环境配置优先阅读 `packages/webapp/.env.example` 与 `packages/mobile/.env.example`；不要把实际密钥、令牌、连接串或用户数据写入文档与日志。
- 数据库迁移、种子、支付、外部模型调用都可能有真实副作用；不要把它们当作无副作用的代码检查。
- 仅文档修改不需要启动应用、安装依赖、访问外部服务或迁移数据库。结尾说明实际验证了什么、未验证什么。
- 本仓库可在 Windows 上工作；工具的 shell 可能是 Windows PowerShell 5.1 而非 Bash。不要假设 `&&`、POSIX 路径或 `rg`/`grep` 可用。

## 2. Monorepo 结构与技术边界

ME 是智能体对话平台。Web 与移动端共享业务契约与同一套全栈服务端 API，不是两个独立后端。

| 目录                       | 包名 / 职责与入口                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/webapp`          | `@repo/webapp`：TanStack Start (Vue 3) 全栈应用；`src/routes/` 是文件路由页面与 `api/**` Server Routes，`src/server/` 是 API 处理器与数据层 |
| `packages/mobile`          | `@repo/mobile`：Ionic 9 + Vue 3 + Vite 前端、Capacitor 9 壳；仅用户端（管理端只在 Web），调用 `@repo/webapp` 后端                           |
| `packages/commons`         | `@repo/commons`：精简共享包，保留 `contract/`、`markdown-export.ts` 与 `styles/`（Tailwind + DaisyUI 基础样式层）                           |
| `packages/console`         | `@repo/console`：基于 `@x18n/cli` 的多语言文案工具 + 运维 CLI 种子（纯 Node，无框架依赖）                                                   |
| `packages/config`          | `@repo/config`：ESLint、Prettier、Stylelint、Commitlint、TypeScript 共享配置（自带插件解析）                                                |
| `scripts`、`tools`         | 根构建/依赖脚本（`scripts/build.mjs`、`scripts/update.mjs` 等）与数据库/部署脚本（`tools/db/`、`tools/deploy/dockerfile`）                  |
| `.github/workflows/ci.yml` | CI 工作流（Lint / Icons check / Webapp & Mobile & Console Typecheck / Smoke test / Build / Console i18n check / 镜像推送）                  |

当前核心栈：Vue 3、TanStack Start (`@tanstack/vue-start`) + TanStack Router (`@tanstack/vue-router`) + TanStack Start Server Routes、Vite 8、Tailwind CSS 4、Nuxt UI 4（Vue 模式：`@nuxt/ui/vite` + `@nuxt/ui/vue-plugin`）、Ionic 9 / Capacitor 9、TanStack AI（`@tanstack/ai` + `@tanstack/ai-vue` + `@tanstack/ai-openai` chat-completions 兼容适配器 + `@tanstack/ai-mcp`，服务端 AG-UI SSE `chat()` + `toServerSentEventsResponse`）、Better Auth 1.7、Drizzle ORM 0.45、PostgreSQL + `pgvector` (`postgres`)、Redis (`redis`)。附件模块使用 `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` + `@aws-sdk/s3-presigned-post`（S3 协议，兼容 RustFS / MinIO）。已移除 `hono` 依赖。

**共享契约与 `@repo/commons` 边界：**

- 真实导出入口（见 `packages/commons/package.json` `exports`）：
    1. `./contract`（`packages/commons/src/contract/index.ts`）：业务代码通过 `@commons/contract` 引用（接口类型、错误归一化、金额/日期/配额/主题预设、订单/徽章映射、`matchesAgentCategory` 两端共用的智能体分类匹配）。
    2. `./markdown-export`（`packages/commons/src/markdown-export.ts`）：通过 `@commons/markdown-export` 引用（Web `ChatPane.vue` 与 Mobile `ChatView.vue` 共用；导出文案由调用方经 `labels` 传入）。
    3. `./styles/core.css`（`packages/commons/src/styles/core.css`）：唯一共享样式来源，包含 `--app-*` 设计令牌、浅/深色与品牌色切换、基础元素样式、以及全部 `app-` 前缀语义类（`app-bg-*`、`app-text-*`、`app-border-*`、`app-hover-*`、`app-safe-*` 等；Markdown 渲染由 `markdown.css` 的 `.markdown-body` 提供）。不再扩展 Tailwind 工具类，自定义类统一 `app-` 前缀。
    4. `./styles/daisyui.css`（`packages/commons/src/styles/daisyui.css`）：DaisyUI 插件加载（`themes: false`）与 `--color-*` 主题变量桥接。
- **contract 必须保持零 DOM 引用**：服务端 `import type` 或运行时引用时不能依赖浏览器 DOM 类型，否则无 DOM lib 的 tsconfig 会报错。
- Web 别名在 `packages/webapp/vite.config.mjs` 与 `packages/webapp/tsconfig.json`：`~/`、`@/` 指向 `packages/webapp/src/`，`@commons*` 指向 `packages/commons/src` 对应入口。
- Mobile 别名在 `packages/mobile/tsconfig.json`：`@/*` → `packages/mobile/src/*`，`@commons/*` → `packages/commons/src/*`。

## 3. 常用命令与验证边界

以下命令从仓库根目录执行。根 `package.json` 的 `packageManager` 为 `pnpm@12.29.0`。

| 命令                                            | 实际作用 / 前提                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm install`                                  | 安装 workspace 依赖；可能修改锁文件                                                              |
| `pnpm webapp:start`                             | 启动 TanStack Start 开发服务（`vite dev --port=3000`），默认端口 3000                            |
| `pnpm webapp:build`                             | 生产构建（`vite build && vue-tsc --noEmit` → `packages/webapp/dist`；会更新 `routeTree.gen.ts`） |
| `pnpm --filter @repo/webapp start`              | 生产运行 `node scripts/serve.mjs`（服务已构建的 `dist/`，不自动读取 `.env`）                     |
| `pnpm mobile:start` / `pnpm mobile:build`       | 启动移动端 Vite dev / 执行 `vue-tsc && vite build`                                               |
| `pnpm typecheck`                                | 依次执行 `@repo/commons` → `@repo/webapp` → `@repo/mobile` → `@repo/console` 类型检查            |
| `pnpm lint`                                     | ESLint（覆盖 webapp src/scripts、mobile、commons、console、根 scripts）                          |
| `pnpm test`                                     | 执行 `smoke-test.ts`（冒烟测试，含 DB 不可用时自动跳过库查询段）；已无集成测试脚本               |
| `pnpm --filter @repo/webapp smoke-test`         | 仅运行冒烟测试（DB 不可用时自动跳过库查询段，适合无 DB CI 环境）                                 |
| `pnpm --filter @repo/webapp icons`              | 重新生成 `src/utils/app-icons.ts` 内联图标表                                                     |
| `pnpm --filter @repo/webapp icons:check`        | 检查 `app-icons.ts` 与生成脚本是否一致                                                           |
| `pnpm webapp:db:generate`                       | 根据 `src/server/db/schema.ts` 生成 Drizzle 迁移文件，会写文件                                   |
| `pnpm webapp:db:migrate`                        | 向目标数据库应用迁移，会修改数据结构                                                             |
| `pnpm webapp:db:seed`                           | 执行 `src/server/db/seed.ts`，会写入数据库；管理员密码直接读取 `ADMIN_INITIAL_PASSWORD` 配置     |
| `pnpm webapp:init`                              | 依次执行 `webapp:db:migrate` + `webapp:db:seed`（非只读检查）                                    |
| `pnpm webapp:auth:secret`                       | 运行 `better-auth secret` 生成会话密钥                                                           |
| `pnpm console:start`                            | 运行 Console CLI（`tsx src/cli.ts`，支持 `--locale=zh-CN` 或 `CONSOLE_LOCALE`）                  |
| `pnpm console:i18n` / `pnpm console:i18n:check` | x18n 文案状态 / 校验                                                                             |

- `pnpm format` 是全仓库 `prettier --write`，`pnpm stylelint` 带 `--fix`；优先用 `pnpm exec prettier --check <文件>` 校验单文件。

## 4. 环境、运行入口与 API Server Routes 分发层

### 环境变量与启动闸门

- 配置示例见 `packages/webapp/.env.example` 与 `packages/mobile/.env.example`。
- 核心环境变量：`POSTGRES_URL`、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`、`REDIS_URL`、`NUXT_DEEPSEEK_API_KEY`（兼容 `DEEPSEEK_API_KEY`）、`ADMIN_EMAIL`、`ADMIN_INITIAL_PASSWORD`、`CORS_ORIGINS`、`TRUSTED_PROXIES`（可选，Better Auth 反代 IP/CIDR 白名单）、`ALLOW_PRIVATE_OUTBOUND`、`WECHAT_OAUTH_*`、`WECHAT_PAY_*`、`MOCK_PAY_ENABLED`、`MOBILE_APP_URL`；调优项：`DB_POOL_MAX`、`DB_IDLE_TIMEOUT_SEC`、`DB_CONNECT_TIMEOUT_SEC`、`DB_STATEMENT_TIMEOUT_MS`、`LOG_LEVEL`（`debug|info|warn|error`，默认 `info`；test 环境 `warn`）。
- 生产入口 `pnpm --filter @repo/webapp start`（`packages/webapp/scripts/serve.mjs`）**不会自动读取 `.env`**；`serve.mjs` 会把 `req.socket.remoteAddress` 通过 `Symbol.for('me.remoteAddress')` 附着在 Web `Request` 上供 `client-ip.ts` 读取，并在缺少 `x-forwarded-for`/`cf-connecting-ip`/`x-real-ip` 时用 socket 地址补齐 `x-forwarded-for` 供 Better Auth 限流按真实客户端分桶；静态文件仅对 `/assets/*` 用一年 immutable 缓存（根路径文件 5 分钟缓存），并做 URL 解码、NUL 检查与带分隔符的根目录前缀校验；同时在 `globalThis[Symbol.for('me.shutdownHooks')]` 注册 `http:server` 关闭钩子（先关 HTTP 再关 DB/Redis）。
- `packages/webapp/src/server.ts` 在模块初始化时执行：
    1. `runBootstrap()`（`src/server/bootstrap.ts`）：
        - `runEnvGuard()` 调用同文件（`src/server/bootstrap.ts`）内的 `auditEnv()`，仅审计 `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` / `POSTGRES_URL`；`seed.ts` 首次创建管理员时直接读取 `ADMIN_INITIAL_PASSWORD`，不做占位符或长度校验。
        - `startProcessGuards()`：监听未捕获异常与优雅退出并注册 `db:close` / `redis:close` 资源关闭钩子；`ensureSystemSettingsLoaded()` 加载 `system_settings`；`startOrderCleanupSchedule()` 每 15 分钟关闭过期未支付订单。
        - `startJobWorkerSchedule()` 每 30 秒 drain `background_jobs`；启动 5 秒后执行 `recoverExpiredJobs()` + `drainJobs()` 恢复租约过期任务；`registerKnowledgeJobHandlers()` 注册知识库任务处理器。
        - 统一优雅关闭由 `runGracefulShutdown(signal)` 按 `http` → `resource` 阶段执行钩子，`installShutdownSignalHandlers()` 全局只安装一次 SIGTERM/SIGINT 处理。
    2. `withRequestContext()`（`src/server/request-context.ts`）：基于 `AsyncLocalStorage` 保存当前请求供 `client-ip.ts` 读取；`withRequestContextless()` 让后台任务脱离请求上下文。SSR 首屏的 API 数据由 `server/fns/data.ts` 的 server function 通过 `apiFetchServer()` 直接进程内分发。
    3. `fetchHandler` 将所有请求（含 `/api/**` 与页面）交给 TanStack Start `createStartHandler(defaultStreamHandler)`，API 由 `src/routes/api/**` 的 server route handlers 原生处理。

### 原生 TanStack Start Server Routes（`src/routes/api/**` & `src/server/services/`）

- 已移除 Hono 与旧 `h3` 兼容层：`packages/webapp/src/routes/api/**` 下每个文件都用 `createFileRoute('/api/...')({ server: { handlers } })` 声明 server route，client 路由树会由 Start 插件自动裁剪仅含 `server` 的子树。
- API 路由定义完全采用文件路由：每个 `src/routes/api/**/*.ts` 直接通过 `apiHandlers({ GET, POST, ... })` 绑定对应 HTTP 方法处理器，处理器为具名函数，实现在 `src/server/services/{auth,public,chat,conversations,attachments,billing}.ts` 与 `services/admin/*.ts`；不存在集中式 `ApiRouteMap` 路由表。
- 进程内分发（server function / 冒烟测试）不维护独立清单：`src/server/api-dispatcher.ts` 在 Vite/生产构建环境用 `import.meta.glob('../routes/api/**/*.ts', { eager: true })` 收集所有具体路由模块的 `Route.options.server.handlers`，在 tsx/Node 环境自动回退为扫描 `src/routes/api/**` 后动态 `import()`；按文件路径段匹配（静态段优先、`$param` 解码）并调用对应方法 handler，保留 `/api/auth`、`/api/auth/*` 的 `betterAuthHandlers` 兜底与未匹配 404。新增接口只需写 `src/routes/api/**/*.ts` + `src/server/services/**`，无需运行生成命令。
- 客户端 `$fetch`（`src/lib/http.ts`）只在浏览器执行；SSR 阶段的路由守卫会话探测（`src/lib/app-state.ts` 的 `resolveClientSession()`）直接调用 `getServerSession()` server function 读取当前请求会话，不发起相对 URL HTTP 请求。
- `src/server/utils/api-route.ts` 提供 `apiHandlers`：按方法匹配、`OPTIONS` 直接返回 CORS 预检 204、未声明方法返回统一 JSON 404，并统一执行 `ensureSystemSettingsLoaded`、错误 JSON 序列化、CORS 响应头、`x-request-id` 与访问日志；`src/server/utils/api-context.ts` 提供 `ApiContext`（`req.raw/method/url/header/query/param`、`json/text/html/redirect/header`），不依赖框架上下文。
    - **CORS 与 Origin 校验**：`src/server/utils/cors.ts` 的 `buildOriginAllowList()` 统一生成白名单（`CORS_ORIGINS` 剔除 `*` 并去掉尾斜杠 + `BETTER_AUTH_URL` + 默认开发/原生壳来源），CORS 与 Better Auth `trustedOrigins` 共用；仅匹配白名单才返回 `Access-Control-Allow-Origin`；`OPTIONS` 直接 204；暴露 `set-auth-token`、`x-conversation-id`、`x-request-id`。`isAuthOriginAllowed()` 校验认证类写请求 Origin（无 Origin 的移动端/非浏览器放行，有 Origin 必须命中白名单），在 `services/auth.ts` 的 `betterAuthHandlers` 与进程内分发器中统一执行。
    - **Better Auth**：`/api/auth/wechat{,/callback,/status}` 静态 server route 优先于 `/api/auth/$` 通配；`/api/auth` 与 `/api/auth/$` 通过 `services/auth.ts` 的 `betterAuthHandlers` 转发到 `auth.handler(c.req.raw)`，确保微信 OAuth 扩展端点不被 Better Auth 通配接管。`resolveAuthSecret()` 在 production 缺失 `BETTER_AUTH_SECRET` 时抛错，开发/测试环境生成进程级随机密钥。`advanced.ipAddress` 固定按 `cf-connecting-ip` → `x-real-ip` → `x-forwarded-for` 读取客户端 IP，可选 `TRUSTED_PROXIES` 配置可信反代 CIDR。
    - **错误契约与访问日志**：所有业务与校验异常通过 `src/server/utils/errors.ts` 构造 `ApiError`（带 `.statusCode` / `.statusMessage`），由 `api-route.ts` 的 `executeApiHandler` / `errorResponse` 统一返回 `{ statusCode, statusMessage, stack: [], data? }` JSON；未匹配的 `/api/**` 由 `src/routes/api/$.ts`（及 `index.ts`）调用 `apiNotFoundHandlers()` 返回 404 JSON。`executeApiHandler` 为每个请求生成 `x-request-id`，并通过 `src/server/utils/logger.ts` 输出结构化 JSON 访问日志（`requestId/method/path/status/durationMs`，按 `LOG_LEVEL` 过滤）；服务端除 `seed.ts` 外统一使用 `logger`。
    - **请求体与真实 IP**：`src/server/utils/request-body.ts` 基于 `WeakMap<Request, Buffer>` 封顶并缓存原始字节流（`readCappedBodyBytes` / `readCappedJsonBody` / `readOptionalJsonBody` / `readCappedMultipart`），防止 chunked 大请求内存溢出或流重复消费；`client-ip.ts` 统一从代理头与 socket `remoteAddress` 提取客户端 IP。
    - **路由分布**（处理器实现在 `src/server/services/**`，由 `src/routes/api/**` 对应文件直接绑定）：
        - `services/auth.ts`：`/api/auth/wechat{,/callback,/status}` 以及 Better Auth `/api/auth`、`/api/auth/*` 转发
        - `services/public.ts`：`/api/{health,system-settings,plans,me,agents,agents/:id,bulletins,news,news/:id,notifications*}`（`/api/health` 数据库不可用返回 503，模型未配置返回 200 + `degraded`；四项探测并发执行且经 `probeHealth()` 各自 2s 超时兜底，防止慢/挂起依赖超出 Docker 5s 探针）
        - `services/chat.ts`：`/api/chat`、`/api/completion`
        - `services/conversations.ts`：`/api/conversations{,/:id,/:id/messages}`
        - `services/attachments.ts`：`/api/attachments{,/upload-config,/presign,/complete,/chat-parts,/:id,/:id/raw,/:id/url}`
        - `services/billing.ts`：`/api/billing/{membership,orders,orders/:orderNo,orders/:orderNo/mock-pay}` 及 `/api/pay/notify/wechat`
        - `services/admin/*.ts`：`/api/admin/*`（含静态路由 `agents/auto-config`、`users/action`、`orders/clean-stale` 及动态路由 `orders/:orderNo/refund` 等，静态文件路由优先于 `$param` 动态段）；知识库文档上传大文档返回 202 + `jobId`、`POST .../reindex` 默认异步入队 202，`GET .../reindex?jobId=` 查询任务状态（校验 kbId 归属）

### 危险脚本

- **禁止自动执行 `scripts/update.mjs`**；**禁止常规执行 `tools/db/init.sql`**（含 `DROP DATABASE`）；不要用 `DROP SCHEMA ... CASCADE` 修复迁移报错。

## 5. Web / Mobile / Console 实现约定

### Web 端路由、主题与引导层（`packages/webapp/src/`）

- **TanStack 文件路由**：页面 `*.ts` + `*.component.vue`，无 `definePageMeta` 残留：
    - 根路由：`__root.ts` 将 `loaderData.settings.themeMode` 动态注入内联主题脚本（读写 `data-me-color-mode`，与 `src/lib/theme.ts` 一致），并在 `getServerBootstrap()` 中同步预取已登录用户的未读通知数 `unread`（初始化 `_app.component.vue` 的 `shell-unread` 角标）；`__root.component.vue` 在 SSR 阶段把 `body` 渲染为 `app-theme-<brand>`，客户端由 `applyBrandToDocument()` 同步（共享 `core.css` 通过 `body.app-theme-*` 切换主色，不再使用 `html[data-brand]`）。
    - Auth/Admin 布局：`_app/_auth.ts` 与 `_admin.ts` 的 `beforeLoad` 负责鉴权；`/`, `/chat`, `/chat/$agentId`, `/news`, `/news/$id`, `/pricing`, `/attachments`, `/profile` 均配 `loader` 通过 `server/fns/data.ts` 做 SSR 首屏数据加载。
- **Web 端样式层**：`src/assets/css/main.css` 依次引入 Tailwind、共享 `core.css`、`daisyui.css`、`markdown.css` 与 `nuxt.css`（`@import '@nuxt/ui'` 并把 `--ui-*` / `--ui-color-*` 桥接到 `--app-*`）。两端均不再维护独立 `components.css`：组件外观由 Nuxt UI（Web）/ Ionic（Mobile）提供，业务模板只组合共享 `app-` 语义类（`app-text-strong` / `app-bg-surface-2` / `app-border-line` 等）与 Tailwind 工具类。`core.css` 通过 `@theme inline` 把字体、字号、行高、圆角、阴影接入 Tailwind 工具类；模板不要直接引用旧变量（`--surface` / `--brand-*` 等已不存在），也不要硬编码字号（`text-[11px]` 等改用 `text-xxs` / `text-xs`）。
- **Mobile 端样式层**：`src/theme/main.css` 声明 `@layer theme, base, ionic, components, utilities;` 并依次引入 Tailwind、共享 `core.css`、`daisyui.css`、`markdown.css`、`ionic.css`（Ionic 基础样式全部包在 `@layer ionic`，含 toolbar / content / tab-bar / input / searchbar / modal / spinner / item 对 `--app-*` 的变量桥接）；`@custom-variant dark` 在入口只声明一次。Mobile 业务优先使用 Ionic 组件。
- **Ionic 9 插槽写法（必守）**：`@ionic/vue@9.1.1` 的 `defineContainer` 只渲染默认插槽（`slots.default`），所有命名插槽的内容必须写在带原生 `slot` 属性的子元素上，例如 `<ion-buttons slot="start">`、`<ion-buttons slot="end">`、`<ion-refresher slot="fixed">`；禁止写成 `<template v-slot:start>` / `<template v-slot:end>` / `<template v-slot:fixed>`（会被静默丢弃：返回按钮、下拉刷新、头部入口和弹窗关闭按钮全部不渲染）。tab bar 仍用 `<ion-tab-bar slot="bottom">` 的普通元素写法。
- 用户外壳 `_app.component.vue` 为「顶部粘性导航（`h-16`）+ 居中主区（`max-w-7xl`）+ 页脚」，`< lg` 收进右侧 `USlideover` 抽屉；头部外观设置浮层使用 `UPopover`。
- 对话区 `ChatPane.vue` 与 Mobile `ChatView.vue`、共享样式层（`core.css` / `daisyui.css` / `markdown.css`）、两端适配层（`nuxt.css` / `ionic.css`）、x18n 等约定保持一致；Nuxt UI 图标通过 `vite.config.mjs` 的 `ui.icons` 映射到 `@iconify-json/mdi`；新增 `@iconify-json/mdi` 图标修改 `generate-icons.mjs` 的 `NAMES` 后运行 `pnpm --filter @repo/webapp icons`。
- **TanStack AI 聊天协议（两端一致，无 AI SDK 兼容层）**：服务端 `/api/chat` 以 AG-UI `RunAgentInput`（`agentId`/`conversationId` 走 `forwardedProps`）接收请求，`chat()` + `toServerSentEventsResponse` 输出 SSE；业务错误（限流/配额/权限/模型配置）走普通 JSON，客户端 `createChatClient`（`useTanStackChat.ts` 自动导入）包一层 `fetchClient` 解析 `statusMessage` 并合成 `RUN_ERROR` SSE 交给 `ChatClient` 的 `error` 状态。UIMessage parts 为 TanStack 结构（`text.content`、`thinking.content`、`image/document.source`、`tool-call`/`tool-result`），附件经 `/api/attachments/chat-parts` 返回 image/document parts 并在 `metadata` 保留 `filename`/`attachmentId`；`/api/chat` 可带 2–3 个历史 assistant parts（工具调用+结果）回放，Web `ChatPane.vue` 与 Mobile `ChatView.vue` 用 `markRaw` + `reactive` 包装 `ChatClient` 快照（`messages/status/error/stop/reload/send/dispose`），切换会话/智能体时先 `stop()` 再 `dispose()`。
- **Web 端用户交互约定**：不使用原生 `window.confirm` / `window.prompt`；确认与输入弹窗统一用自动导入的 `useConfirm()`（`src/composables/useConfirm.ts`，基于 `useOverlay` + `UModal`，对应 `ConfirmDialog.vue` / `PromptDialog.vue`），调用 `await confirmDialog(message, options)` 返回布尔、`await promptDialog(message, options)` 返回 `string | null`。通知站内链接用 SPA `navigate`，外链才 `window.open(..., '_blank', 'noopener')`；图标/预设文案随当前 locale 经 `presetText` / `presetLabelOf` 输出。
- **Mobile 端用户端路由与交互约定**：仅覆盖用户端（无管理端入口或管理员徽标，`adminBadge` 文案已移除）；路由为 `/tabs/{home,membership,me}`、`/chat/:agentId`、`/news`、`/news/:id`、`/notifications`、`/attachments`、`/orders`、`/wechat-callback`（非 Tab 页统一带 `IonBackButton`）。确认/输入用 `useDialog()`（`alertController` 的 `confirmDialog` / `promptDialog`，不使用原生对话框），轻提示用 `toast`；Web 站内路径经 `src/utils/nav-link.ts` 的 `resolveMobileInternalPath()` 映射到移动端路由，外链才 `window.open`。智能体广场与资讯页分类筛选分别用共享 `matchesAgentCategory` 与服务端返回的 `categories` 胶囊；对话页支持会话重命名（`PATCH /api/conversations/:id`）、删除与切换智能体（路由 `router.replace` 触发 `initForAgent`）。

## 6. 服务端业务模块与不变量

以下路径均相对于 `packages/webapp/`：

| 域 / 任务              | 首选入口文件                                                                                                                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API 分发与模块化路由   | `src/routes/api/**`、`src/server/api-{dispatcher,runtime}.ts`、`src/server/services/{auth,public,chat,conversations,attachments,billing}.ts`、`src/server/utils/{api-context,api-route,cors}.ts`                                                                                                    |
| 管理端模块化路由与归一 | `src/server/services/admin/{index,agents,knowledge-bases,storage,content}.ts`、`src/server/utils/admin-*.ts`                                                                                                                                                                                        |
| 数据库 Schema 与迁移   | `src/server/db/schema.ts`、`src/server/db/migrations/`（含 `0002_first_blockbuster.sql`、`0003_single_route_hardening.sql` 新增 `background_jobs` / 索引 / `messages.client_message_id`；`meta/` 下每个迁移均有对应 snapshot，冒烟测试校验最新快照与 schema 无待生成差异）、`src/server/db/seed.ts` |
| 持久后台任务           | `src/server/utils/jobs.ts`（租约 + `leaseToken`、`FOR UPDATE SKIP LOCKED` 领取、重试/恢复/结果）、`src/server/utils/knowledge-jobs.ts`（文档嵌入 / 重建索引处理器）                                                                                                                                 |
| RAG 向量检索与文档解析 | `src/server/utils/embedding.ts`、`src/server/utils/document-parser.ts`                                                                                                                                                                                                                              |
| 计费、支付与退款闭环   | `src/server/utils/billing.ts`、`src/server/utils/payments/{index,types,wechat,mock}.ts`                                                                                                                                                                                                             |
| 存储、安全与运行时防线 | `src/server/utils/{storage,raw-attachment,outbound,tools,mcp,providers,guard,request-body,client-ip,errors,logger}.ts`                                                                                                                                                                              |

### 关键业务不变量

1. **主对话链路（`src/server/services/chat.ts`）**：
    - 执行顺序：`requireUser` → `rateLimit` → Body 上限与 JSON 解析 → `sanitizeUserParts` + `ownedAttachmentIds`（无有效内容直接 400）→ 启用 agent 校验 → **会话归属(`403`)/智能体匹配(`400`)校验 + `resolveModel` 配置校验** → **`consumeChatQuota(userId)`** → 并发加载绑定能力 → 建会话/写消息事务 → 上下文窗口（24 条，TanStack UIMessage 经 `chat({ messages })` 转换）→ RAG 检索 → `toolDefinition().server()` 工具 + MCP 客户端 → `chat()`（AG-UI SSE `toServerSentEventsResponse`）+ `StreamProcessor` 边转发边累积 assistant parts 并落库、finally 释放 MCP 连接。
    - 校验会话归属与模型可用性置于扣额之前，防止跨智能体误传或未配置供应商误扣用户配额、残留空会话；防刷仍由前置每分钟 30 次 `rateLimit` 保障。
2. **RAG 与 pgvector（`embedding.ts` / `document-parser.ts` / `services/admin/knowledge-bases.ts`）**：
    - `kb_chunks.embedding` 为 PostgreSQL `vector` 列（允许为空以兼容无向量供应商），带 `vector_dims(embedding) = 1536` 与 `1024` 两个部分 HNSW 余弦索引（`kb_chunks_embedding_hnsw_1536_idx` / `_1024_idx`），其他维度（768/3072 等）回落精确向量扫描；无向量或维度不匹配时按库回退 Bigram 检索。
    - `document-parser.ts` 支持 `.txt` / `.md` / `.markdown` / `.csv` / `.tsv` / `.json` / `.html` / `.docx`（ZIP + XML）/ `.pdf`（FlateDecode + 文本流），拒绝含 NUL 字节的二进制内容。
    - 小文档（≤16 块）同步完成向量化（200）；大文档先落库为 `status = 'processing'`（202）并异步批量嵌入完成后置为 `ready`，管理端文档列表自动轮询状态。
3. **计费与商业退款闭环（`billing.ts` / `payments/*` / `services/admin/index.ts` / `services/billing.ts`）**：
    - `orders` 含 `refund_no`、`refund_reason`、`refunded_at`；`PaymentProvider` 定义可选 `refund()` 与 `queryRefund()`（`WechatPayProvider` 接入 `better-wechatpay` 退款与 `REFUND.SUCCESS`/`REFUND.CLOSED` 回调；`MockPayProvider` 同步退款）。
    - `POST /api/admin/orders/:orderNo/refund` 调用 `requestOrderRefund()`：校验仅 `paid` 订单可退、复用 `refundNo` 做渠道幂等（先原子写入 `refundNo`：无旧值用 `isNull(refundNo)`，渠道已 CLOSED/ABNORMAL 时允许以 `refund_no = 旧值` 为条件替换新号；Redis `SET NX PX` + token 校验释放做并发保护），退款成功后经用户级 `pg_advisory_xact_lock` 执行 `finalizeRefundedOrder()` 将订单置为 `refunded`、对应 `user_memberships` 置为 `revoked`，并沿会员生效时间链回拨后续叠加延期的会员记录。
    - `activateMembership` 仅以 `status = 'active'` 的当前会员记录作为续期基线；过期/已撤销记录不再被续期。
4. **存储与出站安全**：S3/SSRF/2GB 用户配额锁不变量保持不变；`outbound.ts` 的 `isPrivateAddress` 对 IPv6 先展开为 8 组再判定，覆盖回环、链路本地、唯一本地、组播及 IPv4 映射/兼容/NAT64/6to4 内嵌私网地址（防止 `::ffff:7f00:1` 等十六进制写法绕过），域名后缀检查同时拒绝 `localhost` / `.internal` / `.local` / `.home.arpa`；文件上传统一使用 `readCappedMultipart`，大小上限与 MIME 白名单经 `GET /api/attachments/upload-config` 下发（`maxFileSizeMb` / `relayMaxMb` / `allowedMimeTypes`），服务端 `isMimeAllowed` 与 `@commons/contract` 的 `isAttachmentMimeAllowed` / `validateAttachmentFile` 保持同一大小写/通配符规则，Web 与移动端上传前本地校验；`registerAttachmentWithinQuota` 在用户级 advisory lock 内结合 `(user_id, object_key)` 唯一索引幂等登记，S3 客户端按配置指纹缓存并在配置变更时销毁，强制删除存储配置时按该配置登记的附件 objectKey 精确批量删除（`deleteStorageObjectsByKeys` 并校验 `DeleteObjects` 的 `Errors`，不提供按桶/前缀清空的函数；删除事务内 `FOR UPDATE` 锁定配置后重查附件，force 模式补删并发新增的对象与元数据，非 force 模式有新附件则以 409 中止）；下载代理返回 `nosniff` 与 CSP `sandbox`。
5. **输入边界与附件上下文（`services/chat.ts`）**：客户端消息只采信最近 20 条用户消息且主键由服务端生成，客户端 id 仅合法格式保留为 `clientMessageId` 幂等键；会话不存在返回 404；仅最新用户消息内联图片/文档正文，历史附件一律转确定性文本占位摘要（不读取并发解析中的缓存），总读取预算 8MB；服务端请求通过 `chatParamsFromRequestBody` 校验 AG-UI `RunAgentInput`（agentId/conversationId 在 `forwardedProps`），以 AbortController 绑定请求 `abortSignal` + 首块/块间超时守卫。
6. **知识库后台任务与文档管理**：大文档（>16 块）异步入队 `kb:embed-document`，`POST .../reindex` 默认异步入队 `kb:reindex`（`sync=1` 才同步），任务在 `background_jobs` 持久化，领取使用 `attempts < maxAttempts` + 租约过期条件，续租返回 false 时停止并避免覆盖文档/任务状态；`GET .../reindex?jobId=` 同时校验任务类型与 `payload.kbId` 归属；`DELETE .../documents/:documentId` 的 `WHERE` 同时限定 `id` 与 `kbId`，跨知识库请求返回 404 且不删除文档；DOCX 解析对 ZIP 条目解压设 8MB 输出上限防 zip bomb。

## 7. 快速导航与最小阅读范围

- API / CORS / Auth 路由：`packages/webapp/src/routes/api/**` → `src/server/services/**`；适配/CORS/错误：`src/server/utils/{api-route,api-context,cors}.ts`；进程内调用：`src/server/api-dispatcher.ts`（自动发现 `src/routes/api/**`）。
- SSR / 主题 / 路由：`packages/webapp/src/server.ts` → `src/routes/__root.{ts,component.vue}` → `src/lib/{app-state,guards,http,theme}.ts`。
- 对话与 RAG：`src/server/services/chat.ts` → `src/server/services/admin/knowledge-bases.ts` → `src/server/utils/{providers,tools,mcp,embedding,document-parser}.ts`。
- 计费与退款：`src/server/utils/billing.ts` → `src/server/utils/payments/*` → `src/server/services/{billing,admin/index}.ts` → `src/routes/_admin/admin/orders.component.vue`。
- Web 全局确认/输入弹窗：`packages/webapp/src/composables/useConfirm.ts` → `src/components/{ConfirmDialog,PromptDialog}.vue`；Mobile 对话框：`packages/mobile/src/composables/useDialog.ts` → `src/utils/nav-link.ts`（站内链接映射）→ `src/views/{OrdersView,ChatView}.vue`。
- 日志与后台任务：`src/server/utils/{logger,jobs,knowledge-jobs}.ts` → `src/server/bootstrap.ts`；冒烟测试：`packages/webapp/scripts/smoke-test.ts`。
- 维护本文仅记录稳定事实、入口路径、真实约束，不写入临时报错或密钥；文档修改后执行 `git diff --check`。
