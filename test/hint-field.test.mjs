// 题目提示字段（I-28）：提示从题库/手编 → 草稿 → 发布冻结 → 学生端全链路，
// 超长提示被拒，改分类不抹提示，题库重复导入按内置提示补填空提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { importQuestionBank, listQuestionBank, QUESTION_BANK_SEED } from '../src/question-bank.mjs';
import { createDispatcher } from '../src/tools/dispatch.mjs';
import { buildHandlers } from '../src/build.mjs';
import { assignHandlers } from '../src/assign.mjs';
import { gradingHandlers } from '../src/grading.mjs';
import { checkHandlers } from '../src/check.mjs';
import { createAppServer } from '../src/server.mjs';

test('H1 题库：33 道全带提示，导入幂等不丢提示', () => {
  const db = openDb(':memory:');
  for (const q of QUESTION_BANK_SEED) assert.ok(q.hint && q.hint.length <= 2000, '每道题都带提示');
  const first = importQuestionBank(db);
  assert.equal(first.added, 33);
  assert.equal(first.backfilled, 0);
  const second = importQuestionBank(db);
  assert.equal(second.added, 0);
  assert.equal(second.backfilled, 0);
  assert.equal(second.total, 33);
  const all = listQuestionBank(db);
  assert.ok(all.every((q) => q.hint));
  assert.equal(listQuestionBank(db, { q: '莱布尼茨' }).length, 0); // 考法与提示都不在题面里
  assert.ok(listQuestionBank(db, { q: '配方' }).length === 0); // 提示不在题面里，不参与关键词筛
  db.close();
});

test('H2 题库导入：已入库空提示按内置提示补填，已有提示不被覆盖', () => {
  const db = openDb(':memory:');
  const items = [{ unit: '函数与极限', prompt: '求极限 lim(x→0) sin x / x', itemType: '计算', difficulty: '基础', hint: '' }];
  const first = importQuestionBank(db, items);
  assert.equal(first.added, 1);
  assert.equal(listQuestionBank(db)[0].hint, '');
  const second = importQuestionBank(db, [{ ...items[0], hint: '重要极限：lim(x→0) sin x / x = 1' }]);
  assert.equal(second.added, 0);
  assert.equal(second.backfilled, 1);
  assert.equal(listQuestionBank(db)[0].hint, '重要极限：lim(x→0) sin x / x = 1');
  const third = importQuestionBank(db, [{ ...items[0], hint: '另一条提示' }]);
  assert.equal(third.backfilled, 0);
  assert.equal(listQuestionBank(db)[0].hint, '重要极限：lim(x→0) sin x / x = 1');
  db.close();
});

async function fixture() {
  const db = openDb(':memory:');
  importQuestionBank(db);
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const cls = A.createClass(db, t.id, '一班');
  const [s1] = A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  const standard = C.createStandard(db, { title: '高等数学A1' });
  const goal = C.createGoal(db, { unit: '函数与极限', name: '极限计算', kind: 'unit_target', standardId: standard.id });
  C.saveCriteria(db, { scopeKey: '函数与极限', content: { rules: ['步骤完整'] }, createdBy: t.id });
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

test('H3 提示全链：题库选题存草稿 → 发布 → 学生端可见提示', async () => {
  const fx = await fixture();
  try {
    const bank = await call(fx.base, 'GET', '/api/teacher/question-bank?unit=函数与极限', fx.tokT);
    assert.equal(bank.data.questions.length, 8);
    assert.ok(bank.data.questions.every((q) => q.hint));
    const picked = bank.data.questions.map((q) => ({
      prompt: q.prompt, itemType: q.itemType, difficulty: q.difficulty,
      examMethod: q.examMethod ?? undefined, hint: q.hint, goalId: fx.goal.id,
    }));
    const saved = await call(fx.base, 'POST', '/api/teacher/drafts', fx.tokT, {
      classId: fx.cls.id, title: '极限练习', unit: '函数与极限', items: picked,
    });
    assert.equal(saved.status, 200);
    const detail = await call(fx.base, 'GET', `/api/teacher/drafts/${saved.data.draftId}`, fx.tokT);
    assert.ok(detail.data.items.every((it) => it.hint));
    const pub = await call(fx.base, 'POST', `/api/teacher/drafts/${saved.data.draftId}/publish`, fx.tokT, {});
    assert.equal(pub.status, 200);
    const paper = await call(fx.base, 'GET', `/api/student/assignments/${pub.data.assignmentId}`, fx.tokS);
    assert.equal(paper.status, 200);
    assert.equal(paper.data.items.length, 8);
    assert.ok(paper.data.items.every((it) => it.hint));
    assert.equal(paper.data.items[0].hint, bank.data.questions[0].hint);
  } finally { fx.server.close(); }
});

test('H4 超长提示存草稿被拒（invalid_draft），且不落库', async () => {
  const fx = await fixture();
  try {
    const items = Array.from({ length: 8 }, (_, i) => ({
      prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础',
      hint: i === 0 ? '提'.repeat(2001) : '',
    }));
    const { status, data } = await call(fx.base, 'POST', '/api/teacher/drafts', fx.tokT, {
      classId: fx.cls.id, title: '练习', unit: '函数与极限', items,
    });
    assert.equal(status, 400);
    assert.match(data.error, /提示/);
    assert.equal(fx.db.prepare('SELECT COUNT(*) AS n FROM drafts').get().n, 0);
  } finally { fx.server.close(); }
});

test('H5 改分类不抹提示：提示随草稿项保留', async () => {
  const fx = await fixture();
  try {
    const items = Array.from({ length: 8 }, (_, i) => ({
      prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础', hint: `第 ${i + 1} 题的提示`, goalId: fx.goal.id,
    }));
    const saved = await call(fx.base, 'POST', '/api/teacher/drafts', fx.tokT, {
      classId: fx.cls.id, title: '练习', unit: '函数与极限', items,
    });
    assert.equal(saved.status, 200);
    const detail = await call(fx.base, 'GET', `/api/teacher/drafts/${saved.data.draftId}`, fx.tokT);
    const item0 = detail.data.items[0];
    const revised = await call(fx.base, 'POST', `/api/teacher/drafts/${saved.data.draftId}/revise`, fx.tokT, {
      itemId: item0.id, classification: { difficulty: '中等' },
    });
    assert.equal(revised.status, 200);
    const after = await call(fx.base, 'GET', `/api/teacher/drafts/${saved.data.draftId}`, fx.tokT);
    assert.equal(after.data.items[0].hint, '第 1 题的提示');
    assert.equal(after.data.items[0].final_classification.difficulty, '中等');
  } finally { fx.server.close(); }
});

test('H6 出题依据：强化模式复用的历史原题带提示', () => {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const cls = A.createClass(db, t.id, '一班');
  A.importStudents(db, t.id, cls.id, [{ username: 's1', displayName: '学生甲', password: 'pw' }]);
  const d = createDispatcher({ db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()] });
  const ctx = { classId: cls.id };
  const items = Array.from({ length: 8 }, (_, i) => ({
    prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础', hint: `提示 ${i + 1}`,
  }));
  const draft = d.dispatch(t, 'homework_build', 'save_draft', { title: '练习', unit: '函数与极限', items }, ctx);
  d.dispatch(t, 'homework_assign', 'publish', { draftId: draft.draftId }, ctx);
  const context = d.dispatch(t, 'homework_build', 'context', { unit: '函数与极限', mode: 'reinforcement' }, ctx);
  assert.equal(context.reusableItems.length, 8);
  assert.ok(context.reusableItems.every((it) => it.hint));
  assert.equal(context.reusableItems[0].hint, '提示 1');
  db.close();
});
