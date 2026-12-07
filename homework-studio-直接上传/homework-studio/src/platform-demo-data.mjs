import { reviewDemoGrade } from './platform-review-demo.mjs';

const equation = 'eq-all-quantities';
const explain = 'eq-explain-quantities';
const papers = [
  {actor:1, students:[3,4], title:'一元一次方程·课堂基础练习（虚构）', contexts:['打印资料','租用球拍','寄送包裹','制作相册','租借自行车','参加手工活动','清洗照片','租借储物柜']},
  {actor:1, students:[3,4], title:'一元一次方程·数量关系复查（虚构）', contexts:['租用场地','购买纪念卡','装订图册','寄送书籍','制作徽章','租用帐篷','打印海报','参加科学活动']},
  {actor:1, students:[3,4], title:'一元一次方程·待完成巩固卷（虚构）', contexts:['租用投影仪','刻印书签','购买展览材料','寄送样品','定制贴纸','租用工具','印制地图','参加陶艺活动']},
  {actor:2, students:[5], title:'一元一次方程·情境应用练习（虚构）', contexts:['体验攀岩','刻印奖牌','制作班刊','寄送贺卡','定制号码牌','租用乐器','印制邀请函','参加绘画活动']},
].map((paper, index) => ({...paper, key:`full-demo-v1-${index + 1}`, items:paper.contexts.map((context, position) => {
  const fixed = 5 + 3 * index + position;
  const rate = 2 + (index + position) % 6;
  const total = fixed + rate * (position + 3);
  const needsExplanation = position >= 5;
  const unit = ['份','次','件','份','次','次','份','次'][position];
  const expression = `${fixed}+${rate}x=${total}`;
  const prompt = `${context}有固定费用 ${fixed} 元，另按每${unit} ${rate} 元收费，共付 ${total} 元。设数量为 x（${unit}），请列方程。${needsExplanation ? '说明各项分别表示什么。' : ''}`;
  return {prompt, hint:'', goal:needsExplanation ? explain : equation,
    correct:needsExplanation ? `${expression}。${fixed}元是固定费用，${rate}x元是按数量计的费用，${total}元是总费用。` : expression,
    wrong:`${rate}x=${total}`, fixed, rate, total};
})}));

const masteryPapers = ['社团活动','校园市集'].map((setting, index) => ({actor:1, students:[3],
  title:`掌握评价演示·${setting}（虚构）`, key:`mastery-demo-v1-${index}`, items:Array.from({length:8},(_,i)=>{
    const fixed=12+index*6+i, rate=3+i, x=4+index, total=fixed+rate*x;
    const family = i===6 ? '优惠门槛与固定费' : i===7 ? '两种计费方案比较' : '';
    const prompt = i===6 ? `${setting}按每份 ${rate+2} 元收费，至少 4 份时每份减 2 元，另付 ${fixed} 元固定费。已知买了至少 4 份，共付 ${total} 元。设买了 x 份，列方程。`
      : i===7 ? `${setting}方案甲收固定费 ${fixed} 元、每份 ${rate} 元，方案乙不收固定费、每份 ${rate+3} 元。设买 x 份时两方案费用相同，列方程。`
      : i>=3 ? `${setting}总预算 ${total+7} 元，另留 7 元备用。物料有固定费用 ${fixed} 元，其余每份 ${rate} 元。设买 x 份，恰好用完物料预算，列方程。（第 ${i+1} 小题）`
      : `${setting}物料收固定费用 ${fixed} 元，每份 ${rate} 元，总计 ${total} 元。设买 x 份，列方程。（第 ${i+1} 小题）`;
    const correct = i===7 ? `${fixed}+${rate}x=${rate+3}x` : `${fixed}+${rate}x=${total}`;
    return {prompt,hint:'',goal:equation,difficulty:i<3?'easy':i<6?'medium':'hard',family,correct,
      wrong:i===6 ? `${fixed}+${rate+2}x=${total}` : '',
      mockObservation:i===6 ? '题目已满足优惠门槛，原答仍使用未优惠的单价。' : '原答按题目给出的条件完整列出了等量关系。'};
  }),
}));
const byPrompt = new Map([...papers,...masteryPapers].flatMap(paper => paper.items.map(item => [item.prompt,item])));
const normalize = answer => answer.normalize('NFKC').toLowerCase().replace(/\s+/g,'');
export function demoGrade(prompt, answer) {
  const item = byPrompt.get(prompt);
  if (!item) return reviewDemoGrade(prompt,answer);
  const {correct,wrong,fixed,rate,total,goal} = item;
  const value = normalize(answer);
  if (item.difficulty) {
    if (value===normalize(correct)) return {result:'met',observation:'原答按题目给出的条件完整列出了等量关系。'};
    if (wrong && value===wrong) return {result:'gap',observation:item.mockObservation};
    return null;
  }
  if (value === normalize(correct) || (goal === equation && [`${rate}x+${fixed}=${total}`,`${total}=${fixed}+${rate}x`,`${total}-${rate}x=${fixed}`].includes(value))) {
    return {result:'met',observation:goal === explain ? '原答区分了固定费用、按量费用和总费用，并用方程表达了三者的关系。' : '原答把固定费用和按量费用相加，等于总费用。'};
  }
  if (value === wrong) return {result:'gap',observation:`${rate}x 只表示按量费用，原答漏掉了 ${fixed} 元固定费用，应列 ${fixed}+${rate}x=${total}。${goal === explain ? '还需说明各项表示的费用。' : ''}`};
  if (goal === explain && value === `${fixed}+${rate}x=${total}`) return {result:'gap',observation:'方程正确，但没有说明固定费用、按量费用和总费用各对应哪一项。'};
  return null;
}

export function seedFullDemo(app) {
  app.demoSeed();
  app.platform.seed({includeStarter:false});
  return app.platform.seedDemoPapers(papers.map(({actor,students,title,key,items}, index) => ({actor, students, title, key, items,
    submissions: index === 2 ? [] : students.flatMap(student => {
      const missed = index === 0 && student === 3 ? [0,2,5,7] : index === 1 && student === 3 ? [1,6] : student === 4 ? [5] : [0,6];
      const answers = items.map((item, i) => missed.includes(i) ? (i === 7 ? '' : i >= 6 ? item.correct.split('。')[0] : item.wrong) : item.correct);
      return [{student,round:1,answers}, ...(index === 0 && student === 3 ? [{student,round:2,answers:items.map((item,i) => i === 5 ? item.wrong : item.correct)}] : [])];
    }),
  })));
}

export function seedMasteryDemo(app) {
  return app.platform.seedDemoPapers(masteryPapers.map(paper=>({...paper,submissions:[{student:3,round:1,
    answers:paper.items.map((item,index)=>index===6 ? item.wrong : item.correct)}]})));
}
