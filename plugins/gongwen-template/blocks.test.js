// 先看哪几行是一块、各项先后对不对得上，再定每一行是什么。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {hints,openDoubts,overview,pick} from './lib/review.js';
const para=(t,align='left',size=16,{indent=0,bold=false,extra=''}={})=>'<w:p><w:pPr>'+extra+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+(bold?'<w:b/>':'')+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,{indent:640}), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')];
const parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const got=q=>{
  const text=f=>q.blocks.filter(f).map(b=>b.text.trim()), field=k=>text(b=>b.disposition==='FIELD'&&b.slots.some(s=>s.key===k||s.family===k)||b.role===k+'_continuation'), flow=text(b=>b.disposition==='FLOW'&&b.text.trim());
  return {title:field('title'),to:field('addressee'),signer:text(b=>b.role==='signer'&&['FIELD','KEEP'].includes(b.disposition)),date:field('date'),first:flow[0],last:flow.at(-1)};
};

test('a note under the title broken over two lines is one note, not the start of the body',()=>{
  const q=parse(title('示例学生代表大会工作规定'),para('（2017年7月21日示例委员会第二次会议通过　2017年8月1日发布','left',12,{indent:480}),para('2021年3月23日示例委员会第二十七次会议修订　2021年4月1日发布）','left',12,{indent:480}),title('第一章　总则',16),body('第一条　'+long),body('第二条　'+more));
  assert.equal(got(q).first,'第一章　总则'); assert.deepEqual(q.blocks.filter(b=>b.disposition==='REVIEW'&&b.text.trim()),[]);
});
test('an addressee list or an attachment name broken by a return stays one item',()=>{
  const to=['示例经开区管委会，各镇人民政府、街道办事处，','区政府各部门，有关单位：'];
  assert.deepEqual(got(parse(title('关于印发示例方案的通知'),blank,to.map(t=>para(t)),body(long),closing)).to,to);
  const named=parse(title('关于公布示例标准的通知'),blank,para('各示例单位：'),body(long),blank,body('附件：1．示例市中心城区集体所有土地上房屋征收补偿指'),body('导标准'),body('2．示例市中心城区集体所有土地上其他附着物征收'),body('补偿指导标准'),blank,right('2026年11月18日'));
  assert.deepEqual([got(named).last,got(named).signer],['补偿指导标准',[]]);
  // 用户只指了其中一行时，照用户指的来。
  const base=parse(title('关于印发示例方案的通知'),blank,to.map(t=>para(t)),body(long),closing), second=base.blocks.find(b=>b.text===to[1]).id;
  assert.deepEqual(got({...base,...pick(base,'addressee',[second])}).to,[to[1]]);
});
test('a signatory split inside brackets is one signature',()=>{
  const q=parse(title('示例服务承诺书'),blank,body(long),body(more),blank,body('承诺人（示例社区康复'),body('服务机构法定代表人）：'),right('年　月　日'));
  assert.deepEqual([got(q).last,got(q).signer.length],[more,2]);
});
test('the closing ends at the date unless another party signs and dates below',()=>{
  const after=parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),closing,blank.repeat(6),para('示例市教育局办公室　2026年11月8日印发发'));
  assert.deepEqual(got(after).signer,['示例市教育局']);
  const both=parse(title('示例合作协议'),blank,body(long),body(more),blank,right('示例市教育局（盖章）'),right('2026年11月8日'),blank,right('示例市民政局（盖章）'),right('2026年11月9日'));
  assert.equal(got(both).signer.length,2);
});
test('a title line between two others belongs to the title',()=>{
  const lines=['关于修改示例市政府令第195号','〔2015〕10号','规定的决定'];
  assert.deepEqual(got(parse(lines.map(t=>title(t)),blank,body(long),body(more),closing)).title,lines);
});
test('only a receiver is an addressee, not a lead-in or a run-in heading',()=>{
  for(const lead of ['本单位着重声明并郑重承诺：','据此函，签字代表宣布同意：']) assert.deepEqual(got(parse(title('示例承诺书'),blank,para(lead),body('1.'+long),body('2.'+more),closing)).to,[],lead);
  const heads=parse(title('示例证件使用注意事项'),blank,para('遗失补办：','left',16,{bold:true,indent:420}),body(long),para('信息更改：','left',16,{bold:true,indent:420}),body(more));
  assert.deepEqual([got(heads).to,got(heads).first],[[],'遗失补办：']);
  for(const to of ['各镇、街道，区文化馆、各相关演出团体：','文化主管部门/主管海关：','王小明：','致：示例交流中心有限公司']) {
    const q=parse(title('示例告知书'),blank,para(to),body(long),body(more),closing);
    assert.deepEqual(got(q).to,[to]); assert.deepEqual(openDoubts(q),[],to);
  }
});
const cells=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(p=>'<w:tc>'+p+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const letter=(...tail)=>parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),tail);
test('contact lines and remarks after the text are one block outside the body',()=>{
  const q=letter(body('联系人：王小明　　电　话：0000-1234567　　传真：0000-1234568'),para('电子邮箱：shili@example.com。'),closing);
  assert.deepEqual([got(q).last,got(q).signer],[more,['示例市教育局']]);
  const noted=letter(body('备注：'),body('示例会议室最多可容纳20人，可供使用的设备有一体机、电子屏、无线话筒和投影幕布，使用前请先登记。'),closing);
  assert.equal(got(noted).last,more);
});
test('contact lines stay in the body when a section is about them or the text goes on',()=>{
  const q=parse(title('《示例办法》政策解读'),blank,body('一、制定背景'),body(long),body('二、解读机关、解读人及联系方式'),body('解读单位：示例市教育局'),body('解读人：王小明'),body('联系电话：1234567'));
  assert.equal(got(q).last,'联系电话：1234567');
  const numbered=letter(body('1.通过信函方式寄至示例市示例路1号；'),body('2.通过电子邮件发送至指定邮箱；'),body('3.电话联系：0000-1234567'),closing);
  assert.equal(got(numbered).last,'3.电话联系：0000-1234567');
  const goes=letter(body('备注：'),body('以上名额按单位分配。'),cells([para('姓名'),para('票数')]),body('二、报送要求'),body(long),closing);
  // 表格以后的正文本来就按旧内容清除，备注在正文中间，留在正文里。
  assert.deepEqual(goes.blocks.filter(b=>/^(?:备注|以上名额)/.test(b.text)).map(b=>b.disposition),['FLOW','FLOW']);
});
test('places for several parties to sign form one closing',()=>{
  const names=['出让人：示例市自然资源局','代表：','竞得人：','代表：'];
  const q=parse(title('示例成交确认书'),blank,body(long),body(more),body('特此确认。'),blank,names.map(body),blank,right('2026年　月　日'));
  assert.deepEqual([got(q).last,got(q).signer],['特此确认。',names]);
  const lines=['承诺企业法人代表（签章）　　　地区销售经理（签章）','____________________　　　____________________'];
  const blanks=parse(title('示例承诺书'),blank,body(long),body(more),lines.map(t=>para(t)),right('年　月　日'));
  assert.deepEqual([got(blanks).last,got(blanks).signer.length],[more,2]);
});
test('a closing laid out in a small table is still the closing',()=>{
  const q=letter(cells([para('示例市教育局','center')],[para('2026年11月8日','center')]));
  assert.deepEqual([got(q).signer,got(q).date,got(q).last],[['示例市教育局'],['2026年11月8日'],more]);
  // 正文后面装着数据的表格照旧当作旧内容清除。
  const data=letter(cells([para('单位'),para('名额')],[para('示例学校'),para('3')]),closing);
  assert.ok(data.blocks.filter(b=>b.cell).every(b=>b.disposition==='REMOVE')); assert.deepEqual(got(data).signer,['示例市教育局']);
});
test('a list of attachments on a new page still belongs to the text',()=>{
  const turned=t=>para(t,'left',16,{extra:'<w:pageBreakBefore/>'});
  const q=letter(turned('附件：'),body('1.示例通告'),body('2.示例告知书'),turned('附件1'),title('示例通告'),body(long));
  assert.equal(got(q).last,'2.示例告知书');
  const alone=letter(closing,turned('附件：1'),title('示例登记表'),body(long));
  assert.equal(got(alone).last,more);
});
const asked=q=>openDoubts(q).map(d=>d.items.join('+')), told=q=>hints(q).map(h=>h.item);
test('a form to fill in after a notice is its attachment, two letters of the same kind are two documents',()=>{
  const form=[blank.repeat(4),title('示例论坛'),title('参会回执'),body(long)];
  const q=letter(closing,form);
  assert.equal(q.structure.kind,'single'); assert.deepEqual(asked(q),[]); assert.deepEqual(got(q).last,more);
  const numbered=letter(closing,para('附2'),title('示例申请表'),body(long)); assert.equal(numbered.structure.kind,'single');
  const pledge=t=>[title(t),blank,body(long),body(more),closing];
  assert.equal(parse(pledge('示例诚信承诺书'),blank.repeat(3),pledge('示例材料保证书')).structure.kind,'multiple');
});
test('questions are only asked when leaving them out would go wrong',()=>{
  // 附表里空着的日期不是成文日期；断成两行的标题说明、联系电话不是漏掉的正文。
  const table=parse(title('关于开展示例工作的方案'),blank,body(long),body(more),para('附件1'),title('示例登记表'),body(long),body('示例单位意见'),right('年　月　日'));
  // 写明是附件的，里面那处日期是附表自己的，也不提醒。
  assert.deepEqual([asked(table),told(table).includes('date')],[[],false]);
  const note=parse(title('示例学生代表大会工作规定'),para('（2017年7月21日示例委员会第二次会议通过　2017年8月1日发布','left',12,{indent:480}),para('2021年3月23日示例委员会第二十七次会议主席团会议修订　2021年4月1日重新发布）','left',12,{indent:480}),title('第一章　总则',16),body('第一条　'+long),body('第二条　'+more));
  assert.deepEqual(asked(note),[]);
  // 第一行就是文号的，来样本来就没有标题，第一屏写明没有找到就够了。别的情形缺标题照样要问。
  const order=parse(title('第28号',16),body(long),body(more),closing); assert.deepEqual([asked(order),overview(order).items.find(x=>x.item==='title').status],[[],'missing']);
  assert.deepEqual(asked(parse(body(long),body(more),closing)),['title']);
});
test('a file whose text sits in one big table cell says what to do about it',()=>{
  const q=parse(cells([[title('关于开展示例工作的通知'),para('各示例单位：'),body(long.repeat(2)),body(more.repeat(2)),body(long.repeat(2))].join('')]));
  assert.deepEqual(told(q),['body_start']); assert.match(hints(q)[0].reason,/转换为文本/);
  // 装着数据的表格不说这句话。
  assert.deepEqual(told(parse(cells([para('姓名'),para('')],[para('单位'),para('')]))),[]);
});
test('a long roster of provinces and departments is still the addressee',()=>{
  const to='各省、自治区、直辖市教育厅（教委）、发展改革委、财政厅（局），示例兵团教育局、发展改革委、财务局，有关部门（单位）教育司（局），示例学位评定委员会，示例学位委员会，教育部直属各高等学校：';
  assert.deepEqual(got(parse(title('关于深化示例改革的意见'),blank,para(to),body(long),body(more),closing)).to,[to]);
});
test('one weak clue is not worth a reminder, several together are',()=>{
  const left=[blank,para('示例市教育局'),para('2026年11月8日')];
  // 标题没写文种、正文里有表格，单看哪一条都很常见，不提醒。
  assert.deepEqual(told(parse(title('示例工作安排'),blank,para('各示例单位：'),body(long),cells([para('单位'),para('名额')]),closing)),[]);
  const both=hints(letter(body('示例要求：按期报送'),left)); assert.ok(both.length>=1); assert.match(both.map(h=>h.reason).join(),/像一个栏目|靠左排/);
  // 联系人写在落款前面是正常写法。
  assert.deepEqual(told(letter(body('联系人：王小明，电话：0000-1234567'),closing)),[]);
  // 用户指过的一项不再计分。
  const q=letter(body('示例要求：按期报送'),left), end=q.blocks.find(b=>b.text.startsWith('示例要求')).id;
  assert.ok(!hints({...q,...pick(q,'body_end',[end])}).some(h=>h.item==='body_end'));
});
test('a service guide with numbered sections is a document, a format sample is not',()=>{
  const guide=t=>parse(title(t),blank,body('一、适用对象'),body(long),body('二、申报条件'),body(more),body('三、申报时限'),body('受理时间：全年'));
  assert.deepEqual(got(guide('示例区申报示例津贴办事指南')).title,['示例区申报示例津贴办事指南']);
  assert.equal(guide('示例稿件格式参考').structure.kind,'other');
});
test('a number followed by the person who signs is still the number',()=>{
  for(const tail of ['签发：王小明','王小明']) {
    const q=parse(para('示政字〔2026〕12号　　　　　　　　'+tail),title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),closing);
    const row=q.blocks.find(b=>b.text.includes('〔2026〕12号'));
    assert.deepEqual(row.slots.map(s=>[s.key,row.text.slice(s.start,s.end)]),[['doc_no','示政字〔2026〕12号'],['issuer_person','王小明']],tail);
  }
});
test('several units on one left-aligned line close the document, names of signers do not open the body',()=>{
  const units=['示例县人民政府财政局　　　示例县农业农村局（乡村振兴局）','示例县发展和改革委员会　　　示例县委统战部'];
  const q=letter(units.map(t=>para(t)),title('2026年11月8日',16));
  assert.deepEqual([got(q).last,got(q).signer],[more,units]);
  const joint=parse(right('签发人：王小明'),right('会签人：李小红'),right('赵小军'),para('示政字〔2026〕12号'),title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),closing);
  assert.deepEqual([got(joint).to,joint.blocks.find(b=>b.text.startsWith('示政字')).slots[0].key],[['各示例单位：'],'doc_no']);
});
test('an office name printed over the title is part of it, not a print line',()=>{
  const lines=['示例市人民政府办公室印发','关于提升示例服务水平若干措施的通知'];
  assert.deepEqual(got(parse(lines.map(t=>title(t)),blank,para('各示例单位：'),body(long),body(more),closing)).title,lines);
});
test('forms, manuals and lists are asked about by their name, a notice with a form attached is not',()=>{
  for(const name of ['示例项目申报书','示例系统操作手册','示例材料办理流程','示例单位基本情况表']) {
    const q=parse(title(name),blank,body('一、基本信息'),body(long),body('二、有关要求'),body(more));
    assert.ok(asked(q).some(x=>x.includes('kind')),name);
  }
  const q=letter(para('附件1'),title('示例单位基本情况表'),body(long)); assert.equal(q.structure.kind,'single');
  // 清单和编制说明也有作公文印发的。
  for(const name of ['示例事项整改措施清单','示例规划编制说明']) assert.deepEqual(asked(parse(title(name),blank,body('一、基本情况'),body(long),body('二、有关要求'),body(more))),[],name);
});
