import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate, listTables, MIGRATIONS } from '../src/db.mjs';

const CORE_TABLES = ['users','sessions','classes','class_members','standards','goals',
  'criteria_versions','drafts','draft_items','assignments','assignment_items',
  'assignment_recipients','submissions','answers','judgments','corrections',
  'ai_tasks','conversations','messages','settings','schema_migrations'];

test('D1 迁移建出全部核心表', () => {
  const db = openDb(':memory:');
  const tables = listTables(db);
  for (const t of CORE_TABLES) assert.ok(tables.includes(t), `缺表 ${t}`);
  db.close();
});

test('D2 迁移可重复执行（幂等）', () => {
  const db = openDb(':memory:');
  migrate(db); migrate(db);
  const rows = db.prepare('SELECT version FROM schema_migrations').all();
  assert.equal(rows.length, MIGRATIONS.length);
  db.close();
});

test('D3 外键约束生效，核心行可写入', () => {
  const db = openDb(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, role, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?,?)')
    .run('u1', 'teacher', 't1', '教师', 'x', now);
  db.prepare('INSERT INTO classes (id, teacher_id, name, created_at) VALUES (?,?,?,?)')
    .run('c1', 'u1', '一班', now);
  assert.throws(() => db.prepare(
    'INSERT INTO classes (id, teacher_id, name, created_at) VALUES (?,?,?,?)',
  ).run('c2', 'nobody', '坏班', now));
  db.close();
});
