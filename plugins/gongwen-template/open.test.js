import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {crc32,deflateRawSync} from 'node:zlib';
import {fixture,ns,p,run,cpu} from './fixtures.js';
import {MAIN,parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {pick} from './lib/review.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';
import {harness} from './test-support.js';

// 各家办公软件存得出来的写法都要能打开、能保存、能写作，旧内容和域指令不残留。
const mark=type=>'<w:r><w:fldChar w:fldCharType="'+type+'"/></w:r>';
const instr=t=>'<w:r><w:instrText xml:space="preserve">'+t+'</w:instrText></w:r>';
const field=(code,shown)=>mark('begin')+instr(code)+(shown===undefined?'':mark('separate')+(shown&&!shown.startsWith('<')?run(shown):shown))+mark('end');
const simple=(code,shown)=>'<w:fldSimple w:instr="'+code+'">'+(shown?run(shown):'')+'</w:fldSimple>';
const para=(inner,props='')=>'<w:p>'+(props&&'<w:pPr>'+props+'</w:pPr>')+inner+'</w:p>';
const brk='<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const head=p('市办〔2023〕17号')+p('关于开展工作的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各单位：');
const words='为做好有关工作，经研究，现将有关事项通知如下，请各单位认真抓好落实。';
const tail=p('某办公室')+p('2023年12月3日');
const letter=(body='')=>head+p(words)+body+tail;
const story=(kind,inner)=>['word/'+kind+'1.xml','<w:'+(kind==='header'?'hdr':'ftr')+' '+ns+'>'+inner+'</w:'+(kind==='header'?'hdr':'ftr')+'>'];
const link=(id,type,target)=>'<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type+'" Target="'+target+'"/>';
const paper=(body,header='',footer='')=>fixture(body,Object.fromEntries([...(header?[story('header',header)]:[]),...(footer?[story('footer',footer)]:[])]),
  (header&&link('hd','header','header1.xml'))+(footer&&link('ft','footer','footer1.xml')));
const texts=parsed=>parsed.blocks.map(b=>b.text);
const data=bytes=>[...readZip(bytes)].filter(([k])=>!k.includes('media')).map(([,b])=>b.toString()).join('\n');
const settle=parsed=>({...parsed,blocks:parsed.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'REMOVE',slots:[]}:b)});
/** 打开、保存、写作走一遍，返回识别结果和成品。 */
function whole(bytes) {
  const parsed=parseDocx(bytes), master=compileTemplate(settle(parsed)), {fields,flow}=master.manifest;
  const {docx}=renderDocument({...master,fields:Object.fromEntries(fields.map(f=>[f.key,'新内容'])),bodyMarkdown:flow?'新正文。':''});
  return {parsed,master:data(master.cleanDocx),made:data(docx),docx};
}
const secret=/private|internal|王五|C:|Users|张三/;

test('页码以外的域都展开成当前显示的文字，指令一律去掉',()=>{
  const kinds={HYPERLINK:' HYPERLINK "https://internal.invalid/王五" ',REF:' REF _Ref王五 \\h ',PAGEREF:' PAGEREF _Toc1 \\h ',SEQ:' SEQ 图 \\* ARABIC ',
    DATE:' DATE \\@ "yyyy年M月d日" ',TIME:' TIME \\@ "yyyy年" ',CREATEDATE:' CREATEDATE ',FILENAME:' FILENAME \\p ',AUTHOR:' AUTHOR 王五 ',USERNAME:' USERNAME ',
    MERGEFIELD:' MERGEFIELD 张三 ',公式:' =SUM(ABOVE) \\# "0.00" ',IF:' IF 1 = 1 "王五" "张三" ',QUOTE:' QUOTE 王五 ',ADDIN:' ADDIN ZOTERO private ',STYLEREF:' STYLEREF "标题 1" ',
    DOCPROPERTY:' DOCPROPERTY private ',INCLUDETEXT:' INCLUDETEXT "C:\\\\Users\\\\王五" ',FORMTEXT:' FORMTEXT ',不认识的:' AcmeCorp internal ',空的:'  '};
  for(const [name,code] of Object.entries(kinds)) for(const build of [field,(c,t)=>simple(c.replaceAll('"','&quot;'),t)]){
    const inline=para(run('根据')+build(code,'显示甲')+run('办理')), row='<w:tbl><w:tr><w:tc>'+p('姓名')+'</w:tc><w:tc>'+para(build(code,'显示乙'))+'</w:tc></w:tr></w:tbl>';
    const {parsed,master,made}=whole(paper(letter(inline)+row,para(build(code,'显示丙')),para(build(code,'显示丁'))));
    const seen=texts(parsed);
    for(const text of ['根据显示甲办理','显示乙','显示丙','显示丁']) assert.ok(seen.includes(text),name+text);
    for(const out of [master,made]) assert.doesNotMatch(out,/fldChar|instrText|fldSimple|显示[甲乙丙丁]/,name);
    for(const out of [master,made]) assert.doesNotMatch(out,secret,name);
  }
});
test('页码旁边画着竖线的照样是页码，用竖线拆开的号码不是',()=>{
  const role=inner=>parseDocx(paper(letter(),'',para(inner))).blocks.find(b=>b.part.includes('footer')).role, page=field(' PAGE ','17');
  for(const inner of [page+run(' |'),run('｜ ')+page+run(' ｜'),run('| ')+simple(' PAGE ','3')+run(' |'),field(' PAGE ','| 5 |')]) assert.equal(role(inner),'page',inner);
  for(const inner of [page+run(' | 138|0000|1111'),field(' PAGE ','138|0000|1111')]) assert.notEqual(role(inner),'page',inner);
});
test('修订里整段、整行删除的和接受修订一样去掉，不留空段、编号和空白页',()=>{
  const cut='<w:rPr><w:del w:id="1" w:author="王五" w:date="2026-01-01T00:00:00Z"/></w:rPr>', gone=(t,props='')=>'<w:p><w:pPr>'+props+cut+'</w:pPr><w:del w:id="2" w:author="王五"><w:r><w:delText>'+t+'</w:delText></w:r></w:del></w:p>';
  const num='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', row=(...cells)=>'<w:tr><w:trPr><w:del w:id="3" w:author="王五"/></w:trPr>'+cells.map(t=>'<w:tc>'+gone(t)+'</w:tc>').join('')+'</w:tr>';
  const body=parsed=>child(parsed.docs.get(MAIN).children[0],'w:body').children, kept=bytes=>body(parseDocx(bytes)).map(n=>n.name==='w:p'?textOf(n)||'空':n.name.slice(2));
  const plain=kept(fixture(letter()));
  // 开头整整一节都删了：段落、表格、分节一起去掉。
  const section='<w:sectPr><w:footerReference w:type="default" r:id="ft"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>';
  const front=gone('旧的说明',num)+'<w:tbl>'+row('旧栏目','旧内容')+'</w:tbl>'+gone('')+gone('',section);
  const old=paper(front+letter(),'',para(field(' PAGE ','1')));
  assert.deepEqual(kept(old),plain);
  // 下一节用的是这一节的页脚，引用要接过来。
  const {made,docx}=whole(paper(front+letter(),'',para(field(' PAGE ','1'))));
  assert.match(made,/footerReference/);
  assert.doesNotMatch(made,/旧的说明|旧栏目|王五/);
  assert.equal((data(docx).match(/<w:sectPr/g)||[]).length,1);
  // 这一节还有内容的，分节留着，编号去掉。
  assert.deepEqual(kept(fixture(p('封面')+gone('旧的说明',num+section.replace(/<w:footerReference[^>]*>/,''))+letter())),['封面','空',...plain]);
  // 单元格里至少留一段，两张表格之间也要隔开。没删干净的段落不动。
  const cell=t=>'<w:tc>'+t+'</w:tc>', table=t=>'<w:tbl><w:tr>'+cell(t)+'</w:tr></w:tbl>';
  const parsed=parseDocx(fixture(letter()+table(gone('旧内容',num))+gone('旧的说明')+gone('旧的说明')+table(p('姓名')+gone('旧内容'))+'<w:p><w:pPr>'+cut+'</w:pPr>'+run('还在的字')+'</w:p>'+gone('最后一段')));
  const [first,,second,last]=body(parsed).slice(-5);
  assert.deepEqual(body(parsed).slice(-5).map(n=>n.name.slice(2)),['tbl','p','tbl','p','sectPr']);
  assert.deepEqual([all(first,'w:p').length,all(first,'w:numPr').length,all(second,'w:p').map(textOf),textOf(last)],[1,0,['姓名'],'还在的字']);
});
test('没有结果的域按空处理，带圈数字和复选框按看到的样子留下',()=>{
  const shown=inner=>texts(parseDocx(fixture(letter(para(run('前')+inner+run('后'))))))[4];
  for(const code of [' XE "王五" ',' TC "王五" ',' FILENAME ',' MERGEFIELD 张三 ']){
    assert.equal(shown(field(code)),'前后',code);
    assert.equal(shown(field(code,'')),'前后',code);
    assert.equal(shown(simple(code.replaceAll('"','&quot;'),'')),'前后',code);
  }
  assert.equal(shown(mark('begin')+instr(' IF ')+run('王五')+instr(' = 1 ')+mark('end')),'前后');
  assert.equal(shown(field(' eq \\o\\ac(○,3) ')),'前③后');
  assert.equal(shown(field(' EQ \\* jc2 \\* "Font:宋体" \\o\\ad(\\s\\up 9(guan),观) ')),'前观后');
  assert.equal(shown(field(' FORMCHECKBOX ')),'前□后');
  const form=(data,code)=>'<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="王五"/>'+data+'</w:ffData></w:fldChar></w:r>'+instr(code)+mark('end');
  assert.equal(shown(form('<w:checkBox><w:default w:val="0"/><w:checked/></w:checkBox>',' FORMCHECKBOX ')),'前☑后');
  assert.equal(shown(form('<w:checkBox><w:default w:val="1"/><w:checked w:val="0"/></w:checkBox>',' FORMCHECKBOX ')),'前□后');
  assert.equal(shown(form('<w:ddList><w:result w:val="1"/><w:listEntry w:val="人事处"/><w:listEntry w:val="财务处"/></w:ddList>',' FORMDROPDOWN ')),'前财务处后');
  assert.equal(shown(field(' MACROBUTTON 王五 [单击此处输入标题] ')),'前[单击此处输入标题]后');
  for(const [code,text] of [['\\f(1,2)','1/2'],['\\x(急件)','急件'],['\\x\\to\\bo(甲,乙)','甲乙'],['\\o(〔,2023)','〔2023'],['\\r(,8)','√8'],['\\o\\ac(○,印)','印'],['\\o\\ac(□,3)','3']]) assert.equal(shown(field(' EQ '+code+' ')),'前'+text+'后',code);
});
test('嵌套、跨段和残缺的域都能打开，看得见的文字一字不丢',()=>{
  const open=body=>{const x=whole(fixture(letter(body)));for(const out of [x.master,x.made]) assert.doesNotMatch(out,/fldChar|instrText|internal|王五/);return texts(x.parsed).slice(4,-2);};
  assert.deepEqual(open(para(field(' HYPERLINK "internal" ',run('见')+field(' REF 王五 ','第三条')+run('规定')))),['见第三条规定']);
  assert.deepEqual(open(para(mark('begin')+instr(' IF ')+field(' MERGEFIELD 王五 ','甲')+instr(' = "" ')+mark('separate')+run('结果')+mark('end'))),['结果']);
  assert.deepEqual(open(para(mark('begin')+instr(' HYPERLINK "internal" ')+mark('separate')+run('第一段'))+p('第二段')+para(run('第三段')+mark('end')+run('以后'))),['第一段','第二段','第三段以后']);
  assert.deepEqual(open(para(run('甲')+mark('begin')+instr(' REF 王五 ')+run('乙'))+p('丙')),['甲乙','丙']);
  assert.deepEqual(open(para(run('甲')+mark('begin')+instr(' REF 王五 ')+mark('separate')+run('乙'))+p('丙')),['甲乙','丙']);
  assert.deepEqual(open(para(run('甲')+mark('separate')+run('乙')+mark('end')+instr(' internal ')+run('丙'))),['甲乙丙']);
  assert.deepEqual(open(para(run('甲')+mark('begin')+instr(' internal ')+run('乙'))+p('丙。')+para(mark('end')+run('丁'))),['甲乙','丙。','丁']);
  // 文本框自成一段，框里残缺的域不牵连外面。
  const box='<w:r><w:pict><v:shape id="s" style="width:9pt"><v:textbox><w:txbxContent>'+para(mark('begin')+instr(' internal ')+run('框'))+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r>';
  assert.deepEqual(open(para(run('甲')+box+field(' REF 王五 ','乙')+run('丙'))),['甲乙丙','框']);
  assert.deepEqual(open('<w:p><w:del w:id="1">'+field(' REF 王五 ','旧')+'</w:del>'+run('甲')+'</w:p>'),['甲']);
});
test('页码域照旧保留，各种数字格式都认，夹带的内容去掉',()=>{
  const footer=inner=>{const {parsed,master,made}=whole(paper(letter(),'',para(inner)));
    assert.equal(parsed.blocks.at(-1).disposition,'KEEP');assert.equal(parsed.blocks.at(-1).role,'page');
    for(const out of [master,made]) assert.doesNotMatch(out,secret);
    const doc=parseXml(made.slice(made.indexOf('<w:ftr'),made.indexOf('</w:ftr>')+8));
    return (all(doc,'w:instrText').map(textOf).join('')||all(doc,'w:fldSimple')[0]?.attrs['w:instr']||'').replace(/\s+/g,' ').trim();};
  for(const code of ['PAGE','page \\* MERGEFORMAT','PAGE \\* Arabic \\* MERGEFORMAT','PAGE \\* ArabicDash','PAGE \\* roman','PAGE \\* CHINESENUM3','PAGE \\# &quot;00&quot;','NUMPAGES','SECTIONPAGES \\* ROMAN'])
    for(const build of [field,simple]) assert.equal(footer(build(' '+code+' ','1')),code.replaceAll('&quot;','"'),code);
  assert.equal(footer(field(' PAGE internal \\* Arabic 王五 ','1')),'PAGE \\* Arabic');
  assert.equal(footer(simple(' PAGE internal ','1')),'PAGE');
  // 首页不显示页码、两页合一张的写法只含页码、数字和几个固定的字，照旧保留。
  const page=field(' PAGE ','3'), wrap=(inner,shown)=>mark('begin')+inner+mark('separate')+(shown&&run(shown))+mark('end');
  for(const shown of ['— 3 —','']) assert.match(footer(wrap(instr(' IF ')+page+instr(' > 1 "— ')+page+instr(' —" "" '),shown)),/^IF PAGE > 1 "— PAGE —" ""$/);
  assert.equal(footer(wrap(instr(' =INT((')+page+instr('+1)/2) '),'2')),'=INT(( PAGE +1)/2)'.replace('(( ','(( '));
  // 还夹着别的内容的不能留，变成固定数字时要说一声。
  for(const inner of [instr(' = 王五 ')+page,instr(' = ')+page+instr(' - ')+field(' PAGEREF 王五 ','2')]){
    const parsed=parseDocx(paper(letter(),'',para(wrap(inner,'1'))));
    assert.doesNotMatch(data(compileTemplate(settle(parsed)).cleanDocx),/王五/);
    assert.ok(parsed.warnings.some(w=>/页码.*固定/.test(w)));
  }
  // 跨了两段或缺结束标记的页码在本段内补全，不留半个域，也不变成每页一样的数字。
  const cut=mark('begin')+instr(' PAGE ')+mark('separate')+run('1');
  for(const inner of [para(cut)+para(mark('end')+run('过去的说明')),para(cut),para(mark('begin')+instr(' PAGE '))+para(mark('separate')+mark('end')),para(run('第 ')+cut+run(' ')),para(run('第 ')+cut+run(' 页 共 ')+field(' NUMPAGES ','9')+run(' 页'))]){
    const {parsed,made}=whole(paper(letter(),'',inner)), foot=made.slice(made.indexOf('<w:ftr'),made.indexOf('</w:ftr>'));
    assert.equal(parsed.blocks.find(b=>b.part.includes('footer')).role,'page',inner);
    assert.equal(foot.match(/"begin"/g)?.length,foot.match(/"end"/g)?.length,inner);
    assert.equal(foot.match(/"begin"/g)?.length,/ NUMPAGES /.test(inner) ? 2 : 1,inner);
    assert.doesNotMatch(foot,/过去/);
    // 补上的结束标记紧跟页码，后面的「页 共」不能算进页码的结果里。
    if(/ 页 共 /.test(inner)) assert.match(foot,/>1<.*?"end".*? 页 共 /);
  }
  // 从第二页起编页码的写法，拆开就成了固定数字，每页都一样。
  assert.equal(footer(mark('begin')+instr(' = ')+field(' PAGE ','3')+instr(' - 1 ')+mark('separate')+run('2')+mark('end')),'= PAGE - 1');
});

const entry=(text,page,style='T1',link=true)=>{const inner=run(text)+'<w:r><w:tab/></w:r>'+field(' PAGEREF _Toc'+page+' \\h ',String(page));
  return ['<w:pStyle w:val="'+style+'"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="8296"/></w:tabs>',link?'<w:hyperlink w:anchor="_Toc'+page+'">'+inner+'</w:hyperlink>':inner];};
const styles={'word/styles.xml':'<w:styles '+ns+'><w:style w:type="paragraph" w:styleId="T1"><w:name w:val="toc 1"/></w:style><w:style w:type="paragraph" w:styleId="T0"><w:name w:val="TOC Heading"/></w:style></w:styles>'};
const old=['一、过去的总体要求','二、过去的重点任务','三、过去的保障措施'];
const section=(refs='',type='')=>'<w:p><w:pPr><w:sectPr>'+refs+type+'<w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>';
/** Word 写出的自动目录：域从第一条开头开始，到最后一条后面的空段结束。 */
const toc=(entries=old,{begin=mark('begin')+instr(' TOC \\o "1-3" \\h \\z \\u ')+mark('separate'),end=para(mark('end')),title=p('目  录')}={})=>title+
  entries.map((text,i)=>{const [style,inner]=entry(text,i+1);return para((i?'':begin)+inner,style);}).join('')+end;
const cover=p('某市重点工作手册','<w:pPr><w:jc w:val="center"/></w:pPr>');
const sections=bytes=>all(parseXml(readZip(bytes).get(MAIN)),'w:sectPr').length;

test('自动目录整段去掉，标上记号，说明一句，成品里不留旧标题',()=>{
  const wrapped='<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent>'+toc(old,{title:para(run('目录'),'<w:pStyle w:val="T0"/>')})+'</w:sdtContent></w:sdt>';
  for(const [name,block] of Object.entries({普通:toc(),控件:wrapped,英文标题:toc(old,{title:p('Contents')}),中英标题:toc(old,{title:p('目 录 CONTENTS')}),没有标题:toc(old,{title:''}),
    写在一个域里:p('目录')+para('<w:fldSimple w:instr=" TOC \\o ">'+run(old[0]+'1')+'</w:fldSimple>'),
    空目录:p('目录')+para(field(' TOC \\o ','未找到目录项。')),
    没有结束标记:toc(old,{end:''}),
    图表目录:p('图目录').replace('图目录','目录')+para(field(' TOC \\h \\c "图" ','图1过去的示意3'))})){
    const {parsed,master,made}=whole(fixture(letter()+block,styles));
    assert.ok(parsed.warnings.includes('已去掉旧目录，需要时请在成品里重新插入。'),name);
    const gone=parsed.blocks.filter(b=>b.toc);
    assert.ok(gone.length,name);
    assert.ok(gone.every(b=>!b.text&&b.disposition==='REMOVE'&&b.drop),name);
    // 和手工敲的目录归作一类，用户改指别处重新识别以后也一样。
    for(const q of [parsed,{...parsed,...pick(parsed,'title',[parsed.blocks.find(b=>b.text.startsWith('关于开展')).id])}]) assert.ok(q.blocks.filter(b=>b.toc).every(b=>b.old==='contents'),name);
    // 从标题到最后一条连在一起，中间不剩空行。
    assert.ok(parsed.blocks.slice(parsed.blocks.indexOf(gone[0]),parsed.blocks.indexOf(gone.at(-1))).every(b=>b.toc),name);
    assert.ok(parsed.blocks.every(b=>!/过去|目\s*录|未找到/.test(b.text)),name);
    for(const out of [master,made]) assert.doesNotMatch(out,/过去|目\s*录|TOC \\|PAGEREF|_Toc|未找到/,name);
  }
  assert.deepEqual(parseDocx(fixture(letter())).warnings,[]);
});
test('不会出现在新公文里的几行，核对卡写全，回给助手的只有行数',async t=>{
  const {call,rpc,filePath}=await harness(t), shown=/不会出现在新公文里/, waiting=/有 1 段待确认/;
  await writeFile(filePath,fixture(letter()));
  const plain=await call('gwt_import',{filePath}); assert.doesNotMatch(plain.hint,shown); assert.doesNotMatch(plain.hint,waiting);
  await writeFile(filePath,fixture(p('示例编号甲乙丙')+letter()));
  const item=await call('gwt_import',{filePath}),{outline}=await rpc.getImportDraft(item.draftId,1,10);
  // 还没定的是要处理的事，不说成已经清掉了。
  assert.deepEqual(outline.unsaid.lines.map(x=>[x.text,x.open]),[['示例编号甲乙丙',true]]); assert.deepEqual([outline.unsaid.total,outline.unsaid.open],[1,1]);
  assert.match(item.hint,waiting); assert.doesNotMatch(item.hint,shown); assert.doesNotMatch(JSON.stringify(item),/甲乙丙/);
  const {id}=outline.unsaid.lines[0], next=await rpc.updateImportDraft(item.draftId,1,{blocks:[{id,disposition:'REMOVE'}]}), after=(next.outline || (await rpc.getImportDraft(item.draftId,next.draftRevision,10)).outline).unsaid;
  assert.deepEqual([after.total,after.open,after.lines[0].open],[1,0,undefined]);
});
test('导入时请助手转告旧目录已去掉，不带条目原文',async t=>{
  const {call,filePath}=await harness(t);
  for(const [bytes,expected] of [[fixture(toc()+letter(),styles),true],[fixture(letter()),false]]){
    await writeFile(filePath,bytes);
    const {hint}=await call('gwt_import',{filePath});
    assert.equal(/旧目录已去掉，需要时请在成品里重新插入/.test(hint),expected);
    assert.doesNotMatch(hint,/过去/);
  }
});
test('目录域里夹着的正文不会跟着丢，用户改过位置后旧目录也不回来',()=>{
  const inside=p('本手册适用于全市各级单位，请遵照执行。');
  const kept=parseDocx(fixture(letter()+toc(old,{end:inside+para(mark('end')+run('后记'))}),styles));
  assert.ok(texts(kept).includes('本手册适用于全市各级单位，请遵照执行。'));
  assert.ok(texts(kept).includes('后记'));
  const parsed=parseDocx(fixture(toc()+letter(),styles)), title=parsed.blocks.find(b=>b.text.startsWith('关于开展'));
  const again={...parsed,...pick(parsed,'title',[title.id])};
  assert.ok(again.blocks.filter(b=>b.toc).every(b=>b.disposition==='REMOVE'&&!b.text));
  assert.doesNotMatch(data(compileTemplate(settle(again)).cleanDocx),/过去/);
  // 没有结束标记时只去掉一条条的目录，后面的正文留着，以制表位和数字结尾的也不动。
  const phone=para(run('联系电话')+'<w:r><w:tab/></w:r>'+run('88886666')), open=texts(parseDocx(fixture(toc(old,{end:''})+letter(phone),styles)));
  assert.ok(open.includes(words)&&open.includes('联系电话\t88886666')&&!open.some(t=>/过去/.test(t)));
});
test('转成普通文字的旧目录，只要用着目录样式、末尾是页码，也一并去掉',()=>{
  const plain=old.map((t,i)=>para(run(t)+'<w:r><w:tab/></w:r>'+run(String(i+1)),'<w:pStyle w:val="T1"/>')).join('');
  const boxed='<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent>'+p('目录')+p('过去的一条 3')+p('误写在目录里的话')+'</w:sdtContent></w:sdt>';
  assert.deepEqual(texts(parseDocx(fixture(boxed+letter(),styles))).slice(0,4),['','','误写在目录里的话','市办〔2023〕17号']);
  const {parsed,made}=whole(fixture(p('目录')+plain+letter()+para(run('借用目录样式的一段话。'),'<w:pStyle w:val="T1"/>'),styles));
  assert.equal(parsed.blocks.filter(b=>b.toc).length,4);
  assert.ok(texts(parsed).includes('借用目录样式的一段话。'));
  assert.doesNotMatch(made,/过去/);
});
test('去掉目录后不留空白页：前后都有分页或分节时并成一处，下一节原来的页眉和起页方式不变',()=>{
  const breaks=bytes=>{ const doc=parseXml(readZip(bytes).get(MAIN)); return all(doc,'w:br').filter(n=>n.attrs['w:type']==='page').length+all(doc,'w:pageBreakBefore').filter(n=>n.attrs['w:val']!=='0').length; };
  const make=body=>whole(fixture(body,styles)).docx;
  assert.equal(breaks(make(cover+brk+toc()+brk+letter())),1);
  assert.equal(breaks(make(toc()+brk+letter())),0);
  // 目录和封面挨着时，只有后面这一处分页，要留下。
  assert.equal(breaks(make(cover+toc()+brk+letter())),1);
  assert.equal(breaks(make(cover+toc(old,{title:para('<w:r><w:br w:type="page"/></w:r>'+run('目录'))})+brk+letter())),1);
  assert.equal(sections(make(cover+section()+toc()+section()+letter())),2);
  assert.equal(sections(make(cover+section()+toc(old,{end:para(mark('end'),/<w:sectPr>.*<\/w:sectPr>/.exec(section())[0])})+letter())),2);
  assert.equal(sections(make(cover+toc()+section()+letter())),2);
  const header=story('header',para(run('某市办公室')+'<w:r><w:pict><v:line id="red" style="position:absolute" from="0,0" to="9pt,0"/></w:pict></w:r>'));
  const parsed=parseDocx(fixture(cover+section()+toc()+section('<w:headerReference w:type="default" r:id="hh"/>')+letter(),{...styles,'word/header1.xml':header[1]},link('hd','header','header1.xml')+link('hh','header','header1.xml')));
  const last=all(parsed.docs.get(MAIN),'w:sectPr').at(-1);
  assert.equal(last.children.filter(n=>n.name==='w:headerReference').length,1);
  const lone=parseDocx(fixture(cover+section()+toc()+section('<w:footerReference w:type="default" r:id="ff"/>','<w:type w:val="oddPage"/>')+letter(),{...styles,'word/footer1.xml':story('footer',para(field(' PAGE ','1')))[1]},link('ff','footer','footer1.xml')));
  const end=all(lone.docs.get(MAIN),'w:sectPr').at(-1);
  assert.equal(child(end,'w:footerReference').attrs['r:id'],'ff');
  assert.equal(child(end,'w:type').attrs['w:val'],'oddPage');
});

// 照 Word 的规矩排页：分页符后面的段落标记落在新页，下一节不是连续分节就另起一页，段前分页遇到用过的页也另起。
function pagesOf(parsed) {
  const pages=[[]], turn=()=>pages.push([]), sections=all(parsed.docs.get(MAIN),'w:sectPr');
  let used=false;
  for(const n of child(child(parsed.docs.get(MAIN),'w:document'),'w:body').children){
    if(n.name==='w:tbl'){pages.at(-1).push(all(n,'w:t').map(textOf).join(''));used=true;continue;}
    const props=n.name==='w:p'&&!(n.toc&&!child(child(n,'w:pPr'),'w:sectPr'))&&(child(n,'w:pPr')||{children:[]});
    if(!props) continue;
    if(child(props,'w:pageBreakBefore')&&used) turn();
    for(const x of [...all(n,'w:t'),...all(n,'w:br')].length?all(n,'w:r').flatMap(r=>r.children):[]) x.name==='w:t'?textOf(x).trim()&&pages.at(-1).push(textOf(x)):x.attrs['w:type']==='page'&&turn();
    used=true;
    const own=child(props,'w:sectPr');
    if(own&&child(sections[sections.indexOf(own)+1],'w:type')?.attrs['w:val']!=='continuous'){turn();used=false;}
  }
  return pages.map(page=>page.join(''));
}
test('目录前后不管怎么分页，去掉后封面和正文各在各的页，不多一张空白页，也不挤到一起',()=>{
  const br='<w:r><w:br w:type="page"/></w:r>', cont='<w:type w:val="continuous"/>', mark5='<w:bookmarkEnd w:id="5"/>', space=p('  '), wide=p('　　'), tab=para('<w:r><w:tab/></w:r>');
  const sect=section().slice(5+7,-8-6), all3=letter(), before='<w:pageBreakBefore/>', first=p('第一章');
  const continuous=body=>{const f=readZip(fixture(body,styles));f.set(MAIN,f.get(MAIN).toString().replace('<w:sectPr><w:pgMar','<w:sectPr>'+cont+'<w:pgMar'));return writeZip(f);};
  const cases={
    前后都分页:cover+brk+toc()+brk+all3, 前后都分节:cover+section()+toc()+section()+all3, 分页后分节:cover+brk+toc()+section()+all3, 分节后分页:cover+section()+toc()+brk+all3,
    分页写在标题段里:cover+toc(old,{title:para(br+run('目录'))})+all3, 标题段前分页:cover+toc(old,{title:para(run('目录'),before)})+all3,
    分页在域结束之前:cover+toc(old,{end:para(br+mark('end'))})+all3, 分页在封面段末:para(run('某市重点工作手册')+br)+toc()+all3,
    正文段首有分页:[cover+brk+toc()+para(br+run('第一章'))+all3,1], 正文段前分页:[cover+brk+toc()+para(run('第一章'),before)+all3,1], 封面段末分页且正文段前分页:[para(run('某市重点工作手册')+br)+toc()+para(run('第一章'),before)+all3,1],
    连续分节的正文:continuous(cover+brk+toc()+brk+section()+all3), 目录后直接连续分节:continuous(cover+brk+toc()+section()+all3), 目录节连续正文另起页:cover+section()+toc()+section(cont)+all3,
    空格段:cover+brk+space+toc()+wide+brk+all3, 制表符段和空段:cover+section()+toc()+tab+p('')+p('')+section()+all3, 标题后夹空格段:cover+brk+toc(old,{title:p('目录')+wide})+brk+all3,
    段落外的书签:cover+brk+mark5+toc(old,{title:p('目录')+mark5})+mark5+brk+mark5+all3, 两个目录:cover+section()+toc(old,{end:para(mark('end'),sect)})+toc()+section()+all3,
    封面段末分页后分节:para(run('某市重点工作手册')+br)+p('')+toc()+section()+all3,
    图目录:cover+brk+toc()+brk+toc(old,{title:p('图目录')})+brk+toc(old,{title:p('表 目 录')})+brk+all3, 三处分节:cover+section()+toc()+section()+section()+all3
  };
  for(const [name,given] of Object.entries(cases)){
    const [body,chapter]=Array.isArray(given)?given:[given], parsed=parseDocx(typeof body==='string'?fixture(body,styles):body), pages=pagesOf(parsed);
    assert.deepEqual([pages.length,pages[0]],[2,'某市重点工作手册'],name+JSON.stringify(pages));
    assert.ok(pages[1].startsWith((chapter?'第一章':'')+'市办'),name);
    assert.doesNotMatch(pages.join(''),/目|过去/,name);
    compileTemplate(settle(parsed));
  }
  // 封面和扉页写在同一段里，中间那处分页要留着。
  assert.deepEqual(pagesOf(parseDocx(fixture(para(run('封面')+br+run('扉页')+br)+toc()+section()+all3,styles))).slice(0,2),['封面','扉页']);
  // 目录排在最前面时，正文就从第一页开始。
  for(const body of [toc()+brk+all3,toc()+section()+all3]) assert.equal(pagesOf(parseDocx(fixture(body,styles))).length,1);
  // 原来就挨着的，不另加分页。
  assert.equal(pagesOf(parseDocx(fixture(cover+toc()+all3,styles))).length,1);
});
test('Word 写的目录页码只在网页视图里隐藏，「- 1 -」和罗马数字的页码也认得；不是条目的段落留给用户核对',()=>{
  const hide=x=>'<w:r><w:rPr><w:webHidden/></w:rPr>'+x+'</w:r>', T='<w:pStyle w:val="T1"/>', tab='<w:r><w:tab/></w:r>';
  const begin=mark('begin')+instr(' TOC \\h \\z ')+mark('separate'), left=body=>texts(parseDocx(fixture(p('目录')+body+letter(),styles))).filter(t=>/过去|目录/.test(t));
  const names=['（一）过去的加强组织领导。','（二）过去的强化督促检查。'];
  for(const [name,number] of Object.entries({网页隐藏:hide('<w:tab/>')+hide('<w:t>1</w:t>'),短横线:tab+run('- 1 -'),罗马数字:tab+run('II'),点线:run('……1')})){
    const rows=names.map(t=>run(t)+number);
    assert.deepEqual(left(rows.map(r=>para(r,T)).join('')),[],name+'转成文字');
    assert.deepEqual(left(para(begin+rows[0],T)+para(rows[1],T)),[],name+'缺结束标记');
    assert.deepEqual(left(para(begin+rows[0],T)+para(rows[1],T)+para(mark('end'))),[],name+'完整');
  }
  const styled=letter(para(run('联系电话：0571-88886666'),T)+para(run('咨询时间为周一至周五 9:00-17:00'),T));
  assert.equal(parseDocx(fixture(styled,styles)).warnings.length,0);
  // 结束标记被挤到正文后面时，没有目录样式、制表位和页码的都不是条目。
  const mixed=[p('第一章　总则'),p('各有关单位：'),p('附件：重点任务分工表'),p('某市办公室')];
  const kept=texts(parseDocx(fixture(toc(old,{end:mixed.join('')+para(mark('end'))})+letter(),styles)));
  for(const t of ['第一章　总则','各有关单位：','附件：重点任务分工表','某市办公室']) assert.ok(kept.includes(t),t);
});
const grid=(...rows)=>'<w:tbl>'+rows.map(cells=>'<w:tr>'+cells.map(c=>'<w:tc>'+(c.startsWith('<')?c:p(c))+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
test('表格套表格能打开、能保存、能写作，里外两层的栏目各认各的',()=>{
  const nested=grid(['申请事项登记表'],[grid(['姓名','张三丰'],['联系电话','13800001111'],['其他说明','过去的说明'])+p('')],['经办人签字：',p('过去的签名')+grid(['过去的意见'])+p('')]);
  const {parsed,master,made,docx}=whole(fixture(nested));
  const at=text=>parsed.blocks.find(b=>b.text===text), after=text=>parsed.blocks[parsed.blocks.indexOf(at(text))+1];
  for(const name of ['姓名','联系电话']){
    assert.equal(at(name).disposition,'KEEP',name);
    assert.equal(after(name).slots[0]?.label,name);
  }
  assert.equal(at('其他说明').disposition,'REVIEW');
  // 签字栏里再套的表格同样清空，不许改。
  assert.ok(at('过去的意见').readOnly&&at('过去的意见').disposition==='REMOVE');
  // 拿不准的格子留给用户核对，不擅自留下或清除。
  assert.equal(at('过去的说明').disposition,'REVIEW');
  for(const out of [master,made]) assert.doesNotMatch(out,/张三丰|13800001111|过去/);
  for(const text of ['姓名','联系电话','经办人签字']) assert.ok(made.includes(text),text);
  const doc=parseXml(readZip(docx).get(MAIN));
  assert.equal(all(doc,'w:tbl').length,3);
  assert.ok(all(doc,'w:tc').every(c=>c.children.at(-1).name==='w:p'));
});
test('单元格里只有目录时留一个空段，格子末尾有书签也一样',()=>{
  const {docx}=whole(fixture(letter()+'<w:tbl><w:tr><w:tc>'+toc()+'<w:bookmarkEnd w:id="3"/></w:tc></w:tr></w:tbl>',styles));
  assert.ok(all(parseXml(readZip(docx).get(MAIN)),'w:tc').every(c=>all(c,'w:p').length===1));
});
test('签批栏旁边或里面再套的表格都清空，外层栏目不把里层的内容认成自己的',()=>{
  const inner=grid(['姓名','过去的姓名'],['审核意见','过去的结论']);
  for(const rows of [[['审核意见',inner+p('')]],[['审核意见：',p('过去的话')+inner+p('')]],[[p('审核意见：')+inner+p('')]],[['拟稿人：','签发：'+''],[p('签发：')+inner+p(''),p('会签：')+inner+p('')]]]){
    const {parsed,made}=whole(fixture(p('{{标题}}')+grid(...rows)));
    assert.ok(parsed.blocks.filter(b=>/过去|^姓名$/.test(b.text)).every(b=>b.readOnly&&b.disposition==='REMOVE'),JSON.stringify(rows[0][0]));
    assert.doesNotMatch(made,/过去/);
  }
  // 「内容」右边的格子里只有一张表，空着的那一段是填写处，表里的内容交给用户核对。
  const {blocks}=parseDocx(fixture(grid(['内容',grid(['过去的第一项','过去的第二项'])+p('')])));
  assert.deepEqual(blocks.map(b=>[b.text,b.disposition]),[['内容','KEEP'],['过去的第一项','REVIEW'],['过去的第二项','REVIEW'],['','FIELD']]);
});
test('正文后面的多层表格照样整批清除；四层表格和表格里的版记也不出错',()=>{
  const deep=grid([grid([grid([grid(['最里面的过去内容'])+p('')])+p('')])+p('')]);
  const {parsed,made}=whole(fixture(letter(deep)+grid([grid(['抄送：过去的单位'],['某办公室','2023年12月3日印发'])+p('')])));
  assert.ok(texts(parsed).includes('最里面的过去内容'));
  assert.doesNotMatch(made,/过去/);
});
test('同一段文字写了新旧两种写法时只取一种，表情符号取文字写法',()=>{
  const alt=(a,b)=>'<mc:AlternateContent><mc:Choice Requires="wps">'+a+'</mc:Choice><mc:Fallback>'+b+'</mc:Fallback></mc:AlternateContent>';
  const shown=body=>texts(parseDocx(fixture(letter(body)))).slice(4,-2);
  assert.deepEqual(shown(para(run('甲')+alt(run('乙'),run('乙'))+run('丙'))),['甲乙丙']);
  assert.deepEqual(shown('<w:p><w:r>'+alt('<w16se:symEx xmlns:w16se="urn:s" w16se:char="1F60A"/>','<w:t>☺</w:t>')+'</w:r></w:p>'),['☺']);
  assert.deepEqual(shown(alt(p('整段'),p('整段'))),['整段']);
  whole(fixture(letter(para(alt(run('乙'),run('乙'))))));
});

test('残缺的域和目录有几千处时也很快读完，不占满内存',()=>{
  const broken=para(mark('begin')+instr(' REF 王五 ')+run('字')).repeat(4000), contents=para(mark('begin')+instr(' TOC ')+mark('separate')+run('字')+'<w:r><w:tab/></w:r>'+run('3')).repeat(4000);
  const many=para((mark('begin')+instr(' TOC ')+mark('separate')+run('过去 3')+mark('end')).repeat(4000)), pairs=(toc(['过去'])+section()).repeat(1500);
  for(const body of [many,pairs]){
    const from=cpu();
    assert.doesNotMatch(texts(parseDocx(fixture(body,styles))).join(''),/过去/);
    assert.ok(cpu()-from<5000,'用时'+Math.round(cpu()-from));
  }
  for(const body of [broken,contents]){
    const from=cpu(), used=process.memoryUsage().heapUsed;
    assert.equal(parseDocx(fixture(body)).blocks.length,4000);
    assert.ok(cpu()-from<8000);
    assert.ok(process.memoryUsage().heapUsed-used<600e6);
  }
});
// 以下是外壳和编码的写法。
const main=(edit,extra={})=>{const files=readZip(paper(letter(),p('某市办公室'),para(field(' PAGE ','1'))));files.set(MAIN,edit(files.get(MAIN).toString()));for(const [k,v] of Object.entries(extra)) files.set(k,v);return writeZip(files);};
const expect=['市办〔2023〕17号','关于开展工作的通知','各单位：',words,'某办公室','2023年12月3日'];
const same=(bytes,name)=>{const {parsed,made}=whole(bytes);assert.deepEqual(texts(parsed).filter(Boolean).slice(0,6),expect,name);assert.doesNotMatch(made,/为做好有关工作/,name);return {parsed,made};};
test('藏在段落属性里的域代码不留；正文外面多套一层的说清楚，不报内部错误',()=>{
  assert.doesNotMatch(whole(fixture(letter('<w:p><w:pPr><w:rPr/><w:r><w:instrText>internal</w:instrText></w:r></w:pPr>'+run('甲')+'</w:p>'))).master,/internal/);
  assert.throws(()=>parseDocx(main(x=>x.replace('<w:body>','<w:x><w:body>').replace('</w:body>','</w:body></w:x>'))),{code:'INVALID_DOCX'});
});
test('双字节、国标编码和带控制字符的文件都能读',()=>{
  const wide=(x,big)=>{const b=Buffer.from('\ufeff'+x,'utf16le');return big?b.swap16():b;};
  same(main(x=>wide('<?xml version="1.0" encoding="UTF-16"?>'+x)),'小端');
  same(main(x=>wide(x,true)),'大端');
  same(main(x=>'<?xml version="1.0" encoding="gb2312"?>'+x),'声明写错');
  const gbk=main(x=>{const s='<?xml version="1.0" encoding="GBK"?>'+x, codes=new Map();const decoder=new TextDecoder('gb18030');
    for(let a=0x81;a<0xff;a++) for(let b=0x40;b<0xff;b++) if(b!==0x7f){const c=decoder.decode(Buffer.from([a,b]));if(c.length===1&&!codes.has(c)) codes.set(c,[a,b]);}
    return Buffer.from([...s].flatMap(c=>c.charCodeAt(0)<128?[c.charCodeAt(0)]:codes.get(c)));});
  same(gbk,'国标');
  same(main(x=>x.replace('为做好','为\u0007做\u000b好').replace('各单位','&#x1F;各&#0;单位')+'\0\0'),'控制字符');
  assert.equal(textOf(parseXml('<a>&#xD83D;&#xDE00;</a>')),'😀');
  same(main(x=>x.replace('<w:body>','<!-- a -- b --><w:body>').replace('各单位：','各单位]]>').replace('各单位]]>','各单位：')),'注释');
});
test('换了前缀、省略前缀和“严格”格式的文件都能读，尺寸换算成常用单位',()=>{
  const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  same(main(x=>x.replaceAll('w:','ns0:').replace('xmlns:w=','xmlns:ns0=')),'换前缀');
  same(main(x=>x.replaceAll('w:','ns0:').replace('xmlns:w=','xmlns:w="urn:other" xmlns:ns0=').replace('<ns0:body>','<ns0:body xmlns:w="urn:more">')),'前缀另有他用');
  same(main(x=>x.replace(/<(\/?)w:/g,'<$1').replace('<document ','<document xmlns="'+W+'" ')),'省略前缀');
  const files=readZip(main(x=>x)), swap=s=>s.replaceAll('http://schemas.openxmlformats.org/wordprocessingml/2006/','http://purl.oclc.org/ooxml/wordprocessingml/')
    .replaceAll('http://schemas.openxmlformats.org/officeDocument/2006/','http://purl.oclc.org/ooxml/officeDocument/');
  for(const [k,v] of files) files.set(k,swap(v.toString()).replace('w:top="2222"','w:top="72pt"').replace('<w:jc w:val="center"/>','<w:spacing w:line="28.5pt"/><w:ind w:start="1cm"/><w:jc w:val="end"/><w:rPr><w:sz w:val="22pt"/></w:rPr>'));
  const {parsed,made}=same(writeZip(files),'严格');
  const doc=parsed.docs.get(MAIN), attr=(name,key)=>all(doc,name)[0].attrs[key];
  assert.equal(attr('w:pgMar','w:top'),'1440');
  assert.equal(attr('w:spacing','w:line'),'570');
  assert.equal(attr('w:ind','w:left'),'567');
  assert.equal(attr('w:jc','w:val'),'right');
  assert.equal(attr('w:sz','w:val'),'44');
  assert.doesNotMatch(made,/purl/);
});
test('图形用了少见的前缀时，红线和位置照样留下',()=>{
  const line='<w:p><w:r><w:drawing><d:anchor xmlns:d="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><d:positionH relativeFrom="page"><d:posOffset>120</d:posOffset></d:positionH>'+
    '<d:positionV relativeFrom="page"><d:posOffset>360</d:posOffset></d:positionV><d:extent cx="5600000" cy="0"/><graphic xmlns="http://schemas.openxmlformats.org/drawingml/2006/main"><graphicData uri="x"><wps:wsp/></graphicData></graphic></d:anchor></w:drawing></w:r></w:p>';
  const {made}=whole(fixture(head+line+p(words)+tail));
  // 没有声明的前缀写在「可忽略」名单里，Word 会打不开，要去掉。
  const loose=whole(main(x=>x.replace('<w:document ','<w:document xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14 w15 wp14" ')));
  assert.match(loose.made,/mc:Ignorable="w14"/);
  assert.match(made,/<wp:anchor[^>]*>.*<wp:posOffset>120<\/wp:posOffset>.*<wp:posOffset>360<\/wp:posOffset>.*<a:graphic /);
});
const renamed=(map,edit=x=>x)=>{const files=readZip(main(x=>x)), out=new Map();
  for(const [k,v] of files){let s=v.toString();for(const [a,b] of Object.entries(map)) s=s.replaceAll(a.slice(5),b.replace(/^word\//,''));out.set(map[k]??k,edit(s,k));}
  return writeZip(out);};
test('部件换了名字也按关系找到：正文、页眉、页脚和样式',()=>{
  const {made}=same(renamed({'word/document.xml':'word/document2.xml','word/_rels/document.xml.rels':'word/_rels/document2.xml.rels','word/header1.xml':'word/header_a.xml','word/footer1.xml':'word/Footer-1.xml','word/styles.xml':'word/styles2.xml'}),'改名');
  assert.match(made,/<w:hdr[ >]/);
  assert.match(made,/instrText[^>]*> PAGE /);
  assert.match(made,/w:styleId="GwtStyle1"/);
  // 主文档改了名，页眉恰好占着它的名字。
  const swapped=same(renamed({'word/document.xml':'word/main.xml','word/_rels/document.xml.rels':'word/_rels/main.xml.rels','word/header1.xml':'word/document.xml'}),'互换');
  assert.match(swapped.made,/<w:hdr[ >]/);
  assert.match(swapped.made,/instrText[^>]*> PAGE /);
  // 换目录后，相对路径和绝对路径都要对上。
  const files=readZip(main(x=>x)), moved=new Map();
  for(const [k,v] of files) moved.set(k.replace(/^word\//,'content/'),v.toString().replace('Target="word/document.xml"','Target="/content/document.xml"').replaceAll('/word/','/content/'));
  same(writeZip(moved),'换目录');
  same(main(x=>x,{'word/_rels/document.xml.rels':readZip(main(x=>x)).get('word/_rels/document.xml.rels').toString().replace('</Relationships>',link('styles','theme','theme/theme1.xml')+'</Relationships>')}),'编号重复');
});
/** 按需要改动压缩包的写法，内容不变。 */
function repack(files,{big=false,name=x=>Buffer.from(x),flags=0x800,localFlags=flags,tail=Buffer.alloc(0),extra=[]}={}) {
  const local=[],central=[];let offset=0;
  const u16=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b;},u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
  const list=[...files,...extra];
  for(const [key,value] of list){
    const path=Buffer.isBuffer(key)?key:name(key),raw=Buffer.from(value),body=deflateRawSync(raw),crc=u32(crc32(raw));
    const sizes=big?[u32(0xffffffff),u32(0xffffffff)]:[u32(body.length),u32(raw.length)];
    const long=big?Buffer.concat([u16(1),u16(16),u64(raw.length),u64(body.length)]):Buffer.alloc(0);
    const longer=big?Buffer.concat([u16(1),u16(24),u64(raw.length),u64(body.length),u64(offset)]):Buffer.alloc(0);
    const front=Buffer.concat([u32(0x04034b50),u16(45),u16(localFlags),u16(8),u32(0),crc,...sizes,u16(path.length),u16(long.length),path,long,body]);
    central.push(Buffer.concat([u32(0x02014b50),u16(45),u16(45),u16(flags),u16(8),u32(0),crc,...sizes,u16(path.length),u16(longer.length),u16(0),u16(0),u16(0),u32(0),u32(big?0xffffffff:offset),path,longer]));
    local.push(front);offset+=front.length;
  }
  const directory=Buffer.concat(central);
  const far=big?Buffer.concat([u32(0x06064b50),u64(44),u16(45),u16(45),u32(0),u32(0),u64(list.length),u64(list.length),u64(directory.length),u64(offset),
    u32(0x07064b50),u32(0),u64(offset+directory.length),u32(1)]):Buffer.alloc(0);
  const end=Buffer.concat([u32(0x06054b50),u16(0),u16(0),u16(big?0xffff:list.length),u16(big?0xffff:list.length),u32(big?0xffffffff:directory.length),u32(big?0xffffffff:offset),u16(0)]);
  return Buffer.concat([...local,directory,far,end,tail]);
}
test('压缩包的各种写法都能读：大文件格式、反斜杠、国标文件名、末尾多出字节、前后标志不一致',()=>{
  const files=readZip(main(x=>x)), gbk=Buffer.from([0xcd,0xbc,0xc6,0xac,0x2e,0x74,0x78,0x74]);
  same(repack(files),'原样');
  same(repack(files,{big:true}),'大文件格式');
  same(repack(files,{name:x=>Buffer.from(x.replaceAll('/','\\'))}),'反斜杠');
  same(repack(files,{name:x=>Buffer.from('/'+x)}),'开头斜杠');
  same(repack(files,{flags:0,extra:[[gbk,'x'],['__MACOSX/._a:b','x'],['../x','x']]}),'国标和不规范的多余文件');
  same(repack(files,{tail:Buffer.from('\r\n</html>')}),'末尾多出字节');
  same(repack(files,{localFlags:0}),'标志不一致');
  same(repack(new Map([...files].map(([k,v])=>[k==='[Content_Types].xml'?'[content_types].xml':k==='_rels/.rels'?'_RELS/.rels':k,v]))),'大小写');
  assert.throws(()=>parseDocx(repack(files,{flags:0x801})),{code:'INVALID_ZIP',message:/加了密/});
  assert.throws(()=>parseDocx(repack(files).subarray(0,-9)),{code:'INVALID_ZIP',message:/损坏/});
});
const dot=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=','base64');
test('名称过长的控件、很深的嵌套和很多图片都不拦',()=>{
  const control='<w:sdt><w:sdtPr><w:alias w:val="'+'很长的说明'.repeat(20)+'"/></w:sdtPr><w:sdtContent>'+p('控件里的内容')+'</w:sdtContent></w:sdt>';
  assert.ok(texts(whole(fixture(letter(control))).parsed).includes('控件里的内容'));
  const deep='<w:sdt><w:sdtContent>'.repeat(120)+p('很深')+'</w:sdtContent></w:sdt>'.repeat(120);
  assert.ok(texts(parseDocx(fixture(letter(deep)))).includes('很深'));
  const styles=Array.from({length:200},(_,i)=>'<w:style w:type="paragraph" w:styleId="S'+i+'"><w:name w:val="S'+i+'"/>'+(i?'<w:basedOn w:val="S'+(i-1)+'"/>':'')+'</w:style>').join('');
  parseDocx(fixture(letter(),{'word/styles.xml':'<w:styles '+ns+'>'+styles+'</w:styles>'}));
  const pictures=Array.from({length:600},()=>para('<w:r><w:pict><v:shape style="width:9pt"><v:imagedata r:id="im"/></v:shape></w:pict></w:r>')).join('');
  const parsed=parseDocx(fixture(letter()+pictures,{'word/media/a.png':'x'},link('im','image','media/a.png')));
  assert.equal(parsed.images.length,500);
  assert.ok(parsed.warnings.some(w=>/图片太多/.test(w)));
  assert.doesNotMatch(data(compileTemplate(settle(parsed)).cleanDocx),/imagedata/);
  const cased=parseDocx(fixture(letter()+para('<w:r><w:pict><v:shape style="width:9pt"><v:imagedata r:id="a"/></v:shape><v:shape style="width:9pt"><v:imagedata r:id="b"/></v:shape></w:pict></w:r>'),{'word/media/IMAGE1.PNG':dot,'word/other/b.png':dot},link('a','image','media/IMAGE1.PNG')+link('b','image','other/b.png')));
  cased.images.forEach(i=>{i.keep=true;});
  assert.equal([...readZip(compileTemplate(settle(cased)).cleanDocx).keys()].filter(k=>/media/.test(k)).length,2);
  const encoded=parseDocx(fixture(letter()+pictures.slice(0,pictures.indexOf('</w:p>')+6),{'word/media/图 1.png':'x'},link('im','image','media/%E5%9B%BE%201.png')));
  assert.equal(encoded.images.length,1);
});
// 旧版艺术字的文字只写在图形的属性里。inner 是图形里的其他内容。
const art=(text,{style='position:absolute;margin-left:14pt;margin-top:161pt;width:440pt;height:70pt;z-index:2',more='fillcolor="#FC0000" strokecolor="red"',font="font-family:'方正小标宋_GBK';font-size:60pt",type='136',attr='on="t"',inner=''}={})=>
  '<v:shape id="张三的艺术字" alt="过去的说明" title="过去的标题" type="#_x0000_t'+type+'" style="'+style+'" '+more+'>'+inner+'<v:textpath '+attr+' fitshape="t" style="'+font+'" string="'+text+'"/></v:shape>';
const kind='<v:shapetype id="_x0000_t136" path="m@7,l@8,m@5,21600l@6,21600e"><v:textpath on="t" fitshape="t"/></v:shapetype>', pict=x=>para('<w:r><w:pict>'+x+'</w:pict></w:r>');
test('艺术字做的红头认成文字留在模板里，大小、位置和颜色不变，属性里不留旧内容',()=>{
  const made=whole(fixture(pict(kind+art('示例市人民政府文件'))+letter())), {parsed}=made, at=parsed.blocks.find(b=>b.text==='示例市人民政府文件');
  assert.deepEqual([at.disposition,at.role,at.box],['KEEP','red_head',true]);
  assert.ok(parsed.warnings.some(w=>/艺术字已改成普通文字.*核对/.test(w)));
  for(const xml of [made.master,made.made]){
    assert.match(xml,/<w:t[^>]*>示例市人民政府文件</);
    assert.doesNotMatch(xml,/textpath|string=|张三|过去|_x0000_t136/);
    assert.match(xml,/margin-left:14pt;margin-top:161pt;width:440pt;height:70pt/);
  }
  const box=all(parseXml(readZip(made.docx).get(MAIN)),'v:textbox')[0], [props]=all(box,'w:rPr'), val=name=>Number(child(props,name).attrs['w:val']);
  assert.equal(child(props,'w:color').attrs['w:val'],'FC0000');
  assert.equal(child(props,'w:rFonts').attrs['w:eastAsia'],'方正小标宋_GBK');
  // 九个字排在一行里，宽和高都接近原来，不折行。
  const size=val('w:sz')/2, wide=9*size*val('w:w')/100;
  assert.ok(size>58&&size<=70,'字号'+size);
  assert.ok(wide>400&&wide<=440,'宽'+wide);
  // 带占位符的红头是要填写的。和红线组合在一起、按组合里的单位量尺寸的也一样。
  const group=pict('<v:group style="position:absolute;width:440pt;height:80pt" coordsize="8800,1600">'+art('XX市人民政府文件',{style:'position:absolute;width:8800;height:1200'})+'<v:line from="0,1500" to="8800,1500" strokecolor="red"/></v:group>');
  const parts=whole(fixture(group+letter()));
  assert.equal(parts.parsed.blocks.find(b=>b.box).slots[0].key,'red_head');
  assert.match(parts.made,/<v:line /);
  const small=Number(child(all(parseXml(readZip(parts.docx).get(MAIN)),'v:textbox').map(b=>all(b,'w:rPr')[0])[0],'w:sz').attrs['w:val'])/2;
  assert.ok(small>50&&small<=60,'组合里的字号'+small);
});
test('艺术字的几种写法：嵌在行里、分两行、只有描边颜色；正文里的按普通文字由用户决定去留',()=>{
  const read=(...args)=>parseDocx(fixture(pict(art(...args))+letter())).blocks.filter(b=>b.box);
  assert.deepEqual(read('示例市教育局文件',{style:'width:5.5in;height:2cm',more:'fillcolor="red [3]"'}).map(b=>b.role),['red_head']);
  assert.deepEqual(read('示例市教育局&#10;示例市财政局文件').map(b=>b.text),['示例市教育局','示例市财政局文件']);
  assert.deepEqual(read('示例市教育局文件',{more:'filled="f" strokecolor="#f00"'}).map(b=>b.disposition),['KEEP']);
  const late=parseDocx(fixture(letter()+pict(art('热烈庆祝成立十周年'))));
  const own=late.blocks.find(b=>b.box);
  assert.deepEqual([own.text,own.disposition],['热烈庆祝成立十周年','REVIEW']);
  pick(late,own.id,'remove');
  assert.doesNotMatch(data(compileTemplate(settle(late)).cleanDocx),/热烈庆祝/);
});
test('认不成文字的艺术字和水印整个去掉，说明一句，不留两条红线',()=>{
  const cases={
    弯成弧形的:[art('示例市某某单位',{type:'144'}),/有艺术字，已去掉，需要时请在成品里补上/],
    量不出大小的:[art('示例市人民政府文件',{style:''}),/有艺术字，已去掉/],
    水印:[art('内部资料',{style:'position:absolute;width:400pt;height:100pt;rotation:315'}).replace('张三的艺术字','PowerPlusWaterMarkObject3'),/有水印，已去掉，需要时请在成品里补上/],
    斜放的:[art('内部资料',{style:'position:absolute;width:400pt;height:100pt;rotation:-45'}),/有水印，已去掉/]
  };
  for(const [name,[shape,warning]] of Object.entries(cases)) for(const header of [false,true]){
    const body=pict(kind+shape), made=whole(header?paper(letter(),body):fixture(body+letter()));
    assert.ok(made.parsed.warnings.some(w=>warning.test(w)),name);
    assert.doesNotMatch(made.made,/示例市|内部资料|<v:shape |textpath/,name);
    assert.ok(!made.parsed.warnings.some(w=>/示例市|内部资料/.test(w)));
  }
  // 没有写字的不必提。
  assert.deepEqual(parseDocx(fixture(pict(kind+art(' '))+letter())).warnings,[]);
});
test('新版艺术字本来就是文本框里的文字，变形效果照旧，备用画法里的不重复',()=>{
  const color='<w:rPr><w:color w:val="FF0000"/><w:sz w:val="72"/></w:rPr>', A='xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const warped=para('<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:wsp><wps:txbx><w:txbxContent>'+para('<w:r>'+color+'<w:t>示例市人民政府文件</w:t></w:r>','<w:jc w:val="center"/>')+
    '</w:txbxContent></wps:txbx><wps:bodyPr><a:prstTxWarp '+A+' prst="textPlain"/></wps:bodyPr></wps:wsp></w:drawing></mc:Choice><mc:Fallback><w:pict>'+kind+art('示例市人民政府文件')+'</w:pict></mc:Fallback></mc:AlternateContent></w:r>');
  const made=whole(fixture(warped+letter()));
  assert.deepEqual(made.parsed.blocks.filter(b=>b.box).map(b=>[b.text,b.disposition,b.role]),[['示例市人民政府文件','KEEP','red_head']]);
  assert.match(made.made,/prst="textPlain"/);
  assert.doesNotMatch(made.made,/textpath|string=|<v:shape /);
  assert.ok(!made.parsed.warnings.some(w=>/艺术字/.test(w)));
});
