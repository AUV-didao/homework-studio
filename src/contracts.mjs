// 契约常量：分层、限制、状态枚举。
// 只允许被 validate / service 引用，不反向依赖存储或 HTTP 层。

export const TIERS = ['diagnosis', 'consolidation', 'integration', 'exploration', 'recheck'];

export const TIER_LABELS = {
  diagnosis: '诊断',
  consolidation: '巩固',
  integration: '融通',
  exploration: '探究',
  recheck: '复查',
};

export const TIER_HINTS = {
  diagnosis: '检查前置知识是否具备',
  consolidation: '同一目标的基础练习',
  integration: '在新情境中综合运用',
  exploration: '有余力的学生做，不要求全员',
  recheck: '收尾复查，防止前面反复出错',
};

export const REVIEW_STATUS = ['pending', 'approved', 'needs_revision'];

export const JOB_STATUS = ['queued', 'running', 'completed', 'failed', 'cancelled', 'stale'];

export const PROJECT_STATUS = ['draft', 'finalized'];

export const LIMITS = {
  gradeMax: 40,
  topicMax: 120,
  objectivesMin: 1,
  objectivesMax: 8,
  scopeMax: 24,
  scopeItemMax: 60,
  tierMaxPerTier: 12,
  totalMin: 4,
  totalMax: 16,
  minutesMin: 5,
  minutesMax: 60,
  questionMinutesMax: 30,
  stemMax: 2000,
  answerMax: 2000,
  solutionMax: 4000,
  scaffoldMax: 500,
  instructionMax: 500,
  bodyMaxBytes: 64 * 1024,
  idempotencyWindowMs: 60 * 1000,
};

export const ERROR_HTTP_STATUS = {
  E_CONFIG_INVALID: 400,
  E_IMPORT_INVALID: 400,
  E_PAYLOAD_INVALID: 400,
  E_METHOD_NOT_ALLOWED: 405,
  E_NOT_FOUND: 404,
  E_VERSION_CONFLICT: 409,
  E_NOT_REVIEWED: 409,
  E_TASK_STALE: 409,
  E_TASK_NOT_CANCELLABLE: 409,
  E_PAYLOAD_TOO_LARGE: 413,
  E_SCHEMA_INVALID: 422,
  E_MODEL_TIMEOUT: 504,
  E_MODEL_FAILED: 502,
  E_CONTEXT_UNAVAILABLE: 503,
  E_INTERNAL: 500,
};

export const WORKER_IMPLS = ['fake', 'vika'];
