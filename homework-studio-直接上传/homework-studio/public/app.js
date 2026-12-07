// 教师工作台前端逻辑：纯原生 ESM，无框架、无外部请求。
// 约定：所有写操作都带 baseVersion；出错时保留教师已填内容，只提示、不清空。

const TIERS = ['diagnosis', 'consolidation', 'integration', 'exploration', 'recheck'];
const TIER_LABELS = {
  diagnosis: '诊断',
  consolidation: '巩固',
  integration: '融通',
  exploration: '探究',
  recheck: '复查',
};
const REVIEW_LABELS = { pending: '待审', approved: '已通过', needs_revision: '需修改' };
const REVIEW_DOTS = { pending: 'dot-pending', approved: 'dot-approved', needs_revision: 'dot-needs' };
const JOB_LABELS = {
  queued: '排队中',
  running: '生成中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  stale: '已过期',
};
const JOB_CHIP = {
  queued: 'chip-running',
  running: 'chip-running',
  completed: 'chip-approved',
  failed: 'chip-fail',
  cancelled: 'chip-tier',
  stale: 'chip-fail',
};
const TERMINAL = ['completed', 'failed', 'cancelled', 'stale'];

// 错误码 → 教师能看懂的一句话。技术细节只进控制台。
const ERROR_TEXT = {
  E_CONFIG_INVALID: '教学配置不合格，请按下面提示修改',
  E_IMPORT_INVALID: '这个项目文件无法导入',
  E_PAYLOAD_INVALID: '提交内容格式不对，请刷新页面重试',
  E_PAYLOAD_TOO_LARGE: '提交内容太大（超过 64KB），请删减后再试',
  E_NOT_FOUND: '找不到这条记录，可能已被删除',
  E_VERSION_CONFLICT: '内容已被更新，请刷新后再操作（你刚才填的内容没有丢）',
  E_NOT_REVIEWED: '还有题目没通过审核，暂不能定稿',
  E_TASK_STALE: '这次结果基于旧版本，已失效，请重新操作',
  E_TASK_NOT_CANCELLABLE: '任务已经结束，不能取消了',
  E_SCHEMA_INVALID: 'AI 返回的题目结构不合格，本次结果已整份拒收（没有改动已有题目）',
  E_MODEL_TIMEOUT: '模型响应超时，可以重试一次',
  E_MODEL_FAILED: '模型调用失败，本次没有写入任何题目',
  E_CONTEXT_UNAVAILABLE: '背景知识库暂时连不上（Vika 接线还没完成）',
  E_METHOD_NOT_ALLOWED: '服务不支持这个操作',
  E_INTERNAL: '服务内部错误，本次操作没有保存',
  E_NETWORK: '服务未启动或已断开。请在 homework-studio 目录运行 node src/main.mjs',
};

const el = (id) => document.getElementById(id);
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const trimText = (v) => (typeof v === 'string' ? v.trim() : '');

const state = {
  view: 'list',
  projectId: null,
  detail: null, // { project, questions, jobs, contextRefs, proposals }
  currentQuestionId: null,
  editing: false,
  reviseOpen: false,
  needsOpen: false,
  job: null,
  pollTimer: null,
  elapsedTimer: null,
  toastTimer: null,
  sampleData: false,
};

class ApiError extends Error {
  constructor(code, message, details) {
    super(message || ERROR_TEXT[code] || '请求失败');
    this.code = code;
    this.details = details;
  }
}

/** 统一请求：非 2xx 一律抛 ApiError，页面只处理一种错误形态。 */
async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('E_NETWORK', ERROR_TEXT.E_NETWORK);
  }
  const text = await res.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!res.ok) {
    const err = payload?.error;
    throw new ApiError(err?.code ?? 'E_INTERNAL', err?.message ?? '', err?.details);
  }
  return payload;
}

function toast(message, kind = 'info', ms = 4200) {
  const box = el('toast');
  box.textContent = message;
  box.className = `toast ${kind === 'info' ? '' : kind}`.trim();
  box.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    box.hidden = true;
  }, ms);
}

function busy(button, isBusy, busyLabel) {
  if (!button) return;
  if (isBusy) {
    button.dataset.label = button.textContent;
    button.disabled = true;
    if (busyLabel) button.textContent = busyLabel;
  } else {
    button.disabled = false;
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}

/** 300ms 后才显示「加载中」，避免快请求时闪一下。 */
function loadingSoon(container, text = '加载中…') {
  const timer = setTimeout(() => {
    container.innerHTML = `<div class="loading">${esc(text)}</div>`;
  }, 300);
  return () => clearTimeout(timer);
}

function reviewChip(status) {
  const cls = status === 'approved' ? 'chip-approved' : status === 'needs_revision' ? 'chip-needs' : 'chip-pending';
  return `<span class="chip ${cls}">${esc(REVIEW_LABELS[status] ?? status)}</span>`;
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ==================== 视图切换 ==================== */

function setView(name) {
  state.view = name;
  qsa('.view').forEach((section) => section.classList.toggle('active', section.id === `view-${name}`));
  qsa('#tabs button').forEach((btn) => {
    btn.setAttribute('aria-selected', String(btn.dataset.view === name));
  });
  if (name === 'list') refreshList();
}

function updateTabs() {
  const hasProject = Boolean(state.projectId);
  const hasQuestions = Boolean(state.detail?.questions?.length);
  qs('#tabs button[data-view="review"]').disabled = !hasQuestions;
  qs('#tabs button[data-view="finalize"]').disabled = !hasQuestions;
  qs('#tabs button[data-view="config"]').disabled = false;
  if (!hasProject) return;
}

/* ==================== 健康检查 ==================== */

async function checkHealth() {
  const pill = el('workerMeta');
  try {
    const health = await api('/api/health');
    el('offlineBanner').hidden = true;
    state.sampleData = Boolean(health.sampleData);
    el('sampleBanner').hidden = !health.sampleData;
    pill.classList.toggle('sample', Boolean(health.sampleData));
    pill.classList.remove('down');
    pill.textContent = health.sampleData ? '假 Worker（样例数据）' : '服务已连接';
    pill.title = `Worker：${health.worker}　数据库：${health.db}`;
    return true;
  } catch (error) {
    el('offlineBanner').hidden = false;
    el('sampleBanner').hidden = true;
    state.sampleData = false;
    pill.classList.add('down');
    pill.classList.remove('sample');
    pill.textContent = '服务未连接';
    pill.title = error.message;
    return false;
  }
}

/* ==================== 错误处理 ==================== */

/** 服务端字段名 → 表单里的小字提示位置。 */
function fieldSlot(field) {
  if (!field) return null;
  if (field.startsWith('questionCounts')) return qs('#configForm [data-for="questionCounts"]');
  if (field.startsWith('objectives')) return qs('#configForm [data-for="objectives"]');
  if (field.startsWith('learnedScope')) return qs('#configForm [data-for="learnedScope"]');
  if (field.startsWith('forbiddenScope')) return qs('#configForm [data-for="forbiddenScope"]');
  return qs(`#configForm [data-for="${CSS.escape(field)}"]`);
}

function clearFieldErrors() {
  qsa('#configForm [data-for]').forEach((node) => {
    node.textContent = '';
  });
  el('configFormError').hidden = true;
  el('configFormError').textContent = '';
}

function showFieldErrors(fields = []) {
  const grouped = new Map();
  for (const item of fields) {
    const slot = fieldSlot(item.field);
    if (!slot) continue;
    const list = grouped.get(slot) ?? [];
    list.push(item.message);
    grouped.set(slot, list);
  }
  for (const [slot, messages] of grouped) {
    if (slot) slot.textContent = messages.join('；');
  }
}

function showFormError(text) {
  const box = el('configFormError');
  box.textContent = text;
  box.hidden = false;
}

function describeFields(fields = [], limit = 6) {
  const items = fields
    .slice(0, limit)
    .map((f) => `<li>${esc(f.field ? `${f.field}：` : '')}${esc(f.message)}</li>`)
    .join('');
  return items ? `<ol>${items}</ol>` : '';
}

function handleError(error, context = {}) {
  if (!(error instanceof ApiError)) {
    console.error('[工作台] 未预期错误', error);
    toast('页面出错了，请刷新后重试', 'error');
    return;
  }
  console.warn('[工作台]', error.code, error.message, error.details ?? '');

  if (error.code === 'E_NETWORK') el('offlineBanner').hidden = false;

  if (error.code === 'E_CONFIG_INVALID') {
    const fields = error.details?.fields ?? [];
    showFieldErrors(fields);
    showFormError(`${ERROR_TEXT.E_CONFIG_INVALID}：\n${fields.map((f) => f.message).join('\n')}`);
    setView('config');
    toast('配置还有不合格的地方，请看红字提示', 'warn');
    return;
  }

  if (error.code === 'E_NOT_REVIEWED') {
    const seqs = error.details?.pendingSeqs ?? [];
    toast(seqs.length
      ? `还有 ${seqs.length} 道题没通过：第 ${seqs.join('、')} 题`
      : ERROR_TEXT.E_NOT_REVIEWED, 'warn');
    renderFinalize();
    return;
  }

  if (error.code === 'E_VERSION_CONFLICT' || error.code === 'E_TASK_STALE') {
    toast(`${ERROR_TEXT[error.code]}（${error.message}）`, 'warn');
    if (context.reload) context.reload();
    return;
  }

  if (error.code === 'E_SCHEMA_INVALID') {
    const fields = error.details?.fields ?? [];
    toast(`${ERROR_TEXT.E_SCHEMA_INVALID}`, 'error');
    if (context.container) {
      context.container.innerHTML = `<div class="job-error">${esc(ERROR_TEXT.E_SCHEMA_INVALID)}${describeFields(fields, 5)}</div>`;
    }
    return;
  }

  toast(`${ERROR_TEXT[error.code] ?? error.message}`, 'error');
}

/* ==================== V1 项目列表 ==================== */

function projectItemHtml(project) {
  const statusChip = project.status === 'finalized'
    ? '<span class="chip chip-final">已定稿</span>'
    : '<span class="chip chip-draft">草稿</span>';
  const counts = project.questionCount
    ? `${project.questionCount} 题 · 待审 ${project.pendingCount} · 已通过 ${project.approvedCount}`
    : '还没有题目';
  return `
    <button class="project-item" data-project="${esc(project.id)}">
      <span>
        <span class="project-title">${esc(project.grade)} · ${esc(project.topic)}</span>
        <span class="project-meta">${esc(counts)}　更新于 ${esc(fmtTime(project.updatedAt))}</span>
      </span>
      <span class="project-side">${statusChip}</span>
    </button>`;
}

async function refreshList() {
  const box = el('projectList');
  const cancel = loadingSoon(box, '正在读取作业列表…');
  try {
    const list = await api('/api/projects');
    cancel();
    if (!list.length) {
      box.innerHTML = `
        <div class="empty">
          <p>还没有作业。点「新建作业」填一份教学配置，就能生成第一份分层作业。</p>
        </div>`;
      return;
    }
    const drafts = list.filter((p) => p.status !== 'finalized');
    const finals = list.filter((p) => p.status === 'finalized');
    const parts = [];
    if (drafts.length) {
      parts.push('<div class="list-group-title">进行中</div>');
      parts.push(...drafts.map(projectItemHtml));
    }
    if (finals.length) {
      parts.push('<div class="list-group-title">已定稿</div>');
      parts.push(...finals.map(projectItemHtml));
    }
    box.innerHTML = parts.join('');
  } catch (error) {
    cancel();
    box.innerHTML = '<div class="empty"><p>读取失败，请确认服务是否在运行。</p></div>';
    handleError(error);
  }
}

/* ==================== V2 教学配置 ==================== */

function fillConfigForm(project) {
  const form = el('configForm');
  if (!project) {
    form.reset();
    updateCountTotal();
    return;
  }
  form.elements.grade.value = project.grade ?? '';
  form.elements.topic.value = project.topic ?? '';
  form.elements.objectives.value = (project.objectives ?? []).join('\n');
  form.elements.learnedScope.value = (project.learnedScope ?? []).join('\n');
  form.elements.forbiddenScope.value = (project.forbiddenScope ?? []).join('\n');
  for (const tier of TIERS) {
    form.elements[`c_${tier}`].value = String(project.questionCounts?.[tier] ?? 0);
  }
  form.elements.targetMinutes.value = String(project.targetMinutes ?? 25);
  updateCountTotal();
}

function readConfigForm() {
  const form = el('configForm');
  const value = (name) => trimText(form.elements[name].value);
  const lines = (name) => value(name).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const questionCounts = {};
  for (const tier of TIERS) {
    questionCounts[tier] = Number.parseInt(form.elements[`c_${tier}`].value, 10) || 0;
  }
  return {
    grade: value('grade'),
    topic: value('topic'),
    objectives: lines('objectives'),
    learnedScope: lines('learnedScope'),
    forbiddenScope: lines('forbiddenScope'),
    questionCounts,
    targetMinutes: Number.parseInt(form.elements.targetMinutes.value, 10),
  };
}

/** 提交前的本页自检，规则与后端保持一致；不合格就不发请求。 */
function checkConfigLocal(config) {
  const errors = [];
  if (!config.grade) errors.push({ field: 'grade', message: '年级不能为空' });
  else if (config.grade.length > 40) errors.push({ field: 'grade', message: '年级最多 40 字' });
  if (!config.topic) errors.push({ field: 'topic', message: '主题不能为空' });
  else if (config.topic.length > 120) errors.push({ field: 'topic', message: '主题最多 120 字' });

  if (config.objectives.length < 1) errors.push({ field: 'objectives', message: '学习目标至少写 1 条' });
  if (config.objectives.length > 8) errors.push({ field: 'objectives', message: '学习目标最多 8 条' });
  if (config.objectives.some((s) => s.length > 120)) {
    errors.push({ field: 'objectives', message: '每条学习目标最多 120 字' });
  }
  if (config.learnedScope.length < 1) errors.push({ field: 'learnedScope', message: '已学范围至少写 1 条' });
  if (config.learnedScope.length > 24) errors.push({ field: 'learnedScope', message: '已学范围最多 24 条' });
  if (config.forbiddenScope.length > 24) errors.push({ field: 'forbiddenScope', message: '禁用范围最多 24 条' });

  let total = 0;
  for (const tier of TIERS) {
    const n = config.questionCounts[tier];
    if (!Number.isInteger(n) || n < 0 || n > 12) {
      errors.push({ field: 'questionCounts', message: `${TIER_LABELS[tier]}题量需在 0–12 之间` });
    } else {
      total += n;
    }
  }
  if (total < 4 || total > 16) errors.push({ field: 'questionCounts', message: `题目总数需在 4–16 题之间，当前 ${total} 题` });

  if (!Number.isInteger(config.targetMinutes) || config.targetMinutes < 5 || config.targetMinutes > 60) {
    errors.push({ field: 'targetMinutes', message: '预计用时需在 5–60 分钟之间' });
  }
  return errors;
}

function updateCountTotal() {
  const form = el('configForm');
  const total = TIERS.reduce((sum, tier) => sum + (Number.parseInt(form.elements[`c_${tier}`].value, 10) || 0), 0);
  const node = el('countTotal');
  node.textContent = `共 ${total} 题（需 4–16 题）`;
  node.classList.toggle('bad', total < 4 || total > 16);
}

/* ==================== 生成任务 ==================== */

function stopTimers() {
  clearTimeout(state.pollTimer);
  clearInterval(state.elapsedTimer);
  state.pollTimer = null;
  state.elapsedTimer = null;
}

function showJobPanel(job) {
  state.job = job;
  const panel = el('jobPanel');
  panel.hidden = false;
  el('jobId').textContent = job.id;
  const chip = el('jobStatus');
  chip.className = `chip ${JOB_CHIP[job.status] ?? 'chip-tier'}`;
  chip.textContent = JOB_LABELS[job.status] ?? job.status;
  el('btnCancelJob').disabled = TERMINAL.includes(job.status);
  const hint = el('jobHint');
  hint.className = 'muted';
  hint.textContent = job.status === 'completed'
    ? `共生成 ${state.detail?.questions?.length ?? 0} 道题，正在进入审阅。`
    : '任务在后台执行。';
}

/**
 * 轮询任务状态。每 1.5 秒问一次；结束（完成/失败/取消/过期）就停。
 * onDone 只在拿到终止状态后调用一次。
 */
function pollJob(projectId, taskId, { onTick, onDone }) {
  stopTimers();
  const startedAt = Date.now();
  const elapsed = () => `${Math.round((Date.now() - startedAt) / 1000)} 秒`;
  if (el('jobElapsed')) el('jobElapsed').textContent = '已用 0 秒';
  state.elapsedTimer = setInterval(() => {
    if (el('jobElapsed') && !el('jobPanel').hidden) el('jobElapsed').textContent = `已用 ${elapsed()}`;
  }, 500);

  const tick = async () => {
    let job;
    try {
      job = await api(`/api/projects/${projectId}/jobs/${taskId}`);
    } catch (error) {
      stopTimers();
      handleError(error);
      return;
    }
    if (onTick) onTick(job);
    if (TERMINAL.includes(job.status)) {
      stopTimers();
      await onDone(job);
      return;
    }
    state.pollTimer = setTimeout(tick, 1500);
  };
  state.pollTimer = setTimeout(tick, 500);
}

async function onGenerateDone(job) {
  showJobPanel(job);
  const hint = el('jobHint');
  if (job.status === 'completed') {
    await loadProject(state.projectId);
    showJobPanel(job);
    toast(`生成完成，共 ${state.detail.questions.length} 道题。`, 'ok');
    setView('review');
    return;
  }
  if (job.status === 'cancelled') {
    hint.className = 'muted';
  hint.textContent = '任务已取消。';
    toast('任务已取消', 'warn');
    return;
  }
  if (job.status === 'stale') {
    hint.className = 'muted';
    hint.textContent = '生成期间项目被修改，本次结果作废，请重新生成。';
    await loadProject(state.projectId);
    toast('生成期间项目被改动，本次结果已作废', 'warn');
    return;
  }
  // failed
  const detail = job.errorDetail ?? {};
  const fields = detail.fields ?? [];
  hint.className = 'job-error';
  hint.innerHTML = `${esc(ERROR_TEXT[job.errorCode] ?? '生成失败')}${describeFields(fields, 5)}`;
  toast(ERROR_TEXT[job.errorCode] ?? '生成失败，没有写入题目', 'error');
}

async function submitConfig(ev) {
  ev.preventDefault();
  clearFieldErrors();
  const config = readConfigForm();
  const localErrors = checkConfigLocal(config);
  if (localErrors.length) {
    showFieldErrors(localErrors);
    showFormError(`还有 ${localErrors.length} 处需要修改：\n${localErrors.map((e) => e.message).join('\n')}`);
    el('configForm').elements[localErrors[0].field?.split('.')[0] ?? 'grade']?.focus?.();
    toast('配置还不完整', 'warn');
    return;
  }

  const button = el('btnGenerate');
  busy(button, true, '提交中…');
  try {
    let projectId = state.projectId;
    let baseVersion = state.detail?.project?.version;
    if (!projectId) {
      const project = await api('/api/projects', { method: 'POST', body: config });
      projectId = project.id;
      baseVersion = project.version;
      state.projectId = projectId;
    }
    const job = await api(`/api/projects/${projectId}/generation-jobs`, {
      method: 'POST',
      body: { config, baseVersion },
    });
    if (job.deduplicated) toast('已有一个生成任务在跑，这次没有重复提交', 'warn');
    // 先取一次最新详情：让 baseVersion 与后续写入对齐
    await loadProject(projectId);
    pollJob(projectId, job.taskId, { onTick: showJobPanel, onDone: onGenerateDone });
    showJobPanel({ ...job, id: job.taskId });
  } catch (error) {
    handleError(error, { reload: () => loadProject(state.projectId) });
  } finally {
    busy(button, false);
  }
}

async function saveDraftOnly() {
  clearFieldErrors();
  const config = readConfigForm();
  const localErrors = checkConfigLocal(config);
  if (localErrors.length) {
    showFieldErrors(localErrors);
    showFormError(`还有 ${localErrors.length} 处需要修改：\n${localErrors.map((e) => e.message).join('\n')}`);
    return;
  }
  const button = el('btnSaveDraft');
  busy(button, true, '保存中…');
  try {
    const project = await api('/api/projects', { method: 'POST', body: config });
    state.projectId = project.id;
    await loadProject(project.id);
    toast('草稿已保存', 'ok');
    setView('review');
    if (!state.detail.questions.length) {
      setView('config');
      toast('草稿已保存，尚未生成题目。', 'ok');
    }
  } catch (error) {
    handleError(error);
  } finally {
    busy(button, false);
  }
}

/* ==================== 打开项目 / 读取详情 ==================== */

async function loadProject(projectId) {
  const pane = el('questionPane');
  const cancel = loadingSoon(pane, '正在读取题目…');
  try {
    const detail = await api(`/api/projects/${projectId}`);
    cancel();
    state.projectId = projectId;
    state.detail = detail;
    state.editing = false;
    state.reviseOpen = false;
    state.needsOpen = false;
    if (!detail.questions.some((q) => q.id === state.currentQuestionId)) {
      state.currentQuestionId = detail.questions[0]?.id ?? null;
    }
    fillConfigForm(detail.project);
    updateConfigActions();
    updateTabs();
    renderReview();
    renderFinalize();
    return detail;
  } catch (error) {
    cancel();
    handleError(error);
    return null;
  }
}

async function openProject(projectId) {
  const detail = await loadProject(projectId);
  if (!detail) return;
  if (detail.questions.length) setView('review');
  else {
    setView('config');
    toast('还没有题目，先生成。', 'warn');
  }
}

/* ==================== V3 题目审阅 ==================== */

function currentQuestion() {
  return state.detail?.questions.find((q) => q.id === state.currentQuestionId) ?? null;
}

function openProposalsFor(questionId) {
  return (state.detail?.proposals ?? []).filter((p) => p.questionId === questionId && p.status === 'open');
}

function renderReview() {
  const d = state.detail;
  if (!d) return;
  el('reviewTitle').textContent = d.project.topic ? `${d.project.grade} · ${d.project.topic}` : '题目审阅';
  const total = d.questions.length;
  const approved = d.questions.filter((q) => q.reviewStatus === 'approved').length;
  const pending = d.questions.filter((q) => q.reviewStatus === 'pending').length;
  const needs = d.questions.filter((q) => q.reviewStatus === 'needs_revision').length;
  el('reviewSummary').textContent = total
    ? `共 ${total} 题 · 已通过 ${approved} · 待审 ${pending} · 需修改 ${needs}`
    : '这个项目还没有题目。';
  renderQuestionList();
  renderQuestionPane();
}

function renderQuestionList() {
  const box = el('questionList');
  const questions = state.detail?.questions ?? [];
  if (!questions.length) {
    box.innerHTML = '<div class="loading">还没有题目</div>';
    return;
  }
  box.innerHTML = questions
    .map((q) => `
      <button class="qlist-item" data-question="${esc(q.id)}" aria-current="${q.id === state.currentQuestionId}">
        <span class="qlist-seq">${q.seq}</span>
        <span>
          <span>${esc(TIER_LABELS[q.tier] ?? q.tier)}</span>
          <span class="chip chip-tier" style="margin-left:6px">${q.minutes} 分钟</span>
        </span>
        <span class="dot ${REVIEW_DOTS[q.reviewStatus] ?? 'dot-pending'}" title="${esc(REVIEW_LABELS[q.reviewStatus] ?? q.reviewStatus)}"></span>
      </button>`)
    .join('');
}

function blockHtml(title, text, cls = '') {
  if (!text) return '';
  return `
    <div class="block">
      <p class="block-title">${esc(title)}</p>
      <p class="block-body ${cls}">${esc(text)}</p>
    </div>`;
}

function editFormHtml(q) {
  return `
    <div class="subform" data-role="edit-form">
      <label class="field">
        <span class="label">题干</span>
        <textarea name="stem" rows="3">${esc(q.stem)}</textarea>
      </label>
      <label class="field">
        <span class="label">答案</span>
        <textarea name="answer" rows="2">${esc(q.answer)}</textarea>
      </label>
      <label class="field">
        <span class="label">解析</span>
        <textarea name="solution" rows="4">${esc(q.solution)}</textarea>
      </label>
      <label class="field">
        <span class="label">支架提示（可留空）</span>
        <textarea name="scaffold" rows="2">${esc(q.scaffold ?? '')}</textarea>
      </label>
      <label class="field field-inline">
        <span class="label">预计用时（分钟）</span>
        <input type="number" name="minutes" min="1" max="30" value="${esc(q.minutes)}">
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-primary" data-action="save-edit">保存修改</button>
        <button type="button" class="btn btn-ghost" data-action="cancel-edit">取消</button>
        <span class="muted">保存后退回待审。</span>
      </div>
    </div>`;
}

function compareHtml(q, proposal) {
  const rows = [
    ['题干', 'stem'],
    ['答案', 'answer'],
    ['解析', 'solution'],
    ['支架提示', 'scaffold'],
    ['预计用时', 'minutes'],
  ].filter(([, key]) => proposal.content[key] !== undefined);

  const body = rows
    .map(([label, key]) => {
      const oldValue = q[key] ?? '';
      const newValue = proposal.content[key] ?? '';
      const changed = String(oldValue) !== String(newValue);
      return `
        <div class="c-label${changed ? ' c-changed' : ''}">${esc(label)}</div>
        <div class="c-old">${esc(oldValue === '' ? '（空）' : oldValue)}</div>
        <div class="c-new">${esc(newValue === '' ? '（空）' : newValue)}</div>`;
    })
    .join('');

  return `
    <div class="compare" data-proposal="${esc(proposal.id)}">
      <div class="compare-head">
        <span>AI 建议（第 ${q.seq} 题，${esc(fmtTime(proposal.createdAt))}）</span>
      </div>
      <div class="compare-grid">
        <div class="c-label">项目</div>
        <div class="c-label">原题</div>
        <div class="c-label">AI 建议</div>
        ${body}
      </div>
      <div class="compare-foot">
        <button type="button" class="btn btn-ghost btn-sm" data-action="discard-proposal" data-proposal="${esc(proposal.id)}">放弃这条建议</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="apply-proposal" data-proposal="${esc(proposal.id)}">采用这条建议</button>
      </div>
    </div>`;
}

function renderQuestionPane() {
  const pane = el('questionPane');
  const q = currentQuestion();
  if (!q) {
    pane.innerHTML = '<div class="empty"><p>先从左侧选一道题。</p></div>';
    return;
  }
  const objectives = state.detail?.project?.objectives ?? [];
  const objectiveText = (q.objectiveIds ?? [])
    .map((i) => objectives[i])
    .filter(Boolean)
    .join('；');
  const proposals = openProposalsFor(q.id);

  pane.innerHTML = `
    <div class="qhead">
      <h3>第 ${q.seq} 题</h3>
      <span class="chip chip-tier">${esc(TIER_LABELS[q.tier] ?? q.tier)}</span>
      ${reviewChip(q.reviewStatus)}
      <span class="muted">建议 ${q.minutes} 分钟</span>
      <span class="spacer"></span>
      <span class="muted">版本 v${q.version}</span>
    </div>
    ${objectiveText ? `<p class="objectives-line">对应目标：${esc(objectiveText)}</p>` : ''}
    ${state.editing ? editFormHtml(q) : `
      ${blockHtml('题干', q.stem)}
      ${blockHtml('答案', q.answer, 'answer')}
      ${blockHtml('解析', q.solution)}
      ${blockHtml('支架提示', q.scaffold, 'hint')}
    `}
    ${state.editing ? '' : `
      <div class="action-bar">
        <button type="button" class="btn btn-primary" data-action="approve">通过</button>
        <button type="button" class="btn" data-action="toggle-needs">需修改</button>
        <span class="spacer"></span>
        <button type="button" class="btn btn-ghost" data-action="toggle-edit">编辑此题</button>
        <button type="button" class="btn btn-ghost" data-action="toggle-revise">AI 帮我改</button>
      </div>
      ${state.needsOpen ? `
        <div class="subform">
          <label class="field">
            <span class="label">原因</span>
            <textarea name="review-note" rows="2" placeholder="例：数字太大"></textarea>
          </label>
          <div class="form-actions">
            <button type="button" class="btn btn-primary" data-action="submit-needs">标记为需修改</button>
            <button type="button" class="btn btn-ghost" data-action="toggle-needs">取消</button>
          </div>
        </div>` : ''}
      ${state.reviseOpen ? `
        <div class="subform">
          <label class="field">
            <span class="label">想怎么改？</span>
            <textarea name="instruction" rows="2" placeholder="例：题干再短一点"></textarea>
          </label>
          <div class="form-actions">
            <button type="button" class="btn btn-primary" data-action="submit-revise">让 AI 给出建议</button>
            <button type="button" class="btn btn-ghost" data-action="toggle-revise">取消</button>
          </div>
        </div>` : ''}
    `}
    ${proposals.map((p) => compareHtml(q, p)).join('')}`;
}

async function approveCurrent() {
  const q = currentQuestion();
  if (!q) return;
  try {
    await api(`/api/projects/${state.projectId}/questions/${q.id}/review`, {
      method: 'POST',
      body: { result: 'approved', baseVersion: q.version },
    });
    const seq = q.seq;
    await loadProject(state.projectId);
    const next = state.detail.questions.find((x) => x.seq > seq && x.reviewStatus !== 'approved')
      ?? state.detail.questions.find((x) => x.reviewStatus !== 'approved');
    if (next) state.currentQuestionId = next.id;
    renderReview();
    toast(`第 ${seq} 题已通过`, 'ok', 2200);
  } catch (error) {
    handleError(error, { reload: () => loadProject(state.projectId) });
  }
}

async function submitNeedsRevision() {
  const q = currentQuestion();
  if (!q) return;
  const note = qs('#questionPane textarea[name="review-note"]')?.value ?? '';
  try {
    await api(`/api/projects/${state.projectId}/questions/${q.id}/review`, {
      method: 'POST',
      body: { result: 'needs_revision', note: note.trim() || undefined, baseVersion: q.version },
    });
    state.needsOpen = false;
    await loadProject(state.projectId);
    toast(`第 ${q.seq} 题已标记为需修改`, 'ok', 2600);
  } catch (error) {
    handleError(error, { reload: () => loadProject(state.projectId) });
  }
}

async function saveEdit() {
  const q = currentQuestion();
  const form = qs('#questionPane [data-role="edit-form"]');
  if (!q || !form) return;
  const field = (name) => form.querySelector(`[name="${name}"]`)?.value ?? '';
  const body = {
    stem: field('stem').trim(),
    answer: field('answer').trim(),
    solution: field('solution').trim(),
    scaffold: field('scaffold').trim(),
    minutes: Number.parseInt(field('minutes'), 10),
    baseVersion: q.version,
  };
  if (!body.stem || !body.answer || !body.solution) {
    toast('题干、答案、解析都不能留空', 'warn');
    return;
  }
  if (!Number.isInteger(body.minutes) || body.minutes < 1 || body.minutes > 30) {
    toast('预计用时需在 1–30 分钟之间', 'warn');
    return;
  }
  const button = qs('#questionPane [data-action="save-edit"]');
  busy(button, true, '保存中…');
  try {
    await api(`/api/projects/${state.projectId}/questions/${q.id}`, { method: 'PATCH', body });
    state.editing = false;
    await loadProject(state.projectId);
    toast('已保存，该题退回待审。', 'ok');
  } catch (error) {
    // 冲突时不清空教师输入：只提示并可选刷新
    handleError(error, { reload: () => loadProject(state.projectId) });
  } finally {
    busy(button, false);
  }
}

async function submitRevision() {
  const q = currentQuestion();
  if (!q) return;
  const instruction = qs('#questionPane textarea[name="instruction"]')?.value.trim() ?? '';
  if (!instruction) {
    toast('请填写修改意见', 'warn');
    return;
  }
  const button = qs('#questionPane [data-action="submit-revise"]');
  busy(button, true, '提交中…');
  try {
    const job = await api(`/api/projects/${state.projectId}/questions/${q.id}/revision-jobs`, {
      method: 'POST',
      body: { instruction, baseVersion: q.version },
    });
    state.reviseOpen = false;
    renderQuestionPane();
    toast('已提交，正在等 AI 的建议…', 'info', 2600);
    pollJob(state.projectId, job.taskId, {
      onDone: async (done) => {
        await loadProject(state.projectId);
        if (done.status === 'completed') toast('AI 建议已到', 'ok');
        else if (done.status === 'stale') toast('这道题在你等待期间被改了，AI 建议已作废', 'warn');
        else if (done.status === 'failed') toast(ERROR_TEXT[done.errorCode] ?? 'AI 改题失败', 'error');
        else if (done.status === 'cancelled') toast('改题任务已取消', 'warn');
      },
    });
  } catch (error) {
    handleError(error, { reload: () => loadProject(state.projectId) });
  } finally {
    busy(button, false);
  }
}

async function applyProposal(proposalId) {
  const q = currentQuestion();
  if (!q) return;
  try {
    await api(`/api/projects/${state.projectId}/proposals/${proposalId}/apply`, {
      method: 'POST',
      body: { baseVersion: q.version },
    });
    await loadProject(state.projectId);
    toast('已采用建议，该题退回待审。', 'ok');
  } catch (error) {
    handleError(error, { reload: () => loadProject(state.projectId) });
  }
}

async function discardProposal(proposalId) {
  try {
    await api(`/api/projects/${state.projectId}/proposals/${proposalId}/discard`, { method: 'POST' });
    await loadProject(state.projectId);
    toast('已放弃，题目未改动', 'info', 2400);
  } catch (error) {
    handleError(error);
  }
}

function onQuestionPaneClick(ev) {
  const button = ev.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'approve') return approveCurrent();
  if (action === 'toggle-needs') {
    state.needsOpen = !state.needsOpen;
    return renderQuestionPane();
  }
  if (action === 'submit-needs') return submitNeedsRevision();
  if (action === 'toggle-edit') {
    state.editing = !state.editing;
    return renderQuestionPane();
  }
  if (action === 'save-edit') return saveEdit();
  if (action === 'cancel-edit') {
    state.editing = false;
    return renderQuestionPane();
  }
  if (action === 'toggle-revise') {
    state.reviseOpen = !state.reviseOpen;
    return renderQuestionPane();
  }
  if (action === 'submit-revise') return submitRevision();
  if (action === 'apply-proposal') return applyProposal(button.dataset.proposal);
  if (action === 'discard-proposal') return discardProposal(button.dataset.proposal);
  return undefined;
}

/* ==================== V4 定稿与导出 ==================== */

function fileSafe(text) {
  return String(text ?? '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || '作业';
}

function renderFinalize() {
  const box = el('finalizeBody');
  const d = state.detail;
  if (!d || !d.questions.length) {
    box.innerHTML = '<div class="empty"><p>还没有题目。</p></div>';
    return;
  }
  const total = d.questions.length;
  const approved = d.questions.filter((q) => q.reviewStatus === 'approved').length;
  const notPassed = d.questions.filter((q) => q.reviewStatus !== 'approved');
  const ready = notPassed.length === 0;
  const finalized = d.project.status === 'finalized';

  const pendingLinks = notPassed
    .map((q) => `<button type="button" class="btn btn-ghost btn-sm" data-action="goto" data-question="${esc(q.id)}">第 ${q.seq} 题</button>`)
    .join(' ');

  box.innerHTML = `
    <div class="stat-row">
      <div class="stat">
        <div class="stat-num">${total}</div>
        <div class="stat-label">总题数</div>
      </div>
      <div class="stat">
        <div class="stat-num" style="color:var(--ok)">${approved}</div>
        <div class="stat-label">已通过</div>
      </div>
      <div class="stat">
        <div class="stat-num" style="color:${ready ? 'var(--ok)' : 'var(--danger)'}">${notPassed.length}</div>
        <div class="stat-label">未通过</div>
      </div>
    </div>
    ${ready
      ? `<p class="notice ok">全部 ${total} 道题已通过审核。</p>`
      : `<p class="notice">还有 ${notPassed.length} 道题未通过审核：<br>${pendingLinks}</p>`}
    <div class="export-row" style="margin-bottom:18px">
      <button type="button" class="btn btn-primary" data-action="finalize" ${ready && !finalized ? '' : 'disabled'}>
        ${finalized ? '已定稿' : '定稿'}
      </button>
    </div>
    <div class="export-row">
      <button type="button" class="btn" data-action="export" data-view="student">导出学生版（无答案）</button>
      <button type="button" class="btn" data-action="export" data-view="teacher">导出教师版（含答案）</button>
      <button type="button" class="btn btn-ghost" data-action="export" data-view="json">导出项目文件</button>
    </div>
    <p class="muted" style="margin-top:12px">
      学生版不含答案；导出为当前快照。
      ${state.sampleData ? '<strong>当前是样例数据（假 Worker），导出的文件头已标注，不可直接发给学生。</strong>' : ''}
    </p>`;
}

async function doFinalize() {
  try {
    await api(`/api/projects/${state.projectId}/finalize`, { method: 'POST' });
    await loadProject(state.projectId);
    toast('已定稿。学生版现在可以打印发给学生了。', 'ok');
  } catch (error) {
    handleError(error);
  }
}

async function exportView(view) {
  const label = view === 'student' ? '学生版' : view === 'teacher' ? '教师版' : '项目';
  const ext = view === 'json' ? 'json' : 'md';
  try {
    const res = await fetch(`/api/projects/${state.projectId}/export?view=${view}`);
    if (!res.ok) {
      const text = await res.text();
      let payload = null;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
      throw new ApiError(payload?.error?.code ?? 'E_INTERNAL', payload?.error?.message ?? '', payload?.error?.details);
    }
    const blob = await res.blob();
    const name = `${fileSafe(state.detail?.project?.grade)}_${fileSafe(state.detail?.project?.topic)}_${label}.${ext}`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(`已导出${label}`, 'ok', 2600);
  } catch (error) {
    handleError(error);
  }
}

function onFinalizeClick(ev) {
  const button = ev.target.closest('[data-action]');
  if (!button) return;
  if (button.dataset.action === 'finalize') return doFinalize();
  if (button.dataset.action === 'export') return exportView(button.dataset.view);
  if (button.dataset.action === 'goto') {
    state.currentQuestionId = button.dataset.question;
    setView('review');
    return renderReview();
  }
  return undefined;
}

/* ==================== 导入项目文件 ==================== */

async function importFile(file) {
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch {
    toast('这个文件不是合法的 JSON，无法导入', 'error');
    return;
  }
  try {
    const result = await api('/api/projects/import', { method: 'POST', body: payload });
    const warnings = result.warnings ?? [];
    if (warnings.length) {
      toast(`已导入，但有 ${warnings.length} 处提醒：\n${warnings.slice(0, 3).join('\n')}`, 'warn', 7000);
    } else {
      toast('已导入项目', 'ok');
    }
    await refreshList();
    await openProject(result.project.id);
  } catch (error) {
    handleError(error);
  }
}

/* ==================== 事件绑定与初始化 ==================== */

function updateConfigActions() {
  const exists = Boolean(state.projectId);
  el('btnSaveDraft').hidden = exists;
  el('btnGenerate').textContent = exists ? '按当前配置重新生成' : '开始生成';
}

function bindEvents() {
  el('tabs').addEventListener('click', (ev) => {
    const button = ev.target.closest('button[data-view]');
    if (!button || button.disabled) return;
    setView(button.dataset.view);
  });

  el('workerMeta').addEventListener('click', () => {
    checkHealth().then((ok) => {
      if (ok) refreshList();
    });
  });

  el('btnNew').addEventListener('click', () => {
    state.projectId = null;
    state.detail = null;
    state.currentQuestionId = null;
    state.editing = false;
    clearFieldErrors();
    fillConfigForm(null);
    updateConfigActions();
    updateTabs();
    setView('config');
    el('jobPanel').hidden = true;
    qs('#configForm input[name="grade"]').focus();
  });

  el('configForm').addEventListener('submit', submitConfig);
  el('btnSaveDraft').addEventListener('click', saveDraftOnly);
  el('configForm').addEventListener('input', (ev) => {
    if (ev.target.name?.startsWith('c_')) updateCountTotal();
  });

  el('projectList').addEventListener('click', (ev) => {
    const item = ev.target.closest('[data-project]');
    if (item) openProject(item.dataset.project);
  });

  el('questionList').addEventListener('click', (ev) => {
    const item = ev.target.closest('[data-question]');
    if (!item) return;
    state.currentQuestionId = item.dataset.question;
    state.editing = false;
    state.reviseOpen = false;
    state.needsOpen = false;
    renderQuestionList();
    renderQuestionPane();
  });

  el('questionPane').addEventListener('click', onQuestionPaneClick);
  el('finalizeBody').addEventListener('click', onFinalizeClick);

  el('btnCancelJob').addEventListener('click', async () => {
    if (!state.job) return;
    try {
      const result = await api(`/api/projects/${state.projectId}/jobs/${state.job.id}/cancel`, { method: 'POST' });
      if (result.cancelled) {
        toast('已请求取消任务', 'warn');
        showJobPanel(result.job);
      } else {
        toast(result.reason ?? '这个任务不能取消了', 'warn');
      }
    } catch (error) {
      handleError(error);
    }
  });

  el('importFile').addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    if (file) importFile(file);
    ev.target.value = '';
  });

  window.addEventListener('beforeunload', () => {
    stopTimers();
  });
}

async function init() {
  bindEvents();
  updateCountTotal();
  updateConfigActions();
  updateTabs();
  const online = await checkHealth();
  await refreshList();
  if (!online) toast(ERROR_TEXT.E_NETWORK, 'error', 9000);
}

init();
