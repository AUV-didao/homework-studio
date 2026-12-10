import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { createDispatcher } from '../src/tools/dispatch.mjs';
import { buildHandlers } from '../src/build.mjs';
import { setQuotas } from '../src/config.mjs';

function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't', displayName: '师', password: 'pw' });
  const cls = A.createClass(db, t.id, '一班');
  C.saveCriteria(db, { scopeKey: '一元一次方程', content: { rules: ['列式完整'] }, createdBy: t.id });
  const g = C.createGoal(db, { unit: '一元一次方程', name: '列式', kind: 'observation' });
  const d = createDispatcher({ db, handlers: buildHandlers() });
  return { db, t, cls, g, d };
}

const items = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({
  prompt: `解方程 ${i + 1}x + ${i} = ${i + 3}`, itemType: '解答', difficulty: '基础', goalId: extra.goalId,
  variantKey: i % 2 ? 'support' : 'base', ...extra.per?.(i),
}));

test('B1 context 返回判据与目标；综合卷不带个人学情、强化才带原题', () => {
  const { t, cls, d } = fixture();
  const ctx = { classId: cls.id };
  const r = d.dispatch(t, 'homework_build', 'context', { unit: '一元一次方程', mode: 'comprehensive' }, ctx);
  assert.equal(r.criteriaVersion.version, 1);
  assert.equal(r.goals.length, 1);
  assert.equal(r.reusableItems, undefined);
  const r2 = d.dispatch(t, 'homework_build', 'context', { unit: '一元一次方程', mode: 'reinforcement' }, ctx);
  assert.ok(Array.isArray(r2.reusableItems));
});

test('B2 plan 按配额与分层变体算题量，变体合计等于总量', () => {
  const { t, cls, d } = fixture();
  const r = d.dispatch(t, 'homework_build', 'plan',
    { mode: 'by_goal', tierPlan: [{ key: 'base' }, { key: 'support', support: { hints: true } }] },
    { classId: cls.id });
  assert.equal(r.variants.length, 2);
  for (const v of r.variants) {
    assert.equal(Object.values(v.difficultyCounts).reduce((a, b) => a + b, 0), v.total);
  }
  assert.deepEqual(r.variants[1].support, { hints: true });
});

test('B3 save_draft 产出带分层变体的草稿，双分类留痕，不产生发布记录', () => {
  const { db, t, cls, g, d } = fixture();
  const r = d.dispatch(t, 'homework_build', 'save_draft',
    { title: '方程练习', unit: '一元一次方程', items: items(8, { goalId: g.id }) },
    { classId: cls.id });
  assert.equal(r.itemCount, 8);
  assert.equal(r.published, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignments').get().n, 0);
  const rows = db.prepare('SELECT * FROM draft_items WHERE draft_id = ?').all(r.draftId);
  assert.deepEqual(new Set(rows.map((x) => x.variant_key)), new Set(['base', 'support']));
  for (const row of rows) assert.equal(row.original_classification, row.final_classification);
});

test('B4 校验：难题缺考法、题面重复、题量不足都拒且不写库', () => {
  const { db, t, cls, d } = fixture();
  const ctx = { classId: cls.id };
  const hard = items(8); hard[0] = { prompt: '压轴题', itemType: '解答', difficulty: '困难' };
  assert.throws(() => d.dispatch(t, 'homework_build', 'save_draft', { title: 'x', items: hard }, ctx), /考法/);
  const dup = items(8); dup[1] = { ...dup[0] };
  assert.throws(() => d.dispatch(t, 'homework_build', 'save_draft', { title: 'x', items: dup }, ctx), /重复/);
  assert.throws(() => d.dispatch(t, 'homework_build', 'save_draft', { title: 'x', items: items(5) }, ctx), /下限/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drafts').get().n, 0);
});

test('B5 revise_classification 只改最终分类，原分类留痕；配额可按班覆盖', () => {
  const { db, t, cls, d } = fixture();
  const ctx = { classId: cls.id };
  const r = d.dispatch(t, 'homework_build', 'save_draft', { title: 'x', items: items(8) }, ctx);
  const item = db.prepare('SELECT * FROM draft_items WHERE draft_id = ? LIMIT 1').get(r.draftId);
  const rev = d.dispatch(t, 'homework_build', 'revise_classification',
    { draftId: r.draftId, itemId: item.id, classification: { difficulty: '中等' } }, ctx);
  assert.equal(rev.originalClassification.difficulty, '基础');
  assert.equal(rev.finalClassification.difficulty, '中等');
  setQuotas(db, cls.id, { minItems: 3 });
  const r2 = d.dispatch(t, 'homework_build', 'save_draft', { title: 'y', items: items(3) }, ctx);
  assert.equal(r2.itemCount, 3);
});
