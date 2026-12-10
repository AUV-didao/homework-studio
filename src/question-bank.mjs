// 题库（I-25）：教师出题时的选题来源。题目为真实题目内容（高等数学 A1），
// 经 scripts/import-question-bank.mjs 显式导入，不在运行时自动播种。
// 导入幂等：按归一化题面去重，重复导入不产生副本。
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const normPrompt = (p) => String(p ?? '').trim().replace(/\s+/g, ' ');

// 首批题库：高等数学 A1（同济上册第一至五章范围）
export const QUESTION_BANK_SEED = [
  // 函数与极限
  { unit: '函数与极限', prompt: '求极限 lim(x→0) (e^x − 1 − x) / x²', itemType: '计算', difficulty: '基础' },
  { unit: '函数与极限', prompt: '求极限 lim(x→∞) (3x² − 2x + 1) / (5x² + x − 4)', itemType: '计算', difficulty: '基础' },
  { unit: '函数与极限', prompt: '求极限 lim(x→0) (sin x − x) / x³', itemType: '计算', difficulty: '中等' },
  { unit: '函数与极限', prompt: '求极限 lim(x→0) (1 − cos x) / (x · ln(1 + x))', itemType: '计算', difficulty: '中等' },
  { unit: '函数与极限', prompt: '求极限 lim(x→0) (a^x − 1) / x（a > 0 且 a ≠ 1）', itemType: '计算', difficulty: '中等' },
  { unit: '函数与极限', prompt: '求函数 f(x) = (x² − 1) / (x − 1) 在 x = 1 处的极限，并讨论 f 在 x = 1 处的连续性', itemType: '解答', difficulty: '基础' },
  { unit: '函数与极限', prompt: '求极限 lim(x→0+) x^x', itemType: '计算', difficulty: '困难', examMethod: '指数化与重要极限' },
  { unit: '函数与极限', prompt: '设 x₁ = √2，xₙ₊₁ = √(2 + xₙ)（n ≥ 1），证明数列 {xₙ} 收敛并求其极限', itemType: '证明', difficulty: '困难', examMethod: '单调有界准则' },
  // 导数与微分
  { unit: '导数与微分', prompt: '求函数 y = x³ · e^x 的导数', itemType: '计算', difficulty: '基础' },
  { unit: '导数与微分', prompt: '求函数 y = ln(1 + x²) 的导数', itemType: '计算', difficulty: '基础' },
  { unit: '导数与微分', prompt: '求曲线 y = x³ − 3x 在点 (1, −2) 处的切线方程', itemType: '解答', difficulty: '基础' },
  { unit: '导数与微分', prompt: '设 y 由方程 xy + e^y = 1 所确定，求 dy/dx', itemType: '计算', difficulty: '中等' },
  { unit: '导数与微分', prompt: '求函数 y = (sin x)^x（sin x > 0）的导数', itemType: '计算', difficulty: '中等' },
  { unit: '导数与微分', prompt: '设曲线由参数方程 x = t − sin t，y = 1 − cos t 给出，求 t = π/2 处的 dy/dx 与 d²y/dx²', itemType: '计算', difficulty: '中等' },
  { unit: '导数与微分', prompt: '求函数 y = x² · e^x 的 20 阶导数 y^(20)', itemType: '计算', difficulty: '困难', examMethod: '莱布尼茨公式' },
  // 中值定理与导数应用
  { unit: '中值定理与导数应用', prompt: '验证函数 f(x) = x² − 2x 在区间 [0, 2] 上满足罗尔定理的条件，并求出定理中的 ξ', itemType: '解答', difficulty: '基础' },
  { unit: '中值定理与导数应用', prompt: '求函数 f(x) = x³ − 3x² + 1 的单调区间与极值', itemType: '解答', difficulty: '中等' },
  { unit: '中值定理与导数应用', prompt: '用拉格朗日中值定理证明：当 x > 0 时，ln(1 + x) > x / (1 + x)', itemType: '证明', difficulty: '中等' },
  { unit: '中值定理与导数应用', prompt: '求极限 lim(x→0) (tan x − x) / (x − sin x)', itemType: '计算', difficulty: '中等' },
  { unit: '中值定理与导数应用', prompt: '证明方程 x⁵ + x − 1 = 0 在区间 (0, 1) 内有唯一的实根', itemType: '证明', difficulty: '困难', examMethod: '零点定理与单调性' },
  { unit: '中值定理与导数应用', prompt: '设 f(x) 在 [0, 1] 上连续、在 (0, 1) 内可导，且 f(0) = f(1) = 0，证明存在 ξ ∈ (0, 1)，使 f′(ξ) + f(ξ) = 0', itemType: '证明', difficulty: '困难', examMethod: '辅助函数法' },
  // 不定积分
  { unit: '不定积分', prompt: '求不定积分 ∫ (3x² − 2/x + e^x) dx', itemType: '计算', difficulty: '基础' },
  { unit: '不定积分', prompt: '求不定积分 ∫ x · e^(x²) dx', itemType: '计算', difficulty: '基础' },
  { unit: '不定积分', prompt: '求不定积分 ∫ sin²x dx', itemType: '计算', difficulty: '基础' },
  { unit: '不定积分', prompt: '求不定积分 ∫ x · ln x dx', itemType: '计算', difficulty: '中等' },
  { unit: '不定积分', prompt: '求不定积分 ∫ dx / (x² + 4x + 5)', itemType: '计算', difficulty: '中等' },
  { unit: '不定积分', prompt: '求不定积分 ∫ e^x · sin x dx', itemType: '计算', difficulty: '困难', examMethod: '分部积分循环法' },
  // 定积分
  { unit: '定积分', prompt: '计算定积分 ∫₀¹ (x² + 1) dx', itemType: '计算', difficulty: '基础' },
  { unit: '定积分', prompt: '设 F(x) = ∫₀^x e^(−t²) dt，求 F′(x)', itemType: '计算', difficulty: '基础' },
  { unit: '定积分', prompt: '计算定积分 ∫₀^π x · sin x dx', itemType: '计算', difficulty: '中等' },
  { unit: '定积分', prompt: '计算定积分 ∫₁^e (ln x) / x dx', itemType: '计算', difficulty: '中等' },
  { unit: '定积分', prompt: '求由曲线 y = x² 与直线 y = x 所围成图形的面积', itemType: '解答', difficulty: '中等' },
  { unit: '定积分', prompt: '计算定积分 ∫₀^(π/2) ln(sin x) dx', itemType: '计算', difficulty: '困难', examMethod: '对称性与区间再现公式' },
];

export function importQuestionBank(db, items = QUESTION_BANK_SEED) {
  const existing = new Set(
    db.prepare('SELECT prompt FROM question_bank').all().map((r) => normPrompt(r.prompt)),
  );
  const insert = db.prepare(
    'INSERT INTO question_bank (id, unit, prompt, item_type, difficulty, exam_method, created_at) VALUES (?,?,?,?,?,?,?)',
  );
  let added = 0;
  db.exec('BEGIN');
  try {
    for (const q of items) {
      const key = normPrompt(q.prompt);
      if (!key || existing.has(key)) continue;
      existing.add(key);
      insert.run(randomUUID(), q.unit ?? '', q.prompt, q.itemType, q.difficulty, q.examMethod ?? null, now());
      added += 1;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { added, total: existing.size };
}

export function listQuestionBank(db, { unit, difficulty, q } = {}) {
  let rows = db.prepare('SELECT * FROM question_bank ORDER BY unit, difficulty, prompt').all();
  if (unit) rows = rows.filter((r) => r.unit === unit);
  if (difficulty) rows = rows.filter((r) => r.difficulty === difficulty);
  if (q) rows = rows.filter((r) => r.prompt.includes(q));
  return rows.map((r) => ({
    id: r.id, unit: r.unit, prompt: r.prompt,
    itemType: r.item_type, difficulty: r.difficulty, examMethod: r.exam_method,
  }));
}
