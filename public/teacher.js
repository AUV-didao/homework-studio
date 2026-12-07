// 教师会话页壳：左栏四块（会话 / 看板按钮 / 上下文切换 / 底部管理），
// 可折叠且记住状态；斜杠命令确定性触发工具，自然语言落库交 Vika。
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('hs_teacher_token') || '';
let conversationId = null;
let currentClassId = localStorage.getItem('hs_current_class') || '';

if (localStorage.getItem('hs_sidebar_collapsed') === '1') document.body.classList.add('sidebar-collapsed');
$('toggleSidebar').onclick = () => {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  localStorage.setItem('hs_sidebar_collapsed', collapsed ? '1' : '0');
};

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
  if (!token) return;
  try {
    const { classes } = await api('/api/teacher/classes');
    $('loginView').hidden = true;
    $('chatView').hidden = false;
    $('who').textContent = '教师已登录';
    const sel = $('classSelect');
    sel.innerHTML = '';
    for (const c of classes) {
      const opt = document.createElement('option');
      opt.value = c.id; opt.textContent = c.name;
      sel.appendChild(opt);
    }
    if (classes.length) {
      if (!classes.some((c) => c.id === currentClassId)) currentClassId = classes[0].id;
      sel.value = currentClassId;
    }
    const { commands } = await api('/api/teacher/commands');
    $('cmdList').innerHTML = commands.map((c) => `<option value="${c.command} ">${c.description}</option>`).join('');
    await loadConversations();
  } catch { /* token 失效则停在登录 */ }
}

$('loginBtn').onclick = async () => {
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: $('username').value, password: $('password').value }),
    });
    if (data.user.role !== 'teacher') throw new Error('请使用教师账号');
    token = data.token;
    localStorage.setItem('hs_teacher_token', token);
    boot();
  } catch (e) { $('loginError').textContent = e.message; }
};

$('classSelect').onchange = (e) => {
  currentClassId = e.target.value;
  localStorage.setItem('hs_current_class', currentClassId);
  // 切班 = 切换 OV 召回范围；会话列表本身不按班分区
};

async function loadConversations() {
  const { conversations } = await api('/api/conversations');
  const list = $('convList');
  list.innerHTML = '';
  for (const c of conversations) {
    const btn = document.createElement('button');
    btn.className = 'nav';
    btn.textContent = c.title || '未命名会话';
    btn.onclick = () => { conversationId = c.id; };
    list.appendChild(btn);
  }
}

$('newConvBtn').onclick = async () => {
  const { conversation } = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ classId: currentClassId || null, title: '新会话' }),
  });
  conversationId = conversation.id;
  $('messages').innerHTML = '';
  await loadConversations();
};

$('dashboardBtn').onclick = () => { location.href = '/dashboard.html'; };

function addMsg(cls, text) {
  const div = document.createElement('div');
  div.className = `msg ${cls}`;
  div.textContent = text;
  $('messages').appendChild(div);
  div.scrollIntoView();
}

$('sendBtn').onclick = async () => {
  const content = $('input').value.trim();
  if (!content) return;
  if (!conversationId) await $('newConvBtn').onclick();
  addMsg('user', content);
  $('input').value = '';
  try {
    const data = await api(`/api/conversations/${conversationId}/messages`, {
      method: 'POST', body: JSON.stringify({ content }),
    });
    if (data.toolResult) addMsg('tool', JSON.stringify(data.toolResult, null, 2));
    else addMsg('tool', '（已记录；自然语言的意图判断与执行由 Vika 运行时完成）');
  } catch (e) { addMsg('tool', `出错：${e.message}`); }
};

$('attach').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!conversationId) await $('newConvBtn').onclick();
  const buf = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const data = await api(`/api/conversations/${conversationId}/attachments`, {
    method: 'POST',
    body: JSON.stringify({ name: file.name, mime: file.type, contentBase64: btoa(binary) }),
  });
  addMsg('user', `附件：${data.attachment.name}（${data.attachment.size} 字节，已随会话保存）`);
};

$('accountBtn').onclick = () => { $('managePanel').textContent = '账号与会话由服务端账号体系管理（I-05）；学生账号在班级管理中导入。'; };
$('criteriaBtn').onclick = async () => {
  const unit = prompt('输入单元名查看判据版本');
  if (!unit) return;
  const data = await api(`/api/teacher/criteria?unit=${encodeURIComponent(unit)}`);
  $('managePanel').textContent = data.current
    ? `当前版本 v${data.current.version}，共 ${data.versions.length} 个版本（只增不改）`
    : '该单元尚无判据版本';
};
$('classBtn').onclick = async () => {
  const name = prompt('新班级名称');
  if (!name) return;
  await api('/api/teacher/classes', { method: 'POST', body: JSON.stringify({ name }) });
  boot();
};

boot();
