// #95 出题引导：远端 main 无 DeepSeek 接线时，单元/题量/依据与保存发布引导须就地可见。
// 静态断言与 compose.test.mjs 的 C5 同式（前端脚本无模块导出），不假装自动选题已接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/compose.js', import.meta.url), 'utf8');

test('G1 单元可选且带原题数，不靠自由输入猜', () => {
  assert.ok(js.includes('id="unitOptions"'), '单元输入须挂 datalist 可选单元');
  assert.ok(js.includes('list="unitOptions"'), 'unitIn 须引用 unitOptions');
  assert.ok(js.includes('原题 ${'), '可选单元须显示原题数');
  assert.ok(js.includes('data-guide-unit'), '可选单元须可点选');
});

test('G2 所需题量、还缺几题与选题依据提前展示', () => {
  assert.ok(js.includes('id="composeGuide"'), '须有就地引导区');
  assert.ok(js.includes('所需至少'), '须显示所需题量');
  assert.ok(js.includes('还缺'), '不足须明确缺几题');
  assert.ok(js.includes('选题依据'), '须显示选题依据');
  assert.ok(js.includes('/api/teacher/quotas?classId='), '所需题量须来自班级配额而非写死');
});

test('G3 跨单元补题须主动确认并说明补几题', () => {
  assert.ok(js.includes('id="crossUnitConfirm"'), '跨单元须有主动确认框');
  assert.ok(js.includes('确认跨单元补入'), '确认文案须说明补入');
  assert.ok(js.includes("if (!$('crossUnitConfirm').checked)"), '未确认不得跨单元补题');
  assert.ok(js.includes('shortage > remainingOwn'), '本单元原题不够时确认框须提前可见（如定积分 6 题 < 所需 8 题）');
});

test('G4 状态就地可见，原题与补入题可核对', () => {
  assert.ok(js.includes('id="guideStatus"'), '生成中/失败/成功须就地显示');
  assert.ok(js.includes('正在选题'), '须有进行中状态');
  assert.ok(js.includes('选题失败'), '须有失败状态');
  assert.ok(js.includes('补入题（跨单元'), '补入题须标注来源');
  assert.ok(js.includes('原题（本单元）'), '原题须标注来源');
});

test('G5 保存与发布指引明确，手动选题保留且不覆盖草稿', () => {
  assert.ok(js.includes('下一步：在下方草稿列表打开'), '存草稿后须给下一步');
  assert.ok(js.includes('id="publishGuide"'), '发布前须有核对指引');
  assert.ok(js.includes('＋ 手编一题'), '手动选题入口保留');
  assert.ok(js.includes('不会覆盖编辑中的草稿'), '须声明不覆盖编辑中草稿');
  assert.ok(js.includes('未接入 DeepSeek'), 'main 无接线须如实标注，不假装已接线');
});
