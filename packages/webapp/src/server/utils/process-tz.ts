/**
 * 进程时区固定为 UTC。必须在创建数据库连接之前生效（utils/db.ts 的首个 import，serve.mjs 启动时也会先设置）。
 *
 * schema 里的时间列全部是 `timestamp`（不带时区），postgres.js 按**进程本地时区**读写这类列：
 * 服务器时区一旦与写入时不同（开发机 Asia/Shanghai、容器 UTC），同一行数据读出的时刻就会整体偏移。
 * 这里与 db.ts 的会话级 `TimeZone = 'UTC'` 配对，保证读写两端都是 UTC。
 * 展示用时间由 contract 显式指定 Asia/Shanghai，日额度 key 用显式 UTC+8 算术，都不依赖进程时区。
 */
process.env.TZ = 'UTC';
