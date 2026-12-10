// 导出：学生版、教师版、项目 JSON。导出即快照，不引用数据库。
import { TIERS, TIER_LABELS, TIER_HINTS } from './contracts.mjs';

const CN_NUM = ['一', '二', '三', '四', '五'];
const SAMPLE_WORKER = 'fake';

function hasSampleData(jobs) {
  return jobs.some((job) => job.workerImpl === SAMPLE_WORKER);
}

function head(detail, { teacher }) {
  const { project, jobs } = detail;
  const lines = [];
  lines.push(`# ${project.topic}（${teacher ? '教师版' : '学生版'}）`);
  lines.push('');
  lines.push(
    `年级：${project.grade}　建议用时：${project.targetMinutes} 分钟${teacher ? '' : '　姓名：＿＿＿＿＿　班级：＿＿＿＿＿'}`,
  );
  lines.push('');
  if (project.status !== 'finalized') {
    lines.push('> 草稿，未定稿。');
    lines.push('');
  }
  if (hasSampleData(jobs)) {
    lines.push('> 本份内容为样例数据（假 Worker），不是模型生成结果，不可直接发给学生。');
    lines.push('');
  }
  return lines;
}

function groupByTier(questions) {
  return TIERS.map((tier) => ({ tier, items: questions.filter((q) => q.tier === tier) })).filter(
    (group) => group.items.length > 0,
  );
}

export function buildStudentMarkdown(detail) {
  const lines = head(detail, { teacher: false });
  let index = 0;
  const groups = groupByTier(detail.questions);

  groups.forEach((group, gi) => {
    lines.push(`## ${CN_NUM[gi] ?? gi + 1}、${TIER_LABELS[group.tier]}（${group.items.length} 题）`);
    lines.push('');
    for (const q of group.items) {
      index += 1;
      lines.push(`${index}. ${q.stem.replace(/\n/g, '\n   ')}`);
      if (q.scaffold) lines.push(`   ＞ 提示：${q.scaffold}`);
      lines.push('');
    }
  });

  lines.push('---');
  lines.push('说明：学生版不含答案。');
  return `${lines.join('\n')}\n`;
}

export function buildTeacherMarkdown(detail) {
  const lines = head(detail, { teacher: true });
  const { project, questions, contextRefs } = detail;
  let index = 0;
  const groups = groupByTier(questions);

  groups.forEach((group, gi) => {
    lines.push(`## ${CN_NUM[gi] ?? gi + 1}、${TIER_LABELS[group.tier]}（${group.items.length} 题）`);
    lines.push('');
    lines.push(`_本层用意：${TIER_HINTS[group.tier]}_`);
    lines.push('');
    for (const q of group.items) {
      index += 1;
      lines.push(`### ${index}. 【${TIER_LABELS[q.tier]}】${q.reviewStatus === 'approved' ? '已通过审核' : '未通过审核'}`);
      lines.push('');
      lines.push(`**题干**：${q.stem.replace(/\n/g, '\n> ')}`);
      lines.push('');
      lines.push(`**答案**：${q.answer}`);
      lines.push('');
      lines.push(`**解析**：${q.solution}`);
      lines.push('');
      if (q.scaffold) lines.push(`**提示（学生版可见）**：${q.scaffold}\n`);
      const objectives = (q.objectiveIds ?? [])
        .map((i) => project.objectives[i])
        .filter(Boolean)
        .join('；');
      lines.push(`**对应目标**：${objectives || '未标注'}　**预计用时**：${q.minutes} 分钟`);
      lines.push('');
    }
  });

  if (contextRefs.length) {
    lines.push('## 本次生成使用的背景知识');
    lines.push('');
    for (const ref of contextRefs) {
      lines.push(`- ${ref.title ?? ref.uri}（${ref.sourceVersion ?? '版本未记录'}）`);
      if (ref.excerpt) lines.push(`  - 片段：${ref.excerpt}`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('提醒：AI 生成的题目需教师核对后再使用。');
  return `${lines.join('\n')}\n`;
}

export function buildProjectJson(detail) {
  const { project, questions, jobs, contextRefs, proposals } = detail;
  return {
    format: 'homework-studio-project',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    project,
    questions,
    jobs,
    contextRefs,
    proposals,
  };
}

export function markdownHeaders(view) {
  return {
    'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(view === 'teacher' ? '教师版.md' : '学生版.md')}`,
  };
}
