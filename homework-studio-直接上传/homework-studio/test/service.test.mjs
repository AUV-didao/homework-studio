import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.mjs';
import { createService } from '../src/service.mjs';
import { createFakeWorker } from '../src/worker.mjs';

const baseConfig = () => ({
  grade: '七年级',
  topic: '一元一次方程单元复习',
  objectives: ['正确求解方程', '说明变形依据', '从情境中建立方程'],
  learnedScope: ['等式的性质', '移项', '去括号', '去分母'],
  forbiddenScope: ['二元一次方程组'],
  questionCounts: { diagnosis: 2, consolidation: 2, integration: 2, exploration: 1, recheck: 1 },
  targetMinutes: 25,
});

function setup(workerOptions = {}, { store } = {}) {
  const db = store ?? createStore({ dbPath: ':memory:' });
  const worker = createFakeWorker(workerOptions);
  const service = createService({ store: db, worker });
  return { store: db, service, worker };
}

async function generateSetup(workerOptions = {}) {
  const ctx = setup(workerOptions);
  const project = ctx.service.createProject(baseConfig());
  const { job } = ctx.service.submitGeneration(project.id, {});
  await ctx.service.whenIdle();
  return { ...ctx, project, jobId: job.id };
}

test('A1 提交生成立即返回任务号', async () => {
  const { service } = setup();
  const project = service.createProject(baseConfig());
  const result = service.submitGeneration(project.id, {});
  assert.equal(result.deduplicated, false);
  assert.match(result.job.id, /^j_/);
  assert.ok(['queued', 'running'].includes(result.job.status));
  await service.whenIdle();
});

test('A2 结构不合格的结果不落库', async () => {
  const good = await generateSetup();
  // 换用会返回缺字段草稿的 Worker
  const bad = setup({ mode: 'schema_invalid' });
  const badProject = bad.service.createProject(baseConfig());
  const { job } = bad.service.submitGeneration(badProject.id, {});
  await bad.service.whenIdle();

  const finished = bad.service.getJob(badProject.id, job.id);
  assert.equal(finished.status, 'failed');
  assert.equal(finished.errorCode, 'E_SCHEMA_INVALID');
  assert.equal(bad.service.getProject(badProject.id).questions.length, 0);

  // 原服务里的题目不受影响
  assert.equal(good.service.getProject(good.project.id).questions.length, 8);
});

test('A3 改题后审核状态回退为未审核', async () => {
  const { service, project } = await generateSetup();
  const question = service.getProject(project.id).questions[0];
  const review = service.reviewQuestion(project.id, question.id, {
    baseVersion: question.version,
    result: 'approved',
  });
  assert.equal(review.question.reviewStatus, 'approved');

  const patched = service.patchQuestion(project.id, question.id, {
    baseVersion: review.question.version,
    stem: '解方程 3x + 5 = 21。',
  });
  assert.equal(patched.reviewStatus, 'pending');
  assert.equal(patched.stem, '解方程 3x + 5 = 21。');
});

test('A4 提案可对照可回退，原提案内容留档', async () => {
  const { service, project } = await generateSetup();
  const question = service.getProject(project.id).questions[0];

  service.submitRevision(project.id, question.id, {
    baseVersion: question.version,
    instruction: '运算量减小一些',
  });
  await service.whenIdle();

  const proposals = service.listProposals(project.id, { status: 'open' });
  assert.equal(proposals.length, 1);
  const proposal = proposals[0];
  assert.ok(proposal.content.stem.includes('按修改意见调整'));

  const applied = service.applyProposal(project.id, proposal.id, { baseVersion: question.version });
  assert.ok(applied.stem.includes('按修改意见调整'));
  assert.equal(applied.reviewStatus, 'pending');

  const after = service.listProposals(project.id, { status: 'applied' });
  assert.equal(after.length, 1);
  assert.ok(after[0].content.stem.includes('按修改意见调整'));
});

test('A4b 提案基于旧版本时必须拒绝应用', async () => {
  const { service, project } = await generateSetup();
  const question = service.getProject(project.id).questions[0];
  service.submitRevision(project.id, question.id, {
    baseVersion: question.version,
    instruction: '换个情境',
  });
  await service.whenIdle();
  const proposal = service.listProposals(project.id, { status: 'open' })[0];

  const edited = service.patchQuestion(project.id, question.id, {
    baseVersion: question.version,
    stem: '教师手动改写后的题干。',
  });

  assert.throws(
    () => service.applyProposal(project.id, proposal.id, { baseVersion: edited.version }),
    (error) => error.code === 'E_TASK_STALE',
  );
});

test('A5 有未审题时定稿被拒并要求列出题号', async () => {
  const { service, project } = await generateSetup();
  const questions = service.getProject(project.id).questions;
  for (const q of questions.slice(0, 6)) {
    service.reviewQuestion(project.id, q.id, { baseVersion: q.version, result: 'approved' });
  }

  assert.throws(
    () => service.finalizeProject(project.id),
    (error) => {
      assert.equal(error.code, 'E_NOT_REVIEWED');
      assert.deepEqual(error.details.pendingSeqs, [7, 8]);
      return true;
    },
  );

  const fresh = service.getProject(project.id).questions;
  for (const q of fresh.slice(6)) {
    service.reviewQuestion(project.id, q.id, { baseVersion: q.version, result: 'approved' });
  }
  const finalized = service.finalizeProject(project.id);
  assert.equal(finalized.status, 'finalized');
});

test('A6 模型失败不破坏已有内容', async () => {
  const ctx = await generateSetup();
  const { store, service, project } = ctx;
  const question = service.getProject(project.id).questions[0];
  const reviewed = service.reviewQuestion(project.id, question.id, {
    baseVersion: question.version,
    result: 'approved',
  });

  const failing = setup({ mode: 'timeout' }, { store });
  const before = failing.service.getProject(project.id);
  const { job } = failing.service.submitGeneration(project.id, {});
  await failing.service.whenIdle();

  const finished = failing.service.getJob(project.id, job.id);
  assert.equal(finished.status, 'failed');
  assert.equal(finished.errorCode, 'E_MODEL_TIMEOUT');

  const after = failing.service.getProject(project.id);
  assert.equal(after.questions.length, before.questions.length);
  assert.equal(
    after.questions.find((q) => q.id === question.id).reviewStatus,
    'approved',
  );
  assert.equal(reviewed.question.reviewStatus, 'approved');
});

test('A7 重复点击只产生一个任务', async () => {
  const { service } = setup({ delayMs: 30 });
  const project = service.createProject(baseConfig());
  const first = service.submitGeneration(project.id, {});
  const second = service.submitGeneration(project.id, {});
  assert.equal(second.deduplicated, true);
  assert.equal(second.job.id, first.job.id);
  await service.whenIdle();
});

test('A8 学生版不含答案与解析，教师版包含', async () => {
  const { service, project } = await generateSetup();
  const student = service.exportProject(project.id, 'student').body;
  const teacher = service.exportProject(project.id, 'teacher').body;

  assert.ok(!student.includes('解析'));
  assert.ok(!student.includes('x = 5'));
  assert.ok(student.includes('解方程 3x + 5 = 20'));
  assert.ok(teacher.includes('答案'));
  assert.ok(teacher.includes('x = 5'));
});

test('A9 导出与项目文件不含密钥样式内容', async () => {
  const { service, project } = await generateSetup();
  const student = service.exportProject(project.id, 'student').body;
  const teacher = service.exportProject(project.id, 'teacher').body;
  const json = JSON.stringify(service.exportProject(project.id, 'json').body);

  for (const text of [student, teacher, json]) {
    assert.ok(!/sk-[A-Za-z0-9]{8,}/.test(text));
    assert.ok(!text.includes('DEEPSEEK_API_KEY'));
    assert.ok(!text.includes('ARK_API_KEY'));
  }
});

test('配置不合法时拒绝创建且不写库', () => {
  const { service } = setup();
  assert.throws(
    () => service.createProject({ ...baseConfig(), questionCounts: { diagnosis: 1 } }),
    (error) => error.code === 'E_CONFIG_INVALID',
  );
  assert.equal(service.listProjects().length, 0);
});

test('版本冲突时拒绝覆盖，而不是写入', async () => {
  const { service, project } = await generateSetup();
  const question = service.getProject(project.id).questions[0];
  service.patchQuestion(project.id, question.id, { baseVersion: question.version, stem: '第一次修改。' });

  assert.throws(
    () => service.patchQuestion(project.id, question.id, { baseVersion: question.version, stem: '第二次修改。' }),
    (error) => error.code === 'E_VERSION_CONFLICT',
  );
});

test('项目导出后可重新导入并保留审核状态', async () => {
  const { service, project } = await generateSetup();
  const questions = service.getProject(project.id).questions;
  service.reviewQuestion(project.id, questions[0].id, {
    baseVersion: questions[0].version,
    result: 'approved',
  });

  const bundle = service.exportProject(project.id, 'json').body;
  const imported = service.importProject(JSON.parse(JSON.stringify(bundle)));
  assert.notEqual(imported.project.id, project.id);

  const restored = service.getProject(imported.project.id);
  assert.equal(restored.questions.length, 8);
  assert.equal(restored.questions[0].reviewStatus, 'approved');
  assert.deepEqual(imported.warnings, []);
});

test('取消执行中的任务后结果被丢弃', async () => {
  const { service } = setup({ delayMs: 40 });
  const project = service.createProject(baseConfig());
  const { job } = service.submitGeneration(project.id, {});
  const cancelled = service.cancelJob(project.id, job.id);
  assert.equal(cancelled.cancelled, true);

  await service.whenIdle();
  const finished = service.getJob(project.id, job.id);
  assert.equal(finished.status, 'cancelled');
  assert.equal(service.getProject(project.id).questions.length, 0);
});
