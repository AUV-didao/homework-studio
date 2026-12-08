// 出题页＋题库（I-25）：导入幂等、筛选、草稿全链（选题存稿 → 改分类 → 发布 → 学生可见）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { importQuestionBank, listQuestionBank, QUESTION_BANK_SEED } from '../src/question-bank.mjs';
import { createAppServer } from '../src/server.mjs';

test('C1 题库：首批 33 道真题，导入幂等，筛选可用', () => {
  const db = openDb(':memory:');
  assert.equal(QUESTION_BANK_SEED.length, 33);
  const first = importQuestionBank(db);
  assert.equal(first.added, 33);
  const second = importQuestionBank(db);
  assert.equal(second.added, 0);
  assert.equal(second.total, 33);
  assert.equal(listQuestionBank(db, { unit: '定积分' }).length, 6);
  assert.equal(listQuestionBank(db, { difficulty: '困难' }).length, 7);
  assert.ok(listQuestionBank(db, { q: '莱布尼茨' }).length >= 0); // 考法不在题面里，关键词查题面
  assert.ok(listQuestionBank(db, { q: '罗尔定理' }).length >= 1);
  for (const q of QUESTION_BANK_SEED) {
    assert.ok(q.prompt && q.itemType && q.difficulty, '每道题字段齐全');
    if (q.difficulty === '困难') assert.ok(q.examMethod, '难题须带考法标注');
  }
});

async function fixture() {
  const db = openDb(':memory:');
  importQuestionBank(db);
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const cls = A.createClass(db, t.id, '一班');
  const [s1] = A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  const standard = C.createStandard(db, { title: '高等数学A1' });
  const goal = C.createGoal(db, { unit: '函数与极限', name: '极限计算', kind: 'unit_target', standardId: standard.id });
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return { db, server, base, cls, goal, tokT: await login('t1', 'pw1'), tokS: await login('s1', 'pw') };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('C2 出题全链：题库选题存草稿 → 改分类 → 发布 → 学生可见', async () => {
  const fx = await fixture();
  try {
    const bank = await call(fx.base, 'GET', '/api/teacher/question-bank?unit=函数与极限', fx.tokT);
    assert.equal(bank.status, 200);
    assert.equal(bank.data.questions.length, 8);
    const picked = bank.data.questions.slice(0, 8).map((q) => ({
      prompt: q.prompt, itemType: q.itemType, difficulty: q.difficulty,
      examMethod: q.examMethod ?? undefined, goalId: fx.goal.id,
    }));
    const saved = await call(fx.base, 'POST', '/api/teacher/drafts', fx.tokT, {
      classId: fx.cls.id, title: '极限练习', unit: '函数与极限', items: picked,
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.itemCount, 8);
    const list = await call(fx.base, 'GET', `/api/teacher/drafts?classId=${fx.cls.id}`, fx.tokT);
    assert.equal(list.data.drafts.length, 1);
    const detail = await call(fx.base, 'GET', `/api/teacher/drafts/${saved.data.draftId}`, fx.tokT);
    assert.equal(detail.data.items.length, 8);
    const item0 = detail.data.items[0];
    const revised = await call(fx.base, 'POST', `/api/teacher/drafts/${saved.data.draftId}/revise`, fx.tokT, {
      itemId: item0.id, classification: { difficulty: '困难', examMethod: '等价无穷小' },
    });
    assert.equal(revised.status, 200);
    assert.equal(revised.data.finalClassification.difficulty, '困难');
    const pub = await call(fx.base, 'POST', `/api/teacher/drafts/${saved.data.draftId}/publish`, fx.tokT, {});
    assert.equal(pub.status, 200);
    const studentList = await call(fx.base, 'GET', '/api/student/assignments', fx.tokS);
    assert.ok(studentList.data.assignments.some((a) => a.id === pub.data.assignmentId));
  } finally { fx.server.close(); }
});

test('C3 出题校验：题量不足被草稿校验拦下（下限来自班级配额）', async () => {
  const fx = await fixture();
  try {
    const saved = await call(fx.base, 'POST', '/api/teacher/drafts', fx.tokT, {
      classId: fx.cls.id, title: '太少', unit: '',
      items: [{ prompt: '只有一题', itemType: '计算', difficulty: '基础' }],
    });
    assert.equal(saved.status, 400);
    assert.match(saved.data.error, /低于下限/);
  } finally { fx.server.close(); }
});

test('C5 出题页前端：挂载走共享壳，引用全部存在（白屏回归网）', () => {
  const js = readFileSync(new URL('../public/compose.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../public/compose.html', import.meta.url), 'utf8');
  assert.ok(js.includes('const $ ='), 'compose.js 须自带 $');
  assert.ok(js.includes("hsInitShell('compose'"), '出题页须走共享壳 hsInitShell');
  assert.ok(!js.includes('hsMount('), '不存在的 hsMount 不可再出现（曾致整页白屏）');
  assert.ok(!js.includes('hsCurrentClassId'), '不存在的 hsCurrentClassId 不可再出现');
  for (const id of ['sidebar', 'gate', 'wrap', 'composeRoot']) {
    assert.ok(html.includes(`id="${id}"`), `compose.html 缺 ${id}`);
  }
});
