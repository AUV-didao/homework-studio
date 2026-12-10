// 前端与静态资源的回归测试：不启浏览器，只保证「页面能拿到、离线可用、提示不漏」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createStore } from '../src/store.mjs';
import { createService } from '../src/service.mjs';
import { createFakeWorker } from '../src/worker.mjs';
import { createHttpServer } from '../src/http.mjs';
import { ERROR_HTTP_STATUS, LIMITS } from '../src/contracts.mjs';

const publicFile = (name) => new URL(`../public/${name}`, import.meta.url);

async function startServer() {
  const store = createStore({ dbPath: ':memory:' });
  const service = createService({ store, worker: createFakeWorker() });
  const server = createHttpServer({ service });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    async close() {
      server.close();
      await once(server, 'close');
      store.close();
    },
  };
}

test('U1 首页、样式、脚本都能本地取到', async () => {
  const app = await startServer();
  try {
    const index = await fetch(`${app.base}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    const html = await index.text();
    assert.match(html, /教师工作台/);
    assert.match(html, /href="\.\/style\.css"/);
    assert.match(html, /src="\.\/app\.js"/);

    const css = await fetch(`${app.base}/style.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.ok((await css.text()).length > 1000);

    const js = await fetch(`${app.base}/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.ok((await js.text()).length > 1000);

    const missing = await fetch(`${app.base}/nope.js`);
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});

test('U2 页面完全离线可用：不引用任何外部地址', async () => {
  for (const name of ['index.html', 'style.css', 'app.js']) {
    const text = await readFile(publicFile(name), 'utf8');
    assert.doesNotMatch(text, /https?:\/\//i, `${name} 不应出现外部链接`);
    assert.doesNotMatch(text, /@import/i, `${name} 不应 import 外部样式`);
    assert.doesNotMatch(text, /cdn\.|fonts\.googleapis|unpkg|jsdelivr/i, `${name} 不应依赖 CDN`);
  }
});

test('U3 每个错误码都有中文提示', async () => {
  const app = await readFile(publicFile('app.js'), 'utf8');
  for (const code of Object.keys(ERROR_HTTP_STATUS)) {
    assert.match(app, new RegExp(`${code}:`), `app.js 缺少 ${code} 的中文提示`);
  }
  // 网络断开的提示也必须存在，否则教师只会看到「请求失败」
  assert.match(app, /E_NETWORK:/);
});

test('U4 页面保留四个视图与两条提醒横幅', async () => {
  const html = await readFile(publicFile('index.html'), 'utf8');
  for (const id of ['view-list', 'view-config', 'view-review', 'view-finalize']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /id="sampleBanner"/);
  assert.match(html, /不可直接发给学生/);
  assert.match(html, /id="offlineBanner"/);
  assert.match(html, /node src\/main\.mjs/);
});

test('U5 前端自检阈值与后端 LIMITS 保持一致', async () => {
  const app = await readFile(publicFile('app.js'), 'utf8');
  assert.ok(app.includes(`${LIMITS.totalMin}–${LIMITS.totalMax}`), '题目总数范围与后端不一致');
  assert.ok(app.includes(`${LIMITS.minutesMin}–${LIMITS.minutesMax}`), '预计用时范围与后端不一致');
  assert.ok(app.includes(`0–${LIMITS.tierMaxPerTier}`), '单层题量上限与后端不一致');
  // 写法上必须拦住「写操作不带 baseVersion」
  assert.match(app, /baseVersion/);
});

test('U6 审核通过后能定稿，导出链接可下载', async () => {
  const app = await startServer();
  try {
    const config = {
      grade: '七年级',
      topic: '一元一次方程单元复习',
      objectives: ['正确求解方程'],
      learnedScope: ['等式的性质'],
      questionCounts: { diagnosis: 2, consolidation: 1, integration: 1, exploration: 0, recheck: 0 },
      targetMinutes: 20,
    };
    const created = await fetch(`${app.base}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(config),
    });
    const project = await created.json();

    const submitted = await fetch(`${app.base}/api/projects/${project.id}/generation-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseVersion: project.version }),
    });
    const job = await submitted.json();

    // 等到任务结束（假 Worker 是异步的，但很快）
    let status = 'queued';
    for (let i = 0; i < 60 && !['completed', 'failed', 'cancelled', 'stale'].includes(status); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const res = await fetch(`${app.base}/api/projects/${project.id}/jobs/${job.taskId}`);
      status = (await res.json()).status;
    }
    assert.equal(status, 'completed');

    const exportRes = await fetch(`${app.base}/api/projects/${project.id}/export?view=student`);
    assert.equal(exportRes.status, 200);
    assert.match(exportRes.headers.get('content-disposition') ?? '', /attachment/);
    const markdown = await exportRes.text();
    assert.match(markdown, /学生版/);
    assert.match(markdown, /不可直接发给学生/, '样例数据必须在文件头标注');
  } finally {
    await app.close();
  }
});
