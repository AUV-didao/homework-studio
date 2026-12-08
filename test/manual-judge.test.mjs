// 手判入口（I-27）：POST /api/teacher/judge 对尚无判断的作答给首次判断，
// 不写更正链；二次手判、他人作业、无错因、超长错因、空白作答均被拒；
// 手判后迟到的自动判断不落库；手判后仍可用改判改结论。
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
  submitAnswers(db, s1.id, pub.assignmentId, { [rows[0].id]: '列式 3x', [rows[1].id]: '   ' });
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  const answerId = db.prepare(
    'SELECT a.id FROM answers a JOIN assignment_items ai ON ai.id = a.assignment_item_id WHERE ai.ordinal = 1',
  ).get().id;
  const blankAnswerId = db.prepare(
    'SELECT a.id FROM answers a JOIN assignment_items ai ON ai.id = a.assignment_item_id WHERE ai.ordinal = 2',
  ).get().id;
  return { db, t, cls, s1, server, base, pub, answerId, blankAnswerId, tok1: await login('t1', 'pw1'), tok2: await login('t2', 'pw2') };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function detailPath(fx) {
  return `/api/teacher/student-detail?classId=${fx.cls.id}&studentId=${fx.s1.id}&assignmentId=${fx.pub.assignmentId}`;
}

test('J1 手判入口：待判作答手判后，详情里判断为教师首判、更正链为空、批改任务已完成', async () => {
  const fx = await fixture();
  try {
    const before = (await call(fx.base, 'GET', detailPath(fx), fx.tok1)).data;
    assert.equal(before.items[0].rounds.at(-1).judgment, null);
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'wrong', cause: '列式漏条件' });
    assert.equal(status, 200);
    assert.equal(data.verdict, 'wrong');
    assert.ok(data.judgmentId);
    const after = (await call(fx.base, 'GET', detailPath(fx), fx.tok1)).data;
    const round = after.items[0].rounds.at(-1);
    assert.equal(round.judgment.verdict, 'wrong');
    assert.equal(round.judgment.source, 'teacher');
    assert.equal(round.judgment.cause, '列式漏条件');
    assert.equal(round.corrections.length, 0);
    const task = fx.db.prepare('SELECT status FROM ai_tasks WHERE answer_id = ?').get(fx.answerId);
    assert.equal(task.status, 'done');
  } finally { fx.server.close(); }
});

test('J2 同一作答二次手判被拒（invalid_state），不产生第二条判断', async () => {
  const fx = await fixture();
  try {
    await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'correct', cause: '' });
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'wrong', cause: '再判一次' });
    assert.equal(status, 400);
    assert.equal(data.code, 'invalid_state');
    const rows = fx.db.prepare("SELECT * FROM judgments WHERE answer_id = ? AND source = 'teacher'").all(fx.answerId);
    assert.equal(rows.length, 1);
  } finally { fx.server.close(); }
});

test('J3 他人作业手判被拒（forbidden）且不落库', async () => {
  const fx = await fixture();
  try {
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/judge', fx.tok2,
      { answerId: fx.answerId, verdict: 'correct', cause: '' });
    assert.equal(status, 400);
    assert.equal(data.code, 'forbidden');
    assert.equal(fx.db.prepare('SELECT COUNT(*) AS n FROM judgments').get().n, 0);
  } finally { fx.server.close(); }
});

test('J4 手判后迟到的自动判断不落库（teacher_judged），教师判断仍有效', async () => {
  const fx = await fixture();
  try {
    const d = createDispatcher({
      db: fx.db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()],
    });
    await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'partial', cause: '步骤不全' });
    const late = d.dispatch(fx.t, 'homework_check', 'record_judgment',
      { answerId: fx.answerId, verdict: 'wrong', evidenceQuote: '列式 3x', cause: '列式漏条件' },
      { classId: fx.cls.id });
    assert.equal(late.recorded, false);
    assert.equal(late.reason, 'teacher_judged');
    const rows = fx.db.prepare('SELECT * FROM judgments WHERE answer_id = ?').all(fx.answerId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'teacher');
    assert.equal(rows[0].verdict, 'partial');
  } finally { fx.server.close(); }
});

test('J5 非 correct 无错因、错因超长、空白作答手判均被拒且不落库', async () => {
  const fx = await fixture();
  try {
    const noCause = await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'wrong', cause: '' });
    assert.equal(noCause.status, 400);
    const longCause = await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'wrong', cause: '错'.repeat(201) });
    assert.equal(longCause.status, 400);
    const blank = await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.blankAnswerId, verdict: 'correct', cause: '' });
    assert.equal(blank.status, 400);
    assert.equal(fx.db.prepare('SELECT COUNT(*) AS n FROM judgments').get().n, 0);
  } finally { fx.server.close(); }
});

test('J6 手判后仍可用改判改结论，更正链 +1 且判断变教师改判', async () => {
  const fx = await fixture();
  try {
    await call(fx.base, 'POST', '/api/teacher/judge', fx.tok1,
      { answerId: fx.answerId, verdict: 'wrong', cause: '列式漏条件' });
    const { status } = await call(fx.base, 'POST', '/api/teacher/correct', fx.tok1,
      { answerId: fx.answerId, verdict: 'correct', reason: '复核后成立' });
    assert.equal(status, 200);
    const after = (await call(fx.base, 'GET', detailPath(fx), fx.tok1)).data;
    const round = after.items[0].rounds.at(-1);
    assert.equal(round.judgment.verdict, 'correct');
    assert.equal(round.judgment.source, 'teacher');
    assert.equal(round.corrections.length, 1);
    assert.equal(round.corrections[0].reason, '复核后成立');
  } finally { fx.server.close(); }
});
