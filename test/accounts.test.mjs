import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.mjs';
import * as A from '../src/accounts.mjs';

function fixture() {
  const db = openDb(':memory:');
  const t1 = A.createUser(db, { role: 'teacher', username: 't1', displayName: '教师甲', password: 'pw-t1' });
  const t2 = A.createUser(db, { role: 'teacher', username: 't2', displayName: '教师乙', password: 'pw-t2' });
  const c1 = A.createClass(db, t1.id, '一班');
  const c2 = A.createClass(db, t2.id, '二班');
  const [s1] = A.importStudents(db, t1.id, c1.id, [{ username: 's1', displayName: '学生甲', password: 'pw-s1' }]);
  return { db, t1, t2, c1, c2, s1 };
}

test('A1 密码哈希存储、明文验不过、正确密码可验', () => {
  const { db, t1 } = fixture();
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(t1.id);
  assert.ok(row.password_hash.startsWith('scrypt:'));
  assert.ok(!row.password_hash.includes('pw-t1'));
  assert.equal(A.verifyCredentials(db, 't1', 'pw-t1')?.id, t1.id);
  assert.equal(A.verifyCredentials(db, 't1', 'wrong'), null);
  db.close();
});

test('A2 会话落库：重启（重开库）不掉登录，可吊销，可过期', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-acc-'));
  const path = join(dir, 'test.sqlite');
  let db = openDb(path);
  const t = A.createUser(db, { role: 'teacher', username: 'tt', displayName: '师', password: 'pw' });
  const token = A.createSession(db, t.id);
  db.close();
  db = openDb(path); // 模拟重启
  assert.equal(A.authenticate(db, token)?.id, t.id);
  A.revokeSession(db, token);
  assert.equal(A.authenticate(db, token), null);
  const short = A.createSession(db, t.id, { ttlMs: -1000 });
  assert.equal(A.authenticate(db, short), null);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('A3 跨班不可见：他班教师不能列学生、不能导入', () => {
  const { db, t1, t2, c1 } = fixture();
  assert.throws(() => A.listClassStudents(db, t2.id, c1.id), /无权/);
  assert.throws(() => A.importStudents(db, t2.id, c1.id, [{ username: 'x', displayName: 'x', password: 'x' }]), /无权/);
  assert.equal(A.listClassStudents(db, t1.id, c1.id).length, 1);
  db.close();
});

test('A4 学生只见自己所在班；重置密码吊销旧会话', () => {
  const { db, t1, s1, c1 } = fixture();
  assert.deepEqual(A.listStudentClasses(db, s1.id).map((c) => c.id), [c1.id]);
  const token = A.createSession(db, s1.id);
  A.resetPassword(db, s1.id, 'new-pw');
  assert.equal(A.authenticate(db, token), null);
  assert.equal(A.verifyCredentials(db, 's1', 'new-pw')?.id, s1.id);
  assert.ok(t1.id);
  db.close();
});
