'use strict';

const $ = id => document.getElementById(id);
const nodes = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = String(text);
  if (className) el.className = className;
  return el;
};
const p = (text, className) => nodes('p', text, className);
const heading = (text, tag = 'h3') => nodes(tag, text);
const box = (className = 'row', ...children) => {
  const el = nodes('div', null, className);
  el.append(...children);
  return el;
};
const original = value => p(value === '' || value == null ? '（空白）' : value, 'original');
const list = value => Array.isArray(value) ? value : [];
const records = (rows, render, empty) => rows.length ? box('rows', ...rows.map(render)) : p(empty, 'muted');
const details = (title, ...children) => {
  const el = nodes('details', null, 'row');
  el.append(nodes('summary', title), ...children);
  return el;
};
const query = params => `?${new URLSearchParams(params)}`;
const display = value => value == null || value === '' ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value);
const conditions = {independent: '独立完成', supported: '有提示或帮助', unknown: '不清楚'};
const results = {met: '达到判据', gap: '尚未达到', insufficient: '暂无法判断'};
const states = {
  pending: '待处理', queued: '排队中', running: '处理中', processing: '处理中',
  ready: '已生成', done: '已处理', succeeded: '已完成', failed: '生成失败', dead: '重试已停止',
  confirmed: '已记录', reviewed: '已记录', unreviewed: '暂无判断', needs_review: '暂无判断',
  blank: '空白作答', disabled: '自动判断未启用',
  ...results, unknown: '未知',
  stable: '本轮达标', observed: '观察到独立做到', supported: '提示后做到', superseded: '已被新版本替代',
};
const translated = (mapping, key) => Object.hasOwn(mapping, key) ? mapping[key] : display(key);
const draftSource = mode => mode === 'mock' ? '本机模拟（未调用模型）' : mode === 'deepseek' ? 'DeepSeek 模型' : 'AI';
const questionOutcomes = {met: '正确', gap: '有误', insufficient: results.insufficient};
const sources = {teacher: '教师修改', automatic: '自动判断', provider: 'AI 判断', deepseek: 'DeepSeek 模型', mock: '本机模拟（未调用模型）', system: '系统判断'};
const judgmentSource = (source, fallback = '自动判断') => Object.hasOwn(sources, source) ? sources[source] : fallback;
const judgmentLabel = (state, result, outcomes = results) => Object.hasOwn(outcomes, result)
  ? outcomes[result] : state ? translated(states, state) : '暂无判断';
function verdict(text, result, source) {
  const badge = nodes('span', text, 'grading-badge');
  if (result) badge.dataset.result = result;
  return box('grading-verdict', badge, ...(source ? [nodes('span', source, 'muted')] : []));
}

let session = null;
let membership = null;
let platform = null;
let materials = null;
let goals = [];
let goalCatalog = new Map();
let goal = '';
let selectedUnits = null, allUnits = false;
let studentId = 0;
let revision = 0;
let evidenceRequest = 0;
let assignmentRequest = 0;
let selectionRequest = 0;
let reviewRequest = 0;
const active = (who, view = revision) => session === who && revision === view;

class APIError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
async function api(path, body, binary = false) {
  if (!session?.token) throw new Error('请先登录。');
  const headers = {Authorization: `Bearer ${session.token}`};
  return request(path, body, headers, session.abort.signal, binary);
}
async function request(path, body, headers = {}, signal, binary = false) {
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers, cache: 'no-store',
    body: body === undefined ? undefined : JSON.stringify(body), signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const message = [data?.error, data?.message].find(value => typeof value === 'string');
    throw new APIError(message || `请求失败（${response.status}）。`, response.status);
  }
  return binary ? response.blob() : response.json();
}
function notify(text = '', error = false) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
  $('notice').classList.toggle('error', error);
}
function report(error) {
  if (error.name === 'AbortError') return;
  if (error.status === 401) logout();
  notify(error instanceof TypeError ? '无法连接本机服务，请检查服务后重试。' : error.message, true);
}
async function run(control, fn) {
  const who = session;
  notify();
  const view = revision;
  if (control) control.disabled = true;
  try { await fn(); }
  catch (error) { if (active(who, view)) report(error); }
  finally { if (control) control.disabled = false; }
}
function button(text, fn, {id, kind = 'secondary'} = {}) {
  const el = nodes('button', text, kind);
  el.type = 'button';
  if (id) el.id = id;
  el.addEventListener('click', () => void run(el, fn));
  return el;
}
function submit(text, id) {
  const el = nodes('button', text);
  el.type = 'submit';
  if (id) el.id = id;
  return el;
}
function onSubmit(form, fn) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    void run(event.submitter, fn).finally(() => { delete form.dataset.saving; });
  });
}
function options(select, entries, current) {
  select.replaceChildren(...entries.map(([value, label]) => {
    const option = nodes('option', label);
    option.value = String(value);
    return option;
  }));
  if (entries.some(([value]) => String(value) === String(current))) select.value = String(current);
  select.disabled = !entries.length;
}
function field(id, label, {value, multiline, entries, max, required} = {}) {
  const input = nodes(entries ? 'select' : multiline ? 'textarea' : 'input');
  input.id = id;
  if (entries) options(input, entries, value);
  else if (value != null) input.value = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (max) input.maxLength = max;
  input.required = Boolean(required);
  const caption = nodes('label', label);
  caption.htmlFor = id;
  return {input, wrap: box('field', caption, input)};
}
function check(id, label, checked = false) {
  const input = nodes('input');
  input.type = 'checkbox';
  input.id = id;
  input.checked = checked;
  const caption = nodes('label', null, 'check');
  caption.append(input, nodes('span', label));
  return {input, wrap: caption};
}
const knowledgeLabel = row => [row.grade, row.unit].filter(Boolean).join(' · ') || '未分类';
const knowledgeKey = row => JSON.stringify([row.grade ?? '', row.unit ?? '']);
function unitCatalog() {
  const units = new Map();
  for (const row of goalCatalog.values()) {
    const key = knowledgeKey(row);
    if (!units.has(key)) units.set(key, {key, label: knowledgeLabel(row), unit: row.unit, goals: []});
    units.get(key).goals.push(row);
  }
  return units;
}
function selectedUnitRows() {
  return [...unitCatalog().values()].filter(unit => selectedUnits?.has(unit.key));
}
function syncUnitPicker() {
  const units = selectedUnitRows();
  const control = $('unit-picker');
  control.textContent = allUnits && units.length ? `全部单元（${units.length}）`
    : units.length === 1 ? units[0].label : units.length ? `已选 ${units.length} 个单元` : '选择单元';
  control.title = units.map(unit => unit.label).join('、');
  control.disabled = !goalCatalog.size;
}
const unitDialog = $('unit-dialog');
let pendingAllUnits = false;
const unitChecks = () => [...$('unit-choices').querySelectorAll('input')];
function updateUnitCount() {
  const checks = unitChecks();
  const count = checks.filter(input => input.checked).length;
  $('unit-count').textContent = `已选 ${count} / ${checks.length} 个单元`;
}
function closeUnitDialog() {
  if (unitDialog.open) unitDialog.close('cancel');
}
$('unit-picker').addEventListener('click', () => {
  pendingAllUnits = allUnits;
  $('unit-choices').replaceChildren(...[...unitCatalog().values()].map((unit, i) => {
    const {input, wrap} = check(`unit-choice-${i}`, unit.label, selectedUnits?.has(unit.key));
    input.value = unit.key;
    return wrap;
  }));
  updateUnitCount();
  unitDialog.returnValue = '';
  unitDialog.showModal();
});
$('unit-all').addEventListener('click', () => {
  pendingAllUnits = true;
  unitChecks().forEach(input => { input.checked = true; });
  updateUnitCount();
});
$('unit-clear').addEventListener('click', () => {
  pendingAllUnits = false;
  unitChecks().forEach(input => { input.checked = false; });
  updateUnitCount();
});
$('unit-choices').addEventListener('change', () => {
  const checks = unitChecks();
  pendingAllUnits = checks.length > 1 && checks.every(input => input.checked);
  updateUnitCount();
});
unitDialog.addEventListener('close', () => {
  if (unitDialog.returnValue !== 'apply') return;
  selectedUnits = new Set(unitChecks().filter(input => input.checked).map(input => input.value));
  allUnits = pendingAllUnits;
  syncUnitPicker();
  $('assignment-panel').hidden = true;
  void run(null, renderSelection);
});
function syncGoalFilters(knowledgeView, selectedKnowledge) {
  const rows = [...goalCatalog.values()];
  const units = new Map(rows.map(row => [knowledgeKey(row), knowledgeLabel(row)]));
  const current = goalCatalog.get(goal);
  options($('knowledge-select'), [...units], selectedKnowledge ?? (current && knowledgeKey(current)));
  const knowledge = $('knowledge-select').value;
  const visible = knowledgeView ? rows.filter(row => knowledgeKey(row) === knowledge) : rows;
  options($('goal-select'), visible.map(row => [row.goal, knowledgeView ? row.title || row.goal : `${knowledgeLabel(row)} · ${row.title || row.goal}`]), goal);
}
const screenButtons = [...document.querySelectorAll('[data-screen]')];
function showScreen(name, focus = false) {
  for (const button of screenButtons) {
    const selected = name === button.dataset.screen;
    const panel = $(button.getAttribute('aria-controls'));
    panel.hidden = !selected;
    if (selected) {
      button.setAttribute('aria-current', 'page');
      const filters = $('view-filters');
      if (filters.parentElement !== panel) panel.querySelector('.page-heading').after(filters);
      const knowledgeView = name === 'standards';
      $('knowledge-filter').hidden = !knowledgeView;
      $('goal-filter').hidden = !knowledgeView;
      $('unit-filter').hidden = knowledgeView;
      filters.hidden = name === 'review';
      $('student-filter').hidden = knowledgeView;
      syncGoalFilters(knowledgeView);
      if (!knowledgeView) $('rubric-disclosure').open = false;
      if (focus) panel.querySelector('h2').focus();
    } else button.removeAttribute('aria-current');
  }
}
for (const control of screenButtons) control.addEventListener('click', () => {
  closeReinforcement();
  $('evidence-panel').hidden = true;
  $('evidence-editor').replaceChildren();
  $('queue-panel').hidden = false;
  evidenceRequest++;
  showScreen(control.dataset.screen);
});
function logout() {
  session?.abort.abort();
  session = null;
  membership = platform = materials = null;
  goals = [];
  goalCatalog.clear();
  goal = '';
  selectedUnits = null;
  allUnits = false;
  closeUnitDialog();
  if ($('original-dialog').open) $('original-dialog').close();
  $('original-paper').replaceChildren();
  studentId = 0;
  closeReinforcement();
  $('review-assignment').replaceChildren();
  $('review-assignment').disabled = true;
  revision++;
  for (const name of ['identity', 'membership', 'knowledge-select', 'goal-select', 'student-select', 'overview', 'queue', 'standards', 'unit-knowledge', 'unit-objectives', 'goal-summary', 'goal-create', 'learning', 'assignment', 'evidence-editor', 'student-assignments']) $(name).replaceChildren();
  $('assignment-progress').replaceChildren();
  $('progress-status').value = 'all';
  $('progress-status').onchange = null;
  for (const name of ['workspace', 'session', 'teacher-view', 'student-view', 'assignment-panel', 'evidence-panel']) $(name).hidden = true;
  $('login-panel').hidden = false;
  $('token').value = '';
  ($('demo-accounts').querySelector('button:not(:disabled)') || $('token')).focus();
  notify();
}
$('logout').addEventListener('click', logout);
async function login(token) {
  const who = session = {token, abort: new AbortController()};
  try {
    who.user = await api('/me');
    if (session !== who) return;
    who.memberships = list(who.user.memberships).filter(m => ['teacher', 'student'].includes(m.role));
    $('identity').textContent = who.user.name;
    options($('membership'), who.memberships.map((m, i) => [i, `${m.name} · ${m.role === 'teacher' ? '教师' : '学生'}`]));
    $('login-panel').hidden = true;
    $('workspace').hidden = $('session').hidden = false;
    await switchMembership();
  } catch (error) {
    if (session !== who) return;
    if (!who.user) logout();
    report(error);
  }
}
onSubmit($('login-form'), async () => {
  const token = $('token').value.trim();
  $('token').value = '';
  if (token) await login(token);
});
async function loadDemoAccounts() {
  const host = $('demo-accounts');
  $('login-help').textContent = '正在加载演示账号…';
  host.replaceChildren();
  try {
    const accounts = await request('/demo-login');
    $('login-help').textContent = '点击演示账号即可登录，无需口令。';
    const controls = accounts.map(({id, name}) => button(name, async () => {
      for (const control of controls) control.disabled = true;
      try {
        const {token} = await request('/demo-login', {id});
        await login(token);
      } finally {
        for (const control of controls) control.disabled = false;
        if (!session) controls.find(control => control.textContent === name)?.focus();
      }
    }));
    host.replaceChildren(...controls);
  } catch (error) {
    if (error.status === 404) {
      $('login-help').textContent = '请输入登录令牌。';
      $('login-form').hidden = false;
    } else {
      $('login-help').textContent = '无法加载演示账号，请重试。';
      host.append(button('重新加载', loadDemoAccounts));
    }
  }
}
void loadDemoAccounts();
$('membership').addEventListener('change', () => void switchMembership().catch(report));
$('refresh').addEventListener('click', () => void run($('refresh'), () => loadView()));

async function switchMembership() {
  showScreen('review');
  membership = session?.memberships[Number($('membership').value)];
  goal = '';
  selectedUnits = null;
  allUnits = false;
  closeUnitDialog();
  studentId = 0;
  $('review-assignment').replaceChildren();
  await loadView();
}
async function loadView() {
  const view = ++revision;
  const who = session;
  notify();
  closeReinforcement();
  $('assignment-progress').replaceChildren();
  $('assignment-panel').hidden = $('evidence-panel').hidden = true;
  $('queue-panel').hidden = false;
  $('review-assignment').disabled = true;
  $('assignment').replaceChildren();
  $('evidence-editor').replaceChildren();
  $('teacher-view').hidden = membership?.role !== 'teacher';
  $('student-view').hidden = membership?.role !== 'student';
  if (!membership) { notify('该账号没有可用的班级身份。'); return; }
  const classId = membership.id;
  $('student-assignments').replaceChildren();
  try {
    if (membership.role === 'student') {
      $('student-assignments').replaceChildren(p('正在加载作业…'));
      const data = await api('/student/assignments');
      if (active(who, view)) renderStudent(list(data));
      return;
    }
    $('overview').replaceChildren(p('正在加载班级…'));
    goalCatalog.clear();
    for (const id of ['queue', 'standards', 'learning', 'goal-create', 'student-select']) $(id).replaceChildren();
    syncGoalFilters(!$('screen-standards').hidden);
    syncUnitPicker();
    $('unit-knowledge').replaceChildren(p('正在加载单元知识…', 'muted'));
    $('unit-objectives').replaceChildren(p('正在加载单元学习目标…', 'muted'));
    $('goal-summary').replaceChildren(p('正在加载学习目标…', 'muted'));
    $('rubric-disclosure').hidden = true;
    const [nextPlatform, nextMaterials, versions] = await Promise.all([
      api(`/teacher/platform/${classId}`), api(`/teacher/classes/${classId}/materials`), api(`/teacher/goals/${classId}`),
    ]);
    if (!active(who, view)) return;
    platform = nextPlatform;
    materials = nextMaterials;
    goals = Array.isArray(versions) ? versions : list(versions.goals ?? versions.versions);
    for (const row of [...list(platform.goals), ...goals]) {
      if (!goalCatalog.has(row.goal) || goalCatalog.get(row.goal).version < row.version) goalCatalog.set(row.goal, row);
    }
    syncGoalFilters(!$('screen-standards').hidden);
    goal = $('goal-select').value;
    const units = unitCatalog();
    if (allUnits) selectedUnits = new Set(units.keys());
    else if (selectedUnits === null) selectedUnits = new Set([...units.keys()].slice(0, 1));
    else selectedUnits = new Set([...selectedUnits].filter(key => units.has(key)));
    syncUnitPicker();
    options($('student-select'), list(materials.students).map(row => [row.id, row.name]), studentId);
    studentId = Number($('student-select').value);
    const papers = new Map(list(platform.assignments).map(row => [row.id, row.title]));
    options($('review-assignment'), [...papers], $('review-assignment').value);
    options($('review-assignment'), [...papers], $('review-assignment').value || list(platform.assignments).find(row=>row.submitted)?.id);
    await Promise.all([loadReview(), renderSelection()]);
  } catch (error) { if (active(who, view)) report(error); }
}
function selectGoal(selected) {
  if (goal === selected) return;
  goal = selected;
  $('rubric-disclosure').open = false;
  renderStandards();
}
$('goal-select').addEventListener('change', () => selectGoal($('goal-select').value));
$('knowledge-select').addEventListener('change', () => {
  syncGoalFilters(true, $('knowledge-select').value);
  selectGoal($('goal-select').value);
});
$('student-select').addEventListener('change', () => {
  studentId = Number($('student-select').value);
  $('assignment-panel').hidden = true;
  void run(null, renderSelection);
});
$('review-assignment').addEventListener('change', () => void run(null, loadReview));

async function loadReview() {
  const who = session, view = revision, request = ++reviewRequest;
  const id = $('review-assignment').value, host = $('queue');
  const stillHere = () => active(who, view) && request === reviewRequest;
  if (!id) { host.replaceChildren(p('本班还没有已发布的作业。', 'muted')); return; }
  host.replaceChildren(p('正在汇总全班作答…', 'muted'));
  try {
    const path = `/teacher/assignment-review/${id}`;
    const data = await api(path);
    if (stillHere()) paintReview(data, path);
  } catch (error) {
    if (!stillHere()) return;
    host.replaceChildren(p('暂时无法加载讲评。', 'muted'), button('重试', loadReview));
    report(error);
  }
}

async function renderSelection() {
  const currentSelection = ++selectionRequest;
  const who = session, view = revision, classId = membership.id, student = studentId;
  const units = selectedUnitRows();
  renderOverview(units);
  renderStandards();
  const host = $('learning');
  if (!units.length || !student) {
    host.replaceChildren(p('请选择单元和学生。', 'muted'));
    return;
  }
  const stillHere = () => active(who, view) && selectionRequest === currentSelection;
  const lanes = units.map(unit => {
    const targets = unit.goals.map(row => ({row, host: box('learning-target-content', p('正在加载记录…', 'muted'))}));
    return {targets, panel: box('learning-unit', heading(unit.label), ...targets.map(({row, host}) => {
      const target = details(row.title || row.goal, host);
      target.open = unit.goals.length === 1 || row.goal === goal;
      return target;
    }))};
  });
  host.replaceChildren(...lanes.map(lane => lane.panel));
  const targets = lanes.flatMap(lane => lane.targets);
  const params = row => query({studentId: student, goal: row.goal});
  await Promise.all(targets.map(async ({row, host}, i) => {
    try {
      const data = await api(`/teacher/learning/${classId}${params(row)}`);
      if (stillHere()) renderLearning(data, host, row.goal, i ? `-${i}` : '');
    } catch (error) {
      if (stillHere()) { host.replaceChildren(p('加载失败，请刷新数据后重试。')); report(error); }
    }
  }));
}
function renderOverview(units) {
  const classId = membership.id;
  const learners = new Map(list(materials.students).map(row => [row.id, row.name]));
  const goalKeys = new Set(units.flatMap(unit => unit.goals.map(row => row.goal)));
  const grouped = new Map();
  for (const row of list(platform.assignments)) {
    if (studentId && row.student_id !== studentId) continue;
    if (!grouped.has(row.recipient_id)) grouped.set(row.recipient_id, {row, units: new Set(), matches: false});
    const entry = grouped.get(row.recipient_id);
    entry.units.add(row.unit);
    entry.matches ||= goalKeys.has(row.goal);
  }
  const assignments = [...grouped.values()].filter(entry => entry.matches);
  $('overview').replaceChildren(units.length && learners.has(studentId)
    ? assignmentGenerator(classId, studentId, learners.get(studentId), units) : p('请选择单元和学生以生成作业。', 'muted'));
  const filter = $('progress-status');
  const paint = () => {
    const visible = assignments.filter(({row}) => filter.value === 'all' || (row.submitted ? 'submitted' : 'pending') === filter.value);
    $('assignment-progress').replaceChildren(records(visible, ({row, units}) => {
    const status = row.submitted ? 'submitted' : 'pending';
    return box(`row assignment-line assignment-${status}`,
      box('assignment-line-heading', heading(row.title, 'h4'),
        nodes('span', row.submitted ? '已作答' : '未作答', 'assignment-status')),
      p(`${learners.get(row.student_id) || '学生 ' + row.student_id} · ${[...units].join('、')}`),
      button('查看作业与反馈', () => openAssignment(row.id, row.recipient_id)));
    }, assignments.length ? '没有符合当前作答状态的作业。' : '所选单元暂无作业。'),
    ...(list(platform.jobs).some(row => row.state === 'failed' && row.count > 0) ? [box('chunk', button('重试失败的分析', async () => {
      const who = session, view = revision;
      await api(`/teacher/retry/${classId}`, {});
      if (!active(who, view)) return;
      await loadView();
      if (session === who && membership?.id === classId && !$('notice').classList.contains('error')) notify('已重试失败的分析。');
    }, {id: 'retry-jobs', kind: 'secondary'}))] : []));
  };
  filter.onchange = paint;
  paint();
}
const reviewOutcomes = {met:'正确', gap:'有误', insufficient:'暂无法判断', blank:'空白', pending:'待判断', failed:'判断失败', disabled:'未启用判断'};
const reviewCounts = (counts, empty = '暂无作答') => Object.entries(counts)
  .filter(([,count]) => count > 0).map(([key,count]) => `${reviewOutcomes[key]} ${count}`).join(' · ') || empty;
function reviewSample(row, status = false) {
  const trigger = button('查看本题判断', () => openEvidence(row.submissionId, row.position, trigger));
  return box('class-review-sample', p(`${row.name}${status ? ` · ${reviewOutcomes[row.outcome]}` : ''}`, 'record-meta'),
    original(row.original), trigger);
}
function paintReview(data, path) {
  const host = $('queue');
  const overview = p(`已交 ${data.submitted} / ${data.assigned} 人 · 未交 ${data.assigned - data.submitted} 人`, 'queue-count');
  const refresh = button('更新讲评', loadReview, {kind:'secondary'});
  if (!data.submitted) { host.replaceChildren(box('actions', overview, refresh), p('还没有学生提交。', 'muted')); return; }
  const groupCard = group => box('class-review-item', heading(`第 ${group.position} 题 · ${group.count} 人`, 'h4'),
    p(group.basis === 'observation' ? group.observation : '这些作答原文相同，且当前判断均为有误。'),
    details('查看代表作答', ...group.samples.map(row => reviewSample(row))));
  const lead = data.common.slice(0,3);
  const common = box('class-review-section', heading('共性错法', 'h3'),
    ...(lead.length ? lead.map(groupCard) : [p('暂未发现可归为一组的错法。', 'muted')]));
  if (data.common.length > lead.length) {
    const more = details(`其余 ${data.common.length - lead.length} 组共性错法`);
    more.addEventListener('toggle', () => { if (more.open && more.childElementCount === 1) more.append(...data.common.slice(lead.length).map(groupCard)); });
    common.append(more);
  }
  const priority = box('class-review-section', heading('优先核对', 'h3'),
    p(data.uncertain ? `有 ${data.uncertain} 条自动判断拿不准，先列 ${data.priority.length} 条供抽查；不计为错题。` : '暂无需要优先核对的作答。', 'muted'),
    ...data.priority.map(row => {
      const entry = details(`第 ${row.position} 题 · ${row.name} · 暂无法判断`,
        ...(row.observation ? [p(row.observation)] : []), reviewSample(row));
      entry.classList.add('class-review-item');
      return entry;
    }));
  const questions = details('按题查看作答', ...data.questions.map(q => {
    const host = box('class-review-answers');
    let offset = 0;
    const load = async () => {
      const page = await api(`${path}${query({position:q.position,offset})}`);
      if (!host.isConnected) return;
      host.querySelector('button[data-review-more]')?.remove();
      host.append(...page.rows.map(row => reviewSample(row, true)));
      offset = page.next;
      if (offset !== null) host.append(pageButton('加载更多作答'));
    };
    const pageButton = label => {
      const control = button(label, load);
      control.dataset.reviewMore = '';
      return control;
    };
    host.append(pageButton('查看本题作答'));
    const item = details(`第 ${q.position} 题 · ${reviewCounts(q.counts)}`, p(q.prompt, 'question-prompt'), host);
    item.classList.add('class-review-item');
    return item;
  }));
  questions.classList.add('class-review-section');
  host.replaceChildren(box('actions', overview, refresh), p(reviewCounts(data.totals)),
    p(`只统计每人最近一次提交。${data.mock ? '含模拟判断。' : ''}`, 'muted'), common, priority, questions);
}
const standardFields = {grade: '年级', unit: '单元', title: '学习目标', criteria: '课堂原答判定规则（工作台）', national: '国家课程标准', local: '地方作业管理参考', scope: '适用范围'};
const draftFields = ['criteria', 'national', 'local', 'scope'];
function standardContent(row) {
  const source = (key, title) => {
    const lines = display(row[key]).split('\n').map(line => line.trim()).filter(Boolean);
    return box('standard-block', heading(title, 'h5'), ...lines.map(line => {
      if (/^https:\/\/\S+$/.test(line)) {
        const url = URL.parse(line);
        if (url?.protocol === 'https:' && !url.username && !url.password) {
          const link = nodes('a', `查看原文（${url.hostname}）`);
          link.href = url.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          const holder = p();
          holder.append(link);
          return holder;
        }
      }
      return p(line);
    }));
  };
  return [p(`${display(row.grade)} · ${display(row.unit)}`, 'muted'),
    source('national', standardFields.national), source('local', standardFields.local),
    box('standard-block', heading(standardFields.criteria, 'h5'),
      ...display(row.criteria).split('\n').filter(Boolean).map(line => p(line.replace(/^证据不足(?=[:：])/, results.insufficient)))),
    p(`适用范围：${display(row.scope)}`, 'muted')];
}
function standardDetails(row) {
  return box('row', heading(`${row.title || row.goal} · 版本 ${row.version}`, 'h4'), ...standardContent(row));
}
function renderUnitKnowledge(row) {
  const host = $('unit-knowledge');
  const objectives = $('unit-objectives');
  const unit = row && list(platform.unitKnowledge).find(item => knowledgeKey(item) === knowledgeKey(row));
  if (!unit) {
    host.replaceChildren(p(row ? '此单元暂未收录已核验的课程标准知识条目。' : '暂无可查看的单元。', 'muted'));
    objectives.replaceChildren(p('暂未收录依据课标整理的单元学习目标。', 'muted'));
    return;
  }
  const points = nodes('ol');
  for (const {title, description} of unit.points) {
    const item = nodes('li');
    item.append(nodes('strong', title), p(description));
    points.append(item);
  }
  const sources = nodes('ul');
  for (const {label, url} of unit.sources) {
    const link = nodes('a', label);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const item = nodes('li');
    item.append(link);
    sources.append(item);
  }
  const excerpts = nodes('blockquote');
  excerpts.append(...unit.excerpts.map(text => p(text)));
  host.replaceChildren(p(`${knowledgeLabel(unit)} · 教育部《义务教育数学课程标准（2022年版）》`, 'muted'),
    p('第四部分「课程内容」· 初中「数与代数」·「方程与方程组」原文节选', 'muted'), excerpts, sources);
  objectives.replaceChildren(p('根据课标整理：学完本单元，学生应当会什么。', 'muted'), points);
}
function renderStandards() {
  const classId = membership.id;
  const versions = [...list(platform.goals), ...goals].filter(row => row.goal === goal && row.version != null);
  const rows = [...new Map(versions.map(row => [row.version, row])).values()].sort((a, b) => b.version - a.version);
  const latest = rows[0];
  renderUnitKnowledge(latest);
  const draft = list(platform.standardDrafts).find(row => row.goal === goal);
  const disclosure = $('rubric-disclosure');
  disclosure.hidden = !latest;
  $('goal-summary').replaceChildren(...(latest ? [
    heading(`当前作业观察目标：${latest.title || latest.goal}`),
    p(draft ? '这是工作台从单元内容中选取的观察目标，不代表整个单元。系统已内置对应判据，实际判定以本班当前版本为准。' : '这是本班设定的观察目标，系统按关联的判据进行判断。', 'muted'),
  ] : [p('本班暂无学习目标。', 'muted')]));
  const editor = (base = null) => {
    const id = base ? 'standard-update' : 'standard-create';
    const form = nodes('form');
    form.id = `${id}-form`;
    const key = field(`${id}-goal`, '目标编号', {value: base?.goal, required: true});
    key.input.readOnly = Boolean(base);
    const limits = {grade: 40, unit: 100, title: 160, criteria: 2000, national: 400, local: 400, scope: 300};
    const fields = Object.entries(standardFields).map(([name, label]) => [name, field(`${id}-${name}`, label,
      {value: base?.[name], multiline: ['criteria', 'national', 'local', 'scope'].includes(name), required: name !== 'local', max: limits[name]})]);
    form.append(key.wrap, ...fields.map(([, control]) => control.wrap), submit(base ? '保存新版本' : '创建学习目标'));
    onSubmit(form, async () => {
      const who = session, view = revision;
      const payload = {goal: key.input.value.trim(), baseVersion: base?.version ?? 0,
        ...Object.fromEntries(fields.map(([name, control]) => [name, control.input.value.trim()]))};
      await api(`/teacher/standards/${classId}`, payload);
      if (!active(who, view)) return;
      goal = payload.goal;
      await loadView();
      if (session === who && membership?.id === classId && !$('notice').classList.contains('error')) notify('学习目标判据已保存，原有版本不会被修改。');
    });
    return {panel: details(base ? '从当前版本修订判据' : '创建学习目标',
      form), fields, form};
  };
  const contents = [];
  if (latest) {
    const update = editor(latest);
    contents.push(standardDetails(latest));
    if (draft && draftFields.some(name => latest[name] !== draft[name])) {
      const load = button('载入草稿到修订表单', () => {
        if (update.form.dataset.saving) return;
        const changed = update.fields.some(([name, {input}]) => draftFields.includes(name) && input.value !== latest[name]);
        if (changed && !window.confirm('载入会替换表单中尚未保存的判据、出处和范围。继续吗？')) return;
        for (const [name, {input}] of update.fields) if (draftFields.includes(name)) input.value = draft[name];
        update.panel.open = true;
        $('standard-update-criteria').focus();
        notify('已载入草稿，尚未保存。当前版本和历史记录不变。');
      });
      contents.push(details('查看系统内置默认判据与已核验来源',
        p('可先核对原文。载入只填入判据、出处和范围，不改变目标名称；是否采用由教师决定。', 'muted'),
        ...standardContent(draft), load));
    }
    contents.push(update.panel);
  }
  if (rows.length > 1) contents.push(details('查看早期版本（只读）', records(rows.slice(1), standardDetails, '没有早期版本。')));
  $('standards').replaceChildren(...(latest ? [box('rows', ...contents)] : []));
  $('goal-create').replaceChildren(editor().panel);
}

function evidenceBody(row, historical = false) {
  const automatic = row.source != null && !['teacher', 'system'].includes(row.source);
  const source = automatic ? judgmentSource(row.source) : row.source === 'system' ? '' : '教师记录';
  return box('evidence-body',
    box('evidence-part', heading('题目', 'h5'), p(row.prompt), heading('学生作答', 'h5'), original(row.original)),
    box('evidence-part', heading(automatic ? '自动分析' : '判断说明', 'h5'), p(display(row.observation)),
      ...(row.quote && row.quote !== row.original ? [p('原答引文', 'record-meta'), original(row.quote)] : [])),
    ...(source ? [p(historical ? `${source} · 作答条件：${translated(conditions, row.condition)}${row.novel ? ' · 新情境' : ''} · 判据版本 ${display(row.version)}` : source, 'record-meta')] : []),
    ...(!historical && row.submission_id && row.position ? [similarGenerator(membership.id, studentId, learnerName(studentId), row.submission_id, row.position)] : []));
}
const learningAnswerOutcome = row => !row.original?.trim() ? 'blank' : row.result;
function learningAnswerHistory(evidence, history, unjudged, suffix) {
  const assignments = new Map();
  const byId = new Map(history.map(row => [row.id, row]));
  const effective = new Set(evidence.map(row => row.id));
  for (const row of [...evidence, ...unjudged]) byId.set(row.id, row);
  for (const row of byId.values()) {
    if (!assignments.has(row.assignment_id)) assignments.set(row.assignment_id, {title: row.title, questions: new Map()});
    const {questions} = assignments.get(row.assignment_id);
    if (!questions.has(row.position)) questions.set(row.position, []);
    questions.get(row.position).push(row);
  }
  if (!assignments.size) return p('暂无作答记录。', 'muted');
  const outcomes = {...questionOutcomes, blank: '未作答'};
  const type = field(`learning-answer-type${suffix}`, '题型', {entries: [['', '全部题型'], ...Object.entries(paperTypes), ['unknown', '未标注']]});
  const result = field(`learning-answer-result${suffix}`, '作答结果', {entries: [['', '全部结果'], ...Object.entries(outcomes)]});
  const status = p('', 'muted learning-answer-status');
  status.setAttribute('role', 'status');
  const groups = [...assignments.entries()].sort(([a], [b]) => b - a).map(([, {title, questions}]) => {
    const items = [...questions.entries()].sort(([a], [b]) => a - b).map(([position, records]) => {
      const [row, ...older] = records.sort((a, b) => b.submission_id - a.submission_id ||
        Number(effective.has(b.id)) - Number(effective.has(a.id)) || b.version - a.version ||
        Number(typeof b.id === 'number') - Number(typeof a.id === 'number') || (Number(b.id) || 0) - (Number(a.id) || 0));
      const outcome = learningAnswerOutcome(row);
      const badge = nodes('span', outcomes[outcome], 'grading-badge');
      badge.dataset.result = outcome;
      const question = nodes('details', null, 'evidence-record');
      const summary = nodes('summary');
      summary.append(nodes('span', `第 ${position} 题 · ${paperMark(paperTypes, row.question_type)}`, 'evidence-title'), badge);
      question.append(summary, evidenceBody(row), ...(older.length ? [details(`以往作答与判断 · ${older.length} 条`, ...older.map(item =>
        details(`第 ${display(item.round)} 轮 · ${outcomes[learningAnswerOutcome(item)]}`, evidenceBody(item, true))))] : []));
      return {question, outcome, type: row.question_type ?? 'unknown'};
    });
    const count = nodes('span', '', 'learning-assignment-count');
    const panel = nodes('details', null, 'learning-answer-assignment');
    const summary = nodes('summary');
    summary.append(nodes('span', title || '作业'), count);
    panel.append(summary, box('evidence-list', ...items.map(item => item.question)));
    return {panel, count, items};
  });
  const refresh = () => {
    let papers = 0, questions = 0;
    for (const group of groups) {
      let visible = 0;
      for (const item of group.items) {
        item.question.hidden = Boolean((type.input.value && item.type !== type.input.value) || (result.input.value && item.outcome !== result.input.value));
        if (!item.question.hidden) visible++;
      }
      group.panel.hidden = !visible;
      group.count.textContent = `${visible === group.items.length ? visible : `${visible} / ${group.items.length}`} 题`;
      if (visible) papers++;
      questions += visible;
    }
    status.textContent = papers ? `${papers} 份作业 · ${questions} 道题` : '没有符合筛选条件的题目。';
  };
  type.input.addEventListener('change', refresh);
  result.input.addEventListener('change', refresh);
  refresh();
  const panel = details(`作答记录 · ${groups.length} 份作业`, box('learning-answer-filters', type.wrap, result.wrap), status,
    box('learning-answer-assignments', ...groups.map(group => group.panel)));
  panel.className = 'learning-disclosure learning-answer-history';
  return panel;
}
function learningSummary(row) {
  const summary = row?.summary;
  return row?.source === 'automatic'
    ? summary?.replace(/仅依据本次作答，不代表能独立做到或已掌握整个单元。$/, '')
    : summary;
}
function judgmentRecord(row) {
  return box('row judgment-record', heading(translated(states, row.state), 'h4'),
    p(judgmentSource(row.source, '历史记录'), 'record-meta'), p(learningSummary(row)),
    ...(row.reason && row.source == null ? [p(`判断理由：${row.reason}`)] : []));
}
function watchGrading(host, read, update, unavailable = () => host.append(p('暂时无法更新自动判断。原答已保存，请稍后刷新。', 'muted'))) {
  const who = session, view = revision;
  let failures = 0;
  const tick = async () => {
    if (!host.isConnected || !active(who, view)) return;
    try {
      const grade = await read();
      if (!host.isConnected || !active(who, view)) return;
      failures = 0;
      if (!update(grade)) return;
    } catch (error) {
      if (!host.isConnected || !active(who, view) || error.name === 'AbortError') return;
      if (++failures >= 3 || [401,403,404].includes(error.status)) {
        unavailable();
        return;
      }
    }
    setTimeout(tick, 900);
  };
  setTimeout(tick, 700);
}

function teacherGrading(grade, latest, read) {
  const host = box('grading-review');
  const update = value => {
    const state = value?.state;
    const explanations = {queued: '结果返回后会自动显示。', blank: '学生未填写答案，没有可供分析的内容。',
      disabled: '本题未调用模型。', failed: '原答已保存，可在「学生作业情况」重试。'};
    const automatic = verdict(judgmentLabel(state, value?.result, questionOutcomes), value?.result,
      state === 'ready' ? judgmentSource(value.mode, 'AI 判断') : '');
    host.replaceChildren(box('review-step', heading('AI 批改', 'h3'),
      ...(latest ? [verdict(judgmentLabel(null, latest.result, questionOutcomes), latest.result, '教师修改 · 当前判断'),
        p(latest.observation), p('自动判断（原始结果）', 'muted')] : []), automatic),
      box('review-step', heading('错因分析', 'h3'), p(value?.observation || explanations[state] || '暂无错因分析。')));
    return state === 'queued' || state === 'pending';
  };
  if (update(grade)) watchGrading(host, read, update);
  return host;
}

async function openEvidence(submissionId, position, returnFocus = null, previous = screenButtons.find(el => el.hasAttribute('aria-current'))?.dataset.screen ?? 'review') {
  const who = session, view = revision, request = ++evidenceRequest;
  const panel = $('evidence-panel'), host = $('evidence-editor');
  const title = $('evidence-title');
  showScreen('review');
  $('queue-panel').hidden = true;
  const back = button(previous === 'review' && $('reinforcement-panel').hidden ? '返回讲评' : '返回原页面', () => {
    evidenceRequest++;
    panel.hidden = true;
    host.replaceChildren();
    $('queue-panel').hidden = !$('reinforcement-panel').hidden;
    showScreen(previous, !returnFocus?.isConnected);
    if (returnFocus?.isConnected) returnFocus.focus();
  }, {kind:'secondary'});
  title.textContent = '本题判断';
  host.replaceChildren(back, p('正在加载题目和原答…', 'muted'));
  const stillHere = () => active(who, view) && request === evidenceRequest;
  panel.hidden = false;
  title.focus({preventScroll: true});
  panel.scrollIntoView({block: 'start'});
  const path = `/teacher/evidence/${submissionId}`;
  let data;
  try { data = await api(`${path}${query({position})}`); }
  catch (error) { if (stillHere()) { host.replaceChildren(back, p('原答加载失败，请重新打开。')); throw error; } return; }
  if (!stillHere()) return;
  const {answer, standard, latest, grading, publishedGrading, history} = data;
  const learner = list(materials.students).find(row => row.id === answer.student_id);
  title.textContent = `${learner?.name ?? '学生'} · 第 ${position} 题`;
  const form = nodes('form');
  form.id = 'evidence-form';
  form.addEventListener('input', () => { form.dataset.edited = 'true'; });
  const condition = field('evidence-condition', '作答条件', {entries: Object.entries(conditions), value: latest?.condition ?? grading?.condition ?? 'unknown'});
  const result = field('evidence-result', '本题判断', {entries: Object.entries(questionOutcomes), value: latest?.result ?? grading?.result ?? 'insufficient'});
  const observation = field('evidence-observation', '判断说明', {value: latest?.observation ?? grading?.observation, multiline: true, required: true, max: 600});
  const quote = field('evidence-quote', '原答引文（只摘取学生原话）', {value: latest?.quote ?? grading?.quote, multiline: true, max: 2000});
  const novel = check('evidence-novel', '本题是新情境', Boolean(latest?.novel));
  form.append(condition.wrap, result.wrap, observation.wrap, quote.wrap, novel.wrap, submit('保存本题判断', 'evidence-save'));
  onSubmit(form, async () => {
    const version = standard?.version ?? answer.criterion_version ?? answer.version;
    if (version == null) throw new Error('未找到这题对应的判据版本。');
    if (quote.input.value && !answer.original.includes(quote.input.value)) throw new Error('原答引文必须和学生原答逐字一致。');
    await api(path, {position, version, condition: condition.input.value, result: result.input.value,
      observation: observation.input.value.trim(), quote: quote.input.value, novel: novel.input.checked, previousId: latest?.id ?? null});
    if (!stillHere()) return;
    await Promise.all([loadReview(), renderSelection()]);
    if (stillHere() && !$('screen-review').hidden) await openEvidence(submissionId, position, returnFocus, previous);
    if (active(who, view) && !$('notice').classList.contains('error')) notify('本题判断已保存。');
  });
  const editor = details('修改本题判断', form, button('查看当前学情', async () => {
    $('student-select').value = String(answer.student_id);
    studentId = answer.student_id;
    showScreen('learning', true);
    await renderSelection();
  }));
  editor.classList.add('judgment-editor');
  host.replaceChildren(back, box('answer-sheet',
    box('review-step', heading('题目', 'h3'), p(answer.prompt, 'question-prompt'),
      ...(answer.hint ? [p(`提示：${answer.hint}`, 'muted')] : [])),
    box('review-step', heading('学生作答', 'h3'), original(answer.original)),
    teacherGrading(grading ?? publishedGrading, latest ?? list(history)[0], async () => {
      const {grading, publishedGrading} = await api(`${path}${query({position})}`);
      const next = grading ?? publishedGrading;
      if (stillHere() && !latest && !editor.open && !form.dataset.edited && next?.state === 'ready') {
        result.input.value = next.result ?? 'insufficient';
        observation.input.value = next.observation ?? '';
        quote.input.value = next.quote ?? '';
      }
      return next;
    })), editor, ...(list(history).length ? [details('教师修改历史', ...history.map(row =>
      box('class-review-item', p(`${row.teacher_name} · ${questionOutcomes[row.result]} · ${new Date(row.created_at).toLocaleString('zh-CN')}`, 'record-meta'), p(row.observation))))] : []),
    similarGenerator(answer.class_id, answer.student_id, learner?.name ?? '学生', submissionId, position));
}
const masteryLevels = [['easy','基础题'],['medium','中等题'],['hard','难题']];
function masteryEvaluation(data) {
  const label = Object.fromEntries(masteryLevels);
  const signed = n => n > 0 ? `+${n}` : String(n);
  const answer = (item, showPoints) => box('row',
    heading(`第 ${item.position} 题 · ${label[item.difficulty]}${item.family ? ` · ${item.family}` : ''}`, 'h5'),
    p(item.prompt, 'question-prompt'), p(`学生作答：${item.original}`),
    p(`${item.source==='teacher' ? '教师判断' : item.source==='mock' ? '模拟判断' : '自动判断'}：${item.result==='met' ? '达到要求' : '未达到要求'}${showPoints ? ` · ${signed(item.points)} 分${item.nominal!==item.points ? '（受上限限制）' : ''}` : ''}`),
    ...(item.observation ? [p(item.observation, 'muted')] : []));
  const basis = details('查看计分与作答依据',
    p('从 0 分起，只计发布时已标注难度的首次正式作答。同题重发、订正、空白和暂无法判断的作答不计分。', 'muted'),
    p('同一次作业按期初分统一计算：先按难度加分，再扣错题分；没有新计分作答时，每满 30 天减 1 分，不低于当前分段下限。单题改判按原提交时间重算。', 'muted'),
    p('基础题答对 +20（上限 60），答错 −5（期初已到 60 则 −1）；中等题答对 +30（上限 60），期初已到 60 则 +5（上限 85），答错 −3。难题答错不扣分；期初未到 85 时答对 +5（上限 85），达到 85 后新考法首次答对 +5、已做到的考法换题答对 +1（总分上限 100）。', 'muted'),
    ...[...data.batches].reverse().map(batch => details(`${batch.title} · ${batch.start} → ${batch.end} 分`,
      p(`提交：${new Date(batch.at).toLocaleString('zh-CN')}${batch.decay ? ` · 作答前已扣 ${batch.decay} 分` : ''}${batch.floorAdjustment ? ' · 扣分后按 0 分下限结算' : ''}`, 'muted'),
      ...batch.items.map(item=>answer(item,true)))),
    ...(data.inactivityDeduction ? [p(`最近一次结算后因间隔扣 ${data.inactivityDeduction} 分。`)] : []),
    ...(data.corrections.length ? [details('订正记录（不计分）', ...data.corrections.map(item=>box('row',p(item.title),answer(item,false))))] : []));
  return box('learning-current', heading('综合学情评价'), p(data.state, 'muted'), p(data.stage),
    ...data.stability.map(text=>p(text)),
    ...(data.state==='初步判断' ? [p('近 90 天至少需要两份作业中的 4 道不同可计分题，才能形成综合评价。', 'muted')] : []),
    p(`${data.mock ? '含本机模拟判断。' : ''}评价仅针对所选标签和已作答题目，不代表掌握整个单元。`, 'muted'),
    heading(`掌握参考分：${data.score === null ? '暂无法判断' : `${data.score} / 100`}`, 'h4'), basis);
}
function renderLearning(data, host, selectedGoal, suffix) {
  const classId = membership.id, student = studentId;
  const current = data.current;
  const pendingCount = data.pending ?? 0;
  const judgments = list(data.history).filter(row => row.id !== current?.id);
  const answerHistory = learningAnswerHistory(list(data.evidence), list(data.historyEvidence), list(data.unjudged), suffix);
  const historyPanel = judgments.length ? details('以往学习判断', records(judgments, judgmentRecord, '')) : null;
  historyPanel?.classList.add('learning-disclosure');
  const target = host.closest('details');
  const row = goalCatalog.get(selectedGoal);
  target.querySelector('summary').textContent = `${row?.title || selectedGoal} · ${data.mastery?.state ?? '暂无法判断'}`;
  host.replaceChildren(
    ...(data.mastery ? [masteryEvaluation(data.mastery)] : []),
    ...(data.standard?.version != null ? [details('补充学习判断', ...(current ? [judgmentRecord(current)] : []),
      learningJudgmentEditor(classId, student, selectedGoal, data.standard.version, current, suffix))] : []),
    ...(pendingCount ? [box('actions',
      ...(current ? [p('正在更新学习判断。', 'muted')] : []),
      button('查看学生作业情况', () => showScreen('progress', true), {kind: 'secondary'}))] : []),
    answerHistory,
    ...(current?.id != null ? [summaryEditor(classId, student, selectedGoal, current.id, data.summary, suffix)] : []),
    ...(historyPanel ? [historyPanel] : []));
}
function learningJudgmentEditor(classId, studentId, goal, version, current, suffix) {
  const form = nodes('form');
  const state = judgmentField(`learning-state${suffix}`, '学习判断', current?.state);
  const summary = field(`learning-judgment-summary${suffix}`, '判断说明', {value: learningSummary(current), multiline: true, required: true, max: 2000});
  form.append(state.wrap, summary.wrap, submit('保存学习判断'));
  onSubmit(form, async () => {
    const value = summary.input.value.trim();
    if (!value) throw new Error('请填写判断说明。');
    await api(`/teacher/learning/${classId}`, {studentId, goal, version, previousId: current?.id ?? null, state: state.input.value, summary: value});
    if (!form.isConnected) return;
    await renderSelection();
    if (!$('notice').classList.contains('error')) notify('学习判断已保存。');
  });
  return details('修改学习判断', form);
}
function judgmentField(id, label, value) {
  return field(id, label, {entries: [['', '请选择判断结果'], ...Object.entries(results)], value, required: true});
}
function summaryEditor(classId, studentId, goal, judgmentId, saved, suffix) {
  const form = nodes('form');
  form.id = `summary-form${suffix}`;
  const preview = box('chunk', ...(saved?.text ? [p('最近保存的小结'), original(saved.text)] : []));
  const text = field(`summary-text${suffix}`, '教师小结', {multiline: true, required: true, max: 2000});
  form.append(text.wrap, submit('保存教师小结', `summary-save${suffix}`));
  onSubmit(form, async () => {
    const value = text.input.value.trim();
    if (!value) throw new Error('请填写教师小结。');
    await api(`/teacher/summaries/${classId}`, {studentId, goal, judgmentId, text: value});
    if (!form.isConnected) return;
    preview.replaceChildren(p('最近保存的小结'), original(value));
    notify('教师小结已保存。');
  });
  const section = details('教师小结', preview, form);
  section.classList.add('learning-disclosure');
  section.open = Boolean(saved?.text);
  return section;
}

const learnerName = id => list(materials?.students).find(row => row.id === id)?.name ?? '学生';
const paperTypes = {choice:'选择题', fill:'填空题', response:'解答题'};
const paperDifficulties = Object.fromEntries(masteryLevels);
const paperLimit = 60;
const reinforcementSourceLimit = 30;
const paperMark = (labels, value) => Object.hasOwn(labels, value) ? labels[value] : '未标注';

function assignmentGenerator(classId, studentId, learner, units) {
  const modes = nodes('fieldset', null, 'paper-options paper-modes');
  modes.append(nodes('legend', '出题方式'));
  const target = nodes('input'), similar = nodes('input'), assessment = nodes('input');
  for (const [input, name] of [[target, '按目标练'], [similar, '强化学习'], [assessment, '综合试卷']]) {
    input.type = 'radio';
    input.name = 'paper-mode';
    const label = nodes('label');
    label.append(input, nodes('span', name));
    modes.append(label);
  }
  const goals = nodes('fieldset', null, 'paper-options paper-goals');
  goals.append(nodes('legend', '观察目标'));
  const choices = units.flatMap(unit => unit.goals.map((row, i) => {
    const {input, wrap} = check(`paper-goal-${units.indexOf(unit)}-${i}`, units.length>1 ? `${unit.unit} · ${row.title}` : row.title);
    goals.append(wrap);
    return {input, goal:row.goal};
  }));
  const selected = () => choices.filter(row=>row.input.checked).map(row=>row.goal);
  const controls = paperGenerator(classId, learner, () => assessment.checked
      ? {scope:{studentId, units:units.map(u=>u.key), allUnits, mode:'assessment'}, title:'单元综合试卷'}
      : {scope:{studentId, units:units.map(u=>u.key), allUnits:false, mode:'target', goals:selected()}, title:'目标强化练习'}, true);
  const update = () => {
    goals.hidden = !target.checked;
    controls.region.hidden = !(target.checked || assessment.checked);
    controls.generate.textContent = assessment.checked ? '生成综合试卷' : '生成目标练习';
    controls.reset(!(assessment.checked || (target.checked && selected().length)));
  };
  modes.addEventListener('change', () => {
    if (!similar.checked) return update();
    if (similar.checked) {
      similar.checked = false;
      update();
      void run(null, () => openReinforcement(classId, studentId, learner, units));
    }
  });
  goals.addEventListener('change', update);
  update();
  return box('assignment-generator', modes, goals, controls.region);
}

function closeReinforcement() {
  if ($('reinforcement-panel').hidden) return;
  $('reinforcement-panel').hidden = true;
  $('reinforcement').replaceChildren();
  $('queue-panel').hidden = false;
  $('evidence-panel').hidden = true;
  $('evidence-editor').replaceChildren();
  evidenceRequest++;
}

async function openReinforcement(classId, studentId, learner, units) {
  const panel = $('reinforcement-panel'), host = $('reinforcement');
  const scope = {studentId, units:units.map(unit=>unit.key), allUnits:false};
  const back = button('返回出题与发布', () => {
    closeReinforcement();
    showScreen('assignments', true);
  });
  const content = box('reinforcement-content', p('正在加载单题判断…', 'muted'));
  host.replaceChildren(p(learner, 'muted'), back, content);
  panel.hidden = false;
  $('queue-panel').hidden = $('evidence-panel').hidden = true;
  $('evidence-editor').replaceChildren();
  evidenceRequest++;
  showScreen('review');
  $('reinforcement-title').focus();
  panel.scrollIntoView({block:'start'});
  const who = session, view = revision;
  const stillHere = () => active(who, view) && content.isConnected;
  let data;
  try { data = await api(`/teacher/reinforcement-rows/${classId}`, scope); }
  catch (error) {
    if (!stillHere()) return;
    content.replaceChildren(p('单题判断加载失败。'), button('重试加载', () => openReinforcement(classId, studentId, learner, units)));
    throw error;
  }
  if (!stillHere()) return;
  const chosen = [];
  const rows = list(data.rows);
  const {input:wrong, wrap:wrongWrap} = check('reinforce-wrong', '只看错题');
  const filterEntries = labels => [['','全部'], ...Object.entries(labels), ['unmarked','未标注']];
  const difficulty = field('reinforce-difficulty', '难度', {entries:filterEntries(paperDifficulties)});
  const type = field('reinforce-type', '题型', {entries:filterEntries(paperTypes)});
  const filters = box('reinforcement-filters', wrongWrap, difficulty.wrap, type.wrap);
  const groups = units.map(unit => {
    const goals = new Set(unit.goals.map(row=>row.goal));
    const entries = rows.filter(row=>goals.has(row.goal)).map(row => {
      const {input, wrap} = check(`reinforce-${row.submission_id}-${row.position}`, referenceLabel(row));
      const result = row.state==='ready' ? row.result : null;
      const card = box('row reinforcement-row', wrap, p(row.prompt, 'question-prompt'),
        p(`${paperMark(paperTypes,row.questionType)} · 难度：${paperMark(paperDifficulties,row.difficulty)}`, 'muted'),
        verdict(judgmentLabel(row.state,result,questionOutcomes),result),
        button('查看本题判断', () => openEvidence(row.submission_id,row.position)));
      const entry = {input, card, row, submissionId:row.submission_id, position:row.position};
      chosen.push(entry);
      return entry;
    });
    const empty = p(entries.length ? '没有符合筛选条件的作答。' : '此单元暂无作答。', 'muted');
    return {entries, empty, panel:box('reinforcement-unit', heading(unit.label), box('rows', ...entries.map(entry=>entry.card)), empty)};
  });
  const references = () => chosen.filter(r=>r.input.checked).map(({submissionId,position})=>({submissionId,position}));
  const controls = paperGenerator(classId, learner, () => ({scope:{...scope,mode:'reinforcement',references:references()},title:'强化学习练习'}));
  controls.generate.className = 'primary';
  const status = p('', 'muted');
  status.setAttribute('role', 'status');
  const updateStatus = () => {
    const count = references().length;
    const hidden = chosen.filter(entry=>entry.input.checked && entry.card.hidden).length;
    status.textContent = count ? `已选 ${count} 道原题${hidden ? `（${hidden} 道已被筛选隐藏，仍会用于出题）` : ''}${count>reinforcementSourceLimit ? ` · 每次最多选 ${reinforcementSourceLimit} 道，请减少所选题目。` : ''}` : '勾选一道或多道原题。';
  };
  const matches = (labels, filter, value) => !filter || (filter==='unmarked' ? !Object.hasOwn(labels,value) : filter===value);
  const applyFilters = () => {
    for (const {entries,empty} of groups) {
      for (const {row,card} of entries) {
        card.hidden = (wrong.checked && !(row.state==='ready' && row.result==='gap')) ||
          !matches(paperDifficulties,difficulty.input.value,row.difficulty) || !matches(paperTypes,type.input.value,row.questionType);
      }
      empty.hidden = entries.some(entry=>!entry.card.hidden);
    }
    updateStatus();
  };
  for (const {input} of chosen) input.addEventListener('change', () => {
    const count = references().length;
    controls.reset(!count || count>reinforcementSourceLimit);
    updateStatus();
  });
  filters.addEventListener('change', applyFilters);
  content.replaceChildren(...(chosen.length ? [filters,status] : []), ...groups.map(group=>group.panel), ...(chosen.length ? [controls.region] : []));
  controls.reset(true);
  applyFilters();
}

const referenceLabel = row => `${row.title || '原作业'} · 第 ${row.position} 题${row.round > 1 ? ` · 第 ${row.round} 轮` : ''}`;

function similarGenerator(classId, studentId, learner, submissionId, position) {
  const controls = paperGenerator(classId, learner, () => ({scope:{studentId, submissionId, position, mode:'similar'}, title:'强化学习练习'}));
  controls.generate.textContent = '强化这道题';
  return controls.region;
}

function generationDialog(scope, title, generate) {
  const assessment = scope.mode==='assessment', target = scope.mode==='target';
  const bases = assessment ? scope.units.length : target ? scope.goals.length : scope.references?.length ?? 1;
  const minimum = Math.max(8,bases);
  const dialog = nodes('dialog', null, 'generation-dialog');
  const label = heading(`${title} · 出题设置`);
  label.id = 'generation-heading';
  dialog.setAttribute('aria-labelledby', label.id);
  const form = nodes('form');
  form.noValidate = true;
  const status = p('', 'generation-status');
  status.setAttribute('role', 'status');
  const confirm = submit('生成');
  const cancel = nodes('button','取消','secondary');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());

  const number = (id, text, value, min, hideLabel = false) => {
    const control = field(`generation-${id}`,text,{value,required:true});
    control.input.type = 'number';
    control.input.min = min;
    control.input.max = paperLimit;
    control.input.step = 1;
    if (hideLabel) control.wrap.querySelector('label').className = 'visually-hidden';
    return control;
  };
  const count = assessment ? null : number('count','总题数',minimum,minimum);
  const defaults = assessment ? {choice:[2,2,0], fill:[2,1,1], response:[1+Math.max(0,bases-12),2,1]}
    : target ? {target:[minimum-4,3,1]} : {};
  const breakdown = Object.fromEntries(Object.entries(defaults).map(([key,values]) => [key,
    Object.fromEntries(masteryLevels.map(([level,difficulty],i) => [level,
      number(`${key}-${level}`,assessment ? `${paperTypes[key]} · ${difficulty}` : difficulty,values[i],0,assessment)]))]));
  const buckets = Object.values(breakdown).flatMap(row=>Object.values(row).map(control=>control.input));
  const total = () => buckets.reduce((sum,input)=>sum+input.valueAsNumber,0);
  const values = row => Object.fromEntries(Object.entries(row).map(([key,{input}])=>[key,input.valueAsNumber]));
  const basisLabel = assessment ? '个单元' : target ? '个目标' : '道原题';
  const config = () => {
    const n = assessment ? total() : count.input.valueAsNumber;
    const distributed = total();
    let error = '';
    if (minimum>paperLimit) error = `已选 ${bases} ${basisLabel}，超过 ${paperLimit}，请取消后缩小出题范围。`;
    else if (count && !count.input.validity.valid) error = `总题数须为 ${minimum}–${paperLimit} 的整数。`;
    else if (buckets.some(input=>!input.validity.valid)) error = `各项题数须为 0–${paperLimit} 的整数。`;
    else if (assessment && (n<minimum || n>paperLimit)) error = `当前合计 ${n} 题，总题数须在 ${minimum}–${paperLimit} 题之间。`;
    else if (target && n!==distributed) error = `难度合计 ${distributed} 题，须等于总题数 ${n}。`;
    status.textContent = error || `合计 ${n} 题 · 可生成 ${minimum}–${paperLimit} 题`;
    status.classList.toggle('error',Boolean(error));
    confirm.disabled = Boolean(error);
    if (error) return null;
    return assessment ? {types:Object.fromEntries(Object.entries(breakdown).map(([key,row])=>[key,values(row)]))}
      : target ? {count:n,difficulties:values(breakdown.target)} : {count:n};
  };
  if (target) count.input.addEventListener('input', () => {
    if (!count.input.validity.valid || buckets.some(input=>!input.validity.valid)) return;
    let delta = count.input.valueAsNumber-total();
    for (const input of buckets) {
      if (!delta) break;
      const change = Math.max(delta,-input.valueAsNumber);
      input.valueAsNumber += change;
      delta -= change;
    }
  });
  if (count) form.append(count.wrap);
  if (target) form.append(box('generation-difficulties', ...Object.values(breakdown.target).map(control=>control.wrap)));
  if (assessment) {
    const table = nodes('table',null,'generation-grid');
    const header = nodes('tr');
    for (const text of ['题型', ...masteryLevels.map(([,text])=>text)]) {
      const cell = nodes('th',text);
      cell.scope = 'col';
      header.append(cell);
    }
    table.createTHead().append(header);
    const body = table.createTBody();
    for (const [type,row] of Object.entries(breakdown)) {
      const tr = body.insertRow();
      const cell = nodes('th',paperTypes[type]);
      cell.scope = 'row';
      tr.append(cell);
      for (const control of Object.values(row)) tr.insertCell().append(control.wrap);
    }
    form.append(table);
  }
  form.append(status, box('actions generation-actions', cancel, confirm));
  form.addEventListener('input', config);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const settings = config();
    if (settings && dialog.open) {
      dialog.close();
      generate(settings);
    }
  });
  dialog.append(label, p(`已选 ${bases} ${basisLabel}，出题将保留全部所选依据。`, 'muted'), form);
  config();
  return dialog;
}

function paperGenerator(classId, learner, selection, main = false) {
  const preview = box('assignment-preview');
  if (main) preview.id = 'generated-assignment';
  let generation = 0, unavailable = false, dialog;
  const generate = nodes('button', '生成强化练习', main?'primary':'secondary');
  generate.type = 'button';
  if (main) generate.id = 'generate-assignment';
  const createPreview = async (scope, title) => {
    generate.disabled = true;
    const who = session, view = revision, request = ++generation;
    const stillHere = () => active(who, view) && preview.isConnected && request===generation;
    preview.replaceChildren(p('正在生成题目…', 'muted'));
    try {
      const {items, mode, focus} = await api(`/teacher/paper-drafts/${classId}`, scope);
      if (!stillHere()) return;
      const requestKey = crypto.randomUUID();
      const classifications = items.map(({aiClassification}, index) => {
        const prefix = `paper-${requestKey}-${index}`;
        let current = aiClassification;
        const label = p('', 'muted');
        label.setAttribute('role','status');
        const level = field(`${prefix}-difficulty`, '相对于本标签的难度', {entries:masteryLevels});
        const family = field(`${prefix}-family`, '考法类别（同类题请用相同名称）', {max:80});
        const syncFamily = () => { family.wrap.hidden = level.input.value!=='hard'; };
        level.input.addEventListener('change', syncFamily);
        const updateLabel = () => {
          const source = current===aiClassification ? (mode==='mock'?'模拟判断':'AI 判断') : '教师修改';
          label.textContent = `${source}：${masteryLevels.find(([value])=>value===current.difficulty)[1]}${current.family ? ` · 考法类别：${current.family}` : ''}`;
        };
        const edit = button('修改', () => {
          level.input.value = current.difficulty;
          family.input.value = current.family;
          syncFamily();
          editor.hidden = false;
          edit.hidden = true;
          level.input.focus();
        });
        edit.setAttribute('aria-label',`修改第 ${index+1} 题难度判断`);
        const close = () => { editor.hidden = true; edit.hidden = false; edit.focus(); };
        const save = button('保存修改', () => {
          const difficulty = level.input.value;
          const name = difficulty==='hard' ? family.input.value.normalize('NFKC').trim().replace(/\s+/gu,' ') : '';
          if (difficulty==='hard' && (!name || name.length>80)) {
            family.input.focus();
            throw new Error('请填写不超过 80 字的考法类别。');
          }
          current = difficulty===aiClassification.difficulty && name===aiClassification.family ? aiClassification : {difficulty,family:name};
          updateLabel();
          close();
        });
        const editor = box('stack', level.wrap, family.wrap, box('actions',save,button('取消',close)));
        editor.hidden = true;
        updateLabel();
        return {content:box('stack',box('actions',label,edit),editor), editor, level, override:()=>current===aiClassification?{}:current};
      });
      const publish = button('发布作业', async () => {
        if (!stillHere()) return;
        const editing = classifications.findIndex(row=>!row.editor.hidden);
        if (editing>=0) {
          classifications[editing].level.input.focus();
          throw new Error(`请先保存或取消第 ${editing+1} 题的修改。`);
        }
        const payload = {...scope,title,items:items.map((item,index)=>({...item,...classifications[index].override()})),approved:true,requestKey};
        generate.disabled = true;
        try {
          await api(`/teacher/papers/${classId}`, payload);
          if (!active(who, view) || !preview.isConnected) return;
          await loadView();
          if (session === who && membership?.id === classId) notify(`已发布给${learner}。`);
        } catch (error) {
          if (!stillHere()) return;
          if (error.status === 409) preview.replaceChildren(p('出题依据已更新，请重新生成作业。', 'muted'));
          else throw error;
        } finally { if (request===generation) generate.disabled = unavailable; }
      }, {id: main ? 'publish-generated-assignment' : undefined, kind: 'primary'});
      publish.classList.add('publish-generated');
      const word = button('下载 Word', async () => {
        if (!stillHere()) return;
        const blob = await api(`/teacher/docx/${classId}`, {title, items: items.map(({prompt, hint}, i) => ({prompt, hint, unit: knowledgeLabel(focus[i])}))}, true);
        if (!stillHere()) return;
        const url = URL.createObjectURL(blob);
        const link = nodes('a');
        link.href = url;
        link.download = `${title.replace(/[<>:"/\\|?*]/g, '_')}.docx`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      preview.replaceChildren(box('generated-sheet', p(`${draftSource(mode)} · 未发布 · 接收学生：${learner}`, 'muted'),
        heading(title, 'h4'),
        p(scope.mode==='assessment' ? `覆盖 ${scope.units.length} 个单元 · 共 ${items.length} 题` : `共 ${items.length} 题`, 'muted'),
        p('难度按实际题目相对于练习标签判断；认可即可发布，有不同意见可修改。', 'muted'),
        ...items.map(({prompt, hint, questionType}, i) => box('row', heading(`第 ${i + 1} 题 · ${['assessment','reinforcement'].includes(scope.mode) ? knowledgeLabel(focus[i]) : focus[i].title}${Object.hasOwn(paperTypes,questionType) ? ` · ${paperTypes[questionType]}` : ''}`, 'h5'),
          ...(focus[i].reference ? [p(`参考题：${referenceLabel(focus[i].reference)}`)] : []),
          ...(['assessment','reinforcement'].includes(scope.mode) ? [p(`练习标签：${focus[i].title}`, 'muted')] : []),
          p(prompt, 'question-prompt'), ...(hint ? [p(`提示：${hint}`, 'muted')] : []), classifications[i].content)),
        box('actions', publish, word)));
    } catch (error) {
      if (!stillHere()) return;
      preview.replaceChildren(p('未生成作业。', 'muted'));
      throw error;
    } finally { if (request===generation) generate.disabled = unavailable; }
  };
  const region = box('paper-generator', generate, preview);
  generate.addEventListener('click', () => {
    if (unavailable || generate.disabled || dialog?.open) return;
    const {scope,title} = selection();
    const who = session, view = revision, request = generation;
    dialog = generationDialog(scope, title, config => {
      if (active(who,view) && preview.isConnected && request===generation) {
        void run(null, () => createPreview({...scope,config},title));
      }
    });
    region.append(dialog);
    dialog.showModal();
  });
  preview.setAttribute('aria-live', 'polite');
  return {region, generate, reset(disabled) {
    unavailable = disabled;
    generation++;
    if (dialog?.open) dialog.close();
    preview.replaceChildren();
    generate.disabled = disabled;
  }};
}
// Read the stored ZIP entries emitted by this workbench's DOCX exporter.
function docxParagraphs(buffer) {
  const view = new DataView(buffer), decode = new TextDecoder('utf-8', {fatal:true});
  for (let offset=0; offset+30<=view.byteLength && view.getUint32(offset,true)===0x04034b50;) {
    const size=view.getUint32(offset+18,true), nameSize=view.getUint16(offset+26,true);
    const start=offset+30+nameSize+view.getUint16(offset+28,true);
    if (start+size>view.byteLength) break;
    const name=decode.decode(new Uint8Array(buffer,offset+30,nameSize));
    if (name==='word/document.xml' && view.getUint16(offset+8,true)===0) {
      const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const doc=new DOMParser().parseFromString(decode.decode(new Uint8Array(buffer,start,size)), 'application/xml');
      const body=doc.getElementsByTagNameNS(ns,'body')[0];
      if (!body) break;
      return [...body.getElementsByTagNameNS(ns,'p')].map(paragraph => [...paragraph.querySelectorAll('*')].map(part =>
        part.namespaceURI!==ns ? '' : part.localName==='br' ? '\n' : part.localName==='tab' ? '\t' : part.localName==='t' ? part.textContent : '').join(''));
    }
    offset=start+size;
  }
  throw new Error('无法读取 DOCX 原卷。');
}
async function openOriginalDocx(id) {
  const dialog=$('original-dialog'), host=$('original-paper');
  const who=session;
  const loading=p('正在打开原卷…', 'muted');
  host.replaceChildren(loading);
  dialog.showModal();
  try {
    const file=await api(`/teacher/original-docx/${id}`,undefined,true);
    const [name,...paragraphs]=docxParagraphs(await file.arrayBuffer());
    if (!name || !paragraphs.length) throw new Error('原卷内容为空。');
    if (session===who && dialog.open && loading.isConnected) host.replaceChildren(heading(name,'h4'), ...paragraphs.map(text=>p(text)));
  } catch (error) {
    if (session!==who || !dialog.open || !loading.isConnected) return;
    host.replaceChildren(p('无法打开原卷，请关闭后重试。', 'muted'));
    if (error.status===401) { dialog.close(); report(error); }
  }
}

async function openAssignment(id, recipientId, scroll = true) {
  const who = session, view = revision, request = ++assignmentRequest;
  const stillHere = () => active(who, view) && assignmentRequest === request;
  if (scroll) showScreen('progress');
  const panel = $('assignment-panel'), host = $('assignment');
  panel.hidden = false;
  if (scroll) { $('assignment-title').focus({preventScroll: true}); panel.scrollIntoView({block: 'start'}); }
  host.replaceChildren(p('正在加载作业和反馈…', 'muted'));
  let data;
  try { data = await api(`/teacher/assignments/${id}`); }
  catch (error) { if (stillHere()) { host.replaceChildren(p('作业加载失败，请重新打开。')); throw error; } return; }
  if (!stillHere()) return;
  const updates = [];
  const items = list(data.items);
  const recipients = list(data.recipients).filter(recipient => recipientId == null || String(recipient.id) === String(recipientId));
  host.replaceChildren(heading(data.title), box('actions', nodes('span', `共 ${items.length} 题`, 'muted'),
    button('查看 DOCX 原卷', () => openOriginalDocx(id)),
    button('查看学情分析', () => showScreen('learning', true))), records(recipients, recipient => {
      const submissions = list(recipient.submissions).slice().sort((a, b) => b.round - a.round);
      const feedback = nodes('form');
      feedback.id = `feedback-form-${recipient.id}`;
      const text = field(`feedback-${recipient.id}`, `给${recipient.name}的反馈`, {multiline: true, required: true});
      feedback.append(text.wrap, submit('发送反馈', `feedback-send-${recipient.id}`));
      onSubmit(feedback, async () => {
        const value = text.input.value.trim();
        if (!value) throw new Error('请先填写反馈。');
        await api(`/teacher/feedback/${recipient.id}`, {text: value});
        if (!stillHere()) return;
        await openAssignment(id, recipient.id, false);
        if (active(who, view)) notify(`反馈已发送给${recipient.name}。`);
      });
      const canOpenNext = submissions.some(row => row.round === recipient.open_round);
      const revisionControl = canOpenNext && data.revisions_allowed !== 0 && data.revisions_allowed !== false && data.allowRevision !== false
        ? button('开放下一轮订正', async () => {
          const round = recipient.open_round + 1;
          await api(`/teacher/recipients/${recipient.id}/revision-rounds`, {round});
          if (!stillHere()) return;
          await openAssignment(id, recipient.id, false);
          if (active(who, view)) notify(`已为${recipient.name}开放第 ${round} 轮订正。`);
        }, {id: `revision-open-${recipient.id}`}) : '';
      const work = submissions.length ? submissions.map((row, index) => {
        const sheet = box('assignment-attempt', assignmentAnswers(items, row, updates), assignmentJudgment(row, updates));
        if (submissions.length > 1) sheet.prepend(heading(index === 0 ? '最近提交' : row.round === 1 ? '最初提交' : `第 ${row.round - 1} 次订正`, 'h4'));
        return sheet;
      }) : [p('学生尚未提交作业。', 'muted'), assignmentAnswers(items, null, updates)];
      return box('assignment-recipient', heading(recipient.name, 'h4'), ...work,
        ...(list(recipient.feedback).length ? [feedbackHistory(recipient.feedback)] : []),
        box('chunk', feedback), revisionControl);
    }, '没有学生收件人。'));
  if (updates.some(entry => entry.pending())) {
    const marker = nodes('span');
    marker.hidden = true;
    host.append(marker);
    watchGrading(marker, () => api(`/teacher/assignments/${id}`), data => {
      const byId = new Map(list(data.recipients).flatMap(recipient => list(recipient.submissions)).map(row => [row.id, row.judgment]));
      for (const entry of updates) if (entry.pending() && byId.has(entry.id)) entry.update(byId.get(entry.id));
      return updates.some(entry => entry.pending());
    }, () => host.append(p('暂时无法更新 AI 批改，请稍后重新打开作业。', 'muted')));
  }
}
function assignmentAnswers(items, row, updates) {
  const answers = new Map(list(row?.answers).map(answer => [answer.position, answer.original]));
  const slots = new Map();
  const questions = [];
  const sheet = records(items, item => {
    const answer = answers.get(item.position);
    const status = box('assignment-question-status');
    status.setAttribute('aria-live', 'polite');
    if (row && answer?.trim()) slots.set(item.position, status);
    const question = box('row assignment-question', heading(`第 ${item.position} 题`, 'h4'), original(item.prompt),
      ...(row ? [heading('学生作答', 'h5'), answer?.trim() ? original(answer) : p('未作答', 'muted'),
        ...(answer?.trim() ? [status, button('查看或修改本题判断', () => openEvidence(row.id, item.position))] : [])] : []));
    questions.push({position:item.position, question, blank:!answer?.trim()});
    return question;
  }, '没有题目。');
  if (!row || !items.length) return sheet;
  const summary = p('', 'assignment-score');
  summary.setAttribute('role', 'status');
  const onlyWrong = button('只看错题', () => {
    onlyWrong.setAttribute('aria-pressed', String(onlyWrong.getAttribute('aria-pressed') !== 'true'));
    applyFilter();
  });
  onlyWrong.setAttribute('aria-pressed', 'false');
  const empty = p('', 'muted');
  let pending, effective = new Map();
  const applyFilter = () => {
    const counts = {met:0, gap:0, blank:0, pending:0, unknown:0};
    const filtered = onlyWrong.getAttribute('aria-pressed') === 'true';
    for (const {position, question, blank} of questions) {
      const grade = effective.get(position);
      const state = blank ? 'blank' : grade?.state === 'pending' || grade?.state === 'queued' ? 'pending'
        : grade?.result === 'gap' || grade?.result === 'met' ? grade.result : 'unknown';
      counts[state]++;
      question.hidden = filtered && state !== 'gap';
    }
    const totals = [`正确 ${counts.met} 题`, `有误 ${counts.gap} 题`, `未作答 ${counts.blank} 题`];
    if (counts.pending) totals.push(`批改中 ${counts.pending} 题`);
    if (counts.unknown) totals.push(`暂无法判断 ${counts.unknown} 题`);
    const allCorrect = counts.met > 0 && !counts.gap && !counts.pending && !counts.unknown;
    summary.textContent = `${totals.join(' · ')}${allCorrect ? '。已批改题目全部正确。' : ''}`;
    empty.hidden = !filtered || counts.gap > 0;
    empty.textContent = counts.pending ? '目前没有错题，部分题目仍在批改。' : '没有判为有误的题目。';
  };
  const update = judgment => {
    effective = new Map(list(judgment?.items).map(item => [item.position, item]));
    pending = false;
    for (const [position, status] of slots) {
      const grade = effective.get(position);
      const label = value => value?.state === 'pending' || value?.state === 'queued' ? '批改中'
        : value?.state === 'failed' ? '批改未完成' : value?.state === 'disabled' ? '未启用批改'
        : judgmentLabel(value?.state, value?.result, questionOutcomes);
      const displayGrade = (value, title) => box('assignment-question-grade',
        verdict(`${title}：${label(value)}`, value?.result, value?.source === 'mock' ? judgmentSource('mock') : ''),
        ...(value?.result === 'gap' ? [heading('错因分析', 'h5'), p(value.observation || '暂无错因分析。')] : []));
      const teacher = grade?.source === 'teacher';
      const automatic = teacher ? grade.automatic : grade;
      status.replaceChildren(...(teacher ? [displayGrade(grade, '教师判断')] : []),
        displayGrade(automatic, teacher ? 'AI 判断（原始结果）' : 'AI 判断'));
      pending ||= automatic?.state === 'pending' || automatic?.state === 'queued';
    }
    applyFilter();
  };
  update(row.judgment);
  updates.push({id: row.id, pending: () => pending, update});
  return box('assignment-answer-sheet', box('assignment-review-tools', summary, onlyWrong), empty, sheet);
}

function assignmentJudgment(row, updates) {
  let current = row.judgment;
  let previousId = null;
  const form = nodes('form');
  const result = judgmentField(`assignment-result-${row.id}`, '作业判断', current?.result);
  const summary = field(`assignment-summary-${row.id}`, '判断说明', {multiline: true, required: true, max: 2000});
  form.append(result.wrap, summary.wrap, submit('保存作业判断'));
  const editor = details('修改作业判断', form);
  let dirty = false;
  form.addEventListener('input', () => { dirty = true; });
  const update = (value, refreshForm = !dirty && !form.dataset.saving) => {
    current = value;
    if (refreshForm) {
      result.input.value = Object.hasOwn(results, current?.result) ? current.result : '';
      summary.input.value = current?.summary ?? '';
      previousId = current?.overrideId ?? null;
    }
  };
  const path = `/teacher/assignment-judgments/${row.id}`;
  onSubmit(form, async () => {
    const value = summary.input.value.trim();
    if (!value) throw new Error('请填写判断说明。');
    const saved = await api(path, {result: result.input.value, summary: value, previousId});
    if (!form.isConnected) return;
    dirty = false;
    update(saved, true);
    editor.open = false;
    notify('作业判断已保存。');
  });
  update(current);
  updates.push({id: row.id, pending: () => current?.state === 'pending', update});
  return editor;
}
function renderRoundVerdict(host, value, fallbackLabel) {
  const source = value?.source === 'teacher' ? judgmentSource(value.source)
    : value?.mock ? judgmentSource('mock') : value?.source ? judgmentSource(value.source) : '';
  const status = value?.result && value.state && value.state !== 'ready' ? translated(states, value.state) : '';
  host.replaceChildren(verdict(judgmentLabel(value?.state, value?.result), value?.result, [source, status].filter(Boolean).join(' · ')),
    ...(value?.summary ? [p(value.summary)] : []), ...(fallbackLabel && !value?.summary ? [p(fallbackLabel, 'muted')] : []));
}
function submissionHistory(submissions, renderJudgment, evidenceButton) {
  return records(submissions, row => box('chunk', renderJudgment(row), details(`第 ${row.round} 轮原答（只读）`,
    ...list(row.answers).map(answer => box('row', heading(`第 ${answer.position} 题`, 'h4'), original(answer.original),
      evidenceButton ? evidenceButton(row, answer) : '')))), '还没有提交原答。');
}
function feedbackHistory(feedback) {
  return box('chunk', heading('教师反馈'), records(list(feedback), row => box('row',
    original(row.text), row.created_at ? p(row.created_at, 'muted') : ''), '还没有教师反馈。'));
}
function studentGrading(row) {
  const host = box('row round-judgment');
  const status = box('grading-status');
  status.setAttribute('role', 'status');
  host.append(heading(`第 ${row.round} 轮作业判断`, 'h5'), status);
  const update = ({grading, judgment}) => {
    const labels = {pending: '系统正在生成作业判断。', blank: '本轮作答均为空白。',
      failed: '自动判断未完成，原答已保存。', disabled: '自动判断未启用，原答已保存。'};
    const value = judgment ?? grading;
    renderRoundVerdict(status, value, labels[value?.state]);
    return value?.state === 'pending' || (!value && row.id != null);
  };
  if (update(row)) watchGrading(status, () => api(`/student/grading/${row.id}`), update);
  return host;
}

function renderStudent(assignments) {
  const own = assignments.filter(row => (row.classId == null && row.class_id == null) || String(row.classId ?? row.class_id) === String(membership.id));
  const pending = row => row.openRound > 0 && list(row.items).length > 0 && !list(row.submissions).some(item => item.round === row.openRound);
  const todo = own.filter(pending), archive = own.filter(row => !pending(row));
  $('student-assignments').replaceChildren(
    heading('待完成'), records(todo, studentAssignment, '没有待完成的作业。'),
    box('student-archive', heading('其他作业'), records(archive, studentAssignment, '没有其他作业。')));
}
function studentAssignment(row) {
  const submissions = list(row.submissions);
  const round = row.openRound;
  const already = submissions.some(item => item.round === round);
  const items = list(row.items).slice().sort((a, b) => a.position - b.position);
  const section = box('row');
  const form = nodes('form');
  form.id = `student-form-${row.id}`;
  const answerControls = [];
  const canSubmit = round > 0 && !already && items.length > 0;
  section.classList.add('student-task');
  const status = p(canSubmit ? (round > 1 ? '待订正' : '待作答') : already ? '已提交' : '未开放', `task-status${canSubmit ? ' ready' : ''}`);
  if (canSubmit) section.append(status, heading(row.title));
  const fields = records(items, (item, index) => {
    const position = item.position ?? index + 1;
    const control = field(`answer-${row.id}-${position}`, `第 ${position} 题作答`, {multiline: true, max: 2000});
    if (canSubmit) answerControls.push(control.input);
    return box('row', heading(`第 ${position} 题`, 'h4'), p(item.prompt, 'question-prompt'),
      item.hint ? details('查看题目提示', p(item.hint)) : '', canSubmit ? control.wrap : '');
  }, '这份作业没有题目。');
  if (canSubmit) {
    form.append(p(round > 1 ? `请提交第 ${round} 轮订正。上一轮原答不会被覆盖。` : '请提交第 1 轮原答。可留空，提交后不能改写。'), fields,
      box('chunk', submit(round > 1 ? '提交本轮订正' : '提交原答', `student-submit-${row.id}`)));
    onSubmit(form, async () => {
      const values = answerControls.map(input => input.value);
      const submitted = await api(`/student/assignments/${row.id}/submissions`, {round, answers: values});
      if (!form.isConnected) return;
      const answers = values.map((value, index) => ({position: items[index].position ?? index + 1, original: value}));
      const completed = studentAssignment({...row, submissions: [...submissions, {...submitted, round, answers}]});
      const archive = $('student-assignments').querySelector('.student-archive');
      if (!archive.querySelector('.rows')) archive.lastElementChild.replaceWith(box('rows'));
      archive.querySelector('.rows').prepend(completed);
      const pending = section.parentElement;
      section.remove();
      if (!pending.childElementCount) pending.replaceWith(p('没有待完成的作业。', 'muted'));
      completed.open = true;
      completed.querySelector('summary').focus();
      notify(`第 ${round} 轮原答已保存。可在作业下方查看判断。`);
    });
    section.append(form);
  } else {
    section.append(p(already ? `第 ${round} 轮已提交。若老师开放订正，请刷新数据。` : '暂未开放作答。'), fields);
  }
  section.append(box('chunk', heading('历次作答'), submissionHistory(submissions, studentGrading)), feedbackHistory(row.feedback));
  if (canSubmit) return section;
  const archive = nodes('details', null, 'student-task');
  const label = nodes('summary');
  label.append(nodes('span', row.title), status);
  archive.append(label, section);
  return archive;
}
