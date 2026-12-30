// 独立审查查出的问题：认错的、字段串在一起的、旧内容不声不响留下的、一行怪字让导入卡住的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,agree} from './fixtures.js';
import {fingerprints,parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {change} from './lib/edit.js';
import {answer,hints,openDoubts,overview,pick} from './lib/review.js';
import {readZip} from './lib/zip.js';
import {knownColumn} from './lib/columns.js';
import {judge,plainHead,unsure} from './lib/kept.js';
import {unsaid} from './lib/ledger.js';
import {checkTemplate} from './lib/verify.js';
import {blankClosing,contentNotes} from './lib/content.js';
import {harmonize} from './lib/structure.js';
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
const control=(name,text,key='alias')=>'<w:sdt><w:sdtPr><w:'+key+' w:val="'+name+'"/></w:sdtPr><w:sdtContent>'+para(text)+'</w:sdtContent></w:sdt>', marks=[para('{{标题}}'),para('{{正文}}')];
test('a control named after the old text never names a field',()=>{
  for(const [name,text,key] of [['本次审议同意王小明晋升','本次审议同意王小明晋升'],['关于将王小明调离示例组的决定','关于将王小明调离示例组的决定','tag'],['王小明','（略）'],['示例市甲项目二期','示例市甲项目二期工程'],['OldAuthorWang','OldAuthorWang','tag'],['王小明的联系电话','（略）']]){
    const q=parse(control(name,text,key),marks), s=q.blocks[0].slots[0]; assert.match(s.label,/^待命名栏目1$/,name); assert.match(q.warnings.join(),/1 个内容控件.*待命名栏目/,name);
    const {c,text:out}=master(q); assert.ok(![out,JSON.stringify(c.manifest),JSON.stringify(c.bindings)].some(x=>x.includes(name)),name);
    // 用户改了名就不再提。
    assert.equal(slot(change(q,[{id:q.blocks[0].id,disposition:'FIELD',label:'示例事项'}]),text).label,'示例事项');
  }
  // 说得清是栏目名的照旧，编号里不带控件自己的名字。
  for(const [name,text] of [['事项','旧事项'],['联系电话','（略）'],['会议主题','示例会议'],['经办人','王小明'],['姓名','姓名']]) assert.equal(parse(control(name,text),marks).blocks[0].slots[0].label,name);
  // 英文的名称说不清是栏目还是人名，中文英文一个规矩。
  const tag=parse(control('ProjectOwner','（略）','tag'),marks).blocks[0].slots[0]; assert.equal(tag.label,'待命名栏目1'); assert.doesNotMatch(tag.key,/Owner/);
  // 来样作者自己写的标记照旧。
  assert.deepEqual(parse(para('{{ProjectOwner}}'),marks).blocks[0].slots.map(s=>[s.key,s.label]),[['ProjectOwner','ProjectOwner']]);
});
test('short words beside a mark are listed or refused, never left without a word',()=>{
  const dated='<w:p><w:r><w:t>同意王小明离职。</w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="日期"/></w:sdtPr><w:sdtContent><w:r><w:t>2026年1月2日</w:t></w:r></w:sdtContent></w:sdt></w:p>';
  assert.equal(parse(dated,marks).blocks[0].disposition,'REVIEW'); assert.throws(()=>compileTemplate(agree(parse(dated,marks))),{code:'RESIDUE',message:/同意王小明离职/});
  // 说不清的整段先放着，列进「不会出现在新公文里」，用户说留才留，留的时候再列一遍。
  const beside=t=>{const q=parse(para(t),marks); if(q.blocks[0].disposition==='REVIEW') assert.ok(unsaid(q).lines.some(x=>x.text===t.replace(/\s+/g,' ')),t); return (q.blocks[0].disposition==='REVIEW')+compileTemplate(agree(q)).notes.join();};
  assert.match(beside('经研究通过{{事项}}'),/^true.*核对.*经研究通过/); assert.match(beside('甲方案终止，{{事项}}'),/^true.*甲方案终止/);
  for(const t of ['{{发文代字}}第23号','第79期　{{发布日期}}','Amy Chen {{经办人}}','{{经办人}} amy@ab.cn','{{项目}} A4','根据《示例条例》，{{事项}}','{{事项}}（3份）']) assert.match(beside(t),/^true/,t);
  for(const t of ['关于{{事项}}的通知','（{{期号}}）','第{{期号}}期','{{部门}}：','特此{{文种}}','联系电话：{{电话}}','附件1：{{附件}}','1.{{事项}}','（一）{{事项}}','¥{{金额}}元','{{年}}年　　月　　日']) assert.equal(beside(t),'false',t);
});
test('an approval column that carries a name waits for the person, general ones stay',()=>{
  const q=parse(title('示例登记表'),table(['王小明审批意见','同意'],['姓名','示例甲'])); assert.equal(at(q,'王小明审批意见').disposition,'REVIEW'); assert.equal(at(q,'同意').disposition,'REMOVE'); assert.doesNotMatch(master(q).text,/王小明/);
  for(const name of ['审批意见','学校审批意见','项目实施单位意见签章','自然人签名或非自然人盖章','登记联络员签名：','入户教师签名','中心审核意见','院领导签字：','执委会审核意见','受让方签名：','经营者签名：','签名与日期','本人签名','申请人签名（盖章）','保管人签名'])
    assert.equal(at(parse(title('示例登记表'),table([name,'示例内容'],['姓名','示例甲'])),name).disposition,'KEEP',name);
});
const footer=body=>[{'word/footer1.xml':'<w:ftr '+ns+'>'+body+'</w:ftr>'},'<Relationship Id="ft" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'];
const feet=(...rows)=>parseDocx(fixture(marks.join(''),...footer(rows.flat().join(''))));
const mark=t=>'<w:r><w:fldChar w:fldCharType="'+t+'"/></w:r>', instr=t=>'<w:r><w:instrText xml:space="preserve">'+t.replace(/"/g,'&quot;')+'</w:instrText></w:r>', shown=t=>'<w:r><w:t>'+t+'</w:t></w:r>';
const page=mark('begin')+instr(' PAGE ')+mark('separate')+shown('2')+mark('end'), live='<w:p>'+page+'</w:p>';
test('a phone number in the footer is not a page number',()=>{
  for(const rows of [[para('值班电话：'),para('87654321'),live],[para('87654321')],[para('编号'),para('2026')],[para('1024'),live],['<w:p>'+shown('12345')+page+'</w:p>'],['<w:p>'+mark('begin')+instr(' PAGE ')+mark('separate')+shown('87654321')+mark('end')+'</w:p>']]){
    const q=feet(rows); assert.ok(q.blocks.some(b=>b.disposition==='REVIEW'&&/\d{4}/.test(b.text)),rows.join().replace(/<[^>]+>/g,' ')); assert.doesNotMatch(master(q).text,/87654321|1024|12345/);
  }
  for(const t of ['3','— 12 —','第 3 页 共 12 页','- 108 -','1024']) assert.deepEqual(feet(para(t)).blocks.filter(b=>b.text===t).map(b=>b.disposition),['KEEP'],t);
});
test('only plain page number formulas stay in the template',()=>{
  const code=(...x)=>'<w:p>'+mark('begin')+x.map(t=>t===page?page:instr(t)).join('')+mark('separate')+shown('3')+mark('end')+'</w:p>', kept=q=>/instrText/.test([...readZip(compileTemplate(q).cleanDocx)].find(([n])=>/footer/.test(n))[1].toString());
  for(const x of [[' IF ',page,' = 1 "13812345678" "" '],[' IF ',page,' = 1 "138 1234 5678" "" '],[' = ',page,' + 13812345678 '],[' = ',page,' + 0*1381*2345*678 '],[' IF ',page,' = 87654321 "" "第页" ']]){
    const q=feet(code(...x)); assert.doesNotMatch(master(q).text,/138|1381|8765/,x.filter(t=>t!==page).join()); assert.match(q.warnings.join(),/用公式算出来的页码/);
  }
  for(const x of [[' = ',page,' - 1 '],[' = ',page,' *2 - 1 '],[' IF ',page,' > 1 "— ',page,' —" "" '],[' IF ',page,' = 1 "" ',page],[' = INT((',page,' + 1)/2) ']]) assert.ok(kept(feet(code(...x))),x.filter(t=>t!==page).join());
});
test('clearing the old attachment in one go clears what was kept piece by piece',()=>{
  const name='王小明离职登记表', first=parse(notice(),closing,left('附件1'),title(name,16),body('本表由示例科室填写，一式两份。')); let q=on(first,answer(first,'appendix_text',null));
  q=change(q,[{id:at(q,name).id,disposition:'REMOVE'}]); q=change(q,[{id:at(q,name).id,disposition:'KEEP'}]); assert.equal(at(q,name).disposition,'KEEP');
  q=on(q,answer(q,'appendix_text',0)); assert.equal(at(q,name).disposition,'REMOVE'); assert.match(overview(q).cleared[0].text,/3 段文字/); assert.doesNotMatch(master(q).text,/王小明/);
  // 别处亲手定过的不受影响。
  let kept=change(first,[{id:at(first,more).id,disposition:'REMOVE'}]); kept=on(kept,answer(kept,'appendix_text',null)); kept=on(kept,answer(kept,'appendix_text',0)); assert.equal(at(kept,more).disposition,'REMOVE');
});
// 按占用的处理器时间算，机器忙的时候不会误报。
const spent=fn=>{const t=process.cpuUsage(); fn(); const {user,system}=process.cpuUsage(t); return (user+system)/1000;};
test('one odd line never holds the import up',()=>{
  const lines={没闭合的标记:'{{'+' '.repeat(100000)+'无闭合',一串没闭合的:'{{甲 '.repeat(20000),文号后面一长串空格:'青政发〔2026〕'+' '.repeat(100000)+'待核',文号加第:'青政发〔2026〕第'+' '.repeat(50000)+'第'+' '.repeat(50000)+'x',数字和逗号:'1,'.repeat(50000)+'。',数字和点:'1.'.repeat(50000)+'元x',一串逗号:'1'+','.repeat(100000)+'x',共印后面一长串空格:'共印5份'+' '.repeat(100000)+'x'};
  for(const [name,t] of Object.entries(lines)) assert.ok(spent(()=>parse(notice(body(t)),closing))<1000,name);
  // 每加一条正则，都在这里放一行中间隔着一长串空格的。栏目、联系信息要排在正文开头和结尾才轮得到它们看。
  const gap=' '.repeat(40000), rows={冒号后面:'时间：甲'+gap+'乙',名称后面:'时间'+gap+'乙',名称中间:'时'+gap+'间：甲',联系信息:'示例工作组联系人：王小明'+gap+'0000',编号中间:'第'+gap+'一条',编号后面:'第一条'+gap+'为了规范',画线:'联系人'+gap+'____'+gap+'x',段内编号:'第'+gap+'一'+gap+'条第'+gap+'二'+gap+'条',附件字样:'附件'+gap+'1',类别:'类别'+gap+'A'+gap+'类x'};
  for(const [name,t] of Object.entries(rows)) assert.ok(spent(()=>{ const q=parse(left(t),title('示例会议纪要'),para(t,'center'),body('地点：示例会议室'),body(t),body(long),body(long),closing,body(t)); openDoubts(q); hints(q); })<1000,name);
  // 列给用户看的几行、栏目名有没有混进内容，也不怕一长串空格。
  for(const t of ['示例附注'+' '.repeat(100000)+'x','示例'+' '.repeat(100000)+'：','  '.repeat(50000)+'示例：x']){ const q=on(parse(notice(),closing,para('示例附注一行')),'示例附注一行',{disposition:'FIELD',label:'附注'}),b=q.blocks.find(b=>b.text==='示例附注一行'),c=compileTemplate(q); Object.assign(b,{text:t}); b.slots[0].end=t.length; assert.ok(spent(()=>checkTemplate(q,c))<1500,t.slice(0,4)); assert.ok(spent(()=>unsaid({...q,blocks:q.blocks.map(x=>x===b?{...x,disposition:'REVIEW',slots:[]}:x)}))<300,t.slice(0,4)); }
  // 标记、控件旁边的字，控件的名称，红头，编译时也都要看。
  const beside={标记前面:'甲'+gap+'乙{{事项}}',标记后面:'{{事项}}（'+gap+'）'+gap+'x',编号和标记:'附件'+gap+'1'+gap+'：{{附件}}',一串顿号:'、'.repeat(40000)+'{{事项}}',一串括号:'（【'.repeat(20000)+'{{事项}}'};
  for(const [name,t] of Object.entries(beside)) assert.ok(spent(()=>{ const q=agree(parse(para(t),marks)); try{compileTemplate(q)}catch{} })<1000,name);
  for(const t of ['经办'+gap+'人','电话：'+gap+'x','xs'+gap+':a']) assert.ok(spent(()=>parse(control(t,'（略）'),marks))<1000,t.slice(0,3));
  assert.ok(spent(()=>{ plainHead('示例'+gap+'局'+gap+'x'); knownColumn('联系'+gap+'电话'+gap+'x'); plainHead('沈'+gap+'文件'); unsure('一'+gap+'、'+gap+'_'+gap+'x'); })<300);
  // 写法没变的照样认。
  assert.deepEqual(parse(para('{{ 事项 }}和{{\u3000部门：\u3000}}{{ }}{{甲{{乙}}'),marks).blocks[0].slots.map(s=>s.label),['事项','部门','乙']);
  for(const t of ['示政发〔2026〕5号','示政发〔2026〕第5号','示政发 〔 2026 〕 第 5 号']) assert.equal(slot(parse(para(t,'center'),notice(),closing),t).key,'doc_no',t);
  assert.deepEqual(fingerprints('合计1,234.5万元，另付¥300元,56亿元').sort(),['1,234.5万元','300元','56亿元','¥300元'].filter(x=>x!=='300元').sort());
});
test('wide tables and endless style chains are refused or read in time',()=>{
  const wide=n=>'<w:tbl><w:tr>'+('<w:tc>'+para('姓名')+'</w:tc><w:tc><w:p/></w:tc>').repeat(n)+'</w:tr></w:tbl>';
  assert.ok(spent(()=>assert.throws(()=>parse(wide(20000)),{code:'INVALID_DOCX',message:/超过一万段/}))<3000);
  const q=parse(title('示例登记表'),wide(4000)); assert.ok(q.blocks.reduce((n,b)=>n+(b.spot?.left.length||0),0)<200000);
  const chain='<w:styles '+ns+'>'+Array.from({length:8500},(_,i)=>'<w:style w:type="paragraph" w:styleId="S'+i+'"><w:name w:val="S'+i+'"/><w:basedOn w:val="S'+(i+1)+'"/></w:style>').join('')+'</w:styles>';
  assert.ok(spent(()=>parseDocx(fixture(marks.join(''),{'word/styles.xml':chain})))<1000);
  // 隔着几层继承来的隐藏照样算，首尾相接的样式不死循环。
  const hidden='<w:styles '+ns+'><w:style w:type="paragraph" w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="C"/></w:style><w:style w:type="paragraph" w:styleId="C"><w:basedOn w:val="A"/><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="D"><w:basedOn w:val="D"/></w:style></w:styles>';
  const texts=parseDocx(fixture(['A','B','D'].map(id=>'<w:p><w:pPr><w:pStyle w:val="'+id+'"/></w:pPr><w:r><w:t>示例'+id+'</w:t></w:r></w:p>').join('')+marks.join(''),{'word/styles.xml':hidden})).blocks.map(b=>b.text);
  assert.deepEqual(texts.filter(t=>t.startsWith('示例')),['示例D']);
});
test('ordinary words are not taken for somebody, and names before a department word are not kept in silence',()=>{
  const beside=t=>{const q=agree(parse(para(t),marks));try{return compileTemplate(q).notes.join();}catch(e){return e.code;}};
  for(const t of ['推荐高中生入党{{事项}}','聘任高级工为{{岗位}}','给予金融类{{事项}}','同意施工方为{{施工方}}','同意项目组的{{事项}}']) assert.match(beside(t),/核对/,t);
  for(const t of ['同意王小明离职{{日期}}','任命王小明为{{职务}}','同意欧阳小明辞职{{日期}}']) assert.equal(beside(t),'RESIDUE',t);
  // 正常的栏目名、写着提示语的控件不用改名。
  for(const [name,text] of [['批准人','（略）'],['批准文号','（略）'],['单位意见','（略）'],['是否同意','（略）'],['会议主题','请输入会议主题'],['会议主题','单击此处输入会议主题'],['会议主题','[请输入会议主题]'],['项目负责人姓名及联系方式','（略）']]) assert.equal(parse(control(name,text),marks).blocks[0].slots[0].label,name,name+text);
  assert.equal(parse(control('Title','Title'),para('{{正文}}')).blocks[0].slots[0].key,'title');
  for(const [name,text='（略）'] of [['审议事项'],['审议意见'],['决定事项'],['王小明离职'],['任命王小明'],['同意王小明离职'],['审议王小明晋升教授有关事项'],['示例市甲项目二期','示例市甲项目二期申请'],['王小明','[王小明]']]) assert.match(parse(control(name,text),marks).blocks[0].slots[0].label,/^待命名栏目/,name);
  const form=t=>{const q=parse(title(t),table(['姓名',''])); return [q.blocks[0].disposition,compileTemplate(change(q,q.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'})))).notes.join()];};
  for(const t of ['王小明科室请假审批表','王小明学院请假审批表','欧阳小明办公室用车审批表']){const [kind,notes]=form(t); assert.ok(kind==='REVIEW'||notes.includes(t),t);}
  for(const t of ['示例市教育局用印审批表','安徽大学公务接待审批表']) assert.deepEqual(form(t),['KEEP',''],t);
});
test('a form name that carries a matter can be saved, and is listed for the person',()=>{
  for(const t of ['示例科技学院产学研合作项目经费使用情况登记表','示例省“甲乙贷”金融扶持项目申请审批表','示例科技学院合作项目协议会签、审批表']){
    const q=parse(title(t),table(['姓名',''],['单位',''])); assert.equal(q.blocks[0].disposition,'KEEP',t); assert.match(compileTemplate(q).notes.join(),new RegExp(t));
  }
  // 固定保留一句完整的原话仍然不能保存。
  const q=parse(notice(),closing), old=at(q,long); assert.throws(()=>compileTemplate(change(q,[{id:old.id,disposition:'KEEP'}])),{code:'RESIDUE'});
});

// 外部复审查出的问题。
const parties=(a,b,...mid)=>[right('甲方（盖章）：'),right(a),mid,right('乙方（盖章）：'),right(b)], days=q=>q.blocks.filter(b=>b.slots.some(s=>s.family==='day'||s.key==='date')&&b.disposition==='FIELD').map(b=>b.slots.find(s=>s.family==='day'||s.key==='date'));
const signed='2026年5月1日', later='2026年5月2日', set=(q,t,more={})=>change(q,[{id:(q.blocks.find(b=>b.id===t)||at(q,t)).id,disposition:'FIELD',slots:[{...(q.blocks.find(b=>b.id===t)||at(q,t)).slots[0],...more}]}]), drop=(q,...ts)=>change(q,ts.map(t=>({id:(q.blocks.find(b=>b.id===t)||at(q,t)).id,disposition:'REMOVE'})));
test('an approval column that waits for the person can be settled',()=>{
  const q=parse(title('示例登记表'),table(['姓名',''],['王小明审核意见：','领导签字：'])), b=at(q,'王小明审核意见：'); assert.equal(b.disposition,'REVIEW'); assert.ok(!b.readOnly);
  assert.doesNotMatch(master(q).text,/王小明/); assert.match(master(change(q,[{id:b.id,disposition:'KEEP'}])).text,/王小明审核意见/); assert.ok(at(q,'领导签字：').readOnly);
  assert.equal(at(parse(title('示例登记表'),table(['姓名',''],['业务科审核意见：','领导签字：'])),'业务科审核意见：').disposition,'KEEP');
});
test('a control named like a mark is the same field',()=>{
  const q=parse(para('{{ProjectCode}}'),control('ProjectCode','请输入项目编号'),para('{{正文}}')), {c}=master(q);
  assert.deepEqual(c.manifest.fields.map(s=>s.key),['ProjectCode']); assert.deepEqual([...q.warnings],[]);
  // 控件正好套着标记的，不说名称不一致。
  assert.doesNotMatch(parse(control('ProjectCode','{{ProjectCode}}'),para('{{正文}}')).warnings.join(),/不一致/);
  // 自动起的名称让开来样里已有的标记。
  const two=parse(control('示例市甲项目结算','示例市甲项目结算'),para('{{待命名栏目1}}'),marks); assert.equal(new Set(two.blocks.flatMap(b=>b.slots.map(s=>s.key))).size,3); assert.equal(two.blocks[0].slots[0].label,'待命名栏目2');
});
test('a number in a named control of the text is a field, only page numbers are left out',()=>{
  const inline=(name,t)=>'<w:sdt><w:sdtPr><w:alias w:val="'+name+'"/></w:sdtPr><w:sdtContent>'+t+'</w:sdtContent></w:sdt>';
  for(const [name,t] of [['Budget','8700'],['Year','2024'],['StaffCount','356']]){
    const q=parse('<w:p>'+shown('{{项目}}（')+inline(name,shown(t))+shown('）')+'</w:p>',para('{{正文}}')); assert.deepEqual(q.blocks[0].slots.map(s=>s.label),['项目','待命名栏目1']); assert.ok(!master(q).text.includes(t),name);
  }
  assert.deepEqual(feet('<w:p>'+inline('BlockSdt1',shown('— 3 —'))+'</w:p>').blocks.at(-1).slots,[]);
  assert.deepEqual(parse('<w:p>'+inline('PageNo',page)+'</w:p>',marks).blocks[0].slots,[]);
});
test('a control whose name is its own text is never trusted, whatever it looks like',()=>{
  for(const [name,text] of [['请张海东报到','请张海东报到'],['【海桥拆除】','【海桥拆除】'],['海桥拆除','【海桥拆除】'],['张海东报到','请张海东报到'],['海桥拆除','请海桥拆除组到场']]) assert.match(parse(control(name,text),marks).blocks[0].slots[0].label,/^待命名栏目/,name+text);
  for(const text of ['请输入会议主题','请填写会议主题','[请选择会议主题]','单击此处输入会议主题','点击输入会议主题','在此输入会议主题','此处填写会议主题']) assert.equal(parse(control('会议主题',text),marks).blocks[0].slots[0].label,'会议主题',text);
});
test('numbers beside a mark and plain sentences in the next cell are listed',()=>{
  const notes=(...x)=>{const q=agree(parse(x,marks)); return compileTemplate({...q,blocks:q.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'KEEP',role:'label'}:b)}).notes.join();};
  for(const [t,say] of [['{{部门}} B-2024-6837','B-2024-6837'],['{{项目}} ¥8700','¥8700'],['{{项目}}（￥8）','8']]) assert.match(notes(para(t)),new RegExp('核对.*'+say),t);
  for(const t of ['第{{期号}}期','附件1：{{附件}}','1.{{事项}}','¥{{金额}}元']) assert.doesNotMatch(notes(para(t)),/核对/,t);
  assert.match(notes(para('{{项目}} A4')),/核对.*A4/);
  // 控件左边那一格也是一样：整个名称都认得才直接留下。
  for(const [t,how] of [['陈晴电话','REVIEW'],['旧港物流有限公司联系人','REVIEW'],['盗窃案金额','REVIEW'],['南桥工程预算','REVIEW'],['第23号意见','REVIEW'],['Amy 电话','REVIEW'],['联系电话','KEEP'],['检查内容','KEEP'],['项目负责人姓名','KEEP']]) assert.equal(parse(table([t,'{{事项}}']),marks).blocks[0].disposition,how,t);
  assert.match(notes(table(['本月解聘薛玉江','{{事项}}'])),/核对.*本月解聘薛玉江/); assert.match(notes(table(['王小明意见','{{事项}}'])),/王小明/);
  assert.doesNotMatch(notes(table(['项目预算','{{预算}}'],['合作单位','{{单位}}'],['主要内容','{{内容}}'],['申报理由','{{理由}}'])),/核对/);
});
test('a form name that opens with somebody going somewhere is left to the person',()=>{
  for(const t of ['张海东赴江南大学出差审批表','黄知远赴省教育厅出差审批表','王小明参加示例大学会议审批表','王小明调入示例市教育局审批表']) assert.equal(at(parse(title(t),table(['姓名',''],['部门',''])),t).disposition,'REVIEW',t);
  assert.equal(at(parse(title('示例大学公务接待审批表'),table(['姓名',''],['部门',''])),'示例大学公务接待审批表').role,'red_head');
});
test('a bar typed in the footer does not hide a phone number, nor does a formula',()=>{
  for(const rows of [[para('值班电话：'),'<w:p>'+shown('3256 | 7685 ')+page+'</w:p>'],['<w:p>'+mark('begin')+instr(' PAGE ')+mark('separate')+shown('3160|7650')+mark('end')+'</w:p>'],[para('值班电话：'),'<w:p>'+shown('3256 ')+page+'</w:p>']]) assert.doesNotMatch(master(feet(rows)).text,/3256|3160/);
  const whole=feet('<w:p>'+mark('begin')+instr(' IF ')+page+instr(' = 2 876-543-21 "" ')+mark('separate')+mark('end')+'</w:p>'); assert.doesNotMatch(master(whole).text,/876/);
});
test('settings stay with the paragraph they were given to',()=>{
  // 清掉甲方的日期，乙方不接着用甲方改过的名称。
  let q=parse(notice(parties(signed,later))); q=drop(set(q,signed,{label:'甲方签约日期',required:true}),signed);
  assert.deepEqual(days(q).map(s=>[s.key,s.label,s.required]),[['date','成文日期',false]]);
  // 再恢复，甲方的设置还在，乙方照旧。
  q=change(q,[{id:at(q,signed).id,disposition:'FIELD'}]); assert.deepEqual(days(q).map(s=>s.label),['甲方签约日期','成文日期（乙方）']);
  // 只有一处日期时改过的名称，重新指定位置时跟着走，后来又添一处也不丢。
  const one=set(parse(notice(closing,right('会签日期：'))),'2026年11月8日',{label:'签发日'}); assert.equal(days(one)[0].label,'签发日'); assert.equal(days(put(one,'date','示例市教育局'))[0].label,'签发日');
  const added=change(one,[{id:at(one,'会签日期：').id,disposition:'FIELD',label:'日期'}]); assert.ok(days(added).some(s=>s.label==='签发日'));
  // 表格里先清掉再单独恢复的一格，新设置只写到这一格。
  const farm='示例农场', two=parse(marks,table(['单位',farm],['单位',farm]),body(long),table(['单位',farm])), ids=two.blocks.filter(b=>b.text===farm).map(b=>b.id), of=(q,i)=>q.blocks.find(b=>b.id===ids[i]).slots[0];
  const back=set(drop(two,ids[0],ids[1]),ids[1],{label:'收货单位',policy:'user_only',required:true}); assert.equal(of(back,1).label,'收货单位'); assert.notEqual(of(back,2).label,'收货单位'); assert.notEqual(of(back,1).key,of(back,2).key);
  // 两处分别改成一样的名称，清掉别的格子以后还是两个字段。
  const farms=parse(marks,table(['单位',farm],['单位',farm]),body(long),table(['单位',farm],['单位',farm])), cells=farms.blocks.filter(b=>b.text===farm).map(b=>b.id), key=(q,i)=>q.blocks.find(b=>b.id===cells[i]).slots[0].key;
  const same={label:'承办单位',policy:'user_only',required:true}, both=set(set(farms,cells[1],same),cells[2],same); assert.notEqual(key(both,1),key(both,2)); const rest=drop(both,cells[0],cells[3]); assert.notEqual(key(rest,1),key(rest,2));
  // 没有另外设置的，恢复以后仍和原来那一处填一样的。
  const plain=change(drop(two,ids[0]),[{id:ids[0],disposition:'FIELD'}]); assert.equal(of(plain,0).key,of(plain,2).key);
});
test('bringing one of several like marks back does not undo the name given to the others',()=>{
  const mark='日期：{{日期}}'; let q=parse(notice(parties(mark,mark))); const ids=q.blocks.filter(b=>b.text===mark).map(b=>b.id);
  q=change(set(drop(q,ids[1]),ids[0],{label:'签约日期'}),[{id:ids[1],disposition:'FIELD'}]); assert.deepEqual(days(q).map(s=>s.label),['签约日期','签约日期']);
});
test('a name given while a field stood alone does not pass to the one brought back after it is cleared',()=>{
  let q=drop(parse(notice(parties(signed,later))),later); q=drop(set(q,signed,{label:'甲方签约日期',required:true}),signed); q=change(q,[{id:at(q,later).id,disposition:'FIELD'}]);
  assert.deepEqual(days(q).map(s=>[s.label,s.required]),[['成文日期',false]]);
  let t=drop(parse(marks,table(['单位','示例甲厂'],['单位','示例乙厂'])),'示例乙厂'); t=drop(set(t,'示例甲厂',{label:'供货单位'}),'示例甲厂'); t=change(t,[{id:at(t,'示例乙厂').id,disposition:'FIELD'}]);
  assert.doesNotMatch(slot(t,'示例乙厂').label,/供货/);
});
test('two parties never share a date, marked or not, full or not',()=>{
  for(const [a,b] of [['日期：{{日期}}',later],[signed,'日期：{{日期}}']]){const q=parse(notice(parties(a,b))), d=days(q); assert.equal(new Set(d.map(s=>s.key)).size,2,a); assert.equal(d[a.includes('{')?0:1].key,'date',a);}
  assert.equal(new Set(days(parse(notice(parties('日期：{{日期}}','日期：{{日期}}')))).map(s=>s.key)).size,1);
  const many=Array.from({length:10},(_,i)=>para('{{栏目'+'甲乙丙丁戊己庚辛壬癸'[i]+'}}')), blank='　　年　　月　　日', q=parse(para('{{标题}}'),many,left('委托单位：'),left(blank),left('受托单位：'),left(blank));
  assert.equal(days(q).length,1); assert.equal(master(q).c.manifest.fields.length,12); assert.match(q.warnings.join(),/先留空/); const spare=q.blocks.findLast(b=>b.text===blank); assert.equal(spare.disposition,'KEEP');
  // 用户要填的话还能改回来。
  const again=change(q,[{id:spare.id,disposition:'FIELD'}]); assert.equal(new Set(days(again).map(s=>s.key)).size,2); assert.doesNotMatch(again.warnings.join(),/先留空/);
});
test('the second date and signer are still known after they are renamed',()=>{
  const q=set(parse(notice(parties(signed,later))),later,{label:'乙方签字日期'}), {c}=master(q), s=c.manifest.fields.find(s=>s.label==='乙方签字日期'); assert.equal(s.key,'date_2');
  assert.ok(blankClosing(c.manifest,{date:'2027年1月1日'}).some(x=>x.key==='date_2')); assert.match(contentNotes({docType:'协议',manifest:c.manifest,fields:{date:'2027年1月1日'},bodyMarkdown:''}).join(),/乙方签字日期/);
  const many=parse(notice(right('示例市教育局'),right('示例市财政局'),right(signed))); assert.deepEqual(many.blocks.flatMap(b=>b.disposition==='FIELD'?b.slots:[]).filter(s=>s.family==='signer').map(s=>s.key),['signer','signer_2']);
});
test('a line with only a date gives up the signature it was pointed at',()=>{
  for(const t of ['成文日期　2026年4月30日','签发日期：2026年4月30日','出具日期：2026年4月30日']){let q=parse(notice(right('示例市教育局'),right(t))); q=put(put(q,'signer',t),'date',t); assert.deepEqual(q.picks.date,[at(q,t).id],t); assert.equal(q.picks.signer,undefined,t); assert.match(q.warnings.join(),/先前指定的落款/,t);}
  const both='示例市教育局　2026年4月30日', q=put(put(parse(notice(right(both))),'signer',both),'date',both); assert.deepEqual([q.picks.signer,q.picks.date],[[at(q,both).id],[at(q,both).id]]);
});
test('repeated words, thousands of numbers and a long blank never hold things up',()=>{
  for(const n of [20,24]) assert.ok(spent(()=>judge('现将'.repeat(n)+'甲_',true))<100); assert.ok(spent(()=>judge('现将'.repeat(20000)+'甲_',true))<1000);
  assert.ok(spent(()=>feet(Array.from({length:3000},()=>para('18')).join('')))<1500);
  const name='示政发〔2026〕7号 签发人：杨'+' '.repeat(20000)+'岸'; assert.ok(spent(()=>parse(para(name),notice(),closing))<400);
  assert.deepEqual(parse(para('示政发〔2026〕7号　　签发人：王 小明  '),notice(),closing).blocks[0].slots.map(s=>s.key),['doc_no','issuer_person']);
});
// 发布前那次独立审查：手改以后字段串在一起的几处。
test('one cell with two columns keeps the settings of each',()=>{
  const t='联系人：陈晴    电话：13856781234', q=parse(notice(),closing,table([t,'备注'])), b=at(q,t), keys=b.slots.map(s=>s.key);
  const names=x=>x.blocks.find(y=>y.id===b.id).slots.map(s=>[s.label,s.required]), next=change(q,[{id:b.id,disposition:'FIELD',slots:[{key:keys[0],label:'项目经办姓名',required:true}]}]);
  assert.deepEqual(names(next),[['项目经办姓名',true],['电话',false]]);
  // 重新识别、再改另一栏，都不动先改的那一栏。
  assert.deepEqual(names(put(next,'date','2026年11月8日')),names(next));
  const both=change(next,[{id:b.id,disposition:'FIELD',slots:[{key:next.blocks.find(y=>y.id===b.id).slots[1].key,label:'值班电话'}]}]); assert.deepEqual(names(both),[['项目经办姓名',true],['值班电话',false]]);
  // 清掉再改回来，一起送来的设置也只管自己那一栏。
  const back=change(change(q,[{id:b.id,disposition:'REMOVE'}]),[{id:b.id,disposition:'FIELD',slots:[{key:keys[1],label:'值班电话',required:true}]}]); assert.deepEqual(names(back),[['联系人',false],['值班电话',true]]);
});
test('each person who signs for issue has a field of their own, and only a person may fill it',()=>{
  const slots=q=>q.blocks.flatMap(b=>b.slots.filter(s=>/签/.test(s.label)).map(s=>[b.text.slice(s.start,s.end),s.label,s.key,s.policy,s.required]));
  const two=[['陈晴','签发人','issuer_person','user_only',true],['梁光','签发人2','issuer_person_2','user_only',true]];
  assert.deepEqual(slots(parse(right('签发人：陈晴'),right('签发人：梁光'),notice(),closing)),two);
  // 和文号写在一行的那一位也是签发人，不会变成会签人，更不会让模型来填。
  assert.deepEqual(slots(parse(left('晨公〔2026〕5号    签发人：陈晴'),right('签发人：梁光'),notice(),closing)),two);
  // 同一位写了两遍的是一个人。会签的人另算，也只许本人填。
  const q=parse(right('签发人：陈晴'),right('签发人：陈晴'),right('会签人：李小红'),left('示政字〔2026〕12号　　　　　　　　孙小文'),title('关于开展示例工作的通知'),blank,left('各有关单位：'),body(long),body(more),closing);
  assert.deepEqual(slots(q).map(s=>[s[1],s[3]]),[['签发人','user_only'],['签发人','user_only'],['会签人','user_only'],['会签人2','user_only']]);
  // 版头排在表格里的也一样。
  const boxed=slots(parse(table(['签发人：陈晴','签发人：梁光']),notice(),closing)); assert.deepEqual(boxed.map(s=>[s[1],s[3]]),[['签发人','user_only'],['签发人2','user_only']]);
  // 有一处改了名称，别的不跟着变；锁着的不能改成模型来填。
  const first=parse(right('签发人：陈晴'),right('签发人：梁光'),notice(),closing), next=change(first,[{id:at(first,'签发人：梁光').id,disposition:'FIELD',slots:[{key:'issuer_person_2',label:'乙方签发人',policy:'model'}]}]);
  assert.deepEqual(slots(next).map(s=>[s[1],s[3]]),[['签发人','user_only'],['乙方签发人','user_only']]);
});
test('a remark that was renamed is not shared by the next one when the letter is read again',()=>{
  let q=parse(notice(),closing,left('（会议期间有效）'),left('联系人：陈晴'),left('（此件主动公开）'));
  const labels=x=>['（会议期间有效）','（此件主动公开）'].map(t=>slot(x,t)).map(s=>[s.label,s.required]);
  assert.deepEqual(labels(q),[['附注',false],['附注2',false]]);
  q=set(q,'（会议期间有效）',{label:'有效期限',required:true}); q=put(q,'date','2026年11月8日');
  assert.deepEqual(labels(q),[['有效期限',true],['附注2',false]]); assert.equal(new Set(['（会议期间有效）','（此件主动公开）'].map(t=>slot(q,t).key)).size,2);
  assert.match(master(q).text,/note.*field_/s);
});
test('pointing at the start of the body leaves the lines pointed at before alone',()=>{
  for(const [item,line,key] of [['addressee','主送：各部门','addressee'],['doc_no','编号：原发总字第八号','doc_no']]){
    let q=parse(title('关于开展示例工作的通知'),left(line),left('会议时间：上午九点'),left('会议地点：一号厅'),body(long),body(more),closing);
    q=put(q,item,line); q=put(q,'body_start',long);
    assert.deepEqual(q.picks[item],[at(q,line).id],item); assert.equal(slot(q,line).key,key); assert.doesNotMatch(q.warnings.join(),/先前指定/); assert.deepEqual(flow(q),[long,more]);
  }
});
test('a question put aside for one place comes back once that place is taken away',()=>{
  const start=()=>parse(title('关于开展示例工作的通知'),blank,left('各有关单位：'),body(long),body(more),right('示例市教育局'),right('2026年8月12日'),right('2026年8月13日')), clear=q=>drop(put(q,'date','2026年8月12日'),'2026年8月12日');
  const straight=clear(start()), detour=clear(on(start(),pick(start(),'date',[])));
  assert.deepEqual(detour.picks.date,undefined); assert.equal(asked(straight,'date').length,1); assert.equal(asked(detour,'date').length,1);
});
test('names listed under an empty column are filled in there, and come back when that column is taken away',()=>{
  const names='陈晴、郭杰、刘西', q=parse(title('关于召开示例会议的通知'),left('各有关单位：'),left('会议时间：上午九点'),left('参会人员：'),left(names),left('会议地点：晴原'),body(long),body(more),closing);
  const host=at(q,'参会人员：'), s=host.slots[0]; assert.deepEqual([host.disposition,s.label,s.required,s.kind],['FIELD','参会人员',true,'multi']); assert.deepEqual([at(q,names).gone,at(q,names).into],['joined',host.id]);
  assert.match(master(q).text,/参会人员：<\/w:t>.*?⟦GWT:|参会人员：⟦GWT:/s); assert.equal(unsaid(q).total,0);
  const gone=change(q,[{id:host.id,disposition:'KEEP'}]); assert.equal(at(gone,names).disposition,'REVIEW'); assert.deepEqual(unsaid(gone).lines.map(x=>[x.text,x.open]),[[names,true]]);
});
test('numbers given to fields of the same name stay clear of the names written in the sample or chosen by the user',()=>{
  const all=q=>q.blocks.flatMap(b=>b.disposition==='FIELD'?b.slots.map(s=>s.label):[]), two=[left('联系人：陈晴'),left('联系人：梁光')], notes=[left('（会议期间有效）'),left('联系电话：13856781234'),left('（此件主动公开）')];
  // 来样里写着 {{联系人2}} {{附注2}} 的，自动编的往后排，不和它填成一样的内容。
  for(const [mark,rows,own] of [['{{联系人2}}',two,['联系人','联系人3']],['{{附注2}}',notes,['附注','附注3']]]){
    const q=parse(notice(),closing,left(mark),rows), slots=q.blocks.flatMap(b=>b.slots), keys=slots.filter(s=>own.concat(mark.slice(2,-2)).includes(s.label)).map(s=>s.key);
    assert.deepEqual([keys.length,new Set(keys).size],[3,3],mark);
  }
  for(const [name,rows] of [['联系人2',two],['附注2',notes],['签发人2',[left('签发人：陈晴'),left('签发人：梁光')]]]){
    const odd='备用说明一行', q=parse(notice(),closing,rows,left(odd)), next=change(q,[{id:at(q,odd).id,disposition:'FIELD',label:name}]);
    for(const x of [next,put(next,'date','2026年11月8日')]){ const list=all(x); assert.equal(new Set(list).size,list.length,list.join()); assert.equal(slot(x,odd).label,name); }
  }
});
test('changing one line never renumbers the units and people elsewhere, and what was first keeps its own settings',()=>{
  const base=(...rows)=>parse(left('{{标题}}'),left('{{正文}}'),...rows), told=q=>q.blocks.flatMap(b=>b.disposition==='FIELD'?b.slots.map(s=>s.label+(s.required?'':'?')):[]);
  const q=base(left('青禾发展局'),left('2026年4月3日'),left('原稿限本次使用{{备注}}')); assert.deepEqual(told(q),['公文标题','落款机关','成文日期']);
  // 只改了必填、没有改名称，也不把名称占住。
  const next=change(q,[{id:at(q,'原稿限本次使用{{备注}}').id,disposition:'FIELD',policy:'user_only',required:false}]); assert.deepEqual(told(next),['公文标题','落款机关','成文日期','备注?']); assert.equal(slot(next,'青禾发展局').key,'signer');
  // 前一位清掉以后，后一位排回第一，必填照它自己的来。
  const two=parse(left('签发人：马强'),left('签发人：陈澄'),left('{{标题}}'),left('{{正文}}')); assert.deepEqual(told(two),['签发人','签发人2','公文标题']);
  const one=change(two,[{id:at(two,'签发人：马强').id,disposition:'REMOVE'}]); assert.deepEqual([slot(one,'签发人：陈澄').key,slot(one,'签发人：陈澄').required],['issuer_person',true]);
  const units=['示例市教育局','示例市财政局'].map((text,i)=>({id:'b'+(i+1),part:'word/document.xml',text,node:{name:'w:p',children:[]},disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:0,end:6,required:true,policy:'user_only'}]})), seen=()=>units.filter(b=>b.disposition==='FIELD').map(b=>b.slots[0].label+(b.slots[0].required?'':'?'));
  harmonize(units); assert.deepEqual(seen(),['落款机关','落款机关2?']); units[0].disposition='REMOVE'; harmonize(units); assert.deepEqual(seen(),['落款机关']);
});
test('a number given to a field also stays clear of the name of a mark in the sample',()=>{
  const q=parse(left('签发人：马强'),left('签发人：陈澄'),left('{{标题}}'),left('{{正文}}'),left('{{签发人2}}')), all=q.blocks.flatMap(b=>b.disposition==='FIELD'?b.slots:[]);
  assert.deepEqual(all.map(s=>s.label),['签发人','签发人3','公文标题','签发人2']); assert.equal(new Set(all.map(s=>s.key)).size,4); assert.equal(slot(q,'签发人：陈澄').policy,'user_only');
});
test('two people or two columns on the line of the one who signs are each filled in their own place',()=>{
  const row=(a,gap,b)=>'<w:p>'+[a,gap,b].map(x=>'<w:r>'+(x.startsWith('<')?x:'<w:t xml:space="preserve">'+x+'</w:t>')+'</w:r>').join('')+'</w:p>', made=(...x)=>{const q=parse(row(...x),left('{{标题}}'),left('{{正文}}')), b=q.blocks[0]; assert.equal(b.spare,undefined); assert.doesNotMatch(q.warnings.join(),/超过 12 处/); return b.slots.map(s=>[s.label+(s.required?'':'?'),b.text.slice(0,s.start).split(/[\t\n]|\s{2,}/).length,b.text.slice(s.start,s.end)].join(' ').trim());};
  for(const gap of ['<w:tab/>','<w:br/>','　　　']){
    assert.deepEqual(made('签发人：郑方',gap,'会签人：陈骁'),['签发人 1 郑方','会签人? 2 陈骁'],gap); assert.deepEqual(made('签发人：郑方',gap,'签发人：钱航'),['签发人 1 郑方','签发人2 2 钱航'],gap);
    assert.deepEqual(made('会签人：陈骁',gap,'签发人：郑方'),['会签人? 1 陈骁','签发人 2 郑方'],gap); assert.deepEqual(made('签发人：郑方',gap,'联系电话：0000-1234567'),['签发人 1 郑方','联系电话? 2 0000-1234567'],gap);
    // 前面还写着文号的，也一样分开。
    for(const [next,label] of [['会签人：陈骁','会签人?'],['签发人：钱航','签发人2']]){ const q=parse(row('示字〔2026〕1号　　签发人：郑方',gap,next),left('{{标题}}'),left('{{正文}}')), b=q.blocks[0]; assert.deepEqual(b.slots.map(s=>s.label+(s.required?'':'?')+' '+b.text.slice(s.start,s.end)),['发文字号 示字〔2026〕1号','签发人 郑方',label+' '+next.slice(4)],gap+next); }
    // 空着的留在自己的栏目名后面，不会填到下一栏去。
    assert.deepEqual(made('签发人：',gap,'会签人：陈骁'),['签发人? 1','会签人? 2 陈骁'],gap); assert.deepEqual(made('签发人：郑方',gap,'签发人：'),['签发人 1 郑方','签发人2? 2'],gap);
  }
});
test('one person who signs in two places keeps the name and limits given, after either place is cleared',()=>{
  const q=parse(Array(49).fill(blank),left('签发人：胡森'),left('签发人：胡森'),left('{{标题}}'),left('{{正文}}'),left('南府发展局'),left('2026年5月7日')), both=x=>x.blocks.filter(b=>b.text==='签发人：胡森'), told=x=>both(x).filter(b=>b.disposition==='FIELD').map(b=>b.slots[0].label+(b.slots[0].required?'':'?')), body=q.blocks.find(b=>b.text==='{{正文}}').id;
  for(const [edited,cleared] of [[1,1],[0,1],[1,0]]){
    const named=change(q,[{id:both(q)[edited].id,disposition:'FIELD',label:'联发签发人',required:false}]); assert.deepEqual(told(named),['联发签发人?','联发签发人?']);
    const next=change(named,[{id:both(q)[cleared].id,disposition:'REMOVE'}]); assert.deepEqual(told(next),['联发签发人?']); assert.deepEqual(told(on(next,pick(next,'body_start',[body]))),['联发签发人?']);
  }
});
test('a line of marks alone that waits for the person is listed, cleared ones are not',()=>{
  for(const x of ['☐☐','√','……','×××']){
    const q=parse(left('{{标题}}'),left('{{正文}}'),left(x)), b=at(q,x); assert.equal(b.disposition,'REVIEW',x); assert.throws(()=>compileTemplate(q),{code:'REVIEW'}); const told=unsaid(q); assert.deepEqual([told.total,told.open,told.lines[0].text],[1,1,x]);
    const done=change(q,[{id:b.id,disposition:'REMOVE'}]); assert.equal(unsaid(done).total,0); compileTemplate(done);
  }
});
test('what is said of a whole line holds for every blank on it, a name only for the first',()=>{
  const words='外地协助 {{单位}} {{电话}} {{事由}}', q=parse(left('{{标题}}'),left('{{正文}}'),left(words)), b=at(q,words), told=x=>at(x,words).slots.map(s=>[s.label,s.policy,s.required]);
  assert.equal(b.disposition,'REVIEW');
  const next=change(q,[{id:b.id,disposition:'FIELD',policy:'user_only',required:false}]); assert.deepEqual(told(next),[['单位','user_only',false],['电话','user_only',false],['事由','user_only',false]]);
  assert.deepEqual(told(change(q,[{id:b.id,disposition:'FIELD',label:'协办单位',required:false}])).map(x=>[x[0],x[2]]),[['协办单位',false],['电话',false],['事由',false]]);
  // 一格一格改的，只改说到的那一格。
  assert.deepEqual(told(change(next,[{id:b.id,disposition:'FIELD',slots:[{key:b.slots[1].key,required:true}]}])).map(x=>x[2]),[false,true,false]);
});
test('a sentence the person agreed to keep beside a mark can be saved, dates and numbers in it still cannot',()=>{
  const made=(line,settle=true)=>{let q=parse(left('{{标题}}'),left('{{正文}}'),left(line),left('{{落款}}')); const b=at(q,line); if(settle)q=change(q,[{id:b.id,disposition:'FIELD',policy:'user_only',required:false}]); return {q,was:b.disposition,save:()=>{const c=compileTemplate(q); return {c,stops:checkTemplate(q,c).stops};}};};
  const long='请于{{截止日期}}前将有关材料报送至我单位办公室。', one=made(long), {c,stops}=one.save(); assert.equal(one.was,'REVIEW'); assert.deepEqual(stops,[]); assert.match(c.notes.join(),/请核对[^]*「前将有关材料报送至我单位办公室」/); assert.match(master(one.q).text,/前将有关材料报送至我单位办公室/);
  // 整句都说得清的，不用问也存得了。
  const plain=made('现将{{文件名称}}印发给你们，请结合实际认真贯彻执行。',false); assert.equal(plain.was,'FIELD'); assert.deepEqual(plain.save().stops,[]);
  // 没有人看过的，照旧不能存，说清是哪一句。
  const unseen=parse(left('{{标题}}'),left('{{正文}}'),left(long)); unseen.blocks=unseen.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'FIELD'}:b); assert.throws(()=>compileTemplate(unseen),{code:'RESIDUE',message:/「前将有关材料报送至我单位办公室」[^]*每次填写/});
  for(const [x,told] of [['请于{{截止日期}}前将有关材料报送至我单位办公室，联系电话13800001111。','13800001111'],['根据2024年3月5日会议要求，请于{{截止日期}}前将有关材料报送至我单位。','2024年3月5日'],['根据二〇二四年三月五日会议的有关要求，请于{{截止日期}}前报送。','根据二〇二四年三月五日']]) assert.throws(()=>made(x).save(),{code:'RESIDUE',message:new RegExp('「'+told+'[^]*日期、文号、号码或者金额')},x);
  // 同意的只是这一段，别处不同的旧句子留在母版里还是不行。
  const other='经研究决定由办公室牵头负责此项工作', two=change(parse(left('{{标题}}'),left('{{正文}}'),left(long),left(other+'{{备注}}')),[]); const mixed=change(two,[{id:at(two,long).id,disposition:'FIELD'}]); mixed.blocks=mixed.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'FIELD'}:b); assert.throws(()=>compileTemplate(mixed),{code:'RESIDUE',message:new RegExp(other)});
});
test('a line the person chose to keep, a table title or a column name, is not taken for old words at the last check',()=>{
  const save=q=>{const c=compileTemplate(q); return {text:master(q).text,notes:c.notes.join(),stops:checkTemplate(q,c).stops};};
  const keep=line=>{const q=parse(left('{{标题}}'),left('{{正文}}'),left(line),left('{{落款}}')), b=at(q,line); assert.equal(b.disposition,'REVIEW',line); return change(q,[{id:b.id,disposition:'KEEP'}]);};
  for(const line of ['2026年度专业技术人员考核情况登记表','专业技术人员年度考核情况统计表']){ const {text,notes,stops}=save(keep(line)); assert.deepEqual(stops,[],line); assert.match(text,new RegExp(line)); assert.match(notes,new RegExp('请核对[^]*「'+line+'」')); }
  // 点头的是表名，普通的话、带号码的照旧留不下来。
  for(const line of ['请各部门于本周五前报送预算调整文件','专业技术人员考核登记表13800001111表']) assert.throws(()=>compileTemplate(keep(line)),{code:'RESIDUE'},line);
  // 红头、栏目名在别处又写了一遍的，也不算旧原句。
  const head='示例市青禾区人民政府办公室文件', twice=parse(para(head,'center',36,0,'<w:color w:val="FF0000"/>'),left('{{标题}}'),left('{{正文}}'),left(head+'。请查收。')); assert.equal(at(twice,head).disposition,'KEEP'); assert.ok(twice.historical.has(head));
  assert.deepEqual(save(change(twice,twice.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'})))).stops,[]);
});
test('a form title is kept without asking only when it can be saved, one with a date or a name in it is asked about',()=>{
  const sheet=t=>parse(title(t),table(['标题','{{标题}}'],['部门',''],['事由','']),left('{{正文}}'));
  for(const t of ['2026年应届高校毕业生求职补贴（个人）申请审批表','物资按需调拨审批表']){ const q=sheet(t), {c,text}=master(q); assert.deepEqual([at(q,t).disposition,at(q,t).role],['KEEP','form_name'],t); assert.match(text,new RegExp(t)); assert.match(c.notes.join(),new RegExp('请核对[^]*「'+t+'」')); assert.deepEqual(checkTemplate(change(q,[]),c).stops,[],t); }
  for(const t of ['2026年3月5日应急物资审批表','二〇二六年三月五日应急物资审批表','应急物资审批表13800001111登记表','应急物资（张小波）审批表']){ const q=sheet(t); assert.equal(at(q,t).disposition,'REVIEW',t); assert.ok(unsaid(q).lines.some(x=>x.id===at(q,t).id&&!x.keep),t); assert.ok(master(q).c,t); }
});
test('a line set to be filled later takes the next number, the columns already recognized keep their names',()=>{
  const names=q=>q.blocks.flatMap(b=>b.disposition==='FIELD'?b.slots.filter(s=>/联系人/.test(s.label)).map(s=>[b.id,s.label,s.policy,s.required]):[]), told='联系人：陈晴　　联系电话：0000-1234567', fill=(q,id,more={})=>change(q,[{id,disposition:'FIELD',policy:'user_only',required:false,...more}]);
  for(const rows of [[left('联系人：'),closing,left(told)],[closing,left(told),left('联系人：')]]){
    const q=parse(notice(...rows)), known=at(q,told).id, bare=at(q,'联系人：').id, had=names(q); assert.deepEqual(had.map(x=>x.slice(0,2)),[[known,'联系人']]);
    const next=fill(q,bare), key=x=>x.blocks.find(b=>b.id===bare).slots[0].key; assert.deepEqual(names(next).sort(),[...had,[bare,'联系人2','user_only',false]].sort());
    // 再改别处、改必填，名称都不变。
    const later=change(change(next,[{id:next.blocks[1].id,disposition:'REMOVE'}]),[{id:bare,slots:[{key:key(next),required:true}]}]); assert.deepEqual(names(later).sort(),[...had,[bare,'联系人2','user_only',true]].sort());
    // 自己起了名称的，照用户说的。
    assert.equal(names(fill(q,bare,{label:'经办联系人'})).find(x=>x[0]===bare)[1],'经办联系人');
  }
});
test('words in a box anchored to a body paragraph are offered for clearing only, every button on the card can be saved',()=>{
  const boxed=(line,...words)=>para(line,'left',16,640).replace('</w:p>','<w:r><w:pict><v:shape><v:textbox><w:txbxContent>'+words.map(w=>left(w)).join('')+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>');
  const word='示例市人力资源和社会保障局办公室', sheet='示例市第一人民医院医务人员外出进修申请审批表', q=parse(boxed('',sheet),title('关于开展示例工作的通知'),blank,left('各有关单位：'),body(long),boxed(more,word),body(long),closing), [inside,apart]=[word,sheet].map(t=>unsaid(q).lines.find(x=>x.text===t)), save=x=>master(change(q,[x])).c;
  assert.deepEqual([inside.locked,inside.keep,apart.locked,apart.keep],[true,undefined,undefined,true]);
  assert.ok(save({id:inside.id,disposition:'REMOVE'})); assert.ok(save({id:apart.id,disposition:'KEEP'})); assert.ok(save({id:apart.id,disposition:'FIELD',policy:'user_only',required:false}));
  assert.throws(()=>save({id:inside.id,disposition:'KEEP'}),{code:'BAD_FLOW'});
});
