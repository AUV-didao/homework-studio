// 教师会话本班作业问答（#96）：本地规则解析 + 只读汇总，不新增模型或外部通信。
// 查询范围严格限于会话绑定班级与本教师作业；不改判、不发布、不回送学生原答。
// 答复落库为 assistant 消息（JSON 带 context），刷新后可从本班最近回复承接追问。
import { getEffectiveJudgment } from './grading.mjs';
import { isClassTeacher } from './accounts.mjs';

const GUIDANCE = '可以这样问：「上次作业哪道题错得最多？」「《作业名》应交、已交、未交各多少人？」'
  + '「第3题答错情况和已记录错因？」问过之后还可以追问「那道题为什么容易错？」。'
  + '用《作业名》可以切换到本班的另一份作业。';

const CN_DIGITS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function parseCnNumber(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_DIGITS[m[1]] : 1) * 10 + (m[2] ? CN_DIGITS[m[2]] : 0);
  return CN_DIGITS[s] ?? null;
}
function parseOrdinal(q) {
  const m = /第\s*(\d+|[一二三四五六七八九十]+)\s*(?:道)?题/.exec(q)
    ?? /题号\s*(\d+|[一二三四五六七八九十]+)/.exec(q);
  return m ? parseCnNumber(m[1]) : null;
}

// 从落库的 assistant 回复里取本班最近一条问答上下文（刷新承接、跨班不串）。
export function latestQaContext(db, conversationId, classId) {
  if (!classId) return null;
  const rows = db.prepare(
    "SELECT content FROM messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC",
  ).all(conversationId);
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.content);
      if (parsed?.kind === 'teacher_qa' && parsed.context?.classId === classId) return parsed.context;
    } catch { /* 非结构化历史消息跳过 */ }
  }
  return null;
}

// 一份作业的只读汇总：口径与看板一致——每名学生最近一次提交、有效判断。
// 未交 / 空白或未作答 / 未有判断 / 暂无法判断分别计数，永不算作答错。
function summarize(db, assignment) {
  const recipients = db.prepare('SELECT student_id FROM assignment_recipients WHERE assignment_id = ?')
    .all(assignment.id).map((r) => r.student_id);
  const recipientSet = new Set(recipients);
  const subs = db.prepare(
    'SELECT * FROM submissions WHERE assignment_id = ? ORDER BY received_at DESC, rowid DESC',
  ).all(assignment.id);
  const latest = new Map();
  for (const s of subs) {
    if (recipientSet.has(s.student_id) && !latest.has(s.student_id)) latest.set(s.student_id, s);
  }
  const items = db.prepare('SELECT * FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal, rowid')
    .all(assignment.id);
  const byOrdinal = new Map();
  for (const item of items) {
    if (!byOrdinal.has(item.ordinal)) {
      byOrdinal.set(item.ordinal, {
        ordinal: item.ordinal, variants: 0, wrong: 0, partial: 0, correct: 0,
        blank: 0, pending: 0, unjudgeable: 0, causes: new Map(), noCause: 0,
      });
    }
    const stat = byOrdinal.get(item.ordinal);
    stat.variants += 1;
    for (const sub of latest.values()) {
      const ans = db.prepare('SELECT * FROM answers WHERE submission_id = ? AND assignment_item_id = ?')
        .get(sub.id, item.id);
      if (!ans || !ans.text.trim()) { stat.blank += 1; continue; }
      const j = getEffectiveJudgment(db, ans.id);
      if (!j) { stat.pending += 1; continue; }
      if (j.verdict === 'unjudgeable') { stat.unjudgeable += 1; continue; }
      stat[j.verdict] += 1;
      if (j.verdict === 'wrong' || j.verdict === 'partial') {
        const cause = j.cause?.trim();
        if (cause) stat.causes.set(cause, (stat.causes.get(cause) ?? 0) + 1);
        else stat.noCause += 1;
      }
    }
  }
  // 空白按「已交人数 - 该题实际作答」校正：同题号多变体时每人只答一版，
  // 上面逐变体遍历会把未答该变体的人误记为空白。
  for (const stat of byOrdinal.values()) {
    if (stat.variants > 1) {
      const answered = stat.wrong + stat.partial + stat.correct + stat.pending + stat.unjudgeable;
      stat.blank = Math.max(0, latest.size - answered);
    }
  }
  return {
    recipientCount: recipients.length,
    submittedCount: latest.size,
    unsubmittedCount: recipients.length - latest.size,
    items: [...byOrdinal.values()].sort((a, b) => a.ordinal - b.ordinal),
  };
}

const rankedItems = (summary) => [...summary.items]
  .sort((a, b) => b.wrong - a.wrong || b.partial - a.partial || a.ordinal - b.ordinal);

function causeLines(stat) {
  const causes = [...stat.causes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!causes.length && !stat.noCause) {
    return `第 ${stat.ordinal} 题暂无答错或部分正确记录，因此没有已记录的错因。`;
  }
  const parts = [];
  if (causes.length) {
    parts.push(`第 ${stat.ordinal} 题已记录的错因：${causes.map(([c, n]) => `${c}（${n} 人）`).join('；')}。`);
  }
  if (stat.noCause) {
    parts.push(`另有 ${stat.noCause} 人答错或部分正确但未记录错因，不能据此推断原因。`);
  }
  return parts.join('');
}

function itemLine(stat, summary) {
  return `第 ${stat.ordinal} 题：${stat.wrong} 人答错，${stat.partial} 人部分正确，${stat.correct} 人答对；`
    + `空白或未作答 ${stat.blank} 人，未有判断 ${stat.pending} 人，暂无法判断 ${stat.unjudgeable} 人；`
    + `整份作业未交 ${summary.unsubmittedCount} 人。`;
}

// 返回 null 表示不是本班作业问答（交回原有自然语言落库路径）；
// 否则返回 { text, context }，context 随回复落库供追问承接。
export function answerTeacherQuestion(db, { teacherId, classId, content, priorContext = null }) {
  const q = String(content ?? '').trim();
  if (!q || q.startsWith('/')) return null;
  const ordinal = parseOrdinal(q);
  const isGuard = /改判|判为正确|判为错误|帮我发布|请发布|直接发布|发布这份|发布草稿|关闭这份作业|删除这份作业/.test(q);
  const isRanking = /错得最多|错得最集中|哪些题错|哪道题错|哪题错|错得多|错题.*(排名|最多|集中)|最容易错/.test(q);
  const isCounts = /应交|已交|未交|没交|交了多少|多少人交|提交情况|交齐/.test(q);
  const isCauses = /错因|为什么.*错|容易错|错.*原因/.test(q) || (q.includes('为什么') && !!priorContext?.itemOrdinals?.length);
  const isFollowUp = /那道题|这道题|那题|这题|为什么|有几个人|几个人答错|多少人答错/.test(q);
  const isOverview = /作业.*(概况|统计)|概况|统计一下/.test(q);
  const isBuildRequest = /出题|布置|设计一份|生成.*作业|新建作业|出一份/.test(q);
  const looksLikeQuestion = /[?？]|吗|呢|多少|几人|哪|为什么|怎么|有哪些|怎么样/.test(q);
  const isUnclearHomeworkQuestion = /(作业|题)/.test(q) && looksLikeQuestion && !isBuildRequest;

  let intent = null;
  if (isGuard) intent = 'guard';
  else if (isRanking) intent = 'ranking';
  else if (isCounts && !ordinal) intent = 'counts';
  else if (isCauses) intent = 'causes';
  else if (ordinal) intent = 'item';
  else if (isFollowUp && priorContext?.itemOrdinals?.length) intent = 'item';
  else if (isOverview) intent = 'overview';
  else if (isUnclearHomeworkQuestion || isFollowUp) intent = 'guidance';
  if (!intent) return null;

  const keepContext = priorContext && priorContext.classId === classId ? priorContext : null;
  if (!classId) {
    return { text: `这条会话还没有绑定班级，我不能跨班查询。先在左栏选中班级，再问本班作业。${GUIDANCE}`, context: null };
  }
  if (!isClassTeacher(db, classId, teacherId)) {
    return { text: '会话绑定的班级不在你的名下，不能查询该班作业。', context: null };
  }
  const cls = db.prepare('SELECT name FROM classes WHERE id = ?').get(classId);
  const assignments = db.prepare(
    'SELECT * FROM assignments WHERE class_id = ? AND teacher_id = ? ORDER BY published_at DESC, rowid DESC',
  ).all(classId, teacherId);
  const baseContext = (assignment, itemOrdinals = []) => ({
    classId,
    assignmentId: assignment?.id ?? null,
    assignmentTitle: assignment?.title ?? null,
    itemOrdinals,
  });
  if (intent === 'guard') {
    return {
      text: '本班作业问答是只读汇总，不能改判、发布或关闭作业。改判请到检查批改看板，发布请用 /assign 或作业页确认。',
      context: keepContext ?? baseContext(assignments[0] ?? null),
    };
  }
  if (!assignments.length) {
    return {
      text: `本班暂无已发布作业，还没有可统计的提交。发布后可以这样问：「上次作业哪道题错得最多？」`,
      context: baseContext(null),
    };
  }

  // 对象选择：作业名（《》或原文包含）> 明确说上次/最近 > 追问承接 > 最近一份。
  const quoted = /《([^》]+)》|“([^”]+)”/.exec(q);
  const quotedTitle = quoted ? (quoted[1] ?? quoted[2]).trim() : null;
  let assignment = null;
  if (quotedTitle) {
    assignment = assignments.find((a) => a.title === quotedTitle)
      ?? assignments.find((a) => a.title.includes(quotedTitle) || quotedTitle.includes(a.title))
      ?? null;
    if (!assignment) {
      const recent = assignments.slice(0, 5).map((a) => `《${a.title}》`).join('、');
      return {
        text: `本班没有找到名为《${quotedTitle}》的已发布作业，我只查会话绑定的这个班。本班最近的作业有：${recent}。`,
        context: keepContext ?? baseContext(assignments[0]),
      };
    }
  }
  if (!assignment) {
    const named = assignments
      .filter((a) => a.title.length >= 2 && q.includes(a.title))
      .sort((a, b) => b.title.length - a.title.length)[0];
    if (named) assignment = named;
  }
  const saysLatest = /上次|最近|最新|这次/.test(q);
  if (!assignment && !saysLatest && keepContext?.assignmentId) {
    assignment = assignments.find((a) => a.id === keepContext.assignmentId) ?? null;
  }
  if (!assignment) assignment = assignments[0];

  const summary = summarize(db, assignment);
  const footer = `依据：${cls?.name ?? '本班'}《${assignment.title}》（${String(assignment.published_at).slice(0, 10)} 发布），`
    + '按每名学生最近一次提交汇总；未交、空白、未有判断、暂无法判断分别统计，不算答错。可到检查批改看板核对。';
  const priorOrdinals = keepContext?.assignmentId === assignment.id ? (keepContext.itemOrdinals ?? []) : [];
  const statOf = (o) => summary.items.find((i) => i.ordinal === o) ?? null;
  const noSuchItem = (o) => ({
    text: `《${assignment.title}》没有第 ${o} 题（共 ${summary.items.length} 题）。${GUIDANCE}\n${footer}`,
    context: baseContext(assignment, priorOrdinals),
  });

  if (intent === 'guidance') {
    const needsItem = isFollowUp && !priorOrdinals.length && !ordinal;
    return {
      text: `${needsItem ? '还没有可承接的题目，先问哪道题错得最多，或直接报题号。' : '这个问题我还不能确定要查哪项统计。'}${GUIDANCE}\n${footer}`,
      context: baseContext(assignment, priorOrdinals),
    };
  }
  if (intent === 'counts') {
    return {
      text: `《${assignment.title}》应交 ${summary.recipientCount} 人，已交 ${summary.submittedCount} 人，未交 ${summary.unsubmittedCount} 人。`
        + '未交名单可在看板核对。\n' + footer,
      context: baseContext(assignment, priorOrdinals),
    };
  }
  if (intent === 'ranking' || intent === 'overview') {
    const ranked = rankedItems(summary);
    const topWrong = ranked[0]?.wrong ?? 0;
    const tied = topWrong > 0 ? ranked.filter((i) => i.wrong === topWrong) : [];
    const lines = [];
    if (intent === 'overview') {
      lines.push(`《${assignment.title}》应交 ${summary.recipientCount} 人，已交 ${summary.submittedCount} 人，未交 ${summary.unsubmittedCount} 人。`);
    }
    if (!summary.submittedCount) {
      lines.push('还没有学生提交，暂无答错统计。');
    } else if (!tied.length) {
      const pending = summary.items.reduce((n, i) => n + i.pending, 0);
      const unjudgeable = summary.items.reduce((n, i) => n + i.unjudgeable, 0);
      lines.push(`暂无已判定答错的题目（未有判断 ${pending} 份、暂无法判断 ${unjudgeable} 份作答不算答错）。`);
    } else if (tied.length === 1) {
      lines.push(`第 ${tied[0].ordinal} 题错得最多，${tied[0].wrong} 人答错（部分正确 ${tied[0].partial} 人）。`);
    } else {
      lines.push(`${tied.map((i) => `第 ${i.ordinal} 题`).join('、')}并列错得最多，各 ${topWrong} 人答错。`);
    }
    const shown = ranked.filter((i) => i.wrong > 0).slice(0, 5);
    if (shown.length > tied.length) {
      lines.push(`答错人数靠前：${shown.map((i) => `第 ${i.ordinal} 题 ${i.wrong} 人`).join('；')}。`);
    }
    return {
      text: `${lines.join('\n')}\n${footer}`,
      context: baseContext(assignment, tied.map((i) => i.ordinal)),
    };
  }
  if (intent === 'causes') {
    const ordinals = ordinal ? [ordinal] : priorOrdinals;
    if (!ordinals.length && /那道题|这道题|那题|这题|为什么/.test(q)) {
      return {
        text: `还没有可承接的题目，先问哪道题错得最多，或直接报题号。${GUIDANCE}\n${footer}`,
        context: baseContext(assignment, []),
      };
    }
    if (!ordinals.length) {
      const top = rankedItems(summary).filter((i) => i.wrong > 0 || i.partial > 0).slice(0, 3);
      if (!top.length) {
        return {
          text: `《${assignment.title}》暂无答错或部分正确记录，因此没有已记录的错因。\n${footer}`,
          context: baseContext(assignment, []),
        };
      }
      return {
        text: `${top.map(causeLines).join('\n')}\n${footer}`,
        context: baseContext(assignment, top.map((i) => i.ordinal)),
      };
    }
    const stats = ordinals.map(statOf);
    if (stats.some((s) => !s)) return noSuchItem(ordinals[stats.findIndex((s) => !s)]);
    const extra = stats.map((s) => `第 ${s.ordinal} 题另有空白或未作答 ${s.blank} 人、未有判断 ${s.pending} 人、暂无法判断 ${s.unjudgeable} 人，均不算答错。`);
    return {
      text: `${stats.map(causeLines).join('\n')}\n${extra.join('\n')}\n${footer}`,
      context: baseContext(assignment, ordinals),
    };
  }
  // intent === 'item'
  const ordinals = ordinal ? [ordinal] : priorOrdinals;
  if (!ordinals.length) {
    return {
      text: `还没有可承接的题目，请报题号或先问哪道题错得最多。${GUIDANCE}\n${footer}`,
      context: baseContext(assignment, []),
    };
  }
  const stats = ordinals.map(statOf);
  if (stats.some((s) => !s)) return noSuchItem(ordinals[stats.findIndex((s) => !s)]);
  return {
    text: `${stats.map((s) => itemLine(s, summary)).join('\n')}\n${footer}`,
    context: baseContext(assignment, ordinals),
  };
}
