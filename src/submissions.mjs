// 收答（I-10）：学生提交先落库并回执，批改异步进行——模型不可用
// 不挡收答。空白题照常记录，但不进批改管线。
import { randomUUID } from 'node:crypto';
import { ToolError } from './tools/dispatch.mjs';
import { assignmentExpired } from './assign.mjs';

const now = () => new Date().toISOString();

// 学生的卷面：base 题（全员共有）+ 自己变体的题
export function getStudentPaper(db, studentId, assignmentId) {
  const rec = db.prepare(
    'SELECT * FROM assignment_recipients WHERE assignment_id = ? AND student_id = ?',
  ).get(assignmentId, studentId);
  if (!rec) throw new ToolError('forbidden', '该作业未分发给此学生');
  const items = db.prepare(
    `SELECT * FROM assignment_items WHERE assignment_id = ?
     AND (variant_key = 'base' OR variant_key = ?) ORDER BY ordinal`,
  ).all(assignmentId, rec.variant_key);
  return { recipient: rec, items };
}

export function submitAnswers(db, studentId, assignmentId, answersByItemId, { kind = 'initial', hintSeen = false } = {}) {
  const assignment = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId);
  if (!assignment) throw new ToolError('not_found', '作业不存在');
  if (kind === 'initial' && assignment.status !== 'published') {
    throw new ToolError('invalid_state', '作业已截止');
  }
  // 截止时间（I-29）：到期后不再接受首次提交；订正只看 revision_open，不在此拦。
  if (kind === 'initial' && assignmentExpired(assignment)) {
    throw new ToolError('invalid_state', '作业已过截止时间，不再接受首次提交');
  }
  if (kind === 'revision' && !assignment.revision_open) {
    throw new ToolError('invalid_state', '教师尚未开放订正');
  }
  const { items } = getStudentPaper(db, studentId, assignmentId);
  const itemIds = new Set(items.map((i) => i.id));
  const submission = { id: randomUUID(), receivedAt: now() };
  let queued = 0;
  db.exec('BEGIN');
  try {
    db.prepare(
      'INSERT INTO submissions (id, assignment_id, student_id, kind, hint_seen, received_at) VALUES (?,?,?,?,?,?)',
    ).run(submission.id, assignmentId, studentId, kind, hintSeen ? 1 : 0, submission.receivedAt);
    const insertAnswer = db.prepare(
      'INSERT INTO answers (id, submission_id, assignment_item_id, text, created_at) VALUES (?,?,?,?,?)',
    );
    const insertTask = db.prepare(
      `INSERT INTO ai_tasks (id, answer_id, kind, status, created_at, updated_at)
       VALUES (?, ?, 'grade', 'pending', ?, ?)`,
    );
    for (const [itemId, text] of Object.entries(answersByItemId ?? {})) {
      if (!itemIds.has(itemId)) throw new ToolError('invalid_params', `题目 ${itemId} 不在该学生的卷面上`);
      const answerId = randomUUID();
      const t = now();
      insertAnswer.run(answerId, submission.id, itemId, String(text ?? ''), t);
      if (String(text ?? '').trim()) {
        insertTask.run(randomUUID(), answerId, t, t);
        queued += 1;
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { submissionId: submission.id, receivedAt: submission.receivedAt, queuedCount: queued };
}

export function setRevisionOpen(db, teacherId, assignmentId, open) {
  const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId);
  if (!a) throw new ToolError('not_found', '作业不存在');
  if (a.teacher_id !== teacherId) throw new ToolError('forbidden', '无权操作他人作业');
  db.prepare('UPDATE assignments SET revision_open = ? WHERE id = ?').run(open ? 1 : 0, assignmentId);
  return { assignmentId, revisionOpen: !!open };
}
