import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {fixture,p,cpu} from './fixtures.js';
import {harness} from './test-support.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {all,parseXml,textOf} from './lib/xml.js';
import {readZip} from './lib/zip.js';
import {openDoubts,overview,pick} from './lib/review.js';
import {onlyLabels} from './lib/structure.js';

// 指定、手动修改和保存前检查互相影响的情况。例子来自 2026-12-23 的复审，每条都曾经出错。
const title='关于工作的通知', line='各项工作请按要求完成。', day='2024年1月2日', long='甲'.repeat(80)+'。';
const table=(...cells)=>'<w:tbl><w:tr>'+cells.map(x=>'<w:tc>'+p(x)+'</w:tc>').join('')+'</w:tr></w:tbl>';
const xml=rows=>fixture(rows.map(x=>x.startsWith('<')?x:p(x)).join(''));
const doc=(...rows)=>parseDocx(xml(rows));
const point=(parsed,item,...ids)=>{const found=pick(parsed,item,ids);assert.ok(found && !found.failed,item+' '+ids);return {...parsed,...found};};
const lines=bytes=>all(parseXml(readZip(bytes).get('word/document.xml')),'w:p').map(n=>all(n,'w:t').map(textOf).join(''));
const finished=parsed=>({...parsed,blocks:parsed.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'REMOVE',slots:[]}:b)});
const kept=(text,...rows)=>{const parsed=doc('{{标题}}',text,...rows);return finished({...parsed,blocks:parsed.blocks.map(b=>b.id==='b2'?{...b,disposition:'KEEP',slots:[]}:b)});};
const typert={TypertRemoteService:class{},Remote(fn,context){context.addInitializer(()=>{});},RemoteError:Error};
// 经真实的草稿接口操作。done 处理完剩下的疑问和待确认段落，返回母版文字和各字段。
async function draft(t,...rows){
  const host=await harness(t,{typert}), {rpc}=host;
  await writeFile(host.filePath,xml(rows));
  const {draftId}=await host.call('gwt_import',{filePath:host.filePath});
  const page=n=>rpc.getImportDraft(draftId,n||1,50), update=async patch=>rpc.updateImportDraft(draftId,(await page()).draftRevision,patch);
  async function done(){
    for(let i=0;i<20;i++){const [d]=(await page()).outline.doubts;if(!d) break;await update({answer:{id:d.id,choice:d.item.endsWith('_text')?0:null}});}
    const rest=(await page()).blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'}));
    if(rest.length) await update({blocks:rest});
    const {previewPath}=await rpc.previewImportDraft(draftId,(await page()).draftRevision,'clean');
    const {readFile}=await import('node:fs/promises'), text=lines(await readFile(previewPath)), slots=(await page()).blocks.filter(b=>b.disposition==='FIELD').flatMap(b=>b.slots.map(s=>({id:b.id,...s})));
    return {text,slots};
  }
  return {...host,draftId,page,update,done};
}

test('text beside a marker follows the same rule as any other kept text',()=>{
  for(const rows of [['翟明签字日期：{{日期}}'],['{{翟明签字}}{{日期}}']]){
    assert.throws(()=>compileTemplate(finished(point(doc(...rows),'date',rows[0].startsWith('<')?'b2':'b1'))),{code:'RESIDUE'},rows[0]);
  }
  // 写在标记左边一格的，识别时就不替用户留下。
  const cell=point(doc(table('翟明签字日期：','{{日期}}')),'date','b2'); assert.equal(cell.blocks[0].disposition,'REVIEW'); assert.doesNotMatch(lines(compileTemplate(finished(cell)).cleanDocx).join(''),/翟明/);
  assert.ok(compileTemplate(doc('{{标题}}','承诺日期：{{日期}}','{{正文}}')));
});
test('a unit name built from ordinary words is not a column name',()=>{
  for(const name of ['邮政公司联系人','电子技术服务公司联系电话','技术服务部经办人']){
    const parsed=doc('{{标题}}',name+'：张三');
    let text='';
    try{const {cleanDocx,manifest}=compileTemplate(finished(parsed));text=lines(cleanDocx).join('')+manifest.fields.map(f=>f.label).join('');}catch(e){assert.equal(e.code,'RESIDUE');}
    assert.doesNotMatch(text,/公司|服务部/,name);
  }
  for(const name of ['公司联系人','办公室电话','主管部门负责人','科室负责人','院系经办人','电子邮箱','邮政编码']) assert.ok(onlyLabels(name+'：'),name);
  assert.match(lines(compileTemplate(finished(doc('{{标题}}','公司联系人：张三'))).cleanDocx).join(''),/公司联系人：⟦/);
});
test('table labels and imprint cells are not exempt when kept by hand',()=>{
  const parsed=doc('{{标题}}',table('抄送：','电话：87654321'));
  const blocks=parsed.blocks.map(b=>b.text.startsWith('电话')?{...b,disposition:'KEEP',slots:[]}:b);
  assert.throws(()=>compileTemplate(finished({...parsed,blocks})),{code:'RESIDUE'});
});
test('old sentences, filled columns and written-out dates cannot be kept',()=>{
  for(const text of ['请各单位于周五前交回报名表。','请各单位按时到会。不得无故缺席。','承诺人：王小明日期：','二〇二四年一月二号','二〇二四年一月二日','２０２４年１月２号'])
    assert.throws(()=>compileTemplate(kept(text)),{code:'RESIDUE'},text);
  for(const text of ['特此通知。','（此件公开发布）','（此页无正文）','报名登记表','承诺人：    日期：    年  月  日','村民代表签字：','驻村干部签字：','工作人员（签字）','监护人签字：','经营者签名：'])
    assert.ok(compileTemplate(kept(text)),text);
});
test('every kept text that is not a plain column is listed for the user',()=>{
  const cells=['甲项','乙项','丙项','丁项','戊项','己项','庚项','辛项','壬项','高明'], parsed=doc('{{标题}}',table(...cells));
  const blocks=parsed.blocks.map(b=>b.cell?{...b,disposition:'KEEP',slots:[]}:b), note=compileTemplate({...parsed,blocks}).notes.join('');
  for(const text of cells) assert.ok(note.includes('「'+text+'」'),text);
});
test('a date kept by hand no longer counts as the chosen date',async t=>{
  const {page,update}=await draft(t,'{{标题}}','二〇二四年一月二号');
  await update({pick:{item:'date',ids:['b2']}});
  await update({blocks:[{id:'b2',disposition:'KEEP'}]});
  assert.notEqual((await page()).outline.items.find(x=>x.item==='date').status,'kept');
});
test('a field locked to people stays locked after another item is corrected',async t=>{
  const {update,done}=await draft(t,'{{事项}}',table('日期','{{事项}}'),line);
  await update({pick:{item:'date',ids:['b3']}});
  await update({blocks:[{id:'b1',required:false}]});
  await update({pick:{item:'date',ids:[]}});
  for(const s of (await done()).slots.filter(s=>s.label==='事项')) assert.equal(s.policy,'user_only',s.id);
});
test('choosing the same place again keeps the name and limits of the field',async t=>{
  const {page,update}=await draft(t,'{{标题}}',line,line);
  await update({blocks:[{id:'b1',label:'会议主题',policy:'user_only',required:false}]});
  for(const ids of [['b1'],['b1','b2']]){
    await update({pick:{item:'title',ids}});
    const [s]=(await page()).blocks[0].slots;
    assert.deepEqual([s.key,s.label,s.policy,s.required],['title','会议主题','user_only',false],ids.join());
  }
});
test('a marked signer and a second unit are filled in separately',()=>{
  for(const parsed of [doc('{{标题}}','{{正文}}','{{落款}}','乙市教育局',day),point(doc('{{落款}}','乙市教育局'),'signer','b1','b2')]){
    const {cleanDocx}=compileTemplate(finished(parsed)), text=lines(cleanDocx);
    assert.ok(text.filter(x=>x==='⟦GWT:signer⟧').length<=1,text.join());
  }
  // 来样自己写了两处同名标记，照来样的意思填同样的内容。
  assert.equal(lines(compileTemplate(doc('{{标题}}','{{落款}}','{{落款}}')).cleanDocx).filter(x=>x==='⟦GWT:signer⟧').length,2);
});
test('signing units stay separate after one is renamed and another cleared',async t=>{
  for(const [item,rows] of [['signer',['甲市教育局','乙市教育局','丙市教育局']],['date',['图甲'+day,'图乙'+day,'图丙'+day]]]){
    const {page,update,done}=await draft(t,...rows);
    await update({pick:{item,ids:['b1','b2','b3']}});
    const key=(await page()).blocks[1].slots[0].key;
    await update({blocks:[{id:'b2',slots:[{key,label:'乙方'}]}]});
    await update({blocks:[{id:'b1',disposition:'REMOVE'}]});
    await update({pick:{item:'doc_no',ids:[]}});
    const {slots}=await done(), of=id=>slots.find(s=>s.id===id);
    assert.notEqual(of('b2').key,of('b3').key,item);
    assert.equal(of('b2').label,'乙方',item);
    assert.notEqual(of('b3').label,'乙方',item);
    if(item==='signer') assert.ok(slots.some(s=>s.key==='signer'));
  }
});
test('further signing units can only be filled in by people',async t=>{
  const {page,update}=await draft(t,'甲市教育局','乙市教育局');
  await update({pick:{item:'signer',ids:['b1','b2']}});
  const [s]=(await page()).blocks[1].slots;
  assert.equal(s.policyLocked,true);
  await update({blocks:[{id:'b2',slots:[{key:s.key,policy:'model'}]}]});
  assert.equal((await page()).blocks[1].slots[0].policy,'user_only');
});
test('a field shared across pages keeps its size after another item is corrected',async t=>{
  const {page,update}=await draft(t,'{{事项}}',...Array(49).fill(''),'{{事项}}');
  await update({blocks:[{id:'b1',kind:'multi'}]});
  await update({pick:{item:'date',ids:[]}});
  assert.equal((await page(2)).blocks.at(-1).slots[0].kind,'multi');
});
test('a denied signer does not come back when old attachments are handled one by one',async t=>{
  const {page,update}=await draft(t,'{{标题}}','{{正文}}','附件',table('表格'),'张三签字');
  await update({pick:{item:'signer',ids:[]}});
  assert.deepEqual((await page()).outline.cleared.map(x=>[x.id,x.itemised]),[['appendix_text',false]]);
  await update({answer:{id:'appendix_text',choice:null}});
  assert.equal((await page()).outline.items.find(x=>x.item==='signer').status,'absent');
});
test('the person who signed off is kept when document numbers are merged',()=>{
  for(const [parsed,ids] of [[doc('{{文号}}','〔2024〕1号 签发人：张三'),['b1','b2']],[doc('{{标题}}',table('市政发〔2024〕1号 签发人：张三')),['b2']]]){
    const {cleanDocx,manifest}=compileTemplate(finished(point(parsed,'doc_no',...ids)));
    assert.deepEqual(manifest.fields.map(f=>f.key).filter(k=>k!=='title').sort(),['doc_no','issuer_person']);
    assert.equal(lines(cleanDocx).join('').split('⟦GWT:doc_no⟧').length,2);
  }
});
test('a stamp hint after the date does not hide it',()=>{
  for(const mark of ['（印）','(盖章)','（公章）']) for(const order of [['signer','date'],['date','signer']]){
    let parsed=doc('南城教育局 2024-01-02'+mark);
    for(const item of order) parsed=point(parsed,item,'b1');
    assert.deepEqual(parsed.blocks[0].slots.map(s=>s.key),['signer','date'],mark+order);
  }
});
test('options that a hand-made field would break are not offered',async t=>{
  const {page,update,rpc,draftId}=await draft(t,'{{正文}}','{{专题}}','甲'.repeat(40));
  await update({blocks:[{id:'b2',policy:'user_only'}]});
  const {outline,draftRevision}=await page();
  for(const d of outline.doubts) for(const text of d.options) assert.doesNotMatch(text,/到「甲/);
  await assert.rejects(rpc.updateImportDraft(draftId,draftRevision,{pick:{item:'body_end',ids:['b3']}}),/INVALID_ARGUMENT/);
  assert.equal((await page()).draftRevision,draftRevision);
});
test('an option also names what recognition changes along with it',()=>{
  const parsed=doc(title,line,'附件','甲市教育局 '+day), ask=openDoubts(parsed).find(d=>d.items.includes('date'));
  assert.match(ask.options[0].text,/甲市教育局.*落款/);
});
test('an old confirmation does not silence a question that came back',async t=>{
  const {page,update}=await draft(t,title,long,day), asked=async()=>(await page()).outline.doubts.some(d=>d.item==='title');
  await update({pick:{item:'title',ids:[]}});
  assert.equal(await asked(),false);
  await update({pick:{item:'title',ids:['b1']}});
  await update({blocks:[{id:'b1',disposition:'REMOVE'}]});
  assert.equal(await asked(),true);
  await update({pick:{item:'date',ids:['b3']}});
  assert.equal(await asked(),true);
});
test('a very long paragraph of ordinary words is handled quickly',()=>{
  const parsed=doc(title,'技术'.repeat(20000)+'说明',day), start=cpu();
  point(parsed,'date','b3');
  assert.ok(cpu()-start<1000);
});
test('saying there is no body clears the body marker and shows as such',()=>{
  const parsed=point(doc('{{标题}}','{{正文}}'),'body_start');
  assert.deepEqual(lines(compileTemplate(finished(parsed)).cleanDocx).filter(Boolean),['⟦GWT:title⟧']);
  assert.equal(overview(parsed).items.find(x=>x.item==='body').status,'absent');
});
test('doubts are worked out once per state and again after any change',()=>{
  const parsed=doc(line,'关于开展工作的通知','各单位：',line,'甲市教育局','2026年1月2日'), asked=openDoubts(parsed);
  assert.equal(openDoubts({...parsed,images:[]}),asked);
  for(const key of ['picks','accepted','manual','structure','blocks','edits']) {
    const value=parsed[key], fresh=Array.isArray(value)?[...value]:value instanceof Map?new Map(value):value instanceof Set?new Set(value):key==='edits'||key==='manual'?new Map():key==='accepted'?new Set():{...value};
    const again=openDoubts({...parsed,[key]:fresh});
    assert.notEqual(again,asked,key);
    assert.deepEqual(again,asked,key);
  }
});
