// 管理页与学生端改版回归（I-17）：班级 / 判据 / 账号三页 + 学生端回执。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { createAppServer } from '../src/server.mjs';

const publicFile = (name) => new URL(`../public/${name}`, import.meta.url);

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't', displayName: '师', password: 'pw-t' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw-t2' });
  const cls = A.createClass(db, t.id, '一班');
  A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  C.saveCriteria(db, { scopeKey: '一次函数', content: { 达到要求: '步骤完整' }, createdBy: t.id });
  C.createGoal(db, { unit: '一次函数', name: '会解一次函数', kind: 'unit_target' });
  const uploadDir = mkdtempSync(join(tmpdir(), 'hs-admin-'));
  const server = createAppServer({ db, uploadDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await call(base, '/api/login', { method: 'POST', body: { username: 't', password: 'pw-t' } });
  const login2 = await call(base, '/api/login', { method: 'POST', body: { username: 't2', password: 'pw-t2' } });
  const sLogin = await call(base, '/api/login', { method: 'POST', body: { username: 's1', password: 'pw' } });
  return {
    db, t, t2, cls, server, base, uploadDir,
    token: login.data.token, token2: login2.data.token, sToken: sLogin.data.token,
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

test('AP1 三个管理页与学生端都能取到、走共享壳、不引用外部地址', async () => {
  const fx = await fixture();
  try {
    for (const page of ['classes.html', 'criteria.html', 'account.html']) {
      const res = await fetch(`${fx.base}/${page}`);
      assert.equal(res.status, 200, page);
      const html = await res.text();
      assert.match(html, /src="\/shell\.js"/, `${page} 应引用共享壳`);
      assert.doesNotMatch(html, /https?:\/\//, `${page} 不应引用外部地址`);
    }
    for (const js of ['classes.js', 'criteria.js', 'account.js', 'shell.js']) {
      const res = await fetch(`${fx.base}/${js}`);
      assert.equal(res.status, 200, js);
      assert.match(res.headers.get('content-type'), /javascript/);
    }
    const student = await (await fetch(`${fx.base}/student.html`)).text();
    assert.match(student, /id="detailBody"/);
    const studentJs = await readFile(publicFile('student.js'), 'utf8');
    assert.doesNotMatch(studentJs, /alert\(/, '学生端不应再用 alert');
    assert.match(studentJs, /回执/, '学生端应有页内回执卡片');
  } finally { close(fx); }
});

test('AP2 班级管理：建班、名单、批量导入（重复用户名整批失败）、重置密码', async () => {
  const fx = await fixture();
  try {
    const created = await call(fx.base, '/api/teacher/classes', {
      method: 'POST', token: fx.token, body: { name: '二班' },
    });
    assert.equal(created.status, 200);
    const list = await call(fx.base, '/api/teacher/classes', { token: fx.token });
    assert.equal(list.data.classes.length, 2);

    const bad = await call(fx.base, `/api/teacher/classes/${fx.cls.id}/students/import`, {
      method: 'POST', token: fx.token,
      body: { students: [
        { username: 's2', displayName: '学生乙', password: 'pw' },
        { username: 's1', displayName: '重名', password: 'pw' },
      ] },
    });
    assert.notEqual(bad.status, 200, '重复用户名应整批失败');
    const afterBad = await call(fx.base, `/api/teacher/classes/${fx.cls.id}/students`, { token: fx.token });
    assert.equal(afterBad.data.students.length, 1, '失败的一批不应落库');

    const ok = await call(fx.base, `/api/teacher/classes/${fx.cls.id}/students/import`, {
      method: 'POST', token: fx.token,
      body: { students: [
        { username: 's2', displayName: '学生乙', password: 'pw' },
        { username: 's3', displayName: '学生丙', password: 'pw' },
      ] },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.created.length, 2);
    const students = await call(fx.base, `/api/teacher/classes/${fx.cls.id}/students`, { token: fx.token });
    assert.equal(students.data.students.length, 3);

    const s2 = students.data.students.find((s) => s.username === 's2');
    const reset = await call(fx.base, `/api/teacher/students/${s2.id}/reset-password`, {
      method: 'POST', token: fx.token, body: { password: 'new-pw' },
    });
    assert.equal(reset.status, 200);
    const relogin = await call(fx.base, '/api/login', { method: 'POST', body: { username: 's2', password: 'new-pw' } });
    assert.equal(relogin.status, 200);
    // 别人的班：403
    const cross = await call(fx.base, `/api/teacher/classes/${fx.cls.id}/students`, { token: fx.token2 });
    assert.equal(cross.status, 403);
  } finally { close(fx); }
});

test('AP3 判据管理：读当前版本与时间线、保存新版不改旧版、新增目标', async () => {
  const fx = await fixture();
  try {
    const before = await call(fx.base, '/api/teacher/criteria?unit=一次函数', { token: fx.token });
    assert.equal(before.data.current.version, 1);
    assert.equal(before.data.versions.length, 1);
    assert.equal(before.data.goals.length, 1);

    const saved = await call(fx.base, '/api/teacher/criteria', {
      method: 'POST', token: fx.token,
      body: { unit: '一次函数', content: { 达到要求: '步骤完整且结论正确', 未达到: '关键步骤缺失' } },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.criteria.version, 2);

    const after = await call(fx.base, '/api/teacher/criteria?unit=一次函数', { token: fx.token });
    assert.equal(after.data.versions.length, 2);
    assert.equal(after.data.versions[0].content['达到要求'], '步骤完整', 'v1 内容不应被改写');
    assert.equal(after.data.current.version, 2);

    const goal = await call(fx.base, '/api/teacher/goals', {
      method: 'POST', token: fx.token,
      body: { unit: '一次函数', name: '观察：列式是否完整', kind: 'observation' },
    });
    assert.equal(goal.status, 200);
    const goals = await call(fx.base, '/api/teacher/criteria?unit=一次函数', { token: fx.token });
    assert.equal(goals.data.goals.length, 2);

    const empty = await call(fx.base, '/api/teacher/criteria', {
      method: 'POST', token: fx.token, body: { unit: '', content: {} },
    });
    assert.equal(empty.status, 400);
  } finally { close(fx); }
});

test('AP4 账号：读身份、改密码要验旧密码、改后旧会话失效', async () => {
  const fx = await fixture();
  try {
    const me = await call(fx.base, '/api/teacher/me', { token: fx.token });
    assert.equal(me.data.user.username, 't');
    assert.equal(me.data.user.role, 'teacher');

    const wrong = await call(fx.base, '/api/teacher/me/password', {
      method: 'POST', token: fx.token, body: { currentPassword: '错密码', newPassword: 'new-pw-t' },
    });
    assert.equal(wrong.status, 400);
    const short = await call(fx.base, '/api/teacher/me/password', {
      method: 'POST', token: fx.token, body: { currentPassword: 'pw-t', newPassword: 'ab' },
    });
    assert.equal(short.status, 400);

    const ok = await call(fx.base, '/api/teacher/me/password', {
      method: 'POST', token: fx.token, body: { currentPassword: 'pw-t', newPassword: 'new-pw-t' },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.relogin, true);
    const stale = await call(fx.base, '/api/teacher/me', { token: fx.token });
    assert.equal(stale.status, 401, '改密码后旧会话应失效');
    const relogin = await call(fx.base, '/api/login', { method: 'POST', body: { username: 't', password: 'new-pw-t' } });
    assert.equal(relogin.status, 200);

    // 学生调教师接口：403
    const forbidden = await call(fx.base, '/api/teacher/me', { token: fx.sToken });
    assert.equal(forbidden.status, 403);
  } finally { close(fx); }
});

test('AP5 学生端提交返回回执（submissionId / receivedAt / queuedCount）', async () => {
  const fx = await fixture();
  try {
    const { createDispatcher } = await import('../src/tools/dispatch.mjs');
    const { buildHandlers } = await import('../src/build.mjs');
    const { assignHandlers } = await import('../src/assign.mjs');
    const d = createDispatcher({ db: fx.db, handlers: [buildHandlers(), assignHandlers()] });
    const items = Array.from({ length: 8 }, (_, i) => ({ prompt: `解方程 x+${i}=${i + 2}`, itemType: '解答', difficulty: '基础' }));
    const draft = d.dispatch(fx.t, 'homework_build', 'save_draft',
      { title: '一次函数练习', unit: '一次函数', items }, { classId: fx.cls.id });
    const pub = d.dispatch(fx.t, 'homework_assign', 'publish', { draftId: draft.draftId }, { classId: fx.cls.id });
    const detail = await call(fx.base, `/api/student/assignments/${pub.assignmentId}`, { token: fx.sToken });
    assert.equal(detail.status, 200);
    const itemId = detail.data.items[0].id;
    const sub = await call(fx.base, `/api/student/assignments/${pub.assignmentId}/submit`, {
      method: 'POST', token: fx.sToken,
      body: { answers: { [itemId]: 'x=1' }, kind: 'initial', hintSeen: false },
    });
    assert.equal(sub.status, 200);
    assert.ok(sub.data.receipt.submissionId);
    assert.ok(sub.data.receipt.receivedAt);
    assert.equal(sub.data.receipt.queuedCount, 1);
  } finally { close(fx); }
});

test('AP6 无障碍底线：reduced-motion、焦点环、40px 点击区、发送状态、窄屏默认收栏', async () => {
  const css = await readFile(publicFile('app.css'), 'utf8');
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.icon-btn \{\s*width: 40px/);
  assert.match(css, /\.composer \.attach-btn \{\s*width: 40px/);
  assert.match(css, /body\.sidebar-collapsed \.sidebar \{ margin-left:/, '窄屏收起时左栏应移出画布');
  const shellJs = await readFile(publicFile('shell.js'), 'utf8');
  assert.match(shellJs, /innerWidth <= 760/, '窄屏首次打开应默认收起左栏');
  const teacherJs = await readFile(publicFile('teacher.js'), 'utf8');
  assert.match(teacherJs, /sendStatus/);
  assert.match(teacherJs, /内容已保留/);
  const teacherHtml = await readFile(publicFile('teacher.html'), 'utf8');
  assert.match(teacherHtml, /id="sendStatus"/);
});
