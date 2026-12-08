// 配额配置页（I-30）：数据层 getQuotas/setQuotas 已存在（I-08），
// 本文件只验 HTTP 层：读默认、写覆盖持久化、非法值被拒、越权被拒。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw2' });
  const cls = A.createClass(db, t.id, '一班');
  const cls2 = A.createClass(db, t2.id, '二班');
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

test('Q1 未配过：读到默认值（总 8、下限 8、上限 60、难度 4/3/1）', async () => {
  const fx = await fixture();
  try {
    const r = await call(fx.base, 'GET', `/api/teacher/quotas?classId=${fx.cls.id}`, fx.tokT);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.quotas, {
      total: 8, minItems: 8, maxItems: 60,
      difficultyMix: { '基础': 4, '中等': 3, '困难': 1 }, typeMix: {},
    });
  } finally { fx.server.close(); }
});

test('Q2 写覆盖持久化：再读即新值，只改本班', async () => {
  const fx = await fixture();
  try {
    const put = await call(fx.base, 'PUT', '/api/teacher/quotas', fx.tokT, {
      classId: fx.cls.id,
      quotas: { total: 10, minItems: 6, maxItems: 12, difficultyMix: { '基础': 5, '中等': 3, '困难': 2 } },
    });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.equal(put.data.quotas.total, 10);
    assert.equal(put.data.quotas.minItems, 6);
    assert.deepEqual(put.data.quotas.difficultyMix, { '基础': 5, '中等': 3, '困难': 2 });
    const reread = await call(fx.base, 'GET', `/api/teacher/quotas?classId=${fx.cls.id}`, fx.tokT);
    assert.equal(reread.data.quotas.total, 10);
    const other = await call(fx.base, 'GET', `/api/teacher/quotas?classId=${fx.cls2.id}`, fx.tokT2);
    assert.equal(other.data.quotas.total, 8, '另一班不受影响');
  } finally { fx.server.close(); }
});

test('Q3 非法值被拒且不落库：总量 0、下限超上限、总量出界、难度负数、非整数、未知难度', async () => {
  const fx = await fixture();
  try {
    const bad = [
      { total: 0 },
      { total: 10, minItems: 10, maxItems: 6 },
      { total: 5, minItems: 8, maxItems: 60 },
      { total: 10, minItems: 6, maxItems: 12, difficultyMix: { '基础': -1 } },
      { total: 8.5 },
      { total: 10, minItems: 6, maxItems: 12, difficultyMix: { '超难': 1 } },
      { total: '10' },
    ];
    for (const quotas of bad) {
      const r = await call(fx.base, 'PUT', '/api/teacher/quotas', fx.tokT, { classId: fx.cls.id, quotas });
      assert.equal(r.status, 400, JSON.stringify({ quotas, r }));
      assert.ok(r.data.error);
    }
    const reread = await call(fx.base, 'GET', `/api/teacher/quotas?classId=${fx.cls.id}`, fx.tokT);
    assert.equal(reread.data.quotas.total, 8, '非法写入后仍为默认值');
  } finally { fx.server.close(); }
});

test('Q4 越权被拒：他人班级、缺 classId 均为 403', async () => {
  const fx = await fixture();
  try {
    const other = await call(fx.base, 'GET', `/api/teacher/quotas?classId=${fx.cls2.id}`, fx.tokT);
    assert.equal(other.status, 403);
    const putOther = await call(fx.base, 'PUT', '/api/teacher/quotas', fx.tokT,
      { classId: fx.cls2.id, quotas: { total: 10 } });
    assert.equal(putOther.status, 403);
    const noClass = await call(fx.base, 'GET', '/api/teacher/quotas', fx.tokT);
    assert.equal(noClass.status, 403);
  } finally { fx.server.close(); }
});
