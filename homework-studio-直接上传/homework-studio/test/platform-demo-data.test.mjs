import test from 'node:test';
import assert from 'node:assert/strict';
import { createClassroom } from '../src/classroom.mjs';
import { createPlatformServer } from '../src/platform-main.mjs';
import { seedFullDemo } from '../src/platform-demo-data.mjs';
import { seedReviewDemo } from '../src/platform-review-demo.mjs';

test('虚构讲评班：首练两组共性错法，复练仅保留解释费用一组', async t => {
  const app=createClassroom(':memory:',{platform:true});
  t.after(()=>app.close());
  const original=seedFullDemo(app);
  const baseline=app.teacherAssignment(1,original[0]);
  const ids=seedReviewDemo(app);
  assert.deepEqual(seedReviewDemo(app),ids);
  const classes=app.identity(1).memberships;
  assert.deepEqual(classes.map(c=>c.name),['虚构一班','虚构讲评班']);
  const classId=classes[1].id;
  assert.equal(app.teacherMaterials(1,classId).students.length,24);
  assert.deepEqual(new Set(app.platform.platform(1,classId).assignments.map(a=>a.id)),new Set(ids));
  assert.deepEqual(app.teacherAssignment(1,original[0]),baseline);
  assert.throws(()=>app.platform.assignmentReview(2,ids[0]),{status:404});
  assert.equal(app.studentAssignments(3).length,3);
  const {createDraftGenerator}=await import('../src/classroom-drafts.mjs');
  const grade=createDraftGenerator({mode:'mock'});
  for (let jobs; (jobs=app.platform.gradingTasks()).length;) for (const job of jobs) {
    const {prompt,original,criteria}=job;
    app.platform.finishGrading(job,'ready',await grade('grading',{prompt,original,criteria}));
  }
  const [first,follow]=ids.map(id=>app.platform.assignmentReview(1,id));
  const summary=review=>[review.assigned,review.submitted,review.questions.length,review.totals.met,review.totals.gap,review.uncertain,review.totals.blank,review.mock];
  assert.deepEqual(summary(first),[24,22,8,150,22,2,2,true]);
  assert.deepEqual(summary(follow),[24,23,8,173,9,1,1,true]);
  assert.deepEqual(first.common.map(g=>[g.position,g.count,g.basis]),[[2,12,'observation'],[5,8,'observation']]);
  assert.notEqual(first.common[0].samples[0].original,first.common[0].samples[1].original);
  assert.deepEqual(follow.common.map(g=>[g.position,g.count]),[[5,6]]);
  assert.deepEqual(first.priority.map(row=>[row.position,row.outcome]),[[7,'insufficient'],[7,'insufficient']]);
  assert.deepEqual(follow.priority.map(row=>row.position),[7]);
  const page=app.platform.assignmentReview(1,ids[1],2);
  assert.equal(page.next,20);
  assert.equal(app.platform.assignmentReview(1,ids[1],2,20).rows.length,3);
  const gaps=page.rows.filter(row=>row.outcome==='gap');
  assert.equal(gaps.length,2);
  assert.match(gaps[0].observation,/备用金/);
  assert.match(gaps[1].observation,/漏掉.*固定费/);
  assert.deepEqual(seedReviewDemo(app),ids);
  assert.deepEqual(app.platform.assignmentReview(1,ids[0]),first);
});

function wordXml(buffer) {
  for (let offset=0; buffer.readUInt32LE(offset)===0x04034b50;) {
    const size=buffer.readUInt32LE(offset+18), nameSize=buffer.readUInt16LE(offset+26);
    const start=offset+30+nameSize+buffer.readUInt16LE(offset+28);
    if (buffer.toString('utf8',offset+30,offset+30+nameSize)==='word/document.xml') return buffer.toString('utf8',start,start+size);
    offset=start+size;
  }
  assert.fail('DOCX missing word/document.xml');
}

test('完整演示：四份八题作业、订正、自动学情和教师专属 DOCX 原卷', async t => {
  const app=createClassroom(':memory:',{platform:true});
  const ids=seedFullDemo(app);
  assert.equal(new Set(ids).size,4);
  assert.deepEqual(seedFullDemo(app),ids);
  assert.deepEqual([3,4,5].map(id=>app.studentAssignments(id).map(row=>row.items.length)),[[8,8,8],[8,8,8],[8]]);
  assert.deepEqual(app.studentAssignments(3).map(row=>row.submissions.length),[2,1,0]);
  const server=createPlatformServer(app,new Map([['ta',1],['tb',2],['sa',3]]),{serveUI:false,generate:undefined});
  // Use the real mock adapter to grade the same queue as the local full demo.
  const { createDraftGenerator }=await import('../src/classroom-drafts.mjs');
  const offline=createDraftGenerator({mode:'mock'});
  let jobs;
  while ((jobs=app.platform.gradingTasks()).length) for (const job of jobs) {
    const {prompt,original,criteria}=job;
    app.platform.finishGrading(job,'ready',await offline('grading',{prompt,original,criteria}));
  }
  t.after(async()=>{await new Promise(r=>server.close(r));app.close();});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${server.address().port}/api/v1`;
  const get=(path,token)=>fetch(base+path, {headers:token?{Authorization:`Bearer ${token}`}:{}});
  const detail=app.teacherAssignment(1,ids[0]);
  const [first,corrected]=detail.recipients[0].submissions;
  assert.deepEqual(first.judgment.items.map(row=>row.result),['gap','met','gap','met','met','gap','met',null]);
  assert.equal(first.judgment.items[7].state,'blank');
  assert.equal(corrected.judgment.items.filter(row=>row.result==='met').length,7);
  for (const goal of ['eq-all-quantities','eq-explain-quantities']) {
    const learning=await (await get(`/teacher/learning/1?studentId=3&goal=${goal}`,'ta')).json();
    assert.equal(learning.current.source,'automatic');
    assert.equal(learning.current.state,'gap');
    assert.ok(learning.evidence.some(row=>row.source==='mock' && row.result==='gap' && row.observation));
  }
  for (const [index,id] of ids.entries()) {
    const path=`/teacher/original-docx/${id}`, token=index===3?'tb':'ta';
    const response=await get(path,token);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/wordprocessingml/);
    assert.match(response.headers.get('content-disposition'),/^inline;/);
    const xml=wordXml(Buffer.from(await response.arrayBuffer()));
    const assignment=app.teacherAssignment(index===3?2:1,id);
    assert.ok(xml.includes(assignment.title));
    for (const [i,item] of assignment.items.entries()) assert.ok(xml.includes(`${i+1}. ${item.prompt}`));
    assert.ok(!xml.includes('学生甲') && !xml.includes('固定费用，') && !xml.includes('错因分析'));
    assert.equal((await get(path,index===3?'ta':'tb')).status,404);
  }
  assert.equal((await get(`/teacher/original-docx/${ids[0]}`,'sa')).status,403);
  assert.equal((await get(`/teacher/original-docx/${ids[0]}`)).status,401);
});

test('工作台新卷至少八题：三种出题方式补足，发布接口拒绝七题', async t => {
  const app=createClassroom(':memory:',{platform:true});
  t.after(()=>app.close());
  const [first]=seedFullDemo(app);
  const {createDraftGenerator}=await import('../src/classroom-drafts.mjs');
  const server=createPlatformServer(app,new Map([['ta',1]]),{serveUI:false,background:false,generate:createDraftGenerator({mode:'mock'})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const post=(path,body)=>fetch(`http://127.0.0.1:${server.address().port}/api/v1/teacher/${path}`,{
    method:'POST',headers:{Authorization:'Bearer ta','Content-Type':'application/json'},body:JSON.stringify(body)});
  const goal='eq-all-quantities', standard=app.platform.learning(1,1,3,goal).standard;
  const common={studentId:3,allUnits:true,units:[JSON.stringify([standard.grade,standard.unit])]};
  const original=app.teacherAssignment(1,first);
  const submissionId=original.recipients[0].submissions[0].id;
  const cases=[{...common,mode:'target',goals:[goal]},{...common,mode:'assessment'},
    {...common,mode:'reinforcement',references:[{submissionId,position:1},{submissionId,position:2}]},
    {studentId:3,mode:'similar',submissionId,position:1}];
  for (const scope of cases) {
    const draft=await post('paper-drafts/1',scope);
    assert.equal(draft.status,201);
    const {items,focus}=await draft.json();
    assert.equal(items.length,8);
    assert.equal(new Set(items.map(item=>item.prompt)).size,8);
    if (scope.mode==='reinforcement') assert.deepEqual(focus.map(f=>f.reference.position),[1,2,1,2,1,2,1,2]);
    if (scope.mode==='assessment') assert.ok(items.every(i=>!i.hint && i.judgmentId===null));
    const payload={...scope,title:scope.mode,requestKey:scope.mode,approved:true,items};
    const short=await post('papers/1',{...payload,items:items.slice(0,7)});
    assert.equal(short.status,400);
    assert.match((await short.json()).error,/至少需要 8 道/);
    assert.equal((await post('papers/1',{...payload,requestKey:`duplicate-${scope.mode}`,items:[...items.slice(0,7),{...items[7],prompt:items[0].prompt.replace(/ /g,'')}]})).status,400);
    const published=await post('papers/1',payload);
    assert.equal(published.status,201);
    assert.equal(app.teacherAssignment(1,(await published.json()).assignmentId).items.length,8);
  }
  const selected=app.teacherMaterials(1,1).items.slice(0,7).map(i=>i.id);
  const direct=await post('assignments',{classId:1,title:'短卷',studentIds:[3],itemVersionIds:selected,allowRevision:false,requestKey:'short-direct'});
  assert.equal(direct.status,400);
  assert.match((await direct.json()).error,/至少需要 8 道/);
  const decision=await post('decisions/1',{studentId:3,goal,judgmentId:null,title:'练习',reason:'观察数量关系',items:[{prompt:'测试短卷'}],action:'practice',approved:true,requestKey:'short-decision',allowRevision:false});
  assert.equal(decision.status,400);
  assert.match((await decision.json()).error,/至少需要 8 道/);
});
