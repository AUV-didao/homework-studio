/* One continuous document; only explicit line markers such as 1． create response areas. */
'use strict';
let documentDraft = null;
function hasDocumentDraft(){return Boolean(documentDraft)}
function clearDocumentDraft(){documentDraft=null;$('documentPaper').replaceChildren();$('documentResume').hidden=true}

function initDocumentWorkspace(){
 const editor=$('documentPaper'), doc=$('documentDialog'), generate=$('generateDialog'), delivery=$('documentDelivery');
 const unitPick=$('generateUnit'), goalPick=$('generateGoal'), purposePick=$('generatePurpose');
 const names={baseline:'摸底观察',focus:'定向补练',verify:'无提示复查'};
 const editHelp='直接在纸面上编辑。行首「1．」这样的编号划分答题区；可整题剪切、粘贴和调整顺序。';
 const status=msg=>{$('documentStatus').textContent=msg||editHelp};
 const current=()=>myAccount()?.role==='teacher'&&learners.has(learnerKey);
 const owned=()=>current()&&documentDraft?.owner===learnerKey;
 let range=null, pending=null, busy=false;
 // These standalone variants do not include a worked step or expose the method to use.
 const variants=[
  ['relation','参观展馆需付 9 元讲解费，每张门票 7 元。一组游客共付 44 元。有多少张门票？列方程并说明每一项的含义。','9 + 7x = 44，5 张','9 是讲解费，7x 是门票总价。'],
  ['relation','学校印制活动卡片，共付 37 元，其中制版费 12 元，每张卡片 5 元。共印了多少张？列方程并解释各项。','12 + 5x = 37，5 张','12 是制版费，5x 是卡片总价。'],
  ['balance','解方程 5x − 11 = 19，说明每一次等式变形为何成立。','x = 6','两边同加 11，再同时除以 5。'],
  ['balance','解方程 8x + 14 = 46，写出变形依据。','x = 4','两边同减 14，再同时除以 8。'],
  ['angles','直线 AB 和 CD 相交于 O，点 A、B 分居 O 两侧，点 C、D 分居 O 两侧。∠AOC = 128°。求 ∠BOD 和 ∠AOD，写出理由。','128°，52°','∠BOD 是对顶角，∠AOD 是邻补角。'],
  ['angles','直线 EF 和 GH 相交于 P，点 E、F 分居 P 两侧，点 G、H 分居 P 两侧。∠EPG = 37°。求 ∠FPH 和 ∠FPG，并说明依据。','37°，143°','前者是对顶角，后者是邻补角。'],
  ['parallel','直线 a、b 被直线 c 所截，一对内错角都是 63°。判断哪两条直线的位置关系可以确定，并说明理由。','a ∥ b','内错角相等，两直线平行。'],
  ['parallel','直线 m、n 被直线 l 所截，一对同旁内角分别为 114° 和 66°。根据已知条件能得到什么平行结论？说明理由。','m ∥ n','114° + 66° = 180°，同旁内角互补，两直线平行。'],
 ].map(([point,prompt,answer,explanation])=>({point,prompt,answer,explanation,minutes:4}));
 const photoOf=q=>isPhoto(q.photo)?q.photo:'';
 const key=(prompt,photo='')=>JSON.stringify([prompt.trim(),photo]);
 const available=q=>points[q.point]?.unit===unitPick.value&&!isRemoved(q.point)&&(!goalPick.value||q.point===goalPick.value);
 function eligible(){return approved().map(([,q])=>q).filter(available)}
 function updateGenerate(){
  $('generateContext').textContent=`${units[unitPick.value]} · ${points[goalPick.value]?.name||'单元内样题'} · ${names[purposePick.value]}`;
  $('generateReason').textContent=purposePick.value==='baseline'?'收集可观察的解题过程，不根据未观察的目标判断薄弱点。':purposePick.value==='focus'?'先用有支持的练习，再试无提示应用题（有合适样题时）。':'只用专门准备的无提示样题，跳过本地历史中已有的同题。布置前仍需确认学生未见过。';
  $('generateError').textContent='';
 }
 function setGoals(preferred=''){
  setOptions('generateGoal',pointOptions(unitPick.value,true),'单元内样题');
  goalPick.value=[...goalPick.options].some(o=>o.value===preferred)?preferred:'';
  updateGenerate();
 }
 unitPick.onchange=()=>setGoals();goalPick.onchange=purposePick.onchange=updateGenerate;
 setOptions('generateUnit',Object.entries(units));
 function openGeneration(button){
  if(!current()||!allowReplaceAssignment('重新生成会替换未布置的草稿。确定继续？'))return;
  unitPick.value=button.dataset.unit||course.unit||'equation';
  purposePick.value=button.dataset.workGenerate;
  setGoals(button.dataset.goal);
  generate.querySelector('details').open=false;
  generate.showModal();
 }
 $('workDiagnosis').onclick=e=>{const button=e.target.closest('[data-work-generate]');if(button)openGeneration(button);else if(e.target.closest('[data-assigned]'))historyClick(e)};
 $('documentResume').onclick=()=>{if(owned()){doc.showModal();status();editor.focus()}};
 function selectItems(){
  const seen=new Set(Object.values(tasks).flatMap(t=>t.questions.map(([,prompt,photo])=>key(prompt,photo))));
  const unique=new Map();
  const pool=eligible(), fresh=variants.filter(available).filter(q=>!seen.has(key(q.prompt,q.photo)));
  const purpose=purposePick.value;
  const candidates=purpose==='verify'?fresh.slice(0,1):purpose==='focus'?[...pool.filter(q=>q.level==='基础').slice(0,1),...fresh.slice(0,1),...pool.filter(q=>q.level!=='基础')].slice(0,3):[...pool.filter(q=>!seen.has(key(q.prompt,q.photo))),...fresh,...pool];
  const goals=new Set();
  for(const q of candidates){
   if(purpose==='baseline'&&!goalPick.value&&goals.has(q.point))continue;
   unique.set(key(q.prompt,photoOf(q)),q);goals.add(q.point);
   if(unique.size>= (purpose==='baseline'&&!goalPick.value?4:3))break;
  }
  return [...unique.values()];
 }
 function imageNode(photo){const image=new Image();image.src=photo;image.alt='题目附图';image.draggable=false;return image}
 function paragraph(tag,text,photo){const p=document.createElement(tag);p.textContent=text;if(photo)p.append(imageNode(photo));return p}
 $('generateForm').onsubmit=e=>{
  e.preventDefault();if(!current()||!generate.open)return;
  const items=selectItems();const purpose=purposePick.value, unit=unitPick.value;
  if(!items.length){$('generateError').textContent=purpose==='verify'?'当前范围没有未在本地历史出现的无提示样题。请调整目标或用途，不会用带提示的题替代。':'当前范围没有可用的已审样题。请调整目标或范围。';return}
  resetAssignment();
  const minutes=items.reduce((n,q)=>n+q.minutes,0);
  const notes=purpose==='focus'?'按顺序完成练习，写出关键步骤和理由。':purpose==='verify'?'请独立作答，不使用提示。写出必要过程和理由。':'请独立作答，写出关键步骤或理由；遇到不确定的地方可以如实说明。';
  const title=`${units[unit]} · ${names[purpose]}`;
  editor.replaceChildren(paragraph('h1',title),paragraph('p',notes),...items.map((q,i)=>paragraph('p',`${i+1}．${q.prompt}`,photoOf(q))));
  documentDraft={owner:learnerKey,unit,purpose,minutes,items:items.map(q=>({...q,photo:photoOf(q)}))};
  $('documentContext').textContent=`${units[unit]} · ${names[purpose]} · 建议 ${minutes} 分钟`;
  $('documentResume').hidden=false;range=null;status();generate.close();doc.showModal();editor.focus();
 };

 // Keep hard paragraph breaks and soft line breaks, with embedded local image tokens.
 function linesFrom(root){
  const lines=[];let tokens=[];
  const line=()=>{lines.push(tokens);tokens=[]};
  const append=text=>{const parts=text.replace(/\r\n?/g,'\n').split('\n');parts.forEach((part,i)=>{if(i)line();if(part)tokens.push(part)})};
  function walk(node){
   if(node.nodeType===Node.TEXT_NODE){append(node.data);return}
   if(node.nodeType!==Node.ELEMENT_NODE)return;
   if(node.tagName==='BR'){if(node!==node.parentNode.lastChild||node===node.parentNode.firstChild)line();return}
   if(node.tagName==='IMG'){const src=node.getAttribute('src');if(isPhoto(src))tokens.push({photo:src});return}
   const block=/^(DIV|P|H[1-6]|SECTION|LI)$/.test(node.tagName);
   if(block&&tokens.length)line();
   const start=lines.length;
   for(const item of node.childNodes)walk(item);
   if(block&&(tokens.length||start===lines.length))line();
  }
  for(const item of root.childNodes)walk(item);
  if(tokens.length)line();
  return lines;
 }
 function readDocument(){
  if(!owned()||!doc.open)throw Error('请打开属于当前学生的试卷草稿。');
  if(busy)throw Error('照片正在处理，请稍后重试。');
  const lines=linesFrom(editor).map(tokens=>({text:tokens.filter(t=>typeof t==='string').join(''),photos:tokens.flatMap(t=>t.photo?[t.photo]:[])}));
  const first=lines.findIndex(l=>l.text.trim()||l.photos.length);
  const heading=lines[first];
  if(!heading?.text.trim()||heading.photos.length||/^\s*\d+．/.test(heading.text))throw Error('首行请保留文字标题；编号题从标题之后开始。');
  const title=heading.text.trim();if(title.length>150)throw Error('标题不能超过 150 个字符。');
  const rows=[], intro=[]; let row;
  for(const {text,photos} of lines.slice(first+1)){
   const marker=/^\s*(\d{1,3})．[ \t　]*(.*)$/.exec(text);
   if(marker){row={marker:marker[1],lines:[marker[2]],photos:[...photos]};rows.push(row)}
   else if(row){row.lines.push(text);row.photos.push(...photos)}
   else{if(photos.length)throw Error('请把附图放在对应编号题内。');intro.push(text)}
  }
  if(!rows.length||rows.length>16)throw Error('请用行首「1．」这样的编号保留 1–16 个答题区。');
  const notes=intro.join('\n').replace(/^\n+|\n+$/g,'');
  if(notes.length>4000)throw Error('卷面说明不能超过 4,000 个字符。');
  const matches=new Map(documentDraft.items.map(q=>[key(q.prompt,q.photo),q]));
  const counts=new Map();
  const questions=rows.map((r,i)=>{
   if(r.photos.length>1)throw Error(`第 ${i+1} 题最多保留一张附图。`);
   const prompt=r.lines.join('\n').replace(/^\n+|\n+$/g,'');
   if(!prompt.trim()&&!r.photos.length)throw Error(`第 ${i+1} 题还没有题面，请补写或删掉编号。`);
   if(prompt.length>4000)throw Error(`第 ${i+1} 题题干不能超过 4,000 个字符。`);
   const photo=r.photos[0]||'', identity=key(prompt,photo);counts.set(identity,(counts.get(identity)||0)+1);
   return {prompt,photo,identity};
  });
  const retained=questions.map(q=>counts.get(q.identity)===1?matches.get(q.identity):undefined);
  const goalIds=retained.map(q=>q?.point||'');
  const needsCheck=rows.length!==documentDraft.items.length || new Set(rows.map(r=>Number(r.marker))).size!==rows.length || rows.some(r=>Number(r.marker)<1||Number(r.marker)>documentDraft.items.length);
  return {needsCheck,changed:retained.filter(q=>!q).length,task:{title,minutes:documentDraft.minutes,questions:questions.map((q,i)=>[points[goalIds[i]]?.name||'教师修订',q.prompt,...(q.photo?[q.photo]:[])]),paper:{notes,preserveEmptyNotes:true,layout:'plain',questions:rows.map(()=>({type:'practice',lines:0,score:null}))},goalIds,references:retained.map(q=>({answer:q?.answer||'',explanation:q?.explanation||''}))}};
 }
 const withDocument=action=>async()=>{try{await action(readDocument())}catch(e){status(e.message||'暂时无法处理试卷，请重试。')}};
 function remember(){const s=getSelection();if(doc.open&&s.rangeCount&&editor.contains(s.getRangeAt(0).commonAncestorContainer))range=s.getRangeAt(0).cloneRange()}
 document.addEventListener('selectionchange',remember);
 function restore(saved=range){
  editor.focus();const selection=getSelection();
  if(!saved||!editor.contains(saved.commonAncestorContainer)){saved=document.createRange();saved.selectNodeContents(editor);saved.collapse(false)}
  selection.removeAllRanges();selection.addRange(saved);
 }
 function insertText(text){document.execCommand('insertText',false,text);remember()}
 editor.addEventListener('input',()=>{status();remember()});
 editor.addEventListener('drop',e=>{e.preventDefault();status('请用剪切、粘贴调整顺序，或用「插图」添加本地照片。')});
 // Preserve local images when cutting/pasting within the editor. External rich HTML stays plain text.
 const clipType='application/x-homework-paper';
 for(const type of ['copy','cut'])editor.addEventListener(type,e=>{
  const s=getSelection();if(!s.rangeCount||s.isCollapsed||!editor.contains(s.getRangeAt(0).commonAncestorContainer)||!e.clipboardData)return;
  const lines=linesFrom(s.getRangeAt(0).cloneContents());
  e.clipboardData.setData(clipType,JSON.stringify(lines));e.clipboardData.setData('text/plain',lines.map(l=>l.filter(t=>typeof t==='string').join('')).join('\n'));
  e.preventDefault();if(type==='cut')document.execCommand('delete');
 });
 editor.addEventListener('paste',e=>{
  e.preventDefault();const data=e.clipboardData;if(!data)return;
  try{
   const internal=data.getData(clipType);
   if(internal&&internal.length<2500000){
    const lines=JSON.parse(internal);
    if(Array.isArray(lines)&&lines.some(l=>l.some(t=>isPhoto(t?.photo)))){
     const html=lines.map(l=>l.map(t=>typeof t==='string'?esc(t):isPhoto(t?.photo)?imageNode(t.photo).outerHTML:'').join('')).join('<br>');
     document.execCommand('insertHTML',false,html);remember();return;
    }
   }
  }catch{/* Ignore unsupported clipboard payloads. */}
  insertText(data.getData('text/plain'));
 });
 $('documentQuestion').onpointerdown=$('documentImage').onpointerdown=()=>remember();
 $('documentQuestion').onclick=()=>{
  if(!owned())return;
  restore();const selection=getSelection();const position=selection.getRangeAt(0);position.collapse(false);selection.removeAllRanges();selection.addRange(position);
  const markers=linesFrom(editor).map(l=>Number(/^\s*(\d{1,3})．/.exec(l.filter(t=>typeof t==='string').join(''))?.[1]||0));
  insertText(`\n${Math.min(999,Math.max(0,...markers)+1)}．`);
 };
 $('documentImage').onclick=()=>{if(owned()&&!busy)$('documentFile').click()};
 $('documentFile').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file||!owned()||busy)return;
  const owner=documentDraft,saved=range?.cloneRange();busy=true;status('正在本地压缩照片…');
  try{
   const photo=await preparePhoto(file);if(documentDraft!==owner||!doc.open)return;
   restore(saved);const selection=getSelection();selection.collapseToEnd();document.execCommand('insertHTML',false,imageNode(photo).outerHTML);remember();status('已插图；请确认位置在对应编号题内，每题最多一张。');
  }catch(e){if(documentDraft===owner)status(e.message)}finally{busy=false}
 };
 doc.onclose=()=>{range=null};$('documentClose').onclick=()=>doc.close();
 $('documentPreview').onclick=withDocument(({task})=>openPaper(task));
 $('documentDownload').onclick=withDocument(async({task})=>{await PaperDocx.download(StudentPaper.fromTask(task));status('已请求下载可编辑的 Word 文档。外部修改不会同步回本系统。')});
 $('documentSend').onclick=withDocument(({task,needsCheck,changed})=>{
  const person=learners.get(learnerKey);pending={draft:documentDraft,task,needsCheck};
  $('documentRecipient').textContent=`仅布置给 ${person.label}`;
  $('documentChecks').innerHTML=`<p>「${esc(task.title)}」· ${task.questions.length} 个答题区。${changed?` ${changed} 题已移除原参考答案及诊断关联。`:''}</p>${needsCheck?`<ol>${task.questions.map(([,prompt])=>`<li>${esc(prompt.slice(0,90)||'照片题')}${prompt.length>90?'…':''}</li>`).join('')}</ol><label id="documentBoundaryLabel"><input type="checkbox" id="documentBoundary" required>已核对新题界与答题区</label>`:''}`;
  $('documentSendError').textContent='';delivery.showModal();
 });
 $('documentPublish').onsubmit=e=>{
  e.preventDefault();if(!owned()||!delivery.open||pending?.draft!==documentDraft||!doc.open)return;
  if(pending.needsCheck&&!$('documentBoundary')?.checked)return;
  const due=$('documentDue').value;
  if(due&&new Date(due)<=new Date()){$('documentSendError').textContent='截止时间必须晚于当前时间。';$('documentDue').focus();return}
  const {task}=pending,{unit,purpose}=documentDraft, person=learners.get(learnerKey);
  const scope=validCourse({grade:'g7',subject:'math',unit});
  const work={...task,unit:units[unit],group:person.group,recipients:[person.id],recipientLabel:person.label,course:scope,courseLabel:scopeLabel(scope),goals:[...new Set(task.goalIds.filter(Boolean).map(id=>points[id].name))],kind:names[purpose],mode:'demoDocument',source:null,due,submissions:{}};
  const kept=saveNewRecord(db.assigned,`work-${makeId()}`,work,task.questions.some(q=>q[2]));
  if(kept===null){$('documentSendError').textContent='浏览器空间不足，试卷未布置。请返回试卷减少照片后重试。';return}
  delivery.close();doc.close();clearDocumentDraft();$('documentPublish').reset();tasks=tasksFor(person.group,person.id);renderLearner();$('learnerHistory').open=true;
  flash(kept?'作业已布置，仅该学生可查看':'已在本页布置，刷新后不保留');
 };
 delivery.onclose=()=>{if(!delivery.open){pending=null;$('documentChecks').replaceChildren()}};
}
