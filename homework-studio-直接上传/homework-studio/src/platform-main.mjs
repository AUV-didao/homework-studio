import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ClassroomError, createClassroom } from './classroom.mjs';
import { createClassroomServer } from './classroom-main.mjs';
import { buildStudentDocx, createDraftGenerator } from './classroom-drafts.mjs';
import { seedFullDemo, seedMasteryDemo } from './platform-demo-data.mjs';
import { seedReviewDemo } from './platform-review-demo.mjs';
import { matchesPaperType } from './classroom-paper-config.mjs';
import { masteryMetadata } from './classroom-mastery.mjs';

const student = q => Number(q.get('studentId'));
const goal = q => q.get('goal');
const guarded = async fn => {
  try { return await fn(); }
  catch (error) {
    if (error instanceof ClassroomError) throw error;
    if ([400,409,422,429,502,503,504].includes(error?.status)) throw new ClassroomError(error.status,error.message);
    throw error;
  }
};

export function createPlatformServer(app, credentials, {generate=createDraftGenerator(),serveUI=true,background=true,prepareJob,demoAccounts}={}) {
  const p=app.platform;
  const route=(method,name,handler)=>[method,new RegExp(`^/teacher/${name}/([1-9]\\d*)$`),'teacher',(_,a,k,b,q)=>handler(a,k,b,q)];
  const extraRoutes=[
    ['GET', /^\/student\/grading\/([1-9]\d*)$/, 'student', (_,a,s)=>p.studentGrading(a,s)],
    route('GET','platform',(a,k)=>p.platform(a,k)),
    route('GET','goals',(a,k)=>p.teachingStandards(a,k)),
    route('POST','standards',(a,k,b)=>p.saveStandard(a,k,b)),
    route('GET','queue',(a,k,b,q)=>p.queue(a,k,goal(q),q.has('studentId')?student(q):null)),
    route('GET','assignment-review',(a,k,b,q)=>p.assignmentReview(a,k,q.has('position')?Number(q.get('position')):null,Number(q.get('offset')??0))),
    route('POST','reinforcement-rows',(a,k,b)=>({rows:p.reinforcementRows(a,k,b)})),
    route('GET','learning',(a,k,b,q)=>p.learning(a,k,student(q),goal(q))),
    route('POST','learning',(a,k,b)=>p.saveLearningJudgment(a,k,b)),
    route('POST','assignment-judgments',(a,k,b)=>p.saveAssignmentJudgment(a,k,b)),
    route('GET','evidence',(a,k,b,q)=>p.evidenceDetail(a,k,Number(q.get('position')))),
    route('POST','evidence',(a,k,b)=>p.confirmEvidence(a,k,b)),
    route('POST','feedback',(a,k,b)=>p.feedback(a,k,b)),
    route('POST','summaries',(a,k,b)=>p.saveSummary(a,k,b)),
    route('POST','retry',(a,k)=>p.retry(a,k)),
    route('GET','decisions',(a,k,b,q)=>p.decisions(a,k,student(q),goal(q))),
    route('POST','decisions',(a,k,b)=>p.decide(a,k,b)),
    route('POST','docx',(a,k,b)=>guarded(()=>{p.teacherAccess(a,k);return buildStudentDocx(b,{multiUnit:true});})),
    route('GET','original-docx',(a,k)=>guarded(()=>buildStudentDocx(app.teacherAssignment(a,k),{multiUnit:true}))),
    route('POST','papers',(a,k,b)=>p.publishPaper(a,k,b)),
    route('POST','paper-drafts',(a,k,b)=>guarded(async()=>{
      const contexts=p.paperContext(a,k,b);
      const classify=b.config!==undefined;
      const items=[];
      let mode;
      // Bound provider concurrency without truncating coverage.
      for (let start=0;start<contexts.length;start+=3) {
        const drafts=await Promise.all(contexts.slice(start,start+3).map(t=>generate('item',classify?{...t,classify}:t)));
        for (const [index,result] of drafts.entries()) {
          const t=contexts[start+index];
          const prompt=result?.draft?.prompt?.trim(), hint=result?.draft?.hint?.trim();
          if (!prompt || prompt.length>1200 || hint==null || hint.length>400 || (t.action==='assessment' && hint) ||
              !matchesPaperType(prompt,t.questionType)) throw new ClassroomError(502,'题目不符合题型或发布要求，请重新生成。');
          if (t.reference && prompt.normalize('NFKC').replace(/\s/g,'')===t.reference.prompt.normalize('NFKC').replace(/\s/g,'')) throw new ClassroomError(502,'同类题不能照抄原题，请重新生成。');
          mode=result.mode;
          const [classification]=classify ? masteryMetadata([result.draft],1)??[] : [];
          if (classify && !classification) throw new ClassroomError(502,'AI 未给出有效的难度或考法类别，请重新生成。');
          items.push({goal:t.goal,prompt,hint,standardVersion:t.revision[0],judgmentId:t.revision[1],
            ...(t.questionType?{questionType:t.questionType}:{}),...(t.difficulty?{suggestedDifficulty:t.difficulty}:{}),
            ...(classification?{aiClassification:classification}:{}),...(t.basisKey?{basisKey:t.basisKey}:{})});
        }
      }
      if (new Set(items.map(i=>i.prompt.normalize('NFKC').replace(/\s/g,''))).size!==items.length) throw new ClassroomError(502,'生成的题目重复，请重新生成。');
      if (JSON.stringify(p.paperContext(a,k,b))!==JSON.stringify(contexts)) throw new ClassroomError(409,'单元、判据或学情已更新，请重新生成。');
      return {mode,items,focus:contexts.map(t=>({title:t.title,unit:t.unit,grade:t.grade,
        ...(t.reference?{reference:{title:t.reference.title,position:t.reference.position,round:t.reference.round}}:{})}))};
    })),
    route('POST','ai',(a,k,b)=>guarded(async()=>{
      const context=p.aiContext(a,k,b);
      const result=await generate(b.kind,context);
      if (b.kind==='evidence' && (!result?.draft?.quote?.trim() || !context.original.includes(result.draft.quote))) {
        throw new ClassroomError(422,'AI 引用不是原答片段，请手动核对。');
      }
      // Ignore an asynchronous draft if the selected evidence, standard, or source has changed.
      if (JSON.stringify(p.aiContext(a,k,b))!==JSON.stringify(context)) throw new ClassroomError(409,'分析依据已变化，请刷新后再生成。');
      return b.kind==='item' ? {...result, revision:context.revision} : result;
    })),
  ];
  const assets=new Map();
  if (serveUI) for (const [url,file,type] of [
    ['/','classroom.html','text/html'],['/classroom.js','classroom.js','text/javascript'],['/classroom.css','classroom.css','text/css'],
  ]) assets.set(url,{type:type+'; charset=utf-8',content:readFileSync(new URL(`../public/${file}`,import.meta.url))});
  const server=createClassroomServer(app,credentials,{extraRoutes,assets,demoAccounts});
  if (background) {
    const inFlight=new Set();
    let closed=false;
    async function grade(job,key) {
      try {
        if (!job.original.trim()) {
          if (!closed) p.finishGrading(job,'blank');
          return;
        }
        const {prompt,original,criteria}=job;
        const output=await generate('grading',{prompt,original,criteria});
        const d=output?.draft;
        if (!['mock','deepseek'].includes(output?.mode) || !['met','gap','insufficient'].includes(d?.result) ||
          typeof d.quote!=='string' || !d.quote.trim() || d.quote.length>200 || !original.includes(d.quote) ||
          typeof d.observation!=='string' || !d.observation.trim() || d.observation.length>500) throw new Error('Invalid draft');
        if (!closed) p.finishGrading(job,'ready',output);
      } catch(error) {
        if (!closed) p.finishGrading(job,error.status===503?'disabled':'failed');
      } finally { inFlight.delete(key); }
    }
    const tick=setInterval(()=>{
      try {
        p.processJobs(20,prepareJob);
        if (inFlight.size>=4) return;
        for (const job of p.gradingTasks()) {
          const key=`${job.submission_id}:${job.position}`;
          if (inFlight.has(key)) continue;
          inFlight.add(key);
          void grade(job,key).catch(error=>console.error('[platform grading]',error.code||error.name));
          if (inFlight.size>=4) break;
        }
      } catch(error) { console.error('[platform queue]',error.code||error.name); }
    },60);
    tick.unref(); server.once('close',()=>{closed=true;clearInterval(tick);});
  }
  return server;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length!==3 || process.argv[2]!=='--demo') {
    console.error('仅支持本机虚构数据：node src/platform-main.mjs --demo'); process.exit(1);
  }
  const port=Number(process.env.PLATFORM_PORT??8095);
  if (!Number.isInteger(port)||port<0||port>65535) throw new Error('PLATFORM_PORT 无效。');
  const mode=process.env.PLATFORM_AI_MODE??'mock';
  if (!['off','mock','deepseek'].includes(mode)) throw new Error('PLATFORM_AI_MODE 仅支持 off、mock、deepseek。');
  const generate=createDraftGenerator({mode,apiKey:process.env.DEEPSEEK_API_KEY,model:process.env.PLATFORM_AI_MODEL??'deepseek-chat'});
  const fullDemo=process.env.PLATFORM_DEMO_DATA!=='starter' && mode==='mock';
  const filename=fullDemo?'platform-full-demo.sqlite':'platform-demo.sqlite';
  const path=process.env.PLATFORM_DEMO_DB_PATH??fileURLToPath(new URL(`../data/${filename}`,import.meta.url));
  const app=createClassroom(path,{platform:true});
  if (fullDemo) { seedFullDemo(app); seedMasteryDemo(app); seedReviewDemo(app); }
  else { app.demoSeed(); app.platform.seed({includeStarter:false}); }
  // Only enroll historical submissions when the demo runs locally without a provider.
  if (mode==='mock') app.platform.backfillMockGrading();
  const credentials=new Map([1,2,3,4,5].map(id=>[randomBytes(24).toString('base64url'),id]));
  const demoAccounts=new Map([...credentials].map(([token,id])=>[id,token]));
  const server=createPlatformServer(app,credentials,{generate,demoAccounts});
  server.listen(port,'127.0.0.1',()=>{
    console.log(`作业证据工作台（仅虚构数据）：http://127.0.0.1:${server.address().port}/`);
    console.log(`AI 配置：${mode}。在登录页点击演示账号即可进入。`);
  });
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close(()=>{app.close();process.exit(0);}));
}
