// Worker 接口：服务只认 runTask 契约，不认背后是假实现还是真实模型。
// 真实实现（vika）在接入前显式失败，绝不悄悄返回无来源草稿。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TIERS } from './contracts.mjs';
import { AppError } from './errors.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURE = join(here, '..', 'fixtures', 'draft-7g-equation.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildDraft(task, fixture) {
  const counts = task.config.questionCounts;
  const questions = [];
  const pool = fixture.questions;
  // 样例题里的目标标号可能超出教师实际写了几条目标，这里按模型应有的行为裁到范围内，
  // 否则会被结构校验整份拒收，让人误以为是生成能力有问题。
  const objectiveMax = Math.max((task.config.objectives?.length ?? 0) - 1, 0);
  const clampObjectives = (ids) => {
    const kept = (Array.isArray(ids) ? ids : []).filter((n) => Number.isInteger(n) && n >= 0 && n <= objectiveMax);
    return kept.length ? kept : [0];
  };

  for (const tier of TIERS) {
    const want = counts[tier] ?? 0;
    if (want === 0) continue;
    const available = pool.filter((q) => q.tier === tier);
    if (available.length === 0) continue;
    for (let i = 0; i < want; i += 1) {
      const source = available[i % available.length];
      const round = Math.floor(i / available.length);
      questions.push({
        ...source,
        objectiveIds: clampObjectives(source.objectiveIds),
        stem: round === 0 ? source.stem : `${source.stem}\n（样例变式 ${round + 1}）`,
      });
    }
  }

  return { designNote: fixture.designNote, questions };
}

function buildBrokenDraft(task, fixture) {
  const draft = buildDraft(task, fixture);
  // 故意删掉一题的答案，用来验证「结构不合格整份拒收」
  if (draft.questions[0]) delete draft.questions[0].answer;
  return draft;
}

export function createFakeWorker({ mode = 'ok', delayMs = 0, fixturePath = DEFAULT_FIXTURE } = {}) {
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

  return {
    name: 'fake',
    isSample: true,

    async runTask(task) {
      const started = Date.now();
      const wait = Number.isInteger(task.fakeDelayMs) ? task.fakeDelayMs : delayMs;
      if (wait > 0) await sleep(wait);

      if (mode === 'timeout') {
        return {
          status: 'failed',
          errorCode: 'E_MODEL_TIMEOUT',
          errorDetail: { message: '（假 Worker 注入）模型调用超时，未产生任何草稿' },
          usage: { engine: 'fake', elapsedMs: Date.now() - started },
        };
      }

      const contextRefs = [
        {
          uri: 'sample://knowledge/一元一次方程-知识范围',
          title: '一元一次方程 · 知识范围（样例）',
          excerpt: '样例片段：允许使用移项、去括号、去分母；不使用二元一次方程组。',
          sourceVersion: 'sample-1',
        },
        {
          uri: 'sample://rules/分层设计规则',
          title: '分层设计规则（样例）',
          excerpt: '样例片段：诊断查前置、巩固同目标、融通换情境、探究有余力、复查防反复。',
          sourceVersion: 'sample-1',
        },
      ];

      if (task.type === 'revise_question') {
        const current = task.question;
        const instruction = task.instruction ?? '';
        return {
          status: 'completed',
          revision: {
            stem: `${current.stem}\n（按修改意见调整：${instruction}）`,
            answer: current.answer,
            solution: current.solution,
            scaffold: current.scaffold,
            minutes: current.minutes,
          },
          contextRefs,
          usage: { engine: 'fake', elapsedMs: Date.now() - started },
        };
      }

      const draft = mode === 'schema_invalid' ? buildBrokenDraft(task, fixture) : buildDraft(task, fixture);
      return {
        status: 'completed',
        draft,
        contextRefs,
        usage: { engine: 'fake', elapsedMs: Date.now() - started },
      };
    },
  };
}

export function createWorker(options = {}) {
  const impl = options.impl ?? 'fake';
  if (impl === 'fake') return createFakeWorker(options);
  if (impl === 'vika') {
    return {
      name: 'vika',
      isSample: false,
      async runTask() {
        throw new AppError(
          'E_CONTEXT_UNAVAILABLE',
          'Vika Worker 尚未接入：缺少 OV 实例与模型凭据，本服务不会伪造生成结果',
        );
      },
    };
  }
  throw new Error(`未知的 WORKER_IMPL：${impl}`);
}
