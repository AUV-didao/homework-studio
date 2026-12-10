// 平台唯一服务端（I-12 起）：node:http，无框架。
// 本 Issue 落地学生端 API 与页面；教师会话页在 I-13 扩展同一服务。
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from './accounts.mjs';
import { getStudentPaper, submitAnswers } from './submissions.mjs';
import { getEffectiveJudgment } from './grading.mjs';
import { ToolError } from './tools/dispatch.mjs';

const PUBLIC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function authUser(db, req) {
  const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization ?? '');
  return m ? A.authenticate(db, m[1]) : null;
}

function studentAssignments(db, studentId) {
  return db.prepare(
    `SELECT a.id, a.title, a.unit, a.status, a.published_at, a.revision_open, r.variant_key
     FROM assignment_recipients r JOIN assignments a ON a.id = r.assignment_id
     WHERE r.student_id = ? ORDER BY a.published_at DESC`,
  ).all(studentId).map((a) => {
    const initial = db.prepare(
      "SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ? AND kind = 'initial' LIMIT 1",
    ).get(a.id, studentId);
    return { ...a, revision_open: !!a.revision_open, submitted: !!initial };
  });
}

function studentAssignmentDetail(db, studentId, assignmentId) {
  const { recipient, items } = getStudentPaper(db, studentId, assignmentId);
  const assignment = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId);
  const subs = db.prepare(
    'SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ? ORDER BY received_at',
  ).all(assignmentId, studentId);
  const rounds = subs.map((sub) => ({
    kind: sub.kind, receivedAt: sub.received_at, hintSeen: !!sub.hint_seen,
    answers: items.map((item) => {
      const ans = db.prepare('SELECT * FROM answers WHERE submission_id = ? AND assignment_item_id = ?')
        .get(sub.id, item.id);
      if (!ans) return { itemId: item.id, text: null, judgment: null };
      const j = getEffectiveJudgment(db, ans.id);
      return {
        itemId: item.id, text: ans.text,
        judgment: j ? { verdict: j.verdict, cause: j.cause, source: j.source } : null,
      };
    }),
  }));
  return {
    assignment: {
      id: assignment.id, title: assignment.title, unit: assignment.unit,
      status: assignment.status, revisionOpen: !!assignment.revision_open,
    },
    variantKey: recipient.variant_key,
    support: JSON.parse(recipient.support),
    items: items.map((i) => ({
      id: i.id, ordinal: i.ordinal, prompt: i.prompt,
      itemType: i.item_type, difficulty: i.difficulty,
    })),
    rounds,
  };
}

export function createAppServer({ db }) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    try {
      if (req.method === 'POST' && path === '/api/login') {
        const { username, password } = await readJson(req);
        const user = A.verifyCredentials(db, username ?? '', password ?? '');
        if (!user) return sendJson(res, 401, { error: '用户名或密码不正确' });
        const token = A.createSession(db, user.id);
        return sendJson(res, 200, { token, user });
      }
      if (req.method === 'POST' && path === '/api/logout') {
        const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization ?? '');
        if (m) A.revokeSession(db, m[1]);
        return sendJson(res, 200, { ok: true });
      }

      const studentMatch = /^\/api\/student\/assignments(?:\/([\w-]+))?$/.exec(path);
      if (studentMatch) {
        const user = authUser(db, req);
        if (!user) return sendJson(res, 401, { error: '未登录' });
        if (user.role !== 'student') return sendJson(res, 403, { error: '学生端只对学生开放' });
        const assignmentId = studentMatch[1];
        if (req.method === 'GET' && !assignmentId) {
          return sendJson(res, 200, { assignments: studentAssignments(db, user.id) });
        }
        if (req.method === 'GET' && assignmentId) {
          return sendJson(res, 200, studentAssignmentDetail(db, user.id, assignmentId));
        }
      }
      const submitMatch = /^\/api\/student\/assignments\/([\w-]+)\/submit$/.exec(path);
      if (req.method === 'POST' && submitMatch) {
        const user = authUser(db, req);
        if (!user) return sendJson(res, 401, { error: '未登录' });
        if (user.role !== 'student') return sendJson(res, 403, { error: '学生端只对学生开放' });
        const body = await readJson(req);
        const receipt = submitAnswers(db, user.id, submitMatch[1], body.answers ?? {}, {
          kind: body.kind ?? 'initial', hintSeen: !!body.hintSeen,
        });
        return sendJson(res, 200, { receipt });
      }

      // 静态文件（public/）
      const file = path === '/' ? 'student.html' : path.slice(1);
      if (req.method === 'GET' && /^[\w.-]+$/.test(file) && existsSync(join(PUBLIC_DIR, file))) {
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        return res.end(readFileSync(join(PUBLIC_DIR, file)));
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof ToolError) return sendJson(res, 400, { error: e.message, code: e.code });
      return sendJson(res, 500, { error: String(e?.message ?? e) });
    }
  });
  return server;
}

// 直接运行时（node src/server.mjs）才启动监听；被 import 时只导出工厂。
import { openDb } from './db.mjs';
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const db = openDb(process.env.HS_DB_PATH ?? 'data/homework-studio.sqlite');
  const port = Number(process.env.HS_PORT ?? 8095);
  createAppServer({ db }).listen(port, '127.0.0.1', () => {
    console.log(`homework-studio 已启动：http://127.0.0.1:${port}/`);
  });
}
