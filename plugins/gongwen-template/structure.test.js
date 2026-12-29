import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {fixture,run} from './fixtures.js';
import {harness} from './test-support.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {createFormatter} from './lib/format.js';
import {all,parseXml,textOf} from './lib/xml.js';
import {readZip} from './lib/zip.js';
import {checkStructure} from './lib/checks.js';
import {checkTemplate} from './lib/verify.js';
import {answer,clearable,openDoubts,overview,pick,pickList} from './lib/review.js';

// 一份常见公文，每行写明对齐、字号，可以替换任意一行。
const para=(text,align='left',size=16,{bold=false,red=false,indent=0,extra=''}={})=>'<w:p><w:pPr>'+extra+
  (indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr>'+
  '<w:r><w:rPr>'+(bold?'<w:b/>':'')+(red?'<w:color w:val="FF0000"/>':'')+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+text+'</w:t></w:r></w:p>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const lines=()=>({
  head:para('示例市人民政府文件','center',36,{red:true}),number:para('示政发〔2026〕18号','center'),title:para('关于开展示例工作的通知','center',22),
  to:para('各示例单位：'),b1:para(long,'left',16,{indent:640}),b2:para('一、总体要求','left',16,{indent:640}),
  b3:para('坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。','left',16,{indent:640}),
  b4:para('特此通知。','left',16,{indent:640}),signer:para('示例市人民政府办公室','right'),date:para('2026年11月8日','right')
});
const doc=changes=>fixture(Object.values({...lines(),...changes}).join(''));
const value=(parsed,key)=>parsed.blocks.filter(b=>b.disposition==='FIELD'&&b.slots.some(s=>s.key===key)).map(b=>{const s=b.slots.find(x=>x.key===key);return b.text.slice(s.start,s.end);}).join('|');
const flow=parsed=>parsed.blocks.filter(b=>b.disposition==='FLOW').map(b=>b.text.trim()).filter(Boolean);
const shape=parsed=>({title:value(parsed,'title')+parsed.blocks.filter(b=>b.role==='title_continuation').map(b=>b.text).join(''),to:value(parsed,'addressee'),flow:flow(parsed)});
const usual=shape(parseDocx(doc()));

test('the usual layout is recognised without questions',()=>{
  const parsed=parseDocx(doc());
  assert.deepEqual(usual,{title:'关于开展示例工作的通知',to:'各示例单位：',flow:[long,'一、总体要求','坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。','特此通知。']});
  assert.equal(value(parsed,'doc_no'),'示政发〔2026〕18号');
  assert.equal(value(parsed,'signer'),'示例市人民政府办公室');
  assert.equal(value(parsed,'date'),'2026年11月8日');
  assert.deepEqual(openDoubts(parsed),[]);
  assert.equal(parsed.blocks.filter(b=>b.disposition==='REVIEW').length,0);
});
test('rewording numbers and dates never moves the title, addressee or body',()=>{
  for(const text of ['示政发〔2026〕  号','示政发〔20  〕  号','示政发[2026]第 号','示政发〔××××〕×号','第18期','（2026年第18期）']){
    const parsed=parseDocx(doc({number:para(text,'center')}));
    assert.deepEqual(shape(parsed),usual,text);
    // 外面的一对括号每份都有，留在字段外面。
    assert.equal(value(parsed,'doc_no').trim(),text.replace(/^（(.*)）$/,'$1'),text);
  }
  for(const text of ['X年X月X日','××××年×月×日','    年  月  日','2026年11月','****年**月**日','202×年×月×日','二〇二六年十一月八日','2026-11-08']){
    const parsed=parseDocx(doc({date:para(text,'right')}));
    assert.deepEqual(shape(parsed),usual,text);
    assert.equal(value(parsed,'date').trim(),text.trim(),text);
    assert.equal(value(parsed,'signer'),'示例市人民政府办公室',text);
  }
});
test('spacing, rules and lines under the title never move the body',()=>{
  const rule='<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="000000"/></w:pBdr></w:pPr></w:p>';
  const spaces='\u3000'.repeat(14);
  for(const [name,changes] of Object.entries({
    '标题后有带框线的空段':{title:lines().title+rule},'标题分两行':{title:para('关于开展示例工作','center',22)+para('的通知','center',22)},
    '落款用空格推到右边':{signer:para(spaces+'示例市人民政府办公室'),date:para(spaces+'\u3000\u3000\u30002026年11月8日')}
  })) {
    const parsed=parseDocx(doc(changes));
    assert.deepEqual(shape(parsed),usual,name);
    assert.ok(value(parsed,'signer').endsWith('办公室'),name);
  }
  const draft=parseDocx(doc({title:lines().title+para('（征求意见稿）','center',16)}));
  assert.deepEqual(shape(draft),usual);
});
test('contact lines between the body and the signature keep only their column names',()=>{
  const parsed=parseDocx(doc({b4:lines().b4+para('承 办 人：王小明')+para('联 系 电 话：0000-1234567')}));
  assert.deepEqual(shape(parsed),usual);
  const contacts=parsed.blocks.filter(b=>b.role==='aux');
  assert.deepEqual(contacts.map(b=>[b.slots[0].label,b.text.slice(b.slots[0].start,b.slots[0].end),b.slots[0].policy,b.slots[0].required]),
    [['承办人','王小明','user_only',false],['联系电话','0000-1234567','user_only',false]]);
  const {cleanDocx}=compileTemplate(parsed);
  assert.doesNotMatch(readZip(cleanDocx).get('word/document.xml').toString(),/王小明|1234567/);
});
const rendered=parsed=>{
  const compiled=compileTemplate(parsed),fields=Object.fromEntries(compiled.manifest.fields.map(s=>[s.key,'示例']));
  const files=readZip(renderDocument({...compiled,fields,bodyMarkdown:'新写的正文。'}).docx),{paragraph}=createFormatter(parseXml(files.get('word/styles.xml')));
  const p=all(parseXml(files.get('word/document.xml')),'w:p').find(n=>all(n,'w:t').map(textOf).join('')==='新写的正文。');
  const {align,size,bold}=paragraph(p);
  return {align,size,bold};
};
test('new body text follows most of the sample body, not its first words or first line',()=>{
  const plain={align:'left',size:16,bold:false};
  assert.deepEqual(rendered(parseDocx(doc())),plain);
  const opening='<w:p><w:pPr><w:jc w:val="left"/></w:pPr>'+run('一是','<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>')+run(long,'<w:rPr><w:sz w:val="32"/></w:rPr>')+'</w:p>';
  assert.deepEqual(rendered(parseDocx(doc({b1:opening}))),plain);
  const parsed=parseDocx(doc({to:'',b1:para('某处室供稿','center',22)+lines().b1}));
  for(const b of parsed.blocks) if(b.text==='某处室供稿') Object.assign(b,{disposition:'FLOW',slots:[],role:'body'});
  assert.deepEqual(rendered(parsed),plain);
});
const told=(compiled,parsed)=>{const {stops,notes}=checkTemplate(parsed,compiled);return [...stops,...notes].map(n=>n.text);};
test('the sample document check reports a body or title that would look different',()=>{
  const parsed=parseDocx(doc()),compiled=compileTemplate(parsed);
  assert.deepEqual(told(compiled,parsed),[]);
  const styles=JSON.parse(compiled.prototypes);
  styles.body.xml=styles.body.xml.replace(/<w:jc [^>]*>/,'<w:jc w:val="center"/>').replace(/<w:sz [^>]*>/,'<w:sz w:val="44"/>');
  assert.deepEqual(told({...compiled,prototypes:JSON.stringify(styles)},parsed),['新写的正文会是「居中、22 磅」，来样是「两端对齐、16 磅」']);
});

// 直接给出「已经认错」的归属，看独立检查能不能发现。
const wrong=list=>{
  const blocks=list.map(([text,align,size,to],i)=>({id:'b'+(i+1),text,disposition:to==='body'?'FLOW':to?'FIELD':'REVIEW',role:to||'body',slots:to&&to!=='body'?[{key:to,start:0,end:text.length}]:[]}));
  const at=list.map(([text,align,size],i)=>({id:'b'+(i+1),text,align,size,bold:false,red:false,font:'',indent:0,gap:0,rule:false,newPage:false,cell:false}));
  return checkStructure(blocks,at).filter(d=>!d.soft).map(d=>[d.item,...d.alternatives.map(a=>Object.values(a.pins).join())]);
};
test('independent checks notice confident mistakes from layout alone',()=>{
  const body=[long,'left',16,'body'];
  assert.deepEqual(wrong([['示政发〔2026〕  号','center',16,'title'],['关于示例工作的通知','center',22,'body'],body,body])[0],['title','title']);
  assert.deepEqual(wrong([['第18期','center',16,'title'],body,body])[0],['title','doc_no']);
  assert.deepEqual(wrong([['关于示例工作的通知','center',22,'title'],body,['某某局','right',16,'body'],['X年X月X日','right',16,'body']]),[['date','signer,date']]);
  assert.deepEqual(wrong([['关于示例工作的通知','center',22,'title'],['某处 2026年','center',16,'body'],body,body])[0][0],'body_start');
  assert.deepEqual(wrong([['关于示例工作的通知','center',22,'title'],[long,'left',16,''],[long,'left',16,'']])[0][0],'body_start');
  assert.deepEqual(wrong([['一般材料','left',16,'body'],body,body])[0][0],'title');
  assert.deepEqual(wrong([['关于示例工作的通知','center',22,'title'],body,body,['某某局','right',16,'signer'],['2026年1月','right',16,'date']]),[]);
});

test('one tap re-reads the whole document, keeps manual edits, and saving waits for every answer',async t=>{
  const {rpc,call,filePath}=await harness(t);
  await writeFile(filePath,doc({title:para('示例工作领导小组','center',22)+para('第二次会议','center',20),b4:lines().b4+para('零散说明','center',12)}));
  const item=await call('gwt_import',{filePath});
  assert.ok(item.doubtCount>=1);
  assert.doesNotMatch(JSON.stringify(item),/领导小组|会议|零散/);
  let draft=await rpc.getImportDraft(item.draftId,1,100);
  assert.equal(draft.outline.items.length,6);
  await assert.rejects(rpc.updateImportDraft(item.draftId,draft.draftRevision,{answer:{id:'missing',choice:0}}),/已经变化/);
  const to=draft.blocks.find(b=>b.text==='各示例单位：');
  await rpc.updateImportDraft(item.draftId,draft.draftRevision,{blocks:[{id:to.id,disposition:'KEEP'}]});
  for(let i=0;i<9;i++){
    draft=await rpc.getImportDraft(item.draftId,1,100);
    const pending=draft.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'}));
    if(pending.length){await rpc.updateImportDraft(item.draftId,draft.draftRevision,{blocks:pending});continue;}
    if(!draft.outline.doubts.length) break;
    const preview=await rpc.previewImportDraft(item.draftId,draft.draftRevision,'clean');
    await assert.rejects(rpc.confirmImportDraft(item.draftId,preview.draftRevision,preview.cleanHash,'s'),/没有把握/);
    await rpc.updateImportDraft(item.draftId,draft.draftRevision,{answer:{id:draft.outline.doubts[0].id,choice:null}});
  }
  assert.deepEqual(draft.outline.doubts,[]);
  assert.equal(draft.blocks.find(b=>b.id===to.id).disposition,'KEEP');
  const preview=await rpc.previewImportDraft(item.draftId,draft.draftRevision,'clean');
  assert.equal((await rpc.confirmImportDraft(item.draftId,preview.draftRevision,preview.cleanHash,'s')).status,'SAVED');
});
test('the card lists paragraphs to point at, and a pick overrides an earlier manual edit of that line',async t=>{
  const {rpc,call,filePath}=await harness(t);
  await writeFile(filePath,doc());
  const {draftId}=await call('gwt_import',{filePath}), page=async()=>rpc.getImportDraft(draftId,1,100), line=async text=>(await page()).blocks.find(b=>b.text===text);
  const list=await rpc.listPickLines(draftId,'signer',null,'');
  assert.deepEqual([list.limit,list.total,list.lines.length,list.lines.find(x=>x.id===list.selected[0]).text],[8,10,10,'示例市人民政府办公室']);
  await assert.rejects(rpc.listPickLines(draftId,'missing',null,''));
  await assert.rejects(rpc.listPickLines(draftId,'signer',-1,''));
  const [closing,to]=[await line('特此通知。'),await line('各示例单位：')];
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:closing.id,disposition:'REMOVE'},{id:to.id,disposition:'KEEP'}]});
  for(const bad of [{item:'signer'},{item:'signer',ids:['b999']},{item:'body_end',ids:[]},{item:'signer',ids:[1]}]) await assert.rejects(rpc.updateImportDraft(draftId,2,{pick:bad}),JSON.stringify(bad));
  await rpc.updateImportDraft(draftId,2,{pick:{item:'signer',ids:[closing.id]}});
  assert.deepEqual((await line('特此通知。')).slots.map(s=>s.key),['signer']);
  assert.equal((await line('各示例单位：')).disposition,'KEEP','别的段落仍按亲手改的来');
  assert.equal((await page()).outline.items.find(x=>x.item==='signer').text,'特此通知。');
});
test('choosing another title moves the rest of the document with it',()=>{
  const parsed=parseDocx(doc()),number=parsed.blocks.find(b=>b.text.startsWith('示政发')),title=parsed.blocks.find(b=>b.text.startsWith('关于'));
  parsed.structure.doubts=[{item:'title',lines:[title.id],alternatives:[{pins:{[number.id]:'title',[title.id]:'subtitle'}}],reason:'示例疑问'}];
  const [doubt]=openDoubts(parsed);
  assert.deepEqual([doubt.question,doubt.now,doubt.options[0].text],['标题是哪一段？','「关于开展示例工作的通知」','「示政发〔2026〕18号」']);
  const next={...parsed,...answer(parsed,doubt.id,0)};
  assert.equal(value(next,'title'),'示政发〔2026〕18号');
  assert.deepEqual(flow(next),usual.flow);
  assert.equal(value(parsed,'title'),'关于开展示例工作的通知');
  assert.equal(answer(parsed,doubt.id,5),null);
  assert.deepEqual(openDoubts({...parsed,...answer(parsed,doubt.id,null)}),[]);
});
test('pointing at a paragraph is obeyed exactly and survives later answers',()=>{
  const source=parseDocx(doc({number:para('某某行业执法文书','center',22),title:para('关于开展示例工作','center',22)+para('的通知','center',22),b4:lines().b4+para('联系电话：010-66668888','left',16,{indent:640})}));
  const id=text=>source.blocks.find(b=>b.text===text).id, point=(parsed,item,...texts)=>({...parsed,...pick(parsed,item,texts.map(id))});
  let parsed=point(source,'title','的通知','关于开展示例工作');
  assert.equal(shape(parsed).title,'关于开展示例工作的通知');
  assert.ok(!openDoubts(parsed).some(d=>d.items.includes('title')),'指过的不再问');
  // 正文首尾各指一段，中间的跟着走。
  parsed=point(point(parsed,'body_start','一、总体要求'),'body_end','联系电话：010-66668888');
  assert.deepEqual([flow(parsed)[0],flow(parsed).at(-1),flow(parsed).length],['一、总体要求','联系电话：010-66668888',4]);
  assert.equal(shape(parsed).title,'关于开展示例工作的通知');
  assert.equal(overview(source).items.find(x=>x.item==='signer').status,'found');
  parsed=point(parsed,'signer');
  assert.equal(overview(parsed).items.find(x=>x.item==='signer').status,'absent');
  assert.equal(value(parsed,'signer'),'');
  assert.equal(value(parsed,'date'),'2026年11月8日');
  // 同一段改指成别的，以后一次为准。
  parsed=point(parsed,'doc_no','的通知');
  assert.deepEqual([shape(parsed).title,value(parsed,'doc_no')],['关于开展示例工作','的通知']);
  assert.equal(source.blocks.find(b=>b.text==='的通知').disposition,parseDocx(doc({title:para('关于开展示例工作','center',22)+para('的通知','center',22)})).blocks.find(b=>b.text==='的通知').disposition,'原来的结果不受影响');
});
test('signature columns keep only their fixed name, and a date sharing a line is split off',()=>{
  const cases=[['公告单位：示例市登记中心','signer','公告单位：',['示例市登记中心']],['受托单位名称：','signer','受托单位名称：',null],['紧急联系人（直系亲属）：    报考人签字：','signer','',null],['承办单位：示例局  联系人：李某','signer','承办单位：  联系人：',['示例局','李某']],['张三单位：示例市某某局','signer','',['张三单位：示例市某某局']],
    ['公告时间：2026年11月8日','date','公告时间：',['2026年11月8日']],['检查时间：2026年11月8日','date','检查时间：',['2026年11月8日']],['张三签字日期：2026年11月8日','date','',['张三签字日期：','2026年11月8日']],['附件：示例附图 2026年11月8日','date',' ',['附件：示例附图','2026年11月8日']],['示例市某某局 2026年11月8日','date',' ',['示例市某某局','2026年11月8日']]];
  for(const [text,item,fixed,values] of cases){
    const parsed=parseDocx(doc({signer:para(text),date:''})), at=parsed.blocks.find(b=>b.text===text).id, block={...parsed,...pick(parsed,item,[at])}.blocks.find(b=>b.id===at);
    if(!values){assert.equal(block.disposition,'KEEP',text);continue;}
    assert.deepEqual(block.slots.map(s=>text.slice(s.start,s.end)),values,text);
    assert.equal(block.slots.reduceRight((t,s)=>t.slice(0,s.start)+t.slice(s.end),text),fixed,text);
  }
});
test('several addressee lines are written once, and pointing into tables follows the rules',()=>{
  const parsed=parseDocx(doc({to:para('各县区人民政府，各功能区')+para('管理委员会，市政府各部门：'),b4:lines().b4+'<w:tbl><w:tr><w:tc>'+para('表内文字')+'</w:tc></w:tr></w:tbl>'}));
  const id=text=>parsed.blocks.find(b=>b.text===text).id;
  const next={...parsed,...pick(parsed,'addressee',[id('各县区人民政府，各功能区'),id('管理委员会，市政府各部门：')])};
  assert.equal(next.blocks.filter(b=>b.slots.some(s=>s.key==='addressee')).length,1);
  assert.equal(overview(next).items.find(x=>x.item==='addressee').count,2);
  assert.equal(pick(parsed,'body_end',[id('表内文字')]),null);
  assert.equal(pick(parsed,'body_end',[]),null);
  assert.equal(pick(parsed,'title',['missing']),null);
  assert.equal(pick(parsed,'constructor',[]),null);
  assert.ok(pickList(parsed,'signer').lines.some(x=>x.cell)&&!pickList(parsed,'body_end').lines.some(x=>x.cell));
  assert.deepEqual(pickList(parsed,'title',{query:'管理 委员会'}).lines.map(x=>x.text),['管理委员会，市政府各部门：']);
});
test('a long opening clause ending in a colon is body, not an addressee',()=>{
  const line='为深刻汲取事故教训，严格落实各项安全生产措施，本单位郑重向社会作出以下几个方面的公开承诺并接受监督：';
  const parsed=parseDocx(doc({to:para(line,'left',16,'',2)}));
  const block=parsed.blocks.find(b=>b.text===line);
  assert.ok(block.role!=='addressee' || openDoubts(parsed).some(d=>d.items.includes('addressee')));
});
test('two findings about the same line are asked once and settled together',()=>{
  const parsed=parseDocx(doc()),line=parsed.blocks.find(b=>b.text==='特此通知。');
  const same={lines:[line.id],alternatives:[{pins:{[line.id]:'signer'}}],reason:'示例疑问'};
  parsed.structure.doubts=[{item:'body_end',...same},{item:'signer',...same}];
  const [doubt,...rest]=openDoubts(parsed);
  assert.equal(rest.length,0);
  assert.deepEqual(overview(parsed).items.filter(x=>x.status==='ask').map(x=>x.item),['body','signer']);
  assert.deepEqual(openDoubts({...parsed,...answer(parsed,doubt.id,null)}),[]);
});
test('attachments and column names stay out of the bulk clear, and the overview never invents text',()=>{
  const appendix=para('附件1','left',16,{extra:'<w:pageBreakBefore/>'})+para('示例工作任务分工表','center',22)+para(long)+para(long);
  const parsed=parseDocx(doc({date:lines().date+appendix})),rest=parsed.blocks.filter(b=>b.role==='appendix');
  assert.ok(rest.length>=3 && rest.every(b=>b.disposition==='REMOVE' && b.drop && !clearable(b)));
  assert.deepEqual(shape(parsed),usual);
  assert.ok(!clearable({role:'body',text:'经办部门',cell:true}) && clearable({role:'body',text:'王某某 2026',cell:true}) && !clearable({role:'body',text:long}));
  const {items}=overview(parseDocx(doc({number:'',to:''})));
  assert.deepEqual(items.filter(x=>x.status==='missing').map(x=>[x.item,x.text]),[['doc_no',''],['addressee','']]);
});
test('a question and answer sheet is not silently turned into a template',()=>{
  const parsed=parseDocx(fixture(Array.from({length:6},(_,i)=>para('问题'+(i+1)+'：怎样办理示例事项？')+para('答：'+long)).join('')));
  assert.ok(openDoubts(parsed).some(d=>d.item==='kind' || d.item==='title'));
});
const grid=(...cells)=>'<w:tbl><w:tr>'+cells.map(c=>'<w:tc>'+para(c)+'</w:tc>').join('')+'</w:tr></w:tbl>';
const settle=(parsed,choose)=>{
  let next=parsed;
  for(const d of openDoubts(next)){
    const found=answer(next,d.id,choose(d));
    const changes=new Map((found.changes || []).map(c=>[c.id,c]));
    next={...next,...found,blocks:(found.blocks || next.blocks).map(b=>changes.has(b.id) ? {...b,...changes.get(b.id),slots:[]} : b)};
  }
  return next;
};
test('a notice followed by a long attached table is still a notice, and the old attachment leaves with its table',()=>{
  const attached=para('附件','left',16,{extra:'<w:pageBreakBefore/>'})+para('示例名单','center',22)+Array.from({length:30},(_,i)=>grid('序号'+i,'某单位'+i,'领导签字')).join('');
  const imprint='<w:tbl><w:tr><w:tc>'+para('抄送：示例机关。')+para('示例办公室 2026年11月8日印发')+'</w:tc></w:tr></w:tbl>';
  const parsed=parseDocx(doc({date:lines().date+attached+imprint}));
  assert.equal(parsed.structure.kind,'single');
  assert.deepEqual(shape(parsed),usual);
  assert.deepEqual(openDoubts(parsed),[]);
  assert.match(overview(parsed).cleared[0].text,/^已清除旧附件（2 段文字和表格），从「附件」开始$/);
  const master=readZip(compileTemplate(parsed).cleanDocx).get('word/document.xml').toString();
  assert.equal(master.match(/<w:tbl>/g).length,1);
  assert.match(master,/GWT:cc/);
  assert.doesNotMatch(master,/序号|某单位|示例名单/);
  // 选择逐段处理时，表格保持待确认，不会被一键清掉。
  const kept={...parsed,...answer(parsed,'appendix_text',null)};
  assert.deepEqual(openDoubts(kept),[]);
  assert.equal(overview(kept).cleared[0].itemised,true);
  // 改主意时还能回到默认的一起清除，重复点不起作用。
  assert.equal(answer(kept,'appendix_text',null),null);
  assert.deepEqual({...kept,...answer(kept,'appendix_text',0)}.blocks.map(b=>b.disposition),parsed.blocks.map(b=>b.disposition));
  const fewer={...kept,blocks:kept.blocks.map(b=>b.text==='示例名单' ? {...b,disposition:'REMOVE'} : b)};
  assert.deepEqual(openDoubts(fewer),[],'处理了其中一段，不再重复问');
  assert.ok(kept.blocks.some(b=>b.cell && b.disposition==='REVIEW') && !kept.blocks.some(b=>b.old && clearable(b)));
});
test('body text around a table is one body, and clearing it leaves no empty table behind',()=>{
  const parsed=parseDocx(doc({b3:lines().b3+grid('项目','金额')+para('二、有关要求','left',16,{indent:640})+para(long,'left',16,{indent:640})}));
  assert.deepEqual(openDoubts(parsed),[]);
  assert.match(overview(parsed).cleared[0].text,/旧正文里的表格和后面的内容（3 段文字和表格）/);
  assert.equal(value(parsed,'signer'),'示例市人民政府办公室');
  const master=readZip(compileTemplate(parsed).cleanDocx).get('word/document.xml').toString();
  assert.doesNotMatch(master,/<w:tbl>|有关要求|金额/);
  assert.match(master,/BODY_FLOW.*GWT:signer/);
});
test('joint issuers, cited numbers and unusual serials keep their places',()=>{
  const joint=parseDocx(doc({signer:para('示例市发展和改革局   示例市人力资源局')}));
  assert.deepEqual(shape(joint),usual);
  assert.equal(value(joint,'signer'),'示例市发展和改革局   示例市人力资源局');
  const cited=parseDocx(doc({title:para('示例市人民政府关于撤销《示例决定》','center',22)+para('（示政发〔2026〕1号）','center',22)+para('的通知','center',22)}));
  assert.equal(shape(cited).title,'示例市人民政府关于撤销《示例决定》（示政发〔2026〕1号）的通知');
  assert.equal(value(cited,'doc_no'),'示政发〔2026〕18号');
  const serial=parseDocx(doc({number:para('示市监询通〔2026〕11-1125-2号','center')}));
  assert.deepEqual(shape(serial),usual);
});
test('a circular that issues another document treats what follows as its attachment',()=>{
  const issued=para('示例工作管理办法','center',22)+para('第一章 总则','center')+para('第一条 '+long)+para('第二条 '+long);
  const parsed=parseDocx(doc({title:para('关于印发《示例工作管理办法》的通知','center',22),date:lines().date+issued}));
  assert.equal(parsed.structure.kind,'single');
  assert.deepEqual(overview(parsed).cleared.map(x=>x.id),['appendix_text']);
  assert.deepEqual(openDoubts(parsed),[]);
  assert.deepEqual(flow(parsed),usual.flow);
});
test('confirming that a doubtful file is one document recognises it as a whole',()=>{
  const second=para('示例工作情况说明','center',22)+para(long)+para(long);
  const parsed=parseDocx(doc({date:lines().date+second})),doubt=openDoubts(parsed)[0];
  assert.equal(doubt.item,'kind');
  assert.match(doubt.reason,/不止一份公文/);
  const whole={...parsed,...answer(parsed,doubt.id,0)};
  assert.equal(whole.structure.kind,'single');
  assert.ok(!openDoubts(whole).some(d=>d.item==='kind'));
  assert.deepEqual(shape(whole),usual);
});
test('blank lines for a seal or signature stay as they are',()=>{
  for(const line of ['承诺单位（盖章）______','承诺人签字：','确认人（签名）：____','移交单位（盖章）：      接收单位（盖章）：']){
    const parsed=parseDocx(doc({signer:para(line),date:para('日期：    年  月  日')}));
    assert.equal(parsed.blocks.find(b=>b.text===line).disposition,'KEEP',line);
    assert.equal(overview(parsed).items.find(x=>x.item==='signer').status,'kept');
    assert.deepEqual(shape(parsed),usual);
    const {cleanDocx}=compileTemplate(parsed);
    assert.match(readZip(cleanDocx).get('word/document.xml').toString(),/日期：.*GWT:date/);
  }
  // 带着具体名称的不算签名栏，名称不能留在母版里。
  for(const line of ['示例市东山养殖有限公司（盖章）','王五（签字）','北京示例大学（公章）']){
    const {cleanDocx}=compileTemplate(settle(parseDocx(doc({signer:para(line,'right')})),()=>null));
    assert.doesNotMatch(readZip(cleanDocx).get('word/document.xml').toString(),/东山|王五|北京/,line);
  }
  // 整行换成「联系信息」来填，姓名不留在模板里，也不进字段名。
  const line='王五联系电话：0000-1234567', own=parseDocx(doc({b4:lines().b4+para(line)})), [s]=own.blocks.find(b=>b.text===line).slots, made=compileTemplate(own);
  assert.deepEqual([s.label,s.start,s.end],['联系信息',0,line.length]);
  assert.doesNotMatch(readZip(made.cleanDocx).get('word/document.xml').toString()+JSON.stringify(made.manifest),/王五/);
  // 后面空着的只有名称，换掉就没有了，留给用户决定。
  assert.equal(parseDocx(doc({b4:lines().b4+para('王五电话：')})).blocks.find(b=>b.text==='王五电话：').disposition,'REVIEW');
  // 经办栏不是签名栏，也不会顶替真正的落款。
  const contact=parseDocx(doc({b4:lines().b4+para('单位负责人：')}));
  assert.equal(value(contact,'signer'),'示例市人民政府办公室');
  assert.equal(contact.blocks.find(b=>b.text==='单位负责人：').role,'aux');
});
test('a section break or a cleared callout on the old body does not block saving',()=>{
  const broken=para(long,'left',16,{indent:640,extra:'<w:sectPr><w:pgMar w:top="2222"/></w:sectPr>'}).replace(/(<w:sectPr>.*<\/w:sectPr>)(.*?)(<\/w:pPr>)/,'$2$1$3');
  const first=compileTemplate(parseDocx(doc({b1:broken}))),last=compileTemplate(parseDocx(doc({b4:broken})));
  for(const {cleanDocx} of [first,last]){
    const master=readZip(cleanDocx).get('word/document.xml').toString();
    assert.equal(master.match(/BODY_FLOW/g).length,1);
    assert.match(master,/BODY_FLOW.*GWT:signer/);
  }
  const callout='<w:r><w:pict><w:txbxContent>'+para('标题用二号字')+'</w:txbxContent></w:pict></w:r></w:p>';
  const parsed=parseDocx(doc({b3:lines().b3.replace('</w:p>',callout)})),box=parsed.blocks.find(b=>b.box);
  assert.equal(box.disposition,'REVIEW');
  box.disposition='REMOVE';
  assert.doesNotMatch(readZip(compileTemplate(parsed).cleanDocx).get('word/document.xml').toString(),/标题用二号字|txbxContent/);
});
test('a title that starts with small blanks keeps the size of its real text',()=>{
  const size=n=>'<w:rPr><w:sz w:val="'+n+'"/></w:rPr>';
  const title='<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+run('   ',size(32))+run('关于开展示例工作的通知',size(44))+'</w:p>';
  const parsed=parseDocx(doc({title})),compiled=compileTemplate(parsed);
  assert.deepEqual(told(compiled,parsed),[]);
  assert.match(readZip(compiled.cleanDocx).get('word/document.xml').toString(),/<w:sz w:val="44"\/><\/w:rPr><w:t[^>]*>⟦GWT:title⟧/);
});
test('when most of the body is numbered text, a centred chapter name is not used for new paragraphs',()=>{
  const chapter=n=>para('第'+n+'章 示例','center',16,{bold:true}),article=n=>para(n+'、'+long,'left',16,{indent:640});
  const parsed=parseDocx(doc({b1:chapter('一')+article('一')+article('二'),b2:chapter('二')+article('三'),b3:article('四'),b4:''}));
  assert.deepEqual(rendered(parsed),{align:'left',size:16,bold:false});
});
