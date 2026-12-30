// 每一份都自己检查：依据只取自来样和用户的确认。故意弄坏母版，每一种都要报出来；好的一条都不能报。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,p,run} from './fixtures.js';
import {paintPage,pagesOf} from './draw.js';
import {sha256} from './lib/common.js';
import {MAIN} from './lib/blocks.js';
import {change} from './lib/edit.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {decodePng} from './lib/layout.js';
import {colorOf,colors,EDGE,lookAt,paintSample,paintTemplate} from './lib/paint.js';
import {checkTemplate,judge,nameNotes,paintProduct,placeSample} from './lib/verify.js';
import {unsaid} from './lib/ledger.js';
import {all,parseXml,textOf} from './lib/xml.js';
import {readZip,writeZip} from './lib/zip.js';

const jc=v=>'<w:pPr><w:jc w:val="'+v+'"/></w:pPr>',center=jc('center'),right=jc('right'),indent='<w:pPr><w:ind w:firstLine="640"/></w:pPr>';
const edged=sides=>'<w:pPr><w:pBdr>'+sides.map(s=>'<w:'+s+' w:val="single" w:sz="8"/>').join('')+'</w:pBdr></w:pPr>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实，并按时报送情况。',more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效，形成长效机制。';
const footer={'word/footer1.xml':'<w:ftr '+ns+'><w:p>'+jc('right')+'<w:fldSimple w:instr=" PAGE ">'+run('1')+'</w:fldSimple></w:p></w:ftr>'};
const usual=[p('示政字〔2023〕12号',center),p('关于开展示例工作的通知',center),p('各示例单位：'),p(long,indent),p(more,indent),p(more,indent),p('示例市教育局',right),p('2023年11月8日',right)];
const stamp=[p('抄送：示例市民政局，示例市财政局。',edged(['top','bottom'])),p('示例市教育局办公室　　2023年11月8日印发',edged(['bottom']))];
const make=(rows,extra=footer)=>{const parsed=parseDocx(fixture(rows.join(''),extra));for(const b of parsed.blocks) if(b.disposition==='REVIEW') b.disposition='REMOVE';return {parsed,compiled:compileTemplate(parsed)};};
/** 改母版里的字，哈希跟着改，和编译时就写成这样一样。 */
const tamper=({cleanDocx,...rest},alter,part=MAIN)=>{
  const files=readZip(cleanDocx),before=files.get(part).toString(),after=alter(before);
  assert.notEqual(after,before,'没有改到');files.set(part,after);
  const bytes=writeZip(files);return {...rest,cleanDocx:bytes,cleanHash:sha256(bytes)};
};
const lookOf=(docx,pages=pagesOf(docx))=>({count:pages.length,pages:pages.map((boxes,i)=>({page:i+1,...lookAt(decodePng(paintPage(boxes)))}))});
/** 和保存前的检查同一条路：结构查一遍，两份试写稿画出来再看一遍。 */
function examine(parsed,compiled,alter=x=>x){
  const {stops,notes,papers}=checkTemplate(parsed,compiled),{docx,order}=paintSample(parsed),sample=placeSample(lookOf(docx),order,parsed.blocks);
  const seen=Object.values(papers).flatMap(paper=>judge({...paper,look:lookOf(null,alter(pagesOf(paper.docx),paper.ids))},sample));
  return {stops:stops.map(x=>x.text),notes:[...new Set([...notes,...seen].map(x=>x.text))],items:[...notes,...seen].map(x=>x.item)};
}
const emptied=name=>'来样的'+name+'有内容，模板里是空的，需要时请在成品里补上';
const clean={stops:[],notes:[]},result=({stops,notes})=>({stops,notes}),paragraph=text=>new RegExp('<w:p>(?:(?!</w:p>).)*'+text+'(?:(?!</w:p>).)*</w:p>');

test('good templates raise nothing, with or without an imprint, short or long',()=>{
  for(const rows of [usual,[...usual,...stamp],usual.slice(1),[p('示例市教育局文件',center),...usual]]){ const {parsed,compiled}=make(rows); assert.deepEqual(result(examine(parsed,compiled)),clean); }
});
test('a kept line, a column name or a field that went missing stops the save and names what is gone',()=>{
  const form=[...usual.slice(0,6),p('联系人：张三',indent),...usual.slice(6)],{parsed,compiled}=make(form),named=parsed.blocks.find(b=>b.text.startsWith('联系人'));
  assert.equal(named.disposition,'FIELD');
  // 整行还在，只是栏目名丢了。
  assert.match(examine(parsed,tamper(compiled,x=>x.replace('联系人：',''))).stops[0],/^栏目名「联系人：」没有放进模板/);
  const headed=make([p('示例市教育局文件','<w:pPr><w:jc w:val="center"/></w:pPr>'),...usual]),head=headed.parsed.blocks[0]; assert.equal(head.disposition,'KEEP');
  assert.match(examine(headed.parsed,tamper(headed.compiled,x=>x.replace(paragraph('示例市教育局文件'),''))).stops[0],/^要固定保留的文字「示例市教育局文件」/);
  // 编译时把一个字段整个弄丢了，清单里也没有它。
  const lost=tamper(compiled,x=>x.replace(paragraph('⟦GWT:signer⟧'),''));
  lost.manifest={...lost.manifest,fields:lost.manifest.fields.filter(f=>f.key!=='signer')}; lost.bindings={anchors:lost.bindings.anchors.filter(a=>a.key!=='signer')};
  const {stops,items}=checkTemplate(parsed,lost); assert.match(stops[0].text,/^「落款机关」的填写位置没有放进模板/); assert.equal(stops[0].item,'signer'); assert.equal(items,undefined);
});
test('old wording left in the template, or in what is uploaded beside it, stops the save',()=>{
  const {parsed,compiled}=make(usual);
  assert.match(examine(parsed,tamper(compiled,x=>x.replace(paragraph('⟦GWT:BODY_FLOW⟧'),m=>m+'<w:p><w:r><w:t>坚持问题导向，明确责任分工</w:t></w:r></w:p>'))).stops[0],/^来样的旧文字「坚持问题导向，明确责任分工」还留在模板里/);
  // 来样里没有、用户也没同意过的字，说不清是从哪来的，一样不能存。
  assert.deepEqual(examine(parsed,tamper(compiled,x=>x.replace(paragraph('⟦GWT:BODY_FLOW⟧'),m=>m+'<w:p><w:r><w:t>另行说明</w:t></w:r></w:p>'))).stops.map(t=>/说不清来历的内容（没有经过确认的文字）/.test(t)),[true]);
  assert.match(checkTemplate(parsed,{...compiled,prototypes:compiled.prototypes.replace('<w:p>','<w:p w:note=\\"2023年11月8日\\">')}).stops[0].text,/还带着来样的「2023年11月8日」/);
});
test('wording that both stays and was cleared elsewhere never blocks the save',()=>{
  // 表格里原样保留的「签 字」，和清掉的「课题负责人（签字）」里是同样两个字。
  const {parsed}=make([...usual,p('签 字')]),kept=parsed.blocks.find(b=>b.text==='签 字');
  for(const readOnly of [false,true]){
    Object.assign(kept,{disposition:'KEEP',role:'label',slots:[],readOnly});
    const cleared={...kept,id:'gone',text:'课题负责人（签字）：',disposition:'REMOVE',readOnly:false};
    assert.deepEqual(checkTemplate({...parsed,blocks:[...parsed.blocks,cleared]},compileTemplate(parsed)).stops,[],String(readOnly));
  }
});
const marked=name=>'{{'+name+'}}',words=x=>'<w:t xml:space="preserve">'+x+'</w:t>',one=(inner,props='')=>'<w:p>'+props+'<w:r>'+inner+'</w:r></w:p>',table=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc>'+p(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
test('ordinary ways of typing a line never block the save',()=>{
  const inside=x=>[...usual.slice(0,5),x,...usual.slice(5)],names='姓名 部门 单位 申请人 事由 金额 地址 编号 备注 项目名称 职务 性别'.split(' ');
  const cases={
    '栏目名、制表符、内容一口气打完':inside(one(words('联系人：')+'<w:tab/>'+words('张三'))),
    '栏目名后面换行':inside(one(words('联系人：')+'<w:br/>'+words('张三'))),
    '两个标记隔着制表符':inside(one(words(marked('联系人'))+'<w:tab/>'+words(marked('联系电话')))),
    '落款和日期同一段':[...usual.slice(0,6),one(words('示例市教育局')+'<w:br/>'+words('2023年11月8日'),right)],
    '发文稿纸上空着的栏目':[p('示例市教育局发文稿纸',center),table(['拟稿人：','核稿：'],['标题：','主送：'],['密级：','份数：'])],
    // 字段最多 12 个，加上正文和三处固定文字，颜色刚好够用。
    '十二栏的表格':[p('示例市教育局出差登记表',center),table(...names.map(n=>[n,'旧内容']))],
    '十二个标记':[p(marked('标题'),center),p(marked('正文')),...names.slice(1).map(n=>p(n+'：'+marked(n)))]
  };
  for(const [name,rows] of Object.entries(cases)){ const {parsed,compiled}=make(rows); assert.deepEqual(checkTemplate(parsed,compiled).stops,[],name); }
  assert.equal(make(cases['十二栏的表格']).compiled.manifest.fields.length,12);
});
test('headers that the sample itself never shows are not missed, headers it shows are',()=>{
  const header='<w:hdr '+ns+'>'+p('示例市教育局文件')+'</w:hdr>',rel='<Relationship Id="h2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>';
  const build=(type,extra='')=>{
    const files=readZip(fixture(usual.join(''),{'word/header2.xml':header},rel)),xml=files.get(MAIN).toString().replace(/<w:headerReference[^>]*\/>/,'').replace('<w:sectPr>','<w:sectPr><w:headerReference w:type="'+type+'" r:id="h2"/>'+extra);
    files.set(MAIN,Buffer.from(xml));
    const parsed=parseDocx(writeZip(files)),band=parsed.blocks.find(b=>b.part==='word/header2.xml');
    Object.assign(band,{disposition:'KEEP',slots:[]});
    return {parsed,compiled:compileTemplate(parsed)};
  };
  for(const [type,extra] of [['first'],['even'],['first','<w:titlePg/>']]){ const {parsed,compiled}=build(type,extra); assert.deepEqual(checkTemplate(parsed,compiled).stops,[],type+(extra || '')); }
  const {parsed,compiled}=build('first','<w:titlePg/>'),part=[...readZip(compiled.cleanDocx).keys()].find(k=>/^word\/header/.test(k));
  assert.match(checkTemplate(parsed,tamper(compiled,x=>x.replace('示例市教育局文件',''),part)).stops[0].text,/^要固定保留的文字「示例市教育局文件」/);
});
test('a template that cannot even be written with is reported, not passed over in silence',()=>{
  const {parsed,compiled}=make(usual),{stops,notes,papers}=checkTemplate(parsed,tamper(compiled,x=>x.replace(paragraph('⟦GWT:signer⟧'),'')));
  assert.deepEqual([stops,papers],[[],{}]);
  assert.match(notes[0].text,/试写公文没有写成/);
});
test('losing the whole body area stops the save even when the manifest agrees that there is none',()=>{
  const {parsed,compiled}=make(usual),lost=tamper(compiled,x=>x.replace(paragraph('⟦GWT:BODY_FLOW⟧'),''));
  Object.assign(lost,{manifest:{...lost.manifest,flow:false,maxHeadingLevel:0},bindings:{anchors:lost.bindings.anchors.filter(a=>a.key!=='BODY_FLOW')},prototypes:'{}'});
  assert.match(checkTemplate(parsed,lost).stops[0].text,/^正文的填写位置没有放进模板/);
});
test('every place is looked for on its own: one of two alike gone, or moved to the other side of the text',()=>{
  const keep=(...rows)=>{const q=parseDocx(fixture(rows.join(''),footer));return change(q,q.blocks.flatMap(b=>/^示例市教育局文件|^示例市教育局办$|^示例专用章$/.test(b.text)?[{id:b.id,disposition:'KEEP'}]:b.disposition==='REVIEW'?[{id:b.id,disposition:'REMOVE'}]:[]));};
  const seal=p('示例专用章',right),fix=keep(p('示例专用章',center),...usual,seal),c=compileTemplate(fix),told=(q,t)=>checkTemplate(q,t).notes.map(n=>n.text),notes=t=>told(fix,t),stamp=paragraph('示例专用章');
  assert.deepEqual([checkTemplate(fix,c).stops,notes(c)],[[],[]]);
  // 两处都写着同样的字，少了一处，全篇还找得到，也要说。
  const last=x=>x.replace(new RegExp('('+stamp.source+')(?![\\s\\S]*'+stamp.source+')'),'');
  assert.deepEqual([checkTemplate(fix,tamper(c,last)).stops,notes(tamper(c,last))],[[],['「示例专用章」来样里有 2 处，模板里只有 1 处，需要时请在成品里补上']]);
  // 落款后面的一行跑到了标题上面。
  const one=keep(...usual,seal),moved=tamper(compileTemplate(one),x=>{const [row]=stamp.exec(x);return x.replace(row,'').replace('<w:body>','<w:body>'+row);});
  assert.ok(told(one,moved).includes('「示例专用章」来样写在正文后面，模板里到了正文前面'),told(one,moved).join());
  // 同一个文本框存着新旧两种画法，新的里面没了字，不能拿旧的那一份顶数。
  const box=t=>'<w:txbxContent>'+p(t)+'</w:txbxContent>',twice='<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>'+box('示例专用章')+'</w:drawing></mc:Choice><mc:Fallback><w:pict>'+box('示例专用章')+'</w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>',boxed=keep(twice,...usual),drawn=compileTemplate(boxed);
  assert.deepEqual([checkTemplate(boxed,drawn).stops,told(boxed,drawn)],[[],[]]);
  assert.match(checkTemplate(boxed,tamper(drawn,x=>x.replace('示例专用章',''))).stops[0]?.text,/「示例专用章」没有放进模板/);
  // 短的藏在长的里面，不能拿长的那一处顶数。
  const near=keep(p('示例市教育局办公大楼',center),p('示例市教育局办',center),...usual),both=change(near,near.blocks.filter(b=>b.text==='示例市教育局办公大楼').map(b=>({id:b.id,disposition:'KEEP'}))),whole=compileTemplate(both);
  assert.deepEqual(told(both,whole),[]);
  assert.ok(told(both,tamper(whole,x=>x.replace(paragraph('示例市教育局办<'),''))).includes('「示例市教育局办」没有放进模板，需要时请在成品里补上'));
});
test('a column name that went into the field with its value is pointed out',()=>{
  const {parsed,compiled}=make([...usual,p('示例附注一行')]),q=change(parsed,[{id:parsed.blocks.find(b=>b.text==='示例附注一行').id,disposition:'FIELD',label:'附注'}]),b=q.blocks.find(b=>b.text==='示例附注一行'),tell=text=>checkTemplate({...q,blocks:q.blocks.map(x=>x===b?{...x,text,slots:[{...x.slots[0],start:0,end:text.length}]}:x)},compileTemplate(q)).notes.map(n=>n.text);
  assert.deepEqual(tell('示例附注一行'),[]);
  assert.deepEqual(tell('联系人：王某'),['「附注」这一处连栏目名「联系人」也会一起换掉，写的时候要把它带上']);
});
test('two fields that traded places are pointed out',()=>{
  const {parsed,compiled}=make(usual),swap=x=>x.replace('⟦GWT:signer⟧','⟦一⟧').replace('⟦GWT:addressee⟧','⟦GWT:signer⟧').replace('⟦一⟧','⟦GWT:addressee⟧');
  const broken=tamper(compiled,swap); broken.bindings={anchors:compiled.bindings.anchors.map(a=>a)};
  const told=checkTemplate(parsed,broken).notes.map(n=>n.text);
  assert.ok(told.includes('「主送机关」来样写在正文前面，模板里到了正文后面')&&told.includes('「落款机关」来样写在正文后面，模板里到了正文前面'),told.join());
  // 都在正文后面的两样换了个儿，只说一样。
  const near=tamper(compiled,x=>x.replace('⟦GWT:signer⟧','⟦一⟧').replace('⟦GWT:date⟧','⟦GWT:signer⟧').replace('⟦一⟧','⟦GWT:date⟧')); near.bindings=compiled.bindings;
  assert.equal(checkTemplate(parsed,near).notes.filter(n=>/先后和来样不一样$/.test(n.text)).length,1);
  const pair=make([...usual.slice(0,6),p('联系人：张三',indent),p('联系电话：0571-12345678',indent),...usual.slice(6)]),[a,b]=pair.compiled.manifest.fields.filter(f=>/联系/.test(f.label)).map(f=>'⟦GWT:'+f.key+'⟧');
  assert.ok(checkTemplate(pair.parsed,tamper(pair.compiled,x=>x.replace(a,'⟦一⟧').replace(b,a).replace('⟦一⟧',b))).notes.some(n=>/没有接在「/.test(n.text)));
});
test('a stray line, an empty box or table, and an extra page are all reported',()=>{
  const {parsed,compiled}=make([...usual,...stamp]),line='<w:p>'+edged(['top'])+'</w:p>',gap='<w:p/>'.repeat(4),after=extra=>x=>x.replace('<w:sectPr',extra+'<w:sectPr');
  assert.deepEqual(result(examine(parsed,compiled)),clean);
  assert.ok(examine(parsed,tamper(compiled,after(gap+line))).notes.some(t=>/剩下一条线|有一条线，旁边没有字/.test(t)));
  // 线夹在正文中间，旁边都有字，但来样里没有。
  assert.ok(examine(parsed,compiled,(pages,ids)=>pages.map((b,i)=>i?b:[...b,[28,84,182,84.4,[20,20,20]]])).notes.includes('正文里多出一条线'));
  const box='<w:p><w:r><w:pict><v:shape type="#_x0000_t202" style="position:absolute"><v:textbox><w:txbxContent><w:p/></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
  assert.ok(examine(parsed,tamper(compiled,after(box))).notes.includes('写出来的公文里会剩下一个空的文本框'));
  const shell='<w:tbl><w:tblPr/>'+('<w:tr>'+'<w:tc><w:p/></w:tc>'.repeat(3)+'</w:tr>').repeat(2)+'</w:tbl><w:p/>';
  assert.ok(examine(parsed,tamper(compiled,after(shell))).notes.includes('写出来的公文里会剩下一个空表格'));
  assert.ok(examine(parsed,tamper(compiled,x=>x.replace(paragraph('⟦GWT:cc⟧'),m=>'<w:p><w:r><w:br w:type="page"/></w:r></w:p>'.repeat(2)+m))).notes.some(t=>/^第 \d 页是空白的$/.test(t)));
});
test('pictures in the header or footer are mentioned until one of them is ticked',()=>{
  const headed=make(usual,{...footer,'word/header1.xml':'<w:hdr '+ns+'><w:p/></w:hdr>'}),part={header:'word/header1.xml',footer:'word/footer1.xml',body:MAIN};
  const told=(...images)=>checkTemplate({...headed.parsed,images:images.map(([placement,more],i)=>({id:'img'+i,part:part[placement],placement,supported:true,keep:false,...more}))},headed.compiled).notes.map(n=>[n.place,n.text]);
  const say=place=>[place,'来样的'+place+'里有图，没有留进模板。每份公文都要有的（比如单位标志），请在「固定图片」里勾选'];
  assert.deepEqual(told(['header'],['header']),[say('页眉')]);
  assert.deepEqual(told(['header'],['footer']),[say('页眉'),say('页脚')]);
  // 勾过一张，就是知道在哪里勾。正文里的图、勾不了的图、印不出来的页眉里的图不说。
  assert.deepEqual(told(['header',{keep:true}],['header'],['footer']),[]);
  assert.deepEqual(told(['body'],['header',{supported:false}],['header',{part:'word/header9.xml'}]),[]);
  assert.deepEqual(told(['body',{keep:true}],['header']),[say('页眉')]);
});
test('a header left empty is described by what it held: words, pictures or both',()=>{
  const hdr=text=>({...footer,'word/header1.xml':'<w:hdr '+ns+'>'+p(text)+'</w:hdr>'}),picture={id:'i',part:'word/header1.xml',placement:'header',supported:true,keep:false};
  const ends=(text,...images)=>{const {parsed}=make(usual,hdr(text)),blocks=parsed.blocks.map(b=>b.part.includes('header')&&b.text.trim()?{...b,disposition:'REMOVE',slots:[]}:b),q={...parsed,blocks};return checkTemplate({...q,images},compileTemplate(q)).papers.full.ends;};
  assert.deepEqual(ends('2023年读者服务月'),{页眉:{words:true,pictures:false},页脚:{words:false,pictures:false}});
  assert.deepEqual(ends('',picture).页眉,{words:false,pictures:true});
  assert.deepEqual(ends('',{...picture,keep:true}).页眉,{words:false,pictures:false});
  const headed=[['e',24,38,90],...letter],say=held=>compare([headed],[letter],{ends:{页眉:held}})[0],fix='每份都一样的字，可以在「逐段查看和修改」里改成固定保留，改不了的请在成品里补上';
  assert.equal(say({words:true}),'来样的页眉有字，模板里是空的。'+fix);
  assert.equal(say({pictures:true}),'来样的页眉里有图，没有留进模板。每份公文都要有的（比如单位标志），请在「固定图片」里勾选');
  assert.equal(say({words:true,pictures:true}),'来样的页眉有字也有图，模板里是空的。'+fix+'；要留的图，请在「固定图片」里勾选');
});
test('what the compiler reports as dropped reaches the user in plain words',()=>{
  const {parsed,compiled}=make(usual),dropped=[{region:'imprint',kind:'line'},{region:'head',kind:'text',text:'内部资料'},{region:'other',kind:'table'},{region:'closing',kind:'label',text:'传真'},{region:'closing',kind:'label',text:'联系人'}];
  const told=(dropped,more)=>checkTemplate({...parsed,...more},{...compiled,dropped}).notes.map(n=>n.text),word=text=>({region:'head',kind:'text',text}),how='没有留进模板。请在「逐段查看和修改」里，把每份都一样的改成固定保留，每份不一样的（比如文号）改成字段';
  // 红头里的字合成一句，多了只点前三处；核对卡上一行行列过的不再说。
  assert.deepEqual(told([word('甲局'),word('乙局')]),['红头里的「甲局」「乙局」'+how]);
  assert.deepEqual(told(['甲局','乙局','丙局','丁局'].map(word)),['红头里的「甲局」「乙局」「丙局」等 4 处字'+how]);
  const cleared={id:'x',part:MAIN,box:'b',text:'示例市民政局',disposition:'REMOVE',role:'body',slots:[]},blocks=[cleared,...parsed.blocks];
  assert.deepEqual(unsaid({...parsed,blocks}).lines.map(x=>x.text),['示例市民政局']);
  assert.ok(!told([word('示例市民政局')],{blocks}).some(t=>/没有留进模板/.test(t)));
  // 整张红头是图片的：勾得了就说在哪里勾，勾不了的才说补上。正文里的图不算。
  const [head,flow]=[parsed.blocks[0],parsed.blocks.find(b=>b.disposition==='FLOW')],big=(block,supported)=>told([{region:'head',kind:'image'}],{images:[{id:'i',part:MAIN,placement:'body',blockId:block.id,supported,keep:false}]}),lead='标题上面有一张大图，没有留进模板。它要是红头，写出来的公文就没有红头了，',mend=lead+'这种格式的图片留不住，请在成品里补上';
  assert.deepEqual([big(head,true),big(head,false),big(flow,true)],[[lead+'请在「固定图片」里勾选'],[mend],[mend]]);
  // 和量出来的「红线少了」是同一处。
  assert.deepEqual(checkTemplate(parsed,{...compiled,dropped:[{region:'head',kind:'line'}]}).notes,[{place:'红线',text:'红头里有一条线没有放进模板，需要时请在成品里补上'}]);
  assert.deepEqual(told(dropped),['落款的栏目名「传真」「联系人」没有放进模板。请在成品里补上','红头里的「内部资料」'+how,'版记里有一条线没有放进模板，需要时请在成品里补上','来样里有一个表格没有放进模板，需要时请在成品里补上']);
});
test('a lost column name is told once, and fixing it is only advised when the fix can be saved',()=>{
  const well='服务机构法定代表人）：',odd='院系领导/部级单位负责人签字：',tell=q=>checkTemplate(q,compileTemplate(q)).notes.map(n=>n.text),keep=(q,text)=>change(q,q.blocks.filter(b=>b.text===text).map(b=>({id:b.id,disposition:'KEEP'})));
  const lost=(...rows)=>make([...usual,...rows.map(t=>p(t))]).parsed,go=who=>'请在「逐段查看和修改」里把'+who+'所在的段落改成固定保留，';
  // 改得成的说去改，照着改完就不再提。
  const one=lost(well); assert.deepEqual(tell(one),['落款的栏目名「服务机构法定代表人」没有放进模板。'+go('它')+'或者在成品里补上']);
  assert.deepEqual(tell(keep(one,well)),[]);
  // 改了也存不了的，只说补上。
  const other=lost(odd); assert.throws(()=>compileTemplate(keep(other,odd)),{code:'RESIDUE'});
  assert.deepEqual(tell(other),['落款的栏目名「院系领导/部级单位负责人签字」没有放进模板。请在成品里补上']);
  // 两种都有，也只有一句，写明哪个改得成。
  assert.deepEqual(tell(lost(well,odd)),['落款的栏目名「服务机构法定代表人」「院系领导/部级单位负责人签字」没有放进模板。'+go('「服务机构法定代表人」')+'其余的在成品里补上']);
  // 单独改都存得了，一起改就没有要填的地方了：只叫人改一个。
  const bare=parseDocx(fixture(p(well)+p('审查人员签名：'))),slot=(b,key)=>({...b,disposition:'FIELD',role:'aux',slots:[{key,label:'内容'+key,required:false,policy:'user_only',kind:'text',start:0,end:b.text.length}]});
  const pair={...bare,blocks:bare.blocks.map((b,i)=>slot(b,'field_'+i))};
  for(const b of pair.blocks) assert.ok(compileTemplate(keep(pair,b.text)));
  assert.throws(()=>compileTemplate(pair.blocks.reduce((q,b)=>keep(q,b.text),pair)));
  assert.match(tell(pair)[0],/把「服务机构法定代表人」所在的段落改成固定保留，其余的在成品里补上$/);
  // 不在同一块的也合成一句，同名的只算一个，最多点三个。
  const {parsed,compiled}=make(usual),many=['甲栏','乙栏','甲栏','丙栏','丁栏'].map((text,i)=>({region:i ? 'closing' : 'title',kind:'label',text}));
  assert.deepEqual(checkTemplate(parsed,{...compiled,dropped:many}).notes.map(n=>n.text),['来样的栏目名「甲栏」「乙栏」「丙栏」等 4 个没有放进模板。请在成品里补上']);
});
test('drafts are measured on the page: hidden text, moved items, lost lines, uncentred titles',()=>{
  const {parsed,compiled}=make([...usual,...stamp]),hue=(name,ids)=>[0,2,4].map(i=>parseInt(colors[ids.get(name)].slice(i,i+2),16)),is=(name,ids)=>box=>box[4]?.join()===hue(name,ids).join(),black=box=>box[4].join()==='20,20,20';
  const notes=alter=>examine(parsed,compiled,alter).notes,each=change=>(pages,ids)=>pages.map(boxes=>change(boxes,ids));
  assert.deepEqual(notes(each(b=>b)),[]);
  assert.ok(notes(each((b,ids)=>b.filter(x=>!is('cc',ids)(x)))).includes('「抄送机关」填了以后看不见，可能被排到纸面外面去了'));
  assert.ok(notes(each((b,ids)=>b.map(x=>is('signer',ids)(x)?[x[0]-100,x[1],x[2]-100,x[3],x[4]]:x))).includes('「落款机关」不在来样的位置，来样是靠右的'));
  assert.ok(notes(each((b,ids)=>b.map(x=>is('title',ids)(x)?[x[0]-20,x[1],x[2]-20,x[3],x[4]]:x))).includes('「公文标题」不在来样的位置，来样是居中的'));
  assert.ok(notes(each(b=>{const at=b.findIndex(black);return at<0?b:b.filter((_,i)=>i!==at);})).some(t=>/^版记的线少了 1 条$/.test(t)));
  const flat=(b,ids)=>{const own=b.filter(is('BODY_FLOW',ids)),left=y=>Math.min(...own.filter(x=>x[1]===y).map(x=>x[0]))-28;return b.map(x=>own.includes(x)?[x[0]-left(x[1]),x[1],x[2]-left(x[1]),x[3],x[4]]:x);};
  assert.ok(notes(each(flat)).includes('正文每段开头没有空两格，来样是空的'));
  assert.ok(notes(each((b,ids)=>b.filter(x=>!is('edge',ids)(x)))).includes(emptied('页脚')));
  assert.ok(notes((pages,ids)=>[...pages,[[175,272,181,275,hue('edge',ids)]]]).some(t=>/页是空白的$/.test(t)));
});
test('dashes typed above the title stay as typed, so they are neither lost words nor a line to count',()=>{
  const red='<w:rPr><w:color w:val="FF0000"/><w:sz w:val="44"/></w:rPr>',center='<w:pPr><w:jc w:val="center"/></w:pPr>',word=(t,fmt)=>'<w:p>'+center+run(t,fmt)+'</w:p>',{parsed}=make([word('示例市教育局文件',red),word('—'.repeat(30),red),...usual]);
  parsed.blocks=parsed.blocks.map(b=>/^—/.test(b.text)?{...b,disposition:'REMOVE',slots:[]}:b);
  assert.deepEqual(unsaid(parsed).lines,[]);
  const {notes,papers:{full}}=checkTemplate(parsed,compileTemplate(parsed));
  assert.deepEqual(notes,[]); assert.match(readZip(full.docx).get(MAIN).toString(),/—{30}/);
  assert.deepEqual(checkTemplate(parsed,tamper(compileTemplate(parsed),x=>x.replace('—'.repeat(30),''))).notes,[{place:'红线',text:'标题上面打出来的一串横线没有放进模板，需要时请在成品里补上'}]);
  // 横线两边都量成又细又长的一行字，红线一条都没少。
  const {order}=paintSample(parsed),text=(color,top,high=5)=>({color,top,bottom:top+high,left:28,right:182}),at=words=>order.findIndex(id=>parsed.blocks.find(b=>b.id===id).text.startsWith(words)),page=texts=>({count:1,pages:[{page:1,width:210,height:297,texts,lines:[]}]});
  const sample=placeSample(page(order.map((_,i)=>text(i%12,40+i*10,i===at('——')?0.7:5))),order,parsed.blocks),made=page([...full.ids].filter(([name])=>typeof name==='string').map(([,color],i)=>text(color,60+i*10)));
  assert.deepEqual(judge({...full,look:made},sample).filter(n=>n.place==='红线'),[]);
});
test('red lines are compared with the title beside them, and the line at the foot of a letter belongs to the paper',()=>{
  const ids=new Map([['title',0],['BODY_FLOW',1],['edge',2]]),manifest={fields:[{key:'title',label:'标题'}]},text=(color,top)=>({color,top,bottom:top+5,left:40,right:170}),line=(top,red=true)=>({top,bottom:top+0.4,left:28,right:182,red,crossed:false});
  const look=(...pages)=>({count:pages.length,pages:pages.map(({texts,lines=[]},i)=>({page:i+1,width:210,height:297,texts,lines}))});
  const source=look({texts:[text(5,60),text(0,100),text(1,120)],lines:[line(80),line(268)]}),by=new Map([['title',[{page:1,...text(0,100)}]],['BODY_FLOW',[{page:1,...text(1,120)}]]]);
  const notes=(...pages)=>judge({look:look(...pages),ids,manifest,fields:{title:'关于示例的通知'},body:'正文'},{look:source,by,how:new Map()}).map(n=>n.text);
  const first=(title,red,...more)=>({texts:[text(0,title),text(1,title+20),text(1,250)],lines:[line(red),line(268),...more]}),second={texts:[text(1,40)]};
  // 红线上面清掉一行字，红线和标题一起往上走；只有红线动了才算偏。
  assert.deepEqual(notes(first(90,70)),[]);
  assert.deepEqual(notes(first(100,70)),['标题上面的红线偏上约 10 毫米']);
  // 打出来的一串横线，来样和成品里都是一行字，不和画的红线一起数。
  const dash={color:2,top:79.8,bottom:80.5,left:28,right:182},kept=lines=>judge({look:look({texts:[dash,text(0,100),text(1,120)],lines}),ids,manifest,fields:{title:'关于示例的通知'},body:'正文'},{look:look({texts:[text(5,60),dash,text(0,100),text(1,120)],lines:[line(268)]}),by,how:new Map()}).map(n=>[n.place,n.text]);
  assert.deepEqual(kept([line(268)]),[]);
  assert.deepEqual(kept([line(80),line(268)]),[['红线','标题上面的红线多了 1 条']]);
  // 正文写到第二页，第一页页底来样本来就有的线不是多出来的。
  assert.deepEqual(notes(first(100,80),second),[]);
  assert.deepEqual(notes(first(100,80,line(180,false)),{texts:[text(1,40)]}),['第 1 页有一条线，旁边没有字','正文里多出一条线']);
  // 页脚里的字压着页底那条线，来样也是这样。换了涂的颜色，线露出来的长短差一点，不能当成压在字上。
  const foot=(color,top=258)=>[{...text(color,top-3),left:165,right:184},{...line(top),right:color===2?168:165.3,crossed:color===2}],[mark,under]=foot(12),[now,over]=foot(2);
  source.pages[0].texts.push(mark);source.pages[0].lines.push(under);
  assert.deepEqual(notes({texts:[text(0,100),text(1,120),now],lines:[line(80),over]}),[]);
  assert.deepEqual(notes({texts:[text(0,100),text(1,120),now],lines:[line(80),foot(2,200)[1],under]}),['第 1 页有一条线，旁边没有字','第 1 页有一条线压在字上']);
  // 每一页都有的，合成一句说。
  const stray={texts:[text(1,40)],lines:[line(150,false)]};
  assert.ok(notes(first(100,80),stray,stray,stray).includes('第 2、3、4 页有一条线，旁边没有字'));
});
test('a line must sit between the same two rows, and the imprint must stay as low as in the sample',()=>{
  const {parsed,compiled}=make([...usual,...stamp]),{papers:{full}}=checkTemplate(parsed,compiled),{order}=paintSample(parsed),row=(color,top)=>({color,top,bottom:top+5,left:28,right:182}),line=top=>({top,bottom:top+0.4,left:28,right:182,red:false,crossed:false}),page=(texts,lines)=>({count:1,pages:[{page:1,width:210,height:297,texts,lines}]});
  const text=words=>order.findIndex(id=>parsed.blocks.find(b=>b.id===id).text.startsWith(words)),of=key=>full.ids.get(key),spot={title:40,BODY_FLOW:80,signer:120,date:130,cc:240,print_info:250};
  const sample=placeSample(page(order.map((_,i)=>row(i%12,i===text('抄送')?240:i===text('示例市教育局办公室')?250:i===text('示例市教育局')?120:i===text('2023年')?130:30+i*10)),[line(238),line(247),line(257)]),order,parsed.blocks);
  const notes=(lines,by=0)=>judge({...full,look:page(Object.entries(spot).map(([k,top])=>row(of(k),k==='cc'||k==='print_info'?top-by:top)),lines.map(line))},sample).map(n=>n.text).filter(t=>/线|页底/.test(t));
  assert.deepEqual(notes([238,247,257]),[]);
  // 还是三条，中间那条跑到了最下面。
  assert.deepEqual(notes([238,257,259]),['来样在「抄送机关」和「印发机关及日期」之间有一条线，稿子里没有画在那里']);
  // 两行分在两页，线跟着下面那一行，没有错。
  const [upper,lower]=[page([row(of('title'),40),row(of('BODY_FLOW'),80),row(of('signer'),120),row(of('date'),130),row(of('cc'),250)],[line(248)]).pages[0],{...page([row(of('print_info'),40)],[line(37),line(47)]).pages[0],page:2}];
  assert.ok(!judge({...full,look:{count:2,pages:[upper,lower]}},sample).some(n=>/没有画在那里/.test(n.text)));
  // 来样贴着页底，稿子高出一截。高不到两行半的看不出来。
  assert.deepEqual(notes([218,227,237],20),[]);
  assert.deepEqual(notes([208,217,227],30),['版记停在页面中间，来样的在页底']);
});
test('only lines the imprint lost are reported, never where a page break or the engine makes the counts differ',()=>{
  const ids=new Map([['title',0],['BODY_FLOW',1],['edge',2],['cc',3]]),manifest={fields:[{key:'title',label:'标题'},{key:'cc',label:'抄送机关'}]},text=(color,top)=>({color,top,bottom:top+5,left:40,right:170}),line=(top,red=false)=>({top,bottom:top+0.4,left:28,right:182,red,crossed:false});
  const page=(texts,lines,n=1)=>({page:n,width:210,height:297,texts,lines}),title=text(0,60),body=text(1,80),cc=text(3,250);
  const look={count:1,pages:[page([title,body,cc],[line(247),line(258)])]},run=(...pages)=>{
    const by=new Map([['title',[{page:1,...title}]],['BODY_FLOW',[{page:1,...body}]],['cc',pages.flatMap(p=>p.texts.filter(t=>t.color===3).map(t=>({page:p.page,...t})))]]);
    return judge({look,ids,manifest,fields:{title:'关于示例的通知',cc:'抄送：示例市财政局。'},body:true},{look:{count:pages.length,pages},by,foot:by.get('cc'),how:new Map()}).map(n=>n.text);
  };
  assert.deepEqual(run(page([title,body],[]),page([text(3,30)],[line(28),line(33),line(38)],2)),['版记的线少了 1 条']);
  // 来样的线留在了前一页，或者文件里写着、引擎没有画出来。
  assert.deepEqual(run(page([title,body],[line(262)]),page([text(3,30)],[line(38)],2)),[]);
  assert.deepEqual(run(page([title,body,cc],[])),[]);
  // 来样的版记自己跨了页，断开的地方引擎多画两条线。
  assert.deepEqual(run(page([title,body,cc],[line(247),line(258)]),page([text(3,30)],[line(28),line(38)],2)),[]);
  // 函的页底红线在来样里正好挨着版记。
  assert.deepEqual(run(page([title,body,cc],[line(247),line(258),line(262,true)])),[]);
});
// 一段一行，按先后写：'t' 标题、'a' 主送、'b' 正文、's' 落款机关、'p' 印发机关及日期、'e' 页眉页脚。每行是 [哪一样, 上边, 左边, 右边]。
const drawnPages=(edge,pages)=>({count:pages.length,pages:pages.map((rows,i)=>({page:i+1,width:210,height:297,lines:[],texts:rows.map(([name,top,left=28,right=182])=>({color:name==='e'?edge:'tabsp'.indexOf(name),top,bottom:top+5,left,right}))}))});
const parts=[['t','title','公文标题','关于示例的通知'],['a','addressee','主送机关','（某某单位）：'],['b'],['s','signer','落款机关','示例市教育局'],['p','print_info','印发机关及日期','示例市教育局办公室          2023年11月8日印发']];
function compare(before,after,{print=parts[4][3],width=210,signer={},line,pages,values={},ends,show=n=>n.text}={}){
  const blocks=parts.map(([id,key,label,text],i)=>({id,part:MAIN,text:i===4?print:text||long,disposition:key?'FIELD':'FLOW',slots:key?[{key,label,start:0,end:5}]:[],...(i===3?signer:{})})),look=drawnPages(EDGE,before);
  if(pages) look.pages=pages;
  for(const page of look.pages) page.width=width;
  if(line) look.pages[0].lines.push({top:line,bottom:line+0.4,left:28,right:182,red:false,crossed:false});
  const sample=placeSample(look,blocks.map(b=>b.id),blocks);
  const manifest={fields:parts.filter(x=>x[1]).map(([,key,label])=>({key,label}))},ids=new Map([['title',0],['addressee',1],['BODY_FLOW',2],['signer',3],['print_info',4],['edge',5]]);
  return judge({look:drawnPages(5,after),ids,manifest,fields:values,body:false,ends},sample).map(show);
}
const letter=[['t',60,60,150],['b',90,39],['b',100],['b',110],['s',150,120,170],['p',255],['e',272,170,182]],swap=(name,...row)=>letter.map(r=>r[0]===name?[name,...row]:r);
test('every item is compared with where it sat in the sample, whichever end the words grow from',()=>{
  assert.deepEqual(compare([letter],[letter]),[]);
  // 只是字数变了：左边、右边、中间有一样没动。
  for(const [left,right] of [[120,150],[90,170],[130,160]]) assert.deepEqual(compare([letter],[swap('s',150,left,right)]),[],left+'');
  assert.deepEqual(compare([letter],[swap('s',150,40,90)]),['「落款机关」不在来样的位置，来样是靠右的']);
  // 表格里的跟着格子走；来样空着等人填的，看不出是靠哪边；两个单位并排写一行，成品只写一个，也没法比。
  for(const signer of [{cell:{}},{text:'单位名称：      ',slots:[{key:'signer',label:'落款机关',start:5,end:11}]},{text:'示例市教育局        示例市财政局',slots:[{key:'signer',label:'落款机关',start:0,end:20}]}]) assert.deepEqual(compare([letter],[swap('s',150,40,90)],{signer}),[]);
  // 用一串半角空格推过去的，引擎画的空格宽窄说不准；空得少的、用全角空格的照比。
  const pushed=lead=>compare([letter],[swap('s',150,40,90)],{signer:{text:lead+'示例市教育局',slots:[{key:'signer',label:'落款机关',start:lead.length,end:lead.length+6}]}});
  assert.deepEqual(pushed(' '.repeat(30)),[]);
  for(const lead of ['    ','\u3000'.repeat(12)]) assert.equal(pushed(lead).length,1);
  assert.deepEqual(compare([letter],[swap('t',60,28,100)]),['「公文标题」不在来样的位置，来样是居中的']);
  // 来样的标题没摆在正中间，成品摆正了，不算毛病。写满一整行的看不出对齐。
  assert.deepEqual(compare([swap('t',60,40,110)],[letter]),[]);
  assert.deepEqual(compare([swap('s',150,100,155)],[swap('s',150,28,182)]),[]);
  // 折成两行的，头一行、末一行有一样对得上就行。
  assert.deepEqual(compare([swap('s',150,45,100)],[[...swap('s',150,45,182),['s',160,28,60]]]),[]);
  assert.deepEqual(compare([letter],[[...swap('s',150,28,182),['s',160,130,170]]]),[]);
  // 来样的主送用空格推到中间等人填，成品顶格写是对的。
  assert.deepEqual(compare([[...letter,['a',75,80,130]]],[[...letter,['a',75,28,99]]]),[]);
  assert.deepEqual(compare([[...letter,['a',75,80,130]]],[[...letter,['a',75,40,60]]]),['「主送机关」不在来样的位置，来样是居中的']);
  // 来样这一页是横放的，左右没法比。
  assert.deepEqual(compare([letter],[swap('s',150,40,90)],{width:297}),[]);
});
test('an item written in several paragraphs is compared with any of them, a title with its last',()=>{
  const run=(key,before,after)=>{
    // 最上面是标题，最下面垫一行写满的，量得出版心有多宽。
    const page=(color,rows)=>({count:1,pages:[{page:1,width:210,height:297,lines:[],texts:[[0,60,150],...rows,[color,28,182]].map(([color,left,right],i)=>({color,top:60+10*i,bottom:65+10*i,left,right}))}]});
    const field=key=>({disposition:'FIELD',slots:[{key,label:'这一项',start:0,end:4}]}),more={role:'title_continuation',disposition:'REMOVE',slots:[]};
    const blocks=[field('title'),...before.map(()=>key==='title'?more:field(key)),{disposition:'KEEP',slots:[]}].map((b,i)=>({id:'b'+i,part:MAIN,text:'示例文字',...b}));
    const sample=placeSample(page(blocks.length-1,before.map((x,i)=>[i+1,...x])),blocks.map(b=>b.id),blocks),look=page(2,after.map(x=>[1,...x]));
    // 标题的成品只有一段。
    if(key==='title') look.pages[0].texts.splice(0,2,{...look.pages[0].texts[1],color:0});
    return judge({look,ids:new Map([['title',0],['note',1],['tail',2],['edge',3]]),manifest:{fields:[{key,label:'这一项'}]},fields:{},body:false},sample).map(n=>n.text);
  };
  assert.deepEqual(run('note',[[28,100],[120,170]],[[28,60]]),[]);
  assert.deepEqual(run('note',[[28,100],[120,170]],[[70,85]]),['「这一项」不在来样的位置，来样是靠右的']);
  assert.deepEqual(run('title',[[28,100],[60,150]],[[28,100]]),['「这一项」不在来样的位置，来样是居中的']);
});
test('whether paragraphs start indented is judged by most of them, and one stray line does not hide it',()=>{
  // 每段两行，写的是头一行、第二行的左边。段落的颜色轮流用。
  const page=(color,paras)=>({count:1,pages:[{page:1,width:210,height:297,lines:[],texts:[{color:0,top:26,bottom:31,left:60,right:150},...paras.flatMap((lefts,i)=>lefts.map((left,k)=>({color:color(i),top:40+14*i+7*k,bottom:45+14*i+7*k,left,right:182})))]}]});
  const run=(before,after)=>{
    const title={id:'t',part:MAIN,text:'关于示例的通知',disposition:'FIELD',slots:[{key:'title',label:'公文标题',start:0,end:7}]},blocks=[title,...before.map((_,i)=>({id:'b'+i,part:MAIN,text:long,disposition:'FLOW',slots:[]}))],sample=placeSample(page(i=>i+1,before),blocks.map(b=>b.id),blocks);
    return judge({look:page(()=>1,after),ids:new Map([['title',0],['BODY_FLOW',1],['edge',5]]),manifest:{fields:[{key:'title',label:'公文标题'}]},fields:{},body:false},sample).map(n=>n.text);
  };
  const inset=[39,28],flat=[28,28],told=['正文每段开头没有空两格，来样是空的'];
  assert.deepEqual(run([inset,inset,flat],[flat,flat,flat]),told);
  assert.deepEqual(run([inset,flat,flat],[flat,flat,flat]),[]);
  assert.deepEqual(run([inset,inset,inset],[inset,inset,inset]),[]);
  // 稿子里有一行偏左，其余都一样齐，还是没有空两格。
  assert.deepEqual(run([inset,inset,inset],[[32,32],[32,32],[28,32],[32,32]]),told);
});
test('a signature centred over the date is in place, and the date answers for the pair',()=>{
  const run=(before,after)=>{
    const keys=['title','signer','date'],page=(edge,rows)=>({count:1,pages:[{page:1,width:210,height:297,lines:[],texts:[[60,150],...rows,[28,182]].map(([left,right],i)=>({color:i<3?i:edge,top:60+10*i,bottom:65+10*i,left,right}))}]});
    const blocks=[...keys,null].map((key,i)=>({id:'b'+i,part:MAIN,text:'示例文字',disposition:key?'FIELD':'KEEP',slots:key?[{key,label:key,start:0,end:4}]:[]})),sample=placeSample(page(3,before),blocks.map(b=>b.id),blocks);
    return judge({look:page(3,after),ids:new Map([...keys,'edge'].map((k,i)=>[k,i])),manifest:{fields:keys.map(key=>({key,label:key}))},fields:{},body:false},sample).map(n=>n.text);
  };
  // 来样的单位名长、往左伸出去，成品的短，摆在日期正上方。
  assert.deepEqual(run([[90,140],[130,166]],[[134,162],[130,166]]),[]);
  assert.deepEqual(run([[90,140],[130,166]],[[154,182],[130,166]]),['「signer」不在来样的位置，来样是靠右的']);
  // 两样一起挪走的，说日期。
  assert.deepEqual(run([[134,162],[130,166]],[[64,92],[60,96]]),['「date」不在来样的位置，来样是靠右的']);
});
test('a column behind an empty one is only compared in the draft where the one before it is filled in',()=>{
  // 前面一栏没填，成品拿全角空格垫出原来那么宽。引擎换了窄的字体，空格还是整字宽，后面的量出来偏右两厘米，在 Word 里没有偏。
  const keys=['title','unit','person'],page=(edge,rows)=>({count:1,pages:[{page:1,width:210,height:297,lines:[],texts:[[0,60,150],...rows,[edge,28,182]].map(([color,left,right],i)=>({color,top:60+10*i,bottom:65+10*i,left,right}))}]});
  const run=(gap,fields)=>{
    const line='示例市教育局'+gap+'签发人：王小明',blocks=[{id:'t',text:'示例标题',disposition:'FIELD',slots:[{key:'title',label:'title',start:0,end:4}]},{id:'b',text:line,disposition:'FIELD',slots:[{key:'unit',label:'unit',start:0,end:6},{key:'person',label:'person',start:line.length-3,end:line.length}]},{id:'k',text:'示例文字',disposition:'KEEP',slots:[]}].map(b=>({part:MAIN,...b}));
    const sample=placeSample(page(2,[[1,36,145]]),['t','b','k'],blocks);
    return judge({look:page(3,[[2,135,159]]),ids:new Map([...keys,'edge'].map((k,i)=>[k,i])),manifest:{fields:keys.map(key=>({key,label:key}))},fields,body:false},sample).map(n=>n.text);
  };
  const told=['「person」不在来样的位置，来样是靠左的'];
  for(const gap of ['      ','\u3000\u3000']) assert.deepEqual([run(gap,{unit:'',person:'张明'}),run(gap,{unit:' ',person:'张明'}),run(gap,{unit:'示例市财政局',person:'张明'}).filter(t=>t===told[0])],[[],[],told]);
  // 紧挨着写的，前面没填也不垫空格。
  assert.deepEqual(run(' ',{unit:'',person:'张明'}),told);
});
test('an imprint line written at both ends must keep both ends',()=>{
  assert.deepEqual(compare([letter],[swap('p',255,28,120)]),['「印发机关及日期」不在来样的位置，来样是写在两头的']);
  assert.deepEqual(compare([letter],[swap('p',255,28,120)],{print:'示例市教育局办公室印发'}),[]);
});
test('a blank that the sample never had is reported, on the page or before a page break',()=>{
  const down=(from,by)=>letter.map(([n,top,...x])=>[n,top>=from && top<250?top+by:top,...x]);
  assert.deepEqual(compare([letter],[down(60,40)]),['标题上面空出一大块']);
  assert.deepEqual(compare([letter],[[['t',60,40,170],['t',100,60,150],...down(90,20).slice(1)]]),['标题排成几行时，行与行隔得太开']);
  assert.deepEqual(compare([letter],[down(110,70)]),['有一页中间空出一大块']);
  // 来样正文和落款之间本来就空着这么多，或者空在前一页的末尾。
  assert.deepEqual(compare([down(150,60)],[down(150,60)]),[]);
  assert.deepEqual(compare([[...letter.slice(0,4)],[['s',30,120,170],['p',255]]],[down(150,60)]),[]);
  // 主送没填，来样里它占着的那块地方空出来，是应该的。
  const spaced=[['t',60,60,150],['a',92,28,90],['b',125,39],['b',135],['p',255]],unsaid=spaced.filter(r=>r[0]!=='a');
  assert.deepEqual(compare([spaced],[unsaid]),['有一页中间空出一大块']);
  assert.deepEqual(compare([spaced],[unsaid],{values:{addressee:''}}),[]);
  // 来样标题上面有一条线，成品没有；标题还在老地方，不算空出一块。
  const low=[[['t',100,60,150],['b',130,39],['b',140]],[['b',30],['s',150,120,170],['p',255]]];
  assert.deepEqual(compare(low,low,{line:95}),[]);
  // 一页上只剩几行字，前一页明明放得下。
  const last=letter.at(-1),split=[[...letter.slice(0,5),last],[letter[5],last]];
  assert.deepEqual(compare([letter],split),['版记单独占了一页，前一页还放得下']);
  assert.deepEqual(compare(split,split),[]);
  // 来样里标题和正文写在同一页，成品分成了两页。
  const text=[['b',30,39],['b',40],['b',50]],signed=['s',90,120,170],print=['p',255],told=(...x)=>compare(...x).filter(t=>/放得下/.test(t)),parted=[[letter[0]],[...text,signed,['p',150]]];
  assert.deepEqual(told([letter],parted),['有一页只有几行字，前一页还放得下']);
  // 来样在封面后面本来就另起一页写正文，或者那几页没有量，不知道。
  const cover=[[letter[0]],[...text,...Array.from({length:19},(_,i)=>['b',60+10*i])],[signed,print]],far=drawnPages(EDGE,cover).pages.map((p,i)=>i?{...p,page:p.page+3}:p);
  assert.deepEqual(told(cover,parted),[]);
  assert.deepEqual(told(cover,parted,{pages:far.filter((_,i)=>i!==1)}),[]);
  // 写完的成品没有来样可比，不知道是不是本来就该另起一页，只说版记。
  const alone=(...pages)=>judge({look:drawnPages(5,pages),ids:new Map([['title',0],['BODY_FLOW',2],['print_info',4],['edge',5]]),manifest:{fields:[{key:'print_info',label:'印发机关及日期'}]},fields:{},body:false}).map(n=>n.text);
  assert.deepEqual(alone([letter[0]],text,[...text,['b',255]]),[]);
  assert.deepEqual(alone([letter[0]],[print.with(1,30)],[...text,['b',255]]),['版记单独占了一页，前一页还放得下']);
});
test('first-line indents are missed only when the sample has them',()=>{
  const flat=letter.map(r=>r[0]==='b'?['b',r[1]]:r);
  assert.deepEqual(compare([letter],[flat]),['正文每段开头没有空两格，来样是空的']);
  assert.deepEqual(compare([flat],[flat]),[]);
  // 折行以后也跟着缩进去的，开头看着是空了两格，得说成整段往里缩。
  const block=letter.map(r=>r[0]==='b'?['b',r[1],39]:r);
  assert.deepEqual(compare([letter],[block]),['正文整段都往里缩了，来样只有每段开头空两格']);
});
test('footers must sit where some sample page has them, and the first page may go without',()=>{
  const page=(...foot)=>[...letter.slice(0,6),...foot.map(x=>['e',...x])],outer=[272,170,182],inner=[272,28,40],middle=[272,95,107],told=['页脚的字不在来样的位置'];
  assert.deepEqual(compare([page(outer),page(inner)],[page(outer),page(inner),page(outer)]),[]);
  assert.deepEqual(compare([page(outer),page(inner)],[page(outer),page(middle)]),told);
  assert.deepEqual(compare([page(outer)],[page([288,170,182])]),told);
  // 来样从第二页重新编号，单双页错开；来样的双页没有页脚，不知道双页写在哪边。
  assert.deepEqual(compare([page(),page(outer),page(inner)],[page(),page(inner),page(outer)]),[]);
  for(const before of [[page(outer)],[page(outer),page()]]) assert.deepEqual(compare(before,[page(outer),page(inner)]).filter(t=>t===told[0]),[]);
  // 来样头一页不写页码，后面的都写。
  assert.deepEqual(compare([page(),page(inner),page(outer)],[page(),page(inner),page(outer)]),[]);
  assert.deepEqual(compare([page(),page(inner),page(outer)],[page(),page(),page(outer)]),[emptied('页脚')]);
  assert.deepEqual(compare([page(),page(inner),page(outer)],[page(),page(inner),page()]),[emptied('页脚')]);
});
test('a header that lost its words is reported the same way as a footer',()=>{
  const headed=[['e',24,38,90],...letter];
  assert.deepEqual(compare([headed],[headed]),[]);
  assert.deepEqual(compare([headed,headed,headed],[letter,letter,letter]),[emptied('页眉')]);
  // 和「页眉里有图」是同一处，只留这一句。
  assert.deepEqual(compare([headed],[letter],{show:n=>n.place}),['页眉']);
  // 来样只有后面几页有页眉。
  assert.deepEqual(compare([letter,headed],[letter]),[]);
});
test('a coloured badge in the header is not taken for the title',()=>{
  const badge=['t',22,28,36],words=['e',24,38,90];
  assert.deepEqual(compare([[badge,words,...letter]],[[words,...letter]]),[]);
});
test('a page number written as a simple field takes its colour in the painted copies',()=>{
  // 引擎不理会 fldSimple 里的字是什么颜色，涂不上色就会被当成页脚是空的。
  const {parsed,compiled}=make(usual);
  for(const docx of [paintSample(parsed).docx,paintTemplate(compiled).template.cleanDocx]){
    const xml=readZip(docx).get('word/footer1.xml').toString();
    assert.doesNotMatch(xml,/w:fldSimple/);
    assert.match(xml,/begin.*PAGE.*separate.*<w:color w:val="\w{6}"\/>.*<w:t[^>]*>1<.*end/s);
  }
  assert.doesNotMatch(readZip(compiled.cleanDocx).get('word/footer1.xml').toString(),/w:fldSimple|<w:color/);
});
test('a page number the engine works out by itself never borrows the colour of the last paragraph',()=>{
  // 域写在一个 run 里、没有现成结果的，引擎现算出来的数字沿用正文最后一段的颜色，会被认成版记写在页脚的位置。
  const field=name=>'<w:r><w:fldChar w:fldCharType="begin"/><w:instrText xml:space="preserve">'+name+'</w:instrText><w:fldChar w:fldCharType="end"/></w:r>';
  const {parsed,compiled}=make([...usual,...stamp],{'word/footer1.xml':'<w:ftr '+ns+'><w:p>'+run('第 ')+field('PAGE')+run(' 页 共 ')+field('NUMPAGES')+run(' 页')+'</w:p></w:ftr>'});
  for(const [docx,edge] of [[paintSample(parsed).docx,12],[paintTemplate(compiled).template.cleanDocx,2]])
    for(const r of all(parseXml(readZip(docx).get('word/footer1.xml')),'w:r')){
      assert.equal(all(r,'w:color')[0]?.attrs['w:val'],colors[edge]);
      // 实测只有一段一样东西，引擎才认颜色。
      assert.equal(r.children.filter(n=>n.name!=='w:rPr').length,1);
    }
});
test('fonts packed inside the sample are left out of the copy to draw, so both sides are drawn with the same letters',()=>{
  const fonts='<w:fonts '+ns+'><w:font w:name="方正小标宋简体"><w:charset w:val="86"/><w:embedRegular r:id="rId1" w:fontKey="{0}"/></w:font><w:font w:name="仿宋"><w:altName w:val="FangSong"/></w:font></w:fonts>',rels='word/_rels/fontTable.xml.rels';
  const parsed=parseDocx(fixture(p('关于开展检查的通知'),{'word/fontTable.xml':fonts,[rels]:'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'})),painted=readZip(paintSample(parsed).docx),table=painted.get('word/fontTable.xml').toString();
  assert.ok(!painted.has(rels) && !/embed/.test(table) && /方正小标宋简体.*charset.*仿宋.*FangSong/.test(table),table);
  // 来样自己的那一份不动。
  assert.ok(parsed.files.has(rels) && /embedRegular/.test(parsed.files.get('word/fontTable.xml').toString()));
});
test('cells side by side are read from left to right, and a colour picture is never taken for words',()=>{
  const names=['doc_no','title','cc','print_info'],blocks=names.map((key,i)=>({id:'b'+i,part:MAIN,disposition:'FIELD',text:'示例文字',slots:[{key,label:key,start:0,end:4}]}));
  const text=(color,top,left=40,right=170)=>({color,top,bottom:top+5,left,right}),at=(...texts)=>{const {by}=placeSample({count:1,pages:[{page:1,width:210,height:297,texts,lines:[]}]},blocks.map(b=>b.id),blocks);return names.map(n=>by.get(n)?.map(t=>t.top).join());};
  // 右边一格的字高出零点几毫米，不能因此排到左边那一格前面。
  assert.deepEqual(at(text(0,60),text(1,90),text(3,249.8,120,170),text(2,250,30,80)),['60','90','250','249.8']);
  // 花体红头是一张彩色图片，几种颜色叠在一起，其中正好有标题那种颜色。
  assert.deepEqual(at(...[0,10,1,9].map(color=>text(color,37,26,185)),text(0,80),text(1,100),text(2,240),text(3,250)),['80','100','240','250']);
});
test('whether the imprint sits at the foot of the page is one measurement, used for the template and for the check',()=>{
  const blocks=[{id:'t',part:MAIN,disposition:'FIELD',text:'关于示例的通知',slots:[{key:'title',label:'标题',start:0,end:7}]},{id:'c',part:MAIN,disposition:'FIELD',text:'抄送：示例市财政局。',slots:[{key:'cc',label:'抄送机关',start:0,end:10}]},{id:'k',part:MAIN,disposition:'KEEP',role:'print_info',text:'示例市教育局办公室印发',slots:[]}];
  const text=(color,top)=>({color,top,bottom:top+5,left:40,right:170}),at=(blocks,...pages)=>placeSample({count:pages.length,pages:pages.map((texts,i)=>({page:i+1,width:210,height:297,texts,lines:[]}))},blocks.map(b=>b.id),blocks).atBottom;
  assert.equal(at(blocks,[text(0,60),text(1,235),text(2,245)]),true);
  assert.equal(at(blocks,[text(0,60),text(1,150),text(2,160)]),false);
  // 固定保留的一行也算版记。
  assert.equal(at(blocks,[text(0,60),text(1,220),text(2,240)]),true);
  assert.equal(at([blocks[0],blocks[1],{...blocks[2],disposition:'REMOVE'}],[text(0,60),text(1,220),text(2,240)]),false);
  // 写到页底、最后几个字翻到下一页的，也是在页底；整块都在下一页开头的不是。
  assert.equal(at(blocks,[text(0,60),text(1,240),text(2,250)],[text(2,30)]),true);
  assert.equal(at(blocks,[text(0,60)],[text(1,30),text(2,40)]),false);
  assert.equal(at(blocks.slice(0,1),[text(0,240)]),false);
});
test('a finished copy is checked on its own, and only for what shows on paper',()=>{
  const {compiled}=make([...usual,...stamp]),fields={doc_no:'示政字〔2026〕1号',title:'关于示例的通知',addressee:'各单位：',signer:'示例市教育局',date:'2026年1月2日',cc:'抄送：示例市财政局。',print_info:''},paper=paintProduct(compiled,fields,'新正文。');
  assert.deepEqual(judge({...paper,look:lookOf(paper.docx)}),[]);
  const pages=pagesOf(paper.docx).map(b=>b.filter(x=>x[1]<200 || x[1]>260));
  assert.deepEqual(judge({...paper,look:lookOf(null,[...pages,[]])}).map(n=>n.text),['第 2 页是空白的']);
  // 涂过色的只用来看，除了颜色和真的成品一个字都不差。
  const plain=docx=>all(parseXml(readZip(docx).get(MAIN)),'w:p').map(n=>all(n,'w:t').map(textOf).join(''));
  assert.deepEqual(plain(paper.docx),plain(renderDocument({...compiled,fields,bodyMarkdown:'新正文。'}).docx));
});
test('a finished copy is not blamed for what was never meant to be written',()=>{
  // 落款和日期同一段；抄送只填了栏目名，成品里本来就不写。
  const {compiled}=make([...usual.slice(0,6),one(words('示例市教育局')+'<w:br/>'+words('2023年11月8日'),right),...stamp]);
  const paper=paintProduct(compiled,{doc_no:'示政字〔2026〕1号',title:'关于示例的通知',addressee:'各单位：',signer:'示例市教育局',date:'2026年1月2日',cc:'抄送：',print_info:''},'新正文。');
  assert.deepEqual([paper.notes,judge({...paper,look:lookOf(paper.docx)})],[[],[]]);
});
test('a finished copy that leaves a line without words says so, even with no engine to draw it',()=>{
  const {compiled}=make([...usual,...stamp]),fields={doc_no:'示政字〔2026〕1号',title:'关于示例的通知',addressee:'各单位：',signer:'示例市教育局',date:'2026年1月2日'};
  const line='<w:p>'+edged(['top'])+'</w:p>',after=x=>x.replace('<w:sectPr',line+'<w:sectPr'),told=(template,more)=>paintProduct(template,{...fields,...more},'新正文。').notes.map(n=>n.text);
  const full={cc:'抄送：示例市民政局。',print_info:'示例市教育局办公室　2026年1月2日印发'};
  assert.deepEqual(told(compiled,full),[]);
  // 模板全填时本来就有的线，不是这一份剩下的。
  assert.deepEqual(told(tamper(compiled,after),full),[]);
  // 线画在版记上面，版记不填，线就孤零零留在最后。
  const between=tamper(compiled,x=>x.replace('<w:tbl>','<w:p><w:r><w:pict><v:line style="position:absolute" from="0,0" to="400pt,0"/></w:pict></w:r></w:p><w:tbl>'));
  assert.deepEqual(told(between,full),[]);
  assert.deepEqual(told(between),['成品里剩下一条线，下面没有字，用不上时请删掉']);
});
test('every colour is told apart by direction, even where strokes fade out, and never taken for a black or red line',()=>{
  for(const [i,hex] of colors.entries()) for(const fade of [1,0.6,0.35]){ const [a,b,c]=[0,2,4].map(k=>(255-parseInt(hex.slice(k,k+2),16))*fade); assert.equal(colorOf(a,b,c),i,hex+' '+fade); }
  for(const [a,b,c] of [[255,255,255],[90,90,90],[0,255,255],[40,230,230]]) assert.equal(colorOf(a,b,c),-1);
  assert.equal(new Set(colors).size,colors.length);
});
test('spaces with a coloured underline stay a line of that colour, and joined placeholders are split',()=>{
  const {compiled}=make([p('联系人：张三　日期：2023年1月2日'),...usual]),painted=paintTemplate(compiled),xml=readZip(painted.template.cleanDocx).get(MAIN).toString();
  for(const m of xml.matchAll(/<w:t[^>]*>([^<]*⟦GWT:\w+⟧[^<]*)<\/w:t>/g)) if(!m[1].includes('BODY_FLOW')) assert.match(m[1],/^⟦GWT:\w+⟧$/);
  const lined=make([...usual.slice(0,1),'<w:p><w:r><w:rPr><w:color w:val="FF0000"/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">                    </w:t></w:r></w:p>',...usual.slice(1)]);
  assert.match(readZip(paintSample(lined.parsed).docx).get(MAIN).toString(),/<w:color w:val="FF0000"\/><w:u w:val="single"\/>/);
});
test('a heading that runs into its text has several pieces in its style, and every piece is painted',()=>{
  const {compiled}=make(usual), r=(font)=>'<w:r><w:rPr><w:rFonts w:eastAsia="'+font+'"/></w:rPr></w:r>', styles={...JSON.parse(compiled.prototypes),h1:{xml:'<w:p>'+r('黑体')+'</w:p>',numbering:'manual',long:{xml:'<w:p>'+r('黑体')+r('楷体')+'<w:r/></w:p>'}}};
  const {h1}=JSON.parse(paintTemplate({...compiled,prototypes:JSON.stringify(styles)}).template.prototypes);
  assert.deepEqual([h1.xml,h1.long.xml].map(x=>x.match(/<w:color /g).length),[1,3]);
});
test('names typed by the person are kept as they are but flagged when they carry a number, a date or a person',()=>{
  for(const name of ['示例市教育局通知模板','表彰优秀党员同志的通知','致离退休老同志的慰问信','干部同志任职通知']) assert.deepEqual(nameNotes({name,docType:'通知',summary:''}),[],name);
  for(const [name,mark] of [['王小明同志任职通知','王小明'],['关于张伟同志任职的通知','「张伟」'],['王小明的通知13900002222','13900002222'],['通知13900002222','13900002222'],['2023年11月8日通知','2023年11月8日']]) assert.match(nameNotes({name,docType:'通知'})[0]||'',new RegExp('模板名称里.*'+mark));
});
