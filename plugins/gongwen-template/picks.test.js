import test from 'node:test';
import assert from 'node:assert/strict';
import {access,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fixture,p} from './fixtures.js';
import {harness} from './test-support.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {all,parseXml,textOf} from './lib/xml.js';
import {readZip} from './lib/zip.js';
import {answer,openDoubts,overview,pick,pickList} from './lib/review.js';

// 用户指定位置之后的结果。例子来自 2026-12-23 的审查，每条都曾经出错。
const title='关于工作的通知', line='各项工作请按要求完成。', day='2024年1月2日';
const doc=(...rows)=>parseDocx(fixture(rows.map(x=>x.startsWith('<')?x:p(x)).join('')));
const table=(...cells)=>'<w:tbl><w:tr>'+cells.map(x=>'<w:tc>'+p(x)+'</w:tc>').join('')+'</w:tr></w:tbl>';
const centred=(text,size)=>'<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t>'+text+'</w:t></w:r></w:p>';
const point=(parsed,item,...ids)=>{const found=pick(parsed,item,ids);assert.ok(found && !found.failed,item+' '+ids);return {...parsed,...found};};
const reply=(parsed,item,choice)=>{const doubt=openDoubts(parsed).find(d=>d.items.includes(item));assert.ok(doubt,item);return {...parsed,...answer(parsed,doubt.id,choice)};};
const settled=parsed=>({...parsed,blocks:parsed.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'REMOVE',slots:[]}:b)});
const texts=docx=>all(parseXml(readZip(docx).get('word/document.xml')),'w:p').map(x=>all(x,'w:t').map(textOf).join('')).filter(Boolean);
const master=parsed=>texts(compileTemplate(settled(parsed)).cleanDocx).join('\n');
const status=(parsed,item)=>overview(parsed).items.find(x=>x.item===item).status;
const keys=b=>b.slots.map(s=>s.key);
const at=(parsed,id)=>parsed.blocks.find(b=>b.id===id);
const flow=parsed=>parsed.blocks.filter(b=>b.disposition==='FLOW').map(b=>b.id);

test('names and units in front of a date never stay in the template',()=>{
  for(const front of ['翟明签字日期：','尤丽时间：','清华大学日期：','东湖街道时间：','翟明 ']){
    const text=master(point(doc(front+day,title),'date','b1'));
    assert.ok(!text.includes(front.replace(/[：\s]|日期|时间/g,'')),front+text);
  }
  for(const front of ['日期：','承诺日期：','检查时间：','会议时间：']) assert.ok(master(point(doc(front+day,title),'date','b1')).includes(front),front);
});
test('a filled signature column is replaced, only truly blank ones are kept',()=>{
  for(const text of ['单位：电子技术服务公司  联系人：','单位：电子技术服务公司联系人：','承诺人：技术服务部  日期：']) assert.ok(!/技术服务/.test(master(point(doc('{{标题}}',text),'signer','b2'))),text);
  for(const text of ['承诺单位（盖章）：____  法定代表人（签字）：____','紧急联系人（直系亲属）：    报考人签字：']) assert.equal(at(point(doc('{{标题}}',text),'signer','b2'),'b2').disposition,'KEEP',text);
});
test('old sentences cannot be kept by first calling them a field',async t=>{
  const typert={TypertRemoteService:class{},Remote(fn,context){context.addInitializer(()=>{});},RemoteError:Error};
  for(const [text,first] of [['各成员单位请务必在周五之前交齐纸质材料。',true],['各成员单位请务必在周五之前交齐纸质材料',true],['各成员单位请务必在周五之前交齐纸质材料',false]]){
    const {rpc,call,filePath}=await harness(t,{typert});
    await writeFile(filePath,fixture([title,line,text,day].map(x=>p(x)).join('')));
    const {draftId}=await call('gwt_import',{filePath});
    let revision=1;
    if(first) await rpc.updateImportDraft(draftId,revision++,{pick:{item:'signer',ids:['b3']}});
    await rpc.updateImportDraft(draftId,revision++,{blocks:[{id:'b3',disposition:'KEEP'}]});
    await assert.rejects(rpc.previewImportDraft(draftId,revision,'clean'),/RESIDUE/,text+first);
  }
  // 单位名称可以由用户决定固定下来。
  const {rpc,call,filePath}=await harness(t,{typert});
  await writeFile(filePath,fixture([title,'各县区人民政府，市政府各部门、各直属机构：',line,'示例市工作领导小组办公室',day].map(x=>p(x)).join('')));
  const {draftId}=await call('gwt_import',{filePath});
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:'b2',disposition:'KEEP'},{id:'b4',disposition:'KEEP'}]});
  assert.ok((await rpc.previewImportDraft(draftId,2,'clean')).previewPath);
});
test('a marked paragraph can be pointed at, and a marked title gives way to the chosen one',()=>{
  const marked=point(doc('海川局{{张三签字}}',title),'signer','b1');
  assert.deepEqual(keys(at(marked,'b1')),['signer']);
  assert.doesNotMatch(master(marked),/海川局|张三/);
  const moved=point(doc('{{标题}}',title,'{{正文}}'),'title','b2');
  assert.deepEqual(moved.blocks.filter(b=>keys(b).includes('title')).map(b=>b.id),['b2']);
  assert.deepEqual(flow(point(doc('{{标题}}','{{正文}}',line,line),'body_start','b3')),['b3','b4']);
});
test('units signing together are filled in separately, with or without a date on the line',()=>{
  const right=text=>p(text).replace('<w:p>','<w:p><w:pPr><w:jc w:val="right"/></w:pPr>'), joint=doc(title,line,right('甲市教育局'),right('乙市教育局 '+day));
  for(const parsed of [joint,point(joint,'signer','b3','b4'),point(joint,'date','b4')]){
    const compiled=compileTemplate(settled(parsed)), signers=compiled.manifest.fields.filter(f=>/落款/.test(f.label));
    assert.deepEqual(signers.map(f=>[f.label,f.policy]),[['落款机关','user_only'],['落款机关2','user_only']]);
    assert.equal(compiled.manifest.fields.filter(f=>f.key==='date').length,1);
  }
  // 前面是空白签名栏时，第一个能填的单位才是落款机关。
  assert.deepEqual(keys(at(point(doc(title,line,'承诺单位（盖章）：','示例市某某局',day),'signer','b3','b4'),'b4')),['signer']);
});
test('words in front of several dates stay separate fields',()=>{
  const parsed=point(doc(title,line,'附件：甲图 '+day,'附件：乙图 '+day),'date','b3','b4');
  assert.notEqual(keys(at(parsed,'b3'))[0],keys(at(parsed,'b4'))[0]);
  assert.doesNotMatch(master(parsed),/甲图|乙图/);
});
test('every usual date form can share a line with the signer',()=>{
  for(const form of ['2024-01-02','2024.01.02','2024/01/02','2024年1月2号',day,'二〇二四年一月二日','    年  月  日']) for(const order of [['date','signer'],['signer','date']]){
    const parsed=order.reduce((q,item)=>point(q,item,'b3'),doc(title,line,'南城教育局 '+form));
    assert.deepEqual(keys(at(parsed,'b3')),['signer','date'],form+order);
    assert.equal(master(parsed).split('\n').at(-1).replace(/\s/g,''),'⟦GWT:signer⟧⟦GWT:date⟧',form);
  }
});
test('lines outside the chosen signer are no longer signers',()=>{
  const source=doc(title,line,'张三签字','李四签字',day);
  assert.equal(at(point(source,'signer','b3'),'b4').disposition,'REVIEW');
  const none=point(source,'signer');
  assert.equal(status(none,'signer'),'absent');
  assert.ok(['b3','b4'].every(id=>at(none,id).disposition==='REVIEW'));
});
test('a document number split over two lines is written once, beside the issuer',()=>{
  const compiled=compileTemplate(settled(point(doc('市政发','〔2024〕1号 签发人：张三','{{正文}}'),'doc_no','b1','b2')));
  const made=texts(renderDocument({...compiled,fields:{doc_no:'新文号',issuer_person:'李四'},bodyMarkdown:'新正文。'}).docx);
  assert.deepEqual(made.map(x=>x.replace(/\s/g,'')),['新文号签发人：李四','新正文。']);
});
test('the body may start and end on the same paragraph',()=>{
  const source=doc(title,line,'特此通知。',day);
  for(const order of [['body_start','body_end'],['body_end','body_start']]) assert.deepEqual(flow(order.reduce((q,item)=>point(q,item,'b3'),source)),['b3'],order.join());
});
test('a chosen table cell is not swept away with the old table',()=>{
  const parsed=point(doc(title,line,table('甲市教育局','旧内容'),day),'signer','b3');
  assert.equal(status(parsed,'signer'),'found');
  const clear=openDoubts(parsed).find(d=>d.item==='body_text');
  assert.deepEqual(clear.options[0].clear,['b4']);
  const ids=new Set(clear.options[0].clear);
  assert.match(master({...parsed,blocks:parsed.blocks.map(b=>ids.has(b.id)?{...b,disposition:'REMOVE',drop:true,slots:[]}:b)}),/⟦GWT:signer⟧/);
});
test('an option says everything it changes, and adding a title line keeps the first one',()=>{
  const source=parseDocx(fixture(centred(title,24)+centred('根据要求：',22)+p(line)+p(day))), doubt=openDoubts(source).find(d=>d.items.includes('body_start'));
  const choice=doubt.options.findIndex(o=>o.picks.title);
  assert.match(doubt.options[choice].text,/各项工作.*根据要求.*标题/);
  const next={...source,...answer(source,doubt.id,choice)};
  assert.deepEqual(overview(next).items[0].text,title+'根据要求：');
});
test('saying there is no signer leaves the question about the date open',()=>{
  const source=doc(title,'为落实年度工作安排，请各单位按时完成任务，并于周五下班前提交书面报告。','工作组',day+'（印）');
  assert.match(openDoubts(source).find(d=>d.item==='date').options[0].text,/工作组.*落款/);
  const next=point(source,'signer'), doubt=openDoubts(next).find(d=>d.item==='date');
  assert.deepEqual(doubt.options.map(o=>o.picks),[{date:['b4']}]);
  const done={...next,...answer(next,doubt.id,0)};
  assert.deepEqual([status(done,'date'),status(done,'signer')],['found','absent']);
});
test('correcting one item never declares the whole file an official document',()=>{
  let parsed=doc('问：工作如何？','答：一切正常。');
  parsed=reply(parsed,'kind',null);
  parsed=point(parsed,'signer');
  assert.equal(parsed.structure.kind,'other');
  assert.ok(parsed.blocks.every(b=>b.disposition==='REVIEW'));
  // 指了正文的首尾，也只有这几段算正文。
  parsed=point(point(doc('问：工作如何？','答：一切正常。','问：还有吗？'),'body_start','b1'),'body_end','b2');
  assert.deepEqual([flow(parsed),at(parsed,'b3').disposition],[['b1','b2'],'REVIEW']);
});
test('a file without any body can be confirmed as such',()=>{
  let parsed=doc('抄送：'+'甲'.repeat(22),'抄报：'+'乙'.repeat(22));
  if(openDoubts(parsed).some(d=>d.item==='kind')) parsed=reply(parsed,'kind',null);
  const doubt=overview(parsed).doubts.find(d=>d.item==='body_start');
  assert.equal(doubt.now,'没有正文');
  parsed=reply(parsed,'body_start',null);
  assert.deepEqual(openDoubts(parsed),[]);
  parsed=point(doc(title,line,'特此通知。',day),'body_start');
  assert.deepEqual(flow(parsed),[]);
  assert.deepEqual(flow(point(parsed,'body_start','b2')),['b2','b3']);
});
test('blank fields are not preselected where nobody can see them',()=>{
  const source=doc(table('标题',''),'新标题'), list=pickList(source,'title');
  assert.ok(list.selected.every(id=>list.lines.some(x=>x.id===id)));
  const next=point(source,'title','b3');
  assert.deepEqual(next.blocks.filter(b=>keys(b).includes('title')).map(b=>b.id),['b3']);
});
test('pointing at a very long paragraph stays quick',()=>{
  const source=doc(title,'X'.repeat(60000)+'试'), start=performance.now();
  pick(source,'date',['b2']);
  assert.ok(performance.now()-start<3000);
});

const typert={TypertRemoteService:class{},Remote(fn,context){context.addInitializer(()=>{});},RemoteError:Error};
async function draft(t,...rows){
  const host=await harness(t,{typert});
  await writeFile(host.filePath,fixture(rows.map(x=>p(x)).join('')));
  const {draftId}=await host.call('gwt_import',{filePath:host.filePath});
  let revision=1;
  return {...host,draftId,page:()=>host.rpc.getImportDraft(draftId,1,50),update:patch=>host.rpc.updateImportDraft(draftId,revision++,patch)};
}
test('a renamed field keeps its name and limits when another item is corrected',async t=>{
  const {page,update}=await draft(t,title,'各单位','甲市办公室',day), field=async()=>{const {slots:[s]}=(await page()).blocks[2];return [s.label,s.policy,s.required];};
  const [slot]=(await page()).blocks[2].slots;
  await update({blocks:[{id:'b3',disposition:'FIELD',slots:[{...slot,label:'责任单位',policy:'user_only',required:true}]}]});
  assert.deepEqual(await field(),['责任单位','user_only',true]);
  await update({pick:{item:'addressee',ids:['b2']}});
  assert.deepEqual(await field(),['责任单位','user_only',true]);
  // 后来又把落款指到别处，先前改名的那一段让位。
  await update({pick:{item:'signer',ids:['b2']}});
  assert.deepEqual((await page()).blocks.filter(b=>b.slots.some(s=>s.key==='signer')).map(b=>b.id),['b2']);
});
test('moving the end of the body leaves the chosen title alone',()=>{
  const long='甲'.repeat(80)+'。';
  let parsed=doc('首页提示',line,title,long,long,day);
  parsed=point(parsed,'body_end','b1');
  parsed=point(parsed,'title','b3');
  parsed=point(parsed,'body_end','b5');
  assert.deepEqual(parsed.picks.title,['b3']);
  assert.equal(parsed.blocks.find(b=>b.id==='b3').slots[0]?.key,'title');
});
test('a bare name cannot be kept by hand, ordinary headings can',()=>{
  for(const [text,ok] of [['郑国栋',false],['欧阳明月',false],['佟大伟同志 年 月 日',false],['日期：佟大伟',false],['承诺人：佟大伟  日期：',false],['佟大伟（签字）',false],
    ['金额',true],['高新区',true],['会议安排',true],['主办单位：甲市教育局',true],['承诺人：  日期：    年  月  日',true],['领导同志',true]]) {
    const parsed=doc(title,line,text,day), blocks=parsed.blocks.map(b=>b.id==='b3'?{...b,disposition:'KEEP',slots:[]}:b.disposition==='REVIEW'?{...b,disposition:'REMOVE',slots:[]}:b);
    if(!ok) { assert.throws(()=>compileTemplate({...parsed,blocks}),{code:'RESIDUE'},text); continue; }
    // 不是空白栏目的，预览后要列出来请用户核对。
    assert.equal(compileTemplate({...parsed,blocks}).notes.some(n=>n.includes('原样留在模板里')&&n.includes(text.slice(0,4))),!text.startsWith('承诺人'),text);
  }
});
test('paragraphs just cleared are not offered as body again',async t=>{
  const long='甲'.repeat(80)+'。', {page,update}=await draft(t,title,line,long,long,day);
  await update({pick:{item:'body_end',ids:['b2']}});
  await update({blocks:[{id:'b3',disposition:'REMOVE'},{id:'b4',disposition:'REMOVE'}]});
  assert.deepEqual((await page()).outline.doubts.filter(d=>d.item.startsWith('body_')),[]);
});
test('clearing a chosen title brings the question back, also after correcting something else',async t=>{
  const {page,update}=await draft(t,title,'甲'.repeat(80)+'。',day), asked=async()=>(await page()).outline.doubts.some(d=>d.item==='title');
  await update({pick:{item:'title',ids:['b1']}});
  assert.equal(await asked(),false);
  await update({blocks:[{id:'b1',disposition:'REMOVE'}]});
  assert.equal(await asked(),true);
  await update({pick:{item:'date',ids:['b3']}});
  assert.equal(await asked(),true);
});
test('two windows opening the same product both keep their preview',async t=>{
  const {rpc,filePath}=await harness(t,{typert}), path=join(filePath,'..','公文-'+randomUUID()+'.docx');
  await writeFile(path,fixture(p('甲')));
  const made=await Promise.all([1,2,3].map(()=>rpc.previewOutput(path)));
  for(const {previewPath} of made) await access(previewPath);
  await writeFile(path,fixture(p('乙')));
  const [next]=await Promise.all([rpc.previewOutput(path),rpc.previewOutput(path)]);
  assert.match(texts(await (await import('node:fs/promises')).readFile(next.previewPath)).join(),/乙/);
});
