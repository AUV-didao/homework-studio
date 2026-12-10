// 出题页（I-25）：/build 的图形入口——题库选题＋手编题目 → 存草稿 → 改分类 → 发布。
// 全部经服务端接口复用既有工具动作（save_draft / revise_classification / publish），本页不自创规则。
const TYPES = ['计算', '解答', '证明', '填空', '选择'];
const DIFFS = ['基础', '中等', '困难'];
const $ = (id) => document.getElementById(id);
let classId = hsClassId();
let items = [];
let goals = [];
let quotas = null;
let editingDraft = null;
const BANK_PAGE_SIZE = 12;
let bankQuestions = [];
let bankPage = 0;
let bankRequest = 0;
let bankEditing = null;
let composeView = 'bank';
const composeScroll = { bank: 0, draft: 0 };

const sel = (options, value) => options.map((o) =>
  `<option value="${hsEsc(o)}" ${o === value ? 'selected' : ''}>${hsEsc(o)}</option>`).join('');

function itemRow(it, i) {
  return `<div class="qrow" data-i="${i}">
    <textarea data-f="prompt" placeholder="题面">${hsEsc(it.prompt)}</textarea>
    <input data-f="hint" value="${hsEsc(it.hint || '')}" placeholder="提示（分层支持，学生可见；可空）" style="width:100%;margin-top:6px">
    <div class="qmeta">
      <select data-f="itemType">${sel(TYPES, it.itemType)}</select>
      <select data-f="difficulty">${sel(DIFFS, it.difficulty)}</select>
      <input data-f="variantKey" value="${hsEsc(it.variantKey || 'base')}" style="width:90px" title="变体">
      <select data-f="goalId"><option value="">不挂目标</option>${goals.map((g) =>
        `<option value="${g.id}" ${g.id === it.goalId ? 'selected' : ''}>${hsEsc(g.name)}</option>`).join('')}</select>
      <input data-f="examMethod" value="${hsEsc(it.examMethod || '')}" placeholder="考法（难题必填）" style="width:150px">
      <button class="secondary" data-act="del">删除</button>
    </div>
  </div>`;
}

function renderItems() {
  $('itemsBox').innerHTML = items.map(itemRow).join('') || '<p class="muted">还没有题目。<button class="ghost small" id="draftPick">前往题库选题</button>或手编一题。</p>';
  if ($('draftPick')) $('draftPick').onclick = () => switchCompose('bank');
  const min = quotas?.minItems ?? 8;
  $('countLine').textContent = `已选 ${items.length} 题（下限 ${min} 题）`;
  $('composeCount').textContent = items.length;
  updateBankSelection();
  $('itemsBox').querySelectorAll('.qrow').forEach((row) => {
    const i = Number(row.dataset.i);
    row.querySelectorAll('[data-f]').forEach((el) => {
      el.onchange = () => { items[i][el.dataset.f] = el.value; };
    });
    row.querySelector('[data-act="del"]').onclick = () => { items.splice(i, 1); renderItems(); };
  });
}

function updateBankSelection() {
  const counts = new Map();
  for (const { bankId } of items) {
    if (bankId) counts.set(bankId, (counts.get(bankId) || 0) + 1);
  }
  $('bankList').querySelectorAll('.bank-item').forEach((card) => {
    const count = counts.get(card.dataset.bankId) || 0;
    card.classList.toggle('is-added', count > 0);
    card.querySelector('.bank-added').textContent = count ? `已加入 ${count} 次` : '';
  });
}

function resetBankFilters() {
  for (const id of ['bankUnit', 'bankDiff', 'bankQ']) $(id).value = '';
  $('bankQ').focus();
  loadBank(true);
}

async function loadBank(resetPage = false) {
  const request = ++bankRequest;
  const qs = new URLSearchParams();
  if ($('bankUnit').value) qs.set('unit', $('bankUnit').value);
  if ($('bankDiff').value) qs.set('difficulty', $('bankDiff').value);
  if ($('bankQ').value.trim()) qs.set('q', $('bankQ').value.trim());
  $('bankReset').hidden = !qs.size;
  $('bankList').setAttribute('aria-busy', 'true');
  try {
    const { questions, units } = await hsApi(`/api/teacher/question-bank?${qs}`);
    if (request !== bankRequest) return;
    const unit = $('bankUnit').value;
    const unitOptions = unit && !units.includes(unit) ? [...units, unit] : units;
    $('bankUnit').innerHTML = '<option value="">全部单元</option>' + sel(unitOptions, unit);
    $('bankUnit').value = unit;
    bankQuestions = questions;
    if (resetPage) bankPage = 0;
    renderBank();
  } catch {
    if (request !== bankRequest) return;
    $('bankList').innerHTML = '<div class="bank-empty"><p>题库加载失败。</p><button class="ghost small" id="bankRetry">重新加载</button></div>';
    $('bankRetry').onclick = () => loadBank(resetPage);
    $('bankCount').textContent = '加载失败';
    $('bankPages').hidden = true;
  } finally {
    if (request === bankRequest) $('bankList').setAttribute('aria-busy', 'false');
  }
}

function renderBank() {
  const pages = Math.ceil(bankQuestions.length / BANK_PAGE_SIZE);
  bankPage = Math.max(0, Math.min(bankPage, pages - 1));
  const start = bankPage * BANK_PAGE_SIZE;
  const questions = bankQuestions.slice(start, start + BANK_PAGE_SIZE);
  const total = bankQuestions.length;
  $('bankCount').textContent = total ? `共 ${total} 题 · 第 ${start + 1}–${start + questions.length} 题` : '共 0 题';
  $('bankPages').hidden = pages < 2;
  $('bankPageLabel').textContent = `${bankPage + 1} / ${pages}`;
  $('bankPrev').disabled = bankPage === 0;
  $('bankNext').disabled = bankPage + 1 >= pages;
  const filtered = !$('bankReset').hidden;
  const list = $('bankList');
  list.innerHTML = questions.map((q) => {
    const id = hsEsc(q.id);
    const tone = { 基础: 'blue', 中等: 'amber', 困难: 'violet' }[q.difficulty] || '';
    return `<article class="bank-item" data-bank-id="${id}">
      <div class="bank-card-head"><span class="bank-unit">${hsEsc(q.unit)}</span><span class="bank-added"></span></div>
      <p class="bank-prompt">${hsEsc(q.prompt)}</p>
      <div class="bank-tags">
        <span class="chip plain">${hsEsc(q.itemType)}</span><span class="chip plain ${tone}">${hsEsc(q.difficulty)}</span>
        ${q.examMethod ? `<span class="chip plain">考法：${hsEsc(q.examMethod)}</span>` : ''}
      </div>
      <div class="bank-actions">
        <details><summary>${q.hint ? '提示与管理' : '管理'}</summary>
          ${q.hint ? `<p class="bank-hint muted">提示：${hsEsc(q.hint)}</p>` : ''}
          <button class="ghost small" data-edit="${id}">编辑</button>
          <button class="danger-ghost small" data-delbank="${id}">删除</button>
        </details>
        <button class="bank-add small" data-add="${id}">＋ 加入作业</button>
      </div>
    </article>`;
  }).join('') || `<div class="bank-empty"><p>${filtered ? '没有符合筛选条件的题目。' : '题库还没有题目。'}</p>
    ${filtered ? '<button class="ghost small" id="bankEmptyReset">清除筛选</button>' : ''}</div>`;
  list.scrollTop = 0;
  if ($('bankEmptyReset')) $('bankEmptyReset').onclick = resetBankFilters;
  list.querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => {
      const q = questions.find((x) => x.id === b.dataset.add);
      items.push({
        bankId: q.id, prompt: q.prompt, itemType: q.itemType, difficulty: q.difficulty,
        examMethod: q.examMethod || '', hint: q.hint || '', variantKey: 'base', goalId: '',
      });
      renderItems();
      const count = items.filter((item) => item.bankId === q.id).length;
      $('bankSelectionStatus').textContent = `这道题已加入 ${count} 次，草稿共 ${items.length} 题。`;
    };
  });
  // 编辑回填顶部表单；删除沿用两步确认。
  $('bankList').querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => fillBankForm(questions.find((x) => x.id === b.dataset.edit));
  });
  $('bankList').querySelectorAll('[data-delbank]').forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.armed !== '1') {
        b.dataset.armed = '1';
        b.textContent = '确认删除？';
        return;
      }
      try {
        await hsApi(`/api/teacher/question-bank/${b.dataset.delbank}`, { method: 'DELETE' });
        hsToast('题目已删除');
        if (bankEditing === b.dataset.delbank) clearBankForm();
        loadBank();
      } catch (e) { hsToast(`删除失败：${e.message}`); }
    };
  });
  updateBankSelection();
}

function fillBankForm(q) {
  if (!q) return;
  bankEditing = q.id;
  $('bankFormTitle').textContent = '编辑题目';
  $('bankForm').hidden = false;
  $('bankFMsg').textContent = '';
  $('bankFUnit').value = q.unit || '';
  $('bankFPrompt').value = q.prompt || '';
  $('bankFType').value = q.itemType || '计算';
  $('bankFDiff').value = q.difficulty || '基础';
  $('bankFExam').value = q.examMethod || '';
  $('bankFHint').value = q.hint || '';
  $('bankFCancel').style.display = '';
  $('bankFPrompt').focus();
}

function clearBankForm() {
  bankEditing = null;
  $('bankForm').hidden = true;
  $('bankFormTitle').textContent = '新增题目';
  for (const id of ['bankFUnit', 'bankFPrompt', 'bankFExam', 'bankFHint']) $(id).value = '';
  $('bankFType').value = '计算';
  $('bankFDiff').value = '基础';
  $('bankFCancel').style.display = 'none';
}

async function loadContext() {
  if (!classId) return;
  const unit = $('unitIn').value.trim();
  if (!unit) return; // 未填单元时不调接口：服务端要求 unit 必填，空着调只会报参错
  const data = await hsApi(`/api/teacher/build-context?classId=${encodeURIComponent(classId)}&unit=${encodeURIComponent(unit)}`);
  quotas = data.quotas;
  goals = data.goals ?? [];
  renderItems();
}

async function loadDrafts() {
  if (!classId) { $('draftList').innerHTML = '<p class="muted">先在左栏选择班级。</p>'; return; }
  const { drafts } = await hsApi(`/api/teacher/drafts?classId=${encodeURIComponent(classId)}`);
  $('draftList').innerHTML = drafts.map((d) => `<div class="card" style="margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
        <div><strong>${hsEsc(d.title)}</strong> <span class="muted">${hsEsc(d.unit || '')} · ${d.item_count} 题</span></div>
        <span class="chip ${d.status === 'draft' ? 'amber' : 'blue'} plain">${d.status === 'draft' ? '草稿' : '已发布'}</span>
      </div>
      ${d.status === 'draft' ? `<div style="margin-top:8px"><button class="secondary" data-open="${d.id}">打开</button> <button class="secondary" data-del="${d.id}">删除</button></div>` : ''}
    </div>`).join('') || '<p class="muted">暂无草稿。</p>';
  $('draftList').querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => openDraft(b.dataset.open); });
  // 草稿删除（I-32）：两步确认（首击改文案，再击执行），已发布草稿无删除入口
  $('draftList').querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.armed !== '1') {
        b.dataset.armed = '1';
        b.textContent = '确认删除？';
        return;
      }
      try {
        await hsApi(`/api/teacher/drafts/${b.dataset.del}`, { method: 'DELETE' });
        hsToast('草稿已删除');
        loadDrafts();
      } catch (e) { hsToast(`删除失败：${e.message}`); }
    };
  });
}

async function openDraft(id) {
  const { draft, items: rows } = await hsApi(`/api/teacher/drafts/${id}`);
  editingDraft = draft;
  $('editorCard').style.display = 'none';
  $('detailCard').style.display = '';
  $('detailTitle').textContent = draft.title;
  $('detailItems').innerHTML = rows.map((it) => `<div class="qrow" data-item="${it.id}">
      <div>${hsEsc(it.prompt)}</div>
      ${it.hint ? `<div class="muted" style="margin-top:4px">提示：${hsEsc(it.hint)}</div>` : ''}
      <div class="qmeta">
        <select data-f="itemType">${sel(TYPES, it.final_classification.itemType)}</select>
        <select data-f="difficulty">${sel(DIFFS, it.final_classification.difficulty)}</select>
        <button class="secondary" data-act="revise">保存分类</button>
      </div>
    </div>`).join('');
  $('detailItems').querySelectorAll('.qrow').forEach((row) => {
    row.querySelector('[data-act="revise"]').onclick = async () => {
      try {
        await hsApi(`/api/teacher/drafts/${id}/revise`, {
          method: 'POST',
          body: JSON.stringify({
            itemId: row.dataset.item,
            classification: {
              itemType: row.querySelector('[data-f="itemType"]').value,
              difficulty: row.querySelector('[data-f="difficulty"]').value,
            },
          }),
        });
        hsToast('分类已保存');
      } catch (e) { hsToast(`保存失败：${e.message}`); }
    };
  });
}

function switchCompose(view) {
  if (composeView !== view) {
    composeScroll[composeView] = window.scrollY;
    composeView = view;
  }
  const bank = view === 'bank';
  $('bankPanel').hidden = !bank;
  $('draftPane').hidden = bank;
  $('showBank').setAttribute('aria-pressed', String(bank));
  $('showDraft').setAttribute('aria-pressed', String(!bank));
  $(bank ? 'showBank' : 'showDraft').focus({ preventScroll: true });
  window.scrollTo({ top: composeScroll[view], behavior: 'instant' });
}

function renderCompose() {
  $('composeRoot').innerHTML = `<section id="draftPane" class="draft-pane" aria-labelledby="draftHeading" hidden>
      <h1 id="draftHeading">作业草稿</h1>
        <div class="card" id="editorCard">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input id="titleIn" placeholder="作业标题" style="flex:2;min-width:180px">
            <input id="unitIn" placeholder="单元（如 函数与极限）" style="flex:1;min-width:140px">
          </div>
          <div id="itemsBox" style="margin-top:12px"></div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">
            <button class="secondary" id="addBlank">＋ 手编一题</button>
            <span class="muted" id="countLine"></span>
            <span style="flex:1"></span>
            <button id="saveDraft">存草稿</button>
          </div>
          <div class="muted" id="saveMsg" style="margin-top:6px"></div>
        </div>
        <div class="card" id="detailCard" style="display:none">
          <h3 style="margin-top:0;font-size:16px" id="detailTitle"></h3>
          <div id="detailItems"></div>
          <div style="display:flex;gap:8px;margin-top:6px;align-items:center;flex-wrap:wrap">
            <label>截止时间 <input type="datetime-local" id="dueIn" style="width:200px"></label>
          </div>
          <div style="display:flex;gap:8px;margin-top:6px">
            <button id="publishBtn">发布</button>
            <button class="secondary" id="backBtn">返回</button>
          </div>
        </div>
        <div class="card" style="margin-top:14px">
          <h2 style="font-size:16px">历史草稿</h2>
          <div id="draftList"></div>
        </div>
      </section>
      <section class="bank-panel" id="bankPanel" aria-labelledby="bankTitle">
        <header class="bank-head">
          <div class="bank-heading">
            <div><h1 id="bankTitle">题库</h1><p class="muted">从题库选题，加入当前作业草稿。</p></div>
            <button class="secondary small" id="bankNew">＋ 新增题目</button>
          </div>
          <div class="bank-toolbar">
            <input type="search" id="bankQ" class="bank-search" aria-label="搜索题面" placeholder="搜索题面关键词">
            <div class="bank-filters">
              <select id="bankUnit" aria-label="单元"><option value="">全部单元</option></select>
              <select id="bankDiff" aria-label="难度"><option value="">全部难度</option>${sel(DIFFS)}</select>
            </div>
          </div>
          <div class="bank-result-bar">
            <span class="muted" id="bankCount" role="status"></span>
            <button class="ghost small" id="bankReset" hidden>清除筛选</button>
          </div>
        </header>
        <div class="card bank-form" id="bankForm" aria-labelledby="bankFormTitle" hidden>
          <h3 id="bankFormTitle">新增题目</h3>
          <input id="bankFUnit" aria-label="题目单元" placeholder="单元（如 函数与极限）">
          <textarea id="bankFPrompt" aria-label="题面" placeholder="题面"></textarea>
          <div class="bank-form-filters">
            <select id="bankFType" aria-label="题型">${sel(TYPES)}</select>
            <select id="bankFDiff" aria-label="题目难度">${sel(DIFFS)}</select>
          </div>
          <input id="bankFExam" aria-label="考法" placeholder="考法（难题必填）">
          <input id="bankFHint" aria-label="提示" placeholder="提示（学生可见，可留空）">
          <div class="bank-pages">
            <button id="bankFSave">保存到题库</button>
            <button class="secondary" id="bankFCancel" style="display:none">取消</button>
          </div>
          <div class="muted" id="bankFMsg" role="status"></div>
        </div>
        <div class="bank-list" id="bankList" tabindex="0" role="region" aria-label="题库结果"><p class="bank-empty">正在加载题库…</p></div>
        <footer class="bank-footer">
          <nav class="bank-pages" id="bankPages" aria-label="题库分页" hidden>
            <button class="secondary small" id="bankPrev">上一页</button><span class="muted bank-page-label" id="bankPageLabel"></span><button class="secondary small" id="bankNext">下一页</button>
          </nav>
        </footer>
      </section>
      <div id="bankSelectionStatus" class="compose-sr-only" role="status"></div>`;
    $('showBank').onclick = () => switchCompose('bank');
    $('showDraft').onclick = () => switchCompose('draft');
    $('bankNew').onclick = () => {
      if (!$('bankForm').hidden && !bankEditing) { $('bankFPrompt').focus(); return; }
      clearBankForm();
      $('bankForm').hidden = false;
      $('bankFMsg').textContent = '';
      $('bankFCancel').style.display = '';
      $('bankFUnit').focus();
    };
    $('bankFSave').onclick = async () => {
      const body = {
        unit: $('bankFUnit').value.trim(), prompt: $('bankFPrompt').value,
        itemType: $('bankFType').value, difficulty: $('bankFDiff').value,
        examMethod: $('bankFExam').value.trim(), hint: $('bankFHint').value,
      };
      try {
        if (bankEditing) {
          await hsApi(`/api/teacher/question-bank/${bankEditing}`, { method: 'PUT', body: JSON.stringify(body) });
          hsToast('题目已更新');
        } else {
          await hsApi('/api/teacher/question-bank', { method: 'POST', body: JSON.stringify(body) });
          hsToast('已加入题库');
        }
        clearBankForm();
        $('bankNew').focus();
        loadBank();
      } catch (e) { $('bankFMsg').textContent = `保存失败：${e.message}`; }
    };
    $('bankFCancel').onclick = () => { clearBankForm(); $('bankNew').focus(); };
    $('addBlank').onclick = () => {
      items.push({ prompt: '', itemType: '计算', difficulty: '基础', examMethod: '', hint: '', variantKey: 'base', goalId: '' });
      renderItems();
    };
    $('unitIn').onchange = loadContext;
    $('saveDraft').onclick = async () => {
      if (!classId) { hsToast('先在左栏选择班级'); return; }
      try {
        const out = await hsApi('/api/teacher/drafts', {
          method: 'POST',
          body: JSON.stringify({
            classId, title: $('titleIn').value.trim(), unit: $('unitIn').value.trim(),
            items: items.map((it) => ({
              prompt: it.prompt, itemType: it.itemType, difficulty: it.difficulty,
              examMethod: it.examMethod || undefined, hint: it.hint ?? '',
              variantKey: it.variantKey || 'base',
              goalId: it.goalId || undefined,
            })),
          }),
        });
        $('saveMsg').textContent = `已存草稿（${out.itemCount} 题）。`;
        items = [];
        renderItems();
        loadDrafts();
      } catch (e) { $('saveMsg').textContent = `存草稿失败：${e.message}`; }
    };
    $('backBtn').onclick = () => {
      editingDraft = null;
      $('detailCard').style.display = 'none';
      $('editorCard').style.display = '';
    };
    $('publishBtn').onclick = async () => {
      if (!editingDraft) return;
      try {
        const dueVal = $('dueIn').value;
        const dueAt = dueVal ? new Date(dueVal).toISOString() : undefined;
        await hsApi(`/api/teacher/drafts/${editingDraft.id}/publish`, {
          method: 'POST', body: JSON.stringify(dueAt ? { dueAt } : {}),
        });
        hsToast('已发布，可在作业页查看');
        $('backBtn').click();
        loadDrafts();
      } catch (e) { hsToast(`发布失败：${e.message}`); }
    };
    for (const id of ['bankUnit', 'bankDiff']) $(id).onchange = () => loadBank(true);
    $('bankQ').oninput = () => loadBank(true);
    $('bankReset').onclick = resetBankFilters;
    const turnPage = (delta) => {
      bankPage += delta;
      renderBank();
      $('bankList').focus({ preventScroll: true });
      $('bankList').scrollIntoView({ block: 'start' });
    };
    $('bankPrev').onclick = () => turnPage(-1);
    $('bankNext').onclick = () => turnPage(1);
    renderItems();
    loadBank();
    loadContext();
    loadDrafts();
}

async function boot() {
  const shell = await hsInitShell('compose', { onClassChange: (id) => { classId = id; loadContext(); loadDrafts(); } });
  if (!shell.loggedIn) { hsRenderLogin($('gate'), boot); return; }
  $('gate').innerHTML = '';
  classId = shell.classId || classId;
  $('wrap').hidden = false;
  renderCompose();
  $('composeSwitch').hidden = false;
}

boot();
