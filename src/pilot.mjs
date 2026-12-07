import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Diagnosis from '../homework-studio-直接上传/learning-diagnosis.js';

const GOAL = 'eq-all-quantities';
const NAME = '把情境中的全部已知量列入方程';
const CRITERION = '用未知数表示所求量或相关量，在等式中正确列入每个已知量及总量关系；不要求解方程。只有题目未见过且作答无提示，才算一次独立新题复查。';
const ITEMS = [
  ['taxi', '打车要付起步费 8 元，另按每公里 2 元收费，共付 26 元。设按每公里计费的路程为 x 公里，列出方程，不用求解。', '8 元也属于总费用。'],
  ['tank', '水箱原有 6 L 水。以每分钟 4 L 的速度注水，直到水箱内有 30 L。设注水 x 分钟，列出方程，不用求解。', ''],
  ['tickets', '买票另收一次 5 元手续费，每张票 7 元，共付 40 元。设买 x 张票，列出方程。提示：总费用包含票价和手续费。', '题面已给总费用的组成。'],
  ['packed', '箱子里原有 12 本书，又放进 x 包书，每包 5 本。现在一共有 37 本。列出方程，不用求解。', ''],
  ['rope', '一条 34 米的绳子剪下 x 段，每段 4 米，还剩 6 米。列出方程，不用求解。', ''],
  ['capacity', '礼堂已有 18 人入座，又来了 x 组人，每组 6 人，全部入座后共有 60 人。列出方程，不用求解。', ''],
];
const PRACTICE = ['tickets'];
const RECHECK = ['packed', 'rope', 'capacity'];
const CONCLUSIONS = {
  unobserved: '还没有教师确认的作答，暂不能判断。',
  insufficient: '已有作答，但过程或作答条件不足以判断独立表现。',
  supported: '有提示时能列全；还不能判断无提示时能否做到。',
  one_gap: '有一次无提示作答漏列或错列了已知量。',
  recurring: '在不同作业的无提示题中，多次漏列或错列已知量。',
  mixed: '有独立列全的记录，也有漏列、错列或依赖提示的记录；目前还不稳定。',
  one_success: '已有一次无提示作答列全，不能据此判断稳定。',
  independent: '在不同题上有多次无提示列全的记录。',
  recheck_met: '在曾经漏列、错列或依赖提示之后，两份不同作业的无提示新题都独立列全。这一目标的本轮复查已达标。',
};
const SUGGESTIONS = {
  unobserved: '先看日常作业的原答。', insufficient: '先用一道要求写出方程的题补充证据。',
  supported: '撤掉提示，换一道题看独立表现。', one_gap: '先换一道题核对，不急着整组补练。',
  recurring: '可只补一道针对漏项的题，再撤去提示复查。', mixed: '只留一道不同情境的新题复查，不必先补一组同类题。',
  one_success: '不用先加一组同类题；再观察一次独立作答。', independent: '暂不加练，在日常作业中抽查。',
  recheck_met: '不再追加这一目标的重复练习，后续在日常作业抽查。',
};

const schema = `
CREATE TABLE IF NOT EXISTS pilot_criteria (
  version INTEGER PRIMARY KEY, goal_id TEXT NOT NULL, name TEXT NOT NULL, criterion TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS pilot_items (
  id TEXT PRIMARY KEY, prompt TEXT NOT NULL, hint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS pilot_decisions (
  id INTEGER PRIMARY KEY, action TEXT NOT NULL CHECK(action IN ('none','practice','recheck')),
  reason TEXT NOT NULL, state TEXT NOT NULL, rule_version TEXT NOT NULL,
  criterion_version INTEGER NOT NULL REFERENCES pilot_criteria(version), at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS pilot_tasks (
  id INTEGER PRIMARY KEY, item_id TEXT NOT NULL UNIQUE REFERENCES pilot_items(id), title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('daily','practice','recheck')), prompt TEXT NOT NULL, hint TEXT NOT NULL,
  decision_id INTEGER UNIQUE REFERENCES pilot_decisions(id), at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS pilot_answers (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES pilot_tasks(id),
  attempt INTEGER NOT NULL CHECK(attempt IN (1,2)), original TEXT NOT NULL, at TEXT NOT NULL,
  UNIQUE(task_id, attempt)
) STRICT;
CREATE TABLE IF NOT EXISTS pilot_confirmations (
  id INTEGER PRIMARY KEY, answer_id INTEGER NOT NULL REFERENCES pilot_answers(id),
  criterion_version INTEGER NOT NULL REFERENCES pilot_criteria(version),
  replaces INTEGER UNIQUE REFERENCES pilot_confirmations(id),
  condition TEXT NOT NULL CHECK(condition IN ('independent','supported','unknown')),
  verdict TEXT NOT NULL CHECK(verdict IN ('met','gap','insufficient')),
  fresh INTEGER NOT NULL CHECK(fresh IN (0,1)), quote TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS pilot_confirmations_answer ON pilot_confirmations(answer_id,id);
CREATE TABLE IF NOT EXISTS pilot_decision_evidence (
  decision_id INTEGER NOT NULL REFERENCES pilot_decisions(id),
  confirmation_id INTEGER NOT NULL REFERENCES pilot_confirmations(id), PRIMARY KEY(decision_id,confirmation_id)
) STRICT;
`;

export class PilotError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new PilotError(status, message); };
const text = (value, max, field) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, `${field}不能为空且不能超过 ${max} 字。`);
  return value;
};
let lastAt = 0;
const now = () => new Date(lastAt = Math.max(Date.now(), lastAt + 1)).toISOString();

export function createPilot(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const val = fn(); db.exec('COMMIT'); return val; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  function addTask(itemId, title, kind, decisionId, at) {
    const item = get('SELECT * FROM pilot_items WHERE id=?', itemId);
    return run('INSERT INTO pilot_tasks(item_id,title,kind,prompt,hint,decision_id,at) VALUES (?,?,?,?,?,?,?)',
      item.id, title, kind, item.prompt, item.hint, decisionId, at);
  }
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    tx(() => {
      db.exec(schema);
      run('INSERT OR IGNORE INTO pilot_criteria VALUES (1,?,?,?)', GOAL, NAME, CRITERION);
      for (const item of ITEMS) run('INSERT OR IGNORE INTO pilot_items VALUES (?,?,?)', ...item);
      if (get('SELECT COUNT(*) n FROM pilot_tasks').n) return;
      const seed = [
        ['taxi', '日常作业① · 打车费用', '2x=26，我用每公里的费用乘路程。', '2025-11-10T08:00:00Z'],
        ['tank', '日常作业② · 水箱注水', '4x=30，x 是注水时间。', '2025-11-12T08:00:00Z'],
      ];
      for (const [item, title, original, at] of seed) {
        const id = addTask(item, title, 'daily', null, at);
        run('INSERT INTO pilot_answers(task_id,attempt,original,at) VALUES (?,1,?,?)', id, original, at);
        if (item === 'taxi') run('INSERT INTO pilot_answers(task_id,attempt,original,at) VALUES (?,2,?,?)', id, '8+2x=26，8 元是起步费。', '2025-11-10T09:00:00Z');
      }
    });
  } catch (error) { db.close(); throw error; }

  const criterion = get('SELECT * FROM pilot_criteria ORDER BY version DESC LIMIT 1');
  function current() {
    const records = all(`SELECT a.*,t.item_id,t.prompt,t.kind,c.id confirmation_id,c.verdict,c.condition,c.fresh,c.criterion_version
      FROM pilot_answers a JOIN pilot_tasks t ON t.id=a.task_id
      LEFT JOIN pilot_confirmations c ON c.id=(SELECT MAX(id) FROM pilot_confirmations WHERE answer_id=a.id)
      ORDER BY a.id`);
    const rows = records.filter(a => a.confirmation_id && a.criterion_version === criterion.version);
    const evidence = rows.map(a => ({goal: GOAL, task: a.task_id, item: Diagnosis.fingerprint([0,a.prompt]),
      index: a.attempt - 1, verdict: a.verdict, condition: a.condition, fresh: Boolean(a.fresh), at: a.at}));
    const result = Diagnosis.diagnose({goals: {[GOAL]: {name: criterion.name, unit: 'equation', criterion: criterion.criterion}},
      units: {equation: '一元一次方程'}, evidence}).goalRows[0];
    const lastDecision = get('SELECT COALESCE(MAX(id),0) id FROM pilot_decisions').id;
    const revision = JSON.stringify([lastDecision, ...records.map(a => [a.id, a.confirmation_id])]);
    return {state: result.state, conclusion: CONCLUSIONS[result.state], suggestion: SUGGESTIONS[result.state],
      good: result.good, bad: result.bad, helped: result.helped, later: result.later, ruleVersion: Diagnosis.version,
      pending: records.length - rows.length, evidenceIds: rows.map(a => a.confirmation_id), revision};
  }
  const available = ids => ids.find(id => !get('SELECT id FROM pilot_tasks WHERE item_id=?', id));
  const tasks = () => all('SELECT * FROM pilot_tasks ORDER BY id');
  return {
    close: () => db.close(),
    teacher() {
      return {criterion, summary: current(), tasks: tasks(), answers: all('SELECT * FROM pilot_answers ORDER BY id'),
        confirmations: all(`SELECT c.*,r.criterion FROM pilot_confirmations c JOIN pilot_criteria r ON r.version=c.criterion_version ORDER BY c.id DESC`),
        decisions: all('SELECT * FROM pilot_decisions ORDER BY id DESC').map(d => ({...d,
          evidenceIds: all('SELECT confirmation_id FROM pilot_decision_evidence WHERE decision_id=? ORDER BY confirmation_id', d.id).map(r => r.confirmation_id)})),
        available: {practice: Boolean(available(PRACTICE)), recheck: Boolean(available(RECHECK))},
        nextItems: Object.fromEntries([['practice', PRACTICE], ['recheck', RECHECK]].map(([action, ids]) => [action,
          get('SELECT prompt FROM pilot_items WHERE id=?', available(ids) ?? null)?.prompt ?? null]))};
    },
    student() {
      const {conclusion} = current();
      const recent = get('SELECT action FROM pilot_decisions ORDER BY id DESC LIMIT 1');
      return {goal: criterion.name, conclusion, noExtra: recent?.action === 'none',
        tasks: tasks().map(t => ({id: t.id, title: t.title, kind: t.kind, prompt: t.prompt,
          answers: all('SELECT attempt,original,at FROM pilot_answers WHERE task_id=? ORDER BY attempt', t.id)}))};
    },
    submit({taskId, original}) {
      return tx(() => {
        if (!Number.isSafeInteger(taskId) || !get('SELECT id FROM pilot_tasks WHERE id=?', taskId)) fail(404, '没有这项作业。');
        if (get('SELECT id FROM pilot_answers WHERE task_id=? AND attempt=1', taskId)) fail(409, '这份原答已提交，不可覆盖。');
        return {id: run('INSERT INTO pilot_answers(task_id,attempt,original,at) VALUES (?,1,?,?)', taskId, text(original, 2000, '原答'), now())};
      });
    },
    confirm({answerId, previous, condition, verdict, fresh, quote = '', note}) {
      return tx(() => {
        const a = Number.isSafeInteger(answerId) && get('SELECT a.*,t.kind FROM pilot_answers a JOIN pilot_tasks t ON t.id=a.task_id WHERE a.id=?', answerId);
        if (!a) fail(404, '找不到这份原答。');
        const latest = get('SELECT MAX(id) id FROM pilot_confirmations WHERE answer_id=?', answerId).id;
        if (previous !== latest) fail(409, '确认记录已有变化，请重新查看后再保存。');
        if (!Diagnosis.conditions.includes(condition) || !Diagnosis.verdicts.includes(verdict) || typeof fresh !== 'boolean') fail(400, '请选择作答条件和判断。');
        if ((a.attempt !== 1 || a.kind === 'practice') && condition !== 'supported') fail(400, '这份演示作答已有明确提示，不能标为无提示或未知。');
        if (fresh && (condition !== 'independent' || a.kind !== 'recheck')) fail(400, '只有已核实无提示、未见过的复查题才可标记为独立新题。');
        if (typeof quote !== 'string' || (quote && (!quote.trim() || !a.original.includes(quote)))) fail(400, '引文必须逐字来自原答。');
        return {id: run(`INSERT INTO pilot_confirmations(answer_id,criterion_version,replaces,condition,verdict,fresh,quote,note,at)
          VALUES (?,?,?,?,?,?,?,?,?)`, answerId, criterion.version, latest, condition, verdict, Number(fresh), quote, text(note, 500, '判断依据'), now())};
      });
    },
    decide({action, reason, revision}) {
      return tx(() => {
        const summary = current();
        if (revision !== summary.revision) fail(409, '作答、证据或安排已更新，请重新查看后决定。');
        if (!summary.evidenceIds.length) fail(409, '请先确认至少一条作答证据。');
        if (!['none','practice','recheck'].includes(action)) fail(400, '请选择下一步安排。');
        const itemId = action === 'none' ? null : available(action === 'practice' ? PRACTICE : RECHECK);
        if (action !== 'none' && !itemId) fail(409, '没有可用的不同样题，请勿重复发同题。');
        if (action !== 'none' && get(`SELECT t.id FROM pilot_tasks t LEFT JOIN pilot_answers a ON a.task_id=t.id WHERE a.id IS NULL`)) fail(409, '已有本目标的题未交，请先收回作答。');
        const at = now();
        const id = run('INSERT INTO pilot_decisions(action,reason,state,rule_version,criterion_version,at) VALUES (?,?,?,?,?,?)',
          action, text(reason, 500, '安排理由'), summary.state, summary.ruleVersion, criterion.version, at);
        for (const evidenceId of summary.evidenceIds) run('INSERT INTO pilot_decision_evidence VALUES (?,?)', id, evidenceId);
        const taskId = itemId ? addTask(itemId, action === 'practice' ? '针对性补练 · 只练一道' : '换题复查 · 无提示', action, id, at) : null;
        return {id, taskId};
      });
    },
  };
}
