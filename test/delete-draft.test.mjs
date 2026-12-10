// 草稿删除（I-32）：教师删自己未发布的草稿，删后列表与出题页不再出现；
// 他人草稿 403、不存在 404、已发布草稿不可删（已发布作业只有关闭，不在本次范围）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { importQuestionBank } from '../src/question-bank.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  importQuestionBank(db);
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw2' });
  const cls = A.createClass(db, t.id, '一班');
  const cls2 = A.createClass(db, t2.id, '二班');
  A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  C.saveCriteria(db, { scopeKey: '函数与极限', content: { rules: ['步骤完整'] }, createdBy: t.id });
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return { db, server, base, cls, cls2, tokT: await login('t1', 'pw1'), tokT2: await login('t2', 'pw2') };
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

async function makeDraft(fx, token, classId, title) {
  const saved = await call(fx.base, 'POST', '/api/teacher/drafts', token, {
    classId, title, unit: '函数与极限', items,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  return saved.data.draftId;
}

async function listDrafts(fx, token, classId) {
  const r = await call(fx.base, 'GET', `/api/teacher/drafts?classId=${classId}`, token);
  assert.equal(r.status, 200);
  return r.data.drafts;
}

test('X1 删自己草稿：200，列表与详情均消失，题目行同删，另一草稿不受影响', async () => {
  const fx = await fixture();
  try {
    const keep = await makeDraft(fx, fx.tokT, fx.cls.id, '保留');
    const del = await makeDraft(fx, fx.tokT, fx.cls.id, '待删');
    const r = await call(fx.base, 'DELETE', `/api/teacher/drafts/${del}`, fx.tokT);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.deleted, true);
    assert.equal(fx.db.prepare('SELECT COUNT(*) c FROM drafts WHERE id = ?').get(del).c, 0);
    assert.equal(fx.db.prepare('SELECT COUNT(*) c FROM draft_items WHERE draft_id = ?').get(del).c, 0);
    const after = await listDrafts(fx, fx.tokT, fx.cls.id);
    assert.deepEqual(after.map((d) => d.id), [keep]);
    const detail = await call(fx.base, 'GET', `/api/teacher/drafts/${del}`, fx.tokT);
    assert.equal(detail.status, 404);
  } finally { fx.server.close(); }
});

test('X2 他人草稿 403 且仍在；不存在的草稿 404', async () => {
  const fx = await fixture();
  try {
    const others = await makeDraft(fx, fx.tokT2, fx.cls2.id, '二班草稿');
    const r = await call(fx.base, 'DELETE', `/api/teacher/drafts/${others}`, fx.tokT);
    assert.equal(r.status, 403);
    assert.match(r.data.error, /他人草稿/);
    const still = await listDrafts(fx, fx.tokT2, fx.cls2.id);
    assert.deepEqual(still.map((d) => d.id), [others]);
    const missing = await call(fx.base, 'DELETE', '/api/teacher/drafts/no-such-id', fx.tokT);
    assert.equal(missing.status, 404);
  } finally { fx.server.close(); }
});

test('X3 已发布草稿不可删：400，已发布作业仍在（删除范围不含已发布作业）', async () => {
  const fx = await fixture();
  try {
    const d = await makeDraft(fx, fx.tokT, fx.cls.id, '已发布');
    const pub = await call(fx.base, 'POST', `/api/teacher/drafts/${d}/publish`, fx.tokT, {});
    assert.equal(pub.status, 200, JSON.stringify(pub.data));
    const r = await call(fx.base, 'DELETE', `/api/teacher/drafts/${d}`, fx.tokT);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /已发布草稿不可删除/);
    assert.equal(fx.db.prepare('SELECT COUNT(*) c FROM drafts WHERE id = ?').get(d).c, 1);
    const list = await call(fx.base, 'GET', `/api/teacher/assignments?classId=${fx.cls.id}`, fx.tokT);
    assert.equal(list.data.assignments.length, 1, '已发布作业不受删除影响');
  } finally { fx.server.close(); }
});
