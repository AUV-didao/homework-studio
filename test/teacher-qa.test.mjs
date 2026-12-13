// 教师会话本班作业问答（#96）：本地只读汇总、追问承接、跨班/跨教师隔离。
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';
import * as C from '../src/criteria.mjs';
import { createDispatcher } from '../src/tools/dispatch.mjs';
import { buildHandlers } from '../src/build.mjs';
import { assignHandlers } from '../src/assign.mjs';
import { gradingHandlers } from '../src/grading.mjs';
import { checkHandlers } from '../src/check.mjs';
import { submitAnswers } from '../src/submissions.mjs';
import { createAppServer } from '../src/server.mjs';

async function fixture() {
  const db = openDb(':memory:');
  const t = A.createUser(db, { role: 'teacher', username: 't1', displayName: '师一', password: 'pw1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '师二', password: 'pw2' });
  const clsA = A.createClass(db, t.id, '一班');
  const clsB = A.createClass(db, t.id, '二班');
  const clsEmpty = A.createClass(db, t.id, '空班');
  const clsC = A.createClass(db, t2.id, '他班');
  const students = A.importStudents(db, t.id, clsA.id, [1, 2, 3, 4, 5].map((i) => ({
    username: `a${i}`, displayName: `一班生${i}`, password: 'pw',
  })));
  const [b1] = A.importStudents(db, t.id, clsB.id, [{ username: 'b1', displayName: '二班生', password: 'pw' }]);
  const [c1] = A.importStudents(db, t2.id, clsC.id, [{ username: 'c1', displayName: '他班生', password: 'pw' }]);
  C.saveCriteria(db, { scopeKey: '数学', content: { rules: ['列式完整'] }, createdBy: t.id });
  const d = createDispatcher({ db, handlers: [buildHandlers(), assignHandlers(), gradingHandlers(), checkHandlers()] });

  const publish = (teacher, cls, title) => {
    const items = Array.from({ length: 8 }, (_, i) => ({
      prompt: `${title}题面${i + 1}`, itemType: '解答', difficulty: '基础',
    }));
    const draft = d.dispatch(teacher, 'homework_build', 'save_draft',
      { title, unit: '数学', items }, { classId: cls.id });
    const pub = d.dispatch(teacher, 'homework_assign', 'publish', { draftId: draft.draftId }, { classId: cls.id });
    const rows = db.prepare('SELECT id, ordinal FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal')
      .all(pub.assignmentId);
    return { assignmentId: pub.assignmentId, itemIds: rows.map((r) => r.id) };
  };
  // judge: [student, ordinal(1-based), verdict|null(未有判断), cause, answerText]
  const submitAndJudge = (assignment, rows) => {
    const byStudent = new Map();
    for (const [student, ordinal, verdict, cause, text] of rows) {
      if (!byStudent.has(student.id)) byStudent.set(student.id, { student, answers: {}, judgments: [] });
      const entry = byStudent.get(student.id);
      entry.answers[assignment.itemIds[ordinal - 1]] = text ?? `学生原答XYZ-${student.username}-${ordinal}`;
      entry.judgments.push([ordinal, verdict, cause]);
    }
    for (const { student, answers, judgments } of byStudent.values()) {
      const sub = submitAnswers(db, student.id, assignment.assignmentId, answers);
      for (const [ordinal, verdict, cause] of judgments) {
        if (!verdict) continue;
        const ans = db.prepare('SELECT id FROM answers WHERE submission_id = ? AND assignment_item_id = ?')
          .get(sub.submissionId, assignment.itemIds[ordinal - 1]);
        db.prepare(`INSERT INTO judgments (id, answer_id, source, verdict, cause, evidence_quote, created_at)
                    VALUES (?, ?, 'auto', ?, ?, '', ?)`)
          .run(randomUUID(), ans.id, verdict, cause ?? '', new Date().toISOString());
      }
    }
  };

  // 较旧的《方程练习》：第 2 题 3 人答错（单一最高），第 5 人未交
  const older = publish(t, clsA, '方程练习');
  submitAndJudge(older, [
    [students[0], 2, 'wrong', '列式漏条件'], [students[1], 2, 'wrong', '列式漏条件'],
    [students[2], 2, 'wrong', '列式漏条件'], [students[3], 2, 'correct', ''],
  ]);
  // 最近的《函数练习》：应交 5、已交 4、未交 1；第 1/2/3 题各 2 人答错并列
  const latest = publish(t, clsA, '函数练习');
  submitAndJudge(latest, [
    [students[0], 1, 'wrong', '符号看反'], [students[0], 2, 'wrong', '移项漏变号'], [students[0], 3, 'correct', ''],
    [students[1], 1, 'wrong', '符号看反'], [students[1], 2, 'partial', '移项漏变号'], [students[1], 3, 'wrong', '计算粗心'],
    [students[2], 1, null, '', ''], [students[2], 2, 'wrong', '移项漏变号'], [students[2], 3, null, ''],
    [students[3], 1, 'unjudgeable', '暂无法判断原因'], [students[3], 2, 'correct', ''], [students[3], 3, 'wrong', '计算粗心'],
  ]);
  // 二班与他班各有秘密作业/错因，隔离断言用
  const otherClass = publish(t, clsB, '几何秘密练习');
  submitAndJudge(otherClass, [[b1, 1, 'wrong', '二班专属错因']]);
  const otherTeacher = publish(t2, clsC, '他班秘密练习');
  submitAndJudge(otherTeacher, [[c1, 1, 'wrong', '他班专属错因']]);

  const server = createAppServer({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })).json()).token;
  return {
    db, t, t2, clsA, clsB, clsEmpty, clsC, older, latest, server, base,
    tok1: await login('t1', 'pw1'), tok2: await login('t2', 'pw2'),
  };
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function newConv(fx, classId, token = fx.tok1) {
  const { data } = await call(fx.base, 'POST', '/api/conversations', token, { classId, title: '会话' });
  return data.conversation.id;
}
const ask = (fx, cid, content, token = fx.tok1) =>
  call(fx.base, 'POST', `/api/conversations/${cid}/messages`, token, { content });

test('QA1 哪道题错得最多：真实统计、并列如实说明、未判空白不算错、标明依据', async () => {
  const fx = await fixture();
  try {
    const cid = await newConv(fx, fx.clsA.id);
    const { status, data } = await ask(fx, cid, '上次作业哪道题错得最多？');
    assert.equal(status, 200);
    assert.equal(data.routed, 'qa');
    assert.match(data.answer, /函数练习/, '应标明作业范围（最近一份）');
    assert.match(data.answer, /第 ?1 ?题/);
    assert.match(data.answer, /第 ?2 ?题/);
    assert.match(data.answer, /第 ?3 ?题/);
    assert.match(data.answer, /并列/, '三题同为 2 人答错须如实说明并列');
    assert.match(data.answer, /2 ?人答错/);
    assert.match(data.answer, /未交.*空白.*未有判断.*暂无法判断.*不算答错/s, '须说明未判空白口径');
    assert.match(data.answer, /看板/, '须提示可到看板核对');
    assert.ok(!data.answer.includes('学生原答XYZ'), '不得发送学生原答');
    assert.ok(!data.answer.includes('二班专属错因') && !data.answer.includes('几何秘密练习'), '不得跨班');
  } finally { fx.server.close(); }
});

test('QA2 用作业名切换对象＋连续追问＋刷新后从落库回复继续', async () => {
  const fx = await fixture();
  try {
    const cid = await newConv(fx, fx.clsA.id);
    const first = await ask(fx, cid, '方程练习哪道题错得最多？');
    assert.match(first.data.answer, /方程练习/);
    assert.match(first.data.answer, /第 ?2 ?题/);
    assert.match(first.data.answer, /3 ?人答错/);
    const why = await ask(fx, cid, '那道题为什么容易错？');
    assert.match(why.data.answer, /列式漏条件/);
    assert.match(why.data.answer, /3 ?人/);
    assert.ok(!why.data.answer.includes('学生原答XYZ'));
    const howMany = await ask(fx, cid, '有几个人答错？');
    assert.match(howMany.data.answer, /第 ?2 ?题/);
    assert.match(howMany.data.answer, /3 ?人答错/);
    // 刷新：历史里有 assistant 回复可回显，且再追问仍承接同一对象
    const hist = await call(fx.base, 'GET', `/api/conversations/${cid}/messages`, fx.tok1);
    const assistant = hist.data.messages.filter((m) => m.role === 'assistant');
    assert.equal(assistant.length, 3, '三条问答回复都应落库');
    assert.ok(assistant[0].content.includes('方程练习'));
    const again = await ask(fx, cid, '为什么？');
    assert.match(again.data.answer, /列式漏条件/, '刷新后追问应从最近回复继续');
  } finally { fx.server.close(); }
});

test('QA3 应交/已交/未交、指定题号答错人数与已记录错因分别统计', async () => {
  const fx = await fixture();
  try {
    const cid = await newConv(fx, fx.clsA.id);
    const counts = await ask(fx, cid, '函数练习应交、已交、未交各多少人？');
    assert.match(counts.data.answer, /应交 ?5 ?人/);
    assert.match(counts.data.answer, /已交 ?4 ?人/);
    assert.match(counts.data.answer, /未交 ?1 ?人/);
    const q1 = await ask(fx, cid, '第1题多少人答错？');
    assert.match(q1.data.answer, /2 ?人答错/);
    assert.match(q1.data.answer, /空白[^。\n]*1 ?人/, '空白单列不算错');
    assert.match(q1.data.answer, /暂无法判断[^。\n]*1 ?人/, '暂无法判断单列不算错');
    const q3 = await ask(fx, cid, '第三题有哪些已记录的错因？');
    assert.match(q3.data.answer, /计算粗心/);
    assert.match(q3.data.answer, /未有判断[^。\n]*1 ?人/, '未有判断单列不算错');
    const chip = await ask(fx, cid, '这个班最近一次作业，哪些题错得最集中？');
    assert.equal(chip.data.routed, 'qa', '快捷入口的问法应能答');
    assert.match(chip.data.answer, /函数练习/);
  } finally { fx.server.close(); }
});

test('QA4 跨班/跨教师隔离：报出别班作业名也读不到其统计与错因', async () => {
  const fx = await fixture();
  try {
    const cid = await newConv(fx, fx.clsA.id);
    for (const [title, secret] of [['几何秘密练习', '二班专属错因'], ['他班秘密练习', '他班专属错因']]) {
      const { data } = await ask(fx, cid, `《${title}》哪道题错得最多？`);
      assert.equal(data.routed, 'qa');
      assert.match(data.answer, /本班没有|没有找到|未找到/, '别班作业在本班应报无此作业');
      assert.ok(!data.answer.includes(secret), `不得泄漏 ${secret}`);
      assert.ok(!data.answer.includes('1 人答错'), '不得给出别班统计');
    }
    // 二班自己的会话只答二班
    const cidB = await newConv(fx, fx.clsB.id);
    const inB = await ask(fx, cidB, '上次作业哪道题错得最多？');
    assert.match(inB.data.answer, /几何秘密练习/);
    assert.ok(!inB.data.answer.includes('函数练习'));
    // 别的教师读不到本会话
    const stolen = await call(fx.base, 'GET', `/api/conversations/${cid}/messages`, fx.tok2);
    assert.equal(stolen.status, 404);
  } finally { fx.server.close(); }
});

test('QA5 不清楚时提示问法不编造；问答只读不能改判；旧入口保留、旧消息不回填', async () => {
  const fx = await fixture();
  try {
    const cid = await newConv(fx, fx.clsA.id);
    // 旧消息（问答上线前落库）不回填回复
    fx.db.prepare('INSERT INTO messages (id, conversation_id, role, content, attachments, created_at) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), cid, 'user', '上次作业哪道题错得最多？', '[]', '2026-01-01T00:00:00.000Z');
    const unclear = await ask(fx, cid, '作业怎么样？');
    assert.equal(unclear.data.routed, 'qa');
    assert.match(unclear.data.answer, /可以这样问|例如/, '不清楚时提示如何问');
    assert.ok(!/并列|人答错/.test(unclear.data.answer), '不清楚时不编造结论');
    const before = fx.db.prepare('SELECT COUNT(*) AS n FROM judgments').get().n;
    const guard = await ask(fx, cid, '把第2题改判为正确');
    assert.match(guard.data.answer, /只读|不能改判/);
    assert.equal(fx.db.prepare('SELECT COUNT(*) AS n FROM judgments').get().n, before, '问答不得改判');
    const slash = await ask(fx, cid, '/check');
    assert.equal(slash.data.routed, 'tool', '斜杠命令保留');
    assert.ok(slash.data.toolResult);
    const hist = await call(fx.base, 'GET', `/api/conversations/${cid}/messages`, fx.tok1);
    assert.equal(hist.data.messages[0].content, '上次作业哪道题错得最多？');
    assert.equal(hist.data.messages[1].role, 'user', '旧消息后不应被回填 assistant 回复');
  } finally { fx.server.close(); }
});

test('QA6 本班无已发布作业时如实说明，不编造', async () => {
  const fx = await fixture();
  try {
    const cid = await newConv(fx, fx.clsEmpty.id);
    const { data } = await ask(fx, cid, '上次作业哪道题错得最多？');
    assert.equal(data.routed, 'qa');
    assert.match(data.answer, /暂无已发布作业|还没有已发布作业/);
    assert.ok(!data.answer.includes('函数练习'), '不得拿别班作业充数');
  } finally { fx.server.close(); }
});

test('QA7 教师页接线：发送后渲染答复、历史 assistant 回复回显、附看板入口', async () => {
  const fx = await fixture();
  try {
    const js = await (await fetch(`${fx.base}/teacher.js`)).text();
    assert.ok(js.includes('data.answer'), '发送后应渲染服务端答复');
    assert.ok(js.includes("m.role === 'assistant'"), '历史应回显 assistant 回复');
    assert.ok(js.includes('/dashboard.html'), '答复应附看板核对入口');
    assert.ok(js.includes('quickChips'), '快捷入口保留');
  } finally { fx.server.close(); }
});
