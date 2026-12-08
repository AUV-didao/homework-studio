# homework-studio

分层作业设计平台：帮教师按学生实际作答证据设计、布置分层作业的工作台。
围着一次课堂作业闭环：**设计 → 发布 → 收答 → 批改 → 讲评/学情 → 再设计**。
分层的是任务和支持，不是给学生定级。

## 环境要求

- Node.js ≥ 22.5（见 package.json 的 engines；服务端用 node:sqlite）
- 零第三方依赖，无构建步骤：克隆下来即可运行

## 快速开始

```bash
# 1. 启动服务（新平台唯一服务端，默认 http://127.0.0.1:8095/）
node src/server.mjs

# 2. 创建第一个教师账号（系统无公开注册，首个账号经数据层创建；
#    之后可在「账号」页继续新建教师账号）
node -e "
import('./src/db.mjs').then(async ({ openDb }) => {
  const A = await import('./src/accounts.mjs');
  const db = openDb('data/homework-studio.sqlite');
  A.createUser(db, { role: 'teacher', username: 'demo', displayName: '演示老师', password: 'demo1234' });
  console.log('已创建教师账号 demo');
});"

# 3. 导入内置题库（33 道高等数学 A1 题目，幂等：按题面去重，重复导入不产生副本）
node scripts/import-question-bank.mjs data/homework-studio.sqlite
```

然后浏览器打开 http://127.0.0.1:8095/teacher.html ，用刚建的账号登录：
在「班级管理」建班并导入学生 → 在「出题」页从题库选题或手编题目、存草稿、发布 →
学生在 http://127.0.0.1:8095/student.html 登录作答 → 教师在「检查批改看板」看讲评与学情。

> 注意导入脚本的默认数据库路径是 `data/homework.sqlite`，与服务默认库
> `data/homework-studio.sqlite` 不同，导入时请显式传路径（见上面第 3 步）。

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `HS_PORT` | `8095` | 服务监听端口（仅监听 127.0.0.1） |
| `HS_DB_PATH` | `data/homework-studio.sqlite` | SQLite 数据库文件路径 |

会话附件上传存放在 `data/uploads/`（按会话分目录）。

## 三个教师工具

平台的业务能力收敛为三个工具，会话页的斜杠命令是确定性入口，页面是同一批工具的图形界面：

| 工具 | 斜杠命令 | 做什么 | 对应页面 |
|---|---|---|---|
| 检查批改 | `/check` | 讲评汇总、逐生提交与判定、教师改判/手判、学情与掌握参考分 | 检查批改看板（dashboard.html） |
| 构建作业 | `/build` | 按目标/配额出题、草稿与题目分类、发布时快照冻结 | 出题（compose.html） |
| 分发作业 | `/assign` | 发布草稿为作业、查状态、关闭作业 | 作业（assignments.html） |

自然语言消息的设计意图是由 Vika（OpenViking SuperAgent）理解后调用同一批
工具执行；未联调 Vika 时，平台只落库记录、不假装执行。

## 页面清单（public/）

- 教师端：teacher.html（会话）、compose.html（出题）、dashboard.html（检查批改看板）、
  assignments.html（作业）、notifications.html（通知）、classes.html（班级管理）、criteria.html（判据管理）、
  quotas.html（配额配置）、account.html（账号）
- 学生端：student.html（登录、作答、回执、结果与订正）；根路径 `/` 也指向学生端
- index.html、classroom.html、pilot.html 是旧平台页面，随旧代码在 I-15 归档

## 测试

```bash
npm test   # node --test，跑 test/ 下全部测试（含页面启动冒烟）
```

## 目录

- `src/` — 服务端：server.mjs 是新平台唯一服务；accounts / criteria / build /
  assign / grading / check / learning / submissions / question-bank 等为其模块。
  classroom*、platform*、pilot*、main.mjs、http.mjs、service.mjs、store.mjs、
  worker.mjs 是旧平台代码，待 I-15 归档
- `public/` — 前端页面（原生 HTML/JS，无构建）
- `scripts/` — 运维脚本（题库导入）
- `test/` — 测试（node --test）
- `contracts/`、`fixtures/` — 旧平台的契约与样例，随旧代码在 I-15 归档
- `docs/` — 文档（docs/legacy-platform-readme.md 为旧平台说明）
- `data/` — 运行时数据（SQLite 库、上传附件）
- `homework-studio-直接上传/` — 初始上传的散文件，正在逐项收编/归档，勿在此新增代码

## 关于旧平台

`npm start` 目前仍指向旧平台入口 `src/main.mjs`（默认端口 8080，数据库
`data/homework.db`，环境变量 PORT / HOST / DB_PATH / WORKER_IMPL）。
新平台请用上面的 `node src/server.mjs` 启动；旧入口与旧页面将在 I-15 统一归档。
旧平台的完整说明在 docs/legacy-platform-readme.md。
