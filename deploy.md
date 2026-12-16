# 部署指南（Docker）

ME 智能体平台当前只有一个可用的生产镜像定义：仓库根目录的 [`tools/deploy/dockerfile`](tools/deploy/dockerfile)。
它是两阶段最小构建（builder 全量构建 → runner 仅带 `dist`、依赖与 `scripts/serve.mjs`），**不自动执行数据库迁移**，
也不包含旧的 `deploy/` Compose 套件（compose、entrypoint、healthcheck、init-env 与 create-admin 脚本均已在历史提交中删除）。

## 1. 构建镜像

在仓库根目录执行：

```bash
docker build -f tools/deploy/dockerfile -t ee-webapp:latest .
```

- **builder**：`node:24-bookworm`，corepack 启用仓库根 `packageManager` 对应的 pnpm（`pnpm@12.29.0`），
  只复制 `packages/commons`、`packages/config`、`packages/webapp`、`scripts` 与 workspace 清单，执行
  `pnpm install --frozen-lockfile` 与 `pnpm --filter @repo/webapp run build`。
- **runner**：`node:24-bookworm`，非 root 用户 `me`（uid 1001），工作目录 `/app/packages/webapp`，
  入口 `node scripts/serve.mjs`，默认监听 `0.0.0.0:3000`（`HOST` / `PORT` 可覆盖）。
- `.dockerignore` 排除 `.env`、`node_modules`、构建产物与 `.git`，构建上下文不含任何密钥。

## 2. 运行前准备

1. 准备 PostgreSQL（数据库迁移见下一节）。
2. 通过容器运行时注入环境变量（不要假设容器会读取 `.env`）：
    - 必填：`POSTGRES_URL`、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`
    - 强烈建议：`ADMIN_INITIAL_PASSWORD`（seed 使用）、`CORS_ORIGINS`（含移动端/Web 域名，逗号分隔）
    - 可选：`REDIS_URL`、`NUXT_DEEPSEEK_API_KEY`（或 `DEEPSEEK_API_KEY`）、微信支付/登录凭据、
      `MOCK_PAY_ENABLED`、`ALLOW_PRIVATE_OUTBOUND`
3. 启动闸门在 `packages/webapp/src/server/bootstrap.ts` 的 `runEnvGuard()`，判定规则在
   `src/server/utils/env-guard.ts`（`auditEnv`）。生产环境会拒绝示例密钥、过短密钥、未设置的
   `BETTER_AUTH_URL` / `POSTGRES_URL`；`.env.example` 中的具体值均被视为已泄露。

启动容器：

```bash
docker run -d --name me-app -p 3000:3000 \
  -e POSTGRES_URL='postgresql://root:root@host.docker.internal:5432/me' \
  -e BETTER_AUTH_SECRET='<32+ 字节随机密钥>' \
  -e BETTER_AUTH_URL='https://ee.example.com' \
  ee-webapp:latest
```

## 3. 数据库迁移与初始数据

镜像内不含 `drizzle-kit`，迁移需在能访问目标库的环境执行（推荐在部署流水线或任意装有依赖的构建机执行）：

```bash
# 生成迁移文件（仅在修改 schema 后需要，会写文件）
pnpm webapp:db:generate

# 应用迁移到 POSTGRES_URL 指向的数据库
POSTGRES_URL='postgresql://...' pnpm webapp:db:migrate

# 写入管理员、套餐与示例智能体；会覆盖部分既有配置，不要在生产库重复执行
POSTGRES_URL='postgresql://...' ADMIN_EMAIL='admin@example.com' ADMIN_INITIAL_PASSWORD='<强口令>' \
  pnpm webapp:db:seed
```

迁移文件位于 `packages/webapp/src/server/db/migrations/`，配置见 `packages/webapp/drizzle.config.ts`。

## 4. 健康检查与验证

- `GET /api/health` 无需鉴权，返回服务与依赖状态；数据库异常时用于排查 `POSTGRES_URL`。
- 首页 `GET /` 应返回 SSR HTML；未登录访问受保护接口返回 401，管理接口要求管理员会话。
- 部署后可验证：登录 → `/api/agents` / `/api/news` 等业务接口；管理端 `/admin`；对象存储配置与附件
  上传下载链路。生产验证定时任务只能看日志或落库结果（`startOrderCleanupSchedule()` 每 15 分钟运行
  `orders:close-stale`）。

## 5. 反向代理与 HTTPS

应用本身不处理 TLS，建议由 Nginx / Caddy / Traefik 终止 TLS：

1. `BETTER_AUTH_URL` 改为对外地址，例如 `https://ee.example.com`。
2. `CORS_ORIGINS` 加入相同来源（多个逗号分隔）；移动端原生壳来源 `capacitor://localhost` 等已在默认允许列表。
3. SSE 流式对话需要关闭代理缓冲，示例 Nginx 片段：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 300s;
}
```

## 6. 常见问题

| 现象                                                      | 排查方向                                                                                                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 容器反复重启，日志含 `Insecure environment configuration` | 检查 `BETTER_AUTH_SECRET`（不能是 `.env.example` 中的值或少于 32 字符）、`BETTER_AUTH_URL`、`POSTGRES_URL`                                                                                 |
| 登录后立刻掉线                                            | `BETTER_AUTH_URL` 必须与实际访问地址一致（含协议/域名/端口）                                                                                                                               |
| `/api/health` 中 `redis` 降级                             | 未配置 `REDIS_URL` 或连接失败；此时限流降级为单进程内存，多实例下不全局一致                                                                                                                |
| 新接口 404                                                | 检查是否已在 `packages/webapp/src/routes/api/` 建立对应 Server Route 文件并用 `apiHandlers(...)` 绑定处理器（实现在 `src/server/services/`）；进程内分发会自动发现该文件，无需额外生成步骤 |
| 附件上传报缺少访问密钥                                    | 管理后台存储配置中补齐 Access Key / Secret Key，Endpoint 填容器可达的 S3 服务地址                                                                                                          |
| 页面可打开但模型不可用                                    | 未配置模型供应商：到管理后台「模型供应商」配置，或设置 `NUXT_DEEPSEEK_API_KEY`（兼容 `DEEPSEEK_API_KEY`）                                                                                  |
