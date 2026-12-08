// 看板成绩导出 CSV（I-35）：与看板同一口径，不另算一套——
// 提交状态来自 homework_check/submissions；判定汇总按每人逐题「最近一次
// 提交里的作答」（与看板抽屉逐题取最新轮次一致，讲评粒度）；参考分直接
// 用 homework_check/learning 的现算结果（首次正式作答口径，learning.mjs），
// 无可判题时参考分为空，不是 0。
import { getEffectiveJudgment } from './grading.mjs';

export function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function tallyForStudent(db, assignmentId, studentId, itemIds) {
  const tally = { correct: 0, partial: 0, wrong: 0, unjudgeable: 0, pending: 0, blank: 0 };
  const subs = db.prepare(
    'SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ? ORDER BY received_at, rowid',
  ).all(assignmentId, studentId);
  for (const itemId of itemIds) {
    let ans = null;
    for (const sub of subs) {
      const row = db.prepare('SELECT * FROM answers WHERE submission_id = ? AND assignment_item_id = ?')
        .get(sub.id, itemId);
      if (row) ans = row; // 后写覆盖：取该题最近一次提交的作答
    }
    if (!ans) continue; // 从未作答该题：不计入（看板抽屉显示「未作答」）
    if (!ans.text.trim()) { tally.blank += 1; continue; }
    const j = getEffectiveJudgment(db, ans.id);
    if (!j) tally.pending += 1;
    else if (tally[j.verdict] !== undefined) tally[j.verdict] += 1;
  }
  return tally;
}

export function buildScoreCsv(db, { assignmentId, students, learning }) {
  const itemIds = db.prepare('SELECT id FROM assignment_items WHERE assignment_id = ? ORDER BY ordinal')
    .all(assignmentId).map((r) => r.id);
  // 目标列与学情矩阵同序：按 learning 结果里目标首次出现顺序
  const goals = [];
  const seen = new Set();
  for (const s of learning.students ?? []) {
    for (const g of s.goals) {
      if (!seen.has(g.goalId)) { seen.add(g.goalId); goals.push(g); }
    }
  }
  const learnByStudent = new Map((learning.students ?? []).map((s) => [
    s.studentId, new Map(s.goals.map((g) => [g.goalId, g])),
  ]));
  const header = [
    '学生', '提交状态', '提交轮次', '最近提交时间',
    '达到要求', '部分达到', '未达到', '暂无法判断', '待判断', '空白',
    ...goals.map((g) => `参考分·${g.goalName}`),
  ];
  const lines = [header.map(csvEscape).join(',')];
  for (const stu of students) {
    const t = tallyForStudent(db, assignmentId, stu.studentId, itemIds);
    const byGoal = learnByStudent.get(stu.studentId);
    lines.push([
      stu.displayName,
      stu.status === 'received' ? '已交' : '未交',
      stu.rounds,
      stu.latestReceivedAt ?? '',
      t.correct, t.partial, t.wrong, t.unjudgeable, t.pending, t.blank,
      ...goals.map((g) => {
        const e = byGoal?.get(g.goalId);
        return e ? (e.score ?? '') : ''; // 无可判题 → 空，不是 0
      }),
    ].map(csvEscape).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
