import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createClassroom} from '../src/classroom.mjs';
import {createPlatformServer} from '../src/platform-main.mjs';
import {createDraftGenerator} from '../src/classroom-drafts.mjs';
import {matchesPaperType, planPaper} from '../src/classroom-paper-config.mjs';
import {seedFullDemo} from '../src/platform-demo-data.mjs';

const levels=(easy,medium,hard)=>({easy,medium,hard});
const types={choice:levels(2,2,0),fill:levels(2,1,1),response:levels(1,2,1)};

test('出题配额不漏掉任何所选依据，拒绝负数、小数、超限及不足的题数',()=>{
  const basis=Array.from({length:10},(_,i)=>({goal:`g${i}`}));
  const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
  const plan=planPaper(basis,'assessment',{types},8,fail);
  assert.equal(plan.length,12);
  assert.deepEqual([...new Set(plan.map(i=>i.goal))],basis.map(i=>i.goal));
  for(const config of [{count:9},{count:61},{count:10.5},{count:-1},{count:'12'},null])
    assert.throws(()=>planPaper(basis,'reinforcement',config,8,fail),{status:400});
  assert.throws(()=>planPaper(basis,'target',{count:12,difficulties:levels(6,3,2)},8,fail),{status:400});
  assert.equal(matchesPaperType('题干\nA. 1\nB. 2\nC. 3\nD. 3','choice'),false);
  assert.equal(matchesPaperType('题干（ ）。','fill'),false);
});

test('配置组卷：真实题型、难度配额、发布快照和强化学习原题标注',async t=>{
  const dir=mkdtempSync(join(process.env.PI_SCRATCH_DIR??tmpdir(),'paper-classification-'));
  const path=join(dir,'classroom.sqlite');
  const app=createClassroom(path,{platform:true});
  const [first]=seedFullDemo(app);
  const server=createPlatformServer(app,new Map([['t',1],['s',3]]),{serveUI:false,background:false,generate:createDraftGenerator({mode:'mock'})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));app.close();rmSync(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}/api/v1`;
  const call=(path,body,token='t')=>fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const goal='eq-all-quantities';
  const {grade,unit}=app.platform.learning(1,1,3,goal).standard;
  const scope={studentId:3,units:[JSON.stringify([grade,unit])],allUnits:false};
  const draft=async body=>{
    const response=await call('/teacher/paper-drafts/1',body);
    const data=await response.json();
    assert.equal(response.status,201,data.error);
    return data;
  };
  const target=await draft({...scope,mode:'target',goals:[goal],config:{count:9,difficulties:levels(0,4,5)}});
  assert.deepEqual(target.items.map(i=>i.suggestedDifficulty),Array(4).fill('medium').concat(Array(5).fill('hard')));
  assert.deepEqual(target.items.at(-1).aiClassification,{difficulty:'hard',family:'分段计费'});
  assert.ok(target.items.every(i=>i.questionType==='response'));
  assert.match(target.items[0].prompt,/清洁费/);
  assert.match(target.items[8].prompt,/检验/);
  const submissionId=app.teacherAssignment(1,first).recipients[0].submissions[0].id;
  const practice=await draft({...scope,mode:'reinforcement',references:[{submissionId,position:1},{submissionId,position:2}],config:{count:10}});
  assert.deepEqual(practice.focus.map(f=>f.reference.position),[1,2,1,2,1,2,1,2,1,2]);
  assert.ok(practice.items.every(i=>i.aiClassification.difficulty==='easy' && i.suggestedDifficulty===undefined));
  const assessment={...scope,mode:'assessment',config:{types}};
  const {items}=await draft(assessment);
  assert.deepEqual(items.map(i=>i.questionType),['choice','fill','response'].flatMap(type=>Array(4).fill(type)));
  assert.ok(items.every(i=>!i.hint && matchesPaperType(i.prompt,i.questionType)));
  assert.equal(new Set(items.map(i=>i.prompt)).size,12);
  const payload={...assessment,approved:true,title:'配置综合卷',requestKey:'config',items};
  const patchItem=(index,patch)=>items.map((item,n)=>n===index?{...item,...patch}:item);
  for(const invalidItems of [patchItem(0,{aiClassification:null}),patchItem(0,{aiClassification:{difficulty:'hard',family:''}}),patchItem(0,{difficulty:'hard',family:'  '}),items.map(({aiClassification,...item})=>item)]) {
    assert.equal((await call('/teacher/papers/1',{...payload,items:invalidItems})).status,400);
  }
  const invalid={...payload,items:payload.items.map((i,n)=>n?i:{...i,prompt:'没有选项的题。'})};
  assert.equal((await call('/teacher/papers/1',invalid)).status,400);
  const publish=await call('/teacher/papers/1',payload);
  assert.equal(publish.status,201);
  const {assignmentId}=await publish.json();
  assert.equal((await call('/teacher/papers/1',payload)).status,200);
  const hard=items.findIndex(i=>i.aiClassification.difficulty==='hard');
  const editedItems=patchItem(0,{difficulty:'hard',family:'  两种方案比较  '}).map((item,n)=>n===hard?{...item,difficulty:'medium'}:item);
  const edited=await call('/teacher/papers/1',{...payload,items:editedItems,requestKey:'config-edited',title:'教师修改分类'});
  assert.equal(edited.status,201);
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    const frozen=id=>db.prepare(`SELECT m.difficulty,m.family,c.difficulty AS ai_difficulty,c.family AS ai_family
      FROM assignment_items i JOIN assignment_mastery m USING(assignment_id,position)
      JOIN paper_item_classifications c USING(item_version_id) WHERE i.assignment_id=? ORDER BY i.position`).all(id)
      .map(r=>[r.difficulty,r.family,r.ai_difficulty,r.ai_family]);
    const [original,overrides]=[frozen(assignmentId),frozen((await edited.json()).assignmentId)];
    assert.deepEqual(original,items.map(({aiClassification:{difficulty,family}})=>[difficulty,family,difficulty,family]));
    assert.deepEqual(overrides[0],['hard','两种方案比较','easy','']);
    assert.deepEqual(overrides[hard],['medium','','hard','分段计费']);
  } finally {db.close();}
  const word=await call(`/teacher/original-docx/${assignmentId}`);
  assert.equal(word.status,200);
  const xml=Buffer.from(await word.arrayBuffer()).toString('utf8');
  assert.match(xml,/A\. .*<w:br\/>/);
  assert.match(xml,/______/);
  const paper=app.studentAssignments(3).find(p=>p.title===payload.title);
  assert.deepEqual(paper.items.map(i=>i.prompt),items.map(i=>i.prompt));
  assert.equal((await call(`/student/assignments/${paper.id}/submissions`,{round:1,answers:Array(12).fill('A'),requestKey:'typed-answers'},'s')).status,201);
  const learningPath=`/teacher/learning/1?studentId=3&goal=${goal}`;
  const before=await (await call(learningPath)).json();
  const submitted=before.unjudged.filter(row=>row.assignment_id===assignmentId);
  assert.deepEqual(submitted.map(row=>row.question_type),items.map(item=>item.questionType));
  assert.ok(submitted.every(row=>row.original==='A' && row.result==='insufficient'));
  const firstJob={submission_id:submitted[0].submission_id,position:1,version:submitted[0].criterion_version};
  app.platform.finishGrading(firstJob,'ready',{mode:'mock',draft:{result:'gap',observation:'有误',quote:'A'}});
  app.platform.confirmEvidence(1,firstJob.submission_id,{position:1,version:firstJob.version,result:'met',condition:'unknown',observation:'教师更正',quote:'A',novel:false,previousId:null});
  const after=await (await call(learningPath)).json();
  assert.ok(after.evidence.some(row=>row.assignment_id===assignmentId && row.question_type==='choice' && row.result==='met'));
  assert.ok(after.historyEvidence.some(row=>row.assignment_id===assignmentId && row.question_type==='choice' && row.result==='gap'));
  assert.ok([...after.historyEvidence,...after.unjudged].some(row=>row.submission_id===submissionId && row.question_type===null));
  assert.equal(after.unjudged.filter(row=>row.assignment_id===assignmentId).length,11);
  const {rows}=await (await call('/teacher/reinforcement-rows/1',scope)).json();
  assert.deepEqual(rows.filter(r=>r.title===payload.title).map(r=>[r.questionType,r.difficulty]),items.map(i=>[i.questionType,i.aiClassification.difficulty]));
  assert.ok(rows.some(r=>r.submission_id===submissionId && r.questionType===null && r.difficulty===null));
  assert.equal((await call('/teacher/reinforcement-rows/1',scope,'s')).status,403);
});
