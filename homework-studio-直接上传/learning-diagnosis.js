/* Pure, offline evidence aggregation. No inference from grades or free-form remarks. */
(function (root) {
  'use strict';
  const version = '0.1';
  const verdicts = ['met', 'gap', 'insufficient'];
  const conditions = ['independent', 'supported', 'unknown'];
  const fingerprint = ([, text, photo]) => JSON.stringify([(text || '').normalize('NFKC').replace(/\s+/g, '').trim(), photo || '']);
  const time = row => row.at ? Date.parse(row.at) : NaN;
  const adverse = row => row.verdict === 'gap' || (row.condition === 'supported' && row.verdict === 'met');
  // Use at most one observation per paper AND per identical question. Matching avoids
  // undercounting when one paper has both an old repeated question and a fresh one.
  function occasions(rows) {
    const papers = new Map();
    for (const row of rows) {
      if (!papers.has(row.task)) papers.set(row.task, new Set());
      papers.get(row.task).add(row.item);
    }
    const pairs = new Map();
    function match(task, seen) {
      for (const item of papers.get(task)) {
        if (seen.has(item)) continue;
        seen.add(item);
        if (!pairs.has(item) || match(pairs.get(item), seen)) {
          pairs.set(item, task);
          return true;
        }
      }
      return false;
    }
    for (const task of papers.keys()) match(task, new Set());
    return pairs.size;
  }
  function stateFor(rows) {
    const successes = rows.filter(r => r.condition === 'independent' && r.verdict === 'met');
    const gaps = rows.filter(r => r.condition === 'independent' && r.verdict === 'gap');
    const support = rows.filter(r => r.condition === 'supported' && r.verdict === 'met');
    const relevant = rows.filter(adverse);
    const lastAdverse = relevant.length && relevant.every(r => Number.isFinite(time(r))) ? Math.max(...relevant.map(time)) : NaN;
    const later = Number.isFinite(lastAdverse) ? occasions(successes.filter(r => r.fresh === true && time(r) > lastAdverse && !rows.some(old => old.item === r.item && old.task !== r.task && (!Number.isFinite(time(old)) || time(old) <= lastAdverse)))) : 0;
    const good = occasions(successes), bad = occasions(gaps), helped = occasions(support);
    const state = !rows.length ? 'unobserved' : later >= 2 ? 'recheck_met' : good && relevant.length ? 'mixed' : bad >= 2 ? 'recurring' : bad ? 'one_gap' : helped ? 'supported' : good >= 2 ? 'independent' : good ? 'one_success' : 'insufficient';
    return {state, good, bad, helped, later};
  }
  function recommendation(goal, state, downstream) {
    const {name, criterion} = goal;
    const checkpoint = `在两份不同作业中各选一道未见过的无提示题，分别记录是否做到：${criterion}`;
    switch (state) {
      case 'recurring': return {priority:'focus', action:'定向补练', direction:`集中练习「${name}」，先对照原答中的困难提供支持，再撤掉支持。`, checkpoint};
      case 'mixed': return {priority:'verify', action:'对照复查', direction:`对照「${name}」做到了和没做到的题，换情境复查，不把它当作固定困难。`, checkpoint};
      case 'one_gap': case 'supported': return {priority:'verify', action:'先查独立表现', direction:`「${name}」目前有困难或支持下成功的记录，先用无提示变式确认。`, checkpoint};
      case 'insufficient': return {priority:'verify', action:'补充证据', direction:`「${name}」已有记录但不能判断独立表现。挑一道能看到关键过程的题。`, checkpoint};
      case 'unobserved': return {priority:'uncovered', action:'待观察', direction:`若下一阶段要用到「${name}」${downstream?`（关联 ${downstream} 个后续目标）`:''}，先安排短诊断，不视为缺陷。`, checkpoint};
      default: return {priority:'monitor', action:'后续抽查', direction:`「${name}」已有可用的独立完成证据，暂不重复补练。`, checkpoint};
    }
  }
  function diagnose({goals, units, evidence, scope = '', patterns = {}}) {
    const unitIds = scope ? (Object.hasOwn(units, scope) ? [scope] : []) : Object.keys(units);
    const unitSet = new Set(unitIds);
    const byGoal = new Map(Object.keys(goals).map(id => [id, []]));
    const seen = new Set();
    for (const row of evidence) {
      if (!row || !byGoal.has(row.goal) || !unitSet.has(goals[row.goal].unit) || !row.task || !row.item || !Number.isInteger(row.index) || row.index < 0 || !verdicts.includes(row.verdict) || !conditions.includes(row.condition)) continue;
      const ref = JSON.stringify([row.goal, row.task, row.index]);
      if (seen.has(ref)) continue;
      seen.add(ref);
      byGoal.get(row.goal).push(row);
    }
    const priority = ['focus','verify','uncovered','monitor'];
    const goalRows = [...byGoal].filter(([id]) => unitSet.has(goals[id].unit)).map(([id, rows]) => {
      const goal = goals[id], facts = stateFor(rows);
      const downstream = Object.values(goals).filter(g => g.prerequisites?.includes(id)).length;
      return {id, unit:goal.unit, name:goal.name, ...facts, downstream, rows, ...recommendation(goal, facts.state, downstream)};
    }).sort((a,b) => priority.indexOf(a.priority)-priority.indexOf(b.priority) || b.bad-a.bad || b.downstream-a.downstream);
    const cross = scope ? [] : Object.entries(patterns).flatMap(([id, name]) => {
      const candidates = goalRows.flatMap(g => g.rows.filter(r => r.pattern === id && r.condition === 'independent' && r.verdict !== 'insufficient').map(r => ({...r, unit:g.unit})));
      const gaps = candidates.filter(r => r.verdict === 'gap');
      const met = candidates.filter(r => r.verdict === 'met');
      const distinct = [...new Set(gaps.map(r => r.unit))];
      // One item copied into multiple papers or tagged with two goals is not cross-unit evidence.
      const repeated = gaps.some(a => gaps.some(b => a.unit !== b.unit && a.task !== b.task && a.item !== b.item));
      return repeated ? [{id,name,units:distinct,occasions:occasions(gaps),gaps,met,action:'在相关单元中分别用无提示新题复查同一作答要求；有成功记录时做正反对照，不推断共同错因。'}] : [];
    });
    return {version, unitIds, goalRows, cross, coveredUnits:unitIds.filter(unit => goalRows.some(g => g.unit === unit && g.rows.length))};
  }
  const api = {version, verdicts, conditions, fingerprint, diagnose};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LearningDiagnosis = api;
})(globalThis);
