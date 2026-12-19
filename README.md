# ME 智能体平台

基于 TanStack Start (Vue 3) 的智能体对话平台：Web（Nuxt UI，管理端 + 用户端）与移动端（Ionic + Capacitor，仅用户端）共用一套后端，支持自定义模型供应商、可配置
Skill 工具、MCP 服务器接入、RAG
知识库与智能体自治配置，构成完整的 ReAct Agent；可作为后续智能体应用的基礎开发平台。

## 架构

```
packages/
  webapp/    TanStack Start (Vue 3) 全栈（SSR 页面 + TanStack Start Server Routes API）
    src/
      server/
        services/       具名 API 处理器实现（auth/chat/conversations/attachments/billing + admin/*）
        utils/          db(drizzle)/auth/providers/skills/mcp/embedding(pgvector)/document-parser
        fns/            server functions（SSR 数据加载）
        api-dispatcher.ts 进程内 API 分发（自动发现 src/routes/api/** 文件路由，供 server function / 冒烟测试复用）
        utils/api-route.ts / api-context.ts / cors.ts  Start Server Route 适配、上下文与 CORS/错误处理
        db/schema.ts    全部表定义（drizzle-orm + PostgreSQL + pgvector）
      routes/           TanStack 文件路由：页面（/login /register /chat /profile /admin/*）与 api/** Server Routes
      lib/              路由/主题/i18n/状态/$fetch 兼容层
      components/       ChatPane / ChatMessage（Comark markdown + json-render 生成式 UI）等
  mobile/    Ionic 9 + Capacitor 9，仅用户端（/tabs/{home,membership,me}、对话、资讯、通知、附件、订单），vite dev proxy 指向 webapp
  commons/   共享契约（src/contract）、Markdown 导出（src/markdown-export.ts）、Markdown 消毒插件（src/markdown-security.ts）与基础样式（src/styles/）
  config/    eslint/prettier/stylelint/tsconfig 共享配置
```

## 主题与多端一致性

- **共享核心样式**：`packages/commons/src/styles/` 保存三个文件：
  `core.css`（`--app-*` 设计令牌、浅/深色与品牌色切换、基础元素样式、全部 `app-` 前缀语义类，并通过 `@theme inline` 接入 Tailwind 字号/圆角/阴影）、
  `daisyui.css`（DaisyUI 插件加载 + `--color-*` 变量桥接）与 `markdown.css`（基于 `--app-*` 的 Markdown 正文样式）。
  两端均不再维护独立 `components.css`，业务模板只组合共享语义类与组件库提供的组件。
- **主题切换**：浅色 / 深色 / 跟随系统 + 灰 / 红 / 黄 / 绿 / 蓝 / 紫六套品牌色，Web 与移动端共用
  `--app-*` 令牌（表面 / 文本 / 描边 / 主色 / 圆角 / 阴影 / 字号）。Web 端通过 `body.app-theme-*`
  切换主色（`src/lib/theme.ts` 驱动，SSR 输出 `<body class="app-theme-*">`），Mobile 端通过 `html[data-brand]` 切换，`core.css` 同时匹配两种入口；Web 品牌 cookie 为 `me_theme_brand`、Mobile 主题 localStorage 键为 `me_theme`（均带旧 `ee_*` 键读取回退与写回迁移）。
- **Markdown 安全基线**：两端所有 `<Markdown>` 渲染点统一经 `@commons/markdown-security` 的 `secureMarkdownPlugins()` 取插件列表（`@comark/vue/plugins/security` + 屏蔽 `script`/`iframe`/`meta`/`base`/`svg`/`form` 等标签），不要手写裸 `jsonRender()` 插件数组。
- **组件库适配层**：Webapp `src/assets/css/main.css` = Tailwind + `core.css` + `daisyui.css` + `markdown.css` + `nuxt.css`
  （`@import '@nuxt/ui'` 并桥接 `--ui-*` / `--ui-color-*` 变量，图标映射到 `@iconify-json/mdi`）；
  Mobile `src/theme/main.css` = `@layer theme, base, ionic, components, utilities;` + Tailwind + `core.css` + `daisyui.css` + `markdown.css` + `ionic.css`
  （Ionic 基础样式包在 `@layer ionic`，组件变量桥接到 `--app-*`）。Web 优先使用 Nuxt UI 组件，Mobile 优先使用 Ionic 组件。
- **接口契约**：两端接口类型、错误文案归一化（`extractApiError`）、金额/日期/额度格式化都来自
  `packages/commons/src/contract/index.ts`（两端通过 `@commons/contract` 引用），避免 Web 与移动端解析同一接口时字段不一致。
- **移动端样式**：`packages/mobile` 通过 `@tailwindcss/vite` 接入 Tailwind v4，并与 Web 共用 `core.css` 与 `daisyui.css`；
  Ionic 组件（toolbar / content / tab-bar / input / searchbar / modal / spinner）在 `src/theme/ionic.css` 中映射到同一套 `--app-*` 令牌。
- **移动端鉴权**：浏览器与开发环境走同源 cookie；原生壳使用 better-auth bearer 插件，
  微信回跳地址为 `<MOBILE_APP_URL>wechat-callback#token=...&state=...`（`state` 为 App 发起登录时生成的客户端 nonce，回调页比对本地记录不符则不保存 token），token 存 localStorage（`me_mobile_token`）后由
  `src/api/client.ts` 统一附加 `Authorization`。打包原生 App 时用 `VITE_API_BASE` 指向远端后端。
- **端职责与交互边界**：Web 保留 `/admin/*` 管理端与用户端；Mobile 仅用户端，不暴露管理端入口。两端均不使用原生
  `window.confirm` / `window.prompt`：Web 统一走 `useConfirm()`（Nuxt UI `UModal`），Mobile 统一走 `useDialog()`（Ionic `alertController`）；
  站内通知/公告链接在 Web 走 SPA 导航，在 Mobile 经 `src/utils/nav-link.ts` 映射到移动端路由；智能体分类筛选两端共用 `@commons/contract` 的 `matchesAgentCategory`。

## 快速开始

```bash
# 1. 依赖
pnpm install

# 2. 数据库（PostgreSQL，本地实例）
#    创建库后执行迁移
pnpm webapp:db:generate
pnpm webapp:db:migrate

# 3. 配置环境
cp packages/webapp/.env.example packages/webapp/.env
#    填 POSTGRES_URL / BETTER_AUTH_SECRET（openssl rand -base64 32）/ NUXT_DEEPSEEK_API_KEY

# 4. 启动
pnpm webapp:start      # http://localhost:3000
pnpm mobile:start      # Ionic dev，/api 代理到 3000

# 5. 管理后台
#    注册的第一个用户默认 role=user，用 SQL 提升为 admin 后即可进入 /admin：
#    update "user" set role='admin' where email='you@example.com';
```

## 生产部署注意

- `pnpm webapp:build` 产物位于 `packages/webapp/dist`；`node scripts/serve.mjs` 不读取 `.env`，需用 pm2/docker 注入
  `POSTGRES_URL`、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`、`NUXT_DEEPSEEK_API_KEY`；未显式设置 `NODE_ENV` 时按 `production` 运行，进程时区固定 `UTC`
- **密钥必须替换**：`src/server/bootstrap.ts` 的启动闸门会拒绝在生产环境使用 `.env.example` 里的占位符、历史示例密钥或短于 32 字符的
  `BETTER_AUTH_SECRET` 启动，请用 `openssl rand -base64 32` 生成；首次 seed 创建管理员时直接使用 `ADMIN_INITIAL_PASSWORD` 配置；
  `pnpm webapp:db:seed` 默认只补空缺，不覆盖已有的套餐/技能/工具/智能体/知识库，确需覆盖时在其后追加 `-- --force`
- 跨域来源通过 `CORS_ORIGINS`（逗号分隔）配置，同时作用于 better-auth `trustedOrigins` 与
  `src/server/utils/cors.ts` 的 CORS 处理（两者共用同一份白名单，`*` 因需携带凭据会被忽略；生产环境不再默认放行 `http://localhost:*`）；
  认证写请求同样校验 Origin 白名单。部署在反向代理后时请配置 `TRUSTED_PROXIES`（逗号分隔的 IP/CIDR，把全部反代/负载均衡网段列上）：
  对端在名单内才读取 `cf-connecting-ip` → `x-forwarded-for`（自右向左剥离可信跳）→ `x-real-ip`，对端不在名单内按直连计；
  未配置时，对端是公网地址则忽略全部转发头，对端是本机/内网代理才取 `x-real-ip` 或 `x-forwarded-for` 最右值。
  `.env` 里的 `ALLOW_PRIVATE_OUTBOUND=true` 才会放行 HTTP 工具访问内网（默认拒绝，防 SSRF）
- 模拟支付（`MOCK_PAY_ENABLED`）：`true` 开启，`false` 关闭，未设置时仅 `NODE_ENV=development` 且微信支付未配置才自动兜底；
  生产环境即使开启也仅管理员可下单与调用 `/mock-pay`，套餐页渠道列表不暴露 mock
- 服务端日志为结构化 JSON（默认 info，可用 `LOG_LEVEL` 调整），每个 API 响应带 `x-request-id`；数据库连接池与超时可用
  `DB_POOL_MAX` / `DB_IDLE_TIMEOUT_SEC` / `DB_CONNECT_TIMEOUT_SEC` / `DB_STATEMENT_TIMEOUT_MS` 调整
- 向量检索基于 PostgreSQL `pgvector` 与 HNSW 部分索引，需要「支持 /embeddings 的供应商」（OpenAI / 通义 / 自建网关）；若无嵌入供应商或维度不一致，自动降级为 Bigram 关键词检索，可在管理端「知识库 → 重建索引」重算向量（默认异步入队为 `background_jobs` 持久任务，接口返回 202 + `jobId` 供轮询）
- 健康检查 `GET /api/health`：数据库不可用时返回 503，模型未配置为 200 + `degraded`，全部就绪为 200 + `healthy`
- better-auth 已启用限流（登录/注册 20 次/分钟）；移动端原生壳的 origin
  （`capacitor://localhost` / `https://localhost`）已在 `trustedOrigins` 放行
- 附件上传上限与 MIME 白名单由服务端 `GET /api/attachments/upload-config` 下发（来自默认存储配置 `maxFileSizeMb` / `allowedMimeTypes`），Web 与移动端在上传前用同一套 `@commons/contract` 规则本地校验；直传（`POST /api/attachments/presign`，默认签发带 `content-length-range` 的 POST policy）会在 `attachment_uploads` 台账中登记并在签发时预留配额，`POST /api/attachments/complete` 只认该用户仍在有效期内的台账记录，过期未完成的记录由后台清理并删除对象
- 对话限制：每分钟 30 次/用户；单条用户文本上限 16K 字符（超出 413）；上下文窗口最多 24 条消息、96K 字符预算；同一用户同时最多 3 条在途对话流；`/api/chat` 在请求断开（`serve.mjs` 联动 `res close`）时中止上游模型流并落库已产出部分
- 会话 Cookie / 主题偏好：Web 品牌 cookie `me_theme_brand`，Mobile 主题键 `me_theme`、token 键 `me_mobile_token`（旧 `ee_*` 键读取时自动迁移）

## 开发与 CI

```bash
pnpm run lint        # eslint（webapp / mobile / commons / console / scripts）
pnpm run typecheck   # commons + webapp + mobile + console 类型检查
pnpm run test        # 冒烟测试
pnpm run webapp:build && pnpm run mobile:build
```

`.github/workflows/ci.yml` 在 push（main/tag）与 pull_request（main）时触发（同 PR 并发取消旧运行，仓库级 `permissions: contents: read`），
`verify` job 启动 PostgreSQL（pgvector）与 Redis 服务，依次执行 Lint（`--max-warnings=0`）/ Format check /
Stylelint / Icons check / 类型检查 / Console i18n check / 数据库迁移 / 冒烟测试 / webapp 与 mobile 构建；通过后进入镜像构建推送 job。
提交前钩子由 `husky`（根 `prepare`）与 `lint-staged` 提供：暂存脚本/样式跑 `eslint --max-warnings=0`、样式/JSON/文档跑 `prettier --check`，
`commit-msg` 走 `commitlint`（conventional commits，提交信息需符合如 `feat: ...` / `fix: ...`）。

## 核心概念

| 概念       | 说明                                                                                                                            | 管理入口         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 供应商     | OpenAI 兼容协议（DeepSeek/通义/OpenAI/自建网关），填 Base URL + Key，「测试连接」自动拉取模型列表                               | /admin/providers |
| Skill      | **可复用的指令块（不可执行）**。挂载到智能体后其 `instructions` 注入系统提示词，支持 `{{user_name}}` 等模版变量                 | /admin/skills    |
| Tool       | **可执行的 TanStack AI 工具**。`builtin_time`（内置查询时间）或 `http`（后台配置 URL/方法/参数 schema，无需写代码）             | /admin/tools     |
| MCP Server | 通过 Model Context Protocol（Streamable HTTP/SSE）接入外部工具集，工具命名空间化为 `mcp_<server>_<tool>`                        | /admin/mcp       |
| 知识库     | 文档分块 + 向量化（/embeddings），对话时余弦检索 top-5 注入 system prompt                                                       | /admin/knowledge |
| 自治配置   | 开启后智能体获得 `self-config` 工具：自主查看/切换模型、绑定解绑 Skill / Tool / MCP 服务器                                      | 智能体编辑页     |
| 生成式 UI  | **提示词驱动**：`catalog.prompt()` 教模型在 Markdown 里输出 `json-render` 代码块，Comark 插件渲染成 Card / Stat / Badge / Alert | —                |
| ReAct      | 服务端 TanStack AI `chat()` + `maxIterations(maxSteps)` 自动回灌工具结果多步推理；客户端 UIMessage（AG-UI SSE）续轮             | —                |

## 技术栈

TanStack Start + Vue 3 / Nuxt UI 4 / Vite 8 · drizzle-orm + PostgreSQL · better-auth（admin/bearer 插件）·
TanStack AI（@tanstack/ai + @tanstack/ai-vue + @tanstack/ai-openai + @tanstack/ai-mcp）· @comark/vue（markdown）·
@json-render/vue（生成式 UI）· Ionic 9 + Capacitor 8
