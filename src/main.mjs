// 服务入口：只做装配，不含业务逻辑。
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { createWorker } from './worker.mjs';
import { createService } from './service.mjs';
import { createHttpServer } from './http.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '127.0.0.1';
const DB_PATH = process.env.DB_PATH ?? join(here, '..', 'data', 'homework.db');
const WORKER_IMPL = process.env.WORKER_IMPL ?? 'fake';
const FAKE_MODE = process.env.FAKE_MODE ?? 'ok';
const FAKE_DELAY_MS = Number(process.env.FAKE_DELAY_MS ?? 0);

const store = createStore({ dbPath: DB_PATH });
const worker = createWorker({ impl: WORKER_IMPL, mode: FAKE_MODE, delayMs: FAKE_DELAY_MS });
const service = createService({ store, worker });
const server = createHttpServer({ service });

server.listen(PORT, HOST, () => {
  const base = `http://${HOST}:${PORT}`;
  console.log(`作业服务已启动：${base}`);
  console.log(`教师工作台：${base}/`);
  console.log(`Worker：${worker.name}${worker.isSample ? '（样例数据，非模型生成）' : ''}`);
  console.log(`数据库：${DB_PATH}`);
});

const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
