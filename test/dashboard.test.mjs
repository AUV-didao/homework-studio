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
  const t = A.createUser(db, { role: 'teacher', username: 't', displayName: '师', password: 'pw-t' });
  const cls = A.createClass(db, t.id, '一班');
  const [s1, s2, s3] = A.importStudents(db, t.id, cls.id, [
    { username: 's1', displayName: '学生甲', password: 'pw' },
    { username: 's2', displayName: '学生乙', password: 'pw' },
    { username: 's3', displayName: '学生丙', password: 'pw' },
  ]);
  const standard = C.createStandard(db, { title: '一元一次方程' });
  const goal = C.createGoal(db, { unit: '一元一次方程', name: '列式求解', kind: 'unit_target', standardId: standard.id });
  C.saveCriteria(db, { scopeKey: '一元一次方程', content: { rules: ['列式完整'] }, createdBy: t.id });
  const d = createDispatcher({ db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()] });
  const ctx = { classId: cls.id };
  const items = Array.from({ length: 8 }, (_, i) => ({
    prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础', goalId: goal.id,
  }));
  const draft = d.dispatch(t, 'homework_build', 'save_draft', { title: '练习', unit: '一元一次方程', items }, ctx);
  const pub = d.dispatch(t, 'homework_assign', 'publish', { draftId: draft.draftId }, ctx);
  const rows = db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal').all(pub.assignmentId);
  // s1、s2 同错；s3 未交
  for (const s of [s1, s2]) {
    submitAnswers(db, s.id, pub.assignmentId, { [rows[0].id]: '列式 3x' });
  }
  const { tasks } = d.dispatch(t, 'homework_check', 'fetch_pending', {}, ctx);
  for (const task of tasks) {
    d.dispatch(t, 'homework_check', 'record_judgment',
      { answerId: task.answerId, verdict: 'wrong', evidenceQuote: '列式 3x', cause: '列式漏条件' }, ctx);
  }
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 't', password: 'pw-t' }),
  })).json();
  return { db, t, cls, s1, s2, s3, d, ctx, pub, server, base, token: login.token, item0: rows[0].id };
}

async function get(base, path, token) {
  const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('D1 看板数字与 /check 完全一致（同一数据层）', async () => {
  const fx = await fixture();
  const dash = await get(fx.base, `/api/teacher/dashboard?classId=${fx.cls.id}&assignmentId=${fx.pub.assignmentId}`, fx.token);
  assert.equal(dash.status, 200);
  const direct = fx.d.dispatch(fx.t, 'homework_check', 'review_summary', { assignmentId: fx.pub.assignmentId }, fx.ctx);
  assert.deepEqual(dash.data.summary, direct);
  assert.equal(dash.data.summary.submittedCount, 2);
  assert.equal(dash.data.summary.recipientCount, 3);
  const group = dash.data.summary.items[0].groups[0];
  assert.equal(group.cause, '列式漏条件');
  assert.equal(group.count, 2);
  // 学情矩阵与 learning 动作一致：首次作答全错 → 该目标分 0 而非空
  const s1Row = dash.data.learning.students.find((s) => s.studentId === fx.s1.id);
  assert.equal(s1Row.goals[0].score, 0);
  fx.server.close();
});

test('D2 错因组下钻到学生详情，原文与判断齐全', async () => {
  const fx = await fixture();
  const dash = await get(fx.base, `/api/teacher/dashboard?classId=${fx.cls.id}`, fx.token);
  const rep = dash.data.summary.items[0].groups[0].representatives[0];
  const detail = await get(fx.base,
    `/api/teacher/student-detail?classId=${fx.cls.id}&studentId=${rep.studentId}&assignmentId=${fx.pub.assignmentId}`, fx.token);
  assert.equal(detail.status, 200);
  const row = detail.data.items.find((i) => i.itemId === fx.item0);
  assert.equal(row.rounds.at(-1).text, '列式 3x');
  assert.equal(row.rounds.at(-1).judgment.verdict, 'wrong');
  assert.equal(row.rounds.at(-1).judgment.cause, '列式漏条件');
  fx.server.close();
});

test('D3 看板页静态结构与教师页入口', async () => {
  const fx = await fixture();
  const page = await (await fetch(`${fx.base}/dashboard.html`)).text();
  for (const marker of ['提交进度', '优先核对', '逐题讲评', '学情矩阵']) {
    assert.ok(page.includes(marker), `缺 ${marker}`);
  }
  const teacher = await (await fetch(`${fx.base}/teacher.html`)).text();
  assert.ok(teacher.includes('shell.js'), '教师页应引用共享壳');
  const shell = await (await fetch(`${fx.base}/shell.js`)).text();
  assert.ok(shell.includes('/dashboard.html'), '共享壳导航应含看板入口');
  fx.server.close();
});
