// README 与部署说明（I-38）：文档里的命令、路径、数字必须与仓库现状对得上，
// 本测试就是对账单——仓库变了而 README 没跟上时在这里变红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { QUESTION_BANK_SEED } from '../src/question-bank.mjs';

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const serverSrc = readFileSync(new URL('src/server.mjs', root), 'utf8');

test('RM1 启动命令与环境变量：README 写的都能在代码里找到', () => {
  assert.ok(readme.includes('node src/server.mjs'));
  assert.ok(existsSync(new URL('src/server.mjs', root)));
  for (const v of ['HS_PORT', 'HS_DB_PATH']) {
    assert.ok(readme.includes(v), `README 缺 ${v}`);
    assert.ok(serverSrc.includes(`process.env.${v}`), `server.mjs 未读 ${v}`);
  }
  assert.ok(readme.includes('8095') && serverSrc.includes('8095'));
  assert.ok(readme.includes('data/homework-studio.sqlite') && serverSrc.includes('data/homework-studio.sqlite'));
});

test('RM2 题库导入：脚本存在，题目数与 README 一致', () => {
  assert.ok(existsSync(new URL('scripts/import-question-bank.mjs', root)));
  assert.ok(readme.includes('node scripts/import-question-bank.mjs data/homework-studio.sqlite'));
  assert.ok(readme.includes(`${QUESTION_BANK_SEED.length} 道`), 'README 的题库数量须与种子一致');
});

test('RM3 环境要求与测试命令：与 package.json 一致', () => {
  assert.equal(pkg.engines.node, '>=22.5.0');
  assert.ok(readme.includes('22.5'));
  assert.ok(readme.includes('npm test'));
  assert.ok(!pkg.dependencies || !Object.keys(pkg.dependencies).length, '零第三方依赖须与 README 一致');
});

test('RM4 页面清单与旧入口说明：文件都在，npm start 指向属实', () => {
  for (const p of ['teacher.html', 'compose.html', 'dashboard.html', 'assignments.html',
    'classes.html', 'criteria.html', 'quotas.html', 'account.html', 'student.html']) {
    assert.ok(readme.includes(p), `README 页面清单缺 ${p}`);
    assert.ok(existsSync(new URL(`public/${p}`, root)), `public/${p} 不存在`);
  }
  assert.equal(pkg.scripts.start, 'node src/main.mjs');
  assert.ok(readme.includes('npm start') && readme.includes('src/main.mjs'));
});
