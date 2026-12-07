/* Student conclusions and the evidence archive are intentionally rendered on separate pages. */
'use strict';
const PrepDemoView=(()=>{
 const {people,units,goals,sources,analyse}=PrepDemo;
 const $=id=>document.getElementById(id);
 function node(tag,text='',cls=''){
  const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;
 }
 function button(text,fn,cls='link'){const n=node('button',text,cls);n.type='button';n.onclick=fn;return n;}
 const books=[['七年级上册',Object.keys(units).slice(0,6)],['七年级下册',Object.keys(units).slice(6)]];
 const chapterNames=Object.fromEntries(Object.entries(units).map(([id,name],i)=>[id,`第 ${i+1} 章 ${name}`]));
 function initCatalog(){
  for(const id of ['scope','evidenceScope']){
   const select=$(id),all=node('option','全年综合');all.value='all';select.append(all);
   for(const [label,ids] of books){const group=node('optgroup');group.label=label;for(const id of ids){const op=node('option',chapterNames[id]);op.value=id;group.append(op)}select.append(group)}
  }
  for(const [label,ids] of books){
   const list=node('dl');for(const id of ids)list.append(node('dt',chapterNames[id]),...Object.values(goals).filter(g=>g.unit===id).map(g=>node('dd',g.name+'：'+g.criterion)));
   $('courseOutline').append(node('h2',label),list);
  }
 }
 const condition={independent:'独立作答',supported:'有提示',unknown:'作答条件未确认'};
 const verdict={met:'本题达标',gap:'本题未达标',insufficient:'证据不足'};
 const status={recurring:'多次未达标',mixed:'表现不一致',one_gap:'有一次独立作答未达标',supported:'有提示时能完成',insufficient:'证据不足，暂不判断',unobserved:'尚未观察',recheck_met:'能独立完成无提示变式',independent:'已有多次独立达标',one_success:'已有一次独立达标'};
 const purpose={practice:'定向练习',review:'无提示复查',probe:'补充证据',sample:'阶段抽查',baseline:'短摸底'};
 const nextStep={recurring:'先定向补练，再用新题无提示复查。',mixed:'换一组对照题，复查在不同条件下是否都能判断。',one_gap:'先换一道无提示题确认，不直接安排重复练习。',supported:'撤去提示，确认能否独立完成。',insufficient:'先收集完整过程，再判断是否需要补练。',unobserved:'有需要时安排短摸底。',recheck_met:'停止重复补练，后续随常规作业抽查。',independent:'暂不加练，后续随常规作业抽查。',one_success:'暂不加练，后续再抽查一次。'};
 function sheet(student,g,followup=false){
  const type=followup?'review':g.priority==='focus'?'practice':g.state==='insufficient'?'probe':g.priority==='verify'?'review':g.priority==='monitor'?'sample':'baseline';
  const old=new Set(people[student].works.flatMap(w=>w.items.map(i=>LearningDiagnosis.fingerprint(['',i.prompt]))));
  const items=sources[g.id][type==='practice'?'focus':'fresh'].filter(p=>!old.has(LearningDiagnosis.fingerprint(['',p])));
  return {id:`${student}:${g.id}:${type}`,type,items,title:`${units[g.unit]} · ${purpose[type]}`,
   notes:type==='practice'?'按题目要求完成。请保留计算、列式或判断依据。':'请独立作答，写出关键过程和理由。',
   basis:`目标：${g.name}。${followup?'先完成定向练习，再另行安排此卷。':nextStep[g.state]} ${type==='practice'?'本卷有练习提示，不计为独立复查。':'如用于复查，请确认学生此前未见过这些题。'}`};
 }
 const descriptions={
  relation:{recurring:'有提示时能列全各项，独立列式时多次漏掉固定量或初始量',independent:'在费用题中能独立把固定费用、变动费用和总费用列入方程，并解释各项'},
  balance:{independent:'能独立完成等式变形并说明每步依据',recheck_met:'换了等式结构，仍能独立变形并说明依据'},
  check:{independent:'能在纯方程题中独立代入验算',insufficient:'暂不能判断能否独立写出代入验算的过程'},
  angles:{one_success:'有一次独立求出了对顶角和邻补角的度数，并说明了理由'},
  parallel:{recurring:'独立判断两线是否平行时，多次只核对了角的位置或角度，没有同时核对两者',mixed:'有一次用内错角相等正确判定平行，但遇到同旁内角时把互补条件误用成了相等'},
  properties:{one_success:'有一次独立由两线平行推出同旁内角互补，并求出了角度',insufficient:'有一次角度正确，暂不能判断能否说明所用的平行线性质'}
 };
 const describe=(g,p)=>p.chapterNotes?.[g.id]||descriptions[g.id]?.[g.state]||`「${g.name}」${status[g.state]}`;
 function synthesis(result,p,all){
  const rows=result.goalRows, gaps=rows.filter(g=>['recurring','mixed','one_gap'].includes(g.state));
  const can=rows.filter(g=>['recheck_met','independent','one_success'].includes(g.state));
  const unknown=rows.filter(g=>['insufficient','unobserved','supported'].includes(g.state)).map(g=>describe(g,p));
  if(rows.some(g=>g.id==='check'&&g.state==='independent'))unknown.push('还没有观察到带单位的情境结论');
  const changedEquation=rows.some(g=>g.id==='balance'&&g.state==='recheck_met');
  const repeated=gaps.filter(g=>g.state==='recurring');
  const heading=all?(repeated.length?'多项任务能独立完成，有几类错误反复出现':'多项任务能独立完成，换了条件有时表现不一致'):
   gaps.length?`${gaps.map(g=>g.name).join('、')}的独立表现还不稳定`:
   changedEquation?'换题后仍能独立完成等式变形':
   can.length?'已有独立完成的学习任务':'目前还不能判断独立表现';
  const examples=(group,preferred=[])=>{
   if(!all)return group.map(g=>describe(g,p));
   const top=[...new Set([...preferred.map(id=>group.find(g=>g.id===id)).filter(Boolean),...group])];
   return books.flatMap(([,ids])=>top.filter(g=>ids.includes(g.unit)).slice(0,2).map(g=>`${units[g.unit]}：${describe(g,p)}`));
  };
  const strengths=examples(can,['balance','statistics','coordinates']);
  const limits=examples(gaps,['collect','parallel','reverse']);
  if(all&&result.cross.length)limits.push('独立列方程和判定平行线时，都出现过遗漏条件；这不代表所有题都会遗漏');
  return {heading, parts:[['已经能做到',strengths],['还不稳定',limits],['暂不能判断',unknown]].filter(([,group])=>group.length).map(([label,group])=>[label,group.map(s=>s.replace(/。$/,'')).join('；')+'。'])};
 }
 function conclusionPart(label,text){const p=node('p');p.append(node('strong',label+'：'),text);return p;}
 function reportRow(g,student,all,drafts,make){
  const row=node('article','','report-row');row.dataset.goal=g.id;row.dataset.unit=g.unit;
  const title=node('div');title.append(node('h3',g.name),node('p',all?`${units[g.unit]} · ${status[g.state]}`:status[g.state],'caption'));
  const action=node('div');action.append(node('p',nextStep[g.state]));
  const prefix=g.priority==='monitor'?'抽查看点：':g.state==='insufficient'||g.state==='unobserved'?'观察目标：':'验收目标：';
  const criterion=g.priority==='verify'&&g.state!=='insufficient'||g.priority==='focus'?`在两份不同作业中，各用一道未见过的无提示题确认：${goals[g.id].criterion}`:goals[g.id].criterion;
  action.append(node('p',prefix+criterion,'caption criterion'));
  const buttons=node('div','','report-actions');
  for(const followup of g.priority==='focus'?[false,true]:[false]){
   const plan=sheet(student,g,followup);if(!plan.items.length)continue;
   const label=drafts.has(plan.id)?`续编${purpose[plan.type]}卷`:`生成${purpose[plan.type]}卷`;
   const b=button(label,()=>make(g,followup),followup||g.priority==='monitor'?'link':'primary');b.dataset.purpose=plan.type;buttons.append(b);
  }
  action.append(buttons);row.append(title,action);return row;
 }
 function render({student,scope,drafts,selectUnit,make}){
  const p=people[student],result=analyse(student,scope),all=scope==='all';
  $('person').textContent=p.name;
  $('meta').textContent=`${p.group} · ${all?'人教版七年级数学上下册':chapterNames[scope]} · 虚构演示`;
  const {heading,parts}=synthesis(result,p,all),lead=node('section','','report-lead');
  const coverage=all?`${result.coveredUnits.length}/${result.unitIds.length} 章有作答记录。下列是代表性表现，不等于整章或全年的掌握程度。`:'只描述本章样题观察到的表现，未涉及的知识点不作判断。';
  lead.append(node('p',all?'全年学习情况':'本单元学习情况','eyebrow'),node('h2',heading),node('p',coverage,'caption'),...parts.map(([label,text])=>conclusionPart(label,text)));
  const priority=node('section','','report-section');priority.id='priorities';
  priority.append(node('h2','下一步安排'),node('p',all?'按优先级列出全年已设定的观察目标。':'只显示本单元的目标。','caption'));
  priority.append(...result.goalRows.map(g=>reportRow(g,student,all,drafts,make)));
  $('analysis').replaceChildren(lead,priority);
  if(all){
   const breakdown=node('section','','report-section');breakdown.id='unitSummary';breakdown.append(node('h2','分单元结论'));
   for(const [label,ids] of books){
    const group=node('details','','book-summary');group.append(node('summary',`${label} · ${ids.length} 章`));
    for(const unit of ids){
     const {parts}=synthesis({goalRows:result.goalRows.filter(g=>g.unit===unit)},p,false);
     const row=node('article','','unit-line');row.dataset.unit=unit;
     const head=node('div','','unit-head');head.append(node('h3',chapterNames[unit]),button('查看单元分析 →',()=>selectUnit(unit)));row.append(head,...parts.map(([label,text])=>conclusionPart(label,text)));group.append(row);
    }
    breakdown.append(group);
   }
   // Place unit conclusions before the detailed action list, without embedding any evidence.
   $('analysis').insertBefore(breakdown,priority);
  }
 }
 const point=(w,i)=>`evidence-${w.id}-${i+1}`;
 function showRecord(w,i){const row=$(point(w,i));if(!row)return;row.closest('details').open=true;row.focus({preventScroll:true});row.scrollIntoView({block:'nearest'});}
 function record(w,i){
  const q=w.items[i],a=node('article','','question-record');a.id=point(w,i);a.tabIndex=-1;
  const tag=`${condition[q.condition]} · ${verdict[q.verdict]}${q.fresh?' · 已确认未见过的题':''}`;
  a.append(node('h3',`第 ${i+1} 题 · ${goals[q.goal].name}`,'section-label'),node('p',tag,'caption'),node('p',q.prompt,'question'));
  const answer=node('blockquote',q.answer||'无可读原答','answer');answer.setAttribute('aria-label','学生原答');
  a.append(answer,node('p',`教师判断依据：${q.reason}`));return a;
 }
 function renderEvidence(student,scope){
  const p=people[student],result=analyse(student,scope);
  const works=p.works.filter(w=>result.unitIds.includes(w.unit)).sort((a,b)=>b.date.localeCompare(a.date));
  $('evidenceMeta').textContent=`${p.name} · ${works.length} 份作业 · ${works.reduce((n,w)=>n+w.items.length,0)} 条逐题记录`;
  const h=node('section','','history-list');h.id='history';h.append(node('h2','历史作业'),node('p','展开可看题面、学生原答、教师判断依据和反馈。','caption'));
  for(const w of works){
   const d=node('details');d.dataset.work=w.id;
   const s=node('summary',w.title);s.append(node('span',`${w.date} · ${units[w.unit]} · ${w.phase} · ${w.items.length} 题`,'caption work-date'));
   d.append(s,node('p',`作业反馈：${w.feedback}`,'history-feedback'),...w.items.map((_,i)=>record(w,i)));h.append(d);
  }
  $('evidenceBody').replaceChildren(h);
  if(result.cross.length){
   const d=node('details','','cross-notes');d.id='cross';d.append(node('summary','定位跨单元结论所用的作答记录'));
   for(const p of result.cross)for(const [label,rows] of [['出现遗漏',p.gaps],['做到了的反例',p.met]]){
    if(!rows.length)continue;
    const list=node('ul','','evidence-links');for(const r of rows){const li=node('li');li.append(button(`${r.work.date} · ${r.work.title} · 第 ${r.index+1} 题`,()=>showRecord(r.work,r.index)));list.append(li)}
    d.append(node('p',label,'section-label'),list);
   }
   $('evidenceBody').prepend(d);
  }
 }
 return {initCatalog,render,renderEvidence,sheet};
})();