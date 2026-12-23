// 先看哪几行是一块、各项先后对不对得上，再定每一行是什么。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {openDoubts,pick} from './lib/review.js';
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
