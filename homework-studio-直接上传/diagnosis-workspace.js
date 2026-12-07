let diagnosisDashboard;
function refreshLearningDashboard(){diagnosisDashboard?.()}
/* Teacher-only UI adapter for the offline workspace. */
function initDiagnosisWorkspace() {
  'use strict';
  const engine = LearningDiagnosis;
  const prereqs = {equationSolve:['balance'],check:['equationSolve','relation'],parallel:['transversal'],parallelProperties:['transversal','parallelConcept']};
  const goals = Object.fromEntries(Object.entries(basePoints).map(([id,p]) => [id,{...p,prerequisites:prereqs[id] || []}]));
  const patterns = {conditions:'使用题目条件的完整性'};
  const states = {unobserved:'无已确认记录',insufficient:'证据不足',supported:'观察到支持下成功',one_gap:'一次独立作答出现困难',recurring:'多份作业反复出现困难',mixed:'表现不一致，需复查',one_success:'有一次独立达标记录',independent:'多份作业有独立达标记录',recheck_met:'后续无提示新题复查达标'};
  const priorities = {focus:'优先补练',verify:'先复查',uncovered:'覆盖待补',monitor:'保留观察'};
  const verdicts = {met:'达到本题要求',gap:'观察到具体困难',insufficient:'证据不足'};
  const conditions = {independent:'无提示独立',supported:'使用过支持',unknown:'支持情况不明'};
  const baseGoals = {equation:['relation','balance'],geometry:['angles','parallel']};
  const demo = [
    ['e1','打印费用','打印有 4 元服务费，每页 2 元，共付 20 元。列方程。','设 x 页。2x = 20。','relation','gap','independent','未把 4 元服务费列进总费用。','conditions'],
    ['e2','租赁费用','租车先付 6 元，每小时 3 元，共付 24 元。列方程。','设租 x 小时。3x = 24。','relation','gap','independent','仍漏列 6 元固定费用。','conditions'],
    ['e3','提示后补练','买点心另付 5 元包装费，每盒 4 元，共付 33 元。列方程。','看过费用表后：5 + 4x = 33。','relation','met','supported','提示表已分出两类费用，学生列式完整。','conditions'],
    ['e1','打印费用','解 3x + 5 = 20。','两边减 5 得 3x = 15，再同时除以 3。','balance','met','independent','同减 5，等式变形正确。',''],
    ['e2','租赁费用','解 2x − 4 = 8。','两边加 4 得 2x = 12，所以 x = 6。','balance','met','independent','同加 4，等式变形正确。',''],
    ['g1','几何说理（一）','一对同位角均为 70°，写出条件并判断两线是否平行。','能，两条线被第三条线所截。','parallel','gap','independent','未使用同位角相等；只把两线被截当作判定依据。','conditions'],
    ['g2','几何说理（二）','一对同旁内角分别为 72° 和 108°，判断两线是否平行并说明理由。','能，72° + 108° = 180°，同旁内角互补可判平行。','parallel','met','independent','列全条件，并采用对应判定。','conditions'],
    ['g2','几何说理（二）','一个角是 65°，求邻补角并解释。','115°。','angles','insufficient','unknown','数值正确，但没有作答依据。','']
  ].map(([task,title,prompt,text,goal,verdict,condition,note,pattern],i) => ({task,title,prompt,text,goal,verdict,condition,note,pattern,index:i < 3 || i === 5 || i === 6 ? 0 : 1,label:i < 3 || i === 5 || i === 6 ? '第 1 题' : '第 2 题',item:engine.fingerprint(['',prompt]),at:`2026-04-0${{e1:1,e2:2,e3:3,g1:4,g2:5}[task]}T08:00:00Z`}));
  const teacher = () => myAccount()?.role === 'teacher' && learners.has(learnerKey);
  const evidenceDlg = $('evidenceDialog'), reportDlg = $('diagnosisDialog');
  let editContext = null, editStart = '';
  let exportedCandidate = null;
  db.diagnosisEvidence ||= {};
  const rowsFor = id => db.diagnosisEvidence[recordKey(classId,id,studentId)] || {};
  const idFor = (index,goal) => `${index}:${goal}`;
  const labelFor = id => goals[id]?.name || '';
  const activeAnswer = (task,sub,index) => {
    if (!task?.questions[index] || isFree(task,index)) return null;
    const a = readAnswer(sub?.answers[index]);
    return a.text.trim() || a.photo ? a : null;
  };
  function confirmedRows() {
    return Object.entries(tasks).flatMap(([id,task]) => {
      const sub = getSubmission(classId,id,studentId), labels = taskLabels(task);
      if (!sub) return [];
      return Object.values(rowsFor(id)).flatMap(record => {
        const index = record.index, a = activeAnswer(task,sub,index);
        if (!a || !Object.hasOwn(goals,record.goal)) return [];
        const [,prompt,questionPhoto] = task.questions[index];
        return [{...record,task:id,title:task.title,label:labels[index],prompt,questionPhoto,...a,item:engine.fingerprint(task.questions[index]),at:sub.submittedAt || ''}];
      });
    });
  }
  function evidenceMarkup(rows) {
    return `<ul class="diagnosis-evidence">${rows.map(row => `<li><b>${esc(row.title)} · ${esc(row.label)}</b><p class="small muted">${esc(row.at ? dateLabel(row.at)+' · ' : '作答日期未记录 · ')}${conditions[row.condition]} · ${verdicts[row.verdict]}${row.fresh ? ' · 已确认新题' : ''}</p><p>${esc(row.prompt || '照片题')}</p>${photoFigure(row.questionPhoto)}<div class="original-answer">${originalAnswer(row)}</div><p><b>观察依据：</b>${esc(row.note)}</p></li>`).join('')}</ul>`;
  }
  function renderReport() {
    if (!teacher() || !reportDlg.open) return;
    const isDemo = $('diagnosisMode').value === 'demo', scope = $('diagnosisScope').value, rows = isDemo ? demo : confirmedRows();
    const report = engine.diagnose({goals,units,evidence:rows,scope,patterns});
    const {goalRows,cross,coveredUnits,unitIds} = report, ranked = goalRows.filter(g => g.priority === 'focus' || g.priority === 'verify');
    const first = ranked[0], seen = goalRows.filter(g => g.rows.length), uncovered = goalRows.filter(g => !g.rows.length);
    const allTasks = Object.keys(tasks), submitted = allTasks.filter(id => getSubmission(classId,id,studentId)).length;
    const selected = seen.flatMap(g => g.rows), allAnswered = new Set(rows.map(r => r.task)).size;
    $('diagnosisPerson').textContent = isDemo ? '虚构学生：小林 · 不写入当前学生记录' : learners.get(learnerKey).label;
    $('diagnosisReport').innerHTML = `
      <p class="small muted">规则诊断 v${report.version} · 教师确认的逐题观察，不是模型自动判读。只代表演示目录和已记录作业，不等同于整体学科能力。</p>
      <p>${isDemo ? '虚构连续作业 5 份，全部已交' : `该生全部历史：${allTasks.length} 份作业，${submitted} 份已交，${allAnswered} 份有逐题记录`}。当前范围：${new Set(selected.map(r=>r.task)).size} 份有逐题记录，${seen.length}/${goalRows.length} 项目标有记录，覆盖 ${coveredUnits.length}/${unitIds.length} 个单元。</p>
      <section class="diagnosis-part"><h3>下一阶段建议</h3>${first ? `<p><b>${esc(priorities[first.priority])} · ${esc(first.name)}</b></p><p>${esc(first.direction)}</p><p><b>验收目标：</b>${esc(first.checkpoint)}</p>` : `<p>${seen.length ? '本范围暂无需要优先干预的已确认困难。可对独立表现抽查，对缺少记录的目标按需补测。' : '本范围还没有可分析的逐题记录。请先在已交答卷中确认作答证据；现在不判断薄弱点。'}</p>`}<p class="small muted">建议由教师确认，不自动布置。优先补已反复观察到的困难；孤立、矛盾或不明的记录先查证。同类建议优先看独立困难次数，再看关联的后续目标数。</p></section>
      ${scope ? '' : `<section class="diagnosis-part"><h3>跨单元观察</h3>${cross.length ? cross.map(p => `<details class="diagnosis-row"><summary>${esc(p.name)} · ${p.units.map(id=>esc(units[id])).join('、')}</summary><p>${p.occasions} 份不同作业、不同题出现同类困难。${p.met.length ? `另有 ${p.met.length} 条独立成功记录。` : '目前未记录同类独立成功。'}这是历史观察，不等于同一错因或固定能力缺陷。</p><p>${esc(p.action)}</p>${evidenceMarkup([...p.gaps,...p.met])}</details>`).join('') : '<p>尚未确认跨单元反复出现的同类困难。不能据此认为没有薄弱点，也不能从不同类型的错题推断共同缺陷。</p>'}</section>`}
      <section class="diagnosis-part"><h3>${scope ? '单元学习目标' : '按处理优先级排列的学习目标'}</h3>${seen.map(g=>`<details class="diagnosis-row" data-goal="${esc(g.id)}"><summary>${esc(priorities[g.priority])} · ${esc(g.name)}</summary><p>${esc(units[g.unit])} · ${esc(states[g.state])}</p><p class="small muted">独立达标 ${g.good} 次 / 独立困难 ${g.bad} 次 / 支持下达标 ${g.helped} 次${g.later ? ` / 后续新题达标 ${g.later} 次` : ''}（各类分别按不同作业、不同题去重）${g.downstream ? `；关联 ${g.downstream} 个后续目标` : ''}。</p><p>${esc(g.direction)}</p><p><b>验收目标：</b>${esc(g.checkpoint)}</p><h4>作业证据（含相反记录）</h4>${evidenceMarkup(g.rows)}</details>`).join('')}${uncovered.length ? `<details class="diagnosis-row"><summary>无已确认记录 · ${uncovered.length} 项</summary><p class="small muted">可能未考到、未交或未确认，不计入薄弱程度。</p><ul>${uncovered.map(g=>`<li>${esc(g.name)} · ${esc(units[g.unit])}</li>`).join('')}</ul></details>` : ''}</section>`;
  }
  const scopePick = $('workScope'), dashboard = $('workDiagnosis');
  setOptions('workScope',[['','全部已纳入单元'],...Object.entries(units)]);
  let dashboardLearner = '';
  diagnosisDashboard = () => {
    const person = teacher() && learners.get(learnerKey);
    const changed = dashboardLearner !== learnerKey;
    dashboardLearner = learnerKey;
    $('workEmpty').hidden = Boolean(person);
    $('workDashboard').hidden = !person;
    $('app').classList.toggle('work-awaiting', !person);
    if (!person) {
      if (changed) $('app').classList.remove('work-picking');
      dashboard.replaceChildren(); $('workPerson').textContent = $('workMeta').textContent = '';
      return;
    }
    if (changed) {scopePick.value = ''; $('app').classList.remove('work-picking')}
    const rows = confirmedRows(), report = engine.diagnose({goals,units,evidence:rows,scope:scopePick.value,patterns});
    const observed = report.goalRows.filter(g=>g.rows.length), ranked = observed.filter(g=>g.priority==='focus'||g.priority==='verify');
    const submitted = Object.keys(tasks).filter(id=>getSubmission(classId,id,studentId));
    const generation = (label, g, purpose, primary=false) => `<button type="button" class="btn${primary?' primary':''}" data-work-generate="${purpose}" data-unit="${esc(g?.unit||scopePick.value||'')}" data-goal="${esc(g?.id||'')}">${label}</button>`;
    const displayPriority = p => ({focus:'优先补练',verify:'先复查',uncovered:'证据待补',monitor:'保留观察'}[p]);
    const row = (g, first=false) => `<section class="work-observation${first?' work-lead':''}"><p class="work-kicker">${esc(displayPriority(g.priority))} <span>／ ${esc(units[g.unit])}</span></p><h3>${esc(g.name)}</h3><p class="work-direction">${esc(g.direction)}</p><p class="work-checkpoint"><b>验收目标：</b>${esc(g.checkpoint)}</p><div class="work-row-actions">${isRemoved(g.id)?'':generation(g.priority==='focus'?'生成补练':g.priority==='verify'?'生成复查':'生成抽查',g,g.priority==='focus'?'focus':'verify',first)}<details><summary>题面、原答与依据（${g.rows.length}）</summary><p class="small muted">${esc(states[g.state])} · 独立达标 ${g.good} 次，独立困难 ${g.bad} 次</p>${evidenceMarkup(g.rows)}</details></div></section>`;
    $('workPerson').textContent = person.name;
    $('workMeta').textContent = `${classes[person.group].name} · 七年级数学 · ${submitted.length} 份已交`;
    const uncovered = report.goalRows.filter(g=>!g.rows.length);
    dashboard.innerHTML = `<h2 class="work-section-title">下一步教学</h2>${ranked.length?ranked.map((g,i)=>row(g,!i)).join(''):`<section class="work-observation work-lead"><p class="work-kicker">${observed.length?'证据待补':'待观察'}</p><h3>${observed.length?'暂无需要优先补练的已确认困难':'先收集一轮作答证据'}</h3><p class="work-direction">${observed.length?'可对有记录的目标抽查，也可安排短作业补看未覆盖的目标。':'当前范围还没有教师确认的逐题证据，不能判断薄弱点。可从已交答卷确认原答，也可布置短摸底卷。'}</p><div class="work-row-actions">${generation('生成摸底卷',null,'baseline',true)}${submitted.length?`<button type="button" class="link-btn" data-assigned="${esc(submitted.at(-1))}">查看一份已交答卷</button>`:''}</div></section>`}
    ${report.cross.length?`<section class="work-subsection"><h3>跨单元观察</h3>${report.cross.map(p=>`<details><summary>${esc(p.name)} · ${p.occasions} 份不同作业</summary><p>${esc(p.action)}</p>${evidenceMarkup([...p.gaps,...p.met])}</details>`).join('')}</section>`:''}
    ${observed.some(g=>g.priority==='monitor')?`<details class="work-subsection"><summary>查看有独立表现记录的目标</summary>${observed.filter(g=>g.priority==='monitor').map(g=>row(g)).join('')}</details>`:''}
    ${uncovered.length&&observed.length?`<details class="work-subsection"><summary>证据待补 · ${uncovered.length} 项</summary><ul>${uncovered.map(g=>`<li>${esc(g.name)}</li>`).join('')}</ul>${ranked.length?generation('生成摸底卷',null,'baseline'):''}</details>`:''}`;
  };
  scopePick.onchange = refreshLearningDashboard;
  $('focusLearner').onclick = () => { $('app').classList.add('work-picking'); $('learnerPick').focus(); $('learnerPick').showPicker?.() };
  $('workDemo').onclick = () => {
    if (!teacher()) return;
    $('diagnosisMode').value = 'demo'; $('diagnosisScope').value = '';
    reportDlg.showModal(); renderReport();
  };
  setOptions('diagnosisScope',[['','全部已纳入单元'],...Object.entries(units)]);
  setOptions('evidencePattern',Object.entries(patterns),'不做跨单元标记');
  $('openDiagnosis').onclick = () => {
    if (!teacher()) return;
    $('diagnosisMode').value = 'records'; $('diagnosisScope').value = scopePick.value;
    reportDlg.showModal(); renderReport();
  };
  $('diagnosisMode').onchange = $('diagnosisScope').onchange = renderReport;
  reportDlg.onclose = () => { if (!reportDlg.open) for (const id of ['diagnosisReport','diagnosisPerson']) $(id).replaceChildren(); };

  const editValue = () => ({condition:$('evidenceCondition').value,verdict:$('evidenceVerdict').value,note:$('evidenceNote').value.trim(),pattern:$('evidencePattern').value,fresh:$('evidenceFresh').checked});
  const canDiscard = () => $('evidenceFields').hidden || JSON.stringify(editValue()) === editStart || window.confirm('这条证据有未保存的修改，确定放弃？');
  function editRow() {
    const index = Number($('evidenceItem').value), goal = $('evidenceGoal').value;
    return {index, goal, row:rowsFor(taskId)[idFor(index,goal)]};
  }
  function candidateSource() {
    const {index,goal} = editRow(), task = tasks[taskId];
    const answer = activeAnswer(task,getSubmission(classId,taskId,studentId),index);
    const [,question,photo] = task?.questions[index] || [];
    if (!goal || !answer?.text.trim() || answer.photo || photo || !question?.trim()) return null;
    return {goalId:goal,goal:labelFor(goal),criterion:goals[goal].criterion,question,answer:answer.text};
  }
  function resetCandidate(show = false) {
    exportedCandidate = null;
    $('candidateBox').hidden = !show;
    $('candidateBox').open = false;
    $('candidateTransfer').hidden = true;
    $('candidateInput').value = $('candidateOutput').value = $('candidateStatus').textContent = '';
  }
  function updateEvidenceForm() {
    const {row,goal} = editRow();
    $('evidenceCriterion').textContent = goal ? `${labelFor(goal)}：${goals[goal].criterion}` : '';
    $('evidenceFields').hidden = !goal;
    $('saveEvidence').disabled = !goal;
    $('removeEvidence').hidden = !row;
    $('evidenceNote').required = Boolean(goal);
    $('evidenceCondition').value = row?.condition || 'unknown'; $('evidenceVerdict').value = row?.verdict || 'insufficient';
    $('evidenceNote').value = row?.note || ''; $('evidencePattern').value = row?.pattern || ''; $('evidenceFresh').checked = row?.fresh === true;
    updateEvidenceOptions();
    $('evidenceError').textContent = ''; editStart = JSON.stringify(editValue());
    resetCandidate(Boolean(candidateSource()));
    editContext.index = $('evidenceItem').value; editContext.goal = goal;
  }
  function updateEvidenceOptions() {
    const {condition,verdict} = editValue();
    $('evidencePattern').disabled = verdict === 'insufficient' || condition !== 'independent';
    $('evidenceFresh').disabled = condition !== 'independent' || verdict !== 'met';
    if ($('evidencePattern').disabled) $('evidencePattern').value = '';
    if ($('evidenceFresh').disabled) $('evidenceFresh').checked = false;
  }
  function selectEvidenceItem(preferred) {
    const task = tasks[taskId], sub = getSubmission(classId,taskId,studentId), index = Number($('evidenceItem').value), a = activeAnswer(task,sub,index);
    if (!a) return;
    const [,prompt,photo] = task.questions[index];
    $('evidenceOriginal').innerHTML = `<p><b>题面：</b>${esc(prompt || '照片题')}</p>${photoFigure(photo)}<div class="original-answer"><b>学生原答</b>${originalAnswer(a)}</div>`;
    const suggested = task.goalIds?.[index] || baseGoals[taskId]?.[index];
    const unit = task.course?.unit || (Object.hasOwn(baseGoals,taskId) ? taskId : '');
    const options = Object.entries(goals).filter(([id,g]) => (!unit || unit === g.unit) && (!isRemoved(id) || rowsFor(taskId)[idFor(index,id)] || id === suggested)).map(([id,g]) => [id,`${units[g.unit]} / ${labelFor(id)}${rowsFor(taskId)[idFor(index,id)] ? '（已确认）' : id === suggested ? '（题目关联）' : ''}`]);
    setOptions('evidenceGoal',options,'请选择确实考查到的目标');
    $('evidenceGoal').value = options.some(([id])=>id===preferred) ? preferred : options.some(([id])=>id===suggested) ? suggested : '';
    updateEvidenceForm();
  }
  $('openEvidence').onclick = () => {
    if (!teacher() || !taskId) return;
    const task = tasks[taskId], sub = getSubmission(classId,taskId,studentId);
    const entries = taskLabels(task).flatMap((label,i) => activeAnswer(task,sub,i) ? [[String(i),label]] : []);
    if (!entries.length) return flash('这份答卷没有可确认的编号题作答。');
    editContext = {learner:learnerKey,task:taskId};
    $('evidenceContext').textContent = `${learners.get(learnerKey).label} · ${task.title}`;
    setOptions('evidenceItem',entries); selectEvidenceItem(); evidenceDlg.showModal();
  };
  $('evidenceItem').onchange = () => { if (canDiscard()) selectEvidenceItem(); else $('evidenceItem').value = editContext.index; };
  $('evidenceGoal').onchange = () => { if (canDiscard()) updateEvidenceForm(); else $('evidenceGoal').value = editContext.goal; };
  $('evidenceCondition').onchange = $('evidenceVerdict').onchange = updateEvidenceOptions;
  $('closeEvidence').onclick = () => { if (canDiscard()) evidenceDlg.close(); };
  evidenceDlg.oncancel = e => { if (!canDiscard()) e.preventDefault(); };
  evidenceDlg.onclose = () => { if (!evidenceDlg.open) { editContext = null; $('evidenceForm').reset(); resetCandidate(); for (const id of ['evidenceOriginal','evidenceContext','evidenceCriterion','evidenceItem','evidenceGoal','evidenceError']) $(id).replaceChildren(); } };
  const canWrite = () => teacher() && evidenceDlg.open && editContext?.learner === learnerKey && editContext?.task === taskId && $('evidenceItem').value === editContext.index && $('evidenceGoal').value === editContext.goal;
  const candidateAction = fn => () => {
    if (!canWrite() || !candidateSource()) return;
    try { fn(); }
    catch (e) { $('candidateStatus').textContent = e instanceof SyntaxError ? 'JSON 格式无效，请检查是否完整复制。' : e.message; }
  };
  const newRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
  $('prepareCandidate').onclick = candidateAction(() => {
    const requestId = newRequestId();
    const input = EvidenceCandidate.parseInput({requestId,...candidateSource()});
    exportedCandidate = null;
    editContext.requestId = requestId;
    $('candidateInput').value = JSON.stringify(input,null,2);
    $('candidateOutput').value = '';
    $('candidateTransfer').hidden = false;
    $('candidateStatus').textContent = '请逐项核对材料，题面和原答也可能含身份信息。';
  });
  $('candidateInput').oninput = () => {
    exportedCandidate = null;
    $('candidateOutput').value = '';
    $('candidateStatus').textContent = '材料已改动；需重新下载再调用模型。';
  };
  $('downloadCandidate').onclick = candidateAction(() => {
    const input = EvidenceCandidate.parseInput(JSON.parse($('candidateInput').value));
    const source = candidateSource();
    if (input.requestId !== editContext.requestId || ['goalId','goal','criterion'].some(k=>input[k] !== source[k])) throw new Error('不能修改请求编号、目标或判据。');
    if (!window.confirm('确认此材料为虚构或已获授权并完成脱敏？下载只保存在本地；运行模型工具会把材料发给 DeepSeek。')) return;
    input.requestId = editContext.requestId = newRequestId();
    $('candidateInput').value = JSON.stringify(input,null,2);
    $('candidateOutput').value = '';
    const url = URL.createObjectURL(new Blob([JSON.stringify(input,null,2)],{type:'application/json;charset=utf-8'}));
    const link = document.createElement('a'); link.href = url; link.download = 'evidence-input.json'; link.click();
    $('candidateOutput').value = '';
    setTimeout(() => URL.revokeObjectURL(url),1000);
    exportedCandidate = input;
    $('candidateStatus').textContent = '可用本地模型工具读取下载的文件，保持此窗口打开，然后贴回候选。';
  });
  $('applyCandidate').onclick = candidateAction(() => {
    if (!exportedCandidate) throw new Error('请先核对并下载当前材料。');
    const suggestion = EvidenceCandidate.parseResult(JSON.parse($('candidateOutput').value),exportedCandidate);
    const source = candidateSource();
    if (suggestion.quote !== null && !source.answer.includes(suggestion.quote)) throw new Error('候选引文也必须逐字出现在此处的学生原答中，请改由教师手动确认。');
    if ((editRow().row || JSON.stringify(editValue()) !== editStart) && !window.confirm('将替换当前表单草稿；已确认记录只有点击保存才会修改。继续？')) return;
    $('evidenceCondition').value = 'unknown';
    $('evidenceVerdict').value = suggestion.verdict;
    $('evidencePattern').value = ''; $('evidenceFresh').checked = false;
    $('evidenceNote').value = `${suggestion.quote === null ? '' : `原答「${suggestion.quote}」。`}${suggestion.reason}${suggestion.unknown === null ? '' : ` 未知：${suggestion.unknown}`}`;
    updateEvidenceOptions();
    $('candidateStatus').textContent = '仅填入草稿。请核对引文是否支持判断、确认作答条件，再决定是否保存。';
  });
  $('evidenceForm').onsubmit = e => {
    e.preventDefault();
    if (!canWrite()) return;
    const {index,goal} = editRow(), value = editValue();
    if (!Object.hasOwn(goals,goal) || !value.note || !activeAnswer(tasks[taskId],getSubmission(classId,taskId,studentId),index)) { $('evidenceError').textContent = '请选择确实考查到的目标，并填写可核对的观察依据。'; return; }
    const k = recordKey(classId,taskId,studentId);
    (db.diagnosisEvidence[k] ||= {})[idFor(index,goal)] = {index,goal,...value};
    refreshLearningDashboard();
    const kept = commit(); selectEvidenceItem(goal);
    flash(kept ? '已保存逐题证据，诊断会重新汇总' : '已记录在本页，刷新后不保留');
  };
  $('removeEvidence').onclick = () => {
    if (!canWrite()) return;
    const {index,goal,row} = editRow();
    if (!row || !window.confirm('确定移除这条已确认的证据？不会改动原答或反馈。')) return;
    delete rowsFor(taskId)[idFor(index,goal)]; const kept = commit(); selectEvidenceItem(goal);
    refreshLearningDashboard();
    flash(kept ? '已移除逐题证据' : '仅在本页移除，刷新后可能恢复');
  };
}
