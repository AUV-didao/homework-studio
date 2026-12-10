// 学生改密与教师重置学生密码（I-33）：学生自助改密（验旧密）＋教师重置路径回归。
// 教师重置的接口与班级页入口已在 I-17 落地（AP2 覆盖同班重置），本件补学生自助改密与跨班 403。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw-t1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw-t2' });
  const cls = A.createClass(db, t.id, '一班');
  const cls2 = A.createClass(db, t2.id, '二班');
  const [s1] = A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw-s1' }]);
  const uploadDir = mkdtempSync(join(tmpdir(), 'hs-sp-'));
  const server = createAppServer({ db, uploadDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => call(base, '/api/login', { method: 'POST', body: { username: u, password: p } });
  return {
    db, t, t2, cls, cls2, s1, server, base, uploadDir, login,
    tokT: (await login('t1', 'pw-t1')).data.token,
    tokT2: (await login('t2', 'pw-t2')).data.token,
    tokS: (await login('s1', 'pw-s1')).data.token,
  };
}

async function call(base, path, { method = 'GET', token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function close(fx) {
  fx.server.close();
  rmSync(fx.uploadDir, { recursive: true, force: true });
}

test('SP1 学生自助改密：旧密失效、新密可登录、旧会话被吊销', async () => {
  const fx = await fixture();
  try {
    const ok = await call(fx.base, '/api/student/me/password', {
      method: 'POST', token: fx.tokS,
      body: { currentPassword: 'pw-s1', newPassword: 'pw-new' },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.relogin, true);

    const stale = await call(fx.base, '/api/student/assignments', { token: fx.tokS });
    assert.equal(stale.status, 401, '改密后旧会话应失效');
    const oldLogin = await fx.login('s1', 'pw-s1');
    assert.equal(oldLogin.status, 401, '旧密码应失效');
    const newLogin = await fx.login('s1', 'pw-new');
    assert.equal(newLogin.status, 200, '新密码应可登录');
  } finally { close(fx); }
});

test('SP2 改密验旧密：当前密码错 400 且密码不变；新密过短 400', async () => {
  const fx = await fixture();
  try {
    const wrong = await call(fx.base, '/api/student/me/password', {
      method: 'POST', token: fx.tokS,
      body: { currentPassword: '不对', newPassword: 'pw-new' },
    });
    assert.equal(wrong.status, 400);
    const short = await call(fx.base, '/api/student/me/password', {
      method: 'POST', token: fx.tokS,
      body: { currentPassword: 'pw-s1', newPassword: 'ab' },
    });
    assert.equal(short.status, 400);
    const still = await fx.login('s1', 'pw-s1');
    assert.equal(still.status, 200, '两次失败后原密码应仍有效');
  } finally { close(fx); }
});

test('SP3 教师不能调学生改密接口（403）；未登录 401', async () => {
  const fx = await fixture();
  try {
    const byTeacher = await call(fx.base, '/api/student/me/password', {
      method: 'POST', token: fx.tokT,
      body: { currentPassword: 'pw-t1', newPassword: 'pw-new' },
    });
    assert.equal(byTeacher.status, 403);
    const anon = await call(fx.base, '/api/student/me/password', {
      method: 'POST', body: { currentPassword: 'x', newPassword: 'pw-new' },
    });
    assert.equal(anon.status, 401);
  } finally { close(fx); }
});

test('SP4 教师重置回归：本班教师重置后学生新密可登录；非本班教师 403', async () => {
  const fx = await fixture();
  try {
    const cross = await call(fx.base, `/api/teacher/students/${fx.s1.id}/reset-password`, {
      method: 'POST', token: fx.tokT2, body: { password: 'pw-hack' },
    });
    assert.equal(cross.status, 403, '学生不在自己班里时不应能重置');
    const stillOld = await fx.login('s1', 'pw-s1');
    assert.equal(stillOld.status, 200, '被拒的重置不应改动密码');

    const ok = await call(fx.base, `/api/teacher/students/${fx.s1.id}/reset-password`, {
      method: 'POST', token: fx.tokT, body: { password: 'pw-reset' },
    });
    assert.equal(ok.status, 200);
    const relogin = await fx.login('s1', 'pw-reset');
    assert.equal(relogin.status, 200);
    const oldGone = await fx.login('s1', 'pw-s1');
    assert.equal(oldGone.status, 401);
  } finally { close(fx); }
});
