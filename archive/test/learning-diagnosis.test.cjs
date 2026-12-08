const test = require('node:test');
const assert = require('node:assert/strict');
const {diagnose,fingerprint} = require('../src/vendor/learning-diagnosis.cjs');
const units = {e:'方程',g:'几何'};
const goals = {relation:{unit:'e',name:'列式',criterion:'使用全部等量条件'},check:{unit:'e',name:'检验',criterion:'代回',prerequisites:['relation']},parallel:{unit:'g',name:'判定',criterion:'写出角关系'}};
const report = (evidence,scope='') => diagnose({goals,units,evidence,scope,patterns:{conditions:'完整使用条件'}});
const q = (task='a',item='a',extra={}) => ({task,item,index:0,goal:'relation',condition:'independent',verdict:'gap',...extra});
const goal = (rows,id='relation') => report(rows).goalRows.find(g=>g.id===id);

test('empty, absent goal, and invalid rows do not count as difficulty', () => {
  assert.equal(goal([q('x','x',{goal:'other'}),q('x','x',{index:-1})]).state,'unobserved');
  assert.deepEqual(report([]).coveredUnits,[]);
});
test('unknown conditions and insufficient evidence are separated from independent gaps', () => {
  assert.equal(goal([q('a','a',{condition:'unknown'})]).state,'insufficient');
  assert.equal(goal([q('a','a',{verdict:'insufficient'})]).bad,0);
});
test('support does not count as independence, and one gap is not recurring', () => {
  const helped=q('b','b',{condition:'supported',verdict:'met'});
  assert.equal(goal([helped]).state,'supported');
  assert.equal(goal([q(),helped]).state,'one_gap');
  assert.equal(goal([q(),helped]).good,0);
});
test('identical questions, duplicate annotations and same-paper evidence do not inflate counts', () => {
  assert.equal(fingerprint(['tag','２ x = 20']),fingerprint(['new','2x=20']));
  assert.equal(goal([q(),q('b','a'),q('a','c',{index:0})]).bad,1);
  assert.equal(goal([q(),q('a','b',{index:1})]).bad,1);
  assert.equal(goal([q(),q('a','b',{index:1}),q('b','a')]).bad,2);
});
test('recurrence ranks before verification; prerequisite impact breaks ties', () => {
  const gap = [q(),q('b','b'),q('c','c',{goal:'parallel'})];
  assert.equal(report(gap).goalRows[0].id,'relation');
  assert.equal(goal(gap).priority,'focus');
  assert.equal(report([gap[2],gap[0]]).goalRows[0].id,'relation');
  assert.match(goal(gap).checkpoint,/无提示题.*使用全部等量条件/);
});
test('conflicting independent records are retained and suggest checking', () => {
  const r=goal([q(),q('b','b'),q('c','c',{verdict:'met'})]);
  assert.equal(r.state,'mixed'); assert.equal(r.priority,'verify'); assert.equal(r.rows.length,3);
});
test('only dated new independent tasks after the last gap establish recheck', () => {
  const old=q('a','a',{at:'2026-01-01'});
  const one=q('b','b',{verdict:'met',at:'2026-01-02',fresh:true});
  const two=q('c','c',{verdict:'met',at:'2026-01-03',fresh:true});
  assert.equal(goal([old,one,two]).state,'recheck_met');
  assert.equal(goal([old,one,{...two,fresh:false}]).state,'mixed');
  assert.equal(goal([old,one,{...two,item:'a'}]).later,1);
  assert.equal(goal([old,one,two,q('d','d',{at:'2026-01-04'})]).state,'mixed');
  assert.equal(goal([{...old,at:''},one,two]).state,'mixed');
});
test('cross-unit requires same explicit observation in separate papers and items', () => {
  const a=q('a','a',{pattern:'conditions'}),b=q('b','b',{goal:'parallel',pattern:'conditions'}),c=q('c','c',{goal:'parallel',pattern:'conditions',verdict:'met'});
  const r=report([a,b,c]); assert.deepEqual(r.coveredUnits,['e','g']);
  assert.equal(r.cross[0].occasions,2); assert.equal(r.cross[0].met.length,1);
  for (const variant of [{pattern:''},{item:'a'},{task:'a'},{condition:'supported'},{verdict:'insufficient'}]) assert.equal(report([a,{...b,...variant}]).cross.length,0);
  assert.equal(report([a,b,c],'e').cross.length,0);
  assert.ok(report([a,b,c],'e').goalRows.every(g=>g.unit==='e'));
});
