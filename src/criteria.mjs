// 判据底座（I-06）：课标来源、单元目标、观察目标、判据版本管理。
// 铁律：判据只增版本、永不改写——保存即生成新版本；旧判断、旧证据
// 永远按其引用的旧版本呈现，新版不回溯影响历史。
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();

export function createStandard(db, { title, source = '', content = '' }) {
  const row = { id: randomUUID(), title, source, content };
  db.prepare('INSERT INTO standards (id, title, source, content, created_at) VALUES (?,?,?,?,?)')
    .run(row.id, title, source, content, now());
  return row;
}

export function createGoal(db, { unit, name, kind, standardId = null }) {
  if (!['unit_target', 'observation'].includes(kind)) throw new Error('goal kind 不合法');
  const row = { id: randomUUID(), unit, name, kind, standard_id: standardId };
  db.prepare('INSERT INTO goals (id, unit, name, kind, standard_id, created_at) VALUES (?,?,?,?,?,?)')
    .run(row.id, unit, name, kind, standardId, now());
  return row;
}

export function listGoals(db, unit) {
  return db.prepare('SELECT * FROM goals WHERE unit = ? ORDER BY created_at').all(unit);
}

// 保存判据 = 在该 scope 下追加一个新版本（version 自增），不修改任何旧版本。
export function saveCriteria(db, { scopeKey, content, createdBy }) {
  if (!scopeKey) throw new Error('scopeKey 必填（如单元名或目标 id）');
  const prev = db.prepare('SELECT MAX(version) AS v FROM criteria_versions WHERE scope_key = ?').get(scopeKey);
  const version = (prev?.v ?? 0) + 1;
  const row = { id: randomUUID(), scope_key: scopeKey, version };
  db.prepare('INSERT INTO criteria_versions (id, scope_key, version, content, created_by, created_at) VALUES (?,?,?,?,?,?)')
    .run(row.id, scopeKey, version, JSON.stringify(content ?? {}), createdBy, now());
  return { ...row, content: content ?? {} };
}

export function getCriteriaVersion(db, id) {
  const row = db.prepare('SELECT * FROM criteria_versions WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, content: JSON.parse(row.content) };
}

export function getCurrentCriteria(db, scopeKey) {
  const row = db.prepare(
    'SELECT * FROM criteria_versions WHERE scope_key = ? ORDER BY version DESC LIMIT 1',
  ).get(scopeKey);
  if (!row) return null;
  return { ...row, content: JSON.parse(row.content) };
}

export function listCriteriaVersions(db, scopeKey) {
  return db.prepare('SELECT * FROM criteria_versions WHERE scope_key = ? ORDER BY version')
    .all(scopeKey)
    .map((r) => ({ ...r, content: JSON.parse(r.content) }));
}
