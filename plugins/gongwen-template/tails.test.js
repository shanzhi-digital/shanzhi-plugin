// 正文里写的时间、正文后面另列的联系栏、落款前的括号行，各归各的；用户指定的位置要生效。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {answer,hints,openDoubts,pick} from './lib/review.js';
const para=(t,align='left',size=16,indent=0,extra='')=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+extra+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,640), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')], parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const at=(q,t)=>q.blocks.find(b=>b.text===t), key=(q,t)=>at(q,t).slots[0]?.key, field=(q,k)=>q.blocks.filter(b=>b.slots.some(s=>s.key===k)).map(b=>b.text), flow=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text);
const told=q=>[...openDoubts(q).flatMap(d=>d.items),...hints(q).map(h=>h.item)];
const blankDay='　　年　　月　　日';

test('a time written in the text never shares a field with the date of the document',()=>{
  for(const name of ['公示时间','公示日期','公告时间','报名时间','会议时间','截止日期','活动时间','开标时间','申报时间','申请时间','成立时间','培训日期']) for(const value of ['',blankDay,'2026年5月1日']){
    const line=name+'：'+value;
    // 写在正文中间、正文后面的几栏里、只有栏目的方案里，都一样。
    for(const q of [parse(title('关于开展示例工作的通知'),blank,body(long),body(line),body(more),closing),parse(title('关于示例工作情况的公示'),blank,body(long),body(line),body('联系人：王小明'),body('附件：示例清单'),closing),
      parse(title('关于示例工作情况的公示'),blank,body(long),body(line),blank,right('　　　　单位'),right('年　月　日')),parse(title('示例活动方案'),blank,body(long),body('地点：示例市示例楼'),body(line),body('参加人员：全体职工'),body(more))])
      assert.notEqual(key(q,line),'date',line);
    const first=parse(title('关于召开示例会议的通知'),blank,body(line),body('会议地点：示例市示例楼'),body(long),closing);
    assert.ok(!['date','subtitle','addressee'].includes(key(first,line)),line+' '+key(first,line));
  }
  // 写在落款下面的，仍是成文日期。
  for(const line of ['公告时间：2026年12月21日','公示日期：2026年12月21日','承诺日期：'+blankDay,'申请日期：','填表日期：'+blankDay])
    assert.deepEqual(field(parse(title('关于示例事项的公告'),blank,body(long),body(more),blank,right('示例市教育局'),right(line)),'date'),[line]);
  assert.deepEqual(field(parse(title('示例承诺书'),blank,body(long),body(more),blank,right('承诺人：'),right('承诺日期：'+blankDay)),'date'),['承诺日期：'+blankDay]);
});
test('the columns of a public notice stay in its text',()=>{
  const lines=['公示时间：','联系人：张某某','联系方式：0000-0000000','电子邮箱：','附件：示例学院教材选用清单'];
  const q=parse(title('关于示例教材选用情况的公示'),body(long),lines.map(body),right('示例学院'),right('年　月　日'));
  assert.deepEqual(flow(q),[long,...lines]); assert.deepEqual(field(q,'date'),['年　月　日']);
});
test('who explains the document and how to reach them is not its text, unless a heading says so',()=>{
  const who=['解读单位：示例市民政局','解 读 人：王小明','联系电话：0000-0000000'], start=[title('《示例条例》废止解读'),blank,body('一、废止背景'),body(long),body('二、工作衔接'),body(more)];
  assert.deepEqual(flow(parse(start,who.map(body))),['一、废止背景',long,'二、工作衔接',more]);
  assert.deepEqual(flow(parse(start,body('三、解读机关、解读人及联系方式'),who.map(body))).slice(-3),who);
});
test('where the person points is where it ends, whatever was confirmed before',()=>{
  const q=parse(title('示例市委员会'),title('2026年单位预算公开'),body('目录'),body('第一部分：单位概况'),body('第二部分：预算情况说明'),body('第一部分：示例市委员会概况'),body('一、主要职能'),body(long),body('二、机构设置'),body(more),body('第二部分：示例市委员会预算情况说明'),body(long),body('第三部分：预算报表'),body('（此部分附表格，详见附件）'),closing);
  const on=(p,item,...ts)=>{const r=pick(p,item,ts.map(t=>p.blocks.findLast(b=>b.text===t).id)); assert.ok(r&&!r.failed,item+ts); return {...p,...r};};
  let p=on(q,'body_start','第一部分：示例市委员会概况'); p=on(p,'doc_no');
  // 正文开头指定以后，它前面不会再有附件。
  const first=p.blocks.findIndex(b=>b.text==='第一部分：示例市委员会概况'); assert.ok(!p.blocks.slice(0,first).some(b=>b.old==='appendix'));
  for(let i=0,d;i<5&&(d=openDoubts(p)[0]);i++) p={...p,...answer(p,d.id,null)};
  p=on(p,'appendix','第二部分：示例市委员会预算情况说明'); p=on(p,'body_end','（此部分附表格，详见附件）');
  const end=p.blocks.findLastIndex(b=>b.disposition==='FLOW'||b.old==='body'); assert.equal(p.blocks[end].text,'（此部分附表格，详见附件）');
});
test('a remark in brackets above the signature belongs to the text, one below it is a note',()=>{
  const own='（项目编码：0000-000000-00-01-000000）';
  const q=parse(title('关于示例项目环境影响报告表的批复'),para('示例公司：'),body(long),body(more),body(own),closing,body('（此件公开发布）'));
  assert.equal(flow(q).at(-1),own); assert.deepEqual(field(q,'note'),['（此件公开发布）']);
  for(const other of ['（联系人：王小明，联系电话：0000-0000000）','（此页无正文）']) assert.ok(!flow(parse(title('关于开展示例工作的通知'),para('各有关单位：'),body(long),body(more),body(other),closing)).includes(other),other);
  assert.ok(!flow(parse(title('证明'),body(long),body('特此证明。'),body('（本证明留存原件，可于面试通过后提交）'),closing)).some(t=>t.startsWith('（')));
});
test('a signature written next to another column is still the signature',()=>{
  for(const line of ['承诺人签名：                 身份证号码：','承诺人签名：____________________    日期：____________________','申请人（签字）：          联系电话：']){
    const q=parse(title('考生承诺书'),blank,body(long),body(more),body(line),body(blankDay)); assert.deepEqual([at(q,line).role,at(q,line).disposition],['signer','KEEP'],line); assert.equal(flow(q).at(-1),more);
  }
});
test('an ellipsis line does not cut the text in two',()=>{
  const lines=['兹有我单位王小明等两位同志到贵校参加校园招聘工作，具体人员信息如下：','1.姓名：XXX　职务：XXX','2.姓名：XXX　职务：XXX','……','望予以接洽为盼！'];
  assert.deepEqual(flow(parse(title('用人单位招聘公函'),blank,para('示例大学：'),lines.map(body),right('单位名称（加盖公章）'),right('X年X月X日'))),lines);
});
test('blank columns between two parts of the text belong to it',()=>{
  const lines=['本人：        ，性别：     ，年龄：','身份证号：','住址：','联系方式：','本人系示例单位员工，因工受伤，现将用工情况、受伤经过和救治情况说明如下，请予核实认定。','现依法申请工伤认定。'];
  assert.deepEqual(flow(parse(title('个人工伤申请'),blank,para('示例工伤认定中心：'),lines.map(body),right('签字：'),right('日期：'))),lines);
});
test('text in red with an ordinary layout is not a masthead',()=>{
  const red=t=>para(t,'left',16,640,'<w:color w:val="FF0000"/>'), first='本人（姓名），于　年　月', q=parse(para('附件3：'),title('应聘人员诚信承诺书'),blank,red(first),red('毕业于（学校名称），学历为（本科或者研究生），报考岗位为（岗位名称），现处待业或者在职状态。'),body('本人承诺：'),body(long),body(more),right('承诺人：'),right('年　月　日'));
  assert.deepEqual(field(q,'title'),['应聘人员诚信承诺书']); assert.equal(flow(q)[0],first);
  assert.deepEqual(field(parse(para('附件2.'),title('示例确认书'),blank,body(long),body(more),closing),'title'),['示例确认书']); assert.equal(at(parse(para('附件2.'),title('示例确认书'),blank,body(long),body(more),closing),'附件2.').disposition,'FIELD');
});
test('a tender file made of many parts is not one document, a tender notice is',()=>{
  const kind=q=>openDoubts(q).filter(d=>d.items.includes('kind')).map(d=>d.reason).join(), parts=['第一章　比选公告','第二章　供应商须知','第三章　采购需求','第四章　评审办法','第五章　响应文件格式'];
  const file=parse(title('示例项目'),title('比选文件'),blank,title('示例市教育局',16),title('2026年11月',16),parts.map(t=>[title(t,18),Array.from({length:6},()=>[body(long),body(more)])]),body('1.法定代表人授权委托书'),body(long),right('供应商（盖章）：'),right('日期：　年　月　日'),body('2.报价表'),body(long),right('供应商（盖章）：'),right('日期：　年　月　日'),body('3.无重大违法记录声明'),body(long));
  assert.match(kind(file),/采购|比选/); assert.match(kind(file),/不是一份公文.*另存/);
  const notice=parse(title('示例项目比选公告'),blank,body('一、项目基本情况'),body(long),body('二、采购需求'),body(more),body('三、评审办法'),body(long),body('四、报名方式'),body(more),closing,para('附件1'),title('法定代表人授权委托书'),body(long),para('附件2'),title('报价表'),body(long));
  assert.doesNotMatch(kind(notice),/不是一份公文/);
});
test('long numbers do not slow the reading down',()=>{
  const row=(...cells)=>'<w:tr>'+cells.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>', t=performance.now();
  parse(title('关于开展示例工作的通知'),blank,body(long),body('1'.repeat(60)+'号'),body('一'.repeat(48)),closing,para('附件'),'<w:tbl>'+Array.from({length:400},(_,i)=>row('示例人','6222000000000000'+(1000+i))).join('')+'</w:tbl>');
  assert.ok(performance.now()-t<1500);
});
test('each party keeps its own signature and date',()=>{
  for(const [who,mark] of [['甲方代表：张三','时间'],['经办人：张三','时间'],['签约代表：','时间'],['地址：示例市示例路1号','时间'],['身份证号：','委托日期'],['联系电话：','委托日期']]) for(const day of mark==='时间'?['2026年5月1日','　年　月　日']:[blankDay]){
    const lines=['甲方（盖章）：',who,mark+'：'+day,'乙方（盖章）：',who.replace('甲方','乙方'),mark+'：'+day.replace('1日','2日')], q=parse(title('示例合作协议'),blank,Array.from({length:4},()=>[body(long),body(more)]),blank,lines.map(t=>para(t)));
    assert.equal(flow(q).at(-1),more,lines.join('/')); assert.equal(field(q,'date').length,2,lines.join('/'));
  }
  // 居中或靠右写的，后面再跟一句说明，也还是落款。
  const last='如有异议，请在公示期内拨打监督电话或者以书面形式向本单位反映。';
  for(const align of ['center','right']) assert.deepEqual(field(parse(title('关于示例事项的公示'),blank,body(long),body(more),blank,para('示例市第一中学',align),para('公示时间：2026年12月21日',align),body(last)),'date'),['公示时间：2026年12月21日'],align);
});
test('a full notice or a set of purchasing rules is not a tender file',()=>{
  const kind=q=>openDoubts(q).filter(d=>d.items.includes('kind')).map(d=>d.reason).join(), items=['二、服务要求',long,'三、供应商须知',more,'四、合同条款',long,'五、响应文件的组成','1.报价表','2.法定代表人授权委托书','3.无重大违法记录声明','六、评审办法',more];
  for(const name of ['示例项目比选公告','示例项目竞争性磋商公告','示例大学采购管理办法']) assert.doesNotMatch(kind(parse(title(name),blank,body('一、项目概况'),Array.from({length:30},()=>body(long)),items.map(body),Array.from({length:30},()=>body(more)),closing)),/一整套/,name);
});
test('only what really conflicts gives way, and the person is told',()=>{
  const q=parse(title('示例市委员会'),title('2026年单位预算公开'),para('示教〔2026〕5号','center'),blank,body(long),body('示例市教育局牵头负责'),body(more),body(long),body(more),closing);
  const on=(p,item,...ts)=>{const r=pick(p,item,ts.map(t=>p.blocks.findLast(b=>b.text===t).id)); assert.ok(r&&!r.failed,item); return {...p,...r};};
  let p=on(q,'title','2026年单位预算公开'); p=on(p,'doc_no'); p=on(p,'signer','示例市教育局牵头负责'); p=on(p,'body_end',more);
  assert.deepEqual(field(p,'title'),['2026年单位预算公开']); assert.deepEqual(field(p,'doc_no'),[]); assert.ok(!p.picks.signer);
  assert.match(p.warnings.join(),/落款.*冲突.*重新/);
  // 下一次操作以后不再提。
  assert.doesNotMatch(on(p,'title','2026年单位预算公开').warnings.join(),/冲突/);
});
test('how the document is published is a note, who explains it is a field',()=>{
  for(const t of ['（主动公开）','（信息公开形式：主动公开）']) assert.ok(field(parse(title('关于开展示例工作的通知'),para('各有关单位：'),body(long),body(more),body(t),closing),'note').includes(t),t);
  const q=parse(title('《示例条例》废止解读'),blank,body('一、废止背景'),body(long),body('二、工作衔接'),body(more),body('解读单位：示例市民政局'),body('解读人：王小明'),body('联系电话：0000-0000000'));
  assert.ok(q.blocks.filter(b=>/^(?:解读|联系)/.test(b.text)).every(b=>b.disposition==='FIELD'));
  assert.equal(at(parse(para('示例市教育局','left',16,0,'<w:color w:val="FF0000"/>'),para('示教〔2026〕5号'),title('关于开展示例工作的通知'),blank,body(long),body(more),closing),'示例市教育局').role,'red_head');
});

