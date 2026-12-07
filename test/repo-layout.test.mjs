import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;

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
