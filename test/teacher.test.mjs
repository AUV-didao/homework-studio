import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { createDispatcher } from '../src/tools/dispatch.mjs';
import { buildHandlers } from '../src/build.mjs';
import { assignHandlers } from '../src/assign.mjs';
import { gradingHandlers } from '../src/grading.mjs';
import { checkHandlers } from '../src/check.mjs';
import { createAppServer, parseSlashCommand, SLASH_COMMANDS } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't', displayName: '师', password: 'pw-t' });
  const clsA = A.createClass(db, t.id, '一班');
  const clsB = A.createClass(db, t.id, '二班');
  A.importStudents(db, t.id, clsA.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  C.saveCriteria(db, { scopeKey: '一元一次方程', content: { rules: ['列式完整'] }, createdBy: t.id });
  const d = createDispatcher({ db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()] });
  const publishIn = (cls) => {
    const items = Array.from({ length: 8 }, (_, i) => ({ prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础' }));
    const draft = d.dispatch(t, 'homework_build', 'save_draft', { title: '练习', unit: '一元一次方程', items }, { classId: cls.id });
    return d.dispatch(t, 'homework_assign', 'publish', { draftId: draft.draftId }, { classId: cls.id });
  };
  const pubA = publishIn(clsA);
  const uploadDir = mkdtempSync(join(tmpdir(), 'hs-up-'));
  const server = createAppServer({ db, uploadDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await call(base, '/api/login', { method: 'POST', body: { username: 't', password: 'pw-t' } });
  return { db, t, clsA, clsB, d, pubA, server, base, token: login.data.token, uploadDir };
}

async function call(base, path, { method = 'GET', token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('TC1 斜杠命令与直接调工具结果一致；命令表可取', async () => {
  const fx = await fixture();
  assert.deepEqual(SLASH_COMMANDS.map((c) => c.command), ['/check', '/build', '/assign']);
  assert.deepEqual(parseSlashCommand('/check'), { tool: 'homework_check', action: 'review_summary', params: {} });
  const conv = await call(fx.base, '/api/conversations', {
    method: 'POST', token: fx.token, body: { classId: fx.clsA.id, title: '备课' },
  });
  const convId = conv.data.conversation.id;
  const viaSlash = await call(fx.base, `/api/conversations/${convId}/messages`, {
    method: 'POST', token: fx.token, body: { content: '/check' },
  });
  assert.equal(viaSlash.data.routed, 'tool');
  const direct = fx.d.dispatch(fx.t, 'homework_check', 'review_summary', {}, { classId: fx.clsA.id });
  assert.deepEqual(viaSlash.data.toolResult, direct);
  fx.server.close();
  rmSync(fx.uploadDir, { recursive: true, force: true });
});

test('TC2 普通备注只落库不假装执行；切班后 /check 召回范围随班变', async () => {
  const fx = await fixture();
  const convB = await call(fx.base, '/api/conversations', {
    method: 'POST', token: fx.token, body: { classId: fx.clsB.id, title: '二班会话' },
  });
  const nl = await call(fx.base, `/api/conversations/${convB.data.conversation.id}/messages`, {
    method: 'POST', token: fx.token, body: { content: '课堂备忘' },
  });
  assert.equal(nl.data.routed, 'vika');
  assert.equal(nl.data.toolResult, null);
  assert.equal(nl.data.answer, null);
  // 二班没有已发布作业 → /check 在该班范围下找不到作业
  const chk = await call(fx.base, `/api/conversations/${convB.data.conversation.id}/messages`, {
    method: 'POST', token: fx.token, body: { content: '/check' },
  });
  assert.equal(chk.status, 400);
  // 会话列表是单一列表，不按班分区
  const list = await call(fx.base, '/api/conversations', { token: fx.token });
  assert.equal(list.data.conversations.length, 1);
  fx.server.close();
  rmSync(fx.uploadDir, { recursive: true, force: true });
});

test('TC3 附件上传：文件落盘、消息带附件记录', async () => {
  const fx = await fixture();
  const conv = await call(fx.base, '/api/conversations', {
    method: 'POST', token: fx.token, body: { classId: fx.clsA.id, title: '带附件' },
  });
  const up = await call(fx.base, `/api/conversations/${conv.data.conversation.id}/attachments`, {
    method: 'POST', token: fx.token,
    body: { name: '原卷.txt', mime: 'text/plain', contentBase64: Buffer.from('题面内容').toString('base64') },
  });
  assert.equal(up.status, 200);
  assert.equal(up.data.attachment.name, '原卷.txt');
  assert.ok(existsSync(up.data.attachment.storedPath));
  const msg = fx.db.prepare('SELECT * FROM messages WHERE conversation_id = ?').get(conv.data.conversation.id);
  assert.equal(JSON.parse(msg.attachments)[0].name, '原卷.txt');
  fx.server.close();
  rmSync(fx.uploadDir, { recursive: true, force: true });
});

test('TC4 教师页静态结构：走共享壳、左栏四块、折叠状态脚本、命令补全', async () => {
  const fx = await fixture();
  const page = await (await fetch(`${fx.base}/teacher.html`)).text();
  assert.match(page, /src="\/shell\.js"/, '教师页应引用共享壳');
  assert.match(page, /id="sendStatus"/, '教师页应有发送状态行');
  // 左栏结构由共享壳渲染：会话 / 看板 / 上下文 / 管理
  const shell = await (await fetch(`${fx.base}/shell.js`)).text();
  for (const marker of ['会话', '检查批改看板', '当前班级（召回范围）', '判据管理', '班级管理']) {
    assert.ok(shell.includes(marker), `共享壳缺 ${marker}`);
  }
  assert.ok(shell.includes('hs_sidebar_collapsed'));
  assert.ok(shell.includes('localStorage'));
  const js = await (await fetch(`${fx.base}/teacher.js`)).text();
  assert.ok(js.includes('hsInitShell'), '教师页应经共享壳初始化');
  assert.ok(js.includes('sendStatus'));
  fx.server.close();
  rmSync(fx.uploadDir, { recursive: true, force: true });
});

test('TC5 切班后会话范围与当前班级一致：不一致拒绝且不落消息、不跨班查询', async () => {
  const fx = await fixture();
  try {
  const convA = await call(fx.base, '/api/conversations', {
    method: 'POST', token: fx.token, body: { classId: fx.clsA.id, title: '一班会话' },
  });
  const convAId = convA.data.conversation.id;
  // 左栏已切到二班、却仍往一班会话发 /check：必须拒绝，不能按一班范围返回讲评
  const mismatch = await call(fx.base, `/api/conversations/${convAId}/messages`, {
    method: 'POST', token: fx.token, body: { content: '/check', classId: fx.clsB.id },
  });
  assert.equal(mismatch.status, 400);
  assert.match(mismatch.data.error, /当前班级与会话班级不一致/);
  const afterMismatch = fx.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(convAId);
  assert.equal(afterMismatch.n, 0, '范围不一致时不应把消息写入原班级会话');
  // 无权班级直接拒绝
  const forbidden = await call(fx.base, `/api/conversations/${convAId}/messages`, {
    method: 'POST', token: fx.token, body: { content: '/check', classId: 'no-such-class' },
  });
  assert.equal(forbidden.status, 403);
  // 当前班级与会话一致时正常返回该班讲评
  const ok = await call(fx.base, `/api/conversations/${convAId}/messages`, {
    method: 'POST', token: fx.token, body: { content: '/check', classId: fx.clsA.id },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.toolResult.assignmentId, fx.pubA.assignmentId);
  } finally {
    fx.server.close();
    rmSync(fx.uploadDir, { recursive: true, force: true });
  }
});

test('TC6 快捷入口可点击完成：讲评直达、出题进草稿流程、发布先选草稿再确认、无假问答入口', async () => {
  const fx = await fixture();
  try {
  const page = await (await fetch(`${fx.base}/teacher.html`)).text();
  for (const action of ['check', 'build', 'publish']) {
    assert.ok(page.includes(`data-action="${action}"`), `快捷入口缺 data-action=${action}`);
  }
  assert.ok(!page.includes('data-fill="/build'), '出题入口不应只填入缺参数的 /build');
  assert.ok(!page.includes('data-fill="/assign'), '发布入口不应只填入缺参数的 /assign');
  assert.ok(!page.includes('问问 Vika'), '不展示未接入的 Vika 入口');
  assert.ok(page.includes('本班作业问答'), '应清楚标明本地问答范围');
  const js = await (await fetch(`${fx.base}/teacher.js`)).text();
  assert.ok(js.includes("location.href = '/compose.html'"), '出题应进入可编辑草稿流程');
  assert.ok(js.includes('/api/teacher/drafts?classId='), '发布应从当前班级草稿中选择');
  assert.ok(js.includes("d.status === 'draft'"), '发布选择应只列未发布草稿');
  assert.ok(js.includes('确认发布'), '发布前应有明确确认');
  assert.ok(js.includes('classId: currentClassId'), '发送应带当前班级范围');
  assert.ok(js.includes('conversationClassId'), '切班应切换到该班会话而非沿用最近一条');
  // 发布选择的数据面：只回当前班级草稿，不跨班
  const items = Array.from({ length: 8 }, (_, i) => ({ prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础' }));
  const draftA = fx.d.dispatch(fx.t, 'homework_build', 'save_draft',
    { title: '一班未发布', unit: '一元一次方程', items }, { classId: fx.clsA.id });
  fx.d.dispatch(fx.t, 'homework_build', 'save_draft',
    { title: '二班未发布', unit: '一元一次方程', items }, { classId: fx.clsB.id });
  const drafts = await call(fx.base, `/api/teacher/drafts?classId=${fx.clsA.id}`, { token: fx.token });
  const unpublished = drafts.data.drafts.filter((d) => d.status === 'draft');
  assert.deepEqual(unpublished.map((d) => d.id), [draftA.draftId]);
  } finally {
    fx.server.close();
    rmSync(fx.uploadDir, { recursive: true, force: true });
  }
});

test('TC7 点击发送读取输入框；快捷讲评独立发送 /check 并保留未发送的文字', async () => {
  const fx = await fixture();
  try {
    const node = () => ({ children: [], style: {}, appendChild(child) { this.children.push(child); }, scrollIntoView() {} });
    const nodes = { input: { value: '', addEventListener() {} }, sendBtn: {}, attachBtn: {}, attach: {}, sendStatus: {}, messages: node() };
    const check = { dataset: { action: 'check' } };
    const js = await (await fetch(`${fx.base}/teacher.js`)).text();
    await runInNewContext(js, {
      document: { getElementById: id => nodes[id], querySelectorAll: () => [check], createElement: node },
      localStorage: { getItem: key => ({ hs_teacher_token: fx.token, hs_current_class: fx.clsA.id })[key] },
      hsInitShell: async () => ({ loggedIn: false }), hsRenderLogin() {},
      fetch: (path, options) => fetch(fx.base + path, options),
    });
    nodes.input.value = '课堂备忘';
    await nodes.sendBtn.onclick(new Event('click'));
    assert.equal(nodes.input.value, '');
    nodes.input.value = '上次作业哪道题错得最多？';
    await nodes.sendBtn.onclick(new Event('click'));
    assert.equal(nodes.input.value, '');
    assert.ok(nodes.messages.children.some(card => card.children[0]?.textContent === '本班作业问答'));
    nodes.input.value = '还没发出的内容';
    await check.onclick(new Event('click'));
    assert.equal(nodes.input.value, '还没发出的内容');
    assert.equal(nodes.sendStatus.textContent, '');
    const messages = fx.db.prepare("SELECT content FROM messages WHERE role = 'user' ORDER BY rowid").all();
    assert.deepEqual(messages.map(row => row.content), ['课堂备忘', '上次作业哪道题错得最多？', '/check']);
    assert.equal(fx.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE role = 'assistant'").get().n, 1);
    assert.equal(fx.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE role = 'tool'").get().n, 1);
  } finally {
    fx.server.close();
    rmSync(fx.uploadDir, { recursive: true, force: true });
  }
});
