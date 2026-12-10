const day = 86_400_000;
const labels = {easy:'基础题', medium:'中等题', hard:'难题'};
const difficulties = Object.keys(labels);
export const masteryPromptKey = prompt => prompt.normalize('NFKC').replace(/\s/gu, '');

export function masteryMetadata(items, count) {
  if (!Array.isArray(items) || items.length !== count) return null;
  const normalized = items.map(row => {
    if (!row || !difficulties.includes(row.difficulty)) return null;
    const family = typeof row.family === 'string' ? row.family.normalize('NFKC').trim().replace(/\s+/gu,' ') : '';
    if (row.difficulty === 'hard' && (!family || family.length > 80)) return null;
    return {difficulty:row.difficulty, family:row.difficulty === 'hard' ? family : ''};
  });
  return normalized.includes(null) ? null : normalized;
}

function decay(score, from, to) {
  const floor = score >= 85 ? 85 : score >= 60 ? 60 : score >= 30 ? 30 : score;
  return Math.max(floor, score - Math.max(0, Math.floor((to-from)/(30*day))));
}
const multiplePapers = rows => new Set(rows.map(x=>x.assignment_id)).size >= 2;
const usable = row => row.original.trim() && ['met','gap'].includes(row.result);
const enough = rows => rows.length >= 4 && multiplePapers(rows);

export function evaluateMastery(rows, asOf = Date.now()) {
  const ordered = [...rows].sort((a,b)=>Date.parse(a.submitted_at)-Date.parse(b.submitted_at) || a.submission_id-b.submission_id || a.position-b.position);
  const usedKeys = new Set(), usedPrompts = new Set(), batches = new Map(), families = new Set();
  for (const row of ordered) {
    if (!difficulties.includes(row.difficulty) || (row.difficulty==='hard' && !row.family) || row.round !== 1 || !usable(row) ||
        (row.firstIssue != null && row.assignment_id !== row.firstIssue) || Date.parse(row.submitted_at)>asOf) continue;
    const prompt = masteryPromptKey(row.prompt);
    if (usedKeys.has(row.item_key) || usedPrompts.has(prompt)) continue;
    usedKeys.add(row.item_key); usedPrompts.add(prompt);
    if (!batches.has(row.assignment_id)) batches.set(row.assignment_id, {at:row.submitted_at, title:row.title, items:[]});
    batches.get(row.assignment_id).items.push({...row});
  }
  let settled = 0, previous = null;
  for (const batch of batches.values()) {
    const at = Date.parse(batch.at), start = decay(settled, previous ?? at, at);
    let total = start;
    batch.start = start;
    batch.decay = settled-start;
    const points = (row, nominal, cap) => {
      row.nominal = nominal;
      row.points = nominal > 0 ? Math.min(nominal, Math.max(0, cap-total)) : nominal;
      if (nominal > 0) total += row.points;
    };
    for (const difficulty of difficulties) {
      for (const row of batch.items.filter(x=>x.result==='met' && x.difficulty===difficulty)) {
        if (difficulty==='easy') points(row,20,60);
        if (difficulty==='medium') points(row,start<60 ? 30 : 5,start<60 ? 60 : 85);
        if (difficulty==='hard') {
          const known = families.has(row.family);
          points(row,start<85 ? 5 : known ? 1 : 5,start<85 ? 85 : 100);
          families.add(row.family);
        }
      }
    }
    for (const row of batch.items.filter(x=>x.result==='gap')) {
      points(row, row.difficulty==='easy' ? (start<60 ? -5 : -1) : row.difficulty==='medium' ? -3 : 0,100);
      total += row.points;
    }
    batch.floorAdjustment = Math.max(0,-total);
    batch.end = settled = Math.max(0,total);
    previous = at;
  }
  const audit = [...batches.values()], scored = audit.flatMap(b=>b.items);
  const score = previous===null ? null : decay(settled,previous,asOf);
  const cutoff = asOf-90*day;
  const recent = scored.filter(x=>Date.parse(x.submitted_at)>cutoff);
  const considered = recent.length ? recent : scored;
  const state = !scored.length ? '暂无法判断' : !recent.length ? '当前稳定性待复查' : enough(recent) ? '综合评价' : '初步判断';
  const stage = [], stability = [];
  for (const difficulty of difficulties) {
    const level = considered.filter(x=>x.difficulty===difficulty);
    if (!level.length) continue;
    const good = level.filter(x=>x.result==='met'), gaps = level.filter(x=>x.result==='gap');
    if (difficulty !== 'hard') {
      stage.push(!good.length ? `${labels[difficulty]}尚未见达到本标签要求` : gaps.length ? `${labels[difficulty]}能达到要求，但表现不一致` : multiplePapers(good) ? `${labels[difficulty]}在不同作业中均达到本标签要求` : `${labels[difficulty]}已见达到要求，尚待不同作业复查`);
    } else {
      const succeeded = [...new Set(good.map(x=>x.family))];
      stage.push(succeeded.length ? `难题中已做到的考法：${succeeded.join('、')}` : '已作答的难题尚未达到本标签要求');
      for (const family of new Set(gaps.map(x=>x.family))) {
        const misses = gaps.filter(x=>x.family===family);
        stability.push(multiplePapers(misses) ? `「${family}」在不同作业中均出现失误` : `「${family}」有失误，是否反复仍待复查`);
      }
    }
  }
  const sameError = new Map();
  for (const row of considered.filter(x=>x.result==='gap' && x.observation?.trim())) {
    const key = row.observation.trim();
    if (!sameError.has(key)) sameError.set(key,[]);
    sameError.get(key).push(row);
  }
  for (const [reason, items] of sameError) if (items.length > 1) {
    stability.push(`${multiplePapers(items) ? '不同作业反复出现' : '同一份作业多次出现'}：${reason}`);
  }
  const corrections = ordered.filter(x=>x.round>1 && x.result==='met' && usable(x) && Date.parse(x.submitted_at)<=asOf && Date.parse(x.submitted_at)>cutoff &&
    recent.some(y=>y.assignment_id===x.assignment_id && y.position===x.position && y.result==='gap'));
  if (corrections.length) stability.push('部分错题经订正能改正，不等同于在新题中做到。');
  return {state, score, settled, inactivityDeduction:score===null ? 0 : settled-score, batches:audit, corrections,
    stage:stage.length ? `${recent.length ? '' : '历史作答中，'}${stage.join('；')}。` : '尚无已标注难度、可判断的首次正式作答，暂不能评价该标签的掌握程度。',
    stability:stability.length ? stability : recent.length ? ['尚未看到跨作业重复的失误；未覆盖的考法仍待复查。'] : [],
    mock:[...scored,...corrections].some(x=>x.source==='mock')};
}
