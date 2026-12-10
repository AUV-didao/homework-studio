// 站内通知（I-36）：只做站内，不做邮件/推送。通知由既有动作路径在
// 落库成功后顺手写入（publish / submitAnswers / record_judgment /
// manual_judge / setRevisionOpen / correct），不另起事件系统；读取与标已读
// 一律按 user_id 收口，他人的通知不可见、不可代标。
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();

export const NOTIFICATION_TYPES = [
  'assignment_published', // 作业发布 → 学生
  'submission_received', // 学生提交 → 教师
  'judgment_done', // 批改完成 → 学生
  'revision_open', // 订正开放 → 学生
  'judgment_corrected', // 教师改判（I-40）→ 学生
];

export function notify(db, userId, { type, title, body = '', assignmentId = null }) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO notifications (id, user_id, type, title, body, assignment_id, created_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(id, userId, type, title, body, assignmentId, now());
  return id;
}

export function notifyUsers(db, userIds, payload) {
  const seen = new Set();
  let count = 0;
  for (const userId of userIds ?? []) {
    if (!userId || seen.has(userId)) continue;
    seen.add(userId);
    notify(db, userId, payload);
    count += 1;
  }
  return count;
}

export function unreadCount(db, userId) {
  return db.prepare(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL',
  ).get(userId).n;
}

export function listNotifications(db, userId, { limit = 50 } = {}) {
  const rows = db.prepare(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
  ).all(userId, Math.max(1, Math.min(200, limit)));
  return {
    notifications: rows.map((r) => ({
      id: r.id, type: r.type, title: r.title, body: r.body,
      assignmentId: r.assignment_id, createdAt: r.created_at, read: !!r.read_at,
    })),
    unreadCount: unreadCount(db, userId),
  };
}

// 标已读：给 id 只标那一条（且必须属于本人，否则不动）；不给 id 标全部未读。
export function markNotificationsRead(db, userId, id = null) {
  const t = now();
  const result = id
    ? db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(t, id, userId)
    : db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(t, userId);
  return { marked: result.changes, unreadCount: unreadCount(db, userId) };
}
