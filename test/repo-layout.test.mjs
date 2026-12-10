import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

test('R1 项目代码不引用外层散文件目录（I-02 回归网）', () => {
  for (const dir of ['src', 'test', 'public']) {
    for (const f of walk(join(root, dir))) {
      if (!/\.(mjs|js|html)$/.test(f)) continue;
      if (f.endsWith('repo-layout.test.mjs')) continue; // 本文件含被扫描的字面量本身
      const text = readFileSync(f, 'utf8');
      assert.ok(!text.includes('homework-studio-直接上传'), `${f} 仍引用外层目录`);
    }
  }
});

test('R2 package.json 的 start 入口真实存在', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const m = /node\s+(\S+)/.exec(pkg.scripts.start);
  assert.ok(m, 'start 脚本应为 node <file>');
  assert.ok(existsSync(join(root, m[1])), `入口文件不存在: ${m[1]}`);
});

test('R3 I-15 归档：主线无第二入口，旧代码只在 archive/', () => {
  for (const f of ['src/main.mjs', 'src/classroom.mjs', 'src/pilot.mjs', 'src/platform-main.mjs',
    'public/index.html', 'public/classroom.html', 'public/pilot.html', 'data/homework.db']) {
    assert.ok(!existsSync(join(root, f)), `旧文件仍在主线: ${f}`);
  }
  for (const f of ['archive/README.md', 'archive/src/main.mjs', 'archive/public/index.html',
    'archive/data/homework.db', 'archive/docs/legacy-platform-readme.md']) {
    assert.ok(existsSync(join(root, f)), `归档缺文件: ${f}`);
  }
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.start, 'node src/server.mjs');
});

test('R4 I-15 归档：主线代码不引用 archive/', () => {
  for (const dir of ['src', 'test', 'public', 'scripts']) {
    for (const f of walk(join(root, dir))) {
      if (!/\.(mjs|js|html)$/.test(f)) continue;
      if (f.endsWith('repo-layout.test.mjs')) continue;
      const text = readFileSync(f, 'utf8');
      assert.ok(!/(?:from\s+|import\s*\(|require\s*\(|src=\"|href=\")[^'\")]*archive\//.test(text), `${f} 引用了归档区`);
    }
  }
});
