import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {fixture,ns,p,run} from './fixtures.js';
import {harness} from './test-support.js';
import {logical,parseDocx,MAIN} from './lib/ooxml-parser.js';
import {auditPackage,compileTemplate,packageGraphics} from './lib/ooxml-compiler.js';
import {renderDocument,previewDocument} from './lib/ooxml-renderer.js';
import {lostGraphics,missingPosition,positionValue} from './lib/graphics.js';
import {createLayoutChecker,decodePng,DAMAGED,forEngine,isDamaged} from './lib/layout.js';
import {colors,lookAt,paintSample} from './lib/paint.js';
import {checkTemplate as real} from './lib/verify.js';
import {drawing,fill,H,pack,paintPage,png,px,W} from './draw.js';
import {readZip,writeZip} from './lib/zip.js';
import {sha256} from './lib/common.js';
import {all as every,el,parseXml,txt} from './lib/xml.js';
import {areaWidths} from './lib/adjust.js';
import {linesOf} from './lib/closing.js';
import {createFormatter} from './lib/format.js';

const xml=(bytes,part=MAIN)=>readZip(bytes).get(part).toString();
const wp='xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing"';
// 与客户红头相同的画法：新画法是带位置的连接线，备用画法是 VML 线。
const anchor=(v,h='<wp:posOffset>-195580</wp:posOffset>',extra='')=>'<mc:AlternateContent '+wp+'><mc:Choice Requires="wps"><w:drawing><wp:anchor>'+
  '<wp:positionH relativeFrom="column">'+h+'</wp:positionH><wp:positionV relativeFrom="paragraph">'+v+'</wp:positionV>'+
  '<wp:extent cx="5760000" cy="0"/>'+extra+'<wps:wsp/></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict>'+
  '<v:line id="red" style="position:absolute;margin-top:29.6pt" from="0,0" to="453pt,0" strokecolor="red"/></w:pict></mc:Fallback></mc:AlternateContent>';
const offset=n=>'<wp:posOffset>'+n+'</wp:posOffset>';
const lineRun=(...args)=>'<w:r>'+anchor(...args)+'</w:r>';
const head='<w:p>'+run('示例市人民政府文件','<w:rPr><w:color w:val="FF0000"/></w:rPr>')+'</w:p>';
const tail=p('关于历史事项的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各旧单位：');
const footer={'word/footer1.xml':'<w:ftr '+ns+'><w:p><w:fldSimple w:instr=" PAGE ">'+run('1')+'</w:fldSimple></w:p></w:ftr>'};
const lined=(v=offset(375920),...args)=>fixture(head+'<w:p>'+run('示政〔2023〕17号')+lineRun(v,...args)+'</w:p>'+tail+p('旧正文第一段。')+p('旧正文第二段。'),footer);
const compile=bytes=>{
  const parsed=parseDocx(bytes);
  for(const b of parsed.blocks) if(b.disposition==='REVIEW') b.disposition='REMOVE';
  return {parsed,...compileTemplate(parsed)};
};
const fields={title:'新通知',doc_no:'示政〔2026〕1号',addressee:'各单位：'};

test('floating line positions survive import, both previews and rendering',()=>{
  const source=lined(offset(' 375920 '),'<wp:align>outside</wp:align>','<wp14:sizeRelH relativeFrom="page"><wp14:pctWidth>0</wp14:pctWidth></wp14:sizeRelH>');
  const c=compile(source);
  const {docx}=renderDocument({...c,fields,bodyMarkdown:'新正文。'});
  for(const bytes of [c.cleanDocx,docx,previewDocument(c),previewDocument(c,'clean')]){
    assert.match(xml(bytes),/<wp:posOffset>375920<\/wp:posOffset>/);
    assert.match(xml(bytes),/<wp:align>outside<\/wp:align>.*<wp14:pctWidth>0<\/wp14:pctWidth>/);
    assert.equal(packageGraphics(bytes).length,1);
    assert.ok(!isDamaged(bytes));
  }
  assert.equal(c.compileAudit.historicalResidue,0);
});
test('only integers and direction keywords pass as positions, never prose or phone numbers',()=>{
  const h=el('wp:positionH'),v=el('wp:positionV');
  const value=(parent,name,text)=>positionValue(parent,el(name,{},[txt(text)]));
  for(const [text,expected] of [['0','0'],['-195580','-195580'],['+5','5'],['13800001111',''],['2147483648',''],['王五',''],['1.5',''],['','']]) {
    assert.equal(value(h,'wp:posOffset',text),expected,text);
  }
  assert.equal(value(h,'wp:align','left'),'left');
  assert.equal(value(v,'wp:align','left'),'');
  assert.equal(value(v,'wp:align','top'),'top');
  assert.equal(value(el('w:p'),'wp:posOffset','1'),undefined);
  const parsed=parseDocx(lined('<wp:posOffset w:note="旧联系人">王五13800001111</wp:posOffset>'));
  assert.ok(parsed.warnings.some(w=>w.includes('缺少位置信息')));
  const c=compile(lined('<wp:posOffset w:note="旧联系人">王五13800001111</wp:posOffset>'));
  assert.doesNotMatch(xml(c.cleanDocx),/王五|13800001111|旧联系人/);
  assert.ok(isDamaged(c.cleanDocx));
});
test('a line anchored in the first body paragraph moves to the first new paragraph without old text',()=>{
  for(const drawing of [anchor(offset(120000)),'<w:pict><v:line id="red" style="position:absolute" from="0,0" to="453pt,0"/></w:pict>']){
    const source=fixture(head+tail+'<w:p>'+run('旧正文第一段。')+'<w:r><w:rPr><w:b/></w:rPr><w:t>旧尾巴</w:t>'+drawing+'</w:r></w:p>'+p('旧正文第二段。'));
    const c=compile(source);
    assert.equal(packageGraphics(c.cleanDocx).length,1);
    const {docx}=renderDocument({...c,fields,bodyMarkdown:'新第一段。\n新第二段。'});
    assert.deepEqual(packageGraphics(docx),packageGraphics(source));
    assert.equal((xml(docx).match(/<v:line/g)||[]).length,1);
    assert.match(xml(docx),/<v:line(?:(?!<\/w:p>).)*新第一段。<\/w:t><\/w:r><\/w:p>/);
    assert.ok(xml(docx).indexOf('<v:line') < xml(docx).indexOf('新第二段'));
    for(const bytes of [c.cleanDocx,docx,previewDocument(c)]) assert.doesNotMatch(xml(bytes),/旧正文|旧尾巴/);
    assert.equal(packageGraphics(previewDocument(c)).length,1);
  }
});
test('compilation stops when a line is lost, but sign-off graphics may be cleared',()=>{
  const {parsed}=compile(lined());
  assert.deepEqual(parsed.lostGraphics,[]);
  assert.throws(()=>compileTemplate({...parsed,lostGraphics:['word/document.xml|anchor']}),{code:'LAYOUT',message:/有 1 处线条或文本框/});
  const cell=body=>'<w:tc>'+body+'</w:tc>';
  const form=fixture(p('{{标题}}')+'<w:tbl><w:tr>'+cell(p('领导签字'))+cell('<w:p>'+run('旧领导')+lineRun(offset(1))+'</w:p>')+'</w:tr></w:tbl>');
  assert.equal(packageGraphics(compileTemplate(parseDocx(form)).cleanDocx).length,0);
  assert.deepEqual(lostGraphics(['a','a','b'],['a','c']),['a','b']);
  assert.ok(missingPosition('word/document.xml|anchor|column:wp:posOffset:?|paragraph:wp:align:top|1|0'));
});

test('damaged, oversized or unusual pictures are refused, transparency counts as white paper',()=>{
  const good=png(9,9,()=>{}),patch=(at,value)=>{const b=Buffer.from(good);b[at]=value;return b;};
  assert.equal(decodePng(good).width,9);
  const end=good.length-12;
  for(const [name,bytes] of Object.entries({首字节:patch(0,0),缺结尾:good.subarray(0,end),位深:patch(24,16),隔行:patch(28,1),调色板:patch(25,3),截断:good.subarray(0,60),空:Buffer.alloc(0)}))
    assert.throws(()=>decodePng(bytes),undefined,name);
  assert.equal(decodePng(pack(10,1,2,Buffer.alloc(31,4))).height,1);
  assert.throws(()=>decodePng(pack(10,1,2,Buffer.alloc(31,5))),undefined,'未知过滤方式');
  for(const [w,h] of [[8193,1],[1,8193],[2001,2000],[0,5]]) assert.throws(()=>decodePng(pack(w,h,0,Buffer.alloc(Math.min((w+1)*h,1e6)))));
  assert.throws(()=>decodePng(pack(10,10,0,Buffer.alloc(5000))),undefined,'解压后过长');
  // 色键透明会让看不见的线被当成红线，直接拒绝。
  const keyed=Buffer.concat([good.subarray(0,33),Buffer.from([0,0,0,6]),Buffer.from('tRNS'),Buffer.alloc(10),good.subarray(33)]);
  assert.throws(()=>decodePng(keyed),undefined,'tRNS');
  const clear=png(W,H,set=>{for(let y=0;y<H;y+=7) for(let x=0;x<W;x+=7) set(x,y,[0,0,0,0]);fill(set,25,93,185,93.4,[255,0,0,255]);fill(set,170,272,180,275,[0,0,0,255]);},4);
  assert.deepEqual(lookAt(decodePng(clear)),lookAt(decodePng(paintPage([[25,93,185,93.4,[255,0,0]],[170,272,180,275,[0,0,0]]]))));
});

const footless=boxes=>boxes.filter(b=>b[1]<272);
async function imported(t,officeKit,bytes=lined(),options={}){
  const h=await harness(t,{officeKit,...options});
  await writeFile(h.filePath,bytes);
  const {draftId}=await h.call('gwt_import',{filePath:h.filePath});
  const {blocks}=await h.rpc.getImportDraft(draftId,1,100);
  const pending=blocks.filter(b=>b.disposition==='REVIEW').map(({id})=>({id,disposition:'REMOVE'}));
  let revision=1;
  if(pending.length) ({draftRevision:revision}=await h.rpc.updateImportDraft(draftId,1,{blocks:pending}));
  return {...h,draftId,revision,preview:(mode='clean')=>h.rpc.previewImportDraft(draftId,revision,mode)};
}
async function generated(t,officeKit,bytes,options={}){
  const h=await harness(t,{officeKit,...options}),{cleanDocx,cleanHash,manifest,bindings,prototypes}=compile(bytes);
  const required=manifest.fields.filter(f=>f.required);
  h.server.cleanDocx=cleanDocx;
  Object.assign(h.server.detail,{cleanHash,manifest,bindings,prototypes});
  h.server.item.cleanHash=cleanHash;
  const write=async()=>{
    const job=await h.call('gwt_prepare',{templateName:'通知模板'});
    const model=Object.fromEntries(required.filter(f=>f.policy==='model').map(f=>[f.key,'新'+f.label]));
    const first=await h.call('gwt_render',{jobId:job.jobId,expectedRevision:1,fields:model,bodyMarkdown:'新正文。'});
    if(first.status==='GENERATED') return first;
    return h.rpc.submitSupplementAndRender(job.jobId,first.jobRevision,Object.fromEntries(first.missing.map(f=>[f.key,'示政〔2026〕1号'])),'','s');
  };
  return {...h,write};
}
const fine={status:'ok',issues:[]},unchecked={status:'unchecked',issues:[]};
test('pictures are decoded, and each colour, line and crossing is measured in millimetres',()=>{
  for(const channels of [3,4]){
    const image=decodePng(png(7,11,set=>{set(3,4,[1,2,3]);set(6,10,[250,9,8]);},channels)),pixel=(x,y)=>[...image.rgb.subarray((y*7+x)*3,(y*7+x)*3+3)];
    assert.deepEqual([pixel(3,4),pixel(6,10),pixel(0,0)],[[1,2,3],[250,9,8],[255,255,255]]);
  }
  const RED=[255,0,0],BLUE=[0,0,255],look=(...boxes)=>lookAt(decodePng(paintPage(boxes)));
  const {lines,texts,width,height}=look([25,93,185,93.4,RED],[40,60,90,64,BLUE],[40,70,60,74,BLUE]);
  assert.deepEqual([Math.round(width),Math.round(height),lines.length,texts.length],[210,297,1,2]);
  assert.ok(Math.abs(lines[0].top-93)<0.4 && lines[0].red && !lines[0].crossed && Math.abs(texts[0].left-40)<0.4 && Math.abs(texts[1].bottom-74)<0.4);
  assert.ok(look([25,93,185,93.4,RED],[40,91,90,96,BLUE],[25,93,185,93.4,RED]).lines[0].crossed);
  assert.ok(!look([25,93,185,93.4,RED],[40,86,90,92,BLUE]).lines[0].crossed);
  // 短横不算线，块状的颜色也不算。
  assert.deepEqual(look([25,93,35,93.4,RED],[40,100,90,120,[20,20,20]]).lines,[]);
  assert.throws(()=>decodePng(Buffer.from('not a picture')));
});
test('import measures the sample once and two trial drafts, and never uploads the measurements',async t=>{
  const kit=drawing(),h=await imported(t,kit),first=await h.preview('annotated');
  assert.deepEqual(first.layout,fine);
  // 来样一遍，短稿和长稿各一遍，没有问题就不再量，切换预览模式也不再量。
  assert.equal(kit.seen.length,3);
  assert.deepEqual((await h.preview()).layout,fine);
  assert.equal(kit.seen.length,3);
  const [sample,...drafts]=kit.seen;
  assert.match(xml(sample.bytes),/旧正文第一段/);
  for(const draft of drafts) assert.doesNotMatch(xml(draft.bytes),/旧正文|2023/);
  assert.deepEqual([sample.request.extension,sample.request.pages,sample.request.maxImages],['docx',undefined,8]);
  await h.rpc.confirmImportDraft(h.draftId,h.revision,first.cleanHash,'s');
  const [{metadata,bytes}]=h.server.uploads;
  assert.doesNotMatch(JSON.stringify(metadata)+xml(bytes),/旧正文|2023|layout|issues/);
  // 上传的母版没有涂过色。
  assert.doesNotMatch(xml(bytes)+JSON.stringify(metadata),new RegExp('"('+colors.join('|')+')'));
});
test('content controls are unwrapped before the sample is measured',async t=>{
  const kit=drawing(),h=await imported(t,kit,fixture('<w:sdt><w:sdtContent>'+p('{{标题}}')+'</w:sdtContent></w:sdt>'+p('{{正文}}')));
  await h.preview();
  assert.ok(kit.seen.length>=3);
  for(const {bytes} of kit.seen) assert.doesNotMatch(xml(bytes),/w:sdt/);
});
test('a lost red line is flagged for review but stays available to the user',async t=>{
  const h=await imported(t,drawing((pages,who)=>who ? pages.map(b=>b.filter(x=>x[4].join()!=='255,0,0')) : pages),lined(offset(252000))),{layout,cleanHash}=await h.preview('annotated');
  assert.deepEqual([layout.status,layout.issues],['review',[{text:'标题上面的红线少了 1 条'}]]);
  assert.equal((await h.rpc.confirmImportDraft(h.draftId,h.revision,cleanHash,'s')).status,'SAVED');
});
test('a template that lost something cannot be saved, and the reason says where to fix it',async t=>{
  const checkTemplate=(...args)=>({...real(...args),stops:[{item:'signer',text:'「落款机关」的填写位置没有放进模板。请重新指定这一段'}]});
  const h=await imported(t,drawing(),undefined,{checkTemplate}),{layout,cleanHash}=await h.preview();
  assert.deepEqual([layout.status,layout.issues[0].item],['stop','signer']);
  await assert.rejects(h.rpc.confirmImportDraft(h.draftId,h.revision,cleanHash,'s'),e=>e.code==='VERIFY' && /还不能保存。「落款机关」/.test(e.message));
  assert.equal(h.server.uploads.length,0);
  // 检查程序自己出错，旧内容清没清干净说不准：能预览，不能存。
  const g=await imported(t,drawing(),undefined,{checkTemplate:()=>{throw Error('x');}}),seen=await g.preview();
  assert.equal(seen.layout.status,'stop'); assert.match(seen.layout.issues[0].text,/没能查完.*旧内容/); assert.ok(seen.previewPath);
  await assert.rejects(g.rpc.confirmImportDraft(g.draftId,g.revision,seen.cleanHash,'s'),e=>e.code==='VERIFY' && /没能查完/.test(e.message));
  assert.equal(g.server.uploads.length,0);
});
test('whatever stops the save names the words, and doing what it says always lets the person save',async t=>{
  // 假设编译每一次都弄丢同一样东西、都留下同一句旧话：照提示改完，也必须存得了，不能改不了也存不了。
  const drop=text=>x=>x.replace(new RegExp('<w:p>(?:(?!</w:p>).)*'+text+'(?:(?!</w:p>).)*</w:p>'),''),leave=text=>x=>x.replace('<w:sectPr','<w:p>'+run(text)+'</w:p><w:sectPr');
  const broken=alter=>(parsed,compiled)=>{
    const files=readZip(compiled.cleanDocx),after=alter(files.get(MAIN).toString(),parsed);
    files.set(MAIN,Buffer.from(after));
    const cleanDocx=writeZip(files);
    // 弄丢的字段，清单和锚点里也一起没有，和编译时就没写进去一样。
    const kept=f=>after.includes('⟦GWT:'+f.key+'⟧') || f.key==='BODY_FLOW';
    return real(parsed,{...compiled,cleanDocx,cleanHash:sha256(cleanDocx),manifest:{...compiled.manifest,fields:compiled.manifest.fields.filter(kept)},bindings:{anchors:compiled.bindings.anchors.filter(kept)}});
  };
  const form=(extra='')=>fixture(head+p('示政〔2023〕17号')+tail+p('旧正文第一段，说明有关情况。')+extra+p('联系人：张三')+p('示例市教育局','<w:pPr><w:jc w:val="right"/></w:pPr>'));
  const cases=[
    [drop('示例市人民政府文件'),/「示例市人民政府文件」.*清除/,b=>b.text==='示例市人民政府文件'],
    [x=>x.replace('联系人：',''),/「联系人：」.*清除/,b=>b.text.startsWith('联系人')],
    [drop('⟦GWT:signer⟧'),/「落款机关」.*清除/,b=>b.slots.some(s=>s.key==='signer')]
  ];
  for(const [alter,words,which] of cases){
    const h=await imported(t,drawing(),form(),{checkTemplate:broken(alter)}),{layout}=await h.preview();
    assert.equal(layout.status,'stop',String(words));
    assert.match(layout.issues[0].text,words);
    assert.match(layout.issues[0].text,/「逐段查看和修改」/);
    const {blocks}=await h.rpc.getImportDraft(h.draftId,1,100),{draftRevision}=await h.rpc.updateImportDraft(h.draftId,h.revision,{blocks:[{id:blocks.find(which).id,disposition:'REMOVE'}]});
    const next=await h.rpc.previewImportDraft(h.draftId,draftRevision,'clean');
    assert.notEqual(next.layout.status,'stop',next.layout.issues.map(n=>n.text).join());
    assert.equal((await h.rpc.confirmImportDraft(h.draftId,draftRevision,next.cleanHash,'s')).status,'SAVED');
  }
  // 旧文字本来就清掉了还留着，逐段改没有用，最后一条路是在来样里删掉再导入。
  const left=broken(leave('旧附注内容')),stuck=await imported(t,drawing(),form(p('旧附注内容')),{checkTemplate:left}),{layout}=await stuck.preview();
  assert.match(layout.issues[0].text,/「旧附注内容」.*在来样里删掉这几个字.*重新导入/);
  // 来样里删掉以后，编译也就没有这几个字可留了。
  const again=await imported(t,drawing(),form()),seen=await again.preview();
  assert.notEqual(seen.layout.status,'stop');
  assert.equal((await again.rpc.confirmImportDraft(again.draftId,again.revision,seen.cleanHash,'s')).status,'SAVED');
});
test('two notes about the same header are shown as one, and never stop the save',async t=>{
  const told=(...notes)=>imported(t,drawing(),undefined,{checkTemplate:(...args)=>({...real(...args),notes})}),said=async h=>(await h.preview()).layout.issues.map(n=>n.text);
  const h=await told({place:'页眉',text:'页眉里有图'},{place:'页脚',text:'页脚里有图'},{place:'页眉',text:'整个页眉是空的'},{text:'别的'}),seen=await h.preview();
  assert.deepEqual([seen.layout.status,seen.layout.issues.map(n=>n.text)],['review',['整个页眉是空的','页脚里有图','别的']]);
  assert.equal((await h.rpc.confirmImportDraft(h.draftId,h.revision,seen.cleanHash,'s')).status,'SAVED');
  assert.deepEqual(await said(await told({text:'同一句'},{text:'同一句'})),['同一句']);
});
test('a failed measurement is tried again, a cancelled one is not',async t=>{
  const h=await imported(t,drawing((pages,who,time)=>{if(who && time===1) throw Error('busy');return pages;}));
  assert.deepEqual((await h.preview()).layout,unchecked);
  assert.deepEqual((await h.preview()).layout,fine);
  // 导入时来样没量成的，预览时再试一次。
  assert.deepEqual((await (await imported(t,drawing((pages,who,time)=>{if(!who && time===1) throw Error('starting');return pages;}))).preview()).layout,fine);
  let count=0;
  const stop=new AbortController(),checker=createLayoutChecker({get:()=>({renderImages:async()=>{count++;throw Error('x');}})},{layoutRetryMs:20}),pending=checker.measure(lined(),stop.signal,{sure:true});
  setTimeout(()=>stop.abort(),5);
  assert.equal(await pending,null);
  assert.equal(count,1);
});
test('missing, failing or slow engines leave the result unchecked instead of passed',async t=>{
  const never=()=>new Promise((_,reject)=>setTimeout(()=>reject(Error('late')),60).unref());
  for(const officeKit of [undefined,{},{renderImages:()=>{throw Error('x');}},{renderImages:async()=>({images:[]})},
    {renderImages:async()=>({images:[{png:Buffer.from('bad')}]})},{renderImages:never}]){
    const h=await imported(t,officeKit,undefined,{layoutRetryMs:1});
    assert.deepEqual((await h.preview()).layout,unchecked);
  }
  const stuck=createLayoutChecker({get:()=>({renderImages:(_request,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))})},{layoutTimeoutMs:20});
  assert.equal(await stuck.measure(lined()),null);
});
test('an occasional missing footer is measured again, a lasting one is reported, and results that never agree count as unchecked',async t=>{
  // 0 是来样，1 和 2 是两份试写稿。
  const missing=(...misses)=>drawing((pages,who,time)=>misses.includes(who+'-'+time) ? pages.map(footless) : pages);
  for(const [misses,status] of [[['1-1'],'ok'],[['2-1'],'ok'],[['1-1','1-2'],'review']]) assert.equal((await (await imported(t,missing(...misses))).preview()).layout.status,status,misses.join());
  // 三次三个样，拿哪一次当结论都不对。
  const drifting=drawing((pages,who,time)=>who===1 ? pages.map(b=>footless(b).map(([l,y,r,d,c])=>[l,y+time,r,d+time,c])) : pages);
  assert.deepEqual((await (await imported(t,drifting)).preview()).layout,unchecked);
});
test('measuring again really draws again, although the host keeps finished pictures by content and settings',async t=>{
  // 小智办公按「文件内容＋渲染参数」留着最近几份结果，原样再要一遍，拿到的还是上一次那张图。
  const kit=drawing((pages,who,time)=>who===1 && time===1 ? pages.map(footless) : pages),kept=new Map(),draw=kit.renderImages.bind(kit);
  kit.renderImages=(request,signal)=>{const {source,...settings}=request,key=source.version+JSON.stringify(settings);if(!kept.has(key)) kept.set(key,draw(request,signal));return kept.get(key);};
  assert.deepEqual((await (await imported(t,kit)).preview()).layout,fine);
  assert.ok([...kit.counts.values()].some(n=>n>1));
});
test('long documents are measured by their first and last pages, whether or not the length was known',async()=>{
  const bytes=fixture(Array.from({length:12},(_,i)=>'<w:p><w:pPr><w:pageBreakBefore/></w:pPr>'+run('第'+i+'段')+'</w:p>').join('')),asked=[];
  for(const long of [false,true]){
    const kit=drawing(),look=await createLayoutChecker({get:()=>kit}).measure(bytes,undefined,{long});
    assert.deepEqual([look.count,look.pages.map(p=>p.page)],[13,[1,2,12,13]]);
    asked.push(kit.seen.length);
  }
  assert.deepEqual(asked,[3,2]);
  // 估得太长、其实只有一页的，照样量得成。
  assert.equal((await createLayoutChecker({get:()=>drawing()}).measure(lined(),undefined,{long:true}))?.count,1);
});
test('when a later section sets its own page number, the copy to draw carries a paragraph count so that the engine lays out every page',async()=>{
  const sect=inner=>'<w:p><w:pPr><w:sectPr>'+inner+'</w:sectPr></w:pPr></w:p>',pages=Array.from({length:4},(_,i)=>'<w:p><w:pPr><w:pageBreakBefore/></w:pPr>'+run('第'+i+'段')+'</w:p>').join('');
  const start='<w:pgNumType w:start="1"/>',type=v=>'<w:type w:val="'+v+'"/>',own={'docProps/app.xml':'<Properties><Pages>9</Pages></Properties>'},link='<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>';
  // 真引擎见不到段落数，就只画到新一节的头一页。
  const stops=()=>{
    const kit=drawing(),draw=kit.renderImages;
    kit.renderImages=async(request,signal)=>{const all=await draw(request,signal);return /<Paragraphs>\d/.test(readZip(kit.seen.at(-1).bytes).get('docProps/app.xml') ?? '') ? all : {images:all.images.slice(0,2),pageCount:2};};
    return kit;
  };
  for(const [first,last,count,extra] of [['',start,5],['',type('oddPage'),5],['',type('evenPage'),5],['',start,5,own],[start,'',2],['',type('nextPage'),2]]){
    const files=readZip(fixture(p('封面')+sect(first)+pages+sect(last),extra));
    if(extra) files.set('_rels/.rels',Buffer.from(files.get('_rels/.rels').toString().replace('</Relationships>',link+'</Relationships>')));
    const bytes=writeZip(files),kept=Buffer.from(bytes),kit=stops(),look=await createLayoutChecker({get:()=>kit}).measure(bytes),sent=kit.seen[0].bytes;
    assert.equal(look.count,count,first+'|'+last);
    // 正文一个字都没动，本来画得全的原样送去。
    assert.equal(xml(sent),xml(bytes));
    assert.ok(bytes.equals(kept) && (count===2)===sent.equals(bytes));
    if(count===5) assert.deepEqual(['_rels/.rels','[Content_Types].xml'].map(part=>xml(sent,part).match(/docProps\/app\.xml/g).length),[1,1]);
  }
});
test('a finished document is measured by itself, once when nothing is wrong',async t=>{
  const kit=drawing(),h=await generated(t,kit,lined()),{status,audit}=await h.write();
  assert.equal(status,'GENERATED');
  assert.deepEqual(audit.layout,fine);
  assert.equal(kit.seen.length,1);
  assert.match(xml(kit.seen[0].bytes),/新正文/);
  const made=await (await generated(t,drawing(pages=>[...pages,[]]),lined())).write();
  assert.deepEqual([made.status,made.audit.layout],['GENERATED',{status:'review',issues:[{text:'第 2 页是空白的'}]}]);
});
test('templates damaged by earlier versions still generate but always ask for a re-import',async t=>{
  // 0.1.6 及更早版本会把位置清空，直接按那时的产物构造。
  for(const kit of [drawing(),undefined]){
    const h=await generated(t,kit,lined('<wp:posOffset/>','<wp:align/>')),{status,audit}=await h.write();
    assert.deepEqual([status,audit.layout],['GENERATED',{status:'review',issues:[{text:DAMAGED}],unfinished:true}]);
  }
});
test('an engine that ignores cancellation cannot hold up preview, cancellation or generation',async t=>{
  const stuck={renderImages:()=>new Promise(()=>{})},h=await imported(t,stuck,undefined,{layoutTimeoutMs:20,layoutRetryMs:1}),started=Date.now();
  assert.equal((await h.preview()).layout.status,'unchecked');
  assert.ok(Date.now()-started<1500);
  assert.equal((await h.rpc.cancelImportDraft(h.draftId)).status,'CANCELLED');
  // 超时之后才交回的图片也不采用。
  const late=createLayoutChecker({get:()=>({renderImages:()=>new Promise(r=>setTimeout(()=>r({images:[{png:paintPage([])}]}),40))})},{layoutTimeoutMs:5});
  assert.equal(await late.measure(lined()),null);
  const g=await generated(t,stuck,lined(),{layoutTimeoutMs:20});
  assert.equal((await g.write()).audit.layout.status,'unchecked');
});
test('an imprint that only ended at the foot of the page by chance is kept there, and what is saved is what was previewed',async t=>{
  // 来样正文正好写到页底，版记紧跟在后面，文件里没有贴底的写法。
  const edge='<w:pPr><w:pBdr><w:top w:val="single" w:sz="8"/><w:bottom w:val="single" w:sz="8"/></w:pBdr></w:pPr>',sample=rows=>fixture(tail+p('旧正文一段。').repeat(rows)+p('示例市教育局','<w:pPr><w:jc w:val="right"/></w:pPr>')+p('2023年11月8日','<w:pPr><w:jc w:val="right"/></w:pPr>')+p('示例市教育局办公室　　2023年11月8日印发',edge),footer);
  const pinned=bytes=>/w:tblpYSpec="bottom"/.test(xml(bytes)),save=async(kit,rows)=>{
    const h=await imported(t,kit,sample(rows)),{cleanHash,layout}=await h.preview();
    await h.rpc.confirmImportDraft(h.draftId,h.revision,cleanHash,'s');
    const [{metadata,bytes}]=h.server.uploads;
    assert.deepEqual([metadata.cleanHash,sha256(bytes)],[cleanHash,cleanHash]);
    return {layout,bytes,pinned:pinned(bytes)};
  };
  const kit=drawing(),low=await save(kit,16);
  assert.deepEqual([low.pinned,low.layout],[true,fine]);
  // 要照它改母版的，来样量两次一样才算数。
  assert.equal(kit.counts.values().next().value,2);
  const high=await save(drawing(),5);
  assert.deepEqual([high.pinned,high.layout],[false,fine]);
  // 没有引擎、来样没量成、几次量得不一样的，都照文件里写的走，和不传这个事实时逐字节相同。
  const plain=compile(sample(16)).cleanDocx,broken=drawing((pages,who)=>{if(!who) throw Error('x');return pages;});
  const drifting=drawing((pages,who,time)=>who ? pages : pages.map(b=>b.map(([l,y,r,d,c])=>[l,y-time,r,d-time,c])));
  for(const [name,kit] of Object.entries({没有引擎:undefined,来样没量成:broken,几次不一样:drifting})){
    const made=await save(kit,16);
    assert.deepEqual([made.pinned,made.layout.status],[false,'unchecked'],name);
    assert.ok(made.bytes.equals(plain),name);
  }
});
test('changing the body measures the new drafts again but not the sample',async t=>{
  const styled=fixture(head+'<w:p>'+run('示政〔2023〕17号')+lineRun(offset(375920))+'</w:p>'+tail+p('一、旧标题')+p('旧正文。','<w:pPr><w:spacing w:before="1440"/></w:pPr>'));
  const kit=drawing(),h=await imported(t,kit,styled),{blocks}=await h.rpc.getImportDraft(h.draftId,1,100);
  await h.preview();
  const [sample]=kit.counts.keys(),before=kit.counts.get(sample),drafts=kit.counts.size;
  const {draftRevision}=await h.rpc.updateImportDraft(h.draftId,h.revision,{blocks:[{id:blocks.at(-1).id,disposition:'REMOVE'}]});
  await h.rpc.previewImportDraft(h.draftId,draftRevision,'clean');
  assert.ok(kit.counts.size>drafts);
  assert.equal(kit.counts.get(sample),before);
});
const O='xmlns:o="urn:schemas-microsoft-com:office:office"',LINE='<v:line id="红线王五" style="position:absolute" from="0,0" to="453pt,0"/>';
const pict=body=>'<w:r><w:pict>'+body+'</w:pict></w:r>';
const all=bytes=>[...readZip(bytes)].filter(([k])=>!/media/.test(k)).map(([,v])=>v.toString()).join('');
const everywhere=c=>[c.cleanDocx,previewDocument(c),renderDocument({...c,fields,bodyMarkdown:'新正文。'}).docx];
test('signatures, freehand drawings, names and packed data in the first body paragraph never reach the master',()=>{
  const first=x=>fixture(head+tail+'<w:p>'+run('旧正文第一段。')+x+'</w:p>'+p('旧正文第二段。'));
  const secrets=/张三|王五|13800001111|z@example|UEsDB|signatureline|polyline|contentPart/;
  const signing='<v:shape id="王五13800001111" type="#_x0000_t75"><o:signatureline '+O+' o:suggestedsigner="张三" o:suggestedsigneremail="z@example.org"/></v:shape>';
  const packed='<v:line id="王五" '+O+' o:spid="_x0000_s1" o:gfxdata="UEsDBAAA张三" alt="王五" title="张三" from="0,0" to="453pt,0"/>';
  for(const [drawing,kept] of [[pict(signing),0],[pict('<v:polyline id="a" points="0,0,1,1"/>'),0],[pict(packed),1],
    [pict(LINE)+pict(signing),1],['<w:r><w:drawing '+wp+'><wp:inline><w14:contentPart xmlns:w14="urn:x" r:id="z" xmlns:r="urn:r"/></wp:inline></w:drawing></w:r>',0]]){
    const c=compile(first(drawing));
    for(const bytes of everywhere(c)){
      assert.doesNotMatch(all(bytes),secrets);
      assert.equal(packageGraphics(bytes).length,kept);
    }
  }
  // 与红线组合在一起的手写签名只去掉签名，红线留下。
  const ink='<v:shape type="#t" path="m0,0l9,9e"><o:ink '+O+' i="abc"/></v:shape>';
  const mixed=parseDocx(fixture(p('{{标题}}')+'<w:p>'+pict('<v:group>'+LINE+ink+'</v:group>')+'</w:p><w:p>'+pict(LINE+ink)+'</w:p>'));
  assert.ok(mixed.warnings.some(w=>w.includes('墨迹')));
  const cleaned=xml(compileTemplate(mixed).cleanDocx);
  assert.doesNotMatch(cleaned,/m0,0l9,9e|o:ink/);
  assert.equal((cleaned.match(/<v:line/g)||[]).length,2);
  assert.ok(parseDocx(fixture(p('{{标题}}')+'<w:p>'+pict('<v:shape type="#t" path="m0,0l9,9e"/>')+'</w:p>')).warnings.some(w=>w.includes('自由绘制')));
  // 图片直接写在填充属性里、签批栏没有冒号，都不能带进模板。
  for(const body of ['<w:p>'+pict('<v:rect id="a"><v:fill type="frame" src="data:image/png;base64,UEsDB"/><v:stroke o:althref="file:///张三" '+O+'/></v:rect>')+'</w:p>',
    '<w:tbl><w:tr><w:tc><w:p>'+run('领导')+'<w:r><w:br/><w:t>签字</w:t></w:r>'+pict('<v:shape type="#t" path="m0,0UEsDB"/>')+'</w:p></w:tc></w:tr></w:tbl>'])
    assert.doesNotMatch(all(compileTemplate(parseDocx(fixture(p('{{标题}}')+body))).cleanDocx),/UEsDB|张三/);
  assert.throws(()=>auditPackage(fixture('<w:p>'+pict('<v:rect id="data:image/png;base64,AA"/>')+'</w:p>')),{code:'INTEGRITY'});
  const bullet='<w:numbering '+ns+'><w:numPicBullet w:numPicBulletId="0"><w:pict><v:shape id="王五13800001111" '+O+' o:spid="张三"/></w:pict></w:numPicBullet></w:numbering>';
  const theme='<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="张三的主题"><a:themeElements><a:fontScheme name="王五"/></a:themeElements></a:theme>';
  assert.doesNotMatch(all(compileTemplate(parseDocx(fixture(p('{{标题}}'),{'word/numbering.xml':bullet,'word/theme/theme1.xml':theme}))).cleanDocx),secrets);
  // 不在正文首段时同样去掉签名栏；自由绘制的图形保留，但要提醒用户核对。
  const {warnings,...other}=parseDocx(fixture(p('{{标题}}')+'<w:p>'+pict(signing)+'</w:p><w:p>'+pict('<v:shape id="a" path="m0,0l1,1e"/>')+'</w:p>'));
  assert.ok(warnings.some(w=>w.includes('墨迹')) && warnings.some(w=>w.includes('自由绘制')));
  assert.doesNotMatch(all(compileTemplate({warnings,...other}).cleanDocx),secrets);
});
test('a graphic removed while cleaning the sample stops the import instead of vanishing',()=>{
  const odd='<w:r><w:drawing '+wp+'><wp:inline><a:extLst xmlns:a="urn:a"><wp:anchor/></a:extLst></wp:inline></w:drawing></w:r>';
  assert.throws(()=>compileTemplate(parseDocx(fixture(p('{{标题}}')+'<w:p>'+odd+'</w:p>'))),{code:'LAYOUT'});
});
test('a cleared sign-off graphic cannot hide the loss of an identical body line',()=>{
  const cell=body=>'<w:tc>'+body+'</w:tc>';
  const box='<v:shape id="b" style="x"><v:textbox><w:txbxContent><w:p>'+pict(LINE)+'</w:p></w:txbxContent></v:textbox></v:shape>';
  const c=compile(fixture(head+tail+'<w:p>'+run('旧正文。')+'<w:dir w:val="ltr">'+pict(LINE)+'</w:dir></w:p><w:tbl><w:tr>'+cell(p('领导签字'))+cell('<w:p>'+pict(box)+'</w:p>')+'</w:tr></w:tbl>'));
  assert.deepEqual(packageGraphics(c.cleanDocx).map(x=>x.split('|')[1]),['v:line']);
});
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=','base64');
const REL='<Relationship Id="img" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/>';
test('unapproved pictures are removed without blocking the import or taking lines with them',()=>{
  const read=body=>compile(fixture(p('{{标题}}')+'<w:p><w:r>'+body+'</w:r></w:p>',{'word/media/a.png':PNG},REL));
  const none=read('<w:pict><v:rect id="f" stroked="f"><v:fill type="frame" r:id="img"/></v:rect></w:pict>');
  assert.deepEqual(packageGraphics(none.cleanDocx),[]);
  const A='xmlns:a="urn:a" xmlns:pic="urn:pic" xmlns:wpg="urn:wpg" '+wp;
  const group=read('<w:drawing '+A+'><wp:anchor><wpg:wgp><wps:wsp><a:prstGeom prst="line"/><a:srgbClr val="FF0000"/></wps:wsp><pic:pic><a:blip r:embed="img"/></pic:pic></wpg:wgp></wp:anchor></w:drawing>');
  for(const c of [none,group]){
    assert.equal(c.parsed.images.length,1);
    assert.ok(![...readZip(c.cleanDocx).keys()].some(k=>k.includes('media')));
    assert.doesNotMatch(xml(c.cleanDocx),/r:embed|r:id="img"|pic:pic/);
  }
  assert.match(xml(group.cleanDocx),/FF0000/);
  // 正文首段里图片和线共用一个容器时，也只去图片。
  const shared=compile(fixture(head+tail+'<w:p>'+run('旧正文。')+pict(LINE+'<v:shape type="#_x0000_t75"><v:imagedata r:id="img"/></v:shape>')+'</w:p>',{'word/media/a.png':PNG},REL));
  assert.deepEqual([packageGraphics(shared.cleanDocx).length,shared.notes],[1,[]]);
  assert.doesNotMatch(xml(shared.cleanDocx),/imagedata/);
});
test('graphics in later body paragraphs are dropped without a note because the new text replaces them',()=>{
  const c=compile(fixture(head+tail+p('第一段。')+'<w:p>'+run('第二段。')+pict(LINE)+'</w:p>'+p('第三段。')));
  assert.deepEqual([c.notes,c.dropped],[[],[]]);
  assert.equal(packageGraphics(c.cleanDocx).length,0);
});
test('namespace declarations written on the drawing or its paragraph travel with the line',()=>{
  const bare=(extra='',spaces='')=>'<w:r><w:drawing><wp:anchor><wp:positionV relativeFrom="paragraph"><wp:posOffset>1</wp:posOffset></wp:positionV>'+extra+
    '<a:prstGeom xmlns:a="urn:a" prst="line"/></wp:anchor></w:drawing></w:r>';
  const own=bare('<wp:positionH relativeFrom="page"><wp14:pctPosHOffset xmlns:wp14="urn:wp14">12000</wp14:pctPosHOffset></wp:positionH>');
  // 声明写在会被去掉的外壳上也一样。
  const spaces=wp.split(' ')[0],inner=bare();
  const shells=['<w:sdt '+spaces+'><w:sdtContent>'+inner+'</w:sdtContent></w:sdt>','<w:sdt><w:sdtContent '+spaces+'>'+inner+'</w:sdtContent></w:sdt>',
    '<w:fldSimple '+spaces+' w:instr=" HYPERLINK &quot;x&quot; ">'+inner+'</w:fldSimple>','<w:hyperlink '+spaces+'>'+inner+'</w:hyperlink>'];
  for(const shell of shells){
    const source=fixture(head+tail+'<w:p>'+run('旧正文。')+shell+'</w:p>');
    for(const bytes of [...everywhere(compile(source)),paintSample(parseDocx(source)).docx]) assert.equal(packageGraphics(bytes).length,1,shell);
  }
  for(const drawing of [bare(),own]){
    const c=compile(fixture(head+tail+'<w:p '+wp.split(' ')[0]+'>'+run('旧正文。')+drawing+'</w:p>'));
    for(const bytes of everywhere(c)) assert.equal(packageGraphics(bytes).length,1);
  }
});

test('indents written in characters reach the engine as the points Word would use',async()=>{
  const size=n=>'<w:rPr><w:sz w:val="'+n+'"/></w:rPr>',style=(id,inner,more='')=>'<w:style w:type="paragraph" '+more+'w:styleId="'+id+'"><w:name w:val="'+id+'"/>'+inner+'</w:style>',ind=x=>'<w:pPr><w:ind '+x+'/></w:pPr>';
  const styles='<w:styles '+ns+'>'+style('a',size(21),'w:default="1" ')+style('big','<w:basedOn w:val="a"/>'+size(32))+style('indented','<w:basedOn w:val="a"/>'+ind('w:firstLineChars="200" w:firstLine="420"'))+style('hung','<w:basedOn w:val="a"/>'+ind('w:hangingChars="200" w:hanging="420"'))+style('Date','<w:basedOn w:val="a"/>'+ind('w:leftChars="2500" w:left="100"'))+'</w:styles>';
  const sent=async props=>{
    const bytes=fixture('<w:p>'+(props.startsWith('<')?'<w:pPr>'+props+'</w:pPr>':ind(props))+run('三号的字',size(32))+'</w:p>',{'word/styles.xml':styles}),kept=Buffer.from(bytes),kit=drawing();
    await createLayoutChecker({get:()=>kit}).measure(bytes);
    assert.deepEqual(bytes,kept);
    return Object.fromEntries([...(/<w:ind [^>]*>/.exec(xml(kit.seen[0].bytes))?.[0] || '').matchAll(/w:(\w+)="(-?\d+)"/g)].map(([,k,v])=>[k,Number(v)]));
  };
  // 怎么换算在 format.test.js 里管，这里只看换好的写进了送给引擎的那一份。
  assert.deepEqual(await sent('w:firstLineChars="200"'),{firstLine:640,firstLineChars:0,hangingChars:0});
  assert.deepEqual(await sent('w:leftChars="1000" w:rightChars="400"'),{left:2100,leftChars:0,right:840,rightChars:0});
  assert.deepEqual(await sent('<w:pStyle w:val="big"/><w:ind w:startChars="1000"/>'),{left:2100,leftChars:0});
  // 左缩进里含着悬挂。
  assert.deepEqual(await sent('w:leftChars="100" w:hangingChars="200"'),{left:850,leftChars:0,hanging:640,hangingChars:0,firstLineChars:0});
  // 两样都写的只看字数。
  assert.equal((await sent('w:firstLineChars="200" w:firstLine="31680"')).firstLine,640);
  // 写在样式里的也管到，段落上写了 0 的照 0。
  assert.deepEqual(await sent('<w:pStyle w:val="indented"/>'),{firstLine:640,firstLineChars:0,hangingChars:0});
  assert.equal((await sent('<w:pStyle w:val="Date"/>')).left,5250);
  assert.deepEqual(await sent('<w:pStyle w:val="hung"/><w:ind w:firstLineChars="0" w:firstLine="0"/>'),{firstLineChars:0,firstLine:0});
  assert.deepEqual(await sent('w:firstLine="600" w:firstLineChars="0"'),{firstLine:600,firstLineChars:0});
});
test('a Western font named for the Chinese text is left out before drawing, so the engine does not draw boxes',()=>{
  // 从网页复制来的常把汉字的字体也写成 Arial，引擎照着找，里面没有汉字就画成方框。
  const font=(name,rest='w:ascii="Arial" w:hAnsi="Arial"')=>'<w:rFonts '+rest+' w:eastAsia="'+name+'"/>', line=name=>'<w:p><w:r><w:rPr>'+font(name)+'</w:rPr><w:t>正文第一段。</w:t></w:r></w:p>';
  const styles=name=>'<w:styles '+ns+'><w:docDefaults><w:rPrDefault><w:rPr>'+font(name)+'</w:rPr></w:rPrDefault></w:docDefaults></w:styles>', header=name=>'<w:hdr '+ns+'>'+line(name)+'</w:hdr>', numbering=name=>'<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:rPr>'+font(name)+'</w:rPr></w:lvl></w:abstractNum></w:numbering>';
  const parts=name=>({'word/styles.xml':styles(name),'word/header1.xml':header(name),'word/numbering.xml':numbering(name)}), names=['word/document.xml','word/styles.xml','word/header1.xml','word/numbering.xml'];
  for(const name of ['Arial','Times New Roman','sans-serif','Courier New','Helvetica Neue','没见过的西文名'.replace(/./g,'x')]) {
    const files=readZip(forEngine(fixture(line(name),parts(name))));
    for(const part of names) { const text=files.get(part).toString(); assert.doesNotMatch(text,/w:eastAsia=/,name+part); assert.match(text,/w:ascii="Arial" w:hAnsi="Arial"/); }
  }
  // 中文字体的汉字名、拼音、英文名都照旧，原样送去画。
  for(const name of ['仿宋_GB2312','FangSong_GB2312','SimSun','Microsoft YaHei','KaiTi','FZXBSK--GBK1-0','STXihei','PMingLiU','Noto Sans CJK SC','Source Han Sans SC','PingFang SC','Arial Unicode MS','MS Mincho','DengXian','LiSu','HYb2gj']) { const bytes=fixture(line(name),parts(name)); assert.equal(forEngine(bytes),bytes,name); }
});
test('blanks after the text of a right-aligned line become a right indent before drawing, by the same rule the closing is read with',()=>{
  // 引擎排靠右的一行时不算行尾的空格，Word 算。换成右缩进，来样和成品才是同一把尺子。
  const line=(text,props='<w:jc w:val="right"/>')=>'<w:p><w:pPr>'+props+'</w:pPr><w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">'+text+'</w:t></w:r></w:p>', body='<w:p><w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t>'+'正文第一段说明有关情况，请结合实际认真抓好落实。'.repeat(3)+'</w:t></w:r></w:p>';
  const rights=(...rows)=>[...xml(forEngine(fixture(rows.join('')))).matchAll(/<w:p>.*?<\/w:p>/gs)].map(([t])=>Number(/<w:ind [^>]*w:right="(\d+)"/.exec(t)?.[1]||0)), blank='<w:p/>', s=' '.repeat(8), wide='\u3000';
  // 三号字，八个半角空格、四个全角空格都是四个字宽。自己写着右缩进的，在它上面加。
  assert.deepEqual(rights(body,blank,line('示例市教育局'+s),line('2026年10月7日'+wide.repeat(4)),blank,line('2026年10月8日'+s,'<w:jc w:val="right"/><w:ind w:right="300"/>')),[0,1280,1280,1580]);
  // 没有空格、不靠右的不动；不间断空格和半字宽的空格引擎自己会算；居中的两边一样。
  for(const [text,jc] of [['2026年10月7日','right'],['2026年10月7日'+s,'left'],['2026年10月7日'+s,'center'],['2026年10月7日'+'\u00a0'.repeat(8),'right'],['2026年10月7日'+'\u2002'.repeat(8),'right']]) { const bytes=fixture(body+line(text,'<w:jc w:val="'+jc+'"/>')); assert.equal(forEngine(bytes),bytes,jc+JSON.stringify(text)); }
  // 日期没填、写回「　　年　月　日」的，年份的地方也算着，和印着年份的一样；前面敲了几个空格都一样。
  for(const date of ['2021年  月  日','    年  月  日','年  月  日','          年  月  日']) assert.deepEqual(rights(body,line('作者：'+' '.repeat(9)),line(date)),[0,1440,0],date);
  // 不靠右、敲空格推过去的日期，看得见的字在哪就算哪。
  assert.deepEqual(rights(body,line('示例市教育局办公室综合科示   '),line(' '.repeat(34)+'年   月','')),[0,480,0]);
  // 算上空格几行就散了的，写它的软件没算：都靠右的、摆法不一样的。
  assert.deepEqual(rights(body,line('示例市教育局'),line('2026年10月7日'+wide.repeat(7))),[0,0,0]);
  assert.deepEqual(rights(body,line('示例市芗城区人民政府','<w:ind w:right="842" w:firstLine="4640"/>'),line('2024年12月17日        ','<w:jc w:val="right"/><w:ind w:right="1282"/>')),[0,842,1282]);
  // 前面敲了一长串半角空格的，按宽的算放不下，要按窄的算，两种量法差着一截。只有靠右、行尾是普通空格的才拿来比：靠左的，行尾是不间断空格的，都不能把这一截当成行尾的空格。
  const pushed=' '.repeat(70);
  assert.deepEqual(rights(body,line(pushed+'示例市教育局  ','<w:jc w:val="left"/>'),line('2026年10月7日'+s)),[0,0,1280]);
  assert.deepEqual(rights(body,line('示例市教育局'+s),line(pushed+'2026年10月7日'+'\u00a0'.repeat(4))),[0,1280,0]);
  // 上面的正文、下面占满一行的附注，不拿来比齐不齐。
  const end=line('特此通知。','<w:ind w:firstLine="640"/>');
  assert.deepEqual(rights(body,end,line('示例市教育局'),line('2026年10月7日'+wide.repeat(7))),[0,0,0,0]);
  assert.deepEqual(rights(body,line('示例市教育局'+s),line('2026年10月7日'+s),line('（联系人：王小明，联系电话：示例市教育局办公室总值班室）')),[0,1280,1280,0]);
  // 一段里换行写成两行、只有一行带空格的，右缩进会带着另一行一起走，不动。两行都带的照换。
  const two=(a,b)=>line(a+'</w:t><w:br/><w:t xml:space="preserve">'+b);
  assert.deepEqual([rights(body,two('示例市教育局','2026年10月7日'+' '.repeat(4))),rights(body,two('示例市教育局'+s,'2026年10月7日'+s))],[[0,0],[0,1280]]);
  // 母版里那两行写在哪，换算以后来样就画在哪，差不出十分之一个字。
  const spots=(bytes,seen)=>{const z=readZip(bytes),main=parseXml(z.get(MAIN)),fm=createFormatter(parseXml(z.get('word/styles.xml')));return every(main,'w:p').filter(p=>seen.test(logical(p))).map(p=>{const [l]=linesOf(p,fm,areaWidths(main)(p),undefined,true);return (l.from+l.to)/2;});};
  for(const [unit,day] of [[s,s],['',wide.repeat(7)],['',wide.repeat(2)]]){
    const source=fixture(line('关于示例事项的通知','<w:jc w:val="center"/>')+body+blank+line('示例市教育局'+unit)+line('2026年10月7日'+day)), {docx}=renderDocument({...compile(source),fields:{title:'关于示例事项的通知',signer:'示例市教育局',date:'2026年10月7日'},bodyMarkdown:'新正文。'}), seen=/^(?:示例市教育局|2026年10月7日)/;
    const [before,after]=[spots(forEngine(source),seen),spots(forEngine(docx),seen)];
    assert.ok(before.length===2 && after.length===2 && before.every((x,i)=>Math.abs(x-after[i])<=32),JSON.stringify([unit,day,before,after]));
  }
  // 表格里的格子有多宽这里不知道，不动。
  const table=fixture(body+'<w:tbl><w:tr><w:tc>'+line('2026年10月7日'+s)+'</w:tc></w:tr></w:tbl>');
  assert.equal(forEngine(table),table);
  // 页眉也一样，原来的文字、空格都留着。
  const top=readZip(forEngine(fixture(body,{'word/header1.xml':'<w:hdr '+ns+'>'+line('内部资料'+s)+'</w:hdr>'}))).get('word/header1.xml').toString();
  assert.match(top,/w:right="1280"/);
  assert.match(top,/内部资料 {8}</);
});
test('a sample on paper larger than A3 is measured like any other',async()=>{
  // 真引擎的规矩：一页的像素超过请求里的上限就报错，上限本身最多 16777216。
  const kit=drawing(),large={async renderImages(request,signal){
    assert.ok(request.maxPixels<=16777216);
    if(px(420)*px(594)>request.maxPixels) throw Object.assign(Error('too large'),{code:'output-too-large'});
    return kit.renderImages(request,signal);
  }};
  assert.equal((await createLayoutChecker({get:()=>large}).measure(fixture(p('关于示例的通知')))).count,1);
});
test('the sample is released and unreadable once the draft is cancelled, saved or the account changes',async t=>{
  for(const end of ['cancel','switch','timeout']){
    const asked=[];
    const kit={renderImages:(request,signal)=>new Promise(()=>asked.push({request,signal}))};
    const h=await harness(t,{officeKit:kit,layoutTimeoutMs:end==='timeout'?30:5000});
    await writeFile(h.filePath,lined());
    const {draftId}=await h.call('gwt_import',{filePath:h.filePath});
    const [{request,signal}]=asked;
    assert.ok((await request.source.read()).bytes.length);
    if(end==='cancel') await h.rpc.cancelImportDraft(draftId);
    else if(end==='switch') h.account.switch();
    else await new Promise(resolve=>setTimeout(resolve,60));
    assert.ok(signal.aborted,end);
    await assert.rejects(request.source.read(),end);
  }
});
test('the engine is always looked up optionally and stays out of the hard dependencies',()=>{
  assert.match(readFileSync('lib/layout.js','utf8'),/ctx\.get\('officeKit'\)/);
  assert.doesNotMatch(readFileSync('index.js','utf8'),/inject = \[[^\]]*officeKit/);
});
