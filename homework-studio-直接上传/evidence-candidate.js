/* Shared contract for model suggestions; no network or writes. */
(function (root) {
  'use strict';
  const fields = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
  const text = (v, max) => typeof v === 'string' && Boolean(v.trim()) && v.length <= max;
  function parseInput(value) {
    if (!fields(value,['requestId','goalId','goal','criterion','question','answer']) ||
        typeof value.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(value.requestId) ||
        typeof value.goalId !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value.goalId) ||
        !text(value.goal,120) || !text(value.criterion,600) || !text(value.question,3000) || !text(value.answer,3000)) {
      throw new Error('材料格式不符：须为一题、一目标的纯文字材料，不得添加人员等字段。');
    }
    return value;
  }
  function parseSuggestion(value, input) {
    if (!fields(value,['goalId','verdict','quote','reason','unknown']) || value.goalId !== input.goalId ||
        !['met','gap','insufficient'].includes(value.verdict) || !text(value.reason,85) ||
        !(value.unknown === null || text(value.unknown,65))) {
      throw new Error('候选格式不符，或学习目标与当前题目不一致。');
    }
    if (value.quote === null) {
      if (value.verdict !== 'insufficient' || value.unknown === null) throw new Error('无逐字引文时只能建议证据不足，并说清仍未知什么。');
    } else if (!text(value.quote,110) || !input.answer.includes(value.quote)) {
      throw new Error('候选引文不是原答中的连续逐字片段，不能采用。');
    }
    return value;
  }
  function parseResult(value, input) {
    if (!fields(value,['requestId','suggestion']) || value.requestId !== input.requestId) {
      throw new Error('这份候选不对应当前的一题一目标，请核对材料后重试。');
    }
    return parseSuggestion(value.suggestion,input);
  }
  const api = Object.freeze({parseInput,parseSuggestion,parseResult});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EvidenceCandidate = api;
})(globalThis);
