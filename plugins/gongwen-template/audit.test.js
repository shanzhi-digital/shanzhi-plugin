// 独立审查查出的问题：认错的、字段串在一起的、旧内容不声不响留下的、一行怪字让导入卡住的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns} from './fixtures.js';
import {fingerprints,parseDocx} from './lib/ooxml-parser.js';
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
  const tag=parse(control('ProjectOwner','（略）','tag'),marks).blocks[0].slots[0]; assert.equal(tag.label,'ProjectOwner'); assert.doesNotMatch(tag.key,/Owner/);
  // 来样作者自己写的标记照旧。
  assert.deepEqual(parse(para('{{ProjectOwner}}'),marks).blocks[0].slots.map(s=>[s.key,s.label]),[['ProjectOwner','ProjectOwner']]);
});
test('short words beside a mark are listed or refused, never left without a word',()=>{
  const dated='<w:p><w:r><w:t>同意王小明离职。</w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="日期"/></w:sdtPr><w:sdtContent><w:r><w:t>2026年1月2日</w:t></w:r></w:sdtContent></w:sdt></w:p>';
  assert.throws(()=>compileTemplate(parse(dated,marks)),{code:'RESIDUE',message:/同意王小明离职/});
  const beside=t=>compileTemplate(parse(para(t),marks)).notes.join();
  assert.match(beside('经研究通过{{事项}}'),/核对.*经研究通过/); assert.match(beside('甲方案终止，{{事项}}'),/甲方案终止/);
  for(const t of ['关于{{事项}}的通知','（{{期号}}）','第{{期号}}期','{{部门}}：','特此{{文种}}','联系电话：{{电话}}']) assert.doesNotMatch(beside(t),/核对/,t);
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
const spent=fn=>{const t=performance.now(); fn(); return performance.now()-t;};
test('one odd line never holds the import up',()=>{
  const lines={没闭合的标记:'{{'+' '.repeat(100000)+'无闭合',一串没闭合的:'{{甲 '.repeat(20000),文号后面一长串空格:'青政发〔2026〕'+' '.repeat(100000)+'待核',文号加第:'青政发〔2026〕第'+' '.repeat(50000)+'第'+' '.repeat(50000)+'x',数字和逗号:'1,'.repeat(50000)+'。',数字和点:'1.'.repeat(50000)+'元x',一串逗号:'1'+','.repeat(100000)+'x'};
  for(const [name,t] of Object.entries(lines)) assert.ok(spent(()=>parse(notice(body(t)),closing))<1000,name);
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
  const beside=t=>{const q=parse(para(t),marks);try{return compileTemplate(q).notes.join();}catch(e){return e.code;}};
  for(const t of ['推荐高中生入党{{事项}}','聘任高级工为{{岗位}}','给予金融类{{事项}}','同意施工方为{{施工方}}','同意项目组的{{事项}}']) assert.match(beside(t),/核对/,t);
  for(const t of ['同意王小明离职{{日期}}','任命王小明为{{职务}}','同意欧阳小明辞职{{日期}}']) assert.equal(beside(t),'RESIDUE',t);
  // 正常的栏目名、写着提示语的控件不用改名。
  for(const [name,text] of [['批准人','（略）'],['批准文号','（略）'],['审议事项','（略）'],['审议意见','（略）'],['决定事项','（略）'],['是否同意','（略）'],['会议主题','请输入会议主题'],['会议主题','单击此处输入会议主题'],['会议主题','[会议主题]'],['项目负责人姓名及联系方式','（略）']]) assert.equal(parse(control(name,text),marks).blocks[0].slots[0].label,name,name+text);
  assert.equal(parse(control('Title','Title'),para('{{正文}}')).blocks[0].slots[0].key,'title');
  for(const [name,text='（略）'] of [['王小明离职'],['任命王小明'],['同意王小明离职'],['审议王小明晋升教授有关事项'],['示例市甲项目二期','示例市甲项目二期申请'],['王小明','[王小明]']]) assert.match(parse(control(name,text),marks).blocks[0].slots[0].label,/^待命名栏目/,name);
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
