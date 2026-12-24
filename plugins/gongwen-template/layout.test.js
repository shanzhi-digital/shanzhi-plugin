import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {deflateSync} from 'node:zlib';
import {fixture,ns,p,run} from './fixtures.js';
import {harness} from './test-support.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {auditPackage,compileTemplate,packageGraphics} from './lib/ooxml-compiler.js';
import {renderDocument,previewDocument} from './lib/ooxml-renderer.js';
import {lostGraphics,missingPosition,positionValue} from './lib/graphics.js';
import {compareLayout,createLayoutChecker,decodePng,DAMAGED,hasPageNumber,isDamaged,measurePage,refill,sampleDocument,withoutControls} from './lib/layout.js';
import {readZip} from './lib/zip.js';
import {el,txt} from './lib/xml.js';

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

// 按 PNG 规范编码，逐行轮换五种过滤方式。
function png(width,height,paint,channels=3){
  const stride=width*channels,pixels=Buffer.alloc(stride*height,255);
  paint((x,y,color)=>{for(let c=0;c<channels;c++) pixels[y*stride+x*channels+c]=color[c] ?? 255;});
  const raw=Buffer.alloc((stride+1)*height);
  for(let y=0;y<height;y++){
    const filter=raw[y*(stride+1)]=y%5;
    for(let x=0;x<stride;x++){
      const at=(px,py)=>px<0||py<0?0:pixels[py*stride+px];
      const a=at(x-channels,y),b=at(x,y-1),c=x<channels?0:at(x-channels,y-1);
      const q=a+b-c,[pa,pb,pc]=[a,b,c].map(v=>Math.abs(q-v));
      raw[y*(stride+1)+1+x]=pixels[y*stride+x]-[0,a,b,(a+b)>>1,pa<=pb&&pa<=pc?a:pb<=pc?b:c][filter];
    }
  }
  return pack(width,height,channels===4?6:2,raw);
}
function pack(width,height,color,raw){
  const chunk=(type,data)=>{const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4,'latin1');data.copy(b,8);return b;};
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=color;
  const data=deflateSync(raw),half=data.length>>1;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',data.subarray(0,half)),chunk('IDAT',data.subarray(half)),chunk('IEND',Buffer.alloc(0))]);
}
const px=mm=>Math.round(mm*120/25.4),W=px(210),H=px(297);
const fill=(set,left,top,right,bottom,color)=>{for(let y=px(top);y<=px(bottom);y++) for(let x=px(left);x<=px(right);x++) set(x,y,color);};
const RED=[255,0,0],INK=[20,20,20];
const page=({line,text,number})=>png(W,H,set=>{
  if(text) fill(set,40,text[0],90,text[1],INK);
  if(line!=null) fill(set,25,line,185,line+0.4,RED);
  if(number) { const x={左侧:28,居中:100,右侧:170}[number]; fill(set,x,272,x+10,275,INK); }
});
test('PNG decoding and measurements find lines, crossed text and page number sides',()=>{
  for(const channels of [3,4]){
    const image=decodePng(png(7,11,set=>{set(3,4,[1,2,3]);set(6,10,[250,9,8]);},channels));
    const pixel=(x,y)=>[...image.rgb.subarray((y*7+x)*3,(y*7+x)*3+3)];
    assert.deepEqual([pixel(3,4),pixel(6,10),pixel(0,0)],[[1,2,3],[250,9,8],[255,255,255]]);
  }
  for(const number of ['左侧','居中','右侧']){
    const {lines,number:found}=measurePage(decodePng(page({line:93,number})));
    assert.equal(found,number);
    assert.equal(lines.length,1);
    assert.ok(Math.abs(lines[0].y-93.2)<0.4 && !lines[0].crossed);
  }
  assert.ok(measurePage(decodePng(page({line:93,text:[91,96]}))).lines[0].crossed);
  assert.ok(!measurePage(decodePng(page({line:93,text:[86,92]}))).lines[0].crossed);
  assert.deepEqual(measurePage(decodePng(page({}))),{lines:[],number:null});
  assert.throws(()=>decodePng(Buffer.from('not a picture')));
});
test('comparison tolerates small shifts and reports direction, loss, overlap and page number side',()=>{
  const at=(y,number=null,crossed=false)=>({lines:y==null?[]:[{y,crossed}],number});
  const issues=(...args)=>compareLayout(...args).issues;
  assert.deepEqual(compareLayout([at(93,'右侧'),at(null,'左侧')],[at(94.9,'右侧')]),{issues:[],checked:['第 1 页红线','第 1 页页码']});
  assert.deepEqual(issues([at(93,'右侧')],[at(83,'左侧')]),['第 1 页红线偏上约 10 毫米','第 1 页页码应在右侧，现在在左侧']);
  assert.deepEqual(issues([at(93)],[at(null)]),['第 1 页缺少 1 条红线']);
  assert.deepEqual(issues([at(93)],[{lines:[{y:20,crossed:false},{y:93,crossed:false}],number:null}]),['第 1 页多出 1 条红线']);
  assert.deepEqual(issues([at(93)],[at(93,null,true)]),['第 1 页红线压到文字']);
  assert.deepEqual(issues([at(93,null,true)],[at(93,null,true)]),[]);
  // 两页都比；页码不见了要报；什么都没得比时不能说已通过。
  const two=[at(null,'右侧'),at(10,'左侧')];
  assert.deepEqual(issues(two,[at(null),at(60,'左侧')]),['第 1 页没有找到页码','第 2 页红线偏下约 50 毫米']);
  assert.deepEqual(compareLayout(two,[at(null,'右侧'),at(60,'左侧')],{firstPageLines:true}),{issues:[],checked:['第 1 页页码','第 2 页页码']});
  assert.deepEqual(compareLayout([at(null)],[at(null)]),{issues:[],checked:[]});
  // 文档没有页码时，落在页底的正文不能当成页码来比。
  assert.deepEqual(compareLayout([at(null,'左侧')],[at(null)],{numbered:false}),{issues:[],checked:[]});
  const mark=t=>'<w:r><w:fldChar w:fldCharType="'+t+'"/></w:r>',instr=t=>'<w:r><w:instrText>'+t+'</w:instrText></w:r>';
  const part=(kind,body)=>fixture(p('12'),{['word/'+kind+'1.xml']:'<w:'+(kind==='footer'?'ftr':'hdr')+' '+ns+'>'+body+'</w:'+(kind==='footer'?'ftr':'hdr')+'>'});
  for(const body of [p('- 3 -'),p('第1页 共2页'),'<w:p>'+mark('begin')+instr(' PA')+instr('GE ')+mark('separate')+run('甲')+mark('end')+'</w:p>',
    '<w:p>'+run('某公司 ')+'<w:fldSimple w:instr=" PAGE ">'+run('1')+'</w:fldSimple></w:p>']) assert.ok(hasPageNumber(part('footer',body)),body);
  // 页眉里的页码不在测量范围内，不能拿页底文字冒充。
  for(const source of [part('header',p('- 3 -')),part('footer',p('内部资料 2024')),part('footer','<w:p>'+mark('begin')+instr(' NUMPAGES ')+mark('separate')+run('共')+mark('end')+'</w:p>')]) assert.ok(!hasPageNumber(source));
  // 红线很多时照样比，太多时明说没有比。
  const many=(n,d=0)=>[{lines:Array.from({length:n},(_,i)=>({y:10+i*8+d,crossed:false})),number:null}];
  assert.deepEqual(compareLayout(many(21),many(21,6)),{issues:['第 1 页有 21 条红线偏移，最多约 6 毫米'],checked:['第 1 页红线']});
  assert.deepEqual(compareLayout(many(101),many(101)),{issues:['第 1 页红线太多，没有自动比对'],checked:[]});
  // 双线各自只移动一点点时不能错配。
  const lines=(...ys)=>[{lines:ys.map(y=>({y,crossed:false})),number:null}];
  assert.deepEqual(issues(lines(90,92.1),lines(88.5,91)),[]);
  assert.deepEqual(issues(lines(90,92.1,200),lines(92,200)),['第 1 页缺少 1 条红线']);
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
  assert.deepEqual(measurePage(decodePng(clear)),measurePage(decodePng(page({line:93,number:'右侧'}))));
});

// 按文档里真实写着的位置作画，位置丢失时线落在段落起点，与真实引擎的表现一致。
function engine(overrides={}){
  const seen=[];
  return {seen,async renderImages(request,signal){
    const {bytes}=await request.source.read(signal,1e8);
    seen.push({request,bytes});
    const [,y]=/positionV[^>]*><wp:posOffset>(-?\d+)</.exec(xml(bytes)) || [null,0];
    return {images:[{png:page({line:83+y/36000,number:'右侧'})}],pageCount:1,...overrides};
  }};
}
// 来样的第二遍可能和母版同时测量，按文档区分，最先量的是来样。paint(谁, 第几次) 返回要画的页面。
function roles(paint){
  const counts=new Map();
  return {counts,async renderImages({source}){
    counts.set(source.version,(counts.get(source.version) || 0)+1);
    const who=[...counts.keys()].indexOf(source.version);
    return {images:[{png:page(paint(who,counts.get(source.version)))}]};
  }};
}
async function imported(t,officeKit,bytes=lined(),options={}){
  const h=await harness(t,{officeKit,...options});
  await writeFile(h.filePath,bytes);
  const {draftId}=await h.call('gwt_import',{filePath:h.filePath});
  const {blocks}=await h.rpc.getImportDraft(draftId,1,100);
  const pending=blocks.filter(b=>b.disposition==='REVIEW').map(({id})=>({id,disposition:'REMOVE'}));
  let revision=1;
  if(pending.length) ({draftRevision:revision}=await h.rpc.updateImportDraft(draftId,1,{blocks:pending}));
  return {...h,draftId,revision};
}
test('import compares the sample with the refilled master once per master and never uploads the measurements',async t=>{
  const kit=engine(),h=await imported(t,kit);
  const first=await h.rpc.previewImportDraft(h.draftId,h.revision,'annotated');
  assert.deepEqual(first.layout,{status:'ok',issues:[],checked:['第 1 页红线','第 1 页页码']});
  // 来样量两遍确认，母版没有问题时只量一遍，切换预览模式不再量。
  assert.equal(kit.seen.length,3);
  assert.deepEqual((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout,first.layout);
  assert.equal(kit.seen.length,3);
  const [sample,,master]=kit.seen;
  assert.match(xml(sample.bytes),/旧正文第一段/);
  assert.match(xml(master.bytes),/示政〔2023〕17号.*旧正文第一段/);
  assert.deepEqual([sample.request.extension,sample.request.pages,sample.request.maxImages],['docx',[1,2],2]);
  await h.rpc.confirmImportDraft(h.draftId,h.revision,first.cleanHash,'s');
  const [{metadata,bytes}]=h.server.uploads;
  assert.doesNotMatch(JSON.stringify(metadata)+xml(bytes),/旧正文|2023|layout|issues/);
});
test('content controls are unwrapped before measuring, and pages without lines or numbers are not called passed',async t=>{
  const kit=engine(),wrapped=fixture('<w:sdt><w:sdtContent>'+p('{{标题}}')+'</w:sdtContent></w:sdt>'+p('{{正文}}'));
  kit.renderImages=async request=>{kit.seen.push(await request.source.read());return {images:[{png:page({})}]};};
  const h=await imported(t,kit,wrapped);
  assert.deepEqual((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout,{status:'none',issues:[],checked:[]});
  assert.equal(kit.seen.length,3);
  for(const {bytes} of kit.seen) assert.doesNotMatch(xml(bytes),/w:sdt/);
});
test('a shifted master is flagged for review but stays available to the user',async t=>{
  const h=await imported(t,roles(who=>who ? {line:83,number:'左侧'} : {line:93.4,number:'右侧'}));
  const {layout,cleanHash}=await h.rpc.previewImportDraft(h.draftId,h.revision,'annotated');
  assert.deepEqual([layout.status,layout.issues],['review',['第 1 页红线偏上约 10 毫米','第 1 页页码应在右侧，现在在左侧']]);
  assert.equal((await h.rpc.confirmImportDraft(h.draftId,h.revision,cleanHash,'s')).status,'SAVED');
});
test('position changes after clearing paragraphs come with the likely reason',async t=>{
  for(const [clear,expected] of [[false,1],[true,2]]){
    const h=await imported(t,roles(who=>({line:who?80:93})));
    const {blocks}=await h.rpc.getImportDraft(h.draftId,1,100);
    if(clear) ({draftRevision:h.revision}=await h.rpc.updateImportDraft(h.draftId,h.revision,{blocks:[{id:blocks.at(-2).id,disposition:'REMOVE'}]}));
    const {layout}=await h.rpc.previewImportDraft(h.draftId,h.revision,'clean');
    assert.equal(layout.issues.filter(x=>/红线偏上|段落设为清除/.test(x)).length,expected);
  }
});
test('去掉旧目录后版面有变化时，说明是内容上移引起的',async t=>{
  const mark=type=>'<w:r><w:fldChar w:fldCharType="'+type+'"/></w:r>';
  const contents='<w:p>'+mark('begin')+'<w:r><w:instrText> TOC </w:instrText></w:r>'+mark('separate')+run('旧标题 3')+mark('end')+'</w:p>';
  const h=await imported(t,roles(who=>({line:who?80:93})),fixture(contents+p('{{标题}}')+p('{{正文}}')));
  const {layout}=await h.rpc.previewImportDraft(h.draftId,h.revision,'clean');
  assert.equal(layout.issues.filter(x=>/红线偏上|段落设为清除/.test(x)).length,2);
});
test('a failed master measurement is retried on the next preview',async t=>{
  const kit=roles((who,time)=>{if(who && time===1) throw Error('busy');return {line:93,number:'右侧'};});
  const h=await imported(t,kit);
  assert.equal((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout.status,'unchecked');
  assert.equal((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout.status,'ok');
});
test('missing, failing or slow engines leave the result unchecked instead of passed',async t=>{
  const never=()=>new Promise((_,reject)=>setTimeout(()=>reject(Error('late')),60).unref());
  for(const officeKit of [undefined,{},{renderImages:()=>{throw Error('x');}},{renderImages:async()=>({images:[]})},
    {renderImages:async()=>({images:[{png:Buffer.from('bad')}]})},{renderImages:never}]){
    const h=await imported(t,officeKit,undefined,{layoutRetryMs:1});
    assert.deepEqual((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout,{status:'unchecked',issues:[],checked:[]});
  }
  const stuck=createLayoutChecker({get:()=>({renderImages:(_request,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))})},{layoutTimeoutMs:20});
  assert.equal(await stuck.measure(lined()),null);
});
test('an occasional missing footer is measured again before it is reported, a lasting one is reported',async t=>{
  // 引擎偶尔漏画页脚：第几次漏画都不该误报，一直没有才报。
  const footless=(...misses)=>roles((who,time)=>({line:93,number:misses.includes(who+'-'+time)?undefined:'右侧'}));
  for(const [misses,status,counts] of [[['0-1'],'ok',[3,1]],[['0-2'],'ok',[3,1]],[['1-1'],'ok',[2,3]],[['1-1','1-2'],'review',[2,2]]]){
    const kit=footless(...misses),h=await imported(t,kit);
    assert.equal((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout.status,status,misses.join());
    assert.deepEqual([...kit.counts.values()],counts,misses.join());
  }
  // 示例稿和成品任何一边漏画都会重新确认。
  for(const miss of ['0-1','1-1']){
    const h=await generated(t,footless(miss),lined());
    assert.equal((await h.write()).audit.layout.status,'ok');
  }
});
test('single-page documents retry without the second page',async()=>{
  const asked=[];
  const checker=createLayoutChecker({get:()=>({async renderImages({pages}){
    asked.push(pages);
    if(pages.length>1) throw Object.assign(Error('no page 2'),{code:'invalid-request'});
    return {images:[{png:page({line:93})}]};
  }})});
  assert.equal((await checker.measure(lined())).length,1);
  assert.deepEqual(asked,[[1,2],[1]]);
  await checker.measure(lined());
  assert.deepEqual(asked,[[1,2],[1],[1]]);
});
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
test('generated documents are compared with the template and reuse its measurement',async t=>{
  const kit=engine(),h=await generated(t,kit,lined());
  for(const count of [2,3]){
    const {status,audit}=await h.write();
    assert.equal(status,'GENERATED');
    assert.deepEqual(audit.layout,{status:'ok',issues:[],checked:['第 1 页红线','第 1 页页码']});
    assert.equal(kit.seen.length,count);
  }
});
test('templates damaged by earlier versions still generate but always ask for a re-import',async t=>{
  // 0.1.6 及更早版本会把位置清空，直接按那时的产物构造。
  const damaged=lined('<wp:posOffset/>','<wp:align/>');
  for(const kit of [engine(),undefined]){
    const h=await generated(t,kit,damaged);
    const {status,audit}=await h.write();
    assert.equal(status,'GENERATED');
    assert.deepEqual(audit.layout,{status:'review',issues:[DAMAGED],checked:[]});
  }
});
test('refill puts every original paragraph back unchanged, in its own place',()=>{
  const c=compile(lined());
  assert.match(xml(refill(c,c.parsed.blocks)),/示政〔2023〕17号.*关于历史事项的通知.*各旧单位：.*旧正文第一段。.*旧正文第二段。/);
  assert.equal(packageGraphics(refill(c,c.parsed.blocks)).length,1);
  // 像列表、像标题的普通文字和空段落都不重新解释；同名字段按出现顺序各填各的。
  const cell=(...items)=>'<w:tc>'+items.join('')+'</w:tc>',lines=['一、甲','- 申请人补充材料。','','（二）乙'];
  const source=fixture(head+tail+lines.map(t=>p(t)).join('')+'<w:p><w:pPr><w:sectPr/></w:pPr></w:p>'+p('末段。')+'<w:tbl><w:tr>'+
    cell(p('姓名'))+cell(p('{{姓名}}'))+cell(p('{{姓名}}'))+'</w:tr></w:tbl>');
  const parsed=parseDocx(source);
  for(const b of parsed.blocks) if(b.disposition==='REVIEW') b.disposition='REMOVE';
  const names=parsed.blocks.filter(b=>b.slots.some(s=>s.label==='姓名'));
  assert.equal(names.length,2);
  names.forEach((b,i)=>{b.text='甲乙'[i]+'某';b.slots=b.slots.map(s=>({...s,start:0,end:2}));b.node.children=[el('w:r',{},[el('w:t',{},[txt(b.text)])])];});
  const text=xml(refill(compileTemplate(parsed),parsed.blocks));
  assert.match(text,/一、甲<.*- 申请人补充材料。<.*（二）乙<.*末段。<.*甲某<.*乙某</);
  assert.equal((text.match(/<w:sectPr/g)||[]).length,(xml(source).match(/<w:sectPr/g)||[]).length);
  assert.equal((text.match(/<w:p[ >]/g)||[]).length,(xml(source).match(/<w:p[ >]/g)||[]).length);
  const tagged=compile(fixture(p('{{标题}}')+p('{{正文}}')));
  assert.doesNotMatch(xml(refill(tagged,[])),/⟦/);
  assert.match(xml(sampleDocument(c)),/示例正文第一段/);
});

const O='xmlns:o="urn:schemas-microsoft-com:office:office"',LINE='<v:line id="红线王五" style="position:absolute" from="0,0" to="453pt,0"/>';
const pict=body=>'<w:r><w:pict>'+body+'</w:pict></w:r>';
const all=bytes=>[...readZip(bytes)].filter(([k])=>!/media/.test(k)).map(([,v])=>v.toString()).join('');
const everywhere=c=>[c.cleanDocx,previewDocument(c),renderDocument({...c,fields,bodyMarkdown:'新正文。'}).docx];
test('signatures, freehand drawings, names and packed data in the first body paragraph never reach the master',()=>{
  const first=x=>fixture(head+tail+'<w:p>'+run('旧正文第一段。')+x+'</w:p>'+p('旧正文第二段。'));
  const secrets=/张三|王五|13800001111|z@example|UEsDB|signatureline|polyline|contentPart/;
  const signing='<v:shape id="王五13800001111" type="#_x0000_t75"><o:signatureline '+O+' o:suggestedsigner="张三" o:suggestedsigneremail="z@example.org"/></v:shape>';
  const packed='<v:line id="王五" '+O+' o:spid="_x0000_s1" o:gfxdata="UEsDBAAA张三" alt="王五" title="张三" from="0,0" to="1pt,0"/>';
  for(const [drawing,kept,note] of [[pict(signing),0],[pict('<v:polyline id="a" points="0,0,1,1"/>'),0,/非线条图形/],[pict(packed),1],
    [pict(LINE)+pict(signing),1],['<w:r><w:drawing '+wp+'><wp:inline><w14:contentPart xmlns:w14="urn:x" r:id="z" xmlns:r="urn:r"/></wp:inline></w:drawing></w:r>',0]]){
    const c=compile(first(drawing));
    for(const bytes of everywhere(c)){
      assert.doesNotMatch(all(bytes),secrets);
      assert.equal(packageGraphics(bytes).length,kept);
    }
    assert.equal(c.notes.length,note?1:0);
    if(note) assert.match(c.notes[0],note);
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
test('the sample is measured without content control shells, wording untouched',()=>{
  const shell=body=>'<w:sdt><w:sdtPr><w:alias w:val="外壳"/></w:sdtPr><w:sdtContent>'+body+'</w:sdtContent></w:sdt>';
  const source=fixture(shell(p('甲')+shell(p('乙')))+'<w:p>'+shell(run('丙'))+run('丁')+'</w:p>'),text=xml(withoutControls(source));
  assert.doesNotMatch(text,/w:sdt|外壳/);
  assert.match(text,/甲<.*乙<.*丙<.*丁</);
  assert.deepEqual([...readZip(withoutControls(source)).keys()],[...readZip(source).keys()]);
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
test('graphics in later body paragraphs are announced because their place cannot follow new text',()=>{
  const c=compile(fixture(head+tail+p('第一段。')+'<w:p>'+run('第二段。')+pict(LINE)+'</w:p>'+p('第三段。')));
  assert.match(c.notes[0],/正文中间有 1 处图形/);
  assert.equal(packageGraphics(c.cleanDocx).length,1);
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
    for(const bytes of [...everywhere(compile(source)),withoutControls(source)]) assert.equal(packageGraphics(bytes).length,1,shell);
  }
  for(const drawing of [bare(),own]){
    const c=compile(fixture(head+tail+'<w:p '+wp.split(' ')[0]+'>'+run('旧正文。')+drawing+'</w:p>'));
    for(const bytes of everywhere(c)) assert.equal(packageGraphics(bytes).length,1);
  }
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
test('an engine that ignores cancellation cannot hold up preview, cancellation or generation',async t=>{
  const stuck={renderImages:()=>new Promise(()=>{})};
  const h=await imported(t,stuck,undefined,{layoutTimeoutMs:20,layoutRetryMs:1});
  const started=Date.now();
  assert.equal((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout.status,'unchecked');
  assert.ok(Date.now()-started<1500);
  assert.equal((await h.rpc.cancelImportDraft(h.draftId)).status,'CANCELLED');
  // 超时之后才交回的图片也不采用。
  const late=createLayoutChecker({get:()=>({renderImages:()=>new Promise(r=>setTimeout(()=>r({images:[{png:page({line:93})}]}),40))})},{layoutTimeoutMs:5});
  assert.equal(await late.measure(lined()),null);
  const g=await generated(t,stuck,lined(),{layoutTimeoutMs:20});
  assert.equal((await g.write()).audit.layout.status,'unchecked');
});
test('changing only the body style measures the new master again',async t=>{
  const styled=fixture(head+'<w:p>'+run('示政〔2023〕17号')+lineRun(offset(375920))+'</w:p>'+tail+p('一、旧标题')+p('旧正文。','<w:pPr><w:spacing w:before="1440"/></w:pPr>'));
  const kit=engine(),h=await imported(t,kit,styled);
  await h.rpc.previewImportDraft(h.draftId,h.revision,'clean');
  const before=kit.seen.length;
  const {blocks}=await h.rpc.getImportDraft(h.draftId,1,100);
  const {draftRevision}=await h.rpc.updateImportDraft(h.draftId,h.revision,{blocks:[{id:blocks.at(-1).id,disposition:'REMOVE'}]});
  await h.rpc.previewImportDraft(h.draftId,draftRevision,'clean');
  assert.equal(kit.seen.length,before+1);
});
test('one failed sample measurement is tried again, a cancelled one is not',async t=>{
  let calls=0;
  const kit=engine(),real=kit.renderImages;
  kit.renderImages=async(...args)=>{if(++calls===1) throw Error('starting');return real(...args);};
  const h=await imported(t,kit,undefined,{layoutRetryMs:1});
  assert.equal((await h.rpc.previewImportDraft(h.draftId,h.revision,'clean')).layout.status,'ok');
  let count=0;
  const stop=new AbortController(),checker=createLayoutChecker({get:()=>({renderImages:async()=>{count++;throw Error('x');}})},{layoutRetryMs:20});
  const pending=checker.measure(lined(),stop.signal,{sure:true});
  setTimeout(()=>stop.abort(),5);
  assert.equal(await pending,null);
  assert.equal(count,1);
});
test('the engine is always looked up optionally and stays out of the hard dependencies',()=>{
  assert.match(readFileSync('lib/layout.js','utf8'),/ctx\.get\('officeKit'\)/);
  assert.doesNotMatch(readFileSync('index.js','utf8'),/inject = \[[^\]]*officeKit/);
});
