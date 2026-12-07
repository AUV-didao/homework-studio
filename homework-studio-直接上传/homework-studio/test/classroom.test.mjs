import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createClassroom } from '../src/classroom.mjs';
import { createClassroomServer } from '../src/classroom-main.mjs';

const publication = {classId: 1, title: '方程日常作业', studentIds: [3,4], itemVersionIds: [1,2], allowRevision: true, requestKey: 'first'};

test('HTTP：拒绝越权；同一作业的两位学生分别提交，订正保留原答', async t => {
  const app = createClassroom(':memory:');
  app.demoSeed();
  const server = createClassroomServer(app, new Map([['teacher-a',1],['teacher-b',2],['student-a',3],['student-b',4],['student-c',5]]));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); app.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function call(status, token, path, body) {
    const headers = token ? {Authorization: `Bearer ${token}`} : {};
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, {method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body)});
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  const ta = 'teacher-a', tb = 'teacher-b', a = 'student-a', b = 'student-b', c = 'student-c';
  const materials = '/teacher/classes/1/materials';
  await call(401, null, '/me');
  await call(403, a, materials);
  await call(404, tb, materials);
  assert.deepEqual((await call(200, ta, materials)).students.map(s => s.id), [3,4]);
  assert.deepEqual((await call(200, ta, materials)).items.map(i => i.id), [1,2]);
  const publish = '/teacher/assignments';
  await call(404, ta, publish, {...publication, studentIds:[3,5]});
  await call(409, ta, publish, {...publication, itemVersionIds:[1,3]});
  const {id} = await call(201, ta, publish, publication);
  assert.equal((await call(200, ta, publish, {...publication, studentIds:[4,3]})).id, id);
  await call(409, ta, publish, {...publication, title:'更改标题'});
  const detail = `${publish}/${id}`;
  await call(404, tb, detail);
  const teacherView = await call(200, ta, detail);
  const revision = `/teacher/recipients/${teacherView.recipients[0].id}/revision-rounds`;
  const submit = `/student/assignments/${id}/submissions`;
  const original = {round:1, answers:[' 2x=26\n', '']};
  await call(409, ta, revision, {round:2});
  await call(404, tb, revision, {round:2});
  await call(404, c, submit, {...original, studentId:3});
  await call(409, a, submit, {...original, round:2});
  await call(400, a, submit, {round:1, answers:['少一题']});
  const first = await call(201, a, submit, original);
  assert.deepEqual(await call(200, a, submit, original), {...first, replay:true});
  await call(409, a, submit, {round:1, answers:['试图覆盖','']});
  const aList = '/student/assignments';
  const bBefore = await call(200, b, aList);
  assert.equal(bBefore[0].submissions.length, 0);
  assert.equal(Object.hasOwn(bBefore[0], 'recipients'), false);
  assert.deepEqual(await call(200, c, aList), []);
  await call(201, b, submit, {round:1, answers:['乙的作答','6+4x=30']});
  await call(201, ta, revision, {round:2});
  await call(200, ta, revision, {round:2});
  await call(409, b, submit, {...original, round:2});
  await call(201, a, submit, {round:2, answers:['8+2x=26','6+4x=30']});
  const after = await call(200, ta, detail);
  assert.deepEqual(after.recipients.map(r => r.submissions.map(s => s.answers[0].original)), [[' 2x=26\n','8+2x=26'],['乙的作答']]);
  assert.equal(after.recipients[0].submissions[0].answers[1].original, '');
  assert.equal((await call(200, a, aList))[0].submissions.length, 2);
});

test('SQLite：重开后保留发布快照及回执；成员停用即撤销访问', t => {
  const dir = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), 'classroom-test-'));
  const path = join(dir, 'classroom.sqlite');
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  let app = createClassroom(path);
  let id, first, snapshot;
  const submission = {round:1, answers:['2x=26','']};
  try {
    assert.throws(() => app.identity(1), {status:401});
    app.demoSeed();
    id = app.publish(1, {...publication, allowRevision:false}).id;
    snapshot = app.teacherAssignment(1, id).items;
    first = app.submit(3, id, submission);
    assert.throws(() => app.openRevision(1, app.teacherAssignment(1, id).recipients[0].id, 2), {status:409});
  } finally { app.close(); }
  const db = new DatabaseSync(path);
  try {
    db.exec("UPDATE item_versions SET prompt='题库内容已修改' WHERE id=1; UPDATE memberships SET active=0 WHERE account_id IN (2,4);");
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  } finally { db.close(); }
  app = createClassroom(path);
  try {
    assert.deepEqual(app.studentAssignments(3)[0].items, snapshot);
    assert.deepEqual(app.submit(3, id, submission), {...first, replay:true});
    assert.deepEqual(app.studentAssignments(4), []);
    assert.throws(() => app.submit(4, id, submission), {status:404});
    assert.throws(() => app.teacherMaterials(2, 2), {status:404});
  } finally { app.close(); }
});
