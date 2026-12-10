// 判据管理页（I-17 新增）：按单元看当前判据版本、版本时间线、目标，保存新版本、新增目标。
const $ = (id) => document.getElementById(id);
let unit = '';

async function boot() {
  const shell = await hsInitShell('criteria');
  if (!shell.loggedIn) { hsRenderLogin($('gate'), boot); return; }
  $('gate').innerHTML = '';
  $('wrap').hidden = false;
  unit = new URLSearchParams(location.search).get('unit') || '';
  if (unit) { $('unitInput').value = unit; load(); }
  else $('body').innerHTML = '<div class="empty"><div class="big">先输入单元名</div>判据按单元存放，与作业的单元名一致，例如：一次函数。</div>';
}

$('loadBtn').onclick = () => {
  unit = $('unitInput').value.trim();
  if (!unit) { hsToast('请先填单元名'); return; }
  load();
};
$('unitInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('loadBtn').click(); });

function contentHtml(content) {
  if (!content || typeof content !== 'object') return '<span class="muted">（空）</span>';
  const entries = Object.entries(content);
  if (!entries.length) return '<span class="muted">（空）</span>';
  return '<table class="tbl"><tbody>' + entries.map(([k, v]) => `<tr><td style="width:160px"><strong>${hsEsc(k)}</strong></td><td>${hsEsc(typeof v === 'string' ? v : JSON.stringify(v))}</td></tr>`).join('') + '</tbody></table>';
}

async function load() {
  const box = $('body');
  box.innerHTML = '<div class="card"><span class="muted">加载中…</span></div>';
  try {
    const data = await hsApi(`/api/teacher/criteria?unit=${encodeURIComponent(unit)}`);
    const { current, versions, goals } = data;
    const goalRow = (g) => `<div class="row-item" style="cursor:default"><div class="avatar violet">标</div>
      <div class="grow"><div class="title"></div><div class="muted">创建于 ${(g.created_at || '').slice(0, 10)}</div></div>
      <span class="chip ${g.kind === 'unit_target' ? 'blue' : 'violet'}">${g.kind === 'unit_target' ? '单元目标' : '观察目标'}</span></div>`;
    const timeline = versions.length ? versions.slice().reverse().map((v) => `
      <div class="tl-item"><div class="tl-dot"></div><div class="tl-body">
        <div><strong>v${v.version}</strong> <span class="muted">· ${(v.created_at || '').slice(0, 19).replace('T', ' ')}</span>
        ${current && v.id === current.id ? ' <span class="chip blue">当前版本</span>' : ''}</div>
        <div style="margin-top:6px">${contentHtml(v.content)}</div>
      </div></div>`).join('') : '<div class="empty"><div class="big">该单元还没有判据版本</div>在下面保存第一版。</div>';
    box.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap">
          <h2 style="font-size:20px">${hsEsc(unit)}</h2>
          ${current ? `<span class="chip blue plain">当前 v${current.version}</span>` : '<span class="chip amber plain">未建判据</span>'}
        </div>
        <div style="margin-top:10px">${current ? contentHtml(current.content) : '<span class="muted">还没有判据版本。/build 构建分层作业时会按当前版本出题；没有判据时请先保存一版。</span>'}</div>
      </div>
      <div class="cols-2" style="align-items:start">
        <div class="card">
          <h3 style="font-size:16px">版本时间线（${versions.length} 版，只增不改）</h3>
          <div class="timeline" style="margin-top:12px">${timeline}</div>
        </div>
        <div class="grid">
          <div class="card">
            <h3 style="font-size:16px">目标（${goals.length}）</h3>
            <div class="grid" style="margin-top:10px">
              ${goals.length ? goals.map(goalRow).join('') : '<span class="muted">该单元还没有目标。</span>'}
            </div>
            <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
              <input id="goalName" placeholder="新目标名称" style="flex:1;min-width:140px" autocomplete="off">
              <select id="goalKind" style="width:auto">
                <option value="unit_target">单元目标</option>
                <option value="observation">观察目标</option>
              </select>
              <button id="addGoalBtn" class="secondary">新增目标</button>
            </div>
            <p class="error" id="goalErr"></p>
            <p class="faint" style="margin:4px 0 0">单元目标是本单元要达成的；观察目标是批改时要看的维度（学情矩阵按它分组）。</p>
          </div>
          <div class="card">
            <h3 style="font-size:16px">保存新版本</h3>
            <p class="muted" style="margin-top:0">保存即生成 v${(current?.version ?? 0) + 1}，旧版本与已发布的作业不受影响。内容写 JSON 对象，例如 <code>{"达到要求": "步骤完整且结论正确", "未达到": "关键步骤缺失"}</code>。</p>
            <div class="field"><label>判据内容（JSON）<textarea id="criteriaJson" rows="6" placeholder='{"达到要求": "…", "未达到": "…"}'></textarea></label></div>
            <button id="saveBtn">保存为新版本</button>
            <p class="error" id="saveErr"></p>
          </div>
        </div>
      </div>`;
    box.querySelectorAll('.row-item .title').forEach((el, i) => { el.textContent = goals[i].name; });
    box.querySelector('#addGoalBtn').onclick = async () => {
      const name = box.querySelector('#goalName').value.trim();
      const err = box.querySelector('#goalErr');
      if (!name) { err.textContent = '请先填目标名称'; return; }
      try {
        await hsApi('/api/teacher/goals', {
          method: 'POST',
          body: JSON.stringify({ unit, name, kind: box.querySelector('#goalKind').value }),
        });
        hsToast('目标已新增');
        load();
      } catch (e) { err.textContent = e.message; }
    };
    box.querySelector('#saveBtn').onclick = async () => {
      const err = box.querySelector('#saveErr');
      let content;
      try { content = JSON.parse(box.querySelector('#criteriaJson').value || '{}'); }
      catch { err.textContent = 'JSON 写错了，请检查括号与引号'; return; }
      if (!content || typeof content !== 'object' || Array.isArray(content)) { err.textContent = '内容须为 JSON 对象'; return; }
      try {
        const { criteria } = await hsApi('/api/teacher/criteria', {
          method: 'POST', body: JSON.stringify({ unit, content }),
        });
        hsToast(`已保存为 v${criteria.version}`);
        load();
      } catch (e) { err.textContent = e.message; }
    };
  } catch (e) {
    box.innerHTML = `<div class="card"><span class="error">${hsEsc(e.message)}</span></div>`;
  }
}

boot();
