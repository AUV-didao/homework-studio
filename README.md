# homework-studio

分层作业设计平台：帮教师按学生实际作答证据设计、布置分层作业的工作台。
围着一次课堂作业闭环：**设计 → 发布 → 收答 → 批改 → 讲评/学情 → 再设计**。
分层的是任务和支持，不是给学生定级。

## 运行

需要 Node.js ≥ 22.5，无第三方依赖，无构建步骤。

```bash
npm test        # 跑测试
npm start       # 启动当前主服务（迁移期仍为旧平台入口 src/main.mjs）
```

> 本仓库正在按 Issue #1–#16 进行整体重构：四个旧入口（8080/8093/8094/8095）
> 将并成一个服务、一个 SQLite 库、一套前端；智能与执行归 Vika
> （OpenViking SuperAgent），平台只开发三个教师工具
> （/check 检查批改、/build 构建分层作业、/assign 分发作业）。
> 旧平台的完整说明在 docs/legacy-platform-readme.md。

## 目录

- `src/` — 服务端代码（迁移期新旧并存，旧入口见 docs/legacy-platform-readme.md）
- `public/` — 前端页面（迁移期为旧页面，新壳在后续 Issue 落地）
- `test/` — 测试（node --test）
- `contracts/`、`fixtures/` — 旧平台的契约与样例（随旧代码在 I-15 归档）
- `docs/` — 文档
- `homework-studio-直接上传/` — 初始上传的散文件，正在逐项收编/归档，勿在此新增代码
