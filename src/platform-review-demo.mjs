const equation='eq-all-quantities', explain='eq-explain-quantities';
const names=['林一诺','周子墨','陈思齐','许知远','叶书宁','方晨曦','沈予安','唐语桐','顾亦舟','何星禾','程念初','罗嘉树',
  '梁书羽','蒋可言','陆景然','苏以宁','宋文溪','谢明川','杜若诗','赵子衿','温雨辰','韩思源','夏安然','袁嘉禾'];
const compact = answer => answer.normalize('NFKC').toLowerCase().replace(/\s+/g,'');

function reviewPaper(follow) {
  const b=follow ? 10 : 0, f=follow ? 15 : 12, r=follow ? 5 : 4, total=f+6*r;
  const budget=follow ? 100 : 80, reserve=follow ? 20 : 16, fixed=follow ? 20 : 16, rate=follow ? 6 : 4;
  const available=budget-reserve;
  const settings=follow ? ['义卖招牌','班级纪念册','手工体验','展板租赁','校刊印刷'] : ['社团海报','活动入场券','制作风筝','储物柜租赁','装订图册'];
  const routine=(context,j)=>{
    const fee=5+b+j, unit=2+j, paid=fee+unit*(j+3);
    return {goal:equation,prompt:`${context}有固定费用 ${fee} 元，另按每份 ${unit} 元收费，共付 ${paid} 元。设数量为 x 份，列方程。`,
      correct:[`${fee}+${unit}x=${paid}`,`${unit}x+${fee}=${paid}`,`${paid}=${fee}+${unit}x`],
      errors:j===0?[{answer:`${unit}x=${paid}`,note:`原答漏掉了 ${fee} 元固定费用。`}]:[]};
  };
  const meanings=`${f} 表示固定费（元），${r}x 表示按份计的费用（元），${total} 表示总费用（元）。`;
  const items=[routine(settings[0],0),
    {goal:equation,prompt:`${follow?'图书角布置':'展台布置'}的预算是 ${budget} 元，其中 ${reserve} 元留作备用，不计入采购。采购另有 ${fixed} 元固定费，每件材料 ${rate} 元。设采购 x 件，恰好花完采购预算，列方程。`,
      correct:[`${fixed}+${rate}x=${available}`,`${rate}x+${fixed}=${budget}-${reserve}`,`${budget}-${reserve}=${fixed}+${rate}x`],
      errors:[{answer:`${fixed}+${rate}x=${budget}`,alternate:`${budget}=${rate}x+${fixed}`,note:`原答把含备用金的 ${budget} 元当成采购预算。该题能用来采购的是 ${budget}−${reserve}＝${available} 元。`},
        {answer:`${rate}x=${available}`,note:`原答扣除了备用金，但漏掉了采购的 ${fixed} 元固定费。`}]},
    routine(settings[1],1),routine(settings[2],2),
    {goal:explain,prompt:`${follow?'印制研学手册':'制作活动折页'}收固定费 ${f} 元，每份 ${r} 元，共付 ${total} 元。设印制 x 份，列方程并说明方程中各项表示的费用。`,
      correct:[`${f}+${r}x=${total}。${meanings}`,`${total}=${r}x+${f}。${meanings}`,`${r}x+${f}=${total}。${meanings}`],
      errors:[{answer:`${f}+${r}x=${total}`,alternate:`${total}=${r}x+${f}`,note:'方程列对了，但原答没有说明哪项是固定费、哪项随份数变化、哪项是总费用。'}]},
    routine(settings[3],3),
    {goal:equation,prompt:`水箱原有 ${6+b} 升水，每分钟放出 3 升，放水 x 分钟后还剩 ${3+b} 升。列方程。`,
      correct:[`${6+b}-3x=${3+b}`,`${3+b}=${6+b}-3x`,`3x=${6+b}-${3+b}`],errors:[],
      uncertain:[{answer:`${6+b}  3x  ${3+b}`,note:'原答写出了相关的量，但没有写运算符号和等号，无法确认它们之间的关系。'},
        {answer:'3x……等于剩下的？',note:'原答是一句未完成的尝试，无法确认学生最终列出的等量关系。'}]},
    routine(settings[4],4),
  ].map(item=>({hint:'',...item}));
  const chooseError=(error,i)=>i%2 && error.alternate ? error.alternate : error.answer;
  const submissions=names.slice(0,follow?23:22).map((_,i)=>({student:i,round:1,answers:items.map((item,j)=>{
    if (j===0 && i===18) return item.errors[0].answer;
    if (j===1 && (follow?i===4:i<12)) return chooseError(item.errors[0],i);
    if (j===1 && i===15) return item.errors[1].answer;
    if (j===4 && i>=4 && i<(follow?10:12)) return chooseError(item.errors[0],i);
    if (j===6 && i===19) return item.uncertain[0].answer;
    if (j===6 && i===20 && !follow) return item.uncertain[1].answer;
    if (j===7 && (i===21 || (!follow && i===20))) return '';
    return item.correct[(i+j)%item.correct.length];
  })}));
  return {actor:1,students:names.map((_,i)=>i),title:`讲评演示·${follow?'02 同类复练':'01 课堂首练'}（虚构）`,key:`review-demo-v1-${follow?'follow':'first'}`,items,submissions};
}

const papers=[reviewPaper(false),reviewPaper(true)];
const byPrompt=new Map(papers.flatMap(paper=>paper.items.map(item=>[item.prompt,item])));
export function reviewDemoGrade(prompt,answer) {
  const item=byPrompt.get(prompt);
  if (!item) return null;
  const value=compact(answer);
  if (item.correct.some(a=>compact(a)===value)) return {result:'met',observation:item.goal===explain?'原答列对了方程，也说明了各项表示的费用。':'原答列对了等量关系。'};
  for (const [result,known] of [['gap',item.errors],['insufficient',item.uncertain??[]]]) {
    const matched=known.find(entry=>[entry.answer,entry.alternate].some(a=>a && compact(a)===value));
    if (matched) return {result,observation:matched.note};
  }
  return null;
}

export function seedReviewDemo(app) {
  return app.platform.seedDemoPapers(papers,{name:'虚构讲评班',teacher:1,studentNames:names});
}
