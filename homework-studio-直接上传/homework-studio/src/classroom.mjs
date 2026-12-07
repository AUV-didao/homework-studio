import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { platformStore } from './classroom-platform.mjs';
import { masteryMetadata } from './classroom-mastery.mjs';

export class ClassroomError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ClassroomError(status, message); };
const missing = () => fail(404, '找不到该资源。');
const conflict = message => fail(409, message);
const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idOK = n => Number.isSafeInteger(n) && n > 0;
const textOK = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const idsOK = (list, max) => Array.isArray(list) && list.length > 0 && list.length <= max && list.every(idOK) && new Set(list).size === list.length;

const migration1 = `
CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))) STRICT;
CREATE TABLE classes (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT;
CREATE TABLE memberships (
  class_id INTEGER NOT NULL REFERENCES classes, account_id INTEGER NOT NULL REFERENCES accounts,
  role TEXT NOT NULL CHECK(role IN ('teacher','student')), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  PRIMARY KEY(class_id,account_id)
) STRICT;
CREATE TABLE item_versions (
  id INTEGER PRIMARY KEY, item_key TEXT NOT NULL, version INTEGER NOT NULL, prompt TEXT NOT NULL, hint TEXT NOT NULL,
  goal TEXT NOT NULL, criterion_version INTEGER NOT NULL, approved INTEGER NOT NULL CHECK(approved IN (0,1)), UNIQUE(item_key,version)
) STRICT;
CREATE TABLE assignments (
  id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL, teacher_id INTEGER NOT NULL, title TEXT NOT NULL,
  revisions_allowed INTEGER NOT NULL CHECK(revisions_allowed IN (0,1)), published_at TEXT NOT NULL,
  UNIQUE(id,class_id), FOREIGN KEY(class_id,teacher_id) REFERENCES memberships
) STRICT;
CREATE TABLE assignment_items (
  assignment_id INTEGER NOT NULL REFERENCES assignments, position INTEGER NOT NULL,
  item_version_id INTEGER NOT NULL REFERENCES item_versions, prompt TEXT NOT NULL, hint TEXT NOT NULL,
  goal TEXT NOT NULL, criterion_version INTEGER NOT NULL,
  PRIMARY KEY(assignment_id,position), UNIQUE(assignment_id,item_version_id)
) STRICT;
CREATE TABLE recipients (
  id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL, class_id INTEGER NOT NULL, student_id INTEGER NOT NULL,
  open_round INTEGER NOT NULL DEFAULT 1, UNIQUE(assignment_id,student_id), UNIQUE(id,assignment_id),
  FOREIGN KEY(assignment_id,class_id) REFERENCES assignments(id,class_id), FOREIGN KEY(class_id,student_id) REFERENCES memberships
) STRICT;
CREATE TABLE submissions (
  id INTEGER PRIMARY KEY, recipient_id INTEGER NOT NULL, assignment_id INTEGER NOT NULL,
  round INTEGER NOT NULL CHECK(round >= 1), submitted_at TEXT NOT NULL, digest TEXT NOT NULL,
  UNIQUE(recipient_id,round), UNIQUE(id,assignment_id), FOREIGN KEY(recipient_id,assignment_id) REFERENCES recipients(id,assignment_id)
) STRICT;
CREATE TABLE answers (
  submission_id INTEGER NOT NULL, assignment_id INTEGER NOT NULL, position INTEGER NOT NULL, original TEXT NOT NULL,
  PRIMARY KEY(submission_id,position), FOREIGN KEY(submission_id,assignment_id) REFERENCES submissions(id,assignment_id),
  FOREIGN KEY(assignment_id,position) REFERENCES assignment_items(assignment_id,position)
) STRICT;
CREATE TABLE publication_keys (
  teacher_id INTEGER NOT NULL REFERENCES accounts, request_key TEXT NOT NULL, digest TEXT NOT NULL,
  assignment_id INTEGER NOT NULL REFERENCES assignments, PRIMARY KEY(teacher_id,request_key)
) STRICT;
CREATE INDEX recipients_student ON recipients(student_id,assignment_id);
`;

export const MIN_PLATFORM_QUESTIONS = 8;

export function createClassroom(path, {platform = false, minQuestions = platform ? MIN_PLATFORM_QUESTIONS : 1} = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  let transaction = false;
  const tx = fn => {
    if (transaction) return fn();
    db.exec('BEGIN IMMEDIATE');
    transaction = true;
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { transaction = false; }
  };
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
    tx(() => {
      const version = get('PRAGMA user_version').user_version;
      if (version === 1 && get("SELECT name FROM sqlite_schema WHERE type='table' AND name='publication_keys'")) return;
      if (version !== 0 || get("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1")) throw new Error('不是受支持的收答数据库。');
      db.exec(migration1 + 'PRAGMA user_version=1;');
    });
    if (platform) db.exec(`CREATE TABLE IF NOT EXISTS assignment_mastery (
      assignment_id INTEGER NOT NULL, position INTEGER NOT NULL,
      difficulty TEXT NOT NULL CHECK(difficulty IN ('easy','medium','hard')), family TEXT NOT NULL,
      PRIMARY KEY(assignment_id,position), FOREIGN KEY(assignment_id,position) REFERENCES assignment_items
    ) STRICT;`);
  } catch (error) { db.close(); throw error; }

  function member(actor, classId, role) {
    if (!get(`SELECT 1 FROM memberships m JOIN accounts a ON a.id=m.account_id
      WHERE m.account_id=? AND m.class_id=? AND m.role=? AND m.active=1 AND a.active=1`, actor, classId, role)) missing();
  }
  const items = assignmentId => all(`SELECT position,prompt,hint,goal,criterion_version FROM assignment_items
    WHERE assignment_id=? ORDER BY position`, assignmentId);
  const history = recipientId => all(`SELECT id,round,submitted_at FROM submissions WHERE recipient_id=? ORDER BY round`, recipientId)
    .map(row => ({...row, answers: all('SELECT position,original FROM answers WHERE submission_id=? ORDER BY position', row.id)}));
  function recipient(id) {
    const row = idOK(id) && get(`SELECT r.*,a.title,a.revisions_allowed,a.published_at FROM recipients r
      JOIN assignments a ON a.id=r.assignment_id WHERE r.id=?`, id);
    if (!row) missing();
    return row;
  }

  let extension;
  const app = {
    close: () => db.close(),
    demoSeed() {
      tx(() => {
        db.exec(`INSERT OR IGNORE INTO accounts(id,name) VALUES (1,'教师甲'),(2,'教师乙'),(3,'学生甲'),(4,'学生乙'),(5,'学生丙');
          INSERT OR IGNORE INTO classes VALUES (1,'虚构一班'),(2,'虚构二班');
          INSERT OR IGNORE INTO memberships(class_id,account_id,role) VALUES (1,1,'teacher'),(2,2,'teacher'),(1,3,'student'),(1,4,'student'),(2,5,'student');
          INSERT OR IGNORE INTO item_versions VALUES
          (1,'taxi',1,'打车起步费 8 元，每公里 2 元，共付 26 元。设计费路程为 x 公里，列方程。','', 'eq-all-quantities',1,1),
          (2,'tank',1,'水箱原有 6 L 水，每分钟注入 4 L，共有 30 L 时用了 x 分钟，列方程。','', 'eq-all-quantities',1,1),
          (3,'draft',1,'未审演示题','', 'eq-all-quantities',1,0);`);
      });
    },
    identity(actor) {
      const account = get('SELECT id,name FROM accounts WHERE id=? AND active=1', actor);
      if (!account) fail(401, '请重新登录。');
      return {...account, memberships: all(`SELECT c.id,c.name,m.role FROM memberships m JOIN classes c ON c.id=m.class_id
        WHERE m.account_id=? AND m.active=1 ORDER BY c.id`, actor)};
    },
    teacherMaterials(actor, classId) {
      member(actor, classId, 'teacher');
      return {students: all(`SELECT a.id,a.name FROM memberships m JOIN accounts a ON a.id=m.account_id
        WHERE m.class_id=? AND m.role='student' AND m.active=1 AND a.active=1 ORDER BY a.id`, classId),
      items: platform ? all(`SELECT i.id,i.prompt,i.hint,i.goal,i.criterion_version FROM item_versions i LEFT JOIN class_items ci ON i.id=ci.item_id
        WHERE i.approved=1 AND (ci.class_id IS NULL OR ci.class_id=?) ORDER BY i.id`,classId)
        : all('SELECT id,prompt,hint,goal,criterion_version FROM item_versions WHERE approved=1 ORDER BY id')};
    },
    publish(actor, {classId, title, studentIds, itemVersionIds, allowRevision, requestKey, mastery}) {
      if (!idOK(classId) || !textOK(title, 120) || !idsOK(studentIds, 50) || !idsOK(itemVersionIds, platform ? Infinity : 10) ||
        typeof allowRevision !== 'boolean' || !textOK(requestKey, 80)) fail(400, '请检查班级、作业名称、收件人、题目、订正选项及请求键。');
      return tx(() => {
        member(actor, classId, 'teacher');
        const metadata = mastery == null ? null : masteryMetadata(mastery, itemVersionIds.length);
        if (mastery != null && (!platform || !metadata)) fail(400,'请确认每题的难度，并填写难题的考法类别。');
        const hash = digest([classId, title, [...studentIds].sort((a,b) => a-b), itemVersionIds, allowRevision, ...(metadata ? [metadata] : [])]);
        const old = get('SELECT digest,assignment_id FROM publication_keys WHERE teacher_id=? AND request_key=?', actor, requestKey);
        if (old) {
          if (hash !== old.digest) conflict('请求键已用于其他内容。');
          return {id: old.assignment_id, replay: true};
        }
        if (itemVersionIds.length < minQuestions) fail(400, `一份作业至少需要 ${minQuestions} 道题。`);
        for (const studentId of studentIds) member(studentId, classId, 'student');
        const selected = itemVersionIds.map(id => platform
          ? get(`SELECT i.* FROM item_versions i LEFT JOIN class_items ci ON ci.item_id=i.id WHERE i.id=? AND i.approved=1 AND (ci.class_id IS NULL OR ci.class_id=?)`,id,classId)
          : get('SELECT * FROM item_versions WHERE id=? AND approved=1', id));
        if (selected.some(item => !item)) conflict('有题目不存在或未通过审核。');
        if (new Set(selected.map(item => item.item_key)).size !== selected.length) conflict('同一题不能重复发布在一份作业中。');
        if (platform && new Set(selected.map(item => item.prompt.normalize('NFKC').replace(/\s/g,''))).size !== selected.length) conflict('同一题不能重复发布在一份作业中。');
        const id = Number(run('INSERT INTO assignments(class_id,teacher_id,title,revisions_allowed,published_at) VALUES (?,?,?,?,?)',
          classId, actor, title, Number(allowRevision), now()).lastInsertRowid);
        selected.forEach((item, i) => run('INSERT INTO assignment_items VALUES (?,?,?,?,?,?,?)', id, i + 1, item.id,
          item.prompt, item.hint, item.goal, platform ? (get('SELECT MAX(version) n FROM teaching_standards WHERE class_id=? AND goal=?',classId,item.goal).n ?? item.criterion_version) : item.criterion_version));
        metadata?.forEach(({difficulty,family}, i) => run('INSERT INTO assignment_mastery VALUES (?,?,?,?)',id,i+1,difficulty,family));
        for (const student of studentIds) run('INSERT INTO recipients(assignment_id,class_id,student_id) VALUES (?,?,?)', id, classId, student);
        run('INSERT INTO publication_keys VALUES (?,?,?,?)', actor, requestKey, hash, id);
        return {id, replay: false};
      });
    },
    studentAssignments(actor) {
      return all(`SELECT r.id FROM recipients r JOIN memberships m ON m.class_id=r.class_id AND m.account_id=r.student_id
        JOIN accounts a ON a.id=m.account_id WHERE r.student_id=? AND m.role='student' AND m.active=1 AND a.active=1 ORDER BY r.id`, actor)
        .map(({id}) => {
          const r = recipient(id);
          return {id: r.assignment_id, title: r.title, publishedAt: r.published_at, openRound: r.open_round,
            items: items(r.assignment_id), submissions: history(id).map(row => extension ? {...row,grading:extension.gradeStatus(row.id)} : row),
            ...(extension ? {feedback:extension.publicFeedback(id)} : {})};
        });
    },
    teacherAssignment(actor, assignmentId) {
      const a = get('SELECT * FROM assignments WHERE id=?', assignmentId);
      if (!a) missing();
      member(actor, a.class_id, 'teacher');
      const recipients = all(`SELECT r.id,r.student_id,r.open_round,a.name FROM recipients r JOIN accounts a ON a.id=r.student_id
        WHERE r.assignment_id=? ORDER BY r.id`, assignmentId);
      return {id: a.id, title: a.title, revisions_allowed: a.revisions_allowed, items: items(a.id), recipients: recipients.map(r => ({...r,
        ...(extension ? {feedback:extension.publicFeedback(r.id)} : {}),
        submissions: history(r.id).map(row=>extension?{...row,judgment:extension.assignmentJudgment(row.id)}:row)}))};
    },
    openRevision(actor, recipientId, round) {
      if (!idOK(round) || round < 2) fail(400, '请指定订正轮次。');
      return tx(() => {
        const r = recipient(recipientId);
        member(actor, r.class_id, 'teacher');
        member(r.student_id, r.class_id, 'student');
        if (!r.revisions_allowed) conflict('这份作业不开放订正。');
        if (round === r.open_round) return {round, replay: true};
        if (round !== r.open_round + 1 || !get('SELECT id FROM submissions WHERE recipient_id=? AND round=?', r.id, r.open_round)) {
          conflict('须先收到上一轮作答，再开放下一轮订正。');
        }
        run('UPDATE recipients SET open_round=? WHERE id=?', round, r.id);
        return {round, replay: false};
      });
    },
    submit(actor, assignmentId, {round, answers}) {
      return tx(() => {
        const r = get('SELECT * FROM recipients WHERE assignment_id=? AND student_id=?', assignmentId, actor);
        if (!r) missing();
        member(actor, r.class_id, 'student');
        const count = items(assignmentId).length;
        if (!idOK(round) || !Array.isArray(answers) || answers.length !== count ||
          answers.some(answer => typeof answer !== 'string' || answer.length > 2000)) fail(400, '请按题号顺序提交原答，空题用空字符串。');
        const hash = digest(answers);
        const old = get('SELECT id,digest,submitted_at FROM submissions WHERE recipient_id=? AND round=?', r.id, round);
        if (old) {
          if (hash !== old.digest) conflict('这轮原答已提交，不可覆盖。');
          return {id: old.id, round, submittedAt: old.submitted_at, replay: true,...(extension ? {grading:extension.gradeStatus(old.id)} : {})};
        }
        if (round !== r.open_round) conflict('该轮作答尚未开放。');
        const at = now();
        const id = Number(run('INSERT INTO submissions(recipient_id,assignment_id,round,submitted_at,digest) VALUES (?,?,?,?,?)',
          r.id, assignmentId, round, at, hash).lastInsertRowid);
        answers.forEach((original, i) => run('INSERT INTO answers VALUES (?,?,?,?)', id, assignmentId, i + 1, original));
        extension?.enqueueSubmission(id,r.class_id,actor);
        extension?.enqueueGrading(id);
        return {id, round, submittedAt: at, replay: false,...(extension ? {grading:extension.gradeStatus(id)} : {})};
      });
    },
  };
  try {
    if (platform) extension = platformStore({db,get,all,run,tx,member,recipient,fail,missing,conflict,now,digest,minQuestions,publish:app.publish,submit:app.submit,openRevision:app.openRevision});
  } catch(error) { db.close(); throw error; }
  return {...app, ...(extension ? {platform:extension} : {})};
}
