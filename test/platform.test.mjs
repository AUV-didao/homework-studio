import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClassroom } from '../src/classroom.mjs';
import { createPlatformServer } from '../src/platform-main.mjs';
import { createDraftGenerator } from '../src/classroom-drafts.mjs';
import { DatabaseSync } from 'node:sqlite';

const G='eq-all-quantities', H='eq-explain-quantities';
const login=new Map([['t',1],['other',2],['a',3],['b',4],['c',5]]);
const read=(app,g=G,s=3)=>app.platform.learning(1,1,s,g);
const status=n=>e=>e.status===n;
function setup(t,path=':memory:') {
  let app=createClassroom(path,{platform:true,minQuestions:1}); // Historical short-paper fixtures.
  app.demoSeed(); const starter=app.platform.seed().id;
  t.after(()=>app.close());
  return {get app(){return app;},starter,reopen(){app.close();app=createClassroom(path,{platform:true,minQuestions:1});return app;}};
}
function confirm(app,s,p,quote,{result='met',condition='independent',observation='列式完整',novel=false}={}) {
  const d=app.platform.evidenceDetail(1,s,p);
  return app.platform.confirmEvidence(1,s,{position:p,version:d.standard.version,previousId:d.latest?.id??null,quote,result,condition,observation,novel});
}
function options(app,k,items,action='recheck',extra={}) {
  return {studentId:3,goal:G,judgmentId:read(app).current?.id??null,title:k,reason:'根据已核对作答安排',requestKey:k,allowRevision:true,items,approved:true,action,...extra};
}
async function server(t,app,opts={}) {
  const s=createPlatformServer(app,login,{serveUI:false,background:false,...opts});
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>s.close(resolve)));
  return async (token,path,body)=>fetch(`http://127.0.0.1:${s.address().port}/api/v1${path}`,{headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
}
const emit=(app,k,ids)=>app.publish(1,{classId:1,title:k,studentIds:[3],itemVersionIds:ids,allowRevision:false,requestKey:k}).id;

test('本机演示可按账号登录，默认不开启且不改变师生权限',async t=>{
  const {app}=setup(t);
  const plain=await server(t,app);
  assert.equal((await plain(undefined,'/demo-login')).status,404);
  const req=await server(t,app,{demoAccounts:new Map([[1,'t'],[3,'a']])});
  const accounts=await req(undefined,'/demo-login');
  assert.equal(accounts.headers.get('cache-control'),'no-store');
  assert.deepEqual(await accounts.json(),[{id:1,name:'教师甲'},{id:3,name:'学生甲'}]);
  assert.equal((await req(undefined,'/demo-login',{id:2})).status,404);
  assert.equal((await req(undefined,'/teacher/platform/1')).status,401);
  for (const [id,name,teacherStatus] of [[1,'教师甲',200],[3,'学生甲',403]]) {
    const response=await req(undefined,'/demo-login',{id});
    assert.equal(response.status,200);
    const {token}=await response.json();
    assert.equal((await (await req(token,'/me')).json()).name,name);
    assert.equal((await req(token,'/teacher/platform/1')).status,teacherStatus);
  }
});

test('平台：权限、反馈、首次与订正、幂等回执及 SQLite 重启',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'class-platform-')); const f=setup(t,join(dir,'db.sqlite')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {app,starter}=f; const req=await server(t,app);
  assert.equal((await req('other','/teacher/platform/1')).status,404);
  assert.equal((await req('a','/teacher/platform/1')).status,403);
  const post={round:1,answers:['2x=26','4x=30','']};
  assert.equal((await req('c',`/student/assignments/${starter}/submissions`,post)).status,404);
  const one=await req('a',`/student/assignments/${starter}/submissions`,post); assert.equal(one.status,201);
  const original=await one.json();
  const replay=await req('a',`/student/assignments/${starter}/submissions`,post); assert.equal(replay.status,200); assert.equal((await replay.json()).id,original.id);
  assert.equal((await req('other',`/teacher/evidence/${original.id}?position=1`)).status,404);
  const rid=app.teacherAssignment(1,starter).recipients[0].id;
  assert.equal((await req('t',`/teacher/recipients/${rid}/revision-rounds`,{round:2})).status,201);
  assert.equal((await req('a',`/student/assignments/${starter}/submissions`,{round:2,answers:['8+2x=26','','']})).status,201);
  assert.equal((await req('t',`/teacher/feedback/${rid}`,{text:'补看起步费。'})).status,201);
  const b=(await (await req('b','/student/assignments')).json())[0]; assert.deepEqual(b.submissions,[]); assert.deepEqual(b.feedback,[]);
  const a=(await (await req('a','/student/assignments')).json())[0]; assert.equal(a.feedback[0].text,'补看起步费。'); assert.equal(a.submissions.length,2);
  const reopened=f.reopen();
  const saved=reopened.studentAssignments(3)[0];
  assert.deepEqual(saved.submissions.map(x=>x.answers[0].original),['2x=26','8+2x=26']); assert.equal(saved.feedback[0].text,'补看起步费。');
});

test('平台：官方出处随新库播种，存量判据只在显式保存时改版',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'class-sources-'));
  const file=join(dir,'db.sqlite');
  let app=createClassroom(file,{platform:true,minQuestions:1});
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  app.demoSeed();
  const old=app.platform.saveStandard(1,1,{goal:G,baseVersion:0,grade:'七年级',unit:'一元一次方程',title:'旧班目标',
    criteria:'旧班判据',national:'待核对',local:'待核对',scope:'旧班'});
  const starter=app.platform.seed().id;
  const fresh=read(app,H).standard;
  assert.match(fresh.national,/书第62页.*www\.moe\.gov\.cn.*#page=69/s);
  assert.match(fresh.local,/上海作业管理参考.*edu\.sh\.gov\.cn/s);
  assert.match(fresh.criteria,/暂无法判断：只写 6\+3x/);
  assert.match(app.platform.teachingStandards(2,2).find(x=>x.goal===G).national,/书第59页.*#page=66/s);
  const answer=app.submit(3,starter,{round:1,answers:['2x=26','','只有初始量']});
  confirm(app,answer.id,1,'2x=26',{result:'gap'});
  confirm(app,answer.id,3,'只有初始量',{result:'gap'});
  const before=[read(app),read(app,H),app.platform.queue(1,1)];
  app.close(); app=createClassroom(file,{platform:true}); app.demoSeed(); app.platform.seed();
  const req=await server(t,app);
  const response=await req('t','/teacher/platform/1'); assert.equal(response.status,200);
  const draft=(await response.json()).standardDrafts.find(x=>x.goal===G);
  assert.match(draft.national,/教材〔2022〕2号.*书第59页.*#page=66/s);
  assert.match(draft.criteria,/26-2x=8/);
  assert.equal(read(app).standard.national,old.national);
  assert.deepEqual([read(app),read(app,H),app.platform.queue(1,1)],before);
  const saved=await req('t','/teacher/standards/1',{...old,baseVersion:old.version,
    criteria:draft.criteria,national:draft.national,local:draft.local,scope:draft.scope});
  assert.ok(saved.ok);
  const next=read(app);
  assert.equal(next.standard.version,2); assert.equal(next.standard.title,old.title);
  assert.equal(next.standard.national,draft.national); assert.equal(next.pending,0);
  assert.equal(next.current,null); assert.deepEqual(next.history,before[0].history);
  assert.deepEqual(next.historyEvidence,before[0].historyEvidence);
  assert.deepEqual(read(app,H),before[1]);
});

test('平台：证据限度、改进到反例、教师安排、试卷回溯',t=>{
  const {app,starter}=setup(t); const p=app.platform;
  assert.equal(p.platform(1,1).assignments.find(x=>x.student_id===3).submitted,0);
  assert.equal(read(app).current,null);
  const x=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  assert.throws(()=>confirm(app,x.id,1,'伪造'),status(400));
  confirm(app,x.id,1,'2x=26',{result:'gap',observation:'漏写起始量'});
  confirm(app,x.id,2,'4x=30',{result:'gap',observation:'漏写起始量'});
  confirm(app,x.id,3,'',{result:'insufficient',condition:'unknown',observation:'未说明关系'});
  assert.equal(read(app,H).current.state,'insufficient');
  const other=emit(app,'另一次观察',[14]); const y=app.submit(3,other,{round:1,answers:['3x=24']});
  assert.match(confirm(app,y.id,1,'3x=24',{result:'gap',observation:'漏写起始量'}).summary,/反复.*不能据此断定原因/);
  const rid=app.teacherAssignment(1,starter).recipients[0].id; app.openRevision(1,rid,2);
  const rev=app.submit(3,starter,{round:2,answers:['8+2x=26','','']});
  assert.match(confirm(app,rev.id,1,'8+2x=26',{condition:'supported',observation:'提示后列全'}).summary,/提示后做到/);
  const oneOptions=options(app,'复查一',[{id:11}]); const one=p.decide(1,1,oneOptions);
  assert.equal(p.decide(1,1,oneOptions).assignmentId,one.assignmentId);
  assert.throws(()=>p.decide(1,1,options(app,'已有同题',[{id:11}])),status(409));
  assert.equal(app.studentAssignments(4).some(a=>a.id===one.assignmentId),false);
  const ans1=app.submit(3,one.assignmentId,{round:1,answers:['12+5x=37']});
  assert.equal(confirm(app,ans1.id,1,'12+5x=37',{novel:true}).state,'observed');
  const two=p.decide(1,1,options(app,'复查二',[{id:12}]));
  const ans2=app.submit(3,two.assignmentId,{round:1,answers:['34-4x=6']});
  const stable=confirm(app,ans2.id,1,'34-4x=6',{novel:true}); assert.equal(stable.state,'stable');
  p.saveSummary(1,1,{studentId:3,goal:G,judgmentId:stable.id,text:'只核实本轮表现'}); assert.equal(read(app).summary.text,'只核实本轮表现');
  const n=app.studentAssignments(3).length; assert.equal(p.decide(1,1,options(app,'暂不加练',[],'none')).assignmentId,null);
  assert.equal(app.studentAssignments(3).length,n);
  const counter=p.decide(1,1,options(app,'日常观察',[{prompt:'盒子原有 2 支笔，每袋有 5 支，放入 x 袋后共 17 支，列方程。'}],'routine'));
  const a=app.submit(3,counter.assignmentId,{round:1,answers:['5x=17']});
  assert.equal(confirm(app,a.id,1,'5x=17',{result:'gap',observation:'漏写起始量'}).state,'gap');
  const l=read(app); assert.equal(l.previous.id,stable.id); assert.equal(l.historyEvidence.find(e=>e.submission_id===a.id).original,'5x=17');
  assert.equal(p.decisions(1,1,3,G).find(d=>d.action==='none').judgment_id,stable.id);
  for (const action of ['practice','reduce','distinguish']) {
    assert.ok(p.decide(1,1,options(app,action,[{prompt:`不同安排 ${action}`}],action)).assignmentId);
  }
});

test('平台：两个目标按范围更新，迟到版本不覆盖，旧记录不改写',t=>{
  const {app,starter}=setup(t); const p=app.platform;
  const s=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','增加量为 3x，原有量为 6']});
  const h=confirm(app,s.id,3,'增加量为 3x');
  const g=confirm(app,s.id,1,'2x=26',{result:'gap',observation:'漏写起始量'});
  const old=p.queue(1,1,G).rows[0];
  const st=read(app).standard;
  const v2=p.saveStandard(1,1,{...st,baseVersion:1,criteria:st.criteria+' 明确保留等价表达。'});
  assert.equal(v2.version,2); assert.equal(p.completeJob(old,'ready'),false);
  assert.equal(read(app,H).current.id,h.id); assert.equal(read(app).current,null); assert.equal(read(app).history[0].id,g.id);
  assert.equal(read(app).versions.length,2); assert.equal(read(app).pending,0);
  assert.equal(read(app).evidence.length,0); assert.equal(app.teacherAssignment(1,starter).items[0].criterion_version,1);
  assert.throws(()=>p.confirmEvidence(1,s.id,{position:2,version:1}),status(409));
  assert.equal(confirm(app,s.id,2,'4x=30',{result:'gap',observation:'漏写起始量'}).version,2);
  const d=emit(app,'新作业仅目标 G',[11]); app.submit(3,d,{round:1,answers:['12+5x=37']});
  assert.equal(p.queue(1,1,H).rows[0].has_teacher,1); assert.equal(read(app,H).current.id,h.id); assert.equal(read(app,G,4).pending,0);
});

test('平台：1,000 条分析积压，失败重试和收答回执不相互阻塞',async t=>{
  const {app,starter}=setup(t); const p=app.platform;
  for(let i=0;i<250;i++) {
    const a=emit(app,`批量-${i}`,[1,2,11,12]);
    app.submit(3,a,{round:1,answers:['2x=26','4x=30','12+5x=37','34-4x=6']});
  }
  assert.equal(p.queue(1,1,G).jobs.find(x=>x.state==='queued').count,1000);
  p.processJobs(20,()=>{throw new Error('controlled outage');});
  assert.equal(p.queue(1,1,G).jobs.find(x=>x.state==='failed').count,20);
  const req=await server(t,app,{background:true,prepareJob:()=>false});
  const ans={round:1,answers:['2x=26','','']};
  const r=await req('b',`/student/assignments/${starter}/submissions`,ans); assert.equal(r.status,201);
  const again=await req('b',`/student/assignments/${starter}/submissions`,ans); assert.equal(again.status,200);
  assert.equal((await r.json()).id,(await again.json()).id);
  assert.ok(p.retry(1,1).queued>=20);
  while(p.processJobs(50)) {}
  assert.equal(p.queue(1,1,G).jobs.find(x=>x.state==='ready').count,1002);
  assert.equal(p.queue(1,1,G).rows[0].priority,3);
  assert.equal(read(app).history.length,0);
});

test('作业讲评：完整统计 260 条最新作答，区分状态，保留单题下钻和权限',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'assignment-review-')), path=join(dir,'db.sqlite');
  const {app}=setup(t,path); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db=new DatabaseSync(path);
  try {
    for (let id=10;id<37;id++) {
      db.prepare('INSERT INTO accounts(id,name) VALUES (?,?)').run(id,`虚构学生 ${id}`);
      db.prepare("INSERT INTO memberships(class_id,account_id,role) VALUES (1,?,'student')").run(id);
    }
    for (let id=20;id<26;id++) db.prepare("INSERT INTO item_versions VALUES (?,?,1,?,'',?,1,1)").run(id,`review-${id}`,`测试题 ${id}`,G);
  } finally { db.close(); }
  const students=Array.from({length:27},(_,i)=>10+i);
  const id=app.publish(1,{classId:1,title:'全班讲评测试',studentIds:students,itemVersionIds:[1,2,11,12,20,21,22,23,24,25],allowRevision:true,requestKey:'review'}).id;
  const p=app.platform, route=`/teacher/assignment-review/${id}`;
  const req=await server(t,app);
  for (const [token,code] of [['other',404],['a',403],[undefined,401]]) {
    assert.equal((await req(token,route)).status,code);
    assert.equal((await req(token,`${route}?position=1`)).status,code);
  }
  assert.equal((await (await req('t',route)).json()).submitted,0);
  const answers=['2x=26','4x=30','','不确定','失败用例','等待用例','原答相同','不同答案','不同说明','正确答案'];
  const jobs=(id,position)=>({submission_id:id,position,version:1});
  const ready=(id,position,result,observation)=>p.finishGrading(jobs(id,position),'ready',{mode:'mock',draft:{result,observation,quote:answers[position-1]}});
  const first=app.submit(10,id,{round:1,answers});
  ready(first.id,1,'gap','仅旧轮有误');
  app.openRevision(1,app.teacherAssignment(1,id).recipients.find(r=>r.student_id===10).id,2);
  let edited;
  for (const student of students.slice(0,26)) {
    const sub=app.submit(student,id,{round:student===10?2:1,answers:answers.map((a,i)=>[1,7,8].includes(i)?`${a} ${student}`:a)});
    if (student===10) { edited=sub.id; confirm(app,sub.id,1,answers[0]); }
    ready(sub.id,1,'gap','漏写起始量');
    ready(sub.id,2,'gap','等量关系不完整');
    ready(sub.id,4,'insufficient','无法确认列式');
    p.finishGrading(jobs(sub.id,5),'failed');
    ready(sub.id,7,'gap',`不同描述 ${student}`);
    ready(sub.id,8,'gap',`各异错法 ${student}`);
    ready(sub.id,9,'gap',`其他错法 ${student}`);
    ready(sub.id,10,'met','正确');
  }
  const summary=await (await req('t',route)).json();
  assert.equal(summary.assigned,27); assert.equal(summary.submitted,26);
  assert.deepEqual(summary.totals,{met:27,gap:129,insufficient:26,blank:26,pending:26,failed:26,disabled:0});
  assert.equal(summary.uncertain,26); assert.equal(summary.priority.length,5); assert.equal(summary.mock,true);
  assert.deepEqual(summary.common.map(g=>[g.position,g.basis,g.count,g.samples.length]),[[2,'observation',26,2],[7,'original',26,2],[1,'observation',25,2]]);
  const page1=await (await req('t',`${route}?position=1`)).json();
  assert.equal(page1.rows.length,20); assert.equal(page1.next,20);
  assert.deepEqual([page1.rows[0].submissionId,page1.rows[0].outcome,page1.rows[0].source],[edited,'met','teacher']);
  const page2=await (await req('t',`${route}?position=1&offset=20`)).json();
  assert.equal(page2.rows.length,6); assert.equal(page2.next,null);
  assert.equal(new Set([...page1.rows,...page2.rows].map(r=>r.submissionId)).size,26);
  const detail=await (await req('t',`/teacher/evidence/${edited}?position=1`)).json();
  assert.equal(detail.grading.result,'gap'); assert.equal(detail.history[0].result,'met');
  assert.equal((await req('t',`${route}?position=100`)).status,404);
});

test('平台：AI 三路可控草稿、失败和无密钥降级；Word 接口',async t=>{
  const {app,starter}=setup(t); const p=app.platform;
  const s=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  let control='mock'; const mock=createDraftGenerator({mode:'mock'});
  const req=await server(t,app,{generate:async(kind,context)=>{
    if(control==='fabricate') return {mode:'mock',draft:{quote:'假引文',observation:'测试'}};
    if(control==='off') return createDraftGenerator()(kind,context);
    if(control==='stale') { const g=read(app).standard; p.saveStandard(1,1,{...g,baseVersion:g.version}); }
    return mock(kind,context);
  }});
  const evidence={kind:'evidence',submissionId:s.id,position:1};
  const answer=await req('t','/teacher/ai/1',evidence); assert.equal(answer.status,201);
  const draft=await answer.json(); assert.equal(draft.mode,'mock'); assert.ok('2x=26'.includes(draft.draft.quote));
  assert.equal(read(app).current,null);
  confirm(app,s.id,1,'2x=26',{result:'gap',observation:'漏写起始量'});
  for (const kind of ['summary','item']) {
    const r=await req('t','/teacher/ai/1',{kind,studentId:3,goal:G,action:'distinguish'});
    assert.equal(r.status,201); assert.ok((await r.json()).draft[kind==='summary'?'text':'prompt']);
  }
  assert.equal(app.studentAssignments(3).length,1);
  control='fabricate';assert.equal((await req('t','/teacher/ai/1',evidence)).status,422);
  control='off'; const off=await req('t','/teacher/ai/1',evidence); assert.ok(off.status>=400 && off.status<600); assert.match((await off.json()).error,/未|关闭|人工/);
  control='stale';assert.equal((await req('t','/teacher/ai/1',evidence)).status,409);
  const word=await req('t','/teacher/docx/1',{title:'学生卷',items:[{prompt:'可编辑题目'}]});
  assert.equal(word.status,200); assert.match(word.headers.get('content-type'),/wordprocessingml/);
  assert.equal(Buffer.from(await word.arrayBuffer()).readUInt32LE(0),0x04034b50);
  assert.equal((await req('other','/teacher/docx/1',{title:'试卷',items:[{prompt:'题'}]})).status,404);
});

test('一键生成作业：预览不发布，版本或学情更新后拒绝，显式发布只发给所选学生', async t => {
  const {app,starter}=setup(t);
  const req=await server(t,app,{generate:createDraftGenerator({mode:'mock'})});
  const generate=async (key)=>{
    const res=await req('t','/teacher/ai/1',{kind:'item',studentId:3,goal:G,action:'practice'});
    assert.equal(res.status,201);
    const {revision,draft,mode}=await res.json(); assert.equal(mode,'mock');
    const l=read(app); assert.deepEqual(revision,[l.standard.version,l.current?.id??null]);
    return {title:'AI 练习',items:[draft],studentId:3,goal:G,action:'practice',reason:'发布预览',
      standardVersion:revision[0],judgmentId:revision[1],allowRevision:false,approved:true,requestKey:key};
  };
  const stale=await generate('stale-version');
  const g=read(app).standard; app.platform.saveStandard(1,1,{...g,baseVersion:g.version});
  assert.equal((await req('t','/teacher/decisions/1',stale)).status,409);
  const staleJudgment=await generate('stale-judgment');
  const submission=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  confirm(app,submission.id,1,'2x=26',{result:'gap',observation:'漏写起始量'});
  assert.equal((await req('t','/teacher/decisions/1',staleJudgment)).status,409);
  const before=read(app), payload=await generate('fresh');
  const word=await req('t','/teacher/docx/1',{title:payload.title,items:payload.items}); assert.equal(word.status,200);
  assert.equal(app.studentAssignments(3).length,1);
  const first=await req('t','/teacher/decisions/1',payload); assert.equal(first.status,201);
  const published=await first.json();
  const replay=await (await req('t','/teacher/decisions/1',payload)).json();
  assert.equal(replay.replay,true); assert.equal(replay.assignmentId,published.assignmentId);
  assert.equal(app.studentAssignments(3).filter(row=>row.id===published.assignmentId).length,1);
  assert.ok(!app.studentAssignments(4).some(row=>row.id===published.assignmentId));
  assert.deepEqual(read(app),before);
});

async function waitGrade(req,id,state) {
  for (let i=0;i<100;i++) {
    const response=await req('a',`/student/grading/${id}`);
    assert.ok(response.ok);
    const result=await response.json();
    if (result.grading?.state===state) return result.grading;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.fail(`初批 ${id} 未到达 ${state}`);
}

test('自动初批：慢模型不阻塞回执，重放不重批，空白跳过，订正单独批改', {timeout:8000}, async t=>{
  const {app,starter}=setup(t);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const calls=[];
  const mock=createDraftGenerator({mode:'mock'});
  const req=await server(t,app,{background:true,generate:async (kind,context)=>{
    calls.push([kind,context]); await gate; return mock(kind,context);
  }});
  t.after(release);
  const path=`/student/assignments/${starter}/submissions`;
  const post={round:1,answers:['2x=26','6+4x=30','　']};
  const first=await req('a',path,post); assert.equal(first.status,201);
  const x=await first.json(); assert.equal(x.grading.state,'pending');
  assert.equal((await req('b',`/student/grading/${x.id}`)).status,404);
  assert.equal((await req('t',`/student/grading/${x.id}`)).status,403);
  const again=await req('a',path,post); assert.equal(again.status,200); assert.equal((await again.json()).id,x.id);
  release();
  const whole=await waitGrade(req,x.id,'ready');
  assert.equal(whole.mock,true); assert.equal(whole.result,'gap'); assert.equal(whole.source,'automatic');
  assert.deepEqual(calls.map(([kind,{original}])=>[kind,original]),[['grading','2x=26'],['grading','6+4x=30']]);
  assert.deepEqual(Object.keys(calls[0][1]).sort(),['criteria','original','prompt']);
  const p=app.platform;
  const firstDetail=p.evidenceDetail(1,x.id,1);
  assert.equal(firstDetail.grading.result,'gap'); assert.equal(firstDetail.grading.quote,'2x=26'); assert.equal(firstDetail.latest,null);
  assert.equal(p.evidenceDetail(1,x.id,2).grading.result,'met'); assert.equal(p.evidenceDetail(1,x.id,3).grading.state,'blank');
  const detected=read(app);
  assert.equal(detected.current.state,'gap'); assert.equal(detected.current.source,'automatic');
  assert.ok(detected.evidence.every(e=>e.condition==='unknown'&&e.novel===0));
  assert.equal(read(app,H).current.state,'insufficient');
  assert.deepEqual(app.studentAssignments(3)[0].feedback,[]);
  app.openRevision(1,app.teacherAssignment(1,starter).recipients[0].id,2);
  const revision=await (await req('a',path,{round:2,answers:['8+2x=26','','']})).json();
  await waitGrade(req,revision.id,'ready');
  assert.equal(calls.length,3); assert.equal(p.evidenceDetail(1,revision.id,1).grading.result,'met');
  assert.equal(p.evidenceDetail(1,x.id,1).answer.original,'2x=26');
  p.saveStandard(1,1,{...firstDetail.standard,baseVersion:firstDetail.standard.version});
  assert.equal(p.evidenceDetail(1,x.id,1).grading,null);
});

test('自动初批：重启续跑，超时和非原答引文降级，教师可重试，关闭 AI 仍可修改', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'class-grade-'));
  let app=createClassroom(join(dir,'db.sqlite'),{platform:true,minQuestions:1});
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  app.demoSeed(); const starter=app.platform.seed().id;
  const first=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  app.close(); app=createClassroom(join(dir,'db.sqlite'),{platform:true});
  let mode='bad'; const mock=createDraftGenerator({mode:'mock'}), off=createDraftGenerator({mode:'off'});
  const req=await server(t,app,{background:true,generate:(kind,data)=>{
    if (mode==='bad') {
      if (data.original==='2x=26') throw Object.assign(new Error('timeout'),{status:504});
      return {mode:'mock',draft:{result:'met',quote:'伪造引文',observation:'不应保存'}};
    }
    return (mode==='off'?off:mock)(kind,data);
  }});
  await waitGrade(req,first.id,'failed');
  assert.equal(app.platform.evidenceDetail(1,first.id,2).grading.quote,null);
  assert.equal((await req('other','/teacher/retry/1',{})).status,404);
  mode='mock';
  assert.equal((await (await req('t','/teacher/retry/1',{})).json()).gradingQueued,2);
  await waitGrade(req,first.id,'ready');
  mode='off';
  app.openRevision(1,app.teacherAssignment(1,starter).recipients[0].id,2);
  const next=app.submit(3,starter,{round:2,answers:['8+2x=26','','']});
  const unavailable=await waitGrade(req,next.id,'disabled');
  assert.equal(unavailable.result,null); assert.equal(read(app).current.state,'insufficient');
  assert.ok(confirm(app,next.id,1,'8+2x=26'));
});

test('本机模拟：旧答按当前判据补批一次，不覆盖教师修改', async t=>{
  const {app,starter}=setup(t);
  // Simulate a submission predating the automatic grading table.
  const enqueue=app.platform.enqueueGrading;
  app.platform.enqueueGrading=()=>{};
  const {id}=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  app.platform.enqueueGrading=enqueue;
  const p=app.platform;
  const old=p.evidenceDetail(1,id,1).standard;
  p.saveStandard(1,1,{...old,baseVersion:old.version});
  confirm(app,id,1,'2x=26',{result:'gap'});
  assert.equal(p.gradeStatus(id).state,'disabled');
  const before=read(app);
  assert.equal(p.backfillMockGrading(),3);
  assert.equal(p.backfillMockGrading(),0);
  const req=await server(t,app,{background:true,generate:createDraftGenerator({mode:'mock'})});
  await waitGrade(req,id,'ready');
  assert.match(p.evidenceDetail(1,id,1).grading.observation,/里程费.*8 元起步费.*8\+2x=26/);
  assert.equal(p.evidenceDetail(1,id,3).grading.state,'blank');
  const after=read(app); assert.equal(after.current.state,before.current.state);
  assert.ok(after.history.some(h=>h.id===before.current.id));
  assert.ok(after.historyEvidence.some(e=>e.source==='mock'&&e.position===1));
  assert.equal(p.assignmentJudgment(id).items[0].source,'teacher');
  assert.equal(p.backfillMockGrading(),0);
});

test('单题、作业和学习判断均可直接修改，迟到的 AI 不覆盖，重启可追溯', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'class-overrides-')), path=join(dir,'db.sqlite');
  let app=createClassroom(path,{platform:true,minQuestions:1});
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  app.demoSeed(); const starter=app.platform.seed().id;
  const {id}=app.submit(3,starter,{round:1,answers:['2x=26','6+4x=30','']});
  const p=app.platform, req=await server(t,app);
  const one={position:1,version:1,condition:'unknown',result:'insufficient',quote:'2x=26',novel:false,observation:'教师按课堂记录修改。'};
  const whole={result:'met',summary:'教师的整份作业判断。',previousId:null};
  assert.equal((await req('other',`/teacher/assignment-judgments/${id}`,whole)).status,404);
  assert.equal((await req('t',`/teacher/evidence/${id}`,one)).status,201);
  assert.equal((await req('t',`/teacher/evidence/${id}`,one)).status,409);
  const goal={studentId:3,goal:G,version:1,state:'met',summary:'教师的学习判断。',previousId:read(app).current.id};
  assert.equal((await req('a','/teacher/learning/1',goal)).status,403);
  assert.equal((await req('t','/teacher/learning/1',goal)).status,201);
  assert.equal((await req('t','/teacher/learning/1',goal)).status,409);
  assert.equal((await req('t',`/teacher/assignment-judgments/${id}`,whole)).status,201);
  assert.equal((await req('t',`/teacher/assignment-judgments/${id}`,whole)).status,409);
  const mock=createDraftGenerator({mode:'mock'});
  for (const job of p.gradingTasks()) p.finishGrading(job,'ready',await mock('grading',{prompt:job.prompt,original:job.original,criteria:job.criteria}));
  const detail=p.evidenceDetail(1,id,1);
  assert.equal(detail.latest.result,'insufficient'); assert.equal(detail.grading.result,'gap');
  assert.equal(p.assignmentJudgment(id).automatic.result,'gap');
  assert.equal(p.assignmentJudgment(id).source,'teacher');
  assert.equal(read(app).current.source,'teacher'); assert.equal(read(app).current.summary,goal.summary);
  assert.ok(read(app).history.some(j=>j.source==='automatic'));
  const student=await (await req('a',`/student/grading/${id}`)).json();
  assert.equal(student.judgment.summary,whole.summary); assert.equal(student.judgment.history,undefined);
  app.close(); app=createClassroom(path,{platform:true});
  assert.equal(read(app).current.summary,goal.summary);
  assert.equal(app.teacherAssignment(1,starter).recipients[0].submissions[0].judgment.summary,whole.summary);
  assert.equal(app.platform.evidenceDetail(1,id,1).answer.original,'2x=26');
});

test('按单元生成练习和全选试卷：覆盖超过十个单元、逐题保留判据、显式发布',async t=>{
  const {app}=setup(t);
  const base=read(app).standard;
  const addUnit=(i,baseVersion=0)=>app.platform.saveStandard(1,1,{...base,goal:`unit-target-${i}`,unit:`测试单元 ${i}`,title:`测试目标 ${i}`,baseVersion});
  for (let i=1;i<=11;i++) addUnit(i);
  const calls=[];
  const req=await server(t,app,{generate:async (kind,context)=>{
    assert.equal(kind,'item'); calls.push(context);
    return {mode:'mock',draft:{prompt:`${context.unit}：测试题`,hint:context.action==='assessment'?'':'练习提示'}};
  }});
  const supported=app.platform.platform(1,1).goals;
  const units=[...new Set(supported.map(row=>JSON.stringify([row.grade,row.unit])))];
  assert.equal(units.length,12);
  const scope={studentId:3,units,allUnits:true};
  const draft=(body=scope,token='t')=>req(token,'/teacher/paper-drafts/1',body);
  assert.equal((await draft(scope,'other')).status,404);
  assert.equal((await draft({...scope,studentId:5})).status,404);
  assert.equal((await draft({...scope,units:units.slice(1)})).status,409);
  assert.equal((await draft({...scope,units:[units[0],units[0]],allUnits:false})).status,400);
  for (const n of [1,2]) {
    const response=await draft({...scope,units:units.slice(0,n),allUnits:false});
    assert.equal(response.status,201);
    const {items}=await response.json(); assert.equal(items.length,n); assert.ok(items.every(i=>i.hint));
  }
  const response=await draft(); assert.equal(response.status,201);
  const {items,mode}=await response.json(); assert.equal(mode,'mock'); assert.equal(items.length,12);
  assert.ok(items.every(i=>!i.hint)); assert.equal(calls.filter(c=>c.action==='assessment').length,12);
  const title='单元综合考核试卷';
  const word=await req('t','/teacher/docx/1',{title,items:items.map((i,n)=>({...i,unit:JSON.parse(units[n])[1]}))});
  assert.equal(word.status,200); assert.match(Buffer.from(await word.arrayBuffer()).toString('utf8'),/测试单元 11/);
  assert.equal(app.studentAssignments(3).some(x=>x.title===title),false);
  const publish=(items,patch={})=>req('t','/teacher/papers/1',{...scope,title,items,requestKey:'multi-unit',approved:true,...patch});
  assert.equal((await publish(items.slice(1))).status,400);
  addUnit(11,1);
  assert.equal((await publish(items)).status,409);
  assert.equal(app.studentAssignments(3).some(x=>x.title===title),false);
  const latest=(await (await draft()).json()).items;
  const paper=await publish(latest); assert.equal(paper.status,201);
  const {assignmentId}=await paper.json();
  const replay=await publish(latest); assert.equal(replay.status,200); assert.equal((await replay.json()).assignmentId,assignmentId);
  const saved=app.teacherAssignment(1,assignmentId);
  assert.deepEqual(saved.items.map(x=>[x.goal,x.criterion_version]),latest.map(x=>[x.goal,x.standardVersion]));
  assert.equal(saved.items.find(x=>x.goal==='unit-target-11').criterion_version,2);
  assert.deepEqual(saved.recipients.map(x=>x.student_id),[3]);
  const receipt=await req('a',`/student/assignments/${assignmentId}/submissions`,{round:1,answers:latest.map(()=> '我的作答')});
  assert.equal(receipt.status,201);
  const {id}=await receipt.json();
  const positions=[];
  const mock=createDraftGenerator({mode:'mock'});
  for (let batch=app.platform.gradingTasks();batch.length;batch=app.platform.gradingTasks()) {
    for (const job of batch) {
      if (job.submission_id===id) positions.push(job.position);
      app.platform.finishGrading(job,'ready',await mock('grading',{prompt:job.prompt,original:job.original,criteria:job.criteria}));
    }
  }
  assert.deepEqual(positions,Array.from({length:12},(_,i)=>i+1));
  assert.equal(app.platform.studentGrading(3,id).grading.state,'ready');
  assert.deepEqual(app.platform.gradingTasks(),[]);
});

test('明确出题方式：选定目标、原题归属与变式、独立选择综合试卷',async t=>{
  const {app,starter}=setup(t);
  const {id}=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  confirm(app,id,1,'2x=26',{condition:'unknown',result:'gap',observation:'漏列固定费用'});
  const calls=[];
  const mock=createDraftGenerator({mode:'mock'});
  let copy=false;
  const req=await server(t,app,{generate:async (kind,context)=>{
    calls.push(context);
    return copy?{mode:'mock',draft:{prompt:context.reference.prompt,hint:''}}:mock(kind,context);
  }});
  const draft=(body,token='t')=>req(token,'/teacher/paper-drafts/1',body);
  const publish=(scope,items,key)=>req('t','/teacher/papers/1',{...scope,title:key,items,requestKey:key,approved:true});
  const g=read(app).standard, units=[JSON.stringify([g.grade,g.unit])];
  const target={studentId:3,units,allUnits:true,mode:'target',goals:[H]};
  assert.equal((await draft({...target,goals:[]})).status,400);
  const practice=await draft(target); assert.equal(practice.status,201);
  const plan=await practice.json();
  assert.deepEqual(plan.items.map(i=>i.goal),[H]);
  assert.equal(calls.at(-1).action,'practice'); assert.ok(plan.items[0].hint);
  assert.equal(plan.focus[0].title,read(app,H).standard.title);
  const exam=await draft({...target,mode:'assessment',allUnits:false}); assert.equal(exam.status,201);
  assert.deepEqual((await exam.json()).items.map(i=>[i.goal,i.hint,i.judgmentId]),[[G,'',null]]);
  assert.equal(calls.at(-1).summary,'');
  const similar={studentId:3,submissionId:id,position:1,mode:'similar'};
  assert.equal((await draft({...similar,studentId:4})).status,404);
  assert.equal((await draft(similar,'other')).status,404);
  copy=true; assert.equal((await draft(similar)).status,502); copy=false;
  const response=await draft(similar); assert.equal(response.status,201);
  const variant=await response.json();
  const basis=calls.at(-1);
  assert.equal(basis.summary,'漏列固定费用'); assert.equal(basis.action,'similar');
  assert.notEqual(variant.items[0].prompt,basis.reference.prompt);
  assert.equal(variant.focus[0].reference.position,1);
  assert.equal((await publish(similar,[{...variant.items[0],prompt:basis.reference.prompt}],'copy')).status,400);
  assert.equal((await publish(similar,[{...variant.items[0],basisKey:'stale'}],'stale')).status,409);
  assert.equal(app.studentAssignments(3).some(x=>x.title==='同类练习'),false);
  const published=await publish(similar,variant.items,'同类练习'); assert.equal(published.status,201);
  const saved=app.teacherAssignment(1,(await published.json()).assignmentId);
  assert.deepEqual(saved.recipients.map(r=>r.student_id),[3]);
  assert.equal(saved.items[0].goal,G);
});

test('强化学习：覆盖多个单元，仅使用所选学生和单元的原题',async t=>{
  const {app,starter}=setup(t);
  const {id:first}=app.submit(3,starter,{round:1,answers:['2x=26','4x=30','']});
  const standard=read(app).standard, extraGoal='ratio-reinforcement';
  app.platform.saveStandard(1,1,{...standard,goal:extraGoal,unit:'比例',title:'理解比例关系',baseVersion:0});
  const eq=JSON.stringify([standard.grade,standard.unit]), ratio=JSON.stringify([standard.grade,'比例']);
  const target={studentId:3,units:[ratio],allUnits:false,mode:'target',goals:[extraGoal]};
  const seedBasis=app.platform.paperContext(1,1,target)[0];
  const {assignmentId}=app.platform.publishPaper(1,1,{...target,title:'比例原题',requestKey:'ratio-seed',approved:true,
    items:[{goal:extraGoal,prompt:'3 支笔 6 元，5 支多少钱？',hint:'',standardVersion:seedBasis.revision[0],judgmentId:seedBasis.revision[1]}]});
  const {id:second}=app.submit(3,assignmentId,{round:1,answers:['10 元']});
  const req=await server(t,app,{generate:async (_,c)=>({mode:'mock',draft:{prompt:`${c.unit}变式 ${c.variant}`,hint:''}})});
  const scope={studentId:3,units:[eq,ratio],allUnits:false}, rows=b=>req('t','/teacher/reinforcement-rows/1',b);
  assert.deepEqual((await (await rows(scope)).json()).rows.map(r=>r.submission_id),[second,first,first,first]);
  assert.deepEqual((await (await rows({...scope,units:[ratio]})).json()).rows.map(r=>r.submission_id),[second]);
  assert.equal((await req('a','/teacher/reinforcement-rows/1',scope)).status,403);
  const references=[{submissionId:first,position:1},{submissionId:second,position:1}];
  const config={...scope,mode:'reinforcement',references}, draft=b=>req('t','/teacher/paper-drafts/1',b);
  assert.equal((await draft({...config,references:[]})).status,400);
  assert.equal((await draft({...config,units:[eq]})).status,400);
  assert.equal((await draft({...config,studentId:4})).status,404);
  assert.equal((await (await draft({...config,references:references.slice(0,1)})).json()).items.length,1);
  const preview=await draft(config); assert.equal(preview.status,201);
  const {items,focus}=await preview.json();
  assert.deepEqual(focus.map(f=>f.unit),[standard.unit,'比例']);
  assert.deepEqual(items.map(i=>i.goal),[G,extraGoal]);
  const payload={...config,items,title:'跨单元强化',requestKey:'reinforcement-multi',approved:true};
  assert.equal((await req('t','/teacher/papers/1',{...payload,items:[...items].reverse()})).status,409);
  const published=await req('t','/teacher/papers/1',payload); assert.equal(published.status,201);
  const saved=app.teacherAssignment(1,(await published.json()).assignmentId);
  assert.deepEqual(saved.recipients.map(r=>r.student_id),[3]);
  assert.deepEqual(saved.items.map(i=>i.goal),[G,extraGoal]);
});
