// 版头和页眉：文本框里的文号、打出来的横线、联合发文的红头、每份都一样的页眉。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {change} from './lib/edit.js';
import {overview,pick} from './lib/review.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument,schema} from './lib/ooxml-renderer.js';
import {readZip} from './lib/zip.js';
const para=(t,{a='left',c='',s=32,i=0,inner=''}={})=>'<w:p><w:pPr>'+(i?'<w:ind w:firstLine="'+i+'"/>':'')+'<w:jc w:val="'+a+'"/></w:pPr>'+inner+(t?'<w:r><w:rPr>'+(c?'<w:color w:val="'+c+'"/>':'')+'<w:sz w:val="'+s+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r>':'')+'</w:p>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', body=t=>para(t,{i:640});
const head=para('示例市教育局文件',{a:'center',c:'FF0000',s:72}), number=para('示教发〔2026〕5号',{a:'center'}), title=para('关于开展示例工作的通知',{a:'center',s:44});
const rest=[para('各示例单位：'),body(long),body(long),para('示例市教育局',{a:'right'}),para('2026年11月8日',{a:'right'})];
// 新旧两种画法各存一份的文本框，Word 存出来就是这样。
const frame=content=>'<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps"><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wps:txbx xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:txbxContent>'+content+'</w:txbxContent></wps:txbx></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>'+content+'</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>';
const boxed=(...rows)=>para('',{inner:frame(rows.join(''))});
const parse=(...rows)=>parseDocx(fixture(rows.join(''))), having=(q,t)=>q.blocks.filter(b=>b.text.trim()===t), keys=b=>b.slots.map(s=>s.key);
const clear=q=>{const wait=q.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'}));return wait.length?change(q,wait):q};
const words=docx=>readZip(docx).get('word/document.xml').toString().replace(/<\/w:p>/g,'\n').replace(/<[^>]+>/g,'');
const write=(q,fields={})=>{const c=compileTemplate(clear(q));return words(renderDocument({...c,fields:Object.fromEntries(schema(c.manifest).map(s=>[s.key,fields[s.key]??(s.required?'示例内容':'')])),bodyMarkdown:long}).docx)};
test('a document number inside a text box is the number of the document, in both drawings of the box',()=>{
  const no='示教字〔2026〕5号';
  for(const rows of [[head,boxed(para(no)),title],[boxed(para(no)),head,title],[boxed(para(no)),title]]){
    const q=parse(...rows,...rest), both=having(q,no);
    assert.deepEqual(both.map(b=>[b.disposition,...keys(b)]),[['FIELD','doc_no'],['FIELD','doc_no']]);
    assert.equal(overview(q).items.find(x=>x.item==='doc_no').count,1);
    const text=write(q,{doc_no:'示教字〔2027〕18号'});
    assert.equal(text.split('示教字〔2027〕18号').length-1,2); assert.ok(!text.includes(no));
    // 两份只改了一份的，另一份跟着走。
    for(const b of both){
      const gone=change(q,[{id:b.id,disposition:'REMOVE'}]);
      assert.deepEqual(having(gone,no).map(x=>x.disposition),['REMOVE','REMOVE']);
      const back=pick(gone,'doc_no',[b.id]); assert.ok(back&&!back.failed);
    }
  }
});
test('a number in a box is left alone when it belongs to something else',()=>{
  const no='示教字〔2026〕5号', cases=[
    // 正文里已经写着文号的。
    [head,number,boxed(para(no)),title,...rest],
    [head,boxed(para(no)),number,title,...rest],
    // 标题后面、附件里另一份文件的红头。
    [title,...rest,'<w:p><w:r><w:br w:type="page"/></w:r></w:p>',para('附件1：'),boxed(para('示例市教育局文件',{a:'center',c:'FF0000',s:72}),para(no,{a:'center'})),para('关于印发示例办法的通知',{a:'center',s:44}),body(long)],
    // 一句话里提到的。
    [head,boxed(para('根据《示例办法》（示教字〔2026〕5号）要求执行')),title,...rest]];
  for(const rows of cases.slice(0,2)) assert.deepEqual(parse(...rows).blocks.filter(b=>b.text==='示教发〔2026〕5号').map(keys),[['doc_no']]);
  for(const rows of cases) for(const b of parse(...rows).blocks.filter(b=>b.box&&b.text.includes(no))) assert.ok(!keys(b).includes('doc_no'),rows.length+b.text);
});
test('the two drawings of one box fill one place, not two',()=>{
  const line='联系人：　　　　联系电话：', q=parse(title,...rest,boxed(para(line))), [a,b]=having(q,line);
  assert.equal(b.twin,a.id); assert.equal(a.twin,undefined);
  assert.deepEqual([b.disposition,b.role,b.slots],[a.disposition,a.role,a.slots]);
  // 两种画法里字不一样的，各算各的。
  const odd=parse(title,...rest,para('',{inner:frame(para(line)).replace(/(<mc:Fallback>[^]*?)联系人/,'$1经办人')}));
  assert.ok(odd.blocks.every(x=>!x.twin));
});
const at=(q,t)=>q.blocks.find(b=>b.text===t), isTitle=q=>{const b=at(q,'关于开展示例工作的通知');return b.disposition==='FIELD'&&keys(b)[0]==='title'};
test('a row of dashes typed under the letterhead is a rule, not the title',()=>{
  for(const mark of ['————————————————','________________________','－－－－－－－－－－－－']) for(const c of ['','FF0000']) for(const a of ['left','center']) for(const s of [32,44]) for(const above of [[head,number],[head],[number]]){
    const q=parse(...above,para(mark,{a,c,s}),title,...rest), b=at(q,mark);
    assert.ok(isTitle(q),mark+c+a+s); assert.deepEqual([b.disposition,b.slots.length],['REMOVE',0]);
    assert.ok(overview(q).items.find(x=>x.item==='title').text.startsWith('关于开展'));
  }
  // 横线字符原样留下，位置、粗细都和来样一样。
  const c=compileTemplate(clear(parse(head,number,para('————————————————',{a:'center',c:'FF0000'}),title,...rest))), xml=readZip(c.cleanDocx).get('word/document.xml').toString();
  assert.match(xml,/FF0000(?:(?!<\/w:r>).)*————————————————</s); assert.ok(!xml.includes('<w:pBdr>'));
  // 太短的、最上面一行的、画不成线的，不当标题，去留由用户决定。
  for(const rows of [[head,number,para('————',{a:'center',s:44})],[para('————————————————',{a:'center',s:44}),head,number],[head,number,para('════════════',{a:'center',s:44})]]){
    const q=parse(...rows,title,...rest); assert.ok(isTitle(q)); assert.deepEqual(q.blocks.filter(b=>/^[—═]+$/.test(b.text)).map(b=>b.disposition),['REVIEW']);
  }
});
test('blank lines to write on are not taken for a rule',()=>{
  const line='________________________', free=(...rows)=>parse(...rows).blocks.filter(b=>b.text===line).map(b=>b.role);
  assert.ok(!free(title,para('甲方：'),para(line),para('乙方：'),para(line),body(long),body(long)).includes('divider'));
  assert.ok(!free(title,para('报价说明'),para(line),para(line),body(long)).includes('divider'));
  assert.ok(!free(head,title,...rest.slice(0,3),para(line),...rest.slice(3)).includes('divider'));
  assert.ok(!free(para('示例活动方案',{a:'center',s:44}),body(long),para(line),body(long)).includes('divider'));
  // 用户指着这一行说它是什么，就是什么。
  const q=parse(head,number,para(line,{a:'center'}),title,...rest), r=pick(q,'doc_no',[at(q,line).id]);
  assert.ok(r&&!r.failed); assert.deepEqual(keys((r.changes?change(q,r.changes):r).blocks.find(b=>b.text===line)),['doc_no']);
});
test('a letterhead shared by a dozen bodies is kept whole',()=>{
  const names=['教育局','发展和改革局','农业农村局','财政局','人力资源和社会保障局','自然资源和规划局','住房和城乡建设局','商务和投资促进局','行政审批服务局','市场监督管理局','税务局','消防救援大队'].map(x=>'示例市'+x), red=(t,more={})=>para(t,{a:'distribute',c:'FF0000',s:50,...more});
  const word=boxed(para('文件',{c:'FF0000',s:100}));
  // 「文件」两个字写在旁边的文本框里，插在第几家后面都一样。
  for(const cut of [1,4,8]){
    const q=parse(...names.slice(0,cut).map(t=>red(t)),word,...names.slice(cut).map(t=>red(t)),number,title,...rest);
    assert.deepEqual(names.map(t=>at(q,t).disposition+at(q,t).role),names.map(()=>'KEEPred_head'),'第'+cut+'家后面');
    const text=write(q); for(const t of names) assert.ok(text.includes(t),t);
  }
  // 中间换成黑字的、对齐不同的，后面就不是红头了；写着这一次事情的红字也不是。
  const role=(t,...rows)=>at(parse(...names.slice(0,3).map(t=>red(t)),word,...rows,number,title,...rest),t)?.role;
  assert.notEqual(role('示例市消防救援大队',para('示例市消防救援大队',{a:'distribute',s:50})),'red_head');
  assert.notEqual(role('示例市消防救援大队',red('示例市消防救援大队',{a:'left'})),'red_head');
  assert.notEqual(role('关于做好示例工作',red('关于做好示例工作')),'red_head');
});
test('the brackets around a document number stay, only the number inside is replaced',()=>{
  for(const [line,own] of [['（示政规〔2026〕1号）','示政规〔2026〕1号'],['( 示政规〔2026〕1号 )','示政规〔2026〕1号'],['（2026年第3期）','2026年第3期'],['（示政规〔2026〕　号）','示政规〔2026〕　号'],
    // 「（文号）」和方括号是等人来填的记号，整个换掉；括号只套着前几个字的，不是外面的一对。
    ['（文号）','（文号）'],['【待补：文号】','【待补：文号】'],['（示）应急罚〔2026〕3号','（示）应急罚〔2026〕3号'],['（示政规〔2026〕1号）（示财规〔2026〕3号）','（示政规〔2026〕1号）（示财规〔2026〕3号）']]){
    const kept=own===line, next='示政规〔2027〕18号', out=kept?next:line.replace(own,next), under=[title,para(line,{a:'center'}),...rest];
    const [b]=having(parse(...under),line);
    assert.deepEqual(b.slots.map(s=>[s.key,b.text.slice(s.start,s.end)]),[['doc_no',own]]);
    // 填的时候自己带不带括号，成品里都只有一对。
    for(const value of [next,...(kept?[]:['（'+next+'）'])]){
      const text=write(parse(...under),{doc_no:value});
      assert.ok(text.split('\n').some(t=>t.trim()===out),line+value+text.slice(0,80)); if(/\d号/.test(own)) assert.ok(!text.includes(own));
    }
  }
  // 后面还有签发人的，用户自己指的，也一样。
  const both=having(parse(head,para('（示政规〔2026〕1号）　　签发人：张三'),title,...rest),'（示政规〔2026〕1号）　　签发人：张三')[0];
  assert.deepEqual(both.slots.map(s=>both.text.slice(s.start,s.end)),['示政规〔2026〕1号','张三']);
  const line='（示政规〔2026〕1号）';
  for(const row of [para(line,{a:'center'}),'<w:tbl><w:tr><w:tc>'+para(line,{a:'center'})+'</w:tc></w:tr></w:tbl>']){
  const q=parse(title,row,...rest), id=having(q,line)[0].id, away=change(q,[{id,disposition:'REMOVE'}]);
  for(const back of [pick(away,'doc_no',[id]),change(away,[{id,disposition:'FIELD',label:'发文字号'}])]){ const b=having(back,line)[0]; assert.equal(b.text.slice(b.slots[0].start,b.slots[0].end),'示政规〔2026〕1号'); }
  }
});
test('an issue number stays an issue number when the line of the editors below it is red too',()=>{
  const news=[para('示例大学暑期实践活动',{a:'center',c:'FF0000',s:44}),para('简    报',{a:'center',c:'FF0000',s:110})], top=para('示例市扎实推进示例工作',{a:'center',s:44});
  for(const no of ['第3期','第（ 3 ）期','第〔12〕期','2026年第（3）期','示教简〔2026〕5号']) for(const day of ['2026年11月8日','2026年11月']) for(const c of ['','FF0000']) for(const a of ['left','center','distribute']) for(const mast of [news,news.slice(1)]){
    const editors='示例市教育局办公室              '+day, q=parse(...mast,para(no,{a:'center',c,s:36}),para(editors,{a,c:'FF0000',s:30}),top,body(long),body(long)), [b]=having(q,no);
    assert.deepEqual([b.disposition,...keys(b)],['FIELD','doc_no'],no+day+c);
    assert.ok(q.blocks.filter(b=>b.role==='red_head').length===mast.length); assert.deepEqual(keys(having(q,'示例市扎实推进示例工作')[0]),['title']);
    if(day.endsWith('日')) assert.deepEqual(having(q,editors.trim())[0].disposition,'FIELD');
  }
  // 正文里说第几期工程、第几期培训班的，不是期号。
  for(const t of ['第（1）期工程','第（二）期培训班','第（二）期','第（1）期工程已经完工，现安排验收。']){
    const q=parse(head,number,title,rest[0],body(long),body(t),body(long),body(t),...rest.slice(1));
    assert.ok(having(q,t).every(b=>!keys(b).includes('doc_no')),t); assert.equal(q.blocks.filter(b=>keys(b).includes('doc_no')).length,1);
  }
  // 没有写日期的红字单位仍是红头。
  const units=parse(para('示例市教育局',{a:'center',c:'FF0000',s:72}),para('示例市财政局',{a:'center',c:'FF0000',s:72}),number,title,...rest);
  assert.deepEqual(units.blocks.filter(b=>b.role==='red_head').length,2);
});
test('a title printed in red right under a red letterhead is still the title',()=>{
  const units=['示例市教育局','示例市财政局','示例市民政局','示例市公安局','示例市司法局','示例市交通局','示例市水利局'], red=(t,s)=>para(t,{a:'center',c:'FF0000',s});
  for(const heads of [['示例市教育局文件'],['中共示例市委','示例市人民政府'],units]) for(const size of [44,72]) for(const own of [36,44,72]) for(const no of [[],[number]]) for(const t of ['关于开展示例工作的通知','示例市教育局关于开展示例工作的通知']){
    const q=parse(...heads.map(x=>red(x,size)),...no,red(t,own),...rest), [b]=having(q,t);
    assert.deepEqual([b.disposition,...keys(b)],['FIELD','title'],heads.length+t+size+own); assert.equal(q.blocks.filter(b=>b.role==='red_head').length,heads.length);
  }
});
