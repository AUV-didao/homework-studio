// 账号页（I-17 新增）：当前教师身份、修改密码（改后全部会话失效，需重登）、退出登录。
const $ = (id) => document.getElementById(id);

async function boot() {
  const shell = await hsInitShell('account');
  if (!shell.loggedIn) { hsRenderLogin($('gate'), boot); return; }
  $('gate').innerHTML = '';
  $('wrap').hidden = false;
  const { user } = await hsApi('/api/teacher/me');
  $('infoCard').innerHTML = `
    <div style="display:flex;gap:14px;align-items:center">
      <div class="avatar" style="width:56px;height:56px;flex-basis:56px;font-size:24px">${hsEsc((user.displayName || user.username || '师').slice(0, 1))}</div>
      <div><div style="font-size:19px;font-weight:700">${hsEsc(user.displayName || user.username)}</div>
      <div class="muted">@${hsEsc(user.username)} · 教师</div></div>
    </div>
    <table class="tbl" style="margin-top:14px"><tbody>
      <tr><td style="width:110px"><strong>账号 ID</strong></td><td class="num">${hsEsc(user.id.slice(0, 8))}…</td></tr>
      <tr><td><strong>登录有效期</strong></td><td>7 天（到期或改密码后需重新登录）</td></tr>
      <tr><td><strong>权限</strong></td><td>仅可操作自己创建的班级与学生；看不到其他教师的班级</td></tr>
    </tbody></table>`;
}

$('changeBtn').onclick = async () => {
  const err = $('changeErr');
  const ok = $('changeOk');
  err.textContent = '';
  ok.textContent = '';
  const cur = $('curPass').value;
  const next = $('newPass').value;
  const next2 = $('newPass2').value;
  if (!cur || !next) { err.textContent = '请把当前密码和新密码都填上'; return; }
  if (next.length < 4) { err.textContent = '新密码至少 4 位'; return; }
  if (next !== next2) { err.textContent = '两次输入的新密码不一致'; return; }
  try {
    await hsApi('/api/teacher/me/password', {
      method: 'POST', body: JSON.stringify({ currentPassword: cur, newPassword: next }),
    });
    ok.textContent = '密码已修改，正在退出，请用新密码重新登录。';
    setTimeout(() => {
      localStorage.removeItem('hs_teacher_token');
      location.href = '/teacher.html';
    }, 1200);
  } catch (e) { err.textContent = e.message; }
};

$('logoutBtn2').onclick = async () => {
  try { await hsApi('/api/logout', { method: 'POST' }); } catch { /* 忽略 */ }
  localStorage.removeItem('hs_teacher_token');
  location.href = '/teacher.html';
};

boot();
