// 0.2.0 审查发现的问题，逐条固定下来：旧内容不留进母版、没要求清除的不误删、用户的改动不丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {agree,fixture,cpu} from './fixtures.js';
import {harness} from './test-support.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate,flowSamples} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {checkTemplate} from './lib/verify.js';
import {readZip,writeZip} from './lib/zip.js';
import {answer,openDoubts,overview} from './lib/review.js';

const para=(text,align='left',size=16,{red=false,extra=''}={})=>'<w:p><w:pPr>'+extra+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+
  (red?'<w:color w:val="FF0000"/>':'')+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+text+'</w:t></w:r></w:p>';
const table=rows=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const lines={number:para('示政发〔2026〕18号','center'),title:para('关于开展示例工作的通知','center',22),to:para('各示例单位：'),b1:para(long),
  b2:para('坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。'),b3:para('特此通知。'),extra:'',
  signer:para('示例市人民政府办公室','right'),date:para('2026年11月8日','right')};
const doc=(changes={},...rest)=>fixture(Object.values({...lines,...changes}).join(''),...rest);
const parse=(changes,...rest)=>parseDocx(doc(changes,...rest));
const block=(parsed,text)=>parsed.blocks.find(b=>b.text.trim()===text);
const change=(parsed,text,values)=>({...parsed,blocks:parsed.blocks.map(b=>b.text.trim()===text?{...b,...values}:b)});
const plain=xml=>xml.toString().replace(/<\/w:p>/g,'\n').replace(/<[^>]+>/g,'');
const main=bytes=>readZip(bytes).get('word/document.xml').toString();
// 旧内容默认已经清除，只说明一声，不提问。
const cleared=(parsed,item)=>{
  assert.ok(overview(parsed).cleared.some(x=>x.id===item&&!x.itemised),'应当说明已清除 '+item);
  assert.ok(!openDoubts(parsed).some(d=>d.item===item));
  return parsed;
};
const accept=(parsed,item)=>({...parsed,...answer(parsed,openDoubts(parsed).find(d=>d.items.includes(item)).id,null)});
const itemise=(parsed,item)=>({...parsed,...answer(parsed,item,null)});
const discard=parsed=>({...parsed,blocks:parsed.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'REMOVE'}:b)});
const product=(compiled,fields)=>plain(main(renderDocument({...compiled,bodyMarkdown:'新正文。',
  fields:{...Object.fromEntries(compiled.manifest.fields.map(f=>[f.key,'新'+f.label.slice(0,4)])),...fields}}).docx)).trim().split('\n');

test('large red text outside the masthead never stays in the template by itself',()=>{
  for(const text of ['请张三于本周内向财务处报到。','联系人：张三','示例工作紧急通报']){
    assert.notEqual(block(parse({extra:para(text,'center',28,{red:true})}),text).disposition,'KEEP',text);
  }
  for(const text of ['请张三报到。','联系人：张三']) assert.notEqual(block(parse({number:para(text,'center',28,{red:true})}),text).disposition,'KEEP',text);
  const parsed=parse({number:para('示例市人民政府文件','center',36,{red:true})+lines.number});
  assert.equal(block(parsed,'示例市人民政府文件').disposition,'KEEP');
});
test('names and units beside a marker are pointed out before saving',()=>{
  for(const [text,shown] of [['李明，{{职务}}，海港公司','李明'],['{{单位}}张三负责跟进','张三负责跟进']]){
    const q=parse({extra:para(text)}); assert.equal(q.blocks.find(b=>b.text===text).disposition,'REVIEW',text);
    const {notes}=compileTemplate(agree(q));
    assert.ok(notes.some(n=>n.includes(shown)),text);
  }
  assert.deepEqual(compileTemplate(parse({extra:para('现将{{事项}}有关情况函告如下')})).notes,[]);
});
test('a dated cell in a table does not break the whole recognition',()=>{
  const parsed=parse({extra:table([['日期','2026年6月1日']])});
  assert.deepEqual(['title','addressee','signer'].map(key=>parsed.blocks.filter(b=>!b.cell&&b.slots.some(s=>s.key===key)).length),[1,1,1]);
  assert.equal(parsed.blocks.filter(b=>b.disposition==='FLOW').length,3);
  // 表格里自动认出的栏目不算用户写好的标记，缺标题时照样要问。
  const untitled=parseDocx(fixture(lines.to+lines.b1+lines.b2+lines.b3+table([['日期','2026年6月1日']])));
  assert.ok(openDoubts(untitled).some(d=>d.items.includes('title')));
});
test('clearing an old attachment leaves the closing imprint alone',()=>{
  const imprint=table([['抄送：示例机关。'],['示例办公室 2026年11月8日印发']]);
  const parsed=cleared(parse({date:lines.date+para('附件1')+table([['项目','内容'],['示例','说明']])+para('')+imprint+para('（共印10份）')}),'appendix_text');
  assert.deepEqual(['cc','print_info'].map(key=>compileTemplate(parsed).manifest.fields.some(f=>f.key===key)),[true,true]);
  // 抄送机关写了几行时，后面的几行也属于版记，不算附件。
  const wrapped=parse({date:lines.date+para('附件1')+para(long)+para('抄送：市委各部门，示例机关，')+para('市法院，市检察院。')+para('示例办公室 2026年11月8日印发')});
  assert.equal(block(wrapped,'市法院，市检察院。').disposition,'REMOVE');
  assert.equal(block(wrapped,'抄送：市委各部门，示例机关，').disposition,'FIELD');
  assert.equal(block(wrapped,'示例办公室 2026年11月8日印发').disposition,'FIELD');
});
test('a stray line after the copies is left for the user',()=>{
  const parsed=parse({date:lines.date+para('抄送：市委各部门。')+para('示例工作安排')});
  assert.equal(block(parsed,'示例工作安排').disposition,'REVIEW');
});
test('a roster whose last row mentions printing is still an old attachment',()=>{
  const parsed=parse({date:lines.date+para('附件1')+table([['序号','名称'],['1','某某办法'],['2','某局关于印发某某办法的通知']])});
  assert.equal(compileTemplate(cleared(parsed,'appendix_text')).cleanDocx.length>0,true);
  assert.doesNotMatch(plain(main(compileTemplate(cleared(parsed,'appendix_text')).cleanDocx)),/序号|某某办法/);
});
test('the institution named in the masthead may appear again elsewhere',()=>{
  const name='示例市政府办公室（大数据服务管理局）', parsed=parse({number:para(name,'center',36,{red:true})+lines.number,date:lines.date+para('附件1')+para(name+'负责解释。')+para(name)});
  assert.equal(block(parsed,name).disposition,'KEEP');
  assert.match(plain(main(compileTemplate(cleared(parsed,'appendix_text')).cleanDocx)),/大数据服务管理局/);
});
test('an approval table between the body and the signature is not part of the old body',()=>{
  const parsed=parse({extra:table([['领导签字：'],[''],['经办人签字：']])});
  assert.deepEqual(openDoubts(parsed),[]);
  const text=plain(main(compileTemplate(parsed).cleanDocx));
  assert.match(text,/领导签字：[\s\S]*经办人签字：/);
});
test('pictures the user keeps survive when the old text is replaced, loose lines and boxes do not',()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=','base64');
  const picture='<w:p><w:r><w:pict><v:shape id="i" style="width:12pt;height:12pt"><v:imagedata r:id="logo"/></v:shape></w:pict></w:r></w:p>';
  const box=inner=>'<w:r><w:pict><v:shape id="b" style="width:90pt;height:40pt"><v:textbox><w:txbxContent>'+inner+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r>';
  const line='<w:r><w:pict><v:line id="ln" from="0,0" to="400pt,0"/></w:pict></w:r>';
  const sample=inner=>parse({b2:'<w:p><w:r><w:t>坚持问题导向，明确责任分工，按月报送进展情况。</w:t></w:r>'+box(inner)+line+'</w:p>'},{'word/media/logo.png':png},
    '<Relationship Id="logo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>');
  const kept=sample(picture);
  kept.images=kept.images.map(i=>({...i,keep:true}));
  const files=readZip(compileTemplate(kept).cleanDocx);
  assert.ok(files.has('word/media/image1.png'));
  assert.doesNotMatch(files.get('word/document.xml').toString(),/v:line/);
  const noted=change(sample(para('旧批注')),'旧批注',{disposition:'REMOVE'}), xml=main(compileTemplate(noted).cleanDocx);
  assert.doesNotMatch(xml,/v:line|txbxContent|旧批注/);
});
test('keeping an attachment restores its fields and their locks',()=>{
  const parsed=parse({date:lines.date+para('附件1')+table([['文号','{{编号}}'],['金额','金额：{{金额}} 元']])});
  const before=parsed.base.filter(b=>b.cell&&b.slots.length).map(b=>b.slots);
  // 附件里写了标记的，附件本身就是模板的一部分，不默认清除。
  assert.deepEqual(overview(parsed).cleared,[]);
  const cells=parsed.blocks.filter(b=>b.cell&&b.text.includes('{{'));
  assert.deepEqual(cells.map(b=>b.disposition),['FIELD','FIELD']);
  assert.deepEqual(cells.map(b=>b.slots),before);
  assert.equal(block(parsed,'文号').disposition,'KEEP');
});
test('a later answer keeps earlier manual changes',async t=>{
  const typert={TypertRemoteService:class{},Remote(fn,context){context.addInitializer(()=>{});},RemoteError:Error};
  const {call,filePath,rpc}=await harness(t,{typert});
  await writeFile(filePath,fixture(para('示例工作领导小组','center',22)+para('第二次会议','center',20)+lines.to+lines.b1+lines.b1+lines.b3+para('零散说明','center',12)));
  const {draftId}=await call('gwt_import',{filePath});
  let revision=1;
  const page=async()=>rpc.getImportDraft(draftId,1,50), line=p=>p.blocks.find(b=>b.text==='第二次会议');
  const point=async(item,...texts)=>{const {blocks}=await page();await rpc.updateImportDraft(draftId,revision++,{pick:{item,ids:texts.map(t=>blocks.find(b=>b.text===t).id)}});};
  await point('title','示例工作领导小组','第二次会议');
  await rpc.updateImportDraft(draftId,revision++,{blocks:[{id:line(await page()).id,disposition:'KEEP'}]});
  await point('body_end','特此通知。');
  assert.equal(line(await page()).disposition,'KEEP');
});
test('an accepted finding does not hide a new one about another line',()=>{
  const flow={disposition:'FLOW',slots:[],role:'body'};
  let parsed=parse({date:lines.date+para('2026年11月9日','right')});
  for(const [text,values] of [['2026年11月8日',flow],['示例市人民政府办公室',flow],['2026年11月9日',{disposition:'REMOVE',slots:[]}]]) parsed=change(parsed,text,values);
  parsed=accept(parsed,'date');
  assert.ok(!openDoubts(parsed).some(d=>d.items.includes('date')),'答过的不再问');
  parsed=change(parsed,'2026年11月9日',flow);
  assert.ok(openDoubts(parsed).some(d=>d.items.includes('date')&&d.reason.includes('11月9日')&&d.reason.includes('当成了正文')));
});
test('columns left empty in the sample can still be filled',()=>{
  for(const [changes,key] of [[{date:para('日期：','right')},'date'],[{date:para('日期：    ','right')},'date'],[{date:para('      日期： ')},'date'],
    [{number:para('示政发〔2026〕1号 签发人：','center')},'issuer_person'],[{number:para('示政发〔2026〕1号 签发人：   ','center')},'issuer_person']]){
    const compiled=compileTemplate(discard(parse(changes)));
    assert.ok(product(compiled,{[key]:'填好的内容'}).some(x=>/[:：]\s*填好的内容\s*$/.test(x)),JSON.stringify(changes));
  }
});
test('clearing the first title line does not promote the second one',()=>{
  const parsed=change(parse({title:para('关于开展示例工作','center',22)+para('的通知','center',22)}),'关于开展示例工作',{disposition:'REMOVE',slots:[]});
  assert.equal(overview(parsed).items.find(x=>x.item==='title').text,'');
  assert.ok(openDoubts(parsed).some(d=>d.items.includes('title')));
});
test('numbered paragraphs borrowed as a body sample lose their numbering',()=>{
  const num='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const numbering='<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="%1、"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
  const parsed=parse({b1:para(long+long,'left',16,{extra:num}),b2:para(long+'请遵照执行。','left',16,{extra:num})},{'word/numbering.xml':numbering},
    '<Relationship Id="num" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>');
  const {body}=JSON.parse(compileTemplate(parsed).prototypes);
  assert.equal(body.numbering,'manual');
  assert.doesNotMatch(body.xml,/w:numId w:val="[1-9]/);
  assert.match(body.xml,/w:numId w:val="0"/);
});
test('the issue line of a bulletin and the closing are filled separately',()=>{
  const parsed=parse({number:para('示例简报','center',36,{red:true})+para('第3期','center')+para('市教育局办公室  2026年10月18日')});
  const keys=text=>block(parsed,text).slots.map(s=>s.key), first=keys('市教育局办公室  2026年10月18日');
  assert.equal(first.length,2);
  assert.ok(!first.some(key=>['signer','date'].includes(key)));
  assert.ok(block(parsed,'市教育局办公室  2026年10月18日').slots.every(s=>s.policy==='user_only'&&!s.required));
  assert.deepEqual([...keys('示例市人民政府办公室'),...keys('2026年11月8日')],['signer','date']);
});
test('copies reported upwards keep their own wording',()=>{
  const last=(text,value)=>{const compiled=compileTemplate(parse({date:lines.date+para(text)}));
    const key=compiled.manifest.fields.find(f=>/抄/.test(f.label)).key;return product(compiled,{[key]:value}).at(-1);};
  assert.equal(last('（抄报：旧单位）','抄送：市政府。'),'（抄报：市政府）');
  assert.equal(last('（抄报：旧单位）','抄报：市政府'),'（抄报：市政府）');
  assert.equal(last('抄报：示例局。','市政府'),'抄报：市政府。');
  assert.equal(last('抄送：示例局。','市政府'),'抄送：市政府。');
  assert.doesNotMatch(last('（抄报：旧单位）',''),/抄报|（|）/);
  const both=parse({date:lines.date+para('抄报：示例局。')+para('抄送：市法院。')});
  assert.notEqual(block(both,'抄报：示例局。').slots[0].key,block(both,'抄送：市法院。').slots[0].key);
});
test('a body paragraph that carries a section break leaves neither old text nor a stray part behind',()=>{
  const section='<w:sectPr><w:pgMar w:top="2222"/></w:sectPr>', parsed=parse({b1:para(long).replace('</w:pPr>',section+'</w:pPr>'),b2:'',b3:''});
  const compiled=compileTemplate(parsed),{stops,notes}=checkTemplate(parsed,compiled);
  assert.doesNotMatch(plain(main(compiled.cleanDocx)),/提高办理质量/);
  assert.deepEqual([stops,notes],[[],[]]);
});
test('unusual paragraphs are recognised in time',()=>{
  const time=fn=>{const start=cpu();fn();return cpu()-start;};
  for(const filler of [' ','　','（','、','年','X','_','1','中','：']){
    const text=filler.repeat(20000);
    for(const line of [text+'示例市政府文件',text+'：','抄送：'+text+'印发']) assert.ok(time(()=>parse({title:para(line)+lines.title}))<1500,JSON.stringify(filler)+line.length);
  }
  const many=parseDocx(fixture(lines.title+Array.from({length:4000},(_,i)=>para(long,'left',16,{extra:'<w:spacing w:line="'+(300+i)+'"/>'})).join('')+lines.signer+lines.date));
  assert.ok(time(()=>flowSamples(many.blocks,many.docs.get('word/styles.xml')))<400);
});
test('the import result shown to the model carries counts only',async t=>{
  const {call,filePath}=await harness(t);
  await writeFile(filePath,doc({extra:para('零散说明','center',12)}));
  const result=await call('gwt_import',{filePath});
  assert.ok(!Object.values(result).some(value=>Array.isArray(value)),JSON.stringify(Object.keys(result)));
});
test('a date or a bare name in large red text is not a masthead',()=>{
  for(const text of ['欧阳明 2026年3月4日','郑国栋']) assert.notEqual(block(parse({number:para(text,'center',36,{red:true})}),text).disposition,'KEEP',text);
  for(const text of ['示例简报','简 报','示例市人民政府']) assert.equal(block(parse({number:para(text,'center',36,{red:true})+para('第3期','center')}),text).disposition,'KEEP',text);
});
test('an answer that changes nothing is not offered again',()=>{
  let parsed=parse({extra:para('示例联系电话：010-66668888')+table([['姓名','单位'],['某某','某单位']])+para(long)});
  for(let i=0;i<8;i++){
    const [doubt]=openDoubts(parsed);
    if(!doubt) return;
    const {wanted,changes,...found}=answer(parsed,doubt.id,doubt.options.length?0:null), ids=new Set((changes||[]).map(c=>c.id));
    parsed={...parsed,...found};
    if(changes) parsed={...parsed,blocks:parsed.blocks.map(b=>ids.has(b.id)?{...b,disposition:'REMOVE',drop:true,slots:[]}:b)};
  }
  assert.fail('疑问一直答不完');
});
test('a template saved without a body area says so',()=>{
  const parsed=parse(), bare={...parsed,blocks:parsed.blocks.map(b=>b.disposition==='FLOW'?{...b,disposition:'REMOVE'}:b)};
  assert.ok(compileTemplate({...bare,blocks:bare.blocks.map(b=>b)}).notes.some(n=>n.includes('没有正文区')));
  assert.ok(!compileTemplate(parsed).notes.some(n=>n.includes('没有正文区')));
});

// 以下三条来自 2026-12-22 在小智办公里的实测。
const values={title:'标题',date:'2026年1月1日',signer:'落款',doc_no:'文号',addressee:'部门',bodyMarkdown:'正文'};
const written=async(t,options)=>{
  const h=await harness(t,options), {jobId}=await h.call('gwt_prepare',{templateName:'通知模板'});
  return {...h,output:(await h.rpc.submitSupplementAndRender(jobId,1,values,'','s')).outputPath};
};
// 模拟单位模板指定的公文字体，本机没有时右侧预览的汉字是空白。
const withFonts=async path=>{
  const files=readZip(await readFile(path)), name='word/document.xml';
  files.set(name,Buffer.from(files.get(name).toString().replace(/<w:rPr>/g,'<w:rPr><w:rFonts w:eastAsia="方正小标宋简体"/>').replace(/<w:r><w:t/g,'<w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/></w:rPr><w:t')));
  await writeFile(path,writeZip(files));
};
test('the sidebar shows a copy of the finished file without fonts this computer may lack',async t=>{
  const {rpc,output,server,sessions,account}=await written(t);
  await withFonts(output);
  const before=await readFile(output);
  assert.match(main(before),/w:rFonts/);
  // 断网、重启后找不到任务，都不影响看本机成品。
  server.offline=true; sessions.get=()=>undefined;
  const {previewPath}=await rpc.previewOutput(output), copy=await readFile(previewPath);
  assert.notEqual(previewPath,output);
  for(const [name,data] of readZip(copy)) assert.doesNotMatch(data.toString(),/<w:rFonts/,name);
  assert.equal(plain(main(copy)),plain(main(before)));
  assert.deepEqual(await readFile(output),before,'成品文件不能改动');
  assert.equal((await rpc.previewOutput(output)).previewPath,previewPath,'没改过就不再另开一份');
  // 用户在 Word 里改过再看，要看到改后的内容，旧副本随之清理。
  const files=readZip(before);
  // Word 和 WPS 保存后，声明与根节点之间有回车换行。
  files.set('word/document.xml',Buffer.from(main(before).replace('正文','改过的正文').replace('<w:document','\r\n<w:document')));
  await writeFile(output,writeZip(files));
  const next=(await rpc.previewOutput(output)).previewPath;
  assert.match(plain(main(await readFile(next))),/改过的正文/);
  parseDocx(await readFile(next));
  await assert.rejects(access(previewPath),{code:'ENOENT'});
  account.switch();
  await assert.rejects(access(next),{code:'ENOENT'});
  await access(output);
});
test('only finished files made by the plugin can be copied for preview',async t=>{
  const {rpc,output,dir,filePath}=await written(t);
  for(const path of [filePath,join(dir,'公文-说明.docx'),'公文-'+output.split('公文-')[1],output+'.txt',null,{}]) await assert.rejects(rpc.previewOutput(path),{code:'NOT_FOUND'},String(path));
  await rename(output,output+'.bak');
  await assert.rejects(rpc.previewOutput(output),{code:'NOT_FOUND'});
  await rm(output+'.bak');
});
test('body headings start from the first level the template has',()=>{
  const heads=(extra,bodyMarkdown)=>{
    const compiled=compileTemplate(discard(parse(extra)));
    const fields=Object.fromEntries(compiled.manifest.fields.map(f=>[f.key,'新'+f.label.slice(0,4)]));
    return plain(main(renderDocument({...compiled,fields,bodyMarkdown}).docx)).split('\n').filter(line=>/会议|要求|材料/.test(line)).map(line=>line.trim());
  };
  const both={b2:para('一、示例安排')+para('（一）示例分工')+para('1.示例步骤')+lines.b2};
  assert.deepEqual(heads(both,'## 会议时间\n\n## 会议地点\n### 有关要求\n## 有关材料'),['一、会议时间','二、会议地点','（一）有关要求','三、有关材料']);
  assert.deepEqual(heads(both,'# 会议时间\n## 有关要求\n# 会议地点'),['一、会议时间','（一）有关要求','二、会议地点']);
  // 单位模板的正文本来就只用「（一）」时照模板来。
  const second={b2:para('（一）示例分工')+lines.b2+para('（二）示例进度')};
  assert.deepEqual(heads(second,'## 会议时间\n## 会议地点'),['（一）会议时间','（二）会议地点']);
  assert.deepEqual(heads({b2:para('1.示例步骤')+lines.b2},'## 会议时间\n### 有关要求\n## 会议地点'),['一、会议时间','（一）有关要求','二、会议地点']);
});
test('the import result counts only what the person has to deal with',async t=>{
  const {call,filePath}=await harness(t);
  await writeFile(filePath,doc({date:lines.date+para('附件','left',16,{extra:'<w:pageBreakBefore/>'})+para('示例人员名单','center',22)+table([['姓名','单位'],['某某','某单位'],['某某','某单位']])}));
  const old=await call('gwt_import',{filePath});
  assert.deepEqual([old.doubtCount,old.pendingCount],[0,0],'默认清除的旧附件不用用户处理');
  assert.ok(!('blockCount' in old) && !('reviewCount' in old),'总数会被当成待处理数');
  assert.match(old.hint,/没有需要点选的地方/);
  assert.match(old.hint,/旧附件.*已默认清除/);
  assert.doesNotMatch(old.hint,/段待确认|张图片/);
  await writeFile(filePath,doc());
  const clean=await call('gwt_import',{filePath});
  assert.deepEqual([clean.doubtCount,clean.pendingCount],[0,0]);
  assert.match(clean.hint,/没有需要点选的地方/);
  assert.doesNotMatch(clean.hint,/清除/);
  await writeFile(filePath,doc({extra:para('零散说明','center',12)}));
  const loose=await call('gwt_import',{filePath});
  assert.ok(loose.doubtCount+loose.pendingCount>=1);
});
