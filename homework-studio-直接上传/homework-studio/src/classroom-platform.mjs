import { randomUUID } from 'node:crypto';
import { classroomStandardDrafts, classroomUnitKnowledge } from './classroom-standard-references.mjs';
import { evaluateMastery, masteryMetadata, masteryPromptKey } from './classroom-mastery.mjs';
import { planPaper, matchesPaperType } from './classroom-paper-config.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS paper_item_types (
 item_version_id INTEGER PRIMARY KEY REFERENCES item_versions,
 question_type TEXT NOT NULL CHECK(question_type IN ('choice','fill','response'))
) STRICT;
CREATE TABLE IF NOT EXISTS paper_item_classifications (
 item_version_id INTEGER PRIMARY KEY REFERENCES item_versions,
 difficulty TEXT NOT NULL CHECK(difficulty IN ('easy','medium','hard')),
 family TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS teaching_standards (
 class_id INTEGER NOT NULL REFERENCES classes, goal TEXT NOT NULL, version INTEGER NOT NULL,
 grade TEXT NOT NULL, unit TEXT NOT NULL, title TEXT NOT NULL, criteria TEXT NOT NULL, national TEXT NOT NULL,
 local TEXT NOT NULL, scope TEXT NOT NULL, teacher_id INTEGER NOT NULL REFERENCES accounts, created_at TEXT NOT NULL,
 PRIMARY KEY(class_id,goal,version)
) STRICT;
CREATE TABLE IF NOT EXISTS analysis_jobs (
 submission_id INTEGER NOT NULL, position INTEGER NOT NULL, class_id INTEGER NOT NULL,
 student_id INTEGER NOT NULL, goal TEXT NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL,
 PRIMARY KEY(submission_id,position,version), FOREIGN KEY(submission_id,position) REFERENCES answers,
 FOREIGN KEY(class_id,goal,version) REFERENCES teaching_standards
) STRICT;
CREATE INDEX IF NOT EXISTS analysis_scope ON analysis_jobs(class_id,goal,student_id,version,state);
CREATE TABLE IF NOT EXISTS analysis_previews (
 submission_id INTEGER NOT NULL, position INTEGER NOT NULL, version INTEGER NOT NULL, signature TEXT NOT NULL,
 PRIMARY KEY(submission_id,position,version), FOREIGN KEY(submission_id,position,version) REFERENCES analysis_jobs
) STRICT;
CREATE INDEX IF NOT EXISTS analysis_work ON analysis_jobs(state);
CREATE INDEX IF NOT EXISTS assignments_class ON assignments(class_id);
CREATE TABLE IF NOT EXISTS evidence_records (
 id INTEGER PRIMARY KEY, submission_id INTEGER NOT NULL, position INTEGER NOT NULL, class_id INTEGER NOT NULL,
 student_id INTEGER NOT NULL, goal TEXT NOT NULL, version INTEGER NOT NULL, teacher_id INTEGER NOT NULL REFERENCES accounts,
 condition TEXT NOT NULL, result TEXT NOT NULL, observation TEXT NOT NULL, quote TEXT NOT NULL,
 novel INTEGER NOT NULL, created_at TEXT NOT NULL, previous_id INTEGER REFERENCES evidence_records,
 FOREIGN KEY(submission_id,position,version) REFERENCES analysis_jobs
) STRICT;
CREATE INDEX IF NOT EXISTS evidence_scope ON evidence_records(class_id,student_id,goal,version,id);
CREATE INDEX IF NOT EXISTS evidence_answer ON evidence_records(submission_id,position,version,id);
CREATE INDEX IF NOT EXISTS evidence_previous ON evidence_records(previous_id);
CREATE TABLE IF NOT EXISTS learning_history (
 id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL, student_id INTEGER NOT NULL, goal TEXT NOT NULL, version INTEGER NOT NULL,
 state TEXT NOT NULL, summary TEXT NOT NULL, reason TEXT NOT NULL, refs TEXT NOT NULL, created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS learning_scope ON learning_history(class_id,student_id,goal,id);
CREATE TABLE IF NOT EXISTS learning_summaries (
 id INTEGER PRIMARY KEY, judgment_id INTEGER NOT NULL REFERENCES learning_history, teacher_id INTEGER NOT NULL REFERENCES accounts,
 text TEXT NOT NULL, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS recipient_feedback (
 id INTEGER PRIMARY KEY, recipient_id INTEGER NOT NULL REFERENCES recipients, teacher_id INTEGER NOT NULL REFERENCES accounts,
 text TEXT NOT NULL, created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS feedback_recipient ON recipient_feedback(recipient_id,id);
CREATE TABLE IF NOT EXISTS class_items (item_id INTEGER PRIMARY KEY REFERENCES item_versions,class_id INTEGER NOT NULL REFERENCES classes) STRICT;
CREATE TABLE IF NOT EXISTS practice_decisions (
 id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL, student_id INTEGER NOT NULL, goal TEXT NOT NULL,
 version INTEGER NOT NULL, judgment_id INTEGER REFERENCES learning_history, assignment_id INTEGER REFERENCES assignments,
 teacher_id INTEGER NOT NULL REFERENCES accounts, action TEXT NOT NULL, reason TEXT NOT NULL,
 request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(teacher_id,request_key)
) STRICT;
CREATE TABLE IF NOT EXISTS automatic_grades (
 submission_id INTEGER NOT NULL, position INTEGER NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL,
 mode TEXT, result TEXT, observation TEXT, quote TEXT, PRIMARY KEY(submission_id,position),
 FOREIGN KEY(submission_id,position,version) REFERENCES analysis_jobs
) STRICT;
CREATE INDEX IF NOT EXISTS grade_queue ON automatic_grades(state,submission_id,position);
CREATE TABLE IF NOT EXISTS assignment_judgments (
 id INTEGER PRIMARY KEY, submission_id INTEGER NOT NULL REFERENCES submissions, teacher_id INTEGER NOT NULL REFERENCES accounts,
 result TEXT NOT NULL, summary TEXT NOT NULL, previous_id INTEGER REFERENCES assignment_judgments, created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS assignment_judgment_scope ON assignment_judgments(submission_id,id);
CREATE INDEX IF NOT EXISTS decision_scope ON practice_decisions(class_id,student_id,goal,id);
`;

export function platformStore({db,get,all,run,tx,member,recipient,fail,missing,conflict,now,digest,minQuestions,publish,submit,openRevision}) {
  const text = (v,n,optional=false) => typeof v === 'string' && v.length <= n && (optional || v.trim().length > 0);
  const key = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v);
  const id = v => Number.isSafeInteger(v) && v > 0;
  const requireId = v => { if (!id(v)) fail(400,'请选择有效的记录。'); return v; };
  const add = (sql,...args) => Number(run(sql,...args).lastInsertRowid);
  const teach = (actor,c) => member(actor,requireId(c),'teacher');
  const scope = (actor,c,s) => { teach(actor,c); member(requireId(s),c,'student'); };
  const results=['met','gap','insufficient'];
  const standard = (c,g) => get('SELECT * FROM teaching_standards WHERE class_id=? AND goal=? ORDER BY version DESC LIMIT 1',c,g);
  const needStandard = (c,g) => { if (!key(g)) fail(400,'请选择学习目标。'); return standard(c,g) ?? missing(); };
  const courses = c => all(`SELECT * FROM teaching_standards t WHERE class_id=? AND version=(SELECT MAX(version) FROM teaching_standards WHERE class_id=t.class_id AND goal=t.goal) ORDER BY grade,unit,goal`,c);
  const unitKey = row => JSON.stringify([row.grade,row.unit]);
  const promptKey = text => text.normalize('NFKC').replace(/\s/g,'');
  const samePrompt = (a,b) => promptKey(a)===promptKey(b);
  function unitStandards(actor,c,b) {
    scope(actor,c,b.studentId);
    const units=new Map();
    for (const row of courses(c)) if (!units.has(unitKey(row))) units.set(unitKey(row),row);
    if (!Array.isArray(b.units) || !b.units.length || new Set(b.units).size!==b.units.length ||
        typeof b.allUnits!=='boolean' || b.units.some(u=>typeof u!=='string')) fail(400,'请选择有效的单元。');
    if (b.units.some(u=>!units.has(u)) || (b.allUnits && b.units.length!==units.size)) conflict('单元范围已更新，请刷新后重新选择。');
    return b.units.map(u=>units.get(u));
  }
  function reinforcementRows(actor,c,b) {
    const units=new Set(unitStandards(actor,c,b).map(unitKey));
    const standards=new Map(courses(c).filter(t=>units.has(unitKey(t))).map(t=>[t.goal,t]));
    return all(`${answerSQL} WHERE r.class_id=? AND r.student_id=? ORDER BY s.id DESC,a.position`,c,b.studentId).flatMap(a=>{
      const t=standards.get(a.goal);
      if (!t) return [];
      const manual=latest(a.submission_id,a.position,t.version);
      const grading=manual ? null : evidenceGrading(a,t);
      return [{submission_id:a.submission_id,position:a.position,title:a.title,prompt:a.prompt,round:a.round,goal:a.goal,
        difficulty:a.difficulty,questionType:a.question_type,
        state:manual?'ready':grading?.state??(a.original.trim()?'disabled':'blank'), result:manual?.result??grading?.result??null}];
    });
  }
  function paperContext(actor,c,b,{singleBasis=false}={}) {
    const mode=b.mode??(b.allUnits?'assessment':'legacy');
    if (mode==='reinforcement') {
      const units=new Set(unitStandards(actor,c,b).map(unitKey));
      if (!Array.isArray(b.references) || !b.references.length || b.references.length>30 || b.references.some(r=>!r || !id(r.submissionId) || !id(r.position)) ||
          new Set(b.references.map(r=>`${r.submissionId}:${r.position}`)).size!==b.references.length) fail(400,'请选择 1 至 30 道不同的原题。');
      const basis=b.references.map(({submissionId,position})=>{
        const [t]=paperContext(actor,c,{studentId:b.studentId,mode:'similar',submissionId,position},{singleBasis:true});
        if (!units.has(unitKey(t))) fail(400,'请选择所选单元内的原题。');
        return t;
      });
      return planPaper(basis,mode,b.config,minQuestions,fail);
    }
    let targets, reference;
    if (mode==='similar') {
      scope(actor,c,b.studentId);
      const {answer:a,standard:t,latest:manual,grading}=evidenceDetail(actor,b.submissionId,b.position);
      if (a.class_id!==c || a.student_id!==b.studentId) fail(404,'未找到这位学生的作答。');
      targets=[t];
      const observed=manual??(grading?.state==='ready'?grading:null);
      reference={prompt:a.prompt, observation:observed?.result==='gap'?observed.observation:'', title:a.title, position:a.position, round:a.round};
    } else if (mode==='target') {
      const units=new Set(unitStandards(actor,c,b).map(unitKey));
      if (!Array.isArray(b.goals) || !b.goals.length || new Set(b.goals).size!==b.goals.length) fail(400,'请至少选择一个观察目标。');
      targets=b.goals.map(g=>needStandard(c,g));
      if (targets.some(t=>!units.has(unitKey(t)))) fail(400,'请选择当前单元内的观察目标。');
    } else if (['assessment','legacy'].includes(mode)) targets=unitStandards(actor,c,b);
    else fail(400,'请选择出题方式。');
    const basis=targets.map(t=>{
      const judgment=mode==='assessment'?null:current(c,b.studentId,t.goal,t.version);
      const summary=mode==='similar'?reference.observation:(judgment?.summary??'').slice(0,1500);
      return {goal:t.goal,grade:t.grade,unit:t.unit,title:t.title,criteria:t.criteria,
        action:mode==='assessment'?'assessment':mode==='similar'?'similar':'practice',summary,
        ...(reference?{reference,basisKey:digest([b.submissionId,b.position,reference])}:{}),
        revision:[t.version,judgment?.id??null]};
    });
    return singleBasis ? basis : planPaper(basis,mode,b.config,minQuestions,fail);
  }
  const answerSQL = `SELECT a.*,s.round,s.submitted_at,r.student_id,r.class_id,r.id recipient_id,q.title,
    i.goal,i.prompt,i.hint,i.criterion_version,v.item_key,m.difficulty,pt.question_type FROM answers a JOIN submissions s ON s.id=a.submission_id
    JOIN recipients r ON r.id=s.recipient_id JOIN assignments q ON q.id=r.assignment_id
    JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position JOIN item_versions v ON v.id=i.item_version_id
    LEFT JOIN assignment_mastery m ON m.assignment_id=i.assignment_id AND m.position=i.position
    LEFT JOIN paper_item_types pt ON pt.item_version_id=i.item_version_id`;
  const answer = (actor,s,p) => {
    const row = get(`${answerSQL} WHERE a.submission_id=? AND a.position=?`,requireId(s),requireId(p));
    if (!row) missing(); teach(actor,row.class_id); return row;
  };
  const latest = (s,p,v) => get('SELECT * FROM evidence_records WHERE submission_id=? AND position=? AND version=? ORDER BY id DESC LIMIT 1',s,p,v);
  const latestEvidence = (c,s,g,v) => all(`SELECT e.*,a.original,sub.round,sub.submitted_at,a.assignment_id,i.prompt,i.hint,item.item_key,q.title,ac.name teacher_name,pt.question_type
    FROM evidence_records e JOIN answers a ON a.submission_id=e.submission_id AND a.position=e.position
    JOIN submissions sub ON sub.id=e.submission_id JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
    JOIN item_versions item ON item.id=i.item_version_id JOIN assignments q ON q.id=a.assignment_id JOIN accounts ac ON ac.id=e.teacher_id
    LEFT JOIN paper_item_types pt ON pt.item_version_id=i.item_version_id
    WHERE e.class_id=? AND e.student_id=? AND e.goal=? AND e.version=?
    AND NOT EXISTS (SELECT 1 FROM evidence_records next WHERE next.previous_id=e.id)
    ORDER BY sub.submitted_at,sub.id,e.position`,c,s,g,v);
  const normalized = row => row ? {...row,refs:JSON.parse(row.refs)} : null;
  const current = (c,s,g,v) => normalized(get(`SELECT * FROM learning_history WHERE class_id=? AND student_id=? AND goal=? AND version=? ORDER BY (source='teacher') DESC,id DESC LIMIT 1`,c,s,g,v));
  const pendingCount = (c,s,g,v) => get(`SELECT COUNT(*) n FROM automatic_grades ag JOIN analysis_jobs j USING(submission_id,position,version)
    WHERE j.class_id=? AND j.student_id=? AND j.goal=? AND j.version=? AND ag.state='queued'`,c,s,g,v).n;
  const automaticEvidence = (c,s,g,v,includeOverridden=false) => all(`SELECT ag.submission_id,ag.position,ag.version,r.class_id,r.student_id,i.goal,
    a.original,sub.round,sub.submitted_at,a.assignment_id,i.prompt,i.hint,item.item_key,q.title,ag.mode,ag.state,ag.quote,ag.observation,ag.result,pt.question_type
    FROM automatic_grades ag JOIN answers a USING(submission_id,position) JOIN submissions sub ON sub.id=a.submission_id
    JOIN recipients r ON r.id=sub.recipient_id JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
    JOIN item_versions item ON item.id=i.item_version_id JOIN assignments q ON q.id=a.assignment_id
    LEFT JOIN paper_item_types pt ON pt.item_version_id=i.item_version_id
    WHERE r.class_id=? AND r.student_id=? AND i.goal=? AND (? IS NULL OR ag.version=?) AND ag.state IN ('ready','blank')
    AND (? OR NOT EXISTS(SELECT 1 FROM evidence_records e WHERE e.submission_id=ag.submission_id AND e.position=ag.position AND e.version=ag.version))
    ORDER BY sub.id,ag.position`,c,s,g,v,v,Number(includeOverridden)).map(({mode,state,...e})=>({...e,
      id:`ai-${e.submission_id}-${e.position}-${e.version}`,source:mode??'system',teacher_id:null,condition:'unknown',novel:0,
      quote:e.quote??'',observation:e.observation??'本题未作答。',result:e.result??'insufficient',created_at:e.submitted_at,previous_id:null}));
  const effectiveEvidence = (c,s,g,v) => [...latestEvidence(c,s,g,v),...automaticEvidence(c,s,g,v)]
    .sort((a,b)=>a.submission_id-b.submission_id||a.position-b.position);
  function recompute(c,s,g,v,reason) {
    const evidence = effectiveEvidence(c,s,g,v);
    const useful = evidence.filter(e => e.result !== 'insufficient' && e.condition !== 'unknown');
    const adverse = e => (e.condition === 'independent' && e.result === 'gap') || (e.condition === 'supported' && e.result === 'met');
    const anchor = useful.findLastIndex(adverse);
    const positives = useful.slice(anchor+1).filter(e => e.condition === 'independent' && e.result === 'met');
    const newItems = positives.filter(e => e.novel && e.round === 1 && !e.hint);
    // Two distinct assignments AND distinct reviewed item families must both be present.
    const stable = newItems.some(a => newItems.some(b => a.assignment_id !== b.assignment_id && a.item_key !== b.item_key));
    const gaps = useful.filter(e => e.condition === 'independent' && e.result === 'gap');
    const repeatedGap = gaps.some(a => gaps.some(b => a.assignment_id !== b.assignment_id && a.item_key !== b.item_key && a.observation === b.observation));
    const supported = useful.some(e => e.condition === 'supported' && e.result === 'met');
    const counts = `（独立做到 ${useful.filter(e=>e.condition==='independent'&&e.result==='met').length} 条；独立未做到 ${gaps.length} 条；提示后做到 ${useful.filter(e=>e.condition==='supported'&&e.result==='met').length} 条。）`;
    let state = 'insufficient';
    let summary = '现有作答不足以判断是否能独立做到。';
    if (stable) { state = 'stable'; summary = '本轮复查达标：在不同作业的两道无提示新题中独立做到；不代表整个单元都掌握。'; }
    else if (positives.length) { state = 'observed'; summary = '已有本次独立做到的表现，尚不能判定本轮稳定达标。'; }
    else if (gaps.length) { state = 'gap'; summary = repeatedGap ? '不同作业中反复出现相同问题；只能确认表现，不能据此断定原因。' : '独立作答中观察到未做到的表现；还不能据此断定原因。'; }
    else if (supported) { state = 'supported'; summary = '在提示下做到，不能算独立做到。'; }
    if (gaps.length && supported && state === 'gap') summary += ' 另有提示后做到的记录，不能计为独立做到。';
    const recent=evidence.filter(e=>e.submission_id===evidence.at(-1)?.submission_id);
    const missingInRound=recent.length ? get(`SELECT COUNT(*) n FROM answers a JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      WHERE a.submission_id=? AND i.goal=?`,recent[0].submission_id,g).n>recent.length : false;
    const fromAnswers=recent.some(e=>e.source || e.condition==='unknown') &&
      (!useful.length || recent[0].submission_id>useful.at(-1).submission_id);
    if (fromAnswers) {
      state=recent.some(e=>e.result==='gap')?'gap':!missingInRound&&recent.every(e=>e.result==='met')?'met':'insufficient';
      const label=state==='gap'?'观察到未达到判据的作答。':state==='met'?'已有符合判据的作答表现。':'现有作答不足以判断是否达到判据。';
      summary=`${label}仅依据本次作答，不代表能独立做到或已掌握整个单元。`;
    } else if (useful.length) summary += counts;
    const refs = JSON.stringify(evidence.map(e=>e.id));
    const last=normalized(get(`SELECT * FROM learning_history WHERE class_id=? AND student_id=? AND goal=? AND version=? AND source<>'teacher' ORDER BY id DESC LIMIT 1`,c,s,g,v));
    if (!last || last.state!==state || last.summary!==summary || JSON.stringify(last.refs)!==refs) {
      add(`INSERT INTO learning_history(class_id,student_id,goal,version,state,summary,reason,refs,created_at,source) VALUES (?,?,?,?,?,?,?,?,?,'automatic')`,c,s,g,v,state,summary,reason,refs,now());
    }
    return current(c,s,g,v);
  }
  function enqueueClass(c,g,v) {
    run(`INSERT OR IGNORE INTO analysis_jobs
      SELECT a.submission_id,a.position,r.class_id,r.student_id,i.goal,?,'queued'
      FROM assignments q JOIN assignment_items i ON i.assignment_id=q.id JOIN answers a ON a.assignment_id=q.id AND a.position=i.position
      JOIN submissions s ON s.id=a.submission_id JOIN recipients r ON r.id=s.recipient_id WHERE q.class_id=? AND i.goal=?`,v,c,g);
  }
  function enqueueSubmission(s,c,student) {
    run(`INSERT OR IGNORE INTO analysis_jobs SELECT a.submission_id,a.position,?,?,i.goal,
      COALESCE((SELECT i.criterion_version FROM assignment_mastery m WHERE m.assignment_id=i.assignment_id AND m.position=i.position),
        (SELECT MAX(version) FROM teaching_standards WHERE class_id=? AND goal=i.goal)),'queued'
      FROM answers a JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      WHERE a.submission_id=? AND EXISTS(SELECT 1 FROM teaching_standards WHERE class_id=? AND goal=i.goal)`,c,student,c,s,c);
  }
  function enqueueGrading(s) {
    run(`INSERT OR IGNORE INTO automatic_grades(submission_id,position,version,state)
      SELECT j.submission_id,j.position,j.version,CASE WHEN trim(a.original,char(9,10,13,32))='' THEN 'blank' ELSE 'queued' END
      FROM analysis_jobs j JOIN answers a USING(submission_id,position)
      JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      LEFT JOIN assignment_mastery m ON m.assignment_id=i.assignment_id AND m.position=i.position
      WHERE j.submission_id=? AND (m.difficulty IS NULL OR j.version=i.criterion_version)`,s);
    for (const j of all(`SELECT DISTINCT j.class_id,j.student_id,j.goal,j.version FROM analysis_jobs j JOIN automatic_grades ag USING(submission_id,position,version)
      WHERE j.submission_id=? AND ag.state='blank' AND NOT EXISTS(SELECT 1 FROM automatic_grades other JOIN analysis_jobs oj USING(submission_id,position,version)
        WHERE oj.submission_id=j.submission_id AND oj.goal=j.goal AND other.state='queued')`,s))
      recompute(j.class_id,j.student_id,j.goal,j.version,'本轮对应题目未作答');
  }
  function backfillMockGrading() {
    return run(`INSERT OR IGNORE INTO automatic_grades(submission_id,position,version,state)
      SELECT j.submission_id,j.position,j.version,'queued'
      FROM analysis_jobs j JOIN answers a USING(submission_id,position)
      JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      LEFT JOIN assignment_mastery m ON m.assignment_id=i.assignment_id AND m.position=i.position
      WHERE j.version=CASE WHEN m.difficulty IS NOT NULL THEN i.criterion_version ELSE
        (SELECT MAX(t.version) FROM teaching_standards t WHERE t.class_id=j.class_id AND t.goal=j.goal) END`).changes;
  }
  function gradingTasks() {
    return all(`SELECT g.submission_id,g.position,g.version,a.original,i.prompt,t.criteria
      FROM automatic_grades g JOIN analysis_jobs j USING(submission_id,position,version)
      JOIN teaching_standards t ON t.class_id=j.class_id AND t.goal=j.goal AND t.version=j.version
      JOIN answers a USING(submission_id,position) JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      WHERE g.state='queued' ORDER BY g.submission_id,g.position LIMIT 8`);
  }
  function finishGrading(job,state,output=null) {
    const draft=output?.draft;
    tx(()=>{
      const changed=run(`UPDATE automatic_grades SET state=?,mode=?,result=?,observation=?,quote=?
        WHERE submission_id=? AND position=? AND version=? AND state='queued'`,state,output?.mode??null,draft?.result??null,
        draft?.observation??null,draft?.quote??null,job.submission_id,job.position,job.version).changes;
      if (!changed) return;
      const j=get('SELECT * FROM analysis_jobs WHERE submission_id=? AND position=? AND version=?',job.submission_id,job.position,job.version);
      if (standard(j.class_id,j.goal)?.version!==j.version) return;
      const states=all(`SELECT ag.state FROM automatic_grades ag JOIN analysis_jobs j USING(submission_id,position,version)
        WHERE j.submission_id=? AND j.goal=? AND j.version=?`,j.submission_id,j.goal,j.version);
      if (!states.some(r=>r.state==='queued') && states.some(r=>r.state==='ready'||r.state==='blank'))
        recompute(j.class_id,j.student_id,j.goal,j.version,'系统依据作答更新学习判断');
    });
  }
  function assignmentJudgment(s) {
    const rows=all(`SELECT a.position,a.original,ag.state,ag.mode,ag.result,ag.observation,e.id teacher_override,e.result teacher_result,e.observation teacher_observation
      FROM answers a LEFT JOIN automatic_grades ag USING(submission_id,position)
      LEFT JOIN evidence_records e ON e.id=(SELECT id FROM evidence_records WHERE submission_id=a.submission_id AND position=a.position ORDER BY version DESC,id DESC LIMIT 1)
      WHERE a.submission_id=? ORDER BY a.position`,s);
    if (!rows.length) return null;
    const items=rows.map(r=>({position:r.position,source:r.teacher_override?'teacher':r.mode??'system',
      state:r.teacher_override?'ready':r.state==='queued'?'pending':r.state??(r.original.trim()?'disabled':'blank'),
      result:r.teacher_override?r.teacher_result:r.result,observation:r.teacher_override?r.teacher_observation:r.observation,
      ...(r.teacher_override && r.state ? {automatic:{state:r.state==='queued'?'pending':r.state,source:r.mode,
        result:r.result,observation:r.observation}} : {})}));
    const overrides=all('SELECT * FROM assignment_judgments WHERE submission_id=? ORDER BY id DESC',s);
    const override=overrides[0];
    const has=state=>items.some(r=>r.state===state);
    const aggregate = values => {
      const has=state=>values.some(r=>r.state===state);
      const state=has('pending')?'pending':has('failed')?'failed':has('disabled')?'disabled':has('ready')?'ready':'blank';
      const gap=values.filter(r=>r.result==='gap').length,met=values.filter(r=>r.result==='met').length;
      const result=state==='pending'?null:gap?'gap':met===values.length?'met':['ready','blank'].includes(state)?'insufficient':null;
      return {state,result,summary:result===null?null:`${values.length} 题中，${met} 题符合判据，${gap} 题有误，${values.length-met-gap} 题未能判断。`};
    };
    const automatic=aggregate(rows.map(r=>({state:r.state==='queued'?'pending':r.state??(r.original.trim()?'disabled':'blank'),result:r.result})));
    const effective=aggregate(items);
    return {...(override?{state:'ready',result:override.result,summary:override.summary}:effective),source:override?'teacher':'automatic',
      overrideId:override?.id??null,mock:!override&&items.some(r=>r.source==='mock'),items,history:overrides,
      automatic:{...automatic,mock:rows.some(r=>r.mode==='mock')}};
  }
  function saveAssignmentJudgment(actor,s,b) {
    const r=get('SELECT r.class_id FROM submissions s JOIN recipients r ON r.id=s.recipient_id WHERE s.id=?',s);
    if (!r) missing(); teach(actor,r.class_id);
    if (!results.includes(b.result)||!text(b.summary,2000)) fail(400,'请选择判断并填写说明。');
    return tx(()=>{
      const old=assignmentJudgment(s).overrideId;
      if ((b.previousId??null)!==old) conflict('整份作业的判断已更新，请刷新重试。');
      add('INSERT INTO assignment_judgments(submission_id,teacher_id,result,summary,previous_id,created_at) VALUES (?,?,?,?,?,?)',s,actor,b.result,b.summary,old,now());
      return assignmentJudgment(s);
    });
  }
  function gradeStatus(s) {
    const judgment=assignmentJudgment(s);
    if (!judgment) return null;
    const {state,mock,result,summary,source}=judgment;
    return {state,mock,result,summary,source};
  }
  function studentGrading(actor,s) {
    const row=get('SELECT r.class_id FROM submissions s JOIN recipients r ON r.id=s.recipient_id WHERE s.id=? AND r.student_id=?',s,actor);
    if (!row) missing(); member(actor,row.class_id,'student');
    const grading=gradeStatus(s);
    return {grading,judgment:grading};
  }
  function completeJob(job,state,signature='') {
    if (!['ready','failed'].includes(state)) fail(400,'分析任务状态无效。');
    return tx(() => {
      const active = standard(job.class_id,job.goal)?.version === job.version;
      const changed=run(`UPDATE analysis_jobs SET state=? WHERE submission_id=? AND position=? AND version=? AND state='queued'`,
        active ? state : 'obsolete',job.submission_id,job.position,job.version).changes === 1;
      if (changed && active && state==='ready') run('INSERT OR REPLACE INTO analysis_previews VALUES (?,?,?,?)',job.submission_id,job.position,job.version,signature);
      return changed && active;
    });
  }
  function processJobs(limit=20,prepare=()=>true) {
    const batch = all(`SELECT j.*,a.original FROM analysis_jobs j JOIN answers a USING(submission_id,position)
      WHERE j.state='queued' ORDER BY j.submission_id,j.position LIMIT ?`,Math.min(50,Math.max(1,limit)));
    for (const job of batch) {
      let state = 'ready';
      try { if (!prepare(job)) state = 'failed'; } catch { state = 'failed'; }
      const normalized=job.original.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
      completeJob(job,state,normalized?digest(normalized):'');
    }
    return batch.length;
  }
  const jobCounts = (c,g) => all(`SELECT state,COUNT(*) count FROM analysis_jobs WHERE class_id=? AND (? IS NULL OR goal=?) GROUP BY state`,c,g??null,g??null);
  const publicFeedback = rid => all('SELECT text,created_at FROM recipient_feedback WHERE recipient_id=? ORDER BY id',rid);
  function studentFeedback(actor,assignmentId) {
    const r = get('SELECT * FROM recipients WHERE assignment_id=? AND student_id=?',assignmentId,actor);
    if (!r) missing(); member(actor,r.class_id,'student'); return publicFeedback(r.id);
  }
  function teachingStandards(actor,c) { teach(actor,c); return all('SELECT * FROM teaching_standards WHERE class_id=? ORDER BY grade,unit,goal,version DESC',c); }
  function saveStandard(actor,c,b) {
    teach(actor,c);
    if (!key(b.goal) || !Number.isSafeInteger(b.baseVersion) || b.baseVersion<0 || !text(b.grade,40) || !text(b.unit,100) || !text(b.title,160) ||
      !text(b.criteria,2000) || !text(b.national,400) || !text(b.local,400,true) || !text(b.scope,300)) fail(400,'请填写目标编号、年级、单元、目标、判据、标准出处和适用范围。');
    return tx(() => {
      const previous = standard(c,b.goal);
      if ((previous?.version??0)!==b.baseVersion) conflict('标准已更新，请刷新后重试。');
      const v = b.baseVersion+1;
      run('INSERT INTO teaching_standards VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',c,b.goal,v,b.grade,b.unit,b.title,b.criteria,b.national,b.local,b.scope,actor,now());
      run(`UPDATE analysis_jobs SET state='obsolete' WHERE class_id=? AND goal=? AND version<>? AND state IN ('queued','ready','failed')`,c,b.goal,v);
      enqueueClass(c,b.goal,v);
      return standard(c,b.goal);
    });
  }
  function platform(actor,c) {
    teach(actor,c);
    return {goals:courses(c),unitKnowledge:classroomUnitKnowledge,standardDrafts:classroomStandardDrafts,assignments:all(`SELECT DISTINCT q.id,q.title,r.student_id,r.id recipient_id,i.goal,COALESCE(t.unit,'未归类') unit,
      EXISTS(SELECT 1 FROM submissions WHERE recipient_id=r.id) submitted FROM assignments q JOIN recipients r ON r.assignment_id=q.id
      JOIN assignment_items i ON i.assignment_id=q.id LEFT JOIN teaching_standards t ON t.class_id=q.class_id AND t.goal=i.goal AND t.version=i.criterion_version
      WHERE q.class_id=? ORDER BY q.id DESC,r.student_id`,c),jobs:jobCounts(c)};
  }
  function assignmentReview(actor,id,position=null,offset=0) {
    const paper=get('SELECT id,title,class_id FROM assignments WHERE id=?',id);
    if (!paper) missing();
    teach(actor,paper.class_id);
    if (position!==null) requireId(position);
    if (!Number.isSafeInteger(offset)||offset<0) fail(400,'作答分页无效。');
    const questions=all('SELECT position,prompt FROM assignment_items WHERE assignment_id=? ORDER BY position',id);
    if (position!==null && !questions.some(q=>q.position===position)) missing();
    const rows=all(`WITH recent AS (
        SELECT r.student_id, (SELECT s.id FROM submissions s WHERE s.recipient_id=r.id ORDER BY s.round DESC LIMIT 1) submission_id
        FROM recipients r WHERE r.assignment_id=?
      ) SELECT a.position,a.original,a.submission_id,ac.name,e.id teacher_id,
        e.result teacher_result,e.observation teacher_observation,ag.state,ag.mode,ag.result,ag.observation
      FROM recent r JOIN accounts ac ON ac.id=r.student_id JOIN answers a ON a.submission_id=r.submission_id
      JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      LEFT JOIN automatic_grades ag ON ag.submission_id=a.submission_id AND ag.position=a.position AND ag.version=COALESCE(
        (SELECT MAX(g.version) FROM automatic_grades g WHERE g.submission_id=a.submission_id AND g.position=a.position AND
          g.version=(SELECT MAX(t.version) FROM teaching_standards t WHERE t.class_id=? AND t.goal=i.goal)),i.criterion_version)
      LEFT JOIN evidence_records e ON e.id=(SELECT id FROM evidence_records WHERE submission_id=a.submission_id AND position=a.position ORDER BY version DESC,id DESC LIMIT 1)
      WHERE (? IS NULL OR a.position=?) ORDER BY a.position,r.student_id
      ${position===null?'':'LIMIT 21 OFFSET ?'}`,id,paper.class_id,position,position,...(position===null?[]:[offset]));
    const outcome=r=>!r.original.trim()?'blank':r.teacher_id?r.teacher_result:
      r.state==='ready'?r.result:r.state==='queued'?'pending':r.state==='failed'?'failed':'disabled';
    const sample=r=>({position:r.position,submissionId:r.submission_id,name:r.name,original:r.original,outcome:outcome(r),
      source:r.teacher_id?'teacher':r.mode,observation:r.teacher_id?r.teacher_observation:r.observation});
    if (position!==null) return {rows:rows.slice(0,20).map(sample),next:rows.length>20?offset+20:null};
    const {assigned,submitted}=get(`SELECT COUNT(*) assigned,
      COUNT(*) FILTER (WHERE EXISTS(SELECT 1 FROM submissions WHERE recipient_id=r.id)) submitted FROM recipients r WHERE assignment_id=?`,id);
    const counts=()=>({met:0,gap:0,insufficient:0,blank:0,pending:0,failed:0,disabled:0});
    const totals=counts(), byPosition=new Map(questions.map(q=>[q.position,{...q,counts:counts(),buckets:new Map()}]));
    const priority=[];
    for (const row of rows) {
      const key=outcome(row), q=byPosition.get(row.position);
      totals[key]++; q.counts[key]++;
      if (key==='insufficient' && !row.teacher_id && priority.length<5) priority.push(sample(row));
      if (key!=='gap') continue;
      const note=(row.teacher_id?row.teacher_observation:row.observation)?.trim();
      for (const [basis,value] of [['observation',note],['original',row.original.trim()]]) {
        if (!value) continue;
        const k=JSON.stringify([basis,value]);
        if (!q.buckets.has(k)) q.buckets.set(k,{basis,value,rows:[]});
        q.buckets.get(k).rows.push(row);
      }
    }
    const common=[];
    for (const q of byPosition.values()) {
      const used=new Set();
      for (const group of [...q.buckets.values()].sort((a,b)=>b.rows.length-a.rows.length)) {
        const matches=group.rows.filter(r=>!used.has(r.submission_id));
        if (matches.length<2) continue;
        matches.forEach(r=>used.add(r.submission_id));
        common.push({position:q.position,basis:group.basis,count:matches.length,
          observation:group.basis==='observation'?group.value:null,samples:matches.slice(0,2).map(sample)});
      }
    }
    common.sort((a,b)=>b.count-a.count||a.position-b.position);
    return {assigned,submitted,totals,mock:rows.some(r=>r.mode==='mock'&&!r.teacher_id),priority,
      uncertain:rows.filter(r=>outcome(r)==='insufficient'&&!r.teacher_id).length,common,
      questions:[...byPosition.values()].map(({buckets,...q})=>q)};
  }

  function queue(actor,c,g,studentId=null) {
    teach(actor,c); if (g) needStandard(c,g); if (studentId!==null) scope(actor,c,studentId);
    const rows = all(`WITH recent AS (SELECT h.* FROM learning_history h WHERE h.class_id=? AND h.id=(SELECT MAX(id) FROM learning_history
      WHERE class_id=h.class_id AND student_id=h.student_id AND goal=h.goal AND version=h.version)),
      observed AS (SELECT e.class_id,e.student_id,e.goal,e.version,
        MAX(e.condition='independent' AND e.result='gap') has_gap,MAX(e.condition='independent' AND e.result='met') has_met
        FROM evidence_records e WHERE e.class_id=? AND NOT EXISTS(SELECT 1 FROM evidence_records n WHERE n.previous_id=e.id)
        GROUP BY e.class_id,e.student_id,e.goal,e.version)
      SELECT j.*,ac.name,s.assignment_id,q.title,COALESCE(ag.state,CASE WHEN trim(a.original,char(9,10,13,32))='' THEN 'blank' ELSE 'disabled' END) grade_state,
        CASE WHEN e.id IS NULL THEN ag.result ELSE e.result END result,e.id IS NOT NULL has_teacher,
        CASE WHEN ob.has_gap AND ob.has_met THEN 1 WHEN recent.state IN ('stable','observed','gap') THEN 2
        WHEN pv.signature<>'' AND COUNT(*) OVER(PARTITION BY j.student_id,j.goal,j.version,pv.signature)>1 THEN 3 ELSE 4 END priority
      FROM analysis_jobs j JOIN accounts ac ON ac.id=j.student_id JOIN submissions s ON s.id=j.submission_id
      JOIN assignments q ON q.id=s.assignment_id JOIN answers a ON a.submission_id=j.submission_id AND a.position=j.position
      LEFT JOIN automatic_grades ag ON ag.submission_id=j.submission_id AND ag.position=j.position AND ag.version=j.version
      LEFT JOIN evidence_records e ON e.id=(SELECT id FROM evidence_records WHERE submission_id=j.submission_id AND position=j.position AND version=j.version ORDER BY id DESC LIMIT 1)
      LEFT JOIN recent ON recent.student_id=j.student_id AND recent.goal=j.goal AND recent.version=j.version
      LEFT JOIN observed ob ON ob.student_id=j.student_id AND ob.goal=j.goal AND ob.version=j.version
      LEFT JOIN analysis_previews pv ON pv.submission_id=j.submission_id AND pv.position=j.position AND pv.version=j.version
      WHERE j.class_id=? AND (? IS NULL OR j.goal=?) AND (? IS NULL OR j.student_id=?)
        AND j.version=(SELECT MAX(t.version) FROM teaching_standards t WHERE t.class_id=j.class_id AND t.goal=j.goal)
      ORDER BY priority,j.submission_id DESC,j.position LIMIT 200`,c,c,c,g??null,g??null,studentId,studentId);
    return {jobs:jobCounts(c,g),rows};
  }
  function mastery(c,s,g) {
    const issued = all(`SELECT q.id,i.prompt,v.item_key FROM recipients r JOIN assignments q ON q.id=r.assignment_id
      JOIN assignment_items i ON i.assignment_id=q.id JOIN item_versions v ON v.id=i.item_version_id
      WHERE r.class_id=? AND r.student_id=? AND i.goal=? ORDER BY q.id`,c,s,g);
    const byKey = new Map(), byPrompt = new Map();
    for (const row of issued) {
      const key=masteryPromptKey(row.prompt);
      if (!byKey.has(row.item_key)) byKey.set(row.item_key,row.id);
      if (!byPrompt.has(key)) byPrompt.set(key,row.id);
    }
    const rows = all(`SELECT a.*,s.round,s.submitted_at,q.title,i.prompt,i.criterion_version,v.item_key,m.difficulty,m.family,
      CASE WHEN e.id IS NOT NULL THEN e.result ELSE ag.result END result,
      CASE WHEN e.id IS NOT NULL THEN e.observation ELSE ag.observation END observation,
      CASE WHEN e.id IS NOT NULL THEN 'teacher' ELSE ag.mode END source,e.id teacherRevision,COALESCE(e.version,ag.version) judgmentVersion
      FROM recipients r JOIN assignments q ON q.id=r.assignment_id JOIN submissions s ON s.recipient_id=r.id
      JOIN answers a ON a.submission_id=s.id JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      JOIN assignment_mastery m ON m.assignment_id=i.assignment_id AND m.position=i.position JOIN item_versions v ON v.id=i.item_version_id
      LEFT JOIN automatic_grades ag ON ag.submission_id=a.submission_id AND ag.position=a.position AND ag.version=i.criterion_version AND ag.state='ready'
      LEFT JOIN evidence_records e ON e.id=(SELECT id FROM evidence_records WHERE submission_id=a.submission_id AND position=a.position ORDER BY id DESC LIMIT 1)
      WHERE r.class_id=? AND r.student_id=? AND i.goal=?`,c,s,g);
    for (const row of rows) row.firstIssue=Math.min(byKey.get(row.item_key),byPrompt.get(masteryPromptKey(row.prompt)));
    return evaluateMastery(rows);
  }
  function learning(actor,c,s,g) {
    scope(actor,c,s); const t=needStandard(c,g);
    const h=all('SELECT * FROM learning_history WHERE class_id=? AND student_id=? AND goal=? ORDER BY id DESC',c,s,g).map(normalized);
    const cur=current(c,s,g,t.version);
    const evidence=effectiveEvidence(c,s,g,t.version);
    const historyEvidence=all(`SELECT e.*,a.original,i.prompt,sub.round,sub.submitted_at,a.assignment_id,q.title,pt.question_type FROM evidence_records e JOIN answers a ON a.submission_id=e.submission_id AND a.position=e.position
      JOIN submissions sub ON sub.id=a.submission_id JOIN assignment_items i ON i.assignment_id=a.assignment_id AND i.position=a.position
      JOIN assignments q ON q.id=a.assignment_id LEFT JOIN paper_item_types pt ON pt.item_version_id=i.item_version_id
      WHERE e.class_id=? AND e.student_id=? AND e.goal=? ORDER BY e.id DESC`,c,s,g);
    const summary=cur ? get('SELECT * FROM learning_summaries WHERE judgment_id=? ORDER BY id DESC LIMIT 1',cur.id)??null : null;
    const history=[...historyEvidence,...automaticEvidence(c,s,g,null,true)];
    const judged = new Set(history.map(row=>`${row.submission_id}:${row.position}`));
    const unjudged = all(`${answerSQL} WHERE r.class_id=? AND r.student_id=? AND i.goal=?`,c,s,g)
      .filter(row=>!judged.has(`${row.submission_id}:${row.position}`))
      .map(row=>({...row,id:`unjudged-${row.submission_id}-${row.position}`,source:'system',result:'insufficient',
        observation:row.original.trim()?'本题暂未形成判断。':'本题未作答。'}));
    return {standard:t,mastery:mastery(c,s,g),current:cur,history:h,evidence,historyEvidence:history,unjudged,summary,pending:pendingCount(c,s,g,t.version),
      versions:teachingStandards(actor,c).filter(x=>x.goal===g),
      previous:h.find(x=>x.version!==t.version || x.id!==cur?.id)??null};
  }
  const evidenceGrading = (a,t) => get(`SELECT state,mode,result,observation,quote FROM automatic_grades WHERE submission_id=? AND position=?
    AND (version=? OR version=? AND ?) ORDER BY (version=?) DESC LIMIT 1`,
    a.submission_id,a.position,t.version,a.criterion_version,Number(a.difficulty!=null),t.version)??null;
  function evidenceDetail(actor,s,p) {
    const a=answer(actor,s,p), t=needStandard(a.class_id,a.goal);
    const history=all(`SELECT e.id,e.version,e.result,e.observation,e.created_at,ac.name teacher_name FROM evidence_records e
      JOIN accounts ac ON ac.id=e.teacher_id WHERE e.submission_id=? AND e.position=? ORDER BY e.version DESC,e.id DESC`,s,p);
    const grading=evidenceGrading(a,t);
    const publishedGrading=grading ? null : get(`SELECT state,mode,result,observation,quote FROM automatic_grades
      WHERE submission_id=? AND position=? AND version=?`,s,p,a.criterion_version)??null;
    return {answer:a,standard:t,latest:latest(s,p,t.version)??null,grading,publishedGrading,history};
  }
  function confirmEvidence(actor,s,b) {
    return tx(() => {
      const {answer:a,standard:t,latest:old}=evidenceDetail(actor,s,b.position);
      if (b.version!==t.version || (b.previousId??null)!==(old?.id??null)) conflict('判据或本题判断已更新，请重新打开这道题。');
      if (!['independent','supported','unknown'].includes(b.condition) || !['met','gap','insufficient'].includes(b.result) ||
          !text(b.observation,600) || !text(b.quote,2000,true) || typeof b.novel!=='boolean') fail(400,'请选择作答条件和表现，并填写观察。');
      if (b.quote && !a.original.includes(b.quote)) fail(400,'引用必须和原答逐字一致。');
      if (b.result!=='insufficient' && (!b.quote.trim() || !a.original.trim())) fail(400,'可判断的作答须有原文依据。');
      if (a.hint && b.condition==='independent') fail(400,'题面带提示，不能确认独立做到或独立未做到。');
      if (b.novel && (a.round!==1 || a.hint || b.condition!=='independent')) fail(400,'只有无提示、独立且首次作答才能核实为新题。');
      if (b.novel && get(`SELECT 1 FROM recipients r JOIN assignments q ON q.id=r.assignment_id JOIN assignment_items i ON i.assignment_id=q.id
        JOIN item_versions v ON v.id=i.item_version_id WHERE r.student_id=? AND q.id<? AND v.item_key=?`,a.student_id,a.assignment_id,a.item_key)) fail(400,'该生已收到过同题，不能计为新题。');
      run('INSERT OR IGNORE INTO analysis_jobs VALUES (?,?,?,?,?,?,?)',s,a.position,a.class_id,a.student_id,a.goal,t.version,'queued');
      add('INSERT INTO evidence_records(submission_id,position,class_id,student_id,goal,version,teacher_id,condition,result,observation,quote,novel,created_at,previous_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',s,a.position,a.class_id,a.student_id,a.goal,t.version,actor,b.condition,b.result,b.observation,b.quote,Number(b.novel),now(),old?.id??null);
      run(`UPDATE analysis_jobs SET state='confirmed' WHERE submission_id=? AND position=? AND version=?`,s,a.position,t.version);
      return recompute(a.class_id,a.student_id,a.goal,t.version,'教师修改作答判断');
    });
  }
  function saveLearningJudgment(actor,c,b) {
    scope(actor,c,b.studentId);
    if (!results.includes(b.state)||!text(b.summary,2000)) fail(400,'请选择学习判断并填写说明。');
    return tx(()=>{
      const t=needStandard(c,b.goal), cur=current(c,b.studentId,b.goal,t.version);
      if (b.version!==t.version || (b.previousId??null)!==(cur?.id??null)) conflict('学习判断或判据已更新，请刷新重试。');
      const judgmentId=add(`INSERT INTO learning_history(class_id,student_id,goal,version,state,summary,reason,refs,created_at,source)
        VALUES (?,?,?,?,?,?,'教师修改学习判断',?,?,'teacher')`,c,b.studentId,b.goal,t.version,b.state,b.summary,JSON.stringify(effectiveEvidence(c,b.studentId,b.goal,t.version).map(e=>e.id)),now());
      run('INSERT INTO learning_summaries(judgment_id,teacher_id,text,created_at) VALUES (?,?,?,?)',judgmentId,actor,b.summary,now());
      return current(c,b.studentId,b.goal,t.version);
    });
  }
  function feedback(actor,r,b) {
    const row=recipient(r); teach(actor,row.class_id);
    if (!text(b.text,2000)) fail(400,'请输入反馈内容。');
    return {id:add('INSERT INTO recipient_feedback(recipient_id,teacher_id,text,created_at) VALUES (?,?,?,?)',r,actor,b.text,now())};
  }
  function saveSummary(actor,c,b) {
    scope(actor,c,b.studentId); const t=needStandard(c,b.goal);
    if (!text(b.text,2000)) fail(400,'请输入学情摘要。');
    return tx(() => {
      const cur=current(c,b.studentId,b.goal,t.version);
      if (!cur || cur.id!==b.judgmentId) conflict('学情有变化，请刷新后再保存摘要。');
      return {id:add('INSERT INTO learning_summaries(judgment_id,teacher_id,text,created_at) VALUES (?,?,?,?)',cur.id,actor,b.text,now())};
    });
  }
  function decisions(actor,c,s,g) {
    scope(actor,c,s); needStandard(c,g);
    return all(`SELECT d.*,q.title FROM practice_decisions d LEFT JOIN assignments q ON q.id=d.assignment_id WHERE d.class_id=? AND d.student_id=? AND d.goal=? ORDER BY d.id DESC`,c,s,g);
  }
  function publishPaper(actor,c,b) {
    scope(actor,c,b.studentId);
    if (!text(b.requestKey,80) || !text(b.title,120) || !Array.isArray(b.items) || b.approved!==true) fail(400,'请确认要发布的作业。');
    return tx(()=>{
      const hash=digest([c,b]);
      const old=get('SELECT * FROM practice_decisions WHERE teacher_id=? AND request_key=?',actor,b.requestKey);
      if (old) { if (old.payload_hash!==hash) conflict('这个请求已用于其他安排。'); return {id:old.id,assignmentId:old.assignment_id,replay:true}; }
      if (b.items.length<minQuestions) fail(400,`一份作业至少需要 ${minQuestions} 道题。`);
      const basis=paperContext(actor,c,b);
      if (b.items.length!==basis.length || b.items.some((i,index)=>!i || !text(i.prompt,1200) || !text(i.hint,400,true) ||
          i.questionType!==basis[index].questionType || i.suggestedDifficulty!==basis[index].difficulty ||
          !matchesPaperType(i.prompt,i.questionType) || (basis[index].action==='assessment' && i.hint.trim()) ||
          (basis[index].reference && samePrompt(i.prompt,basis[index].reference.prompt))) ||
          new Set(b.items.map(i=>promptKey(i.prompt))).size!==b.items.length) fail(400,'请检查生成题目，综合试卷不附提示，同类题不能照抄原题。');
      const hasAI = b.items.some(i=>Object.hasOwn(i,'aiClassification'));
      if (b.config!==undefined && !hasAI && b.masteryConfirmed!==true) fail(400,'缺少题目难度判断，请重新生成。');
      const ai = hasAI ? masteryMetadata(b.items.map(i=>i.aiClassification),basis.length) : null;
      if (hasAI && !ai) fail(400,'题目难度或难题考法类别无效，请重新生成。');
      const wantsMastery = hasAI || b.masteryConfirmed === true || b.items.some(i=>i.difficulty != null || i.family != null);
      const final = hasAI ? b.items.map((i,index)=>Object.hasOwn(i,'difficulty') || Object.hasOwn(i,'family') ? i : ai[index]) : b.items;
      const metadata = wantsMastery ? masteryMetadata(final,basis.length) : null;
      if (wantsMastery && ((!hasAI && b.masteryConfirmed!==true) || !metadata)) fail(400,'请检查题目难度；难题需要填写考法类别。');
      const ids=basis.map((t,index)=>{
        const i=b.items[index];
        if (i.goal!==t.goal || i.standardVersion!==t.revision[0] || i.judgmentId!==t.revision[1] || i.basisKey!==t.basisKey) conflict('判据、学情或原题判断已更新，请重新生成作业。');
        const itemKey=get(`SELECT item_key FROM item_versions WHERE prompt=? AND goal=? AND (id NOT IN (SELECT item_id FROM class_items) OR id IN (SELECT item_id FROM class_items WHERE class_id=?)) ORDER BY id LIMIT 1`,i.prompt,t.goal,c)?.item_key??randomUUID();
        const version=get('SELECT COALESCE(MAX(version),0)+1 n FROM item_versions WHERE item_key=?',itemKey).n;
        const itemId=add('INSERT INTO item_versions(item_key,version,prompt,hint,goal,criterion_version,approved) VALUES (?,?,?,?,?,?,1)',itemKey,version,i.prompt,i.hint,t.goal,t.revision[0]);
        run('INSERT INTO class_items VALUES (?,?)',itemId,c);
        if (t.questionType) run('INSERT INTO paper_item_types VALUES (?,?)',itemId,t.questionType);
        if (ai) run('INSERT INTO paper_item_classifications VALUES (?,?,?)',itemId,ai[index].difficulty,ai[index].family);
        return itemId;
      });
      const assignmentId=publish(actor,{classId:c,title:b.title,studentIds:[b.studentId],itemVersionIds:ids,allowRevision:false,requestKey:randomUUID(),mastery:metadata}).id;
      const first=basis[0];
      const decisionId=add(`INSERT INTO practice_decisions(class_id,student_id,goal,version,judgment_id,assignment_id,teacher_id,action,reason,request_key,payload_hash,created_at)
        VALUES (?,?,?,?,?,?,?,'practice','教师核对后发布 AI 生成作业',?,?,?)`,c,b.studentId,first.goal,...first.revision,assignmentId,actor,b.requestKey,hash,now());
      return {id:decisionId,assignmentId,replay:false};
    });
  }
  function decide(actor,c,b) {
    scope(actor,c,b.studentId);
    if (!['routine','practice','reduce','distinguish','recheck','none'].includes(b.action) || !text(b.reason,800) || !text(b.requestKey,80) ||
      !Array.isArray(b.items) || b.items.length>10 || b.approved!==true || typeof b.allowRevision!=='boolean') fail(400,'请填写安排理由、题目并确认。');
    const noWork = ['none','reduce','routine'].includes(b.action) && b.items.length===0;
    if ((b.action==='none' && !noWork) || (!noWork && (!b.items.length || !text(b.title,120)))) fail(400,'不加练不能附题；布置作业须填写标题和题目。');
    return tx(() => {
      const t=needStandard(c,b.goal);
      const hash=digest([c,b]);
      const old=get('SELECT * FROM practice_decisions WHERE teacher_id=? AND request_key=?',actor,b.requestKey);
      if (old) { if (old.payload_hash!==hash) conflict('这个请求已用于其他安排。'); return {id:old.id,assignmentId:old.assignment_id,replay:true}; }
      if (b.standardVersion != null && b.standardVersion!==t.version) conflict('判据已更新，请重新生成作业。');
      if ((current(c,b.studentId,b.goal,t.version)?.id??null)!==(b.judgmentId??null)) conflict('学情有变化，请刷新后再确认安排。');
      let assignmentId=null;
      if (!noWork) {
        const selected=b.items.map(i=> {
          if (!i || typeof i!=='object') fail(400,'请检查题目内容。');
          if (id(i.id)) {
            const item=get(`SELECT v.* FROM item_versions v LEFT JOIN class_items ci ON ci.item_id=v.id WHERE v.id=? AND v.approved=1
              AND (ci.class_id IS NULL OR ci.class_id=?)`,i.id,c);
            if (!item || item.goal!==b.goal) fail(400,'请选择当前目标的已审题目。');
            return {...item,hint:item.hint};
          }
          if (!text(i.prompt,1200) || !text(i.hint??'',400,true)) fail(400,'请检查题面和提示。');
          const prior=get(`SELECT id,item_key FROM item_versions WHERE prompt=? AND goal=? AND (id NOT IN (SELECT item_id FROM class_items) OR id IN (SELECT item_id FROM class_items WHERE class_id=?)) ORDER BY id LIMIT 1`,i.prompt,b.goal,c);
          return {id:null,item_key:prior?.item_key??randomUUID(),prompt:i.prompt,hint:i.hint??'',criterion_version:t.version};
        });
        if (b.action==='recheck') for (const item of selected) {
          if (item.hint) fail(400,'独立复查不能带提示。');
          if (get(`SELECT 1 FROM recipients r JOIN assignment_items i ON i.assignment_id=r.assignment_id JOIN item_versions v ON v.id=i.item_version_id
            WHERE r.student_id=? AND (v.item_key=? OR i.prompt=?)`,b.studentId,item.item_key,item.prompt)) conflict('该生已收到过同题，请换一道新题。');
        }
        if (new Set(selected.map(i=>i.item_key)).size!==selected.length || new Set(selected.map(i=>i.prompt)).size!==selected.length) fail(400,'同一份作业不能重复同题。');
        const ids=selected.map(i=>{
          if (i.id && i.criterion_version===t.version) return i.id;
          const revision=get('SELECT COALESCE(MAX(version),0)+1 n FROM item_versions WHERE item_key=?',i.item_key).n;
          const itemId=add(`INSERT INTO item_versions(item_key,version,prompt,hint,goal,criterion_version,approved) VALUES (?,?,?,?,?,?,1)`,i.item_key,revision,i.prompt,i.hint,b.goal,t.version);
          run('INSERT INTO class_items VALUES (?,?)',itemId,c); return itemId;
        });
        assignmentId=publish(actor,{classId:c,title:b.title,studentIds:[b.studentId],itemVersionIds:ids,allowRevision:b.action==='recheck'?false:b.allowRevision,requestKey:randomUUID()}).id;
      }
      const decisionId=add(`INSERT INTO practice_decisions(class_id,student_id,goal,version,judgment_id,assignment_id,teacher_id,action,reason,request_key,payload_hash,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,c,b.studentId,b.goal,t.version,b.judgmentId??null,assignmentId,actor,b.action,b.reason,b.requestKey,hash,now());
      return {id:decisionId,assignmentId,replay:false};
    });
  }
  function aiContext(actor,c,b) {
    teach(actor,c);
    if (b.kind==='evidence') {
      const detail=evidenceDetail(actor,b.submissionId,b.position);
      if (detail.answer.class_id!==c) missing();
      return {prompt:detail.answer.prompt,original:detail.answer.original,criteria:detail.standard.criteria,revision:[detail.standard.version,detail.latest?.id??null]};
    }
    if (!['summary','item'].includes(b.kind)) fail(400,'未知 AI 草稿类型。');
    const l=learning(actor,c,b.studentId,b.goal);
    const revision=[l.standard.version,l.current?.id??null];
    return b.kind==='summary' ? {title:l.standard.title,criteria:l.standard.criteria,evidence:l.evidence.slice(-20).map(({quote,observation,condition,result})=>({quote,observation,condition,result})),revision}
      : {title:l.standard.title,criteria:l.standard.criteria,action:['routine','practice','reduce','distinguish','recheck'].includes(b.action)?b.action:'practice',summary:l.current?.summary??'依据不足',revision};
  }
  function seed({includeStarter=true}={}) {
    for (const [c,actor] of [[1,1],[2,2]]) for (const draft of classroomStandardDrafts) {
      if (!standard(c,draft.goal)) saveStandard(actor,c,{...draft,baseVersion:0});
    }
    run(`INSERT OR IGNORE INTO item_versions(id,item_key,version,prompt,hint,goal,criterion_version,approved) VALUES
      (11,'books',1,'箱子重 12 千克，每本书重 5 千克，装书后共重 37 千克。设有 x 本书，列方程。','','eq-all-quantities',1,1),
      (12,'rope',1,'原有 34 米绳子，每次剪去 4 米，剪了 x 次后剩 6 米。列方程。','','eq-all-quantities',1,1),
      (13,'express',1,'水箱原有 6 升水，每分钟加 3 升，加了 x 分钟。用自己的话说出增加量、现有总量及两者关系。','','eq-explain-quantities',1,1),
      (14,'trees',1,'校内原有 9 棵树，每组同学补种 3 棵，共有 24 棵。设有 x 组，列方程。','','eq-all-quantities',1,1)`);
    if (includeStarter) {
      const requestKey='platform-starter-v1';
      const prior=get('SELECT assignment_id FROM publication_keys WHERE teacher_id=1 AND request_key=?',requestKey);
      if (prior) return {id:prior.assignment_id,replay:true};
      return publish(1,{classId:1,title:'起步作业（虚构）',studentIds:[3,4],itemVersionIds:[1,2,13],allowRevision:true,requestKey});
    }
  }
  function seedDemoPapers(papers, cohort=null) {
    return tx(() => {
      const prior = papers.map(({actor,key}) => get('SELECT assignment_id FROM publication_keys WHERE teacher_id=? AND request_key=?',actor,key));
      if (prior.every(Boolean)) return prior.map(row=>row.assignment_id);
      if (cohort && prior.some(Boolean)) throw new Error('讲评演示的发布键不完整，未写入新数据。');
      const classForCohort = cohort && add('INSERT INTO classes(name) VALUES (?)',cohort.name);
      const accounts = cohort?.studentNames.map(name=>add('INSERT INTO accounts(name) VALUES (?)',name));
      if (cohort) {
        run("INSERT INTO memberships(class_id,account_id,role) VALUES (?,?,'teacher')",classForCohort,cohort.teacher);
        for (const id of accounts) run("INSERT INTO memberships(class_id,account_id,role) VALUES (?,?,'student')",classForCohort,id);
        for (const draft of classroomStandardDrafts) saveStandard(cohort.teacher,classForCohort,{...draft,baseVersion:0});
      }
      return papers.map(({actor,students,title,key,items,submissions},paperIndex) => {
        if (prior[paperIndex]) return prior[paperIndex].assignment_id;
        const classId = classForCohort ?? actor; // Legacy fixtures pair teacher and class IDs.
        const studentId = id => accounts ? accounts[id] : id;
        const ids = items.map(({prompt,hint,goal}, index) => {
          const itemId = add(`INSERT INTO item_versions(item_key,version,prompt,hint,goal,criterion_version,approved)
            VALUES (?,1,?,?,?,?,1)`,`${key}-${index+1}`,prompt,hint,goal,needStandard(classId,goal).version);
          run('INSERT INTO class_items VALUES (?,?)',itemId,classId);
          return itemId;
        });
        const {id} = publish(actor,{classId,title,studentIds:students.map(studentId),itemVersionIds:ids,allowRevision:true,requestKey:key,
          mastery:items.some(i=>i.difficulty) ? items : null});
        for (const {student,round,answers} of submissions) {
          const account = studentId(student);
          if (round > 1) openRevision(actor,get('SELECT id FROM recipients WHERE assignment_id=? AND student_id=?',id,account).id,round);
          submit(account,id,{round,answers});
        }
        return id;
      });
    });
  }
  tx(() => {
    db.exec(schema);
    if (all('PRAGMA table_info(learning_history)').some(c=>c.name==='source')) return;
    run(`ALTER TABLE learning_history ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy'`);
    run(`UPDATE learning_history AS h SET source='teacher' WHERE EXISTS(SELECT 1 FROM learning_summaries ls WHERE ls.judgment_id=h.id)
      AND h.id=(SELECT MAX(id) FROM learning_history WHERE class_id=h.class_id AND student_id=h.student_id AND goal=h.goal AND version=h.version)`);
    for (const j of all(`SELECT DISTINCT j.class_id,j.student_id,j.goal,j.version FROM analysis_jobs j JOIN automatic_grades ag USING(submission_id,position,version)
      WHERE ag.state IN ('ready','blank') AND j.version=(SELECT MAX(t.version) FROM teaching_standards t WHERE t.class_id=j.class_id AND t.goal=j.goal)`))
      recompute(j.class_id,j.student_id,j.goal,j.version,'沿用已有自动批改生成学习判断');
  });
  return {seed,seedDemoPapers,enqueueSubmission,enqueueGrading,backfillMockGrading,gradingTasks,finishGrading,gradeStatus,studentGrading,processJobs,completeJob,publicFeedback,studentFeedback,platform,teachingStandards,saveStandard,
    queue,assignmentReview,learning,saveLearningJudgment,assignmentJudgment,saveAssignmentJudgment,evidenceDetail,confirmEvidence,feedback,saveSummary,decisions,decide,aiContext,paperContext,publishPaper,reinforcementRows,
    retry(actor,c) {teach(actor,c);return tx(()=>{
      const queued=run(`UPDATE analysis_jobs SET state='queued' WHERE class_id=? AND state='failed'`,c).changes;
      const gradingQueued=run(`UPDATE automatic_grades AS g SET state='queued' WHERE state='failed' AND EXISTS
        (SELECT 1 FROM analysis_jobs j WHERE j.submission_id=g.submission_id AND j.position=g.position AND j.version=g.version AND j.class_id=?)`,c).changes;
      return {queued,gradingQueued};
    });},
    teacherAccess:teach};
}
