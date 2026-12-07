import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMastery } from '../src/classroom-mastery.mjs';
import { createClassroom } from '../src/classroom.mjs';
import { seedFullDemo, seedMasteryDemo, demoGrade } from '../src/platform-demo-data.mjs';

const day=86400000, time=Date.parse('2026-01-01');
const row=(paper,position,difficulty,extra={})=>({assignment_id:paper,submission_id:paper,position,round:1,title:`作业 ${paper}`,
  submitted_at:new Date(time+(paper-1)*day).toISOString(),item_key:`${paper}-${position}`,prompt:`题目 ${paper}-${position}`,
  difficulty,result:'met',original:'x+1=2',...extra});
const paper=(n,count,difficulty,extra)=>Array.from({length:count},(_,i)=>row(n,i+1,difficulty,extra));
const base=[...paper(1,3,'easy'),...paper(2,5,'medium')];

test('整批期初分、难题考法历史、上限和教师改判回放',()=>{
  const hard=(n,i,family,extra)=>row(n,i,'hard',{family,...extra});
  const rows=[...base,hard(3,1,'甲'),hard(3,2,'甲'),hard(4,1,'乙'),hard(5,1,'丙')];
  const score=(items)=>evaluateMastery(items,time+5*day);
  assert.deepEqual(score(rows).batches.map(b=>b.end),[60,85,91,96,100]);
  assert.deepEqual(score(rows),score([...rows].reverse()));
  assert.equal(score([...base,hard(3,1,'甲'),hard(3,2,'乙')]).score,95);
  const reversed=score([...base,hard(3,1,'甲',{result:'gap',source:'teacher'}),hard(4,2,'甲')]);
  assert.deepEqual(reversed.batches.map(b=>b.end),[60,85,85,90]);
  const capped=score([...paper(1,3,'easy'),...paper(2,4,'medium'),hard(3,1,'甲'),hard(3,2,'甲'),hard(4,1,'甲')]);
  assert.deepEqual(capped.batches.map(b=>b.end),[60,80,85,86]);
  const mixed=score([...paper(1,3,'easy'),row(1,4,'medium'),row(1,5,'easy',{result:'gap'}),row(1,6,'medium',{result:'gap'})]);
  assert.equal(mixed.score,52);
});

test('计分排除历史无标注、重发、订正、空白和未知；间隔与稳定性分开',()=>{
  const rows=[...base,row(3,1,'hard',{family:'甲'}),row(4,1,'hard',{family:'甲',result:'gap',observation:'漏掉固定项'}),
    row(5,1,'hard',{family:'甲',result:'gap',observation:'漏掉固定项'}),row(5,1,'hard',{family:'甲',round:2}),
    row(6,1,null),row(6,2,'easy',{firstIssue:1}),row(6,3,'easy',{original:''}),row(6,4,'easy',{result:'insufficient'})];
  const get=n=>evaluateMastery(rows,time+n*day);
  assert.equal(get(33).score,90);
  assert.equal(get(34).score,89);
  assert.match(get(34).stability.join('\n'),/不同作业反复出现.*漏掉固定项/);
  assert.equal(get(34).corrections.length,1);
  assert.equal(get(94).state,'当前稳定性待复查');
  assert.equal(get(300).score,85);
  assert.equal(evaluateMastery([row(1,1,null)],time).score,null);
  assert.equal(evaluateMastery(paper(1,4,'easy'),time).state,'初步判断');
});

test('演示和真实发布路径：快照、判据换版、迟到 AI、重发与访问范围',t=>{
  const app=createClassroom(':memory:',{platform:true});
  t.after(()=>app.close());
  const legacy=seedFullDemo(app);
  const goal='eq-all-quantities', learning=()=>app.platform.learning(1,1,3,goal);
  assert.equal(learning().mastery.score,null);
  const demo=seedMasteryDemo(app);
  assert.deepEqual(seedMasteryDemo(app),demo);
  const finish=(job, result, mode='mock')=>app.platform.finishGrading(job,'ready',{mode,draft:{...result,quote:job.original}});
  let jobs;
  while ((jobs=app.platform.gradingTasks()).length) for (const job of jobs) finish(job,demoGrade(job.prompt,job.original)??{result:'insufficient',observation:'未判断'});
  const {mastery,standard}=learning();
  assert.equal(mastery.state,'综合评价');
  assert.equal(mastery.score,85);
  assert.equal(mastery.batches.length,2);
  assert.match(mastery.stability.join('\n'),/优惠门槛与固定费.*不同作业/);
  assert.equal(app.platform.learning(1,1,4,goal).mastery.score,null);
  assert.throws(()=>app.platform.learning(2,1,3,goal),{status:404});
  const items=app.teacherMaterials(1,1).items.filter(i=>i.goal===goal).filter(i=>i.prompt.includes('社团活动')).map(i=>i.id);
  const publish={classId:1,title:'重复原题',studentIds:[3,4],itemVersionIds:items,allowRevision:false,requestKey:'same',mastery:items.map(()=>({difficulty:'easy'}))};
  const {id}=app.publish(1,publish);
  assert.deepEqual(app.publish(1,publish),{id,replay:true});
  assert.throws(()=>app.publish(1,{...publish,mastery:items.map(()=>({difficulty:'hard',family:'新类别'}))}),{status:409});
  const version=app.platform.saveStandard(1,1,{...standard,baseVersion:standard.version}).version;
  assert.equal(learning().mastery.score,85);
  for (const student of [3,4]) app.submit(student,id,{round:1,answers:items.map(()=> 'x+1=2')});
  while ((jobs=app.platform.gradingTasks()).length) for (const job of jobs) {
    assert.equal(job.version,standard.version);
    finish(job,{result:'met',observation:'自动判断'});
  }
  assert.equal(learning().mastery.batches.length,2);
  assert.equal(app.platform.learning(1,1,4,goal).mastery.score,60);
  const sub=app.teacherAssignment(1,demo[0]).recipients[0].submissions[0];
  app.platform.confirmEvidence(1,sub.id,{position:1,version,previousId:null,condition:'unknown',novel:false,
    result:'gap',observation:'教师改判',quote:sub.answers[0].original});
  const changed=learning();
  assert.deepEqual(changed.mastery.batches.map(b=>b.end),[60,80]);
  assert.equal(changed.mastery.batches[0].items[0].source,'teacher');
  assert.equal(app.teacherAssignment(1,demo[0]).recipients[0].submissions[0].judgment.items[0].automatic.result,'met');
  assert.equal(app.teacherAssignment(1,legacy[0]).items.length,8);
});
