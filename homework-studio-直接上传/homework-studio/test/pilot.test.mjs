import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createPilot } from '../src/pilot.mjs';
import { createPilotServer } from '../src/pilot-main.mjs';

const confirm = (p, answerId, extras = {}) => p.confirm({answerId, previous:null, condition:'independent', verdict:'met', fresh:false, note:'对照判据的虚构测试记录', ...extras});
const decide = (p, action) => p.decide({action, reason:'对照当前表现选择下一步', revision:p.teacher().summary.revision});
const state = p => p.teacher().summary.state;
const rejects = (fn, status) => assert.throws(fn, {status});

test('日常原答 → 少练 → 两道新题复查 → 不加练；新反例可改变判断，SQLite 重开保留追溯', () => {
  const dir = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), 'pilot-test-'));
  const file = join(dir, 'pilot.sqlite');
  let p = createPilot(file);
  try {
    assert.equal(state(p), 'unobserved');
    assert.equal(p.teacher().summary.pending, 3);
    rejects(() => decide(p, 'recheck'), 409);
    rejects(() => confirm(p, 2), 400);
    confirm(p, 2, {condition:'supported', quote:'8+2x=26'});
    assert.equal(state(p), 'supported');
    rejects(() => confirm(p, 1, {quote:'8+2x=26'}), 400);
    const first = confirm(p, 1, {verdict:'gap', quote:'2x=26'}).id;
    confirm(p, 3, {verdict:'gap', quote:'4x=30'});
    assert.equal(state(p), 'recurring');
    const revision = p.teacher().summary.revision;
    const prompt = p.teacher().nextItems.recheck;
    const a = decide(p, 'recheck');
    assert.equal(p.student().tasks.at(-1).prompt, prompt);
    assert.equal(p.teacher().decisions[0].evidenceIds.includes(first), true);
    rejects(() => p.decide({action:'recheck', reason:'重复点击', revision}), 409);
    rejects(() => decide(p, 'recheck'), 409);
    const original = ' 12+5x=37\n';
    const a1 = p.submit({taskId:a.taskId, original}).id;
    assert.equal(p.student().tasks.at(-1).answers[0].original, original);
    rejects(() => p.submit({taskId:a.taskId, original:'另一个答案'}), 409);
    assert.equal(state(p), 'recurring');
    confirm(p, a1, {fresh:true, quote:'12+5x=37'});
    assert.equal(state(p), 'mixed');
    assert.equal(p.teacher().summary.later, 1);
    const b = decide(p, 'recheck');
    const b1 = p.submit({taskId:b.taskId, original:'34-4x=6'}).id;
    const old = confirm(p, b1, {fresh:true}).id;
    assert.equal(state(p), 'recheck_met');
    const skip = decide(p, 'none');
    assert.equal(skip.taskId, null);
    assert.equal(p.student().tasks.length, 4);
    assert.equal(p.student().noExtra, true);
    const corrected = confirm(p, b1, {previous:old, verdict:'insufficient', condition:'unknown'}).id;
    rejects(() => confirm(p, b1, {previous:old, fresh:true}), 409);
    assert.equal(state(p), 'mixed');
    confirm(p, b1, {previous:corrected, fresh:true});
    const c = decide(p, 'recheck');
    const c1 = p.submit({taskId:c.taskId, original:'6x=60'}).id;
    confirm(p, c1, {fresh:true, verdict:'gap'});
    assert.equal(state(p), 'mixed');
    assert.equal(p.teacher().summary.later, 0);
    rejects(() => decide(p, 'recheck'), 409);
    p.close(); p = null;
    p = createPilot(file);
    assert.equal(p.teacher().answers[0].original, '2x=26，我用每公里的费用乘路程。');
    assert.equal(state(p), 'mixed');
    assert.equal(p.teacher().decisions.find(d => d.id === skip.id).state, 'recheck_met');
    assert.equal(p.teacher().confirmations.find(d => d.id === corrected).replaces, old);
    const sql = new DatabaseSync(file, {readOnly:true});
    try {
      assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
      const row = sql.prepare(`SELECT a.original,t.prompt,c.criterion_version FROM pilot_decision_evidence e
        JOIN pilot_confirmations c ON c.id=e.confirmation_id JOIN pilot_answers a ON a.id=c.answer_id
        JOIN pilot_tasks t ON t.id=a.task_id WHERE e.decision_id=? AND c.id=?`).get(skip.id, old);
      assert.equal(row.original, '34-4x=6');
      assert.match(row.prompt, /绳子/);
      assert.equal(row.criterion_version, 1);
    } finally { sql.close(); }
  } finally { p?.close(); rmSync(dir, {recursive:true, force:true}); }
});

test('提示补练和未核实新题不计入独立新题复查', () => {
  const p = createPilot(':memory:');
  try {
    confirm(p, 1, {verdict:'gap'});
    const practice = decide(p, 'practice');
    const a = p.submit({taskId:practice.taskId, original:'5+7x=40'}).id;
    rejects(() => confirm(p, a, {fresh:true}), 400);
    confirm(p, a, {condition:'supported'});
    assert.equal(p.teacher().summary.good, 0);
    rejects(() => decide(p, 'practice'), 409);
    const r = decide(p, 'recheck');
    const b = p.submit({taskId:r.taskId, original:'12+5x=37'}).id;
    rejects(() => confirm(p, b, {condition:'unknown', fresh:true}), 400);
    confirm(p, b);
    assert.equal(p.teacher().summary.later, 0);
    assert.equal(state(p), 'mixed');
  } finally { p.close(); }
});

test('本机 HTTP 资产、演示端字段和请求校验', async () => {
  const p = createPilot(':memory:');
  const server = createPilotServer(p).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const path of ['/', '/pilot.css', '/pilot.js']) assert.equal((await fetch(base + path)).status, 200);
    const student = await (await fetch(base + '/api/student')).json();
    assert.deepEqual(Object.keys(student), ['goal','conclusion','noExtra','tasks']);
    assert.deepEqual(Object.keys(student.tasks[0]), ['id','title','kind','prompt','answers']);
    const post = (body, extra) => fetch(base + '/api/submit', {method:'POST', headers:{'content-type':'application/json', ...extra}, body});
    for (const [body, status] of [['null',400],['{',400],['x'.repeat(17000),413],['{}',404]]) assert.equal((await post(body)).status,status);
    assert.equal((await post('{}', {origin:'https://example.test'})).status,403);
    assert.equal((await post('{}', {'content-type':'text/plain'})).status,415);
  } finally {
    await new Promise(resolve => server.close(resolve));
    p.close();
  }
});
