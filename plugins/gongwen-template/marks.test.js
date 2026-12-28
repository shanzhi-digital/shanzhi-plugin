// 识别给每一行留下的三种记号：清掉的理由 gone、附件条目 listed、正文区里成组的栏目 column。只作记号，不改归类。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {change} from './lib/edit.js';
import {columnGroups} from './lib/columns.js';
import {pick} from './lib/review.js';
const para=(t,align='left',size=16,indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', body=para(long,'left',16,640), blank='<w:p/>';
const title=para('关于开展示例工作的通知','center',22), to=para('各示例单位：'), closing=blank+para('示例市教育局','right')+para('2026年11月8日','right');
const cells=rows=>'<w:tbl>'+rows.map(row=>'<w:tr>'+row.map(c=>'<w:tc>'+[c].flat().map(x=>para(x)).join('')+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const read=(...rows)=>parseDocx(fixture(rows.join(''))), at=(q,t)=>q.blocks.find(b=>b.text===t);

test('every line that is cleared says why',()=>{
  const q=read(para('关于开展示例工作','center',22),para('有关事项的通知','center',22),blank,to,body,body,closing,para('（此页无正文）'),
    cells([['抄送：示例市财政局，',],['示例市教育局办公室','2026年11月9日印发']]));
  assert.equal(at(q,'有关事项的通知').gone,'joined');
  assert.equal(at(q,'（此页无正文）').gone,'filler');
  assert.equal(at(q,'示例市教育局办公室').gone,'joined');
  // 折到下一行的抄送机关、副标题，自己打出来的横线，写给人看的盖章说明。
  const more=read('<w:p><w:r><w:t>'+'—'.repeat(30)+'</w:t></w:r></w:p>',title,para('——在示例工作大会','center'),para('第二次会议上的讲话','center'),blank,to,body,body,closing,para('〔此处加盖红色印章〕'),
    para('抄送：市委各部门，'),para('市人大常委会办公室，市政协办公室。'),para('示例市教育局办公室　　　　　　2026年11月9日印发'));
  for(const [t,why] of [['第二次会议上的讲话','joined'],['市人大常委会办公室，市政协办公室。','joined'],['〔此处加盖红色印章〕','filler']]) assert.equal(at(more,t).gone,why,t);
  // 主送写了两行的，后一行并进前一行。
  const sent=read(title,blank,para('各县（区）人民政府，'),para('市政府各部门，有关单位：'),body,body,closing);
  assert.equal(at(sent,'市政府各部门，有关单位：').gone,'joined');
  // 用户指定标题有两行的，后一行并进前一行。
  const plain=read(para('示例第一行','center',22),para('示例第二行','center',22),blank,to,body,body,closing);
  const [one,two]=['示例第一行','示例第二行'].map(t=>at(plain,t).id);
  assert.equal(at(pick(plain,'title',[one,two]),'示例第二行').gone,'joined');
  // 留下的、要填的都不带理由。
  assert.ok(q.blocks.every(b=>b.disposition==='REMOVE'||!('gone' in b)));
  const old=read(title,blank,to,body,cells([['旧项目','旧数字'],['示例甲','12']]),body,closing,blank,para('附件'),para('示例旧表','center',22),body);
  assert.equal(at(old,'旧项目').gone,'body');
  assert.equal(at(old,'示例旧表').gone,'appendix');
});
test('a line the user clears is marked as theirs, and the mark goes when they take it back',()=>{
  const q=read(title,blank,to,body,body,closing,para('示例附注一行')), row=q.blocks.find(b=>b.text==='示例附注一行').id, of=p=>p.blocks.find(b=>b.id===row);
  const cleared=change(q,[{id:row,disposition:'REMOVE'}]);
  assert.equal(of(cleared).gone,'user');
  assert.ok(!('gone' in of(change(cleared,[{id:row,disposition:'FIELD',label:'示例附注'}]))));
  // 重新识别以后仍是用户清的。
  assert.equal(of(pick(cleared,'title',[q.blocks.find(b=>b.text==='关于开展示例工作的通知').id])).gone,'user');
});
test('签批栏里清掉的字没有理由，要列给用户',()=>{
  const q=read(title,blank,cells([['审批意见','示例旧意见']]));
  const b=at(q,'示例旧意见');
  assert.equal(b.disposition,'REMOVE');
  assert.ok(!('gone' in b));
});
test('attachments named at the end of the body are marked, line by line',()=>{
  for(const [head,...rest] of [['附件：1.示例工作方案','2.示例任务分工表'],['附：1.示例工作方案','2.示例任务分工表'],['附表：1.示例工作方案','2.示例任务分工表'],['附件：','1.示例工作方案','2.示例任务分工表'],['附件：示例市教育局2026年度拟录用机关工作','人员名单']]){
    const q=read(title,blank,to,body,body,...[head,...rest].map(t=>para(t,'left',16,640)),closing);
    for(const t of [head,...rest]) assert.equal(at(q,t).listed,true,head+' '+t);
    assert.ok(q.blocks.filter(b=>b.text===long||b.slots.length).every(b=>!b.listed));
  }
  // 「附：」下面是等着填的几栏，不是附件。
  const q=read(title,blank,to,body,body,para('附：'),para('1、示例单位地址：'),para('2、示例联系方式：'),closing);
  assert.ok(q.blocks.every(b=>!b.listed));
});
test('columns that sit together in the body are told apart from the writing around them',()=>{
  const r=(text,more={})=>({text,...more}), of=(...rows)=>columnGroups(rows.map(x=>typeof x==='string'?r(x):x)).map(x=>x||'-').join(' ');
  const h=t=>r(t,{heading:true});
  assert.equal(of('时　间：2026年4月20日','地　点：示例会议室','主持人：示例甲',h('一、示例议题'),long),'head head head - -');
  // 名单折到下一行的半行跟着上一栏。
  assert.equal(of('时间：上午9点','出席：示例甲　示例乙','示例丙　示例丁','列席：示例戊',long),'head head head head -');
  assert.equal(of('编写：示例甲','审稿：张某某、李某某、','王某某、赵某某、','孙某某','责任编辑：周某某',long),'head head head head head -');
  assert.equal(of('主持：示例甲','出席：张某某　　李某某','王某某　　赵　某','孙　某',r('议定事项',{gap:true}),long),'head head head head - -');
  assert.equal(of('公司地址：示例路1号','公司电话：010-00000000','示例说明',long),'- - - -');
  assert.equal(of(long,long,'联系人：示例甲','电话：010-00000000'),'- - tail tail');
  assert.equal(of(long,'公示时间：','联系电话：',long),'- mid mid -');
  // 制表位隔开的，名称要认得。
  assert.equal(of('时间\t上午9点','地点\t示例会议室',long),'head head -');
  assert.equal(of('示例\t上午9点','某甲\t示例会议室',long),'- - -');
  // 清单、编了号的一节里的、写成一整句的、只有这几行的、只有一行的，都不算。
  assert.equal(of(long,'中标结果如下：','中标人：示例公司','中标价：100元',long),'- - - - -');
  assert.equal(of(long,h('一、示例活动'),long,'牵头单位：示例局','责任单位：示例委',h('二、示例活动'),long),'- - - - - - -');
  assert.equal(of('示例措施：'+long,'示例目标：'+long,long),'- - -');
  assert.equal(of('项目名称：','依托单位：'),'- -');
  assert.equal(of('项目名称：',long),'- -');
  assert.equal(of('第一部分：示例概况','第二部分：示例说明',h('一、主要职能'),long),'- - - -');
});
test('the marks stay on this machine and change nothing in the template',()=>{
  const q=read(title,blank,to,para('时间：上午9点'),para('地点：示例会议室'),body,body,para('附件：1.示例工作方案'),para('2.示例任务分工表'),closing);
  assert.equal(at(q,'时间：上午9点').column,'head');
  const plain={...q,blocks:q.blocks.map(({gone,listed,column,...b})=>b)}, [a,b]=[q,plain].map(x=>compileTemplate(x));
  assert.equal(a.cleanHash,b.cleanHash);
  assert.deepEqual([a.manifest,a.bindings,a.prototypes],[b.manifest,b.bindings,b.prototypes]);
  assert.doesNotMatch(JSON.stringify([a.manifest,a.bindings,a.prototypes]),/"(?:gone|listed|column)":(?:"(?:joined|head|tail|mid|body|appendix|contents|filler|line|user)"|true)/);
});
