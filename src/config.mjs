// 出题配额配置（I-08）：配额是配置数据，不是代码常量。
// 默认值在此；教师可按班级覆盖（存 settings 表 quotas:<classId>）。
export const DEFAULT_QUOTAS = {
  total: 8, // 按目标练默认题量
  minItems: 8, // 一份作业题量下限
  maxItems: 60, // 题量上限
  difficultyMix: { '基础': 4, '中等': 3, '困难': 1 },
  typeMix: {},
};

export function getQuotas(db, classId) {
  let override = {};
  if (classId) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(`quotas:${classId}`);
    if (row) { try { override = JSON.parse(row.value); } catch { override = {}; } }
  }
  return {
    ...DEFAULT_QUOTAS,
    ...override,
    difficultyMix: { ...DEFAULT_QUOTAS.difficultyMix, ...(override.difficultyMix ?? {}) },
    typeMix: { ...DEFAULT_QUOTAS.typeMix, ...(override.typeMix ?? {}) },
  };
}

export function setQuotas(db, classId, quotas) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(`quotas:${classId}`, JSON.stringify(quotas));
  return getQuotas(db, classId);
}
