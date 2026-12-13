// 教师会话页（I-13 壳 + I-17 改版 + I-19 单会话化）：左栏与其它教师页共用共享壳；
// 单会话模型（I-19 用户裁定）：没有新会话与会话列表；每班一条会话，页面自动
// 沿用当前班级的会话（#94：切班即切会话，范围与左栏一致），没有则自动创建。
// 快捷入口可点击完成（讲评直达 / 出题进草稿流程 / 发布选草稿确认）；
// 本班作业问题由本地回答；其它文字只保存，不调用 Vika。
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
let conversationId = null;
let conversationClassId = null;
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
    onClassChange: async (id) => {
      // 切班即切会话（#94）：清掉上一班的画面，载入该班会话与历史，不沿用最近一条。
      currentClassId = id;
      conversationId = null;
      conversationClassId = null;
      $('quickActionPanel').hidden = true;
      $('messages').innerHTML = '';
      await ensureConversation();
      await loadHistory();
    },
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


// 每班一条会话：沿用当前班级最近一条（接口按 created_at DESC 返回），没有则为该班创建。
async function ensureConversation() {
  if (conversationId && conversationClassId === (currentClassId || null)) return;
  const { conversations } = await api('/api/conversations');
  const mine = conversations.find((c) => (c.class_id ?? null) === (currentClassId || null));
  if (mine) { conversationId = mine.id; conversationClassId = mine.class_id ?? null; return; }
  const { conversation } = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ classId: currentClassId || null, title: '会话' }),
  });
  conversationId = conversation.id;
  conversationClassId = currentClassId || null;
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
      lines.push(`草稿已保存（${String(result.draftId).slice(0, 8)}…），尚未发布。用上方「发布草稿」选择并确认发布。`);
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

async function send(preset) {
  const content = (preset ?? $('input').value).trim();
  if (!content) return;
  await ensureConversation();
  // 发送状态可见：先显示用户消息，输入在成功前不清空，失败时原样保留并可重试。
  addMsg('user', content);
  $('sendBtn').disabled = true;
  $('sendStatus').textContent = '正在提交…';
  try {
    const data = await api(`/api/conversations/${conversationId}/messages`, {
      method: 'POST', body: JSON.stringify({ content, classId: currentClassId || undefined }),
    });
    if (!preset) $('input').value = '';
    $('sendStatus').textContent = '';
    if (data.toolResult) {
      const cmd = content.trim().split(/\s+/)[0];
      addToolResult(cmd, data.toolResult);
    } else if (data.answer) {
      addQaAnswer(data.answer);
    } else {
      addMsg('note', '已保存。这条消息没有触发本班作业问答。');
    }
  } catch (e) {
    if (!preset) $('input').value = content;
    $('sendStatus').textContent = `发送失败：${e.message}。内容已保留，点发送重试。`;
    addMsg('note', `发送失败：${e.message}（输入已保留）`);
  } finally {
    $('sendBtn').disabled = false;
  }
}
$('sendBtn').onclick = () => send();
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
// 快捷入口（#94）：点击即完成，不要求老师记命令或 ID。
async function openPublishPicker() {
  const panel = $('quickActionPanel');
  panel.hidden = false;
  if (!currentClassId) { panel.innerHTML = '<div class="msg note">先在左栏选择班级，再发布该班的草稿。</div>'; return; }
  panel.innerHTML = '<div class="msg note">正在读取当前班级的未发布草稿…</div>';
  try {
    const { drafts } = await api(`/api/teacher/drafts?classId=${encodeURIComponent(currentClassId)}`);
    const unpublished = drafts.filter((d) => d.status === 'draft');
    if (!unpublished.length) {
      panel.innerHTML = '<div class="msg note">当前班级暂无未发布草稿。先点「按判据出一份分层作业」存一份草稿。</div>';
      return;
    }
    panel.innerHTML = '<div class="msg note">选择要发布的草稿（当前班级，未发布）：</div>'
      + unpublished.map((d) => `<div class="msg tool"><strong>${esc(d.title)}</strong> <span class="faint">${esc(d.unit || '')} · ${d.item_count} 题</span> <button class="secondary" data-pick="${esc(d.id)}">选择</button></div>`).join('');
    panel.querySelectorAll('[data-pick]').forEach((b) => {
      b.onclick = () => confirmPublish(unpublished.find((d) => d.id === b.dataset.pick));
    });
  } catch (e) {
    panel.innerHTML = `<div class="msg note">读取草稿失败：${esc(e.message)}</div>`;
  }
}

// 发布必须明确确认（#94）：选草稿不等于发布，确认后才调发布接口。
function confirmPublish(draft) {
  if (!draft) return;
  const panel = $('quickActionPanel');
  panel.innerHTML = `<div class="msg tool">将把《${esc(draft.title)}》发布到当前班级，学生即可作答。确认发布吗？
    <div style="margin-top:8px"><button id="confirmPublishBtn">确认发布</button> <button class="secondary" id="cancelPublishBtn">取消</button></div></div>`;
  $('cancelPublishBtn').onclick = () => { panel.hidden = true; };
  $('confirmPublishBtn').onclick = async () => {
    $('confirmPublishBtn').disabled = true;
    try {
      await api(`/api/teacher/drafts/${draft.id}/publish`, { method: 'POST', body: JSON.stringify({}) });
      panel.hidden = true;
      addMsg('note', `已发布《${draft.title}》到当前班级，可在作业页查看。`);
    } catch (e) {
      $('confirmPublishBtn').disabled = false;
      addMsg('note', `发布失败：${e.message}`);
    }
  };
}

document.querySelectorAll('#quickChips button').forEach((b) => {
  b.onclick = () => {
    if (b.dataset.action === 'check') return send('/check');
    else if (b.dataset.action === 'build') {
      if (!currentClassId) { addMsg('note', '先在左栏选择班级，再出题。'); return; }
      localStorage.setItem('hs_current_class', currentClassId);
      location.href = '/compose.html';
    } else if (b.dataset.action === 'publish') openPublishPicker();
  };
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
