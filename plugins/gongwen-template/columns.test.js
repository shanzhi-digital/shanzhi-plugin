// 一行里并排写着几个栏目的，每一栏各是一个字段，栏目名留下；第一屏写出原样留下的红头和版记。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {change} from './lib/edit.js';
import {overview,pick} from './lib/review.js';
import {onlyLabels,recognize} from './lib/structure.js';
import {judge} from './lib/kept.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {readZip} from './lib/zip.js';
import {renderDocument,schema} from './lib/ooxml-renderer.js';
const para=(t,align='left',indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const blank='<w:p/>', long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const parse=(...rows)=>parseDocx(fixture([para('关于开展示例工作的通知','center'),blank,para('各示例单位：'),para(long,'left',640),para(long,'left',640),blank,para('示例市教育局','right'),para('2026年11月8日','right'),...rows].join('')));
const row=(q,t)=>q.blocks.find(b=>b.text===t), columns=(q,t)=>row(q,t).slots.map(s=>[s.label,t.slice(s.start,s.end)]);
const write=(q,value)=>{const c=compileTemplate(q);return parseDocx(renderDocument({...c,fields:Object.fromEntries(schema(c.manifest).map(s=>[s.key,value(s.label)??(s.required?'示例内容':'')])),bodyMarkdown:long}).docx).blocks.map(b=>b.text)};
test('columns side by side are separate fields, their names stay in the copy',()=>{
  for(const [t,want,filled] of [
    ['联系人：李四　　电话：0000-1234567',[['联系人','李四'],['电话','0000-1234567']],'联系人：新联系人　　电话：新电话'],
    ['（联系人：李四，联系电话：0000-1234567）',[['联系人','李四'],['联系电话','0000-1234567']],'（联系人：新联系人，联系电话：新联系电话）'],
    ['联 系 人：李  四     联系方式：0000-1234567',[['联系人','李  四'],['联系方式','0000-1234567']],'联 系 人：新联系人     联系方式：新联系方式'],
    ['联系人：                   联系电话：',[['联系人',''],['联系电话','']],'联系人：新联系人               联系电话：新联系电话'],
    ['联系人：示例市职业中心　李某某，联系电话：1234567。',[['联系人','示例市职业中心　李某某'],['联系电话','1234567']],'联系人：新联系人，联系电话：新联系电话。']
  ]){
    const q=parse(para(t,'left',640));
    assert.deepEqual(columns(q,t),want,t);
    assert.ok(row(q,t).slots.every(s=>s.policy==='user_only'&&!s.required),t);
    assert.ok(write(q,label=>/^(?:联系|电话)/.test(label)?'新'+label:null).includes(filled),t);
  }
  // 只填一栏时，另一栏的名称留着等人写。
  assert.ok(write(parse(para('联系人：李四　　电话：0000-1234567','left',640)),label=>label==='联系人'?'王五':null).includes('联系人：王五　　电话：'));
});
test('the codes above a listed company notice are columns, the one picked as the number keeps its place in the line',()=>{
  const t='证券代码：600000      证券简称：示例股份       公告编号：2026-037';
  const q=parseDocx(fixture([para(t),blank,para('示例股份有限公司关于召开股东大会的公告','center'),blank,para(long,'left',640),para(long,'left',640),blank,para('示例股份有限公司董事会','right'),para('2026年11月8日','right')].join('')));
  const parts=q=>row(q,t).slots.map(s=>[s.key==='doc_no',t.slice(s.start,s.end)]);
  assert.deepEqual(columns(q,t),[['证券代码','600000'],['证券简称','示例股份'],['公告编号','2026-037']]);
  // 用户指明这一行是文号时，只有编号那一栏是文号，另外两栏照旧。
  assert.deepEqual(parts({...q,...pick(q,'doc_no',[row(q,t).id])}),[[false,'600000'],[false,'示例股份'],[true,'2026-037']]);
});
test('what is not a row of columns is handled as a whole line',()=>{
  // 同名的两栏分不清是谁的，冒号前面不是栏目名的不拆，钟点里的冒号也不是。
  for(const t of ['日期：　　　　　　日期：','（来信请寄示例市教育局：示例路2号，电话：1234567）']) assert.ok(row(parse(para(t,'left',640)),t).slots.length<2,t);
  const t='联系人：李四，时间：上午9:00至11:30';
  assert.deepEqual(columns(parse(para(t,'left',640)),t),[['联系人','李四'],['时间','上午9:00至11:30']]);
});
test('each column keeps its own name and settings',()=>{
  const t='联系人：李四　　电话：0000-1234567', q=parse(para(t,'left',640)), b=row(q,t);
  const first=change(q,[{id:b.id,disposition:'FIELD',slots:[{key:b.slots[1].key,label:'值班电话',required:true}]}]);
  assert.deepEqual(row(first,t).slots.map(s=>[s.label,s.required]),[['联系人',false],['值班电话',true]]);
  // 再改另一栏，先改的那一栏不变；从头识别一遍以后也都还在。
  const both={...q,...first}, next={...both,...change(both,[{id:b.id,disposition:'FIELD',slots:[{key:row(both,t).slots[0].key,label:'值班人员'}]}])};
  assert.deepEqual(row(next,t).slots.map(s=>[s.label,s.required]),[['值班人员',false],['值班电话',true]]);
  const again=recognize(next.base,next.docs,{picks:next.picks,manual:new Map(),edits:next.edits});
  assert.deepEqual(row(again,t).slots.map(s=>[s.label,s.required]),[['值班人员',false],['值班电话',true]]);
});
test('the same column written twice gets a number, columns in a remark keep their own prefix',()=>{
  const slots=(...rows)=>{const q=parse(...rows.map(t=>para(t,'left',640)));return rows.map(t=>row(q,t).slots.map(s=>[s.label,s.key.split('_')[0]]));};
  assert.deepEqual(slots('联系人：李四','联系人：王五　　电话：0000-1234567'),[[['联系人','field']],[['联系人2','field'],['电话','field']]]);
  // 一栏都没填时整行要跟着附注去掉，靠这个前缀认。
  assert.deepEqual(slots('（联系人：李四，电话：0000-1234567）','（联系人：王五，电话：0000-7654321）').flat().map(x=>x[1]),['note','note','note','note']);
});
test('with more than twelve fields the last columns are left empty, their names stay and what was in them does not',()=>{
  const rows=['联系人：李四　　电话：0000-1234567','填表人：王五　　填表时间：2026年1月','经办人员：赵六　　手机：0000-1111111','地址：示例路2号　　邮编：000000','项目负责人：孙七　　传真：0000-2222222'], q=parse(...rows.map(t=>para(t,'left',640)));
  const count=q=>new Set(q.blocks.flatMap(b=>b.disposition==='FIELD'?b.slots.map(s=>s.key):[])).size, tail=(q,n)=>q.blocks.filter(b=>b.text.trim()).at(n);
  assert.equal(count(q),12);
  assert.deepEqual(row(q,rows[0]).slots.map(s=>s.label),['联系人','电话']);
  assert.deepEqual([tail(q,-1).disposition,tail(q,-1).text.replace(/\s+/g,' ').trim(),tail(q,-1).spare.map(s=>s.label)],['KEEP','项目负责人： 传真：',['项目负责人','传真']]);
  // 留空的那一行，旧的姓名和号码不能跟着栏目名留在母版里。
  const xml=readZip(compileTemplate(q).cleanDocx).get('word/document.xml').toString();
  assert.ok(xml.includes('项目负责人：')&&xml.includes('传真：'));
  assert.ok(!/孙七|2222222/.test(xml));
  // 用户再把它改回来，填的还是原来那两处。
  const back=change(q,[{id:tail(q,-1).id,disposition:'FIELD'}]);
  assert.deepEqual(back.blocks.find(b=>b.id===tail(q,-1).id).slots.map(s=>s.label),['项目负责人','传真']);
  // 一行五栏、又指定成文号的，只有编号那一栏是文号，不并成一项。
  const codes='证券代码：600000　证券简称：示例股份　公告编号：2026-037　转债代码：110000　转债简称：示例转债';
  const made=parseDocx(fixture([para(codes),blank,para('示例股份有限公司关于召开股东大会的公告','center'),blank,para(long,'left',640),para(long,'left',640),blank,para('示例股份有限公司董事会','right'),para('2026年11月8日','right'),blank,...rows.map(t=>para(t,'left',640))].join('')));
  const p={...made,...pick(made,'doc_no',[row(made,codes).id])};
  assert.deepEqual(row(p,codes).slots.map(s=>s.key==='doc_no'?s.key:s.label),['证券代码','证券简称','doc_no','转债代码','转债简称']);
  assert.ok(count(p)<=12);
  // 用户自己多设一处的，也由后面没动过的几栏让出来，不报超过上限。
  const full=parse(...rows.map(t=>para(t,'left',640)),blank,'<w:tbl><w:tr><w:tc>'+para('起草人')+'</w:tc><w:tc>'+para('示例内容')+'</w:tc></w:tr></w:tbl>',blank), extra=row(full,'示例内容');
  assert.equal(extra.disposition,'REVIEW');
  const more=change(full,[{id:extra.id,disposition:'FIELD',label:'示例栏',policy:'user_only',required:false}]);
  assert.equal(count(full),12);
  assert.ok(count(more)<=12);
  assert.equal(more.blocks.find(b=>b.id===extra.id).slots[0].label,'示例栏');
});
test('the first screen says which heading units and imprint lines stay',()=>{
  const red=t=>'<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:color w:val="FF0000"/><w:sz w:val="60"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
  const made=(head,tail=[])=>overview(parseDocx(fixture([...head.map(red),...(head.length?[para('示例教发〔2026〕8号','center')]:[]),para('关于开展示例工作的通知','center'),blank,para('各示例单位：'),para(long,'left',640),para(long,'left',640),blank,para('示例市教育局','right'),para('2026年11月8日','right'),blank,...tail.map(t=>para(t))].join('')))).kept.map(x=>[x.id,x.text]);
  const imprint=['抄送：示例市人大常委会办公室。','示例市教育局办公室　　　2026年11月8日印发'];
  assert.deepEqual(made([],[]),[]);
  assert.deepEqual(made(['示例市教育局文件'],imprint),[['head','红头：留下「示例市教育局文件」'],['imprint','版记：抄送、印发两行']]);
  assert.deepEqual(made(['示例市教育局','示例市财政局','示例市民政局文件']),[['head','红头：留下「示例市教育局」等 3 家单位和「文件」二字']]);
  assert.deepEqual(made([],imprint.slice(1)),[['imprint','版记：印发一行']]);
});
test('an empty line to sign keeps its name whatever it is called, the unit is written after it',()=>{
  const day='年　　月　　日', base=(...rows)=>parseDocx(fixture([para('示例承诺书','center'),blank,para(long,'left',640),para(long,'left',640),blank,...rows.map(t=>para(t,'right')),para(day,'right')].join('')));
  const signers=(q,t)=>row(q,t).slots.map(s=>[s.key,s.label,t.slice(0,s.start),t.slice(s.start,s.end),s.required]);
  // 自动认出来的和用户指的，走的是同一步。
  // 括号写在冒号后面的，名称填在括号前面。
  for(const [front,back=''] of [['考生签名：'],['供应商名称（盖章）：'],['辅导员或班主任签字：'],['法定代表人/单位负责人或授权代表签字（加盖单位公章）：'],['矿长签字：'],['所在学院（盖章）：'],['签名（考生本人手写）：'],['证明人：','（签字）'],['注册建筑师：','（章）'],['推荐单位：','　　　　（公章）'],['承诺单位：','　　　　（盖章/签字）：']]){
    const t=front+back, q=base(t);
    for(const v of [q,{...q,...pick(q,'signer',[row(q,t).id])}]) assert.deepEqual(signers(v,t),[['signer','落款机关',front,'',false]],t);
    assert.match(write(q,label=>label==='落款机关'?'王五':null).find(x=>x.includes('王五')).replace(/\s/g,''),new RegExp('^'+(front+'王五'+back).replace(/\s/g,'').replace(/[()]/g,'.')+'$'),t);
    assert.ok(write(q,()=>null).includes(t),t);
  }
  // 一行两栏的分开填；写在旁边的联系电话是联系电话，不是第二个落款。
  const two='甲方（盖公章）：　　　　乙方（签名）：', side='考生签名：　　　　联系电话：';
  assert.deepEqual(signers(base(two),two).map(x=>x.slice(0,4)),[['signer','落款机关','甲方（盖公章）：',''],['signer_2','落款机关2',two,'']]);
  assert.deepEqual(signers(base(side),side).map(x=>x[1]),['落款机关','联系电话']);
  const proof='证明人：（签字）　　　　联系电话：';
  assert.deepEqual(signers(base(proof),proof).map(x=>x.slice(1,4)),[['落款机关','证明人：',''],['联系电话',proof,'']]);
  compileTemplate(base(proof));
});
test('the name of a real person or unit before the seal is replaced, the seal mark stays',()=>{
  // 前一栏已经填了内容的，内容不能连进后一栏的名称里留下来。
  for(const [t,want] of [['承诺人：技术服务部  日期：',['技术服务部','']],['承诺人：技术服务部 日期：',['技术服务部','']],['考生签名：初雪　　家长签名：夏晴',['初雪','夏晴']],['盖章：　　　　法人 签字：',['','']]]){
    const q=parse(para(t,'right')), b=row({...q,...pick(q,'signer',[row(q,t).id])},t);
    assert.deepEqual(b.slots.map(s=>t.slice(s.start,s.end)),want,t);
  }
  for(const t of ['王小明签名：','翟明签字：','初雪（签名）：','示例市教育局（盖章）：','示例县示例镇政府负责人签字：','承诺人张三签字：','李明辅导员签字：','学生王小明（签字）：','王老师签名：','青禾县教育局（盖章）：','仝伟辅导员签字：','腾飞科技供应商（盖章）：','负责人（张三）签字：','盖处长签字：','章主任签字：','授权代表（盖医生）签字：','和人签字：','所在和人院系：']){
    const q=parseDocx(fixture([para('示例承诺书','center'),blank,para(long,'left',640),para(long,'left',640),blank,para(t,'right'),para('2026年11月8日','right')].join('')));
    const b=row({...q,...pick(q,'signer',[row(q,t).id])},t);
    // 「（盖章）」「（签字）」每份都有，留下；没有括号的分不出姓名到哪里为止，整行换掉。
    const own=/^(.+?)（(?:签名|盖章|签字|盖公章|公章)）：?$/.exec(t)?.[1]??t;
    assert.deepEqual(b.slots.map(s=>t.slice(s.start,s.end)),[own],t);
    // 编译的关口问的是同一个函数，照样不放行。
    assert.equal(onlyLabels(t),false,t);
  }
  // 名称断成两行，只剩半个括号的，也整段换掉。
  const half='服务机构法定代表人）：', q=parse(para(half,'right'));
  assert.deepEqual(row({...q,...pick(q,'signer',[row(q,half).id])},half).slots.map(s=>[s.start,s.end]),[[0,half.length]]);
  for(const t of ['考生签名：','供应商法定代表人（或法定代表人授权代表）签字：','姓名（考生本人手写签名）：']) assert.deepEqual([onlyLabels(t),judge(t+'_',true)],[true,{ask:[]}],t);
});
