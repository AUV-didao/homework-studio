// 入参校验与模型输出结构校验。只依赖 contracts，不碰数据库与网络。
import { LIMITS, TIERS, REVIEW_STATUS } from './contracts.mjs';

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

function checkStringList(list, field, errors, { min = 1, max = LIMITS.scopeMax, itemMax = LIMITS.scopeItemMax } = {}) {
  if (!Array.isArray(list)) {
    errors.push({ field, message: `${field} 必须是数组` });
    return [];
  }
  if (list.length < min) errors.push({ field, message: `${field} 至少 ${min} 项` });
  if (list.length > max) errors.push({ field, message: `${field} 最多 ${max} 项` });
  const cleaned = [];
  list.forEach((item, i) => {
    if (!isNonEmptyString(item)) {
      errors.push({ field: `${field}[${i}]`, message: '不能为空' });
      return;
    }
    const text = item.trim();
    if (text.length > itemMax) errors.push({ field: `${field}[${i}]`, message: `最多 ${itemMax} 字` });
    cleaned.push(text);
  });
  return cleaned;
}

function checkInt(value, field, errors, { min, max }) {
  if (!Number.isInteger(value)) {
    errors.push({ field, message: `${field} 必须是整数` });
    return null;
  }
  if (value < min || value > max) {
    errors.push({ field, message: `${field} 需在 ${min}–${max} 之间` });
    return null;
  }
  return value;
}

/**
 * 校验并归一化教学配置。返回 { ok, value, errors }。
 * 不合格时调用方应直接拒绝，不写库、不发起任务。
 */
export function validateConfig(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, value: null, errors: [{ field: '', message: '配置必须是对象' }] };
  }

  if (!isNonEmptyString(input.grade)) errors.push({ field: 'grade', message: '年级不能为空' });
  else if (input.grade.trim().length > LIMITS.gradeMax) {
    errors.push({ field: 'grade', message: `年级最多 ${LIMITS.gradeMax} 字` });
  }

  if (!isNonEmptyString(input.topic)) errors.push({ field: 'topic', message: '主题不能为空' });
  else if (input.topic.trim().length > LIMITS.topicMax) {
    errors.push({ field: 'topic', message: `主题最多 ${LIMITS.topicMax} 字` });
  }

  const objectives = checkStringList(input.objectives, 'objectives', errors, {
    min: LIMITS.objectivesMin,
    max: LIMITS.objectivesMax,
    itemMax: 120,
  });
  const learnedScope = checkStringList(input.learnedScope, 'learnedScope', errors);

  let forbiddenScope = [];
  if (input.forbiddenScope === undefined || input.forbiddenScope === null) {
    forbiddenScope = [];
  } else {
    forbiddenScope = checkStringList(input.forbiddenScope, 'forbiddenScope', errors, { min: 0 });
  }

  const counts = input.questionCounts;
  const questionCounts = {};
  let total = 0;
  if (!isPlainObject(counts)) {
    errors.push({ field: 'questionCounts', message: 'questionCounts 必须是对象' });
  } else {
    const unknown = Object.keys(counts).filter((k) => !TIERS.includes(k));
    if (unknown.length) {
      errors.push({ field: 'questionCounts', message: `未知分层：${unknown.join('、')}` });
    }
    for (const tier of TIERS) {
      const raw = counts[tier] ?? 0;
      const n = checkInt(raw, `questionCounts.${tier}`, errors, { min: 0, max: LIMITS.tierMaxPerTier });
      if (n !== null) {
        questionCounts[tier] = n;
        total += n;
      }
    }
    if (total < LIMITS.totalMin || total > LIMITS.totalMax) {
      errors.push({
        field: 'questionCounts',
        message: `题目总数需在 ${LIMITS.totalMin}–${LIMITS.totalMax} 题之间，当前 ${total} 题`,
      });
    }
  }

  const targetMinutes = checkInt(input.targetMinutes, 'targetMinutes', errors, {
    min: LIMITS.minutesMin,
    max: LIMITS.minutesMax,
  });

  if (errors.length) return { ok: false, value: null, errors };

  return {
    ok: true,
    errors: [],
    value: {
      grade: input.grade.trim(),
      topic: input.topic.trim(),
      objectives,
      learnedScope,
      forbiddenScope,
      questionCounts,
      targetMinutes,
    },
  };
}

/**
 * 校验 Worker 返回的草稿结构。任何不合格都整份拒收，不做「修补」。
 */
export function validateDraft(draft, config) {
  const errors = [];
  if (!isPlainObject(draft)) {
    return { ok: false, errors: [{ field: '', message: '草稿必须是对象' }], value: null };
  }
  const list = draft.questions;
  if (!Array.isArray(list)) {
    return { ok: false, errors: [{ field: 'questions', message: 'questions 必须是数组' }], value: null };
  }

  const perTier = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const questions = [];

  list.forEach((q, i) => {
    const at = `questions[${i}]`;
    if (!isPlainObject(q)) {
      errors.push({ field: at, message: '题目必须是对象' });
      return;
    }
    if (!TIERS.includes(q.tier)) {
      errors.push({ field: `${at}.tier`, message: `未知分层 ${q.tier}` });
      return;
    }
    perTier[q.tier] += 1;

    if (!isNonEmptyString(q.stem)) errors.push({ field: `${at}.stem`, message: '题干不能为空' });
    else if (q.stem.trim().length > LIMITS.stemMax) {
      errors.push({ field: `${at}.stem`, message: `题干最多 ${LIMITS.stemMax} 字` });
    }

    if (!isNonEmptyString(q.answer)) errors.push({ field: `${at}.answer`, message: '答案不能为空' });
    else if (q.answer.trim().length > LIMITS.answerMax) {
      errors.push({ field: `${at}.answer`, message: `答案最多 ${LIMITS.answerMax} 字` });
    }

    if (!isNonEmptyString(q.solution)) errors.push({ field: `${at}.solution`, message: '解析不能为空' });
    else if (q.solution.trim().length > LIMITS.solutionMax) {
      errors.push({ field: `${at}.solution`, message: `解析最多 ${LIMITS.solutionMax} 字` });
    }

    if (!Number.isInteger(q.minutes) || q.minutes < 1 || q.minutes > LIMITS.questionMinutesMax) {
      errors.push({ field: `${at}.minutes`, message: `预计用时需在 1–${LIMITS.questionMinutesMax} 分钟` });
    }

    if (q.scaffold !== undefined && q.scaffold !== null && typeof q.scaffold === 'string') {
      if (q.scaffold.trim().length > LIMITS.scaffoldMax) {
        errors.push({ field: `${at}.scaffold`, message: `支架提示最多 ${LIMITS.scaffoldMax} 字` });
      }
    }

    let objectiveIds = [];
    if (q.objectiveIds !== undefined) {
      if (!Array.isArray(q.objectiveIds) || q.objectiveIds.some((n) => !Number.isInteger(n))) {
        errors.push({ field: `${at}.objectiveIds`, message: 'objectiveIds 必须是整数数组' });
      } else {
        const outOfRange = q.objectiveIds.filter((n) => n < 0 || n >= config.objectives.length);
        if (outOfRange.length) {
          errors.push({ field: `${at}.objectiveIds`, message: `目标序号超出范围：${outOfRange.join(',')}` });
        }
        objectiveIds = [...q.objectiveIds];
      }
    }

    questions.push({
      tier: q.tier,
      stem: String(q.stem ?? '').trim(),
      answer: String(q.answer ?? '').trim(),
      solution: String(q.solution ?? '').trim(),
      scaffold: isNonEmptyString(q.scaffold) ? q.scaffold.trim() : null,
      minutes: q.minutes,
      objectiveIds,
    });
  });

  for (const tier of TIERS) {
    const want = config.questionCounts[tier] ?? 0;
    if (perTier[tier] !== want) {
      errors.push({
        field: `questions.${tier}`,
        message: `${tier} 层要求 ${want} 题，实际收到 ${perTier[tier]} 题`,
      });
    }
  }

  if (errors.length) return { ok: false, errors, value: null };

  // 按分层顺序重排，seq 由系统分配，教师不能靠模型给的序号。
  const ordered = [];
  for (const tier of TIERS) {
    ordered.push(...questions.filter((q) => q.tier === tier));
  }
  ordered.forEach((q, i) => {
    q.seq = i + 1;
  });

  return {
    ok: true,
    errors: [],
    value: { designNote: typeof draft.designNote === 'string' ? draft.designNote.trim() : '', questions: ordered },
  };
}

/** 单题局部修改校验。未出现的字段保持不变。 */
export function validateQuestionPatch(input) {
  const errors = [];
  if (!isPlainObject(input)) return { ok: false, errors: [{ field: '', message: '修改内容必须是对象' }] };
  const patch = {};

  const textFields = [
    ['stem', LIMITS.stemMax],
    ['answer', LIMITS.answerMax],
    ['solution', LIMITS.solutionMax],
    ['scaffold', LIMITS.scaffoldMax],
  ];
  for (const [field, max] of textFields) {
    if (input[field] === undefined) continue;
    if (field === 'scaffold' && (input[field] === null || input[field] === '')) {
      patch.scaffold = null;
      continue;
    }
    if (!isNonEmptyString(input[field])) {
      errors.push({ field, message: `${field} 不能为空` });
      continue;
    }
    const text = input[field].trim();
    if (text.length > max) errors.push({ field, message: `${field} 最多 ${max} 字` });
    patch[field] = text;
  }

  if (input.minutes !== undefined) {
    const n = checkInt(input.minutes, 'minutes', errors, { min: 1, max: LIMITS.questionMinutesMax });
    if (n !== null) patch.minutes = n;
  }

  if (Object.keys(patch).length === 0 && errors.length === 0) {
    errors.push({ field: '', message: '没有可修改的字段' });
  }

  return errors.length ? { ok: false, errors } : { ok: true, errors: [], value: patch };
}

export function validateReviewResult(result) {
  if (!REVIEW_STATUS.includes(result) || result === 'pending') {
    return { ok: false, errors: [{ field: 'result', message: 'result 只能是 approved 或 needs_revision' }] };
  }
  return { ok: true, errors: [], value: result };
}

export function validateInstruction(instruction) {
  if (!isNonEmptyString(instruction)) {
    return { ok: false, errors: [{ field: 'instruction', message: '修改意见不能为空' }] };
  }
  const text = instruction.trim();
  if (text.length > LIMITS.instructionMax) {
    return { ok: false, errors: [{ field: 'instruction', message: `修改意见最多 ${LIMITS.instructionMax} 字` }] };
  }
  return { ok: true, errors: [], value: text };
}
