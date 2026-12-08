// 看板成绩导出 CSV（I-35）：与看板同一口径——判定汇总看逐题最近一次
// 提交，参考分看首次提交（learning 现算）；无可判题参考分留空而非 0。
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
import { submitAnswers, setRevisionOpen } from '../src/submissions.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't', displayName: '师', password: 'pw-t' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw-t2' });
  const cls = A.createClass(db, t.id, '一班');
  const [s1, s2, s3] = A.importStudents(db, t.id, cls.id, [
    { username: 's1', displayName: '学生甲', password: 'pw' },
    { username: 's2', displayName: '学生乙', password: 'pw' },
    { username: 's3', displayName: '学生丙', password: 'pw' },
  ]);
  const standard = C.createStandard(db, { title: '一元一次方程' });
  const goal = C.createGoal(db, { unit: '一元一次方程', name: '列式求解', kind: 'unit_target', standardId: standard.id });
  C.saveCriteria(db, { scopeKey: '一元一次方程', content: { rules: ['列式完整'] }, createdBy: t.id });
  const d = createDispatcher({ db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()] });
  const ctx = { classId: cls.id };
  const items = Array.from({ length: 8 }, (_, i) => ({
    prompt: `题 ${i + 1}`, itemType: '解答', difficulty: '基础', goalId: goal.id,
  }));
  const draft = d.dispatch(t, 'homework_build', 'save_draft', { title: '练习', unit: '一元一次方程', items }, ctx);
  const pub = d.dispatch(t, 'homework_assign', 'publish', { draftId: draft.draftId }, ctx);
  const rows = db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal').all(pub.assignmentId);
  const judgeAll = (verdicts) => {
    const { tasks } = d.dispatch(t, 'homework_check', 'fetch_pending', {}, ctx);
    for (const task of tasks) {
      const v = verdicts[task.answerId];
      if (v) d.dispatch(t, 'homework_check', 'record_judgment', { answerId: task.answerId, ...v }, ctx);
    }
  };
  const answerIdOf = (studentId, itemId) => db.prepare(
    `SELECT an.id FROM answers an JOIN submissions s ON s.id = an.submission_id
     WHERE s.student_id = ? AND an.assignment_item_id = ? ORDER BY s.received_at DESC LIMIT 1`,
  ).get(studentId, itemId).id;
  // 甲：首次 item0 错、item1 对；订正后 item0 改对
  submitAnswers(db, s1.id, pub.assignmentId, { [rows[0].id]: '答甲错', [rows[1].id]: '答甲对' });
  judgeAll({
    [answerIdOf(s1.id, rows[0].id)]: { verdict: 'wrong', evidenceQuote: '答甲错', cause: '列式漏条件' },
    [answerIdOf(s1.id, rows[1].id)]: { verdict: 'correct', evidenceQuote: '答甲对' },
  });
  setRevisionOpen(db, t.id, pub.assignmentId, true);
  submitAnswers(db, s1.id, pub.assignmentId, { [rows[0].id]: '答甲改对' }, { kind: 'revision' });
  judgeAll({ [answerIdOf(s1.id, rows[0].id)]: { verdict: 'correct', evidenceQuote: '答甲改对' } });
  // 乙：交了但一份未判、一份空白；丙：未交
  submitAnswers(db, s2.id, pub.assignmentId, { [rows[0].id]: '答乙未判', [rows[1].id]: '' });
  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return {
    db, server, base, cls, goal, s1, s2, s3, pub,
    tokT: await login('t', 'pw-t'), tokT2: await login('t2', 'pw-t2'), tokS: await login('s1', 'pw'),
  };
}

async function getCsv(fx, token, qs) {
  const res = await fetch(`${fx.base}/api/teacher/dashboard-export?${qs}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() };
}

function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split('\r\n').filter((l) => l.length);
  const header = lines[0].split(',');
  const rows = lines.slice(1).map((l) => {
    const cells = l.split(',');
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
  return { header, rows };
}

const qs = (fx) => `classId=${fx.cls.id}&assignmentId=${fx.pub.assignmentId}`;

test('EX1 导出成功：CSV 类型、BOM、表头含参考分列、每名收件人一行', async () => {
  const fx = await fixture();
  try {
    const { status, type, text } = await getCsv(fx, fx.tokT, qs(fx));
    assert.equal(status, 200);
    assert.match(type, /text\/csv/);
    const raw = await (await fetch(`${fx.base}/api/teacher/dashboard-export?${qs(fx)}`, {
      headers: { authorization: `Bearer ${fx.tokT}` },
    })).arrayBuffer();
    assert.deepEqual([...new Uint8Array(raw).slice(0, 3)], [0xef, 0xbb, 0xbf], '带 BOM，Excel 打开不乱码');
    const { header, rows } = parseCsv(text);
    for (const col of ['学生', '提交状态', '达到要求', '未达到', '待判断', '空白', '参考分·列式求解']) {
      assert.ok(header.includes(col), `表头缺 ${col}`);
    }
    assert.equal(rows.length, 3);
  } finally { fx.server.close(); }
});

test('EX2 甲：判定汇总看逐题最新（订正后转对），参考分与看板学情同值（看首次）', async () => {
  const fx = await fixture();
  try {
    const { text } = await getCsv(fx, fx.tokT, qs(fx));
    const { rows } = parseCsv(text);
    const jia = rows.find((r) => r['学生'] === '学生甲');
    assert.equal(jia['提交状态'], '已交');
    assert.equal(jia['提交轮次'], '2');
    assert.equal(jia['达到要求'], '2'); // item0 订正改对 + item1 首次即对
    assert.equal(jia['未达到'], '0'); // 首次的错已被订正轮次覆盖（讲评口径）
    const dashRes = await fetch(`${fx.base}/api/teacher/dashboard?classId=${fx.cls.id}&assignmentId=${fx.pub.assignmentId}`, {
      headers: { authorization: `Bearer ${fx.tokT}` },
    });
    const dash = await dashRes.json();
    const g = dash.learning.students.find((s) => s.studentId === fx.s1.id).goals.find((x) => x.goalId === fx.goal.id);
    assert.equal(jia['参考分·列式求解'], g.score === null ? '' : String(g.score), '参考分与看板学情矩阵逐格一致');
    assert.notEqual(jia['参考分·列式求解'], '', '甲有可判题，参考分不应为空');
  } finally { fx.server.close(); }
});

test('EX3 乙：未判与空白分别计数，无可判题参考分留空而非 0', async () => {
  const fx = await fixture();
  try {
    const { text } = await getCsv(fx, fx.tokT, qs(fx));
    const { rows } = parseCsv(text);
    const yi = rows.find((r) => r['学生'] === '学生乙');
    assert.equal(yi['提交状态'], '已交');
    assert.equal(yi['待判断'], '1');
    assert.equal(yi['空白'], '1');
    assert.equal(yi['参考分·列式求解'], '');
  } finally { fx.server.close(); }
});

test('EX4 丙：未交学生一行齐全，参考分留空', async () => {
  const fx = await fixture();
  try {
    const { text } = await getCsv(fx, fx.tokT, qs(fx));
    const { rows } = parseCsv(text);
    const bing = rows.find((r) => r['学生'] === '学生丙');
    assert.equal(bing['提交状态'], '未交');
    assert.equal(bing['提交轮次'], '0');
    assert.equal(bing['参考分·列式求解'], '');
  } finally { fx.server.close(); }
});

test('EX5 权限与参数：他人班级 403、缺作业参数 400、学生不可导出', async () => {
  const fx = await fixture();
  try {
    assert.equal((await getCsv(fx, fx.tokT2, qs(fx))).status, 403);
    assert.equal((await getCsv(fx, fx.tokT, `classId=${fx.cls.id}`)).status, 400);
    assert.equal((await getCsv(fx, fx.tokS, qs(fx))).status, 403);
  } finally { fx.server.close(); }
});
