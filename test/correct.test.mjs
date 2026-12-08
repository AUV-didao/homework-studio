// 看板改判入口（I-23）：POST /api/teacher/correct 落更正链、跨教师拒绝。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { createDispatcher } from '../src/tools/dispatch.mjs';
import { buildHandlers } from '../src/build.mjs';
import { assignHandlers } from '../src/assign.mjs';
import { gradingHandlers } from '../src/grading.mjs';
import { checkHandlers } from '../src/check.mjs';
import { submitAnswers } from '../src/submissions.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw2' });
  const cls = A.createClass(db, t.id, '一班');
  const [s1] = A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  const standard = C.createStandard(db, { title: '一元一次方程' });
  const goal = C.createGoal(db, { unit: '一元一次方程', name: '列式求解', kind: 'unit_target', standardId: standard.id });
  C.saveCriteria(db, { scopeKey: '一元一次方程', content: { rules: ['列式完整'] }, createdBy: t.id });
  const d = createDispatcher({ db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()] });
  const ctx = { classId: cls.id };
  const items = Array.from({ length: 8 }, (_, i) => ({ prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础', goalId: goal.id }));
  const draft = d.dispatch(t, 'homework_build', 'save_draft', { title: '练习', unit: '一元一次方程', items }, ctx);
  const pub = d.dispatch(t, 'homework_assign', 'publish', { draftId: draft.draftId }, ctx);
  const rows = db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal').all(pub.assignmentId);
  submitAnswers(db, s1.id, pub.assignmentId, { [rows[0].id]: '列式 3x' });
  const { tasks } = d.dispatch(t, 'homework_check', 'fetch_pending', {}, ctx);
  for (const task of tasks) {
    d.dispatch(t, 'homework_check', 'record_judgment',
      { answerId: task.answerId, verdict: 'wrong', evidenceQuote: '列式 3x', cause: '列式漏条件' }, ctx);
  }
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return { db, t, cls, s1, server, base, pub, tok1: await login('t1', 'pw1'), tok2: await login('t2', 'pw2') };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('C1 改判入口：抽屉同源数据改判后，详情里判断变教师改判且更正链 +1', async () => {
  const fx = await fixture();
  try {
    const detailPath = `/api/teacher/student-detail?classId=${fx.cls.id}&studentId=${fx.s1.id}&assignmentId=${fx.pub.assignmentId}`;
    const before = (await call(fx.base, 'GET', detailPath, fx.tok1)).data;
    const round = before.items[0].rounds.at(-1);
    assert.equal(round.judgment.verdict, 'wrong');
    const { status } = await call(fx.base, 'POST', '/api/teacher/correct', fx.tok1,
      { answerId: round.answerId, verdict: 'correct', reason: '复核后成立' });
    assert.equal(status, 200);
    const after = (await call(fx.base, 'GET', detailPath, fx.tok1)).data;
    const round2 = after.items[0].rounds.at(-1);
    assert.equal(round2.judgment.verdict, 'correct');
    assert.equal(round2.judgment.source, 'teacher');
    assert.equal(round2.corrections.length, 1);
    assert.equal(round2.corrections[0].reason, '复核后成立');
  } finally { fx.server.close(); }
});

test('C2 改判入口：他人作业改判被拒（forbidden）且不落库', async () => {
  const fx = await fixture();
  try {
    const detailPath = `/api/teacher/student-detail?classId=${fx.cls.id}&studentId=${fx.s1.id}&assignmentId=${fx.pub.assignmentId}`;
    const before = (await call(fx.base, 'GET', detailPath, fx.tok1)).data;
    const round = before.items[0].rounds.at(-1);
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/correct', fx.tok2,
      { answerId: round.answerId, verdict: 'correct', reason: '越权' });
    assert.equal(status, 400);
    assert.equal(data.code, 'forbidden');
    const after = (await call(fx.base, 'GET', detailPath, fx.tok1)).data;
    assert.equal(after.items[0].rounds.at(-1).corrections.length, 0);
  } finally { fx.server.close(); }
});
