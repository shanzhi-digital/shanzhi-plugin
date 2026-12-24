// 独立审查找到的问题：旧内容悄悄留下，字段填重，该提醒的没提醒。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {hints,openDoubts,pick} from './lib/review.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
const para=(t,align='left',size=16,{indent=0,red=false}={})=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+(red?'<w:color w:val="FF0000"/>':'')+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,{indent:640}), right=t=>para(t,'right'), blank='<w:p/>';
const table=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。';
const usual=[title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more)], closing=[blank,right('示例市教育局'),right('2026年11月8日')];
const parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const headed=t=>parseDocx(fixture([...usual,...closing].join(''),{'word/header1.xml':'<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+para(t,'center')+'</w:hdr>'},'<Relationship Id="h1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'));
const find=(q,t)=>q.blocks.find(b=>b.text.includes(t)), keys=(q,t)=>find(q,t).slots.map(s=>s.key), texts=(q,k)=>q.blocks.flatMap(b=>b.slots.filter(s=>s.key===k).map(s=>b.text.slice(s.start,s.end)));
const asked=q=>openDoubts(q).flatMap(d=>d.items), told=q=>hints(q).map(h=>h.item);

test('a page header with a date, an issue, a matter or a name is never kept on its own',()=>{
  for(const t of ['二〇二六年十一月示例市教育局','示例大学第十八次校长办公会','内部资料　王小明　示例市教育局','示例市教育局关于成立示例中心','王小明诉示例市公安局','王小明录取通知书'])
    assert.equal(headed(t).blocks.find(b=>b.part==='word/header1.xml').disposition,'REVIEW',t);
  for(const t of ['示例市教育局','示 例 市 教 育 局','示例市人民政府规章','询问通知书']) assert.equal(headed(t).blocks.find(b=>b.part==='word/header1.xml').disposition,'KEEP',t);
  const minutes=parse(para('示例大学第十八次校长办公会纪要','center',26,{red:true}),para('第18期','center'),title('示例大学校长办公会议纪要'),blank,body(long),body(more));
  assert.notEqual(find(minutes,'第十八次').disposition,'KEEP');
});
test('a date in Chinese numerals inside what is cleared is still a date',()=>{
  const q=parse(usual,para('附件1'),title('示例工作方案'),body(long),body(more),right('示例市教育局'),right('二〇二六年十一月八日'));
  assert.ok(asked(q).includes('date'));
});
test('a timetable in the body is not the closing',()=>{
  const plan=table(['示例市教育局','2026年11月12日'],['示例市民政局','2026年11月13日']);
  const q=parse(usual,body('各组检查时间见下表。'),plan,closing);
  assert.ok(q.blocks.filter(b=>b.cell).every(b=>b.disposition==='REMOVE')); assert.deepEqual(texts(q,'signer'),['示例市教育局']);
  // 两个日期不一样的，就算排在最后也不是落款。
  assert.ok(parse(usual,plan).blocks.filter(b=>b.cell).every(b=>b.disposition!=='FIELD'));
  // 表格里的落款不会被当成正文的结尾，也就没有选了会清空正文的选项。
  const same=parse(usual,table(['示例市教育局','示例市民政局'],['2026年11月8日','2026年11月8日']));
  const inTable=new Set(same.blocks.filter(b=>b.cell).map(b=>b.id));
  for(const d of same.structure.doubts) for(const a of d.alternatives) assert.ok(!Object.entries(a.pins).some(([id,role])=>inTable.has(id)&&!['signer','date','unknown'].includes(role)),JSON.stringify(a.pins));
  assert.equal(same.blocks.filter(b=>b.disposition==='FLOW').length,2);
});
test('those who countersign get their own field and never become the title',()=>{
  const q=parse(right('签发人：王小明'),right('会签人：李小红'),right('赵小军'),para('示政字〔2026〕12号'),usual,closing);
  assert.deepEqual(texts(q,'title'),['关于开展示例工作的通知']); assert.deepEqual(texts(q,'issuer_person'),['王小明']);
  const with2=find(q,'李小红'); assert.equal(with2.disposition,'FIELD'); assert.equal(with2.text.slice(with2.slots[0].start,with2.slots[0].end),'李小红'); assert.notEqual(with2.slots[0].key,'issuer_person');
  // 下面只写着姓名的并到上一栏，旧名字不留，也不会把一个名字填好几遍。
  assert.equal(find(q,'赵小军').disposition,'REMOVE'); assert.equal(with2.slots[0].kind,'multi');
  const joint=parse(right('签发人：王小明'),right('会签人：李小红'),para('示政字〔2026〕12号　　　　　　　　孙小文'),usual,closing), named=joint.blocks.flatMap(b=>b.slots.map(s=>s.key));
  assert.equal(new Set(named).size,named.length); assert.ok(compileTemplate(joint).cleanDocx.length>0);
  const short=parse(right('签发：王小明'),para('示政字〔2026〕12号'),usual,closing); assert.deepEqual(texts(short,'issuer_person'),['王小明']);
  // 文号后面写着密级、公开方式的，不是签发人。
  for(const t of ['特急','主动公开']) assert.deepEqual(texts(parse(para('示政字〔2026〕12号　　　　　　'+t),usual,closing),'issuer_person'),[],t);
});
test('a tender document in black is a title, not a masthead',()=>{
  const q=parse(title('示例大学教学楼改造工程招标文件'),title('示采〔2026〕12号',16),blank,body(long),body(more),closing);
  assert.notEqual(find(q,'招标文件').disposition,'KEEP');
});
test('a bulletin name above a title, with the number between them, is pointed out',()=>{
  const bulletin=parse(title('示例工作简报'),title('第18期',16),title('示例市教育局召开示例工作会议'),blank,body(long),body(more));
  assert.ok([...told(bulletin),...asked(bulletin)].includes('title'));
  const minutes=parse(title('示例市教育局会议纪要'),title('〔2026〕3号'),title('关于研究示例工作的会议纪要'),blank,body(long),body(more));
  assert.deepEqual(texts(minutes,'doc_no'),['〔2026〕3号']);
});
test('a note under the title goes as a whole, its second line is not the date',()=>{
  const q=parse(title('示例学生代表大会工作规定'),para('（示例委员会第三次会议通过','center',12),para('2017年8月1日）','center',12),blank,title('第一章　总则',16),body('第一条　'+long),body('第二条　'+more));
  assert.deepEqual(texts(q,'date'),[]); assert.equal(find(q,'2017年8月1日').disposition,'REMOVE'); assert.deepEqual(keys(q,'示例委员会').filter(k=>k==='signer'),[]);
});
test('blank places to sign stay as printed',()=>{
  const q=parse(title('示例成交确认书'),blank,body(long),body(more),body('特此确认。'),blank,body('出让人：示例市自然资源局'),body('代表：'),body('竞得人：'),body('代表：'),blank,right('2026年　月　日'));
  assert.deepEqual(q.blocks.filter(b=>/^(?:代表|竞得人)：$/.test(b.text)).map(b=>b.disposition),['KEEP','KEEP','KEEP']);
  assert.equal(find(q,'自然资源局').disposition,'FIELD');
  const lines=parse(title('示例承诺书'),blank,body(long),body(more),para('承诺企业法人代表（签章）　　　地区销售经理（签章）'),para('____________________　　　____________________'),right('年　月　日'));
  assert.equal(find(lines,'____').disposition,'KEEP');
});
test('an addressee list broken into three lines is one item',()=>{
  const to=['示例经开区管委会，各镇人民政府、街道办事处，','示例市教育局、示例市民政局、示例市财政局，','区政府各部门，有关单位：'];
  const q=parse(title('关于印发示例方案的通知'),blank,to.map(t=>para(t)),body(long),body(more),closing);
  assert.equal(find(q,to[0]).slots[0].key,'addressee'); assert.ok(to.slice(1).every(t=>find(q,t).disposition==='REMOVE')); assert.equal(q.blocks.find(b=>b.disposition==='FLOW').text,long);
});
test('a unit written below the date is not lost without a word',()=>{
  const q=parse(usual,blank,right('2026年11月8日'),right('（此件公开发布）'),title('示例市教育局',16));
  assert.ok(texts(q,'signer').length||[...told(q),...asked(q)].includes('signer'));
});
test('a marked template raises no reminders about its own marks',()=>{
  const q=parse(title('{{标题}}'),blank,para('{{主送机关}}：'),body('{{正文}}'),blank,body('联系人：{{联系人}}'),para('{{落款}}'),para('{{日期}}'));
  assert.deepEqual([told(q),asked(q)],[[],[]]);
});
test('pointing at one line of a joined pair takes only that line',()=>{
  const to=['示例经开区管委会，各镇人民政府、街道办事处，','区政府各部门，有关单位：'], q=parse(title('关于印发示例方案的通知'),blank,to.map(t=>para(t)),body(long),body(more),closing);
  const first={...q,...pick(q,'addressee',[find(q,to[0]).id])};
  assert.equal(find(first,to[0]).slots[0].key,'addressee'); assert.notEqual(find(first,to[1]).role,'addressee_continuation');
});
test('several units on one line, a remark and a list on a new page are each told by their own clue',()=>{
  // 并排写着几家单位、后面没有日期的，也是落款。
  const units='示例县人民政府财政局　　　示例县农业农村局'; assert.equal(find(parse(usual,blank,para(units)),'财政局').role,'signer');
  // 备注那一行写得再像正文，也不算正文的结尾。
  const noted=parse(usual,body('备注：以上安排由示例市教育局负责解释，各单位在执行中遇到问题的，请及时反馈。'),closing);
  assert.equal(noted.blocks.filter(b=>b.disposition==='FLOW').at(-1).text,more);
  // 另起一页的「附件：」，后面没有再出现附件标记的，是附件本身。
  const page=t=>para(t).replace('<w:pPr>','<w:pPr><w:pageBreakBefore/>');
  assert.equal(parse(usual,page('附件：'),body('1.示例通告'),body('2.示例告知书')).blocks.filter(b=>b.disposition==='FLOW').at(-1).text,more);
});
test('a table that is not at the very end, or does not follow a finished sentence, is not the closing',()=>{
  const small=table(['示例市教育局'],['2026年11月8日']), fields=q=>q.blocks.filter(b=>b.cell&&b.disposition==='FIELD').length;
  assert.equal(fields(parse(usual,small)),2);
  assert.equal(fields(parse(usual,small,body(long))),0); assert.equal(fields(parse(usual,body('各单位联系时间'),small)),0);
});
test('a lead-in with a colon is not offered as the addressee',()=>{
  const q=parse(title('示例承诺书'),blank,para('本单位郑重承诺：'),body('1.'+long),body('2.'+more),closing);
  assert.ok(!asked(q).includes('addressee')); assert.deepEqual(texts(q,'addressee'),[]);
});
test('joint letterheads and long rows of units do not pass for running text',()=>{
  const red=t=>para(t,'left',26,{red:true});
  const joint=parse(red('示例县人民政府财政局'),red('示例县农业农村局'),red('示例县发展和改革委员会　　文件'),red('示例县林业和草原局'),right('签发人：王小明'),right('会签人：李小红'),right('赵小军'),right('孙小文'),para('示财字〔2026〕12号　　　　　　　　　　钱小武'),title('关于印发《示例资金管理细则》的通知'),blank,para('各乡（镇、场）、县直各有关单位：'),body(long),body(more),closing);
  assert.deepEqual([texts(joint,'doc_no'),texts(joint,'addressee')],[['示财字〔2026〕12号'],['各乡（镇、场）、县直各有关单位：']]);
  const q=parse(usual,body('联系电话：示例区教育局教师股　0000-1234567。'),para('示例市示例区委组织部　　示例市示例区人力资源和社会保障局　　示例市示例区教育局'),right('2026年11月8日'));
  assert.equal(q.blocks.filter(b=>b.disposition==='FLOW').at(-1).text,more);
});
