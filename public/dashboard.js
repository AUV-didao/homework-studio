// 看板（工具一的图形界面）：数据全部来自 /check 同一数据层，
// 点错因组可展开代表原答，并下钻到该学生的作答详情。
const $ = (id) => document.getElementById(id);
const token = localStorage.getItem('hs_teacher_token') || '';
const classId = localStorage.getItem('hs_current_class') || '';

async function api(path) {
  const res = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

async function boot() {
  if (!token || !classId) { $('err').textContent = '请先在教师会话页登录并选择班级。'; return; }
  try {
    const { assignments } = await api(`/api/teacher/assignments?classId=${classId}`);
    const sel = $('assignmentSelect');
    sel.innerHTML = '';
    for (const a of assignments) {
      const opt = document.createElement('option');
      opt.value = a.id; opt.textContent = a.title;
      sel.appendChild(opt);
    }
    sel.onchange = () => load(sel.value);
    if (assignments.length) await load(assignments[0].id);
    else $('err').textContent = '该班尚无已发布作业。';
  } catch (e) { $('err').textContent = e.message; }
}

async function load(assignmentId) {
  const data = await api(`/api/teacher/dashboard?classId=${classId}&assignmentId=${assignmentId}`);
  $('board').hidden = false;
  const { summary, submissions, learning } = data;
  const pct = summary.recipientCount ? Math.round((summary.submittedCount / summary.recipientCount) * 100) : 0;
  $('progressBar').style.width = `${pct}%`;
  $('progressText').textContent = `已交 ${summary.submittedCount} / 应交 ${summary.recipientCount}`;
  const pending = submissions.filter((s) => s.status === 'not_submitted');
  $('pendingList').textContent = pending.length ? `未交：${pending.map((s) => s.displayName).join('、')}` : '全员已交。';

  const pri = $('priorityList');
  pri.innerHTML = summary.priorityReview.length ? '' : '<span class="muted">无待核对作答。</span>';
  for (const p of summary.priorityReview) {
    const div = document.createElement('div');
    div.textContent = `作答 ${p.answerId.slice(0, 8)}…（暂无法判断）：${p.text}`;
    pri.appendChild(div);
  }

  const list = $('itemList');
  list.innerHTML = '';
  for (const item of summary.items) {
    const card = document.createElement('div');
    card.className = 'card';
    const head = document.createElement('div');
    head.innerHTML = `<strong>第 ${item.ordinal} 题</strong> <span class="muted"></span>`;
    head.querySelector('.muted').textContent =
      `作答 ${item.answeredCount} · 空白 ${item.blank} · 待判断 ${item.pending} · 暂无法判断 ${item.unjudgeable}`;
    card.appendChild(head);
    const prompt = document.createElement('p');
    prompt.textContent = item.prompt;
    card.appendChild(prompt);
    for (const g of item.groups) {
      const det = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = `${g.cause || '相同原答'} —— ${g.count} 人`;
      det.appendChild(sum);
      for (const rep of g.representatives) {
        const p = document.createElement('p');
        p.textContent = rep.text;
        const btn = document.createElement('button');
        btn.className = 'secondary';
        btn.textContent = '看该生详情';
        btn.onclick = async () => {
          const detail = await api(`/api/teacher/student-detail?classId=${classId}&studentId=${rep.studentId}&assignmentId=${summary.assignmentId}`);
          const round = detail.items.find((i) => i.itemId === item.itemId)?.rounds.at(-1);
          alert(`原答：${round?.text ?? ''}\n判断：${round?.judgment?.verdict ?? '待判断'}${round?.judgment?.cause ? `（${round.judgment.cause}）` : ''}`);
        };
        det.append(p, btn);
      }
      card.appendChild(det);
    }
    list.appendChild(card);
  }

  // 学情矩阵
  const goalIds = new Map();
  for (const s of learning.students) for (const g of s.goals) goalIds.set(g.goalId, g.goalName);
  const table = document.createElement('table');
  const thead = document.createElement('tr');
  thead.innerHTML = '<th>学生</th>' + [...goalIds.values()].map((n) => `<th>${n}</th>`).join('');
  table.appendChild(thead);
  const names = new Map(submissions.map((s) => [s.studentId, s.displayName]));
  for (const s of learning.students) {
    const tr = document.createElement('tr');
    const cells = [names.get(s.studentId) || s.studentId.slice(0, 8)];
    for (const gid of goalIds.keys()) {
      const g = s.goals.find((x) => x.goalId === gid);
      cells.push(g ? (g.score === null ? `空（${g.state}）` : `${g.score}（${g.state}）`) : '—');
    }
    tr.innerHTML = cells.map((c) => `<td>${c}</td>`).join('');
    table.appendChild(tr);
  }
  $('matrixWrap').replaceChildren(table);
}

boot();
