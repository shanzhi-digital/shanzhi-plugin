// 通用版式特征和「建议看一眼」。文字全部虚构，每条只说明一类版式，不对应某一份来样。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {readZip} from './lib/zip.js';
import {answer,hints,openDoubts,overview,pick} from './lib/review.js';
import {change} from './lib/edit.js';

const para=(text,align='left',size=16,{red=false,indent=0,extra=''}={})=>'<w:p><w:pPr>'+extra+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+
  (red?'<w:color w:val="FF0000"/>':'')+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+text+'</w:t></w:r></w:p>';
const table=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,{indent:640}), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。';
const parse=(...parts)=>parseDocx(fixture(parts.join('')));
const usual=[title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more)], closing=[blank,right('示例市教育局'),right('2026年11月8日')];
// 每一项认在哪几段。签名栏原样保留，也算落款。
const got=q=>{
  const text=f=>q.blocks.filter(f).map(b=>b.text.trim()), field=k=>text(b=>b.disposition==='FIELD'&&b.slots.some(s=>s.key===k||s.family===k)||b.role===k+'_continuation'), flow=text(b=>b.disposition==='FLOW'&&b.text.trim());
  return {title:field('title'),number:field('doc_no'),to:field('addressee'),signer:text(b=>b.role==='signer'&&['FIELD','KEEP'].includes(b.disposition)),date:field('date'),first:flow[0],last:flow.at(-1)};
};
const slot=(q,k)=>{const b=q.blocks.find(b=>b.disposition==='FIELD'&&b.slots.some(s=>s.key===k)),s=b?.slots.find(s=>s.key===k);return s&&b.text.slice(s.start,s.end);};
const reason=(q,item)=>hints(q).find(h=>h.item===item)?.reason;

test('a blank line separates two titles, an edition in brackets belongs to the title',()=>{
  const form=parse(title('示例行政执法文书'),blank,title('行政处罚决定书'),blank,body(long),body(more),...closing);
  assert.deepEqual(got(form).title,['行政处罚决定书']);
  for(const edition of ['（试行）','（2026—2030年）']) assert.deepEqual(got(parse(title('示例工作管理办法'),title(edition),blank,body(long),body(more))).title,['示例工作管理办法',edition]);
  assert.deepEqual(got(parse(title('示例工作管理办法'),title('（征求意见稿）'),blank,body(long),body(more))).title,['示例工作管理办法']);
});
test('a red headline is the title only when nothing else is',()=>{
  const red=t=>para(t,'center',36,{red:true});
  assert.deepEqual(got(parse(red('示例局党组会议纪要'),title('〔2026〕第3期',16),blank,body(long),body(more))).title,['示例局党组会议纪要']);
  assert.deepEqual(got(parse(red('示例局党组会议纪要'),title('〔2026〕第3期',16),blank,...usual)).title,['关于开展示例工作的通知']);
});
test('blank signature columns and labelled dates close a pledge',()=>{
  const pledge=parse(title('示例安全承诺书'),blank,body(long),body(more),blank,body('承诺单位（盖章）：'),body('实际控制人签字：'),body('主体企业负责人签字：'),right('承诺日期：    年  月  日'));
  assert.deepEqual([got(pledge).signer.length,got(pledge).date.length,got(pledge).last],[3,1,more]);
  assert.deepEqual(got(parse(title('示例健康承诺书'),blank,body(long),body(more),blank,right('承诺人：'),right('承诺时间：'))).date,['承诺时间：']);
  // 会议时间、截止时间说的是事情本身。
  assert.deepEqual(got(parse(...usual,body('会议时间：2026年12月3日'),body(more),...closing)).date,['2026年11月8日']);
});
test('a unit named after its column signs the notice, and only the name is replaced',()=>{
  const q=parse(title('示例注销登记公告'),blank,body(long),body('特此公告。'),body('公告单位：示例市登记中心'),body('公告时间：2026年11月8日'));
  assert.deepEqual([slot(q,'signer'),slot(q,'date'),got(q).last],['示例市登记中心','2026年11月8日','特此公告。']);
});
test('a date set beside another blank column leaves that column alone',()=>{
  const q=parse(title('示例体检承诺书'),blank,body(long),body(more),blank,body('报考人签字：'),body('紧急联系人电话：      2026年  月  日'));
  assert.equal(slot(q,'date').trim(),'2026年  月  日');
  assert.match(readZip(compileTemplate(q).cleanDocx).get('word/document.xml').toString(),/紧急联系人电话：/);
});
test('contact details followed by more text do not end the body',()=>{
  const q=parse(...usual,body('联系人：王某某'),body('地址：示例路1号'),body('请报名单位务必在规定时间内提交材料，逾期不再受理。'),...closing);
  assert.equal(got(q).last,'请报名单位务必在规定时间内提交材料，逾期不再受理。');
});
test('a list of attachments is body, the attachments themselves are cleared',()=>{
  const list=['附件：','1.示例任务分工表','2.示例进度安排表'], q=parse(...usual,...list.map(body),...closing);
  assert.deepEqual([got(q).last,got(q).signer],['2.示例进度安排表',['示例市教育局']]);
  assert.deepEqual(overview(q).cleared,[]);
  const issued=parse(title('关于印发《示例工作管理办法》的通知'),blank,para('各示例单位：'),body(long),title('示例工作管理办法'),title('第一章 总则',16),body('第一条 '+more),body('第二条 '+more));
  assert.deepEqual([got(issued).last,overview(issued).cleared.map(x=>x.id)],[long,['appendix_text']]);
  assert.equal(got(parse(...usual,title('名词解释'),body('1.示例词：'+more),body('2.示例词：'+more))).last,more);
});
test('a table of contents is cleared and the body starts at the real chapter',()=>{
  const chapters=['第一章 总则','第二章 附则'], q=parse(title('示例工作条例'),blank,title('目录',16),...chapters.map(t=>para(t)),blank,title(chapters[0],16),body('第一条 '+long),title(chapters[1],16),body('第二条 '+more));
  assert.deepEqual([q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).length,overview(q).cleared.map(x=>x.text)],[4,['已清除旧目录（3 段文字）']]);
  assert.deepEqual({...q,...answer(q,'contents_text',null)}.blocks.filter(b=>b.role==='contents').map(b=>b.disposition),['REVIEW','REVIEW','REVIEW']);
});
test('columns to fill in before the body are not the addressee',()=>{
  const q=parse(title('示例承租承诺书'),blank,para('承租方：'),para('法定代表人：'),para('联系电话：'),para('联系地址：'),blank,body(long),body(more),...closing);
  assert.deepEqual([got(q).to,got(q).first],[[],long]);
  assert.deepEqual(got(parse(title('关于示例同志任职的通知'),blank,para('各委办局、各单位：'),body('示例市人民政府决定：'),body(more),...closing)).to,['各委办局、各单位：']);
  assert.deepEqual(got(parse(title('关于示例同志任职的通知'),blank,body('示例市人民政府决定：'),body(more),...closing)).to,[]);
});
test('unfilled numbers in brackets are still document numbers',()=>{
  for(const n of ['第【待补：期号】期','编号：202641号','示例登记[年份]顺序号']) assert.deepEqual(got(parse(title(n,16),blank,...usual)).number,[n],n);
});
test('an ordinary document raises neither questions nor reminders',()=>{
  const q=parse(title('示政发〔2026〕18号',16),blank,...usual,...closing);
  assert.deepEqual([openDoubts(q),hints(q)],[[],[]]);
  assert.ok(overview(q).items.every(x=>!('hint' in x)));
});
test('reminders say what looks unusual and never block saving',()=>{
  const cases=[
    ['body_end',/后面还有表格/,parse(...usual,table(['序号','名称'],['1','示例']),...closing)],
    ['date',/没有找到成文日期/,parse(...usual,blank,right('示例市教育局'))],
    ['addressee',/主送机关.*没有找到/,parse(title('关于开展示例工作的通知'),blank,body(long),body(more),...closing)],
    ['body_end',/写在最后面/,parse(...usual,body('特此通知。'),body('本文书一式两份，一份留存备查，一份交申请人。'))],
    ['title',/不太像公文标题/,parse(title('示例市教育局'),blank,body(long),body(more),...closing)],
  ];
  for(const [item,text,q] of cases){
    assert.match(reason(q,item) || '',text);
    assert.ok(!openDoubts(q).some(d=>d.items.includes(item)));
    assert.ok(overview(q).items.find(x=>x.item===(item.startsWith('body_')?'body':item)).hint.match(text));
    assert.ok(compileTemplate(q).cleanDocx.length>0);
  }
});
test('a reminder goes away once the person has pointed at or changed that item',()=>{
  const q=parse(...usual,table(['序号','名称'],['1','示例']),...closing), end=q.blocks.find(b=>b.text===more).id;
  assert.ok(reason(q,'body_end'));
  assert.equal(reason({...q,...pick(q,'body_end',[end])},'body_end'),undefined);
  const bare=parse(title('示例市教育局'),blank,body(long),body(more),...closing), id=bare.blocks[0].id;
  assert.ok(reason(bare,'title'));
  assert.equal(reason(change(bare,[{id,disposition:'FIELD',label:'栏目'}]),'title'),undefined);
});
test('a mistaken result is noticed from its looks alone',()=>{
  const q=parse(title('示例市人民政府办公室'),title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),...closing);
  const as=(text,values)=>({...q,blocks:q.blocks.map(b=>b.text===text?{...b,slots:[],...values}:b)}), field=(k,role=k)=>({disposition:'FIELD',role,slots:[{key:k,label:k,start:0,end:4}]});
  const told=p=>[...hints(p).map(h=>h.item),...openDoubts(p).flatMap(d=>d.items)];
  assert.deepEqual(told(q),[]);
  assert.ok(told(as('关于开展示例工作的通知',{disposition:'REMOVE',role:'pre'})).includes('title'),'标题少认一行');
  assert.ok(told(as(long,field('note','subtitle'))).includes('body_start'),'正文首行当成标题说明');
  assert.ok(told(as(more,field('note'))).includes('body_end'),'正文末行当成附注');
  assert.ok(told(as('2026年11月8日',field('note'))).includes('date'),'日期当成附注');
});
