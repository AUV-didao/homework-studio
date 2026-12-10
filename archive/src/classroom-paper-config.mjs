export const paperLevels = ['easy','medium','hard'];
export const paperTypes = ['choice','fill','response'];
const record = (value, keys) => value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
const countOK = n => Number.isSafeInteger(n) && n>=0 && n<=60;

export function planPaper(basis, mode, config, minQuestions, fail) {
  const minimum = Math.max(basis.length,minQuestions);
  const invalid = () => fail(400,'请填写有效的题量和难度配额，且总题量须覆盖所选出题依据。');
  const slots = [];
  function add(count, difficulty, questionType) {
    if (!countOK(count)) invalid();
    for (let n=0;n<count;n++) slots.push({...(difficulty?{difficulty}:{}),...(questionType?{questionType}:{})});
  }
  if (config === undefined) {
    // Preserve the original API contract for clients that don't send a configuration.
    return Array.from({length:minimum},(_,i)=>({...basis[i % basis.length],variant:i+1}));
  }
  if (mode==='target' && record(config,['count','difficulties']) && record(config.difficulties,paperLevels)) {
    for (const level of paperLevels) add(config.difficulties[level],level,'response');
    if (slots.length!==config.count) invalid();
  } else if (mode==='assessment' && record(config,['types']) && record(config.types,paperTypes)) {
    for (const type of paperTypes) {
      if (!record(config.types[type],paperLevels)) invalid();
      for (const level of paperLevels) add(config.types[type][level],level,type);
    }
  } else if (['similar','reinforcement'].includes(mode) && record(config,['count'])) {
    add(config.count);
  } else invalid();
  if (slots.length<minimum || slots.length>60) fail(400,`所选范围需要至少 ${minimum} 题，每次最多生成 60 题。`);
  return slots.map((slot,i)=>({...basis[i % basis.length],variant:i+1,...slot}));
}

export function matchesPaperType(prompt, type) {
  if (!type) return true;
  const lines=prompt.normalize('NFKC').trim().split(/\r?\n/).map(line=>line.trim());
  const options=lines.map(line=>/^([A-D])[.、:)]\s*(.+)$/.exec(line)).filter(Boolean);
  const blank=lines.some(line=>/_{3,}/.test(line));
  if (type==='choice') return lines.length>=5 && options.map(o=>o[1]).join('')==='ABCD' &&
    new Set(options.map(o=>o[2].replace(/\s/g,''))).size===4 && lines.slice(-4).every((line,i)=>line===options[i][0]) &&
    lines.slice(0,-4).some(line=>line.trim());
  if (type==='fill') return blank && !options.length;
  return type==='response' && !blank && !options.length;
}
