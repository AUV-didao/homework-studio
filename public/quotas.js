// 配额配置页（I-30）：查看与修改当前班级的出题配额。
// 数据层 getQuotas/setQuotas 已存在（I-08），本页只做查看与修改；校验在服务端。
const $ = (id) => document.getElementById(id);
let classId = hsClassId();

function renderForm() {
  $('quotaRoot').innerHTML = `
    <div class="card">
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        <label>总题量 <input type="number" id="totalIn" min="1" max="60" style="width:90px"></label>
        <label>题量下限 <input type="number" id="minIn" min="1" max="60" style="width:90px"></label>
        <label>题量上限 <input type="number" id="maxIn" min="1" max="60" style="width:90px"></label>
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px">
        <label>基础 <input type="number" id="diffBase" min="0" max="60" style="width:90px"></label>
        <label>中等 <input type="number" id="diffMid" min="0" max="60" style="width:90px"></label>
        <label>困难 <input type="number" id="diffHard" min="0" max="60" style="width:90px"></label>
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:14px">
        <button id="saveBtn">保存</button>
        <span class="error" id="quotaErr"></span>
      </div>
    </div>`;
  $('saveBtn').onclick = save;
}

async function load() {
  if (!classId) {
    $('quotaRoot').innerHTML = '<p class="muted">先在左栏选择班级。</p>';
    return;
  }
  const { quotas } = await hsApi(`/api/teacher/quotas?classId=${encodeURIComponent(classId)}`);
  $('totalIn').value = String(quotas.total);
  $('minIn').value = String(quotas.minItems);
  $('maxIn').value = String(quotas.maxItems);
  $('diffBase').value = String(quotas.difficultyMix['基础'] ?? 0);
  $('diffMid').value = String(quotas.difficultyMix['中等'] ?? 0);
  $('diffHard').value = String(quotas.difficultyMix['困难'] ?? 0);
}

async function save() {
  if (!classId) { hsToast('先在左栏选择班级'); return; }
  const num = (id) => Number($(id).value);
  try {
    await hsApi('/api/teacher/quotas', {
      method: 'PUT',
      body: JSON.stringify({
        classId,
        quotas: {
          total: num('totalIn'), minItems: num('minIn'), maxItems: num('maxIn'),
          difficultyMix: { '基础': num('diffBase'), '中等': num('diffMid'), '困难': num('diffHard') },
        },
      }),
    });
    $('quotaErr').textContent = '';
    hsToast('已保存');
  } catch (e) { $('quotaErr').textContent = e.message; }
}

async function boot() {
  const shell = await hsInitShell('quotas', { onClassChange: (id) => { classId = id; load(); } });
  if (!shell.loggedIn) { hsRenderLogin($('gate'), boot); return; }
  $('gate').innerHTML = '';
  classId = shell.classId || classId;
  $('wrap').hidden = false;
  renderForm();
  await load();
}

boot();
