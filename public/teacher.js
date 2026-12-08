// 教师会话页（I-13 壳 + I-17 改版）：左栏四块（会话 / 看板 / 上下文 / 管理），
// 可折叠且记住状态（hs_sidebar_collapsed 存 localStorage）；斜杠命令确定性触发
// 工具并结构化渲染结果，自然语言落库交 Vika 运行时。
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
let token = localStorage.getItem('hs_teacher_token') || '';
let conversationId = null;
let currentClassId = localStorage.getItem('hs_current_class') || '';

// 会话页也走共享壳：左栏与其它教师页同一结构、同一宽度；会话列表以 extra 块插在工作台之后。
const CHAT_EXTRA = `
  <div class="nav-block"><h3>会话</h3>
    <button class="nav-item" id="newConvBtn"><span class="ic">＋</span>新会话</button>
    <div id="convList"></div>
  </div>`;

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
  const shell = await hsInitShell('chat', {
    extraHtml: CHAT_EXTRA,
    onClassChange: (id) => { currentClassId = id; loadRecent(); },
  });
  if (!shell.loggedIn) return;
  $('loginView').hidden = true;
  $('chatView').hidden = false;
  currentClassId = shell.classId || currentClassId;
  const { commands } = await api('/api/teacher/commands');
  $('cmdList').innerHTML = commands.map((c) => `<option value="${esc(c.command)} ">${esc(c.description)}</option>`).join('');
  bindSidebar();
  await loadConversations();
  await loadRecent();
}

function bindSidebar() {
  $('newConvBtn').onclick = async () => {
    const { conversation } = await api('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ classId: currentClassId || null, title: '新会话' }),
    });
    conversationId = conversation.id;
    $('messages').innerHTML = '';
    await loadConversations();
  };
}

async function loadRecent() {
  const box = $('hsRecent');
  if (!currentClassId) { box.innerHTML = '<span class="faint">暂无班级</span>'; return; }
  try {
    const { assignments } = await api(`/api/teacher/assignments?classId=${currentClassId}`);
    if (!assignments.length) { box.innerHTML = '<span class="faint">近期作业：暂无已发布作业</span>'; return; }
    box.innerHTML = '<div class="faint" style="margin-bottom:4px">近期作业</div>' + assignments.slice(0, 4).map((a) => `
      <div style="display:flex;gap:6px;align-items:center;padding:3px 0">
        <span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13.5px">${esc(a.title)}</span>
        <span class="chip ${a.status === 'published' ? 'blue' : ''} plain">${esc(a.status)}</span>
      </div>`).join('');
  } catch { box.innerHTML = ''; }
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
    $('loginError').textContent = '';
    boot();
  } catch (e) { $('loginError').textContent = e.message; }
};
$('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('loginBtn').click(); });

async function loadConversations() {
  const { conversations } = await api('/api/conversations');
  const list = $('convList');
  list.innerHTML = '';
  for (const c of conversations) {
    const btn = document.createElement('button');
    btn.className = 'nav-item' + (c.id === conversationId ? ' active' : '');
    btn.innerHTML = `<span class="ic">💬</span><span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></span>`;
    btn.querySelector('span:last-child').textContent = c.title || '未命名会话';
    btn.onclick = () => { conversationId = c.id; loadConversations(); };
    list.appendChild(btn);
  }
  if (!conversations.length) list.innerHTML = '<div class="faint" style="padding:2px 10px">暂无会话，点「新会话」开始</div>';
}

function addMsg(cls, text) {
  $('welcome')?.remove();
  const div = document.createElement('div');
  div.className = `msg ${cls}`;
  div.textContent = text;
  $('messages').appendChild(div);
  div.scrollIntoView({ block: 'end' });
}

const TOOL_LABEL = { homework_check: '/check 检查批改', homework_build: '/build 构建分层作业', homework_assign: '/assign 分发作业' };

// 工具结果结构化渲染：已知形状给摘要，未知形状给格式化 JSON。
function addToolResult(command, result) {
  $('welcome')?.remove();
  const div = document.createElement('div');
  div.className = 'msg tool';
  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = `工具结果 · ${command}`;
  div.appendChild(head);
  const body = document.createElement('div');
  const lines = [];
  if (result && typeof result === 'object') {
    if ('recipientCount' in result) {
      lines.push(`应交 ${result.recipientCount} 人 · 已交 ${result.submittedCount} 人`);
      if (Array.isArray(result.items)) lines.push(`共 ${result.items.length} 题，逐题讲评与错因分组在看板里看全。`);
      if (Array.isArray(result.priorityReview) && result.priorityReview.length) {
        lines.push(`优先核对 ${result.priorityReview.length} 份（暂无法判断）。`);
      }
    } else if (result.draftId) {
      lines.push(`草稿已保存（${String(result.draftId).slice(0, 8)}…），尚未发布。用 /assign 发布。`);
    } else if (result.assignmentId) {
      lines.push(`已发布（作业 ${String(result.assignmentId).slice(0, 8)}…），题目与判据版本已冻结。`);
    } else if (Array.isArray(result.students)) {
      lines.push(`共 ${result.students.length} 名学生的数据已取回，详情在看板与作业页。`);
    }
  }
  if (lines.length) {
    body.innerHTML = lines.map((l) => `<div>${esc(l)}</div>`).join('')
      + '<div style="margin-top:8px"><a href="/dashboard.html">打开检查批改看板 →</a></div>';
  } else {
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(result, null, 2);
    body.appendChild(pre);
  }
  div.appendChild(body);
  $('messages').appendChild(div);
  div.scrollIntoView({ block: 'end' });
}

async function send() {
  const content = $('input').value.trim();
  if (!content) return;
  if (!conversationId) await $('newConvBtn').onclick();
  // 发送状态可见：先显示用户消息，输入在成功前不清空，失败时原样保留并可重试。
  addMsg('user', content);
  $('sendBtn').disabled = true;
  $('sendStatus').textContent = '正在提交…';
  try {
    const data = await api(`/api/conversations/${conversationId}/messages`, {
      method: 'POST', body: JSON.stringify({ content }),
    });
    $('input').value = '';
    $('sendStatus').textContent = data.toolResult ? '工具已返回结果' : '已记录，等待 Vika 处理';
    if (data.toolResult) {
      const cmd = content.trim().split(/\s+/)[0];
      addToolResult(cmd, data.toolResult);
    } else {
      addMsg('note', '已记录。这句话的意图判断与执行由 Vika 运行时完成（本机未联调时不会假装执行）。');
    }
  } catch (e) {
    $('input').value = content;
    $('sendStatus').textContent = `发送失败：${e.message}。内容已保留，点发送重试。`;
    addMsg('note', `发送失败：${e.message}（输入已保留）`);
  } finally {
    $('sendBtn').disabled = false;
  }
}
$('sendBtn').onclick = send;
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
document.querySelectorAll('#quickChips button').forEach((b) => {
  b.onclick = () => { $('input').value = b.dataset.fill; $('input').focus(); };
});

$('attachBtn').onclick = () => $('attach').click();
$('attach').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!conversationId) await $('newConvBtn').onclick();
  const buf = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  try {
    const data = await api(`/api/conversations/${conversationId}/attachments`, {
      method: 'POST',
      body: JSON.stringify({ name: file.name, mime: file.type, contentBase64: btoa(binary) }),
    });
    addMsg('user', `📎 附件：${data.attachment.name}（${data.attachment.size} 字节，已随会话保存）`);
  } catch (err) { addMsg('note', `附件上传失败：${err.message}`); }
  e.target.value = '';
};

boot();
