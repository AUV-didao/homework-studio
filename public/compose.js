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
let bankCounts = null; // 单元 -> 原题数（#95 引导层；null=尚未加载）

const sel = (options, value) => options.map((o) =>
  `<option value="${hsEsc(o)}" ${o === value ? 'selected' : ''}>${hsEsc(o)}</option>`).join('');

function itemRow(it, i) {
  return `<div class="qrow" data-i="${i}">
    ${it.source ? `<div class="muted" style="margin-bottom:6px"><span class="chip plain">${hsEsc(it.source)}</span></div>` : ''}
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
  $('itemsBox').innerHTML = items.map(itemRow).join('') || '<p class="muted">还没有题目：从右侧题库添加，或手编一题。</p>';
  const min = quotas?.minItems ?? 8;
  const shortage = Math.max(0, min - items.length);
  $('countLine').textContent = shortage
    ? `已选 ${items.length} 题（所需至少 ${min} 题，还缺 ${shortage} 题）`
    : `已选 ${items.length} 题（所需至少 ${min} 题，已满足）`;
  renderGuide();
  $('itemsBox').querySelectorAll('.qrow').forEach((row) => {
    const i = Number(row.dataset.i);
    row.querySelectorAll('[data-f]').forEach((el) => {
      el.onchange = () => { items[i][el.dataset.f] = el.value; };
    });
    row.querySelector('[data-act="del"]').onclick = () => { items.splice(i, 1); renderItems(); };
  });
}

// #95 选题引导层：远端 main 尚无 DeepSeek 接线（本地运行版本才有），此处不假装自动选题，
// 只把可选单元/原题数、所需题量、缺口与选题依据提前摆到草稿旁，并给保存/发布下一步。
// 补题只追加、不去重覆盖：已编辑的题目与标题一律不动，不改题库，手动选题入口保留。
function guideUnit() { return $('unitIn')?.value.trim() || ''; }
function guideMin() { return quotas?.minItems ?? 8; }

function renderGuide() {
  const box = $('composeGuide');
  if (!box) return;
  const unit = guideUnit();
  const min = guideMin();
  const shortage = Math.max(0, min - items.length);
  const own = unit && bankCounts ? (bankCounts[unit] ?? 0) : null;
  const unitsHtml = bankCounts
    ? Object.entries(bankCounts).map(([u, n]) =>
      `<button type="button" class="secondary" data-guide-unit="${hsEsc(u)}" ${u === unit ? 'aria-pressed="true"' : ''}>${hsEsc(u)}（原题 ${n} 题）</button>`).join(' ')
    : '<span class="muted">正在加载可选单元…</span>';
  const crossBox = $('crossUnitConfirm');
  const crossLabel = $('crossUnitLabel');
  if (crossBox && crossLabel) {
    const remainingOwn = own === null ? 0 : Math.max(0, own - items.filter((it) => it.source === '原题（本单元）').length);
    const needCross = Boolean(unit && own !== null && shortage > remainingOwn);
    crossLabel.style.display = needCross ? '' : 'none';
    if (!needCross) crossBox.checked = false;
    crossLabel.querySelector('span').textContent =
      `确认跨单元补入 ${Math.max(0, shortage - remainingOwn)} 题（本单元原题 ${own ?? 0} 题，所需至少 ${min} 题，还缺 ${shortage} 题；不勾选则不补）`;
  }
  box.innerHTML = `
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><strong>可选单元</strong>${unitsHtml}</div>
    <div class="muted" style="margin-top:6px">${unit
      ? `「${hsEsc(unit)}」原题 ${own === null ? '…' : own} 题；所需至少 ${min} 题（${quotas ? '班级配额' : '默认下限，选班级后按配额'}）；已选 ${items.length} 题${shortage ? `，还缺 ${shortage} 题` : '，已满足题量'}。`
      : `先选单元：所需至少 ${min} 题（${quotas ? '班级配额' : '默认下限，选班级后按配额'}），已选 ${items.length} 题${shortage ? `，还缺 ${shortage} 题` : ''}。`}</div>
    <div class="muted" style="margin-top:4px">选题依据：先用本单元原题，不足时才跨单元补入且须主动确认；也可从右侧题库手动选题或手编。当前版本未接入 DeepSeek 自动选题，补题只追加到草稿，不会覆盖编辑中的草稿，也不改题库。</div>`;
  box.querySelectorAll('[data-guide-unit]').forEach((b) => {
    b.onclick = () => { $('unitIn').value = b.dataset.guideUnit; renderGuide(); loadContext(); };
  });
  const dl = $('unitOptions');
  if (dl && bankCounts) {
    dl.innerHTML = Object.entries(bankCounts).map(([u, n]) =>
      `<option value="${hsEsc(u)}" label="原题 ${n} 题"></option>`).join('');
  }
}

async function loadBankCounts() {
  try {
    const { questions } = await hsApi('/api/teacher/question-bank');
    bankCounts = {};
    for (const q of questions) bankCounts[q.unit] = (bankCounts[q.unit] ?? 0) + 1;
  } catch (e) {
    bankCounts = {};
    if ($('guideStatus')) $('guideStatus').textContent = `选题失败：题库数量加载失败（${e.message}），手动选题仍可用，草稿未改动。`;
  }
  renderGuide();
}

async function loadQuotas() {
  if (!classId) { renderGuide(); return; }
  try {
    const data = await hsApi(`/api/teacher/quotas?classId=${encodeURIComponent(classId)}`);
    quotas = data.quotas ?? quotas;
  } catch { /* 配额加载失败时保留默认下限提示，存草稿仍由服务端校验 */ }
  renderItems();
}

// 按引导补题：先本单元原题；仍缺且已确认才跨单元。只追加未在草稿中的题面。
async function fillFromGuide() {
  const unit = guideUnit();
  const status = $('guideStatus');
  if (!unit) { status.textContent = '选题失败：先选单元，再补题；草稿未改动。'; return; }
  const shortage = Math.max(0, guideMin() - items.length);
  if (!shortage) { status.textContent = '已满足所需题量，无需补题；请核对题目后存草稿。'; return; }
  status.textContent = '正在选题…';
  try {
    const { questions } = await hsApi('/api/teacher/question-bank');
    const have = new Set(items.map((it) => it.prompt));
    const own = questions.filter((q) => q.unit === unit && !have.has(q.prompt));
    const added = [];
    for (const q of own.slice(0, shortage)) added.push({ q, source: '原题（本单元）' });
    let still = shortage - added.length;
    if (still > 0) {
      if (!$('crossUnitConfirm').checked) {
        status.textContent = `本单元原题只够补 ${added.length} 题，还缺 ${still} 题：勾选「确认跨单元补入」后再补，或手动选题。草稿未改动。`;
        return;
      }
      const others = questions.filter((q) => q.unit !== unit && !have.has(q.prompt));
      for (const q of others.slice(0, still)) added.push({ q, source: `补入题（跨单元 · ${q.unit}）` });
      still = shortage - added.length;
    }
    for (const { q, source } of added) {
      items.push({
        prompt: q.prompt, itemType: q.itemType, difficulty: q.difficulty,
        examMethod: q.examMethod || '', hint: q.hint || '', variantKey: 'base', goalId: '', source,
      });
    }
    renderItems();
    status.textContent = still > 0
      ? `选题完成但题库仍不足：已加入 ${added.length} 题，还缺 ${still} 题，请手编或手动选题补齐后再存草稿。`
      : `选题成功：已加入 ${added.length} 题（原题与补入题已标注来源）。请逐题核对、可删除或修改，再点「存草稿」。`;
  } catch (e) {
    status.textContent = `选题失败：${e.message}；草稿未改动，可手动选题。`;
  }
}

async function loadBank() {
  const qs = new URLSearchParams();
  if ($('bankUnit').value) qs.set('unit', $('bankUnit').value);
  if ($('bankDiff').value) qs.set('difficulty', $('bankDiff').value);
  if ($('bankQ').value.trim()) qs.set('q', $('bankQ').value.trim());
  const { questions, units } = await hsApi(`/api/teacher/question-bank?${qs}`);
  if (!$('bankUnit').dataset.filled) {
    $('bankUnit').innerHTML = '<option value="">全部单元</option>' + units.map((u) => `<option>${hsEsc(u)}</option>`).join('');
    $('bankUnit').dataset.filled = '1';
  }
  $('bankList').innerHTML = questions.map((q) => `<div class="bank-item">
      <div>${hsEsc(q.prompt)}</div>
      ${q.hint ? `<div class="muted" style="margin-top:4px">提示：${hsEsc(q.hint)}</div>` : ''}
      <div style="display:flex;gap:6px;margin-top:6px;align-items:center;flex-wrap:wrap">
        <span class="chip plain">${hsEsc(q.unit)}</span><span class="chip plain">${hsEsc(q.itemType)}</span>
        <span class="chip plain">${hsEsc(q.difficulty)}</span>
        ${q.examMethod ? `<span class="chip plain">${hsEsc(q.examMethod)}</span>` : ''}
        <button class="secondary" data-add="${q.id}">添加</button>
        <button class="secondary" data-edit="${q.id}">编辑</button>
        <button class="secondary" data-delbank="${q.id}">删除</button>
      </div>
    </div>`).join('') || '<p class="muted">题库无匹配题目。</p>';
  $('bankList').querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => {
      const q = questions.find((x) => x.id === b.dataset.add);
      items.push({
        prompt: q.prompt, itemType: q.itemType, difficulty: q.difficulty,
        examMethod: q.examMethod || '', hint: q.hint || '', variantKey: 'base', goalId: '',
        source: guideUnit() && q.unit !== guideUnit() ? `补入题（跨单元 · ${q.unit}）` : '原题（本单元）',
      });
      renderItems();
    };
  });
  // 题库管理（I-31）：编辑回填下方表单；删除两步确认（与草稿删除同式）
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
        loadBank(); loadBankCounts();
      } catch (e) { hsToast(`删除失败：${e.message}`); }
    };
  });
}

let bankEditing = null;

function fillBankForm(q) {
  if (!q) return;
  bankEditing = q.id;
  $('bankFormTitle').textContent = '编辑题目';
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
  $('publishGuide').textContent = `发布前核对：共 ${rows.length} 题。逐题核对题面与分类（改后点该题「保存分类」），设截止时间后点「发布」；发布后学生可见。想改题目内容请返回，用新草稿重新编辑。`;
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

function renderCompose() {
  $('composeRoot').innerHTML = `<div class="cols">
      <div>
        <div class="card" id="editorCard">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input id="titleIn" placeholder="作业标题" style="flex:2;min-width:180px">
            <input id="unitIn" list="unitOptions" placeholder="单元（点选或输入，如 定积分）" style="flex:1;min-width:140px">
            <datalist id="unitOptions"></datalist>
          </div>
          <div id="composeGuide" aria-live="polite" style="margin-top:10px"></div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
            <button class="secondary" id="fillGuide">按引导补题</button>
            <label id="crossUnitLabel" style="display:none"><input type="checkbox" id="crossUnitConfirm"> <span></span></label>
          </div>
          <div class="muted" id="guideStatus" aria-live="polite" style="margin-top:6px"></div>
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
          <div class="muted" id="publishGuide" style="margin-bottom:8px"></div>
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
          <h3 style="margin-top:0;font-size:16px">草稿</h3>
          <div id="draftList"></div>
        </div>
      </div>
      <div class="card">
        <h3 style="margin-top:0;font-size:16px">题库</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <select id="bankUnit"><option value="">全部单元</option></select>
          <select id="bankDiff"><option value="">全部难度</option>${DIFFS.map((d) => `<option>${d}</option>`).join('')}</select>
          <input id="bankQ" placeholder="关键词" style="width:110px">
        </div>
        <div id="bankList"></div>
        <div style="border-top:1px solid var(--line);margin-top:12px;padding-top:10px">
          <h4 style="margin:0 0 8px;font-size:14px" id="bankFormTitle">新增题目</h4>
          <input id="bankFUnit" placeholder="单元（如 函数与极限）" style="width:100%;margin-bottom:6px">
          <textarea id="bankFPrompt" placeholder="题面" style="width:100%;min-height:52px"></textarea>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
            <select id="bankFType">${TYPES.map((t) => `<option>${t}</option>`).join('')}</select>
            <select id="bankFDiff">${DIFFS.map((d) => `<option>${d}</option>`).join('')}</select>
            <input id="bankFExam" placeholder="考法（难题必填）" style="width:150px">
          </div>
          <input id="bankFHint" placeholder="提示（分层支持，学生可见；可空）" style="width:100%;margin-top:6px">
          <div style="display:flex;gap:8px;margin-top:8px">
            <button id="bankFSave">保存到题库</button>
            <button class="secondary" id="bankFCancel" style="display:none">取消编辑</button>
          </div>
          <div class="muted" id="bankFMsg" style="margin-top:6px"></div>
        </div>
      </div>
    </div>`;
    $('bankFSave').onclick = async () => {
      const body = {
        unit: $('bankFUnit').value.trim(), prompt: $('bankFPrompt').value,
        itemType: $('bankFType').value, difficulty: $('bankFDiff').value,
        examMethod: $('bankFExam').value.trim(), hint: $('bankFHint').value,
      };
      try {
        if (bankEditing) {
          await hsApi(`/api/teacher/question-bank/${bankEditing}`, { method: 'PUT', body: JSON.stringify(body) });
          $('bankFMsg').textContent = '已更新。';
        } else {
          await hsApi('/api/teacher/question-bank', { method: 'POST', body: JSON.stringify(body) });
          $('bankFMsg').textContent = '已加入题库。';
        }
        clearBankForm();
        // 单元下拉可能有新单元：清掉已填标记让 loadBank 重建
        delete $('bankUnit').dataset.filled;
        loadBank(); loadBankCounts();
      } catch (e) { $('bankFMsg').textContent = `保存失败：${e.message}`; }
    };
    $('bankFCancel').onclick = () => { clearBankForm(); $('bankFMsg').textContent = ''; };
    $('addBlank').onclick = () => {
      items.push({ prompt: '', itemType: '计算', difficulty: '基础', examMethod: '', hint: '', variantKey: 'base', goalId: '', source: '手动题' });
      renderItems();
    };
    $('unitIn').onchange = loadContext;
    $('unitIn').oninput = renderGuide;
    $('fillGuide').onclick = fillFromGuide;
    $('saveDraft').onclick = async () => {
      if (!classId) { hsToast('先在左栏选择班级'); return; }
      const shortage = Math.max(0, guideMin() - items.length);
      if (shortage) {
        $('saveMsg').textContent = `还缺 ${shortage} 题，未存草稿：可点「按引导补题」（跨单元须先确认），或手动选题/手编补齐后再存。`;
        return;
      }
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
        $('saveMsg').textContent = `已存草稿（${out.itemCount} 题）。下一步：在下方草稿列表打开它，核对分类与截止时间后点「发布」；发布前不要重复存同一批题。`;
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
    for (const id of ['bankUnit', 'bankDiff']) $(id).onchange = loadBank;
    $('bankQ').oninput = loadBank;
    renderItems();
    loadBank();
    loadBankCounts();
    loadQuotas();
    loadContext();
    loadDrafts();
}

async function boot() {
  const shell = await hsInitShell('compose', { onClassChange: (id) => { classId = id; loadQuotas(); loadContext(); loadDrafts(); } });
  if (!shell.loggedIn) { hsRenderLogin($('gate'), boot); return; }
  $('gate').innerHTML = '';
  classId = shell.classId || classId;
  $('wrap').hidden = false;
  renderCompose();
}

boot();
