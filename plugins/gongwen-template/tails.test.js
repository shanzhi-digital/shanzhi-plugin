// 正文里写的时间、正文后面另列的联系栏、落款前的括号行，各归各的；用户指定的位置要生效。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,cpu} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {answer,hints,openDoubts,pick} from './lib/review.js';
const para=(t,align='left',size=16,indent=0,extra='')=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+extra+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,640), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')], parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const at=(q,t)=>q.blocks.find(b=>b.text===t), key=(q,t)=>at(q,t).slots[0]?.key, field=(q,k)=>q.blocks.filter(b=>b.slots.some(s=>s.key===k||k==='date'&&s.family==='day')).map(b=>b.text), flow=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text);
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
  const row=(...cells)=>'<w:tr>'+cells.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>', t=cpu();
  parse(title('关于开展示例工作的通知'),blank,body(long),body('1'.repeat(60)+'号'),body('一'.repeat(48)),closing,para('附件'),'<w:tbl>'+Array.from({length:400},(_,i)=>row('示例人','6222000000000000'+(1000+i))).join('')+'</w:tbl>');
  assert.ok(cpu()-t<1500);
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
  const noted=t=>parse(title('关于开展示例工作的通知'),para('各有关单位：'),body(long),body(more),body(t),closing);
  assert.ok(field(noted('（主动公开）'),'note').includes('（主动公开）'));
  // 写着栏目名的，栏目名留下，只换后面的内容。
  const form='（信息公开形式：主动公开）', own=noted(form).blocks.find(b=>b.text===form);
  assert.deepEqual([own.role,own.slots.map(s=>[s.key.split('_')[0],s.label,form.slice(s.start,s.end)])],['note',[['note','信息公开形式','主动公开']]]);
  const say='（示例结果将在示例网站向社会公开）'; assert.equal(flow(parse(title('关于开展示例工作的通知'),para('各有关单位：'),body(long),body(more),body(say),closing)).at(-1),say);
  const q=parse(title('《示例条例》废止解读'),blank,body('一、废止背景'),body(long),body('二、工作衔接'),body(more),body('解读单位：示例市民政局'),body('解读人：王小明'),body('联系电话：0000-0000000'));
  assert.ok(q.blocks.filter(b=>/^(?:解读|联系)/.test(b.text)).every(b=>b.disposition==='FIELD'));
  assert.equal(at(parse(para('示例市教育局','left',16,0,'<w:color w:val="FF0000"/>'),para('示教〔2026〕5号'),title('关于开展示例工作的通知'),blank,body(long),body(more),closing),'示例市教育局').role,'red_head');
});
test('a text box between tables and the last lines does not stop the text there',()=>{
  const table='<w:tbl><w:tr><w:tc>'+para('序号')+'</w:tc><w:tc>'+para('内容')+'</w:tc></w:tr><w:tr><w:tc>'+para('1')+'</w:tc><w:tc>'+para('示例事项')+'</w:tc></w:tr></w:tbl>';
  const box='<w:p><w:r><w:pict><v:shape style="position:absolute;width:100pt;height:40pt"><v:textbox><w:txbxContent>'+para('示例提示文字')+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
  const q=parse(title('关于开展示例工作的通知'),blank,body(long),table,body(more),box,body(long),body('（格式自拟）')), last=q.blocks.find(b=>b.text==='（格式自拟）');
  const r=pick(q,'body_end',[last.id]); assert.ok(r&&!r.failed); assert.ok(r.blocks.find(b=>b.id===last.id).old==='body');
});
test('a time after the applicant or buyer in the text is not the date of signing',()=>{
  const day='2026年5月1日';
  for(const [name,...lines] of [['关于示例项目的公示',long,'申请人：示例公司','项目名称：示例项目','公示时间：'+day,more],['关于示例项目的公示',long,'申请人：示例公司','公示时间：'+day,more],['关于示例项目的公示',long,'建设单位：示例公司','项目地址：示例路1号','公示时间：'+day],
    ['关于示例许可的公示',long,'申请人：示例公司','申请事项：示例许可','申请日期：'+day,more],['关于示例许可的公示',long,'申请人：示例公司','申请事项：示例许可','申请日期：'+day],
    ['关于示例项目的公告',long,'建设单位：示例公司','项目名称：示例项目','时间：'+day,'地点：示例楼'],['关于示例项目的公告',long,'建设单位：示例公司','时间：'+day,'地点：示例楼'],
    ['关于示例合同的公告',long,'甲方：示例局','乙方：示例公司','公告时间：'+day,more],
    ['示例项目采购公告','采购单位：示例市教育局','项目名称：示例项目','报名时间：'+day,'公告时间：'+day,long,more],['示例会议纪要',long,'委托方：示例公司','时间：'+day,more]]){
    const q=parse(title(name),blank,lines.map(body),closing);
    // 排在最后的几栏移出正文，每次单独填。
    assert.deepEqual(field(q,'date'),['2026年11月8日'],lines.join('/')); assert.equal([...flow(q),...q.blocks.filter(b=>b.column==='tail').map(b=>b.text)].at(-1),lines.at(-1),lines.join('/'));
  }
  const top=parse(title('关于申报示例项目的请示'),blank,['申请单位（盖章）：','申请人：','联系电话：','申请日期：'+blankDay].map(t=>para(t)),body(long),body(more),closing);
  assert.deepEqual(field(top,'date'),['2026年11月8日']);
  // 先签字，后面还有审批意见的，写的仍是签字的日期。
  const form=parse(title('示例申请书'),blank,body(long),body(more),para('申请人：'),para('联系电话：'),para('申请日期：'+blankDay),body(long));
  assert.ok(field(form,'date').some(t=>t.startsWith('申请日期')));
});
test('a blank signature keeps its date even when a unit signs below',()=>{
  const seal=['示例单位（盖章）：',blankDay], dates=q=>q.blocks.filter(b=>b.slots.some(s=>s.key==='date'||s.family==='day')).length;
  for(const lines of [['申请人：','申请日期：'+blankDay,...seal],['申请人：','联系电话：','申请日期：'+blankDay,...seal],['承诺人：','身份证号：','时间：'+blankDay,'担保人：','身份证号：','日期：'+blankDay],
    ['甲方：示例局','代表：张三','时间：2026年5月1日','乙方：示例公司','代表：李四','日期：2026年5月2日']]) assert.equal(dates(parse(title('示例申请书'),blank,body(long),body(more),lines.map(t=>para(t)))),2,lines.join('/'));
});
test('dates written under signatures stay dates whatever the parties are called',()=>{
  const seal=['示例单位（盖章）：',blankDay], dates=q=>q.blocks.filter(b=>b.slots.some(s=>s.key==='date'||s.family==='day')).length, d1='2026年5月1日', d2='2026年5月2日';
  const review='审核意见：情况属实，同意推荐，请上级部门按照规定审核办理。';
  for(const [n,...lines] of [[2,'申请单位：','申请日期：'+blankDay,...seal],[2,'申请单位：','联系电话：','申请日期：'+blankDay,...seal],[2,'申请人（单位）：','申请日期：'+blankDay,...seal],[2,'申请人：','申报日期：'+blankDay,...seal],
    [2,'申请人：　　　联系电话：','申请日期：'+blankDay,...seal],[3,'委托人：','委托日期：'+blankDay,'受托人：','委托日期：'+blankDay,...seal],[3,'甲方：示例局','时间：'+d1,'乙方：示例公司','时间：'+d2,'见证单位（盖章）：','日期：'+d2],
    [2,'承诺人：','签署日期：'+blankDay,review,...seal],[3,'甲方：示例局','签订日期：'+d1,'乙方：示例公司','签订日期：'+d2,review,'鉴证机关（盖章）：','日期：'+d2]])
    assert.equal(dates(parse(title('示例申请书'),blank,body(long),body(more),lines.map(t=>para(t)))),n,lines.join('/'));
  assert.ok(field(parse(title('示例申请书'),blank,body(long),body(more),para('申请人：王小明'),para('时间：'+d1),para('有效期至2027年5月1日')),'date').includes('时间：'+d1));
  const q=parse(title('关于示例事项的公示'),blank,body(long),body(more),para('示例市第一中学'),para('公告时间：2026年11月8日'),para('附件：'),para('1.示例清单'),para('2.示例名单'));
  assert.deepEqual(field(q,'date'),['公告时间：2026年11月8日']);
});
test('a time counted as text does not make the whole file unreadable',()=>{
  for(const [name,day] of [['示例招聘公告','公告时间：2026年5月1日'],['示例活动安排','时间：2026年5月1日'],['示例项目征集公告','申报时间：2026年5月1日']])
    assert.equal(parse(title(name),para(day),['招聘岗位：教师','招聘人数：10人','报名地点：示例楼','联系电话：0000'].map(body),body(long)).structure.kind,'single',name);
});
test('the day a notice was issued may stand under its title',()=>{
  for(const day of ['发布时间：2026年11月8日','发布日期：2026年11月8日']){
    const q=parse(title('示例招聘公告'),para(day),['招聘岗位：教师','招聘人数：10人','报名地点：示例楼','联系电话：0000'].map(body),body(long));
    assert.equal(q.structure.kind,'single',day); assert.equal(at(q,day).disposition,'FIELD',day);
  }
});
test('a time in the text is told from the closing date however that is written',()=>{
  const day='公示时间：2026年5月1日', top=[title('关于示例项目的公示'),blank,body(long)];
  const list=parse(top,body(day),para('附件：'),para('1.示例清单'),para('2.示例名单'),closing);
  assert.deepEqual(field(list,'date'),['2026年11月8日']); assert.deepEqual(field(list,'signer'),['示例市教育局']);
  const joined=parse(top,body(day),body('联系电话：0000-0000000'),blank,right('示例市教育局　　2026年11月8日'));
  assert.ok(!field(joined,'date').includes(day)); assert.ok(field(joined,'date').length);
  const named=parse(top,body('建设单位：示例公司'),body('项目名称：示例项目'),body(day),blank,right('示例市教育局'),right('公告时间：2026年11月8日'));
  assert.deepEqual(field(named,'date'),['公告时间：2026年11月8日']);
  const signed=parse(top,body('甲方：示例局'),body('乙方：示例公司'),body('签订日期：2026年4月30日'),body('公告时间：2026年5月1日'),body(more),closing);
  assert.deepEqual(field(signed,'date'),['2026年11月8日']); assert.equal(flow(signed).at(-1),more);
});
test('a remark under the signatures leaves the only date alone',()=>{
  const day='2026年5月1日', text=[body(long),body('一、有关约定'),body(more)];
  for(const [name,n,...lines] of [['示例租赁合同',2,'出租方：张三','时间：'+day,'承租方：李四','时间：2026年5月2日','备注：本合同一式两份，双方各执一份，具有同等法律效力。'],
    ['示例申请书',1,'申请人：王小明','时间：'+day,'说明：本申请书一式两份，由申请人和示例单位各保存一份。'],['示例交接单说明',2,'经办人：张三','时间：'+day,'负责人：李四','时间：2026年5月2日'],['示例承诺书',1,'承诺人：','时间：'+blankDay,'说明：本承诺书一式两份，由承诺人和示例单位各保存一份。']]){
    const q=parse(title(name),blank,text,lines.map(t=>para(t)));
    assert.equal(q.structure.kind,'single',name); assert.equal(field(q,'date').length,n,name);
  }
});
test('a long line of underscores is read in time',()=>{
  const t=cpu(); parse(title('关于开展示例工作的通知'),blank,body(long),para('_'.repeat(20000)+'甲'),closing); assert.ok(cpu()-t<1000);
});
test('a purchasing notice is recognised by its name wherever it stands',()=>{
  const kind=q=>openDoubts(q).filter(d=>d.items.includes('kind')).map(d=>d.reason).join(), seal=[right('供应商（盖章）：'),right('日期：　年　月　日')];
  const rest=[body('一、采购需求'),Array.from({length:30},()=>body(long)),body('二、评审办法'),Array.from({length:30},()=>body(more)),closing,para('附件1'),title('响应文件格式'),title('报价表'),body(long),seal,title('法定代表人授权委托书'),body(long),seal];
  for(const top of [[title('示例市教育局',26),title('示例项目比选公告')],[title('示例项目比选公告（第二次）（服务类）')],[title('示例项目比选邀请书')]]) assert.doesNotMatch(kind(parse(top,blank,rest)),/一整套/);
});

test('the first line of a second document is its title, not a remark of the first',()=>{
  // 前一份没有写标题，后面又跟着一份，标题分两行写。
  const first=[para('各示例单位：'),body(long),body(more),closing], second=[body(long),body(more),body(long)];
  for(const [up,down] of [['示例乡村级示例服务照料中心（示例食堂）','管理办法'],['示例县人民政府','关于公布示例文件清理结果的决定'],['示例市示例工作领导小组','关于做好示例工作的通知']]) for(const align of ['center','distribute']){
    const q=parse(first,para(up,align,22),title(down),second);
    assert.ok(q.blocks.every(b=>b.role!=='note'),up+align); assert.deepEqual([at(q,up).disposition,at(q,down).disposition],['REVIEW','REVIEW']);
    assert.deepEqual(field(q,'signer'),['示例市教育局']);
  }
  // 落款下面真正的附注：括号里的、和正文一样大的、靠左的，照旧是附注。
  for(const [t,align,size] of [['（此件公开发布）','left',16],['（此件公开发布）','center',22]]) assert.equal(at(parse(first,para(t,align,size),title('关于做好示例工作的通知'),second),t).role,'note',t+align);
  // 前一份写了标题的也一样：和标题一样大的括号附注、没写日期的靠右落款，都还是前一份的。
  const named=[title('关于开展示例活动的通知'),blank,para('各示例单位：'),body(long),body(more)];
  assert.equal(at(parse(named,closing,title('（此件公开发布）'),title('示例工作管理办法'),second),'（此件公开发布）').role,'note');
  assert.deepEqual(field(parse(named,blank,para('示例市教育局','right',22),title('示例工作管理办法'),second),'signer'),['示例市教育局']);
});
test('what the person says about the title or the whole holds when the document is read again',()=>{
  const first=[para('各示例单位：'),body(long),body(more),closing], second=[body(long),body(more),body(long)], apply=(q,r)=>({...q,...r}), id=(q,...t)=>t.map(x=>at(q,x).id);
  // 答了「就是一份公文」，后面那份算附件，要从它标题的第一行算起。
  for(const [up,down] of [['示例乡村级示例服务照料中心（示例食堂）','管理办法'],['示例县人民政府','关于公布示例文件清理结果的决定']]) for(const align of ['center','distribute']){
    const q=parse(first,para(up,align,22),title(down),second), d=openDoubts(q).find(d=>d.items.includes('kind')), one=apply(q,answer(q,d.id,d.options.findIndex(o=>o.whole)));
    assert.deepEqual([at(one,up),at(one,down)].map(b=>[b.disposition,b.role]),[['REMOVE','appendix'],['REMOVE','appendix']],up+align); assert.deepEqual(field(one,'signer'),['示例市教育局']);
  }
  // 落款下面真正的附注，答了以后还是附注。
  const noted=parse(first,para('（此件公开发布）'),title('示例市示例工作领导小组'),title('关于做好示例工作的通知'),second), kind=openDoubts(noted).find(d=>d.items.includes('kind'));
  assert.equal(at(apply(noted,answer(noted,kind.id,kind.options.findIndex(o=>o.whole))),'（此件公开发布）').role,'note');
  // 标题第一行末尾带着顿号，用户把两行都指成标题：第一行不算正文，第二行不是另一份的开头，后面的附件照旧。
  const top=['关于印发《示例镇深入开展“提效能、抓落实、','促发展”专项行动实施方案》的通知'], name=['示例镇深入开展“提效能、抓落实、促发展”','专项行动实施方案'], text='现将《示例镇深入开展“提效能、抓落实、促发展”专项行动实施方案》印发给你们，请认真贯彻执行。';
  const q=parse(title(top[0]),title(top[1]),para('各示例单位：'),body(text),closing,title(name[0]),title(name[1]),second), set=apply(q,pick(q,'title',id(q,...top)));
  assert.equal(key(set,top[0]),'title'); assert.equal(at(set,top[1]).role,'title_continuation'); assert.deepEqual(field(set,'addressee'),['各示例单位：']); assert.deepEqual(flow(set),[text]);
  for(const t of name) assert.deepEqual([at(set,t).disposition,at(set,t).role],['REMOVE','appendix'],t);
  assert.ok(!openDoubts(set).some(d=>d.items.includes('kind')));
});
