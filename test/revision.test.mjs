// 订正开关（I-26）：教师侧写入路径——开放后学生可订正，关闭恒拒，他人不可操作。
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
  const itemId = db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal LIMIT 1').get(pub.assignmentId).id;
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return {
    db, server, base, itemId, assignmentId: pub.assignmentId,
    tokT: await login('t1', 'pw1'), tokT2: await login('t2', 'pw2'), tokS: await login('s1', 'pw'),
  };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('R1 订正开关全链：未开放被拒 → 教师开放 → 学生订正成功 → 关闭再拒', async () => {
  const fx = await fixture();
  try {
    const submit = (kind) => call(fx.base, 'POST', `/api/student/assignments/${fx.assignmentId}/submit`, fx.tokS,
      { answers: { [fx.itemId]: '订正后的列式' }, kind });
    assert.equal((await submit('initial')).status, 200);
    const denied = await submit('revision');
    assert.equal(denied.status, 400);
    assert.match(denied.data.error, /尚未开放订正/);
    const opened = await call(fx.base, 'POST', `/api/teacher/assignments/${fx.assignmentId}/revision`, fx.tokT, { open: true });
    assert.equal(opened.status, 200);
    assert.equal(opened.data.revisionOpen, true);
    assert.equal((await submit('revision')).status, 200);
    const closed = await call(fx.base, 'POST', `/api/teacher/assignments/${fx.assignmentId}/revision`, fx.tokT, { open: false });
    assert.equal(closed.data.revisionOpen, false);
    assert.equal((await submit('revision')).status, 400);
  } finally { fx.server.close(); }
});

test('R2 订正开关：他人作业不可操作（forbidden）', async () => {
  const fx = await fixture();
  try {
    const { status, data } = await call(fx.base, 'POST', `/api/teacher/assignments/${fx.assignmentId}/revision`, fx.tokT2, { open: true });
    assert.equal(status, 400);
    assert.equal(data.code, 'forbidden');
  } finally { fx.server.close(); }
});
