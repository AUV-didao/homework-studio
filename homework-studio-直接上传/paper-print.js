/* A shared, offline student-paper renderer. No teacher or recipient data is needed. */
'use strict';
const StudentPaper=(()=>{
 const types=Object.freeze({practice:'练习题',choice:'选择题',blank:'填空题',solution:'解答题'});
 const numerals=['一','二','三','四','五','六','七','八','九','十'];
 const chineseNumber=n=>n<=10?numerals[n-1]:n<20?'十'+numerals[n-11]:String(n);
 const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const defaultNotes='答题前，请填写班级、姓名和学号。按题号作答，解答题写出必要的过程。';
 const scoreValue=s=>/^(?:[1-9]\d?|100)$/.test(String(s??''))?Number(s):null;
 const settings=raw=>{
  const type=Object.hasOwn(types,raw?.type)?raw.type:'practice';
  const lines=String(raw?.lines??'');
  return {type,score:scoreValue(raw?.score),lines:/^[0-6]$/.test(lines)?Number(lines):({choice:0,blank:1,solution:4,practice:2}[type]),...(raw?.free?{free:true}:{})};
 };
 const photo=v=>typeof v==='string'&&v.length<=150000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(v)?v:'';
 function fromTask(task){
  const time=Number(task.minutes);
  return {title:String(task.title||'学生作业'),minutes:Number.isInteger(time)&&time>0?time:null,notes:String(task.paper?.preserveEmptyNotes?(task.paper.notes??''):(task.paper?.notes||defaultNotes)),layout:task.paper?.layout==='plain'?'plain':'sections',
   questions:task.questions.map(([,prompt,image],i)=>({prompt:String(prompt??''),image:photo(image),...settings(task.paper?.questions?.[i])}))};
 }
 function questionMarkup(q,flat=false){
  const label=q.free?'本段':`第 ${q.number} 题`;
  return `<li${flat&&q.free?' class="exam-free"':''}><div class="exam-question"><div class="exam-stem">${q.free?'':`<b>${q.number}．</b>`}<div>${q.prompt?`<p>${escape(q.prompt)}</p>`:''}${q.score===null?'':`<span class="exam-score">（${q.score} 分）</span>`}${q.image?`<img src="${q.image}" alt="${label}附图">`:''}</div></div>${q.lines?`<div class="exam-writing" aria-label="${label}答题区">${'<span></span>'.repeat(q.lines)}</div>`:''}</div></li>`;
 }
 function markup(paper){
  let number=0;
  const questions=paper.questions.map(q=>({...q,number:q.free?null:++number})),numbered=questions.filter(q=>!q.free),total=numbered.length&&numbered.every(q=>q.score!==null)&&questions.every(q=>!q.free||q.score===null)?numbered.reduce((sum,q)=>sum+q.score,0):null;
  const header=`<header class="exam-head"><p class="exam-subject">七年级 · 数学</p><h1>${escape(paper.title)}</h1><p class="exam-meta">${numbered.length?`<span>共 ${numbered.length} 题</span>`:''}${paper.minutes?`<span>建议用时 ${paper.minutes} 分钟</span>`:''}${total===null?'':`<span>满分 ${total} 分</span>`}</p><div class="exam-fields"><span>班级 <i></i></span><span>姓名 <i></i></span><span>学号 <i></i></span></div></header><section class="exam-notes"><h2>注意事项</h2><p>${escape(paper.notes)}</p></section>`;
  if(paper.layout==='plain')return `<article class="exam-paper" aria-label="学生卷">${header}<section class="exam-section exam-plain"><ol>${questions.map(q=>questionMarkup(q,true)).join('')}</ol></section></article>`;
  // Old snapshots keep their original headings and consecutive type groups.
  const groups=[];for(const q of questions){const type=q.free?'free':q.type;if(groups.at(-1)?.type!==type)groups.push({type,questions:[]});groups.at(-1).questions.push(q)}
  let section=0;
  return `<article class="exam-paper" aria-label="学生卷">${header}${groups.map(group=>{
   const free=group.type==='free',complete=group.questions.every(q=>q.score!==null),points=group.questions.reduce((sum,q)=>sum+(q.score??0),0);
   return `<section class="exam-section${free?' exam-free':''}">${free?'':`<h2>${chineseNumber(++section)}、${types[group.type]}<span>（共 ${group.questions.length} 题${complete?`，${points} 分`:''}）</span></h2>`}<ol${free?'':` start="${group.questions[0].number}"`}>${group.questions.map(q=>questionMarkup(q)).join('')}</ol></section>`;
  }).join('')}</article>`;
 }
 const styles=`
.exam-paper,.exam-paper *{box-sizing:border-box}
.exam-paper{width:100%;max-width:210mm;min-width:0;margin:0 auto;padding:clamp(14px,4vw,16mm) clamp(13px,3.6vw,15mm);border:1px solid #d1d9e0;background:#fff;color:#151515;font:16px/1.65 "Songti SC",SimSun,"Noto Serif CJK SC",serif;overflow-wrap:anywhere;box-shadow:0 3px 12px #17212d13}
.exam-paper h1,.exam-paper h2,.exam-paper p{margin:0}
.exam-head{text-align:center;border-bottom:1px solid #333;padding-bottom:12px;break-inside:avoid}
.exam-subject{font-size:14px;letter-spacing:.14em}
.exam-head h1{font:700 clamp(22px,3.5vw,30px)/1.32 "Microsoft YaHei","PingFang SC",sans-serif;margin:6px 0 9px}
.exam-meta,.exam-fields{display:flex;justify-content:center;flex-wrap:wrap;gap:4px 22px;font-size:15px}
.exam-fields{margin-top:12px;gap:6px 16px}
.exam-fields span{display:inline-flex;align-items:baseline;white-space:nowrap;gap:4px}
.exam-fields i{display:inline-block;width:clamp(42px,8vw,105px);height:1em;border-bottom:1px solid #222}
.exam-notes{padding:10px 0;border-bottom:1px solid #777;break-inside:avoid}
.exam-paper h2{font:700 16px/1.55 "Microsoft YaHei","PingFang SC",sans-serif;break-after:avoid}
.exam-notes p{font-size:15px;white-space:pre-wrap}
.exam-section{margin-top:12px}
.exam-section h2 span{font-family:"Songti SC",SimSun,serif;font-weight:400}
.exam-section ol{margin:4px 0 0;padding:0;list-style:none}
.exam-section li{margin:0;padding:7px 0 8px;break-inside:avoid;page-break-inside:avoid}
.exam-stem{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:baseline}
.exam-plain{--exam-number-width:2.75em}.exam-plain li:not(.exam-free) .exam-stem{grid-template-columns:var(--exam-number-width) minmax(0,1fr)}.exam-plain .exam-stem>b{white-space:nowrap}.exam-plain li:not(.exam-free) .exam-writing{margin-left:var(--exam-number-width)}
.exam-stem p{white-space:pre-wrap;orphans:2;widows:2}
.exam-free .exam-stem{display:block}.exam-free .exam-stem p{display:block;white-space:break-spaces}.exam-free .exam-stem p::after{content:'\u200B'}.exam-free .exam-writing{margin-left:0}
.exam-stem p,.exam-score{display:inline}
.exam-score{white-space:nowrap;font-size:15px}
.exam-stem img{display:block;width:auto;height:auto;max-width:100%;max-height:110mm;object-fit:contain;margin:5px 0 2px}
.exam-writing{margin:1px 0 0 2em}
.exam-writing span{display:block;height:8mm;border-bottom:1px solid #c1c1c1}
@page{size:A4 portrait;margin:14mm 15mm;@bottom-center{content:"第 " counter(page) " 页 / 共 " counter(pages) " 页";color:#333;font:10pt SimSun,serif}}
@media print{
 .exam-paper{width:auto;max-width:none;padding:0;border:0;box-shadow:none;font-size:11pt;line-height:1.5}
 .exam-head h1{font-size:18pt}.exam-fields i{width:23mm}
 .exam-paper h2,.exam-meta,.exam-fields,.exam-notes p,.exam-score{font-size:11pt}
 .exam-subject{font-size:10.5pt}.exam-writing span{height:8mm}
 .exam-section{margin-top:10px}.exam-section li{padding-top:5px;padding-bottom:7px}
}
`;
 function html(paper){
  return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(paper.title)} · 学生卷</title><style>${styles}body{margin:0;background:#eef1f4;padding:14px}.print-help{max-width:210mm;margin:0 auto 10px;font:14px/1.5 system-ui,sans-serif;color:#394653}@media print{body{background:#fff;padding:0}.print-help{display:none}}</style></head><body><p class="print-help">学生卷 · 使用浏览器的打印功能（Ctrl+P），可打印或保存为 PDF。</p>${markup(paper)}</body></html>`;
 }
 const filename=title=>`${(String(title).replace(/[<>:"/\\|?*.\u0000-\u001f]+/g,' ').trim()||'作业').slice(0,60)}-学生卷.html`;
 return Object.freeze({types,defaultNotes,settings,scoreValue,fromTask,markup,styles,html,filename});
})();
