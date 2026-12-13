// 教师会话页（I-13 壳 + I-17 改版 + I-19 单会话化）：左栏与其它教师页共用共享壳；
// 单会话模型（I-19 用户裁定）：没有新会话与会话列表，页面自动沿用最近一条会话，
// 没有则自动创建；斜杠命令确定性触发工具并结构化渲染结果，自然语言落库交 Vika。
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
let conversationId = null;
let currentClassId = localStorage.getItem('hs_current_class') || '';

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('hs_teacher_token') || ''}`, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

async function boot() {
  const shell = await hsInitShell('chat', {
    onClassChange: (id) => { currentClassId = id; },
  });
  if (!shell.loggedIn) { hsRenderLogin($('gate'), boot); return; }
  $('gate').innerHTML = '';
  $('chatView').hidden = false;
  currentClassId = shell.classId || currentClassId;
  const { commands } = await api('/api/teacher/commands');
  $('cmdList').innerHTML = commands.map((c) => `<option value="${esc(c.command)} ">${esc(c.description)}</option>`).join('');
  await ensureConversation();
  await loadHistory();
}


// 单会话：沿用最近一条（接口按 created_at DESC 返回，第一条即最近），没有则创建。
async function ensureConversation() {
  if (conversationId) return;
  const { conversations } = await api('/api/conversations');
  if (conversations.length) { conversationId = conversations[0].id; return; }
  const { conversation } = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ classId: currentClassId || null, title: '会话' }),
  });
  conversationId = conversation.id;
}

// 历史回显（I-22）：用户消息与工具结果卡按落库原样重现；客户端临时气泡不落库、不回显。
async function loadHistory() {
  if (!conversationId) return;
  try {
    const { messages } = await api(`/api/conversations/${conversationId}/messages`);
    for (const m of messages) {
      if (m.role === 'user') {
        if (m.content) addMsg('user', m.content);
        for (const a of m.attachments || []) addMsg('user', `📎 附件：${a.name}（${a.size} 字节，已随会话保存）`);
      } else if (m.role === 'tool') {
        try {
          const t = JSON.parse(m.content);
          addToolResult(TOOL_LABEL[t.tool] || t.tool, t.result);
        } catch { /* 损坏的历史工具消息跳过 */ }
      } else if (m.role === 'assistant') {
        // 本班作业问答回复（#96）：刷新后按落库原文回显，可继续追问
        try {
          const a = JSON.parse(m.content);
          if (a.kind === 'teacher_qa' && a.text) addQaAnswer(a.text);
        } catch { if (m.content) addQaAnswer(m.content); }
      }
    }
  } catch { /* 历史加载失败不挡当前会话 */ }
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

// 本班作业问答答复：纯文本呈现（不注入 HTML），附看板核对入口。
function addQaAnswer(text) {
  $('welcome')?.remove();
  const div = document.createElement('div');
  div.className = 'msg tool';
  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = '本班作业问答';
  div.appendChild(head);
  const body = document.createElement('div');
  body.style.whiteSpace = 'pre-wrap';
  body.textContent = text;
  div.appendChild(body);
  const link = document.createElement('div');
  link.style.marginTop = '8px';
  link.innerHTML = '<a href="/dashboard.html">打开检查批改看板核对 →</a>';
  div.appendChild(link);
  $('messages').appendChild(div);
  div.scrollIntoView({ block: 'end' });
}

async function send() {
  const content = $('input').value.trim();
  if (!content) return;
  await ensureConversation();
  // 发送状态可见：先显示用户消息，输入在成功前不清空，失败时原样保留并可重试。
  addMsg('user', content);
  $('sendBtn').disabled = true;
  $('sendStatus').textContent = '正在提交…';
  try {
    const data = await api(`/api/conversations/${conversationId}/messages`, {
      method: 'POST', body: JSON.stringify({ content }),
    });
    $('input').value = '';
    $('sendStatus').textContent = '';
    if (data.toolResult) {
      const cmd = content.trim().split(/\s+/)[0];
      addToolResult(cmd, data.toolResult);
    } else if (data.answer) {
      addQaAnswer(data.answer);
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
  await ensureConversation();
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
