// 业务层：建项目、提交任务、改题、审核、定稿、导出、导入。
// 依赖 store、validate、worker、export；自身不碰 HTTP，也不直接调用模型。
import { AppError, notFound, conflict, invalidConfig, invalidPayload } from './errors.mjs';
import {
  validateConfig,
  validateDraft,
  validateQuestionPatch,
  validateReviewResult,
  validateInstruction,
} from './validate.mjs';
import { buildStudentMarkdown, buildTeacherMarkdown, buildProjectJson } from './export.mjs';
import { REVIEW_STATUS, LIMITS } from './contracts.mjs';

const pickConfig = (project) => ({
  grade: project.grade,
  topic: project.topic,
  objectives: project.objectives,
  learnedScope: project.learnedScope,
  forbiddenScope: project.forbiddenScope,
  questionCounts: project.questionCounts,
  targetMinutes: project.targetMinutes,
});

const requireBaseVersion = (body) => {
  if (!Number.isInteger(body?.baseVersion)) {
    throw invalidPayload([{ field: 'baseVersion', message: '写操作必须携带整数 baseVersion' }]);
  }
  return body.baseVersion;
};

export function createService({ store, worker, idempotencyWindowMs = LIMITS.idempotencyWindowMs }) {
  const pending = new Set();

  const getProjectOrThrow = (id) => {
    const project = store.getProject(id);
    if (!project) throw notFound('项目');
    return project;
  };

  const getQuestionInProject = (projectId, questionId) => {
    const question = store.getQuestion(questionId);
    if (!question || question.projectId !== projectId) throw notFound('题目');
    return question;
  };

  const detail = (projectId) => {
    const project = getProjectOrThrow(projectId);
    return {
      project,
      questions: store.listQuestions(projectId),
      jobs: store.listJobs(projectId),
      contextRefs: store.listContextRefs(projectId),
      proposals: store.listProposals(projectId),
    };
  };

  const failJob = (jobId, errorCode, errorDetail, elapsedMs) => {
    store.updateJob(jobId, { status: 'failed', errorCode, errorDetail, elapsedMs });
  };

  async function runGenerateJob(job) {
    const project = store.getProject(job.projectId);
    if (!project) {
      failJob(job.id, 'E_INTERNAL', { message: '项目已不存在' }, 0);
      return;
    }
    const config = pickConfig(project);
    store.updateJob(job.id, { status: 'running' });
    const started = Date.now();

    let result;
    try {
      result = await worker.runTask({
        taskId: job.id,
        type: 'generate_homework',
        projectId: job.projectId,
        baseVersion: job.baseVersion,
        config,
        contextQuery: { topic: config.topic, learnedScope: config.learnedScope, forbiddenScope: config.forbiddenScope },
      });
    } catch (error) {
      const elapsedMs = Date.now() - started;
      failJob(job.id, error.code ?? 'E_MODEL_FAILED', { message: error.message }, elapsedMs);
      return;
    }
    const elapsedMs = Date.now() - started;

    if (store.getJob(job.id)?.status === 'cancelled') return;

    if (result.status !== 'completed') {
      failJob(job.id, result.errorCode ?? 'E_MODEL_FAILED', result.errorDetail ?? null, elapsedMs);
      return;
    }

    const checked = validateDraft(result.draft, config);
    if (!checked.ok) {
      // 结构不合格整份拒收：不写题目，不动已有内容
      failJob(job.id, 'E_SCHEMA_INVALID', { fields: checked.errors }, elapsedMs);
      return;
    }

    const current = store.getProject(job.projectId);
    if (current.version !== job.baseVersion) {
      store.updateJob(job.id, { status: 'stale', elapsedMs });
      return;
    }

    store.replaceQuestions(job.projectId, checked.value.questions);
    store.insertContextRefs(job.projectId, job.id, result.contextRefs ?? []);
    store.bumpProject(job.projectId);
    store.updateJob(job.id, { status: 'completed', elapsedMs });
  }

  async function runRevisionJob(job, instruction) {
    const question = store.getQuestion(job.questionId);
    if (!question) {
      failJob(job.id, 'E_INTERNAL', { message: '题目已不存在' }, 0);
      return;
    }
    const project = store.getProject(job.projectId);
    store.updateJob(job.id, { status: 'running' });
    const started = Date.now();

    let result;
    try {
      result = await worker.runTask({
        taskId: job.id,
        type: 'revise_question',
        projectId: job.projectId,
        questionId: job.questionId,
        baseVersion: job.baseVersion,
        instruction,
        question,
        config: project ? pickConfig(project) : undefined,
      });
    } catch (error) {
      failJob(job.id, error.code ?? 'E_MODEL_FAILED', { message: error.message }, Date.now() - started);
      return;
    }
    const elapsedMs = Date.now() - started;

    if (store.getJob(job.id)?.status === 'cancelled') return;

    if (result.status !== 'completed') {
      failJob(job.id, result.errorCode ?? 'E_MODEL_FAILED', result.errorDetail ?? null, elapsedMs);
      return;
    }

    const checked = validateQuestionPatch(result.revision);
    if (!checked.ok) {
      failJob(job.id, 'E_SCHEMA_INVALID', { fields: checked.errors }, elapsedMs);
      return;
    }

    const current = store.getQuestion(job.questionId);
    const stale = !current || current.version !== job.baseVersion;
    // 无论是否过期都留档，教师可以看到「AI 当时建议什么」
    store.insertProposal({
      questionId: job.questionId,
      jobId: job.id,
      baseVersion: job.baseVersion,
      content: checked.value,
    });
    store.insertContextRefs(job.projectId, job.id, result.contextRefs ?? []);
    store.updateJob(job.id, { status: stale ? 'stale' : 'completed', elapsedMs });
  }

  const track = (promise) => {
    const wrapped = promise.catch(() => {
      /* 任务失败已落库，这里只防止未处理拒绝 */
    });
    pending.add(wrapped);
    wrapped.finally(() => pending.delete(wrapped));
    return wrapped;
  };

  const service = {
    workerName: worker.name,
    isSampleWorker: Boolean(worker.isSample),

    health() {
      return {
        service: 'ok',
        db: store.healthy() ? 'ok' : 'down',
        worker: worker.name,
        sampleData: Boolean(worker.isSample),
      };
    },

    whenIdle() {
      return Promise.all([...pending]);
    },

    createProject(input) {
      const checked = validateConfig(input);
      if (!checked.ok) throw invalidConfig(checked.errors);
      return store.insertProject(checked.value);
    },

    listProjects(query = {}) {
      const status = typeof query.status === 'string' && query.status ? query.status : undefined;
      return store.listProjects({ status });
    },

    getProject(projectId) {
      return detail(projectId);
    },

    submitGeneration(projectId, body = {}) {
      let project = getProjectOrThrow(projectId);

      if (body.config !== undefined) {
        const checked = validateConfig(body.config);
        if (!checked.ok) throw invalidConfig(checked.errors);
        if (Number.isInteger(body.baseVersion) && body.baseVersion !== project.version) {
          throw conflict('项目内容已更新，请刷新后再提交', {
            currentVersion: project.version,
            baseVersion: body.baseVersion,
          });
        }
        store.updateProjectConfig(projectId, checked.value);
        project = getProjectOrThrow(projectId);
      } else if (Number.isInteger(body.baseVersion) && body.baseVersion !== project.version) {
        throw conflict('项目内容已更新，请刷新后再提交', {
          currentVersion: project.version,
          baseVersion: body.baseVersion,
        });
      }

      const active = store.findActiveJob(projectId, 'generate_homework');
      if (active) {
        const ageMs = Date.now() - new Date(active.createdAt).getTime();
        if (ageMs < idempotencyWindowMs || active.status === 'running') {
          return { job: active, deduplicated: true };
        }
      }

      const job = store.insertJob({
        projectId,
        type: 'generate_homework',
        baseVersion: project.version,
        workerImpl: worker.name,
        request: { config: pickConfig(project) },
      });
      track(runGenerateJob(job));
      return { job, deduplicated: false };
    },

    getJob(projectId, jobId) {
      getProjectOrThrow(projectId);
      const job = store.getJob(jobId);
      if (!job || job.projectId !== projectId) throw notFound('任务');
      return job;
    },

    listJobs(projectId) {
      getProjectOrThrow(projectId);
      return store.listJobs(projectId);
    },

    cancelJob(projectId, jobId) {
      getProjectOrThrow(projectId);
      const job = store.getJob(jobId);
      if (!job || job.projectId !== projectId) throw notFound('任务');
      if (['completed', 'failed', 'stale'].includes(job.status)) {
        return { job, cancelled: false, reason: '任务已结束，无法取消' };
      }
      if (job.status === 'cancelled') return { job, cancelled: false, reason: '任务已取消' };
      store.updateJob(job.id, { status: 'cancelled' });
      return { job: store.getJob(job.id), cancelled: true };
    },

    patchQuestion(projectId, questionId, body = {}) {
      getProjectOrThrow(projectId);
      const question = getQuestionInProject(projectId, questionId);
      const baseVersion = requireBaseVersion(body);
      const checked = validateQuestionPatch(body);
      if (!checked.ok) throw invalidPayload(checked.errors);

      const updated = store.updateQuestion(questionId, checked.value, baseVersion);
      if (!updated) {
        throw conflict('这道题已被修改，请刷新后重试', {
          currentVersion: store.getQuestion(questionId)?.version,
          baseVersion,
        });
      }
      store.bumpProject(projectId);
      return updated;
    },

    reviewQuestion(projectId, questionId, body = {}) {
      getProjectOrThrow(projectId);
      const question = getQuestionInProject(projectId, questionId);
      const baseVersion = requireBaseVersion(body);
      const checked = validateReviewResult(body.result);
      if (!checked.ok) throw invalidPayload(checked.errors);

      const updated = store.setReviewStatus(questionId, checked.value, baseVersion);
      if (!updated) {
        throw conflict('这道题已更新，请刷新后再审核', {
          currentVersion: store.getQuestion(questionId)?.version,
          baseVersion,
        });
      }
      const review = store.insertReview({
        questionId,
        result: checked.value,
        note: typeof body.note === 'string' ? body.note.slice(0, 500) : null,
      });
      store.bumpProject(projectId);
      return { question: updated, reviewId: review.id };
    },

    submitRevision(projectId, questionId, body = {}) {
      getProjectOrThrow(projectId);
      const question = getQuestionInProject(projectId, questionId);
      const baseVersion = requireBaseVersion(body);
      const checked = validateInstruction(body.instruction);
      if (!checked.ok) throw invalidPayload(checked.errors);
      if (baseVersion !== question.version) {
        throw conflict('这道题已更新，请刷新后再让 AI 修改', {
          currentVersion: question.version,
          baseVersion,
        });
      }

      const job = store.insertJob({
        projectId,
        questionId,
        type: 'revise_question',
        baseVersion,
        workerImpl: worker.name,
        request: { instruction: checked.value },
      });
      track(runRevisionJob(job, checked.value));
      return job;
    },

    listProposals(projectId, query = {}) {
      getProjectOrThrow(projectId);
      const status = typeof query.status === 'string' && query.status ? query.status : undefined;
      return store.listProposals(projectId, { status });
    },

    applyProposal(projectId, proposalId, body = {}) {
      getProjectOrThrow(projectId);
      const baseVersion = requireBaseVersion(body);
      const proposal = store.getProposal(proposalId);
      if (!proposal) throw notFound('修订提案');
      const question = getQuestionInProject(projectId, proposal.questionId);
      if (proposal.status !== 'open') {
        throw new AppError('E_TASK_STALE', '这份提案已被采用或作废，不能再次应用');
      }
      if (question.version !== baseVersion) {
        throw conflict('这道题已更新，请刷新后再采用提案', {
          currentVersion: question.version,
          baseVersion,
        });
      }
      if (proposal.baseVersion !== question.version) {
        throw new AppError('E_TASK_STALE', '提案基于旧版本题目，已不适用，请重新让 AI 修改', {
          proposalBaseVersion: proposal.baseVersion,
          currentVersion: question.version,
        });
      }

      const updated = store.updateQuestion(proposal.questionId, proposal.content, question.version);
      if (!updated) throw conflict('这道题已更新，请刷新后重试');
      store.setProposalStatus(proposal.id, 'applied');
      store.bumpProject(projectId);
      return updated;
    },

    discardProposal(projectId, proposalId) {
      getProjectOrThrow(projectId);
      const proposal = store.getProposal(proposalId);
      if (!proposal) throw notFound('修订提案');
      if (proposal.status !== 'open') return proposal;
      return store.setProposalStatus(proposal.id, 'discarded');
    },

    finalizeProject(projectId) {
      const project = getProjectOrThrow(projectId);
      const questions = store.listQuestions(projectId);
      if (questions.length === 0) {
        throw new AppError('E_NOT_REVIEWED', '还没有题目，无法定稿', { pendingSeqs: [] });
      }
      const pendingSeqs = questions.filter((q) => q.reviewStatus !== 'approved').map((q) => q.seq);
      if (pendingSeqs.length) {
        throw new AppError('E_NOT_REVIEWED', `还有 ${pendingSeqs.length} 道题未通过审核，暂不能定稿`, {
          pendingSeqs,
        });
      }
      return store.bumpProject(projectId, { status: 'finalized' });
    },

    exportProject(projectId, view = 'student') {
      const data = detail(projectId);
      if (data.questions.length === 0) {
        throw new AppError('E_NOT_REVIEWED', '还没有题目，无法导出');
      }
      if (view === 'teacher') return { kind: 'markdown', body: buildTeacherMarkdown(data) };
      if (view === 'json') return { kind: 'json', body: buildProjectJson(data) };
      return { kind: 'markdown', body: buildStudentMarkdown(data) };
    },

    importProject(payload) {
      if (!payload || typeof payload !== 'object' || !payload.project) {
        throw new AppError('E_IMPORT_INVALID', '项目文件缺少 project 字段');
      }
      const warnings = [];
      const rawProject = payload.project;
      const checked = validateConfig({
        grade: rawProject.grade,
        topic: rawProject.topic,
        objectives: rawProject.objectives,
        learnedScope: rawProject.learnedScope,
        forbiddenScope: rawProject.forbiddenScope,
        questionCounts: rawProject.questionCounts,
        targetMinutes: rawProject.targetMinutes,
      });
      if (!checked.ok) {
        throw new AppError('E_IMPORT_INVALID', '项目文件的教学配置不合法', { fields: checked.errors });
      }

      const rawQuestions = Array.isArray(payload.questions) ? payload.questions : [];
      if (rawQuestions.length === 0) {
        throw new AppError('E_IMPORT_INVALID', '项目文件中没有题目');
      }

      const prepared = [];
      rawQuestions.forEach((q, i) => {
        const at = `questions[${i}]`;
        const patch = validateQuestionPatch(q);
        if (!patch.ok) {
          throw new AppError('E_IMPORT_INVALID', `第 ${i + 1} 题不合法`, { fields: patch.errors });
        }
        const reviewStatus = REVIEW_STATUS.includes(q.reviewStatus) ? q.reviewStatus : 'pending';
        if (!REVIEW_STATUS.includes(q.reviewStatus)) {
          warnings.push(`${at} 审核状态无法识别，已按「未审核」导入`);
        }
        prepared.push({
          ...patch.value,
          tier: q.tier,
          seq: i + 1,
          objectiveIds: Array.isArray(q.objectiveIds) ? q.objectiveIds.filter(Number.isInteger) : [],
          reviewStatus,
        });
      });

      const project = store.insertProject(checked.value);
      store.replaceQuestions(project.id, prepared);
      const counts = checked.value.questionCounts;
      const actual = prepared.reduce((acc, q) => {
        acc[q.tier] = (acc[q.tier] ?? 0) + 1;
        return acc;
      }, {});
      for (const tier of Object.keys(counts)) {
        if ((actual[tier] ?? 0) !== counts[tier]) {
          warnings.push(`${tier} 层声明 ${counts[tier]} 题，实际导入 ${actual[tier] ?? 0} 题`);
        }
      }

      return { project: store.getProject(project.id), warnings };
    },
  };

  return service;
}
