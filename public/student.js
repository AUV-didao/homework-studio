// 学生端：登录 → 待完成 → 答题提交 → 回执 → 结果与反馈 → 订正
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('hs_student_token') || '';
let me = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

async function boot() {
  if (!token) return showLogin();
  try {
    const { assignments } = await api('/api/student/assignments');
    $('loginView').hidden = true;
    $('who').textContent = '已登录';
    renderList(assignments);
  } catch { showLogin(); }
}

function showLogin() {
  $('loginView').hidden = false;
  $('listView').hidden = true;
  $('detailView').hidden = true;
}

$('loginBtn').onclick = async () => {
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: $('username').value, password: $('password').value }),
    });
    token = data.token; me = data.user;
    localStorage.setItem('hs_student_token', token);
    $('loginError').textContent = '';
    boot();
  } catch (e) { $('loginError').textContent = e.message; }
};

function renderList(assignments) {
  const view = $('listView');
  view.hidden = false;
  $('detailView').hidden = true;
  view.innerHTML = assignments.length ? '' : '<div class="card muted">暂无分发给你的作业。</div>';
  for (const a of assignments) {
    const card = document.createElement('div');
    card.className = 'card item-row';
    card.innerHTML = `<div><strong></strong><div class="muted"></div></div>`;
    card.querySelector('strong').textContent = a.title;
    card.querySelector('.muted').textContent =
      `${a.unit || ''} · ${a.submitted ? '已提交' : '待完成'}${a.revision_open ? ' · 订正开放中' : ''}`;
    const btn = document.createElement('button');
    btn.textContent = a.submitted ? '查看' : '去完成';
    btn.onclick = () => openDetail(a.id);
    card.appendChild(btn);
    view.appendChild(card);
  }
}

const VERDICT_TEXT = { correct: '达到要求', wrong: '未达到', partial: '部分达到', unjudgeable: '暂无法判断' };

async function openDetail(id) {
  const data = await api(`/api/student/assignments/${id}`);
  $('listView').hidden = true;
  $('detailView').hidden = false;
  const body = $('detailBody');
  body.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'card';
  head.innerHTML = `<h2 style="margin:0 0 4px;font-size:18px"></h2><div class="muted"></div>`;
  head.querySelector('h2').textContent = data.assignment.title;
  head.querySelector('.muted').textContent = `变体：${data.variantKey}${data.support?.hints ? ' · 本卷附提示支持' : ''}`;
  body.appendChild(head);

  const lastRound = data.rounds.at(-1);
  const judged = lastRound?.answers?.some((a) => a.judgment);
  if (lastRound && judged) {
    const fb = document.createElement('div');
    fb.className = 'card';
    fb.style.marginTop = '12px';
    fb.innerHTML = '<h3 style="margin-top:0;font-size:16px">批改结果与反馈</h3>';
    for (const ans of lastRound.answers) {
      const item = data.items.find((i) => i.id === ans.itemId);
      const row = document.createElement('p');
      if (ans.judgment) {
        row.innerHTML = `第 ${item.ordinal} 题：<span class="verdict-${ans.judgment.verdict}"></span>` +
          (ans.judgment.cause ? `<span class="muted"></span>` : '');
        row.querySelector('span').textContent = VERDICT_TEXT[ans.judgment.verdict] ?? ans.judgment.verdict;
        if (ans.judgment.cause) row.querySelector('.muted').textContent = ` —— ${ans.judgment.cause}`;
      } else {
        row.textContent = `第 ${item.ordinal} 题：待批改`;
      }
      fb.appendChild(row);
    }
    body.appendChild(fb);
  }

  const form = document.createElement('div');
  form.className = 'card';
  form.style.marginTop = '12px';
  const isRevision = data.rounds.some((r) => r.kind === 'initial');
  form.innerHTML = `<h3 style="margin-top:0;font-size:16px">${isRevision ? '订正' : '作答'}</h3>`;
  const textareas = new Map();
  for (const item of data.items) {
    const label = document.createElement('label');
    label.textContent = `第 ${item.ordinal} 题（${item.difficulty}）`;
    const p = document.createElement('div');
    p.textContent = item.prompt;
    const ta = document.createElement('textarea');
    ta.rows = 3;
    textareas.set(item.id, ta);
    form.append(label, p, ta);
  }
  const hintLabel = document.createElement('label');
  hintLabel.innerHTML = '<input type="checkbox" id="hintSeen" style="width:auto"> 我看过提示（订正将不算独立作答）';
  const submitBtn = document.createElement('button');
  submitBtn.textContent = '提交';
  const canSubmit = !isRevision || data.assignment.revisionOpen;
  if (isRevision && !data.assignment.revisionOpen) {
    submitBtn.disabled = true;
    submitBtn.textContent = '订正尚未开放';
  }
  submitBtn.onclick = async () => {
    const answers = {};
    for (const [itemId, ta] of textareas) answers[itemId] = ta.value;
    try {
      await api(`/api/student/assignments/${id}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          answers, kind: isRevision ? 'revision' : 'initial',
          hintSeen: form.querySelector('#hintSeen')?.checked ?? false,
        }),
      });
      alert('已提交，收答回执已生成。');
      const { assignments } = await api('/api/student/assignments');
      renderList(assignments);
    } catch (e) { alert(e.message); }
  };
  form.append(hintLabel, document.createElement('br'), submitBtn);
  body.appendChild(form);
}

$('backBtn').onclick = boot;
boot();
