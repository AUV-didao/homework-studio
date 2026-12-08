// save_draft goalId 校验（I-41）：不存在的目标返回 400 参数错误，不得 500 直穿外键，
// 且校验失败时草稿不得落库；合法 goalId 与不挂目标的行为不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const cls = A.createClass(db, t.id, '一班');
  const standard = C.createStandard(db, { title: '高等数学A1' });
  const goal = C.createGoal(db, { unit: '函数与极限', name: '极限计算', kind: 'unit_target', standardId: standard.id });
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 't1', password: 'pw1' }),
  })).json()).token;
  return { db, server, base, cls, goal, token };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const draftCount = (db) => db.prepare('SELECT COUNT(*) AS n FROM drafts').get().n;
const itemsOf = (goalId) => Array.from({ length: 8 }, (_, i) => ({
  prompt: `题 ${i + 1}`, itemType: '计算', difficulty: '基础', goalId,
}));

test('G1 空字符串 goalId 返回 400 且草稿不落库', async () => {
  const fx = await fixture();
  try {
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/drafts', fx.token, {
      classId: fx.cls.id, title: '空目标', unit: '函数与极限', items: itemsOf(''),
    });
    assert.equal(status, 400);
    assert.equal(data.code, 'invalid_params');
    assert.match(data.error, /目标不存在/);
    assert.equal(draftCount(fx.db), 0);
  } finally { fx.server.close(); }
});

test('G2 伪造 uuid goalId 返回 400 且草稿不落库', async () => {
  const fx = await fixture();
  try {
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/drafts', fx.token, {
      classId: fx.cls.id, title: '假目标', unit: '函数与极限',
      items: itemsOf('00000000-0000-0000-0000-000000000000'),
    });
    assert.equal(status, 400);
    assert.equal(data.code, 'invalid_params');
    assert.match(data.error, /目标不存在/);
    assert.equal(draftCount(fx.db), 0);
  } finally { fx.server.close(); }
});

test('G3 合法 goalId 存草稿成功，不挂目标亦成功', async () => {
  const fx = await fixture();
  try {
    const ok = await call(fx.base, 'POST', '/api/teacher/drafts', fx.token, {
      classId: fx.cls.id, title: '有目标', unit: '函数与极限', items: itemsOf(fx.goal.id),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.itemCount, 8);
    const noGoal = await call(fx.base, 'POST', '/api/teacher/drafts', fx.token, {
      classId: fx.cls.id, title: '无目标', unit: '函数与极限',
      items: Array.from({ length: 8 }, (_, i) => ({ prompt: `题 ${i + 1}`, itemType: '计算', difficulty: '基础' })),
    });
    assert.equal(noGoal.status, 200);
    assert.equal(draftCount(fx.db), 2);
  } finally { fx.server.close(); }
});
