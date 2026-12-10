// 教师端共享壳（I-17）：侧栏导航、班级切换（OV 召回范围）、登录门、toast。
// 各教师页只需放 <aside class="sidebar" id="sidebar"></aside> 并调用 hsInitShell(当前页)。
const hsToken = () => localStorage.getItem('hs_teacher_token') || '';
const hsClassId = () => localStorage.getItem('hs_current_class') || '';
const hsEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

async function hsApi(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${hsToken()}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

function hsToast(msg) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}

const HS_NAV = [
  { block: '工作台', items: [
    { key: 'chat', href: '/teacher.html', icon: '💬', label: '会话' },
    { key: 'dashboard', href: '/dashboard.html', icon: '📊', label: '检查批改看板' },
    { key: 'assignments', href: '/assignments.html', icon: '📚', label: '作业' },
  ] },
  { block: '管理', items: [
    { key: 'classes', href: '/classes.html', icon: '👥', label: '班级管理' },
    { key: 'criteria', href: '/criteria.html', icon: '🎯', label: '判据管理' },
    { key: 'account', href: '/account.html', icon: '👤', label: '账号' },
  ] },
];

function hsSidebarHtml(active, extraHtml = '') {
  const blocks = HS_NAV.map((b) => `
    <div class="nav-block"><h3>${b.block}</h3>
      ${b.items.map((i) => `<button class="nav-item ${i.key === active ? 'active' : ''}" data-href="${i.href}"><span class="ic">${i.icon}</span>${i.label}</button>`).join('')}
    </div>`).join('');
  return `
    <div class="brand"><div class="logo">分</div><div><div class="name">分层作业</div><div class="tag">homework-studio</div></div></div>
    ${blocks}
    ${extraHtml}
    <div class="nav-block"><h3>上下文</h3>
      <label style="padding:0 8px">当前班级（召回范围）
        <select id="hsClassSelect" style="margin-top:6px"></select>
      </label>
      <div id="hsClassHint" class="faint" style="padding:6px 8px 0">切换班级 = 切换 OpenViking 召回范围，会话列表不分区。</div>
      <div id="hsRecent" style="padding:8px 8px 0"></div>
    </div>
    <div class="bottom">
      <div class="user-card">
        <div class="avatar" id="hsAvatar">师</div>
        <div class="grow"><div class="nm" id="hsUserName">教师</div><div class="faint" id="hsUserMeta">已登录</div></div>
        <button class="ghost small" id="hsLogout">退出</button>
      </div>
    </div>`;
}

// 未登录时在页面主体渲染登录卡（不再让用户面对一行红字死胡同）。
function hsRenderLogin(mount, onDone) {
  mount.innerHTML = `
    <div class="login-wrap" style="min-height:60vh">
      <div class="login-card">
        <div class="brand-c"><div class="logo">分</div><h1>教师登录</h1><div class="muted">登录后继续使用本页</div></div>
        <div class="card">
          <div class="field"><label>用户名<input id="hsLoginUser" autocomplete="username"></label></div>
          <div class="field"><label>密码<input id="hsLoginPass" type="password" autocomplete="current-password"></label></div>
          <p class="error" id="hsLoginErr"></p>
          <button id="hsLoginBtn" style="width:100%">登录</button>
        </div>
      </div>
    </div>`;
  document.getElementById('hsLoginBtn').onclick = async () => {
    try {
      const res = await fetch('/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('hsLoginUser').value,
          password: document.getElementById('hsLoginPass').value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '登录失败');
      if (data.user.role !== 'teacher') throw new Error('请使用教师账号');
      localStorage.setItem('hs_teacher_token', data.token);
      onDone();
    } catch (e) { document.getElementById('hsLoginErr').textContent = e.message; }
  };
}

async function hsInitShell(active, { onClassChange, extraHtml = '' } = {}) {
  // 窄屏默认收起左栏（抽屉式，不遮正文）；桌面默认展开；显式存过的状态优先。
  const stored = localStorage.getItem('hs_sidebar_collapsed');
  if (stored === '1' || (stored === null && window.innerWidth <= 760)) document.body.classList.add('sidebar-collapsed');
  const sb = document.getElementById('sidebar');
  if (sb) {
    sb.innerHTML = hsSidebarHtml(active, extraHtml);
    sb.querySelectorAll('[data-href]').forEach((b) => { b.onclick = () => { location.href = b.dataset.href; }; });
    document.getElementById('hsLogout').onclick = async () => {
      try { await hsApi('/api/logout', { method: 'POST' }); } catch { /* 忽略 */ }
      localStorage.removeItem('hs_teacher_token');
      location.href = '/teacher.html';
    };
  }
  const toggle = document.getElementById('toggleSidebar');
  if (toggle) {
    toggle.onclick = () => {
      const collapsed = document.body.classList.toggle('sidebar-collapsed');
      localStorage.setItem('hs_sidebar_collapsed', collapsed ? '1' : '0');
    };
  }
  if (!hsToken()) return { loggedIn: false, classes: [] };
  try {
    const [{ user }, { classes }] = await Promise.all([hsApi('/api/teacher/me'), hsApi('/api/teacher/classes')]);
    const nameEl = document.getElementById('hsUserName');
    if (nameEl) nameEl.textContent = user.displayName || user.username;
    const av = document.getElementById('hsAvatar');
    if (av) av.textContent = (user.displayName || user.username || '师').slice(0, 1);
    const meta = document.getElementById('hsUserMeta');
    if (meta) meta.textContent = `@${user.username} · 教师`;
    const sel = document.getElementById('hsClassSelect');
    let current = hsClassId();
    if (sel) {
      sel.innerHTML = classes.map((c) => `<option value="${c.id}">${hsEsc(c.name)}</option>`).join('')
        || '<option value="">（暂无班级）</option>';
      if (!classes.some((c) => c.id === current)) current = classes[0]?.id || '';
      sel.value = current;
      if (current) localStorage.setItem('hs_current_class', current);
      sel.onchange = () => {
        localStorage.setItem('hs_current_class', sel.value);
        if (onClassChange) onClassChange(sel.value);
        else location.reload();
      };
    }
    return { loggedIn: true, user, classes, classId: current };
  } catch {
    return { loggedIn: false, classes: [] };
  }
}
