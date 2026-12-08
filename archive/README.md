# 旧平台归档（只读）

此处是重构前的旧平台代码，已于 I-15 统一归档退役，**只读保留作历史参照，不得被主线引用、不得在此继续开发**。

- `src/`：旧入口与旧服务（main.mjs 为 8080 证据工作台入口，classroom-main.mjs、
  platform-main.mjs、pilot-main.mjs 为其余旧入口；含已死的 WORKER_IMPL=vika 集成）。
- `public/`：旧页面（index.html、classroom.html、pilot.html 及配套样式脚本）。
- `test/`：旧平台的测试（已不在主线 `npm test` 范围内）。
- `contracts/`、`fixtures/`：旧平台的契约与样例数据。
- `docs/`：旧平台说明与学校试用版系统设计。
- `data/homework.db`：旧平台数据库，已退役。

主线只有一套实现：仓库根目录的 `src/server.mjs`（`npm start`），说明见根目录 README。
