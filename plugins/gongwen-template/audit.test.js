// 独立审查查出的问题：认错的、字段串在一起的、旧内容不声不响留下的、一行怪字让导入卡住的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {change} from './lib/edit.js';
import {answer,openDoubts,overview,pick} from './lib/review.js';
import {readZip} from './lib/zip.js';
const para=(t,align='left',size=16,indent=0,extra='')=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+extra+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,640), left=t=>para(t), right=t=>para(t,'right'), blank='<w:p/>';
const table=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')], notice=(...mid)=>[title('关于开展示例工作的通知'),blank,left('各有关单位：'),body(long),body(more),...mid];
const parse=(...rows)=>parseDocx(fixture(rows.flat(9).join(''))), at=(q,t)=>q.blocks.find(b=>b.text===t), slot=(q,t)=>at(q,t).slots[0];
const field=(q,k)=>q.blocks.filter(b=>b.slots.some(s=>s.key===k)).map(b=>b.text), flow=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text);
const asked=(q,item)=>openDoubts(q).filter(d=>d.items.includes(item)), on=(q,r)=>{assert.ok(r&&!r.failed,JSON.stringify(r?.failed)); return {...q,...r};};
const put=(q,item,...ts)=>on(q,pick(q,item,ts.map(t=>(q.blocks.find(b=>b.id===t)||at(q,t)).id)));
// 没定下来的都清掉以后，母版里还剩哪些字。
const master=q=>{const rest=q.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'})), c=compileTemplate(rest.length?change(q,rest):q); return {c,text:[...readZip(c.cleanDocx)].map(([,x])=>x.toString()).join('\n')};};

test('a unit named above a notice period does not make it the date of the document',()=>{
  for(const unit of ['拟录用单位：示例管理局','实施机构：示例培训中心','项目实施单位：示例市法院','被许可单位：示例有限公司']){
    const day='公示时间：2026年10月26日', q=parse(title('关于拟录用人员的公示'),blank,body(long),body(unit),body(day),body(more),closing);
    assert.deepEqual(field(q,'date'),['2026年11月8日'],unit); assert.deepEqual(flow(q),[long,unit,day,more],unit);
  }
  // 单位就是落款、下面写着公告时间的，照旧。
  assert.deepEqual(field(parse(title('关于示例事项的公告'),blank,body(long),body(more),blank,left('公告单位：示例管理局'),left('公告时间：2026年10月26日')),'date'),['公告时间：2026年10月26日']);
});
const standard=[left('ICS 65.020'),left('CCS B 05'),title('示例市地方标准',26),left('DB0000/T 88—2026'),title('示例育苗技术规范',26),title('前言'),body('本文件按照GB/T 1.1—2020的规定起草。'),body('1 范围'),body('本文件规定了示例育苗的技术要求。'),body('2 规范性引用文件'),body('下列文件中的内容通过文中的规范性引用而构成本文件必不可少的条款。'),body('3 术语和定义'),body(long)];
test('a notice that carries a standard or a tender file is still a notice',()=>{
  const kind=q=>asked(q,'kind').map(d=>d.reason).join();
  for(const [name,say] of [['关于印发示例育苗技术规范的通知','现将示例育苗技术规范印发给你们，请认真遵照执行。'],['关于批准发布示例市地方标准的公告','现批准发布示例育苗技术规范，自发布之日起实施。'],['关于公开征求示例育苗技术规范意见的函','现将征求意见稿发给你们，请于月底前反馈意见。']])
    for(const mark of [[left('附件1')],[left('附件')],[blank]]) for(const end of [[],closing]){
      const q=parse(title(name),blank,body(say),end,mark,standard); assert.equal(q.structure.nature,undefined,name); assert.doesNotMatch(kind(q),/不是公文/,name);
    }
  assert.equal(parse(standard,Array.from({length:6},()=>body(more))).structure.nature,'standard');
  const seal=[right('供应商（盖章）：'),right('日期：　年　月　日')], set=[title('示例项目比选文件',26),['第一章　比选公告','第二章　供应商须知','第三章　采购需求','第四章　评审办法','第五章　响应文件格式'].map(t=>[title(t,18),Array.from({length:6},()=>[body(long),body(more)])]),title('报价表',18),body(long),seal,title('法定代表人授权委托书',18),body(long),seal];
  assert.equal(parse(set).structure.nature,'tender');
  for(const end of [[],closing]) assert.equal(parse(title('关于印发示例项目比选文件的通知'),blank,left('各有关单位：'),body(long),end,left('附件1'),set).structure.nature,undefined);
});
test('a form name after the text is not the masthead, one that opens the file is',()=>{
  const name='王小明离职审批表', q=parse(notice(title(name,16)),closing);
  assert.notEqual(at(q,name).disposition,'KEEP'); assert.doesNotMatch(master(q).text,/王小明/);
  for(const own of ['王小明离职审批表','示例项目用地登记表']) assert.notEqual(at(parse(title(own),table(['姓名',''],['事由',''])),own).role,'red_head',own);
  for(const own of ['发文审批单','示例局公文处理单','用印审批表']) assert.deepEqual([at(parse(title(own),table(['姓名',''],['事由',''])),own).disposition],['KEEP'],own);
});
test('each party to an agreement fills in its own date',()=>{
  const lines=['甲方（盖章）：','时间：2026年12月3日','乙方（盖章）：','时间：2026年12月6日'], q=parse(title('示例合作协议'),blank,Array.from({length:3},()=>[body(long),body(more)]),blank,lines.map(left));
  assert.equal(slot(q,lines[1]).key,'date'); assert.notEqual(slot(q,lines[3]).key,'date'); assert.match(slot(q,lines[3]).label,/^成文日期（乙方）$/);
  assert.deepEqual([slot(q,lines[3]).policy,overview(q).items.find(x=>x.item==='date').count],['user_only',2]);
  const {c}=master(q); assert.equal(c.manifest.fields.filter(f=>/日期/.test(f.label)).length,2);
  // 改名、清掉其中一处，另一处的设置不受影响，也不会并回去。
  let own=change(q,[{id:at(q,lines[3]).id,disposition:'FIELD',label:'对方签字日期'}]); assert.deepEqual([slot(own,lines[1]).label,slot(own,lines[3]).label],['成文日期','对方签字日期']);
  own=change(own,[{id:at(q,lines[1]).id,disposition:'REMOVE'}]); assert.equal(slot(own,lines[3]).label,'对方签字日期');
  assert.ok(put(q,'date',lines[1],lines[3]).picks.date.length===2);
  // 空着等两方各自填的也一样，联合发文写着同一天的仍是一处。
  const day='　　年　　月　　日', empty=parse(title('示例委托书'),blank,Array.from({length:3},()=>[body(long),body(more)]),blank,left('委托单位（盖章）：'),right(day),left('受托单位（盖章）：'),right(day)), dates=empty.blocks.filter(b=>b.text===day);
  assert.equal(new Set(dates.map(b=>b.slots[0].key)).size,2);
  const joint=parse(notice(),blank,right('示例市教育局'),right('2026年11月8日'),right('示例市财政局'),right('2026年11月8日')); assert.deepEqual([...new Set(joint.blocks.filter(b=>b.text==='2026年11月8日').map(b=>b.slots[0]?.key))],['date']);
});
test('cells the person has set apart are never joined again',()=>{
  let q=parse(title('示例登记表'),table(['单位','示例甲局'],['单位','示例甲局']),blank,table(['单位','示例甲局'])); const [a,b,c]=q.blocks.filter(x=>x.cell&&x.slots.length).map(x=>x.id), of=id=>q.blocks.find(x=>x.id===id).slots[0];
  q=change(q,[{id:a,disposition:'FIELD',label:'报送单位',required:true,policy:'user_only'}]); q=change(q,[{id:b,disposition:'FIELD',label:'接收单位',required:false,policy:'model'}]);
  assert.deepEqual([of(a).label,of(b).label,of(c).label],['报送单位','接收单位','报送单位']);
  q=change(q,[{id:a,disposition:'REMOVE'}]);
  assert.notEqual(of(b).key,of(c).key); assert.deepEqual([of(b).label,of(b).required,of(b).policy],['接收单位',false,'model']); assert.deepEqual([of(c).label,of(c).required,of(c).policy],['报送单位',true,'user_only']);
});
test('a spare cell brought back keeps the way of filling the person chose',()=>{
  let q=parse(title('示例登记表'),table(...Array.from({length:14},()=>['姓名','']))); const i=q.blocks.findIndex(b=>b.spare), id=q.blocks[i].id, name='字段'+(i+1), chosen={label:name,required:true,policy:'user_only'};
  q=change(q,[{id,disposition:'FIELD',slots:[chosen],...chosen}]); const s=q.blocks[i].slots[0];
  assert.deepEqual([s.label,s.required,s.policy],['姓名（第 13 行）',true,'user_only']);
});
test('a date line pointed at as the signature can be pointed back',()=>{
  for(const line of ['日期：2026年9月2日','成文日期：','    2026年9月2日','2026年9月2日']){
    const first=parse(notice(),blank,right('示例市教育局'),right(line)), q=put(put(first,'signer',line),'date',line);
    assert.deepEqual(q.picks.date,[at(q,line).id],line); assert.equal(q.picks.signer,undefined,line); assert.equal(slot(q,line)?.key,'date',line); assert.match(q.warnings.join(),/落款.*作废/,line);
    assert.ok(master(q).c.manifest.fields.some(f=>f.key==='date'),line);
  }
  // 单位和日期写在一行、签名栏带着日期的，两项可以是同一行。
  const line='示例市教育局　2026年9月2日', q=put(put(parse(notice(),blank,right(line)),'signer',line),'date',line); assert.deepEqual([q.picks.signer,q.picks.date],[[at(q,line).id],[at(q,line).id]]);
});
test('every place pointed at before and given up is told',()=>{
  const last='请于月底前报送办公室。', first=parse(notice(body(last)),closing);
  let q=put(put(first,'body_end',last),'signer',last); assert.equal(q.picks.body_end,undefined); assert.match(q.warnings.join(),/正文结尾.*作废/);
  q=put(put(put(first,'body_start',long),'body_end',last),'signer',more); assert.equal(q.picks.body_end,undefined); assert.match(q.warnings.join(),/正文结尾.*作废/);
  // 位置没有变的不说。
  q=put(put(first,'body_end',last),'signer','示例市教育局'); assert.doesNotMatch(q.warnings.join(),/作废/);
});
