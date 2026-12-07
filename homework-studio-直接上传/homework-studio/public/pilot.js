'use strict';
const content = document.querySelector('#content');
const message = document.querySelector('#message');
const nav = [...document.querySelectorAll('nav a')];
const conditions = {independent:'无提示', supported:'有提示', unknown:'未知'};
const verdicts = {met:'列全且关系正确', gap:'漏列或错列', insufficient:'证据不足'};
const actions = {none:'暂不加练', practice:'只布置一道针对性补练', recheck:'只布置一道无提示新题复查'};
const section = (title, ...children) => el('section', {class:'card'}, el('h2', {}, title), ...children);
const p = (text, cls) => el('p', {class:cls}, text);
const link = (hash, text) => el('a', {href:`#${hash}`, class:'button'}, text);
const stamp = value => new Date(value).toLocaleString('zh-CN', {hour12:false});
let renderId = 0;
let writing = false;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value != null && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter(child => child != null));
  return node;
}
function note(text = '', error = false) {
  message.textContent = text;
  message.dataset.error = String(error);
}
async function request(path, body) {
  const res = await fetch(`/api/${path}`, body ? {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)} : undefined);
  const result = await res.json();
  if (!res.ok) throw new Error(result.error);
  return result;
}
function select(name, values, selected) {
  const node = el('select', {name, required:true});
  for (const [value, label] of Object.entries(values)) node.append(el('option', {value}, label));
  node.value = selected;
  return node;
}
function label(text, node) { return el('label', {}, text, node); }
function formFor(path, fields, caption, payload, success) {
  const button = el('button', {type:'submit'}, caption);
  const form = el('form', {}, ...fields, button);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (writing) return;
    const id = renderId;
    writing = true;
    button.disabled = true;
    note('正在保存…');
    try {
      const result = await request(path, payload(new FormData(form)));
      if (id === renderId) await render(success(result));
      else note(success(result));
    } catch (error) { note(error.message || '保存失败，请检查本机服务。', true); }
    finally { writing = false; button.disabled = false; }
  });
  return form;
}
function learning(data) {
  const {summary, criterion} = data;
  return section('学生学习情况 · 虚构学生小林', p(criterion.name, 'muted'), p(summary.conclusion),
    p(`尚有 ${summary.pending} 条原答未按当前判据确认。`, 'muted'),
    el('div', {class:'row'}, link('evidence', '查看作业证据'), link('plan', '进入下一步安排')));
}
function plan(data) {
  const {summary, available} = data;
  const options = {none:actions.none};
  if (available.practice) options.practice = actions.practice;
  if (available.recheck) options.recheck = actions.recheck;
  const picker = select('action', {'':'请选择（不会自动布置）', ...options}, '');
  const preview = p('选择安排后查看将要发送的题。', 'answer');
  picker.onchange = () => {
    preview.textContent = data.nextItems[picker.value] || (picker.value === 'none' ? '只记录决定，不会发布新作业。已有作业不受影响。' : '选择安排后查看将要发送的题。');
  };
  const pending = data.tasks.some(t => !data.answers.some(a => a.task_id === t.id));
  const form = formFor('decide', [label('本次安排', picker), preview, label('为什么这样安排？', el('textarea', {name:'reason', required:true, maxlength:500}))],
    '确认并保存安排', fd => ({action:fd.get('action'), reason:fd.get('reason'), revision:summary.revision}),
    result => result.taskId ? '已布置一道题。可切到学生端作答。' : '已记录暂不加练，没有发布新题。');
  const history = data.decisions.map(d => el('article', {}, el('h3', {}, actions[d.action]), p(d.reason),
    p(`${stamp(d.at)} · 判据 v${d.criterion_version} · 规则 v${d.rule_version}`, 'muted'),
    el('div', {class:'row'}, ...d.evidenceIds.map(i => link(`evidence-${i}`, `依据 #${i}`))), el('hr')));
  return [section('下一步安排', p(`规则建议：${summary.suggestion}`), pending ? p('有新题尚未交，请先收回作答再发下一道。', 'muted') : null,
    summary.evidenceIds.length ? form : link('evidence', '先确认至少一条作答证据')),
    section('安排记录', ...(history.length ? history : [p('还没有教师安排。')]))];
}
function evidence(data, target) {
  const cards = data.tasks.map(task => {
    const answers = data.answers.filter(a => a.task_id === task.id);
    const records = answers.map(a => {
      const versions = data.confirmations.filter(c => c.answer_id === a.id);
      const current = versions[0];
      const supported = a.attempt === 2 || task.kind === 'practice';
      const condition = select('condition', supported ? {supported:'有提示（已记录）'} : conditions, current?.condition || (supported ? 'supported' : 'unknown'));
      const fresh = el('input', {type:'checkbox', name:'fresh', checked:current?.fresh === 1});
      function sync() { fresh.disabled = condition.value !== 'independent'; if (fresh.disabled) fresh.checked = false; }
      condition.onchange = sync; sync();
      const form = formFor('confirm', [label('作答条件', condition), task.kind === 'recheck' ? label('已核实此前没见过这道题 ', fresh) : null,
        label('对照判据的判断', select('verdict', verdicts, current?.verdict || 'insufficient')),
        label('原答引文（可留空）', el('input', {name:'quote', value:current?.quote})),
        label('判断依据', el('textarea', {name:'note', required:true, maxlength:500}, current?.note || ''))],
        current ? '保存更正，保留旧记录' : '确认这条证据', fd => ({answerId:a.id, previous:current?.id ?? null,
          condition:fd.get('condition'), verdict:fd.get('verdict'), fresh:fd.has('fresh'), quote:fd.get('quote'), note:fd.get('note')}), () => '已保存教师确认，学习情况随证据更新。');
      const history = versions.map((c, i) => el('div', {id:`confirmation-${c.id}`, class:'confirmed'},
        p(`#${c.id} · ${i ? '历史版本' : '最新确认'} · ${conditions[c.condition]} · ${verdicts[c.verdict]}${c.fresh ? ' · 已核实为新题' : ''}`),
        c.quote ? p(`原答引文：${c.quote}`, 'answer') : null, p(`依据：${c.note}`), p(`判据 v${c.criterion_version}：${c.criterion} · ${stamp(c.at)}`, 'muted')));
      return el('article', {}, el('h3', {}, a.attempt === 2 ? '提示后订正' : '首次原答'), p(stamp(a.at), 'muted'),
        supported && task.hint ? p(`提示记录：${task.hint}`, 'muted') : null, p(a.original, 'answer'), ...history,
        el('details', {open:!current && !target}, el('summary', {}, current ? '更正确认' : '核对并确认'), form));
    });
    return section(task.title, p(task.prompt), ...(records.length ? records : [p('尚未提交，不作学习判断。', 'muted')]));
  });
  return [section('作业证据 · 虚构学生小林', p(`当前判据 v${data.criterion.version}：${data.criterion.criterion}`),
    p('只确认答案实际显示的内容。订正不覆盖首次原答。', 'muted')), ...cards];
}
function student(data) {
  const cards = data.tasks.map(t => section(t.title, p(t.prompt), ...(t.answers.length ? t.answers.map(a =>
    el('div', {}, p(a.attempt === 2 ? '我的订正' : '我提交的原答', 'muted'), p(a.original, 'answer'))) : [
    formFor('submit', [label('写下你列的方程', el('textarea', {name:'original', required:true, maxlength:2000}))],
      '提交原答', fd => ({taskId:t.id, original:fd.get('original')}), () => '原答已提交；请切到作业证据页模拟教师核对。')])));
  return [section('小林 · 学生视图（虚构）', p(`本次目标：${data.goal}`), p(data.conclusion),
    data.noExtra ? p('老师这次没有追加练习。已布置的任务不变。', 'muted') : null), ...cards];
}
async function render(status = '') {
  const id = ++renderId;
  const hash = location.hash.slice(1) || 'learning';
  const target = /^evidence-(\d+)$/.exec(hash)?.[1];
  const view = target ? 'evidence' : ['learning','plan','evidence','student'].includes(hash) ? hash : 'learning';
  note(status);
  content.replaceChildren(p('正在读取记录…'));
  nav.forEach(a => a.getAttribute('href') === `#${view}` ? a.setAttribute('aria-current','page') : a.removeAttribute('aria-current'));
  try {
    const data = await request(view === 'student' ? 'student' : 'teacher');
    if (id !== renderId) return;
    const result = {learning, plan, evidence, student}[view](data, target);
    content.replaceChildren(...[result].flat());
    if (target) document.getElementById(`confirmation-${target}`)?.scrollIntoView();
  } catch (error) {
    if (id !== renderId) return;
    content.replaceChildren();
    note(`无法读取本机记录：${error.message}。请检查试点服务后刷新。`, true);
  }
}
window.addEventListener('hashchange', () => render());
render();
