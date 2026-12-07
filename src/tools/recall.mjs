// OpenViking 召回接入点（I-07）：上下文隔离归 OV 的记忆层——记忆按班级
// 组织存入 OpenViking，教师切班后会话只召回当前班的相关记忆。
// 平台侧只负责在每次工具调用前给出「当前班级」这个范围，不自建隔离。
//
// 本模块定义统一接口 RecallProvider.recall({teacherId, classId, query})
// → { scope, memories[] }。默认实现 LocalRecallProvider 从平台自身的
// 记录（该班的会话消息、近期作业与批改动态）中召回——这些是真实落库
// 的数据。部署时 Vika 通过同一接口注入 OpenViking 的记忆召回结果
// （setRecallProvider），工具层不感知来源差异。

export class LocalRecallProvider {
  constructor(db) {
    this.db = db;
  }

  recall({ teacherId, classId, query = '' }) {
    if (!classId) return { scope: { classId: null }, memories: [] };
    const memories = [];
    const assignments = this.db.prepare(
      'SELECT id, title, status, published_at FROM assignments WHERE class_id = ? ORDER BY published_at DESC LIMIT 5',
    ).all(classId);
    for (const a of assignments) {
      memories.push({ kind: 'assignment', ref: a.id, text: `作业《${a.title}》（${a.status}，发布于 ${a.published_at}）` });
    }
    const messages = this.db.prepare(
      `SELECT m.content, m.created_at FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE c.class_id = ? AND c.teacher_id = ? ORDER BY m.created_at DESC LIMIT 10`,
    ).all(classId, teacherId);
    for (const m of messages) {
      if (m.content) memories.push({ kind: 'conversation', ref: null, text: m.content.slice(0, 200) });
    }
    const filtered = query
      ? memories.filter((m) => m.text.includes(query) || m.kind === 'assignment')
      : memories;
    return { scope: { classId }, memories: filtered };
  }
}

let override = null;
const byDb = new WeakMap();
export function setRecallProvider(p) { override = p; }
export function getRecallProvider(db) {
  if (override) return override;
  if (!byDb.has(db)) byDb.set(db, new LocalRecallProvider(db));
  return byDb.get(db);
}
