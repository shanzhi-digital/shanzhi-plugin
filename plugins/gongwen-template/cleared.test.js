// 默认清除不能清过头：说不准是不是附件时要问，版记、签批表和写明的标记不能跟着清掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {answer,openDoubts,overview,pick} from './lib/review.js';
import {change} from './lib/edit.js';
const para=(t,align='left',size=16)=>'<w:p><w:pPr><w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), right=t=>para(t,'right'), blank='<w:p/>';
const table=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。';
const usual=[title('关于开展示例工作的通知'),blank,para('各示例单位：'),para(long),para(more)], closing=[blank,right('示例市教育局'),right('2026年11月8日')];
const parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const item=(q,name)=>overview(q).items.find(x=>x.item===name), body=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text);
const find=(q,text)=>q.blocks.find(b=>b.text.includes(text)), take=(q,r)=>({...q,...r});
const closed=(q,why)=>{ assert.equal(item(q,'signer').text,'示例市教育局',why); assert.equal(item(q,'date').text,'2026年11月8日',why); };

test('a glossary inside the body, or before the closing, does not swallow what follows',()=>{
  const before=parse(usual,title('名词解释',16),para('1.示例词：'+more),para('2.示例词：'+more),closing);
  closed(before,'名词解释后面还有落款');
  const middle=parse(title('示例工作方案'),blank,para('一、总体要求'),para(long),para('名词解释'),para('示例词：'+more),para('二、主要任务'),para(more),para('三、保障措施'),para(long),closing);
  closed(middle,'名词解释后面接着编号'); assert.equal(body(middle).at(-1),long); assert.ok(body(middle).includes('三、保障措施'));
  // 排在最后、自己从头编号的，仍旧算附在后面的说明。
  const last=parse(title('示例单位2026年部门决算'),blank,para('一、单位概况'),para(long),para('二、收支情况'),para(more),title('名词解释',22),para('一、财政拨款收入：'+more),para('二、其他收入：'+more));
  assert.equal(find(last,'财政拨款收入').old,'appendix');
});
test('attachment names without numbers or with punctuation still leave the closing alone',()=>{
  for(const names of [['示例工作任务清单','示例工作联系表'],['1.示例工作任务清单；','2.示例工作联系表。'],['1.示例工作任务清单','2.示例工作联系表']])
    closed(parse(usual,para('附件：'),names.map(t=>para(t)),closing),names.join());
  closed(parse(usual,para('附件：'),para('1.示例工作任务清单'),para('2.示例工作联系表'),para('特此通知。'),closing),'特此通知');
});
test('a date inside cleared text is always asked when nothing closes the document before it',()=>{
  const q=parse(usual,para('附件'),title('示例工作任务清单'),para(long),para(more),para(long),para(more),right('示例市教育局'),right('2026年11月8日'));
  const [asked]=openDoubts(q); assert.equal(asked.item,'date'); assert.match(asked.reason,/清除的旧内容里却有/);
  // 认回日期时，上面的落款一起认回来，附件其余部分仍旧清除。
  const fixed=take(q,answer(q,asked.id,0)); closed(fixed); assert.equal(find(fixed,'任务清单').old,'appendix'); assert.deepEqual(openDoubts(fixed),[]);
  // 前面已经落款的，附件自己的日期不再问。
  const own=parse(usual,closing,para('附件'),title('示例工作任务清单'),para(long),para(more),para(long),para(more),right('示例市教育局'),right('2026年10月8日'));
  assert.deepEqual(openDoubts(own),[]);
});
test('a name in book-title marks starts an attachment only after the closing or in a covering notice',()=>{
  const report=parse(title('2026年示例工作总结'),blank,para('市人民政府：'),para('今年以来，我局按照《示例工作管理办法》要求开展工作，现将有关情况总结如下，请予审阅。'),title('示例工作管理办法',16),para(long),para(more),closing);
  closed(report,'正文里的小标题'); assert.equal(body(report).at(-1),more);
  const rules=parse(title('示例工作条例'),blank,para('为贯彻落实有关要求，我市组织制定了《示例工作条例》，现予公布，请认真遵照执行。'),blank,title('示例工作条例'),blank,title('第一章 总则',16),para('第一条 '+long),title('第二章 附则',16),para('第二条 '+more));
  assert.ok(openDoubts(rules).length,'整部条例不能不声不响地清掉');
  const notice=parse(title('关于印发《示例工作管理办法》的通知'),blank,para('各示例单位：'),para('现将《示例工作管理办法》印发给你们，请认真贯彻执行，执行中的问题请及时反馈。'),closing,title('示例工作管理办法'),para('第一条 '+long),para('第二条 '+more));
  assert.equal(find(notice,'第一条').old,'appendix'); closed(notice);
});
test('a title after the table of contents stays the title',()=>{
  const q=parse(title('目录',16),para('一、总体要求'),para('二、主要任务'),blank,title('关于开展示例工作的实施方案'),blank,para('一、总体要求'),para(long),para('二、主要任务'),para(more),closing);
  assert.equal(item(q,'title').text,'关于开展示例工作的实施方案'); closed(q); assert.deepEqual(body(q),['一、总体要求',long,'二、主要任务',more]);
});
test('marks written by the user in a table survive choosing where the body starts',()=>{
  const base=parse(usual,table(['项目','金额'],['{{项目名称}}','{{金额}}']),closing), marks=q=>q.blocks.filter(b=>b.cell&&b.disposition==='FIELD').map(b=>b.text);
  assert.deepEqual(marks(base),['{{项目名称}}','{{金额}}']);
  assert.deepEqual(marks(take(base,pick(base,'body_start',[find(base,long).id]))),['{{项目名称}}','{{金额}}']);
});
test('approval tables and the imprint after an attachment are not cleared with it',()=>{
  const old=[para('附件'),title('示例工作任务清单'),para(long)];
  const approval=parse(usual,closing,old,table(['审核意见',''],['领导签字','']));
  assert.ok(approval.blocks.filter(b=>b.cell).every(b=>!b.drop&&b.old!=='appendix'));
  assert.equal(find(approval,'任务清单').old,'appendix');
  const imprint=parse(usual,closing,old,para('抄送：市委办公室，市人大常委会办公室。'),para('示例市教育局办公室'),para('2026年11月8日印发'));
  for(const t of ['抄送','教育局办公室','印发']) assert.notEqual(find(imprint,t).old,'appendix',t);
});
test('switching to one by one and back keeps the chosen end of the body',()=>{
  let q=parse(usual,table(['序号','名称'],['1','示例']),para(long),para('联系人：'+more),closing);
  q=take(q,pick(q,'body_end',[find(q,'联系人').id])); const picked=q.picks.body_end;
  assert.ok(picked);
  q=take(q,answer(q,'body_text',null)); assert.deepEqual(q.picks.body_end,picked);
  q=take(q,answer(q,'body_text',0)); assert.deepEqual(q.picks.body_end,picked);
  assert.equal(find(q,'联系人').old,'body');
});
test('content handled one by one is not asked about again as a whole',()=>{
  let q=parse(usual,closing,para('附件'),title('示例工作任务清单'),para(long),para(more));
  q=take(q,answer(q,'appendix_text',null));
  assert.deepEqual(openDoubts(q),[]); assert.equal(find(q,'任务清单').disposition,'REVIEW');
  // 重新指定以后已经没有附件了，就不再提它。
  const none=parse(usual,closing,para('附件'),para(more)), itemised=take(none,answer(none,'appendix_text',null));
  assert.ok(overview(itemised).cleared.length);
  assert.deepEqual(overview({...itemised,blocks:itemised.blocks.filter(b=>!b.text.includes('附件')&&b.apart!=='appendix')}).cleared,[]);
});
test('the note on cleared text says where it starts and what it is',()=>{
  const q=parse(usual,table(['序号','名称']),closing,para('附件'),title('示例工作任务清单'),para(long)), [first,second]=overview(q).cleared.map(x=>x.text);
  assert.equal(first,'已清除旧正文里的表格。模板只留文字，要用表格请改为逐段处理');
  assert.match(second,/从「附件」开始/);
});
test('the note about a table goes away once the table is kept, and is said only once',()=>{
  const q=parse(usual,table(['序号','名称']),closing), note=x=>overview(x).cleared.map(c=>c.text).join();
  assert.match(note(q),/要用表格请改为逐段处理/); assert.equal(item(q,'body').hint,undefined);
  assert.doesNotMatch(note(change(q,q.blocks.filter(b=>b.cell).map(b=>({id:b.id,disposition:'KEEP'})))),/表格/);
});
