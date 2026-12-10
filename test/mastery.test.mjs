// 掌握度引擎主线测试（I-15 归档后补）：classroom-mastery 的 evaluateMastery
// 被 learning.mjs 引用，是主线模块；旧测试依赖已归档的旧平台夹具，随旧线归档，
// 本文件用手工行数据直接验引擎口径（首次轮次、按批计分、无数据不给分）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMastery } from '../src/classroom-mastery.mjs';

const T = '2026-12-01T10:00:00.000Z';
let seq = 0;
function row(over = {}) {
  seq += 1;
  return {
    submitted_at: T, submission_id: seq, position: seq,
    difficulty: 'easy', family: '', round: 1, firstIssue: null,
    assignment_id: 'a1', item_key: `k${seq}`, prompt: `题面 ${seq}`,
    original: '学生的原始作答', result: 'met', title: '练习一',
    ...over,
  };
}

test('M1 无可用行：score 为 null（不是 0），状态暂无法判断', () => {
  const out = evaluateMastery([], Date.parse(T));
  assert.equal(out.score, null);
  assert.equal(out.state, '暂无法判断');
});

test('M2 两份作业各两道基础题达标：按批累计 60 分，综合评价', () => {
  const rows = [
    row({ assignment_id: 'a1' }), row({ assignment_id: 'a1' }),
    row({ assignment_id: 'a2' }), row({ assignment_id: 'a2' }),
  ];
  const out = evaluateMastery(rows, Date.parse(T));
  assert.equal(out.score, 60);
  assert.equal(out.state, '综合评价');
});

test('M3 订正轮（round 2）与无考法的难题不进掌握度', () => {
  const rows = [
    row({ round: 2 }),
    row({ difficulty: 'hard', family: '' }),
    row({ original: '   ' }),
  ];
  const out = evaluateMastery(rows, Date.parse(T));
  assert.equal(out.score, null);
});
