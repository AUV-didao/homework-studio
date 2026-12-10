import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import { TOOL_DEFINITIONS, allToolSchemas } from '../src/tools/definitions.mjs';
import { createDispatcher, ToolError } from '../src/tools/dispatch.mjs';

function fixture() {
  const db = openDb(':memory:');
  const t1 = A.createUser(db, { role: 'teacher', username: 't1', displayName: '甲', password: 'pw' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '乙', password: 'pw' });
  const [s1] = [A.createUser(db, { role: 'student', username: 's1', displayName: '生', password: 'pw' })];
  const c1 = A.createClass(db, t1.id, '一班');
  return { db, t1, t2, s1, c1 };
}

test('T1 三个工具定义齐全：动作枚举与 JSON Schema 可导出', () => {
  assert.deepEqual(TOOL_DEFINITIONS.map((t) => t.name), ['homework_check', 'homework_build', 'homework_assign']);
  const schemas = allToolSchemas();
  for (const s of schemas) {
    assert.ok(s.parameters.properties.action.enum.includes('ping'));
    assert.ok(s.description.length > 20);
  }
});

test('T2 空动作 ping 可调用；未落地动作明确报 not_implemented', () => {
  const { db, t1 } = fixture();
  const d = createDispatcher({ db });
  const r = d.dispatch(t1, 'homework_check', 'ping');
  assert.equal(r.ok, true);
  assert.ok(r.actions.includes('review_summary'));
  assert.throws(() => d.dispatch(t1, 'homework_build', 'plan', { mode: 'by_goal' }),
    (e) => e instanceof ToolError && e.code === 'not_implemented');
  db.close();
});

test('T3 越权被拒：学生不能调、他班教师带班范围被拒、未登录被拒', () => {
  const { db, t1, t2, s1, c1 } = fixture();
  const d = createDispatcher({ db });
  assert.throws(() => d.dispatch(s1, 'homework_check', 'ping'), (e) => e.code === 'forbidden');
  assert.throws(() => d.dispatch(null, 'homework_check', 'ping'), (e) => e.code === 'unauthenticated');
  assert.throws(() => d.dispatch(t2, 'homework_check', 'ping', {}, { classId: c1.id }), (e) => e.code === 'forbidden');
  assert.equal(d.dispatch(t1, 'homework_check', 'ping', {}, { classId: c1.id }).ok, true);
  db.close();
});

test('T4 参数校验与召回接入：缺必填报错；调用前按班召回', () => {
  const { db, t1, c1 } = fixture();
  let recalledWith = null;
  const spy = { recall: (args) => { recalledWith = args; return { scope: { classId: args.classId }, memories: [] }; } };
  const d = createDispatcher({
    db, recallProvider: spy,
    handlers: { homework_check: { submissions: (ctx) => ({ scope: ctx.recall.scope }) } },
  });
  assert.throws(() => d.dispatch(t1, 'homework_check', 'submissions', {}), (e) => e.code === 'invalid_params');
  const r = d.dispatch(t1, 'homework_check', 'submissions', { assignmentId: 'a1' }, { classId: c1.id });
  assert.equal(recalledWith.classId, c1.id);
  assert.deepEqual(r.scope, { classId: c1.id });
  db.close();
});
