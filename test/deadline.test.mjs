// 截止时间（I-29）：发布时可设 dueAt → 落库 assignments.due_at；
// 到期后首次提交被拦（明确错误），订正只看 revision_open；
// 学生端列表/详情、教师作业列表、看板摘要都带 dueAt 与 expired。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { importQuestionBank } from '../src/question-bank.mjs';
import { createAppServer } from '../src/server.mjs';

const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

async function fixture() {
  const db = openDb(':memory:');
  importQuestionBank(db);
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw2' });
  const cls = A.createClass(db, t.id, '一班');
  const [s1] = A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  C.saveCriteria(db, { scopeKey: '函数与极限', content: { rules: ['步骤完整'] }, createdBy: t.id });
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return { db, server, base, cls, tokT: await login('t1', 'pw1'), tokS: await login('s1', 'pw') };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const items = Array.from({ length: 8 }, (_, i) => ({ prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础' }));

async function makeDraft(fx, title = '练习') {
  const saved = await call(fx.base, 'POST', '/api/teacher/drafts', fx.tokT, {
    classId: fx.cls.id, title, unit: '函数与极限', items,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  return saved.data.draftId;
}

async function publish(fx, draftId, body = {}) {
  const pub = await call(fx.base, 'POST', `/api/teacher/drafts/${draftId}/publish`, fx.tokT, body);
  assert.equal(pub.status, 200, JSON.stringify(pub.data));
  return pub.data;
}

test('D1 迁移 v4：新库含 due_at 列，重复迁移不报错', () => {
  const db = openDb(':memory:');
  const cols = db.prepare('PRAGMA table_info(assignments)').all().map((c) => c.name);
  assert.ok(cols.includes('due_at'), 'assignments 应有 due_at 列');
  migrate(db); // 已执行过的迁移跳过
  assert.ok(db.prepare('SELECT version FROM schema_migrations WHERE version = 4').get());
  db.close();
});

test('D2 发布带截止：dueAt 落库并进 status；不带为 null；非法格式被拒', async () => {
  const fx = await fixture();
  try {
    const d1 = await makeDraft(fx, '带截止');
    const pub = await publish(fx, d1, { dueAt: FUTURE });
    assert.equal(pub.dueAt, FUTURE);
    const row = fx.db.prepare('SELECT due_at FROM assignments WHERE id = ?').get(pub.assignmentId);
    assert.equal(row.due_at, FUTURE);
    const d2 = await makeDraft(fx, '无截止');
    const pub2 = await publish(fx, d2);
    assert.equal(pub2.dueAt, null);
    const d3 = await makeDraft(fx, '坏格式');
    const bad = await call(fx.base, 'POST', `/api/teacher/drafts/${d3}/publish`, fx.tokT, { dueAt: '不是时间' });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /截止时间格式不正确/);
  } finally { fx.server.close(); }
});

test('D3 过期拦截：首次提交 400 且报错明确；未过期可正常提交', async () => {
  const fx = await fixture();
  try {
    const d1 = await makeDraft(fx, '已过期');
    const pub = await publish(fx, d1, { dueAt: PAST });
    const itemId = fx.db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? LIMIT 1').get(pub.assignmentId).id;
    const blocked = await call(fx.base, 'POST', `/api/student/assignments/${pub.assignmentId}/submit`, fx.tokS,
      { answers: { [itemId]: '答' }, kind: 'initial' });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /已过截止时间，不再接受首次提交/);
    assert.equal(fx.db.prepare('SELECT COUNT(*) c FROM submissions').get().c, 0);

    const d2 = await makeDraft(fx, '未过期');
    const pub2 = await publish(fx, d2, { dueAt: FUTURE });
    const item2 = fx.db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? LIMIT 1').get(pub2.assignmentId).id;
    const ok = await call(fx.base, 'POST', `/api/student/assignments/${pub2.assignmentId}/submit`, fx.tokS,
      { answers: { [item2]: '答' }, kind: 'initial' });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
  } finally { fx.server.close(); }
});

test('D4 边界：过期后订正仍只看 revision_open（首次提交已交、订正开放时可交订正）', async () => {
  const fx = await fixture();
  try {
    const d1 = await makeDraft(fx, '先交后过期');
    const pub = await publish(fx, d1, { dueAt: FUTURE });
    const aid = pub.assignmentId;
    const itemId = fx.db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? LIMIT 1').get(aid).id;
    const first = await call(fx.base, 'POST', `/api/student/assignments/${aid}/submit`, fx.tokS,
      { answers: { [itemId]: '初答' }, kind: 'initial' });
    assert.equal(first.status, 200);
    // 截止时间推到过去，再开放订正
    fx.db.prepare('UPDATE assignments SET due_at = ? WHERE id = ?').run(PAST, aid);
    const rev = await call(fx.base, 'POST', `/api/teacher/assignments/${aid}/revision`, fx.tokT, { open: true });
    assert.equal(rev.status, 200);
    const second = await call(fx.base, 'POST', `/api/student/assignments/${aid}/submit`, fx.tokS,
      { answers: { [itemId]: '订正答' }, kind: 'revision' });
    assert.equal(second.status, 200, JSON.stringify(second.data));
  } finally { fx.server.close(); }
});

test('D5 各端可见：学生列表/详情、教师作业列表、看板摘要都带 dueAt 与 expired', async () => {
  const fx = await fixture();
  try {
    const d1 = await makeDraft(fx, '过期作业');
    const pub = await publish(fx, d1, { dueAt: PAST });
    const aid = pub.assignmentId;
    const list = await call(fx.base, 'GET', '/api/student/assignments', fx.tokS);
    assert.equal(list.status, 200);
    assert.equal(list.data.assignments[0].dueAt, PAST);
    assert.equal(list.data.assignments[0].expired, true);
    const detail = await call(fx.base, 'GET', `/api/student/assignments/${aid}`, fx.tokS);
    assert.equal(detail.data.assignment.dueAt, PAST);
    assert.equal(detail.data.assignment.expired, true);
    const tlist = await call(fx.base, 'GET', `/api/teacher/assignments?classId=${fx.cls.id}`, fx.tokT);
    assert.equal(tlist.data.assignments[0].due_at, PAST);
    assert.equal(tlist.data.assignments[0].expired, true);
    const board = await call(fx.base, 'GET', `/api/teacher/dashboard?classId=${fx.cls.id}&assignmentId=${aid}`, fx.tokT);
    assert.equal(board.data.summary.dueAt, PAST);
    assert.equal(board.data.summary.expired, true);
  } finally { fx.server.close(); }
});
