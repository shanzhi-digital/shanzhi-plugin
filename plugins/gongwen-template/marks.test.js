// 识别给每一行留下的三种记号：清掉的理由 gone、附件条目 listed、正文区里成组的栏目 column。只作记号，不改归类。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {change} from './lib/edit.js';
import {columnGroups} from './lib/columns.js';
import {hints,openDoubts,pick} from './lib/review.js';
import {renderDocument,schema} from './lib/ooxml-renderer.js';
import {parseXml,textOf} from './lib/xml.js';
import {readZip} from './lib/zip.js';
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
test('the marks stay on this machine; the template only takes its styles from other lines',()=>{
  const q=read(title,blank,to,para('时间：上午9点'),para('地点：示例会议室'),body,body,para('附件：1.示例工作方案'),para('2.示例任务分工表'),closing);
  assert.equal(at(q,'时间：上午9点').column,'head');
  const plain={...q,blocks:q.blocks.map(({gone,listed,column,...b})=>b)}, [a,b]=[q,plain].map(x=>compileTemplate(x));
  assert.deepEqual([a.manifest.fields,a.bindings],[b.manifest.fields,b.bindings]);
  assert.doesNotMatch(JSON.stringify([a.manifest,a.bindings,a.prototypes]),/"(?:gone|listed|column)":(?:"(?:joined|head|tail|mid|body|appendix|contents|filler|line|user)"|true)/);
});
const right=t=>para(t,'right'), flowOf=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text), labelsOf=(q,t)=>at(q,t).slots.map(s=>s.label+(s.required?'*':'')).join('/');
const minutes=['时　间：2026年4月20日','地　点：示例会议室','主　持：王小明','出　席：王小明　　李小红　　张小军','赵小刚　　周小芳','　孙小文'], record=()=>read(title,blank,...minutes.map(t=>para(t)),blank,para('议定事项','center'),body,body,closing);
const written=(q,fields)=>{const made=compileTemplate(q);return textOf(parseXml(readZip(renderDocument({...made,fields:Object.fromEntries(schema(made.manifest).map(s=>[s.key,fields[s.label]??'示例内容'])),bodyMarkdown:'新写的正文。'}).docx).get('word/document.xml').toString()));};
test('columns at the head of the body are filled each time, and keep their names',()=>{
  const q=record();
  assert.deepEqual(flowOf(q),['议定事项',long,long]);
  assert.deepEqual(minutes.slice(0,4).map(t=>labelsOf(q,t)),['时间*','地点*','主持*','出席*']);
  // 名单折下来的几行跟着「出席」一起换，那一栏可以填几行。
  assert.deepEqual(minutes.slice(4).map(t=>[at(q,t).disposition,at(q,t).gone]),[['REMOVE','joined'],['REMOVE','joined']]);
  assert.equal(at(q,minutes[3]).slots[0].kind,'multi');
  assert.ok(q.blocks.flatMap(b=>b.slots).filter(s=>['时间','地点'].includes(s.label)).every(s=>s.policy==='user_only'));
  // 栏目下面居中的小标题不问是不是标题。
  assert.deepEqual(openDoubts(q),[]);
  const out=written(q,{时间:'2026年12月1日',地点:'三楼会议室'});
  assert.match(out,/时　间：2026年12月1日.*地　点：三楼会议室.*主　持：.*出　席：.*新写的正文/);
  assert.doesNotMatch(out,/王小明|李小红|赵小刚|孙小文|4月20日/);
});
test('blank columns above the body stay for people to write on, and the ones below it are filled too',()=>{
  const empty=read(title,blank,...['时　间：','地　点：','记 录 人：'].map(t=>para(t)),body,body,closing);
  assert.deepEqual(['时　间：','地　点：','记 录 人：'].map(t=>at(empty,t).disposition),['KEEP','KEEP','KEEP']);
  assert.match(written(empty,{}),/时　间：地　点：记 录 人：新写的正文/);
  const lined=read(title,blank,para('申请人：__________'),para('所在部门：__________'),body,body,closing);
  assert.deepEqual(['申请人：__________','所在部门：__________'].map(t=>labelsOf(lined,t)),['申请人','所在部门']);
  // 公示后面跟着的几栏。
  const tail=read(para('关于示例项目的公示','center',22),blank,body,body,para('建设单位：示例公司','left',16,640),para('项目名称：示例项目','left',16,640),closing);
  assert.deepEqual([flowOf(tail).at(-1),labelsOf(tail,'建设单位：示例公司'),labelsOf(tail,'项目名称：示例项目')],[long,'建设单位*','项目名称*']);
});
test('the user decides whether the columns belong to the body, and confirming it changes nothing',()=>{
  const q=record(), choose=(p,item,ids)=>({...p,...pick(p,item,ids)}), state=p=>p.blocks.map(b=>[b.disposition,b.column,b.slots.map(s=>s.label+s.required).join()].join()).join('|');
  const sure=choose(q,'body_start',[at(q,'议定事项').id]);
  assert.equal(state(sure),state(q));
  // 改别的项，移出去的栏目照旧。
  assert.equal(state(choose(sure,'title',[at(q,'关于开展示例工作的通知').id])),state(q));
  const back=choose(q,'body_start',[at(q,minutes[0]).id]);
  assert.deepEqual(flowOf(back).slice(0,2),minutes.slice(0,2));
});
test('columns stay in the body when one of them has a name nobody knows',()=>{
  const lines=['示例的背景和原因：旧的一段话','项目名称：示例项目','负责人：王小明'], q=read(title,blank,...lines.map(t=>para(t)),body,body,closing);
  assert.deepEqual(flowOf(q).slice(0,3),lines);
  // 不加问，只提醒；提醒里说清怎么改成每次单独填。
  assert.ok(!openDoubts(q).some(d=>['body_start','other_text'].includes(d.item)));
  assert.match(hints(q).map(h=>h.reason).join(),/「示例的背景和原因」「项目名称」「负责人」会跟着正文一起重写.*请把正文开头改到它们下面一段/);
  // 照提醒做，认得出的几栏就单独填，认不出的列出来由用户定。
  const own={...q,...pick(q,'body_start',[q.blocks.find(b=>b.text===long).id])};
  assert.deepEqual([flowOf(own)[0],labelsOf(own,lines[1]),labelsOf(own,lines[2]),at(own,lines[0]).disposition],[long,'项目名称*','负责人*','REVIEW']);
  // 名单折下来的一行也跟着上一栏，不会单独剩下。
  const roll=read(title,blank,...['示例的背景和原因：旧的一段话','主持：王小明','出席：王小明　　李小红','赵小刚　　周小芳'].map(t=>para(t)),body,body,closing), below={...roll,...pick(roll,'body_start',[roll.blocks.find(b=>b.text===long).id])};
  assert.deepEqual([at(below,'赵小刚　　周小芳').disposition,at(below,'赵小刚　　周小芳').gone,at(below,'出席：王小明　　李小红').slots[0].kind],['REMOVE','joined','multi']);
});
test('whom it is written to and a finding of fact are not columns',()=>{
  const q=read(title,blank,...['时　间：2026年4月20日','地　点：示例会议室'].map(t=>para(t)),para('各示例单位：'),body,body,closing);
  assert.equal(at(q,'各示例单位：').column,undefined);
  const facts='认定的事实：经调查，当事人在示例市场经营期间存在上述行为，事实清楚，证据充分。', p=read(title,blank,...['当事人：示例公司','住所：示例路1号'].map(t=>para(t)),para(facts),body,body,closing);
  assert.deepEqual([flowOf(p)[0],labelsOf(p,'当事人：示例公司'),labelsOf(p,'住所：示例路1号')],[facts,'当事人*','住所*']);
});
test('no other reading starts the body from a column that was moved out',()=>{
  const names=['时　　　间：','地　　　点：','主　持　人：','出 席 人：','缺　席　人：','列 席 人：','记　录　人：'], q=read(title,para('（2026年第1次会议）','center'),...names.map(t=>para(t)),para('纪要内容','center'),para('一、第一项议题'),body,para('二、第二项议题'),body);
  assert.equal(at(q,names[0]).column,'head');
  assert.ok(![...openDoubts(q),...hints(q)].some(d=>d.item==='body_start'&&/(?:地|时) *点?:?/.test(d.reason)),JSON.stringify(hints(q)));
});
test('a line of several blank columns stays whole for people to write on',()=>{
  const line='姓名：　　　，性别：　　　，职务：', q=read(title,blank,to,...[line,'身份证号：','联系电话：'].map(t=>para(t)),body,body,closing);
  assert.equal(flowOf(q)[0],long);
  assert.match(written(q,{}),/姓名：.*性别：.*职务：.*身份证号：.*联系电话：.*新写的正文/);
});
test('columns in the middle of the body are only mentioned',()=>{
  const q=read(title,blank,to,body,para('讲座时间：2026年4月20日'),para('讲座地点：示例会议室'),body,closing);
  assert.equal(at(q,'讲座时间：2026年4月20日').disposition,'FLOW');
  assert.match(hints(q).map(h=>h.reason).join(),/「讲座时间」「讲座地点」会跟着正文一起重写/);
});
test('a contact line that names whose it is becomes one plain field',()=>{
  const lines=['大会提案工作组联系人：王小明','示例支部联系电话：0000-1234567','示例党委联系电话：0000-7654321'], q=read(title,blank,to,body,body,...lines.map(t=>para(t,'left',16,640)),closing);
  assert.deepEqual(lines.map(t=>labelsOf(q,t)),['联系信息*','联系信息2*','联系信息3*']);
  assert.ok(lines.every(t=>at(q,t).slots[0].policy==='user_only'));
  const made=compileTemplate(q);
  assert.doesNotMatch(readZip(made.cleanDocx).get('word/document.xml').toString()+JSON.stringify(made.manifest)+JSON.stringify(made.bindings),/提案|支部|党委|王小明|1234567/);
  assert.match(written(q,{联系信息2:'新支部联系电话：1111'}),/新支部联系电话：1111/);
});
test('short lines left over are listed one by one when asked about',()=>{
  const q=read(title,blank,to,body,body,closing,para('示例附言一'),para('示例附言二'),para(long+'另外还有一段说明。'),para('示例附言三')), d=openDoubts(q).find(x=>x.item==='other_text');
  if (d) for(const t of ['示例附言一','示例附言二','示例附言三']) assert.match(d.reason,new RegExp(t));
  else assert.fail('没有问');
});
test('the lines under a title are filled as one, and none of the old words stay',()=>{
  const lines=['——2026年1月5日在示例市第一届','人民代表大会第一次会议上','示例市市长　王小明'], q=read(title,...lines.map(t=>para(t,'center')),blank,to,body,body,closing);
  assert.deepEqual(lines.map(t=>[at(q,t).disposition,at(q,t).gone||'',labelsOf(q,t)]),[['FIELD','','题注'],['REMOVE','joined',''],['REMOVE','joined','']]);
  assert.equal(at(q,lines[0]).slots[0].kind,'multi');
  const out=written(q,{题注:'——在示例大会上\n示例县县长　李小红'});
  assert.match(out,/——在示例大会上示例县县长　李小红/); assert.doesNotMatch(out,/王小明|第一届|人民代表/);
  // 只有一行的还叫副标题。标题下面写着单位和日期、文末又没有的，仍是落款和日期。
  assert.equal(labelsOf(read(title,para(lines[0],'center'),blank,to,body,body,closing),lines[0]),'副标题');
  const plan=read(para('示例市林业发展规划','center',22),para('（征求意见稿）','center'),para('示例市林业局','center'),para('2026年11月','center'),blank,body,body);
  assert.deepEqual(['（征求意见稿）','示例市林业局','2026年11月'].map(t=>labelsOf(plan,t)),['副标题','落款机关','成文日期']);
  // 文末另有落款的，单位和日期也并进题注。
  const both=read(title,para('（征求意见稿）','center'),para('10月10日','center'),blank,to,body,body,closing);
  assert.deepEqual([labelsOf(both,'（征求意见稿）'),at(both,'10月10日').gone],['题注','joined']);
});
test('a list or a line of columns under the title does not swallow what follows it',()=>{
  const list=['（示例目录）','教学类','课堂类','作业类','辅导类','答疑类'], q=read(title,...list.map(t=>para(t,'center')),blank,to,body,body,closing);
  assert.ok(q.blocks.every(b=>!b.slots.some(s=>s.label==='题注')));
  const from='来源：示例网站　　时间：2026-04-02', p=read(title,para(from,'center'),para('（试行）','center'),blank,to,body,body,closing);
  assert.notEqual(at(p,'（试行）').gone,'joined');
  const pack='包　号：　示例一', s=read(title,para('（正、副本）','center'),para(pack,'center'),blank,to,body,body,closing);
  assert.notEqual(at(s,pack).gone,'joined');
});
test('marks above the title have a place of their own',()=>{
  const mark=t=>labelsOf(read(para(t),title,blank,to,body,body,closing),t);
  for(const t of ['附件3','附件１','附件1-1','附2：','附件']) assert.equal(mark(t),'附件序号',t);
  for(const t of ['ABCD2026-00012','ABCD00-2026-0001','ABCD99L-2026-0001']) assert.equal(mark(t),'文件登记号',t);
  for(const t of ['A类','B 类','类　别 A','类别：C']) assert.equal(mark(t),'类别',t);
  for(const t of ['丙类','附近']) assert.notEqual(mark(t),'类别',t);
});
test('notes written on several lines are one note, and separate ones do not replace each other',()=>{
  const notes=['（示例信息依法向社会公示）','本文书一式三份，一份送达，一份归档，一份留存。'], q=read(title,blank,to,body,body,closing,...notes.map(t=>para(t)));
  assert.deepEqual(notes.map(t=>[at(q,t).disposition,at(q,t).gone||'',labelsOf(q,t)]),[['FIELD','','附注'],['REMOVE','joined','']]);
  assert.equal(at(q,notes[0]).slots[0].kind,'multi');
  assert.match(written(q,{附注:'第一条附注\n第二条附注'}),/第一条附注第二条附注/);
  const apart=read(title,blank,to,body,body,closing,para(notes[0]),para('联系电话：0000-1234567'),para('注：'+notes[1]));
  const own=apart.blocks.filter(b=>b.role==='note'&&b.disposition==='FIELD').flatMap(b=>b.slots.map(s=>s.label));
  assert.deepEqual(own,['附注','附注2']);
  assert.equal(new Set(apart.blocks.flatMap(b=>b.slots.map(s=>s.key))).size,apart.blocks.flatMap(b=>b.slots).length);
  assert.ok(apart.blocks.filter(b=>b.role==='note').flatMap(b=>b.slots).every(s=>!s.required));
});
test('empty places to sign or to write a contact in stay as they are',()=>{
  for(const t of ['会议现场联系人及电话：','出访人员签字处：','联系人及电话____________','项　目　名　称____________']) {
    const q=read(title,blank,to,body,body,closing,para(t));
    assert.match(at(q,t).disposition,/^(?:KEEP|FIELD)$/,t);
    assert.ok(written(q,{}).replace(/\s/g,'').includes(t.replace(/[\s_]/g,'')),t);
  }
  // 写着人名、写着一句话的不算。
  for(const t of ['专职王小明____________','请在此处填写有关情况____________']) assert.notEqual(at(read(title,blank,to,body,body,closing,para(t)),t).disposition,'KEEP',t);
});
