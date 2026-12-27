// 每一份都自己检查：依据只取自来样和用户的确认。故意弄坏母版，每一种都要报出来；好的一条都不能报。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,p,run} from './fixtures.js';
import {paintPage,pagesOf} from './draw.js';
import {sha256} from './lib/common.js';
import {MAIN} from './lib/blocks.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {decodePng} from './lib/layout.js';
import {colorOf,colors,lookAt,paintSample,paintTemplate} from './lib/paint.js';
import {checkTemplate,judge,nameNotes,paintProduct,placeSample,sourceNotes} from './lib/verify.js';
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
  // 编译自己加的、来样里没有的字，不是旧内容。
  assert.deepEqual(examine(parsed,tamper(compiled,x=>x.replace(paragraph('⟦GWT:BODY_FLOW⟧'),m=>m+'<w:p><w:r><w:t>另行说明</w:t></w:r></w:p>'))).stops,[]);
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
test('two fields that traded places are pointed out',()=>{
  const {parsed,compiled}=make(usual),swap=x=>x.replace('⟦GWT:signer⟧','⟦一⟧').replace('⟦GWT:addressee⟧','⟦GWT:signer⟧').replace('⟦一⟧','⟦GWT:addressee⟧');
  const broken=tamper(compiled,swap); broken.bindings={anchors:compiled.bindings.anchors.map(a=>a)};
  assert.ok(checkTemplate(parsed,broken).notes.some(n=>/先后和来样不一样/.test(n.text)));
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
test('what the compiler reports as dropped reaches the user in plain words',()=>{
  const {parsed,compiled}=make(usual),dropped=[{region:'imprint',kind:'line'},{region:'head',kind:'text',text:'内部资料'},{region:'other',kind:'table'}];
  assert.deepEqual(checkTemplate(parsed,{...compiled,dropped}).notes.map(n=>n.text),['版记里有一条线没有放进模板，需要时请在成品里补上','红头里有文字「内部资料」没有放进模板，需要时请在成品里补上','别处里有一个表格没有放进模板，需要时请在成品里补上']);
});
test('column names that would go with the old content, and lines cleared above the title, show before anything is compiled',()=>{
  const {parsed}=make(usual),set=(text,slots)=>({...parsed,blocks:[...parsed.blocks,{id:'x',part:MAIN,text,disposition:'FIELD',role:'aux',slots}]});
  const text='联系人：张三　电话：0571-12345678',one=set(text,[{key:'field_a',label:'联系人',start:4,end:text.length}]);
  assert.deepEqual(sourceNotes(one).map(n=>n.text),['「电话」会和后面的旧内容一起换掉，新公文里要自己补上']);
  // 栏目名在字段外面的，不会丢。
  assert.deepEqual(sourceNotes(set(text,[{key:'field_a',label:'联系人',start:4,end:6},{key:'field_b',label:'电话',start:10,end:text.length}])),[]);
  assert.deepEqual(sourceNotes(set('应聘人员签名：',[{key:'signer',label:'落款机关',start:0,end:7}])),[{item:'signer',text:'「应聘人员签名」会和后面的旧内容一起换掉，新公文里要自己补上'}]);
  assert.deepEqual(sourceNotes(parsed),[]);
  const unit={id:'y',part:MAIN,text:'示例市民政局',disposition:'REMOVE',role:'body',slots:[]},above=list=>sourceNotes({...parsed,blocks:list}).map(n=>n.text.slice(0,16));
  assert.deepEqual(above([parsed.blocks[0],unit,...parsed.blocks.slice(1)]),['红头里的「示例市民政局」会清掉。']);
  assert.deepEqual(above([{...unit,box:true},...parsed.blocks]),['红头里的「示例市民政局」会清掉。']);
  // 同一个文本框的新旧两种写法只算一行；人名和附件序号本来就不该固定保留。
  assert.deepEqual(above([{...unit,box:true},{...unit,id:'z',box:true},...parsed.blocks]),['红头里的「示例市民政局」会清掉。']);
  for(const text of ['附件1：','王小明']) assert.deepEqual(above([{...unit,text,box:true},...parsed.blocks]),[],text);
  // 几位签发人各占一行，下面几行清掉的是名字，不能建议固定保留。
  assert.deepEqual(above([{...unit,text:'李 静',box:true,role:'issuer_person'},...parsed.blocks]),[]);
  // 标题前面孤零零的一行说明，清掉是对的。
  assert.deepEqual(above([unit,...parsed.blocks]),[]);
});
test('drafts are measured on the page: hidden text, moved items, lost lines, uncentred titles',()=>{
  const {parsed,compiled}=make([...usual,...stamp]),hue=(name,ids)=>[0,2,4].map(i=>parseInt(colors[ids.get(name)].slice(i,i+2),16)),is=(name,ids)=>box=>box[4]?.join()===hue(name,ids).join(),black=box=>box[4].join()==='20,20,20';
  const notes=alter=>examine(parsed,compiled,alter).notes,each=change=>(pages,ids)=>pages.map(boxes=>change(boxes,ids));
  assert.deepEqual(notes(each(b=>b)),[]);
  assert.ok(notes(each((b,ids)=>b.filter(x=>!is('cc',ids)(x)))).includes('「抄送机关」填了以后看不见，可能被排到纸面外面去了'));
  assert.ok(notes(each((b,ids)=>b.map(x=>is('signer',ids)(x)?[x[0]-100,x[1],x[2]-100,x[3],x[4]]:x))).includes('「落款机关」不在来样的位置'));
  assert.ok(notes(each((b,ids)=>b.map(x=>is('title',ids)(x)?[x[0]-20,x[1],x[2]-20,x[3],x[4]]:x))).includes('标题不在中间，来样的标题是居中的'));
  assert.ok(notes(each(b=>{const at=b.findIndex(black);return at<0?b:b.filter((_,i)=>i!==at);})).some(t=>/^版记的线少了 1 条$/.test(t)));
  const flat=(b,ids)=>{const own=b.filter(is('BODY_FLOW',ids)),left=y=>Math.min(...own.filter(x=>x[1]===y).map(x=>x[0]))-28;return b.map(x=>own.includes(x)?[x[0]-left(x[1]),x[1],x[2]-left(x[1]),x[3],x[4]]:x);};
  assert.ok(notes(each(flat)).includes('正文每段开头没有空两格，来样是空的'));
  assert.ok(notes(each((b,ids)=>b.filter(x=>!is('edge',ids)(x)))).some(t=>/^第 1 页的页脚是空的/.test(t)));
  assert.ok(notes((pages,ids)=>[...pages,[[175,272,181,275,hue('edge',ids)]]]).some(t=>/页是空白的$/.test(t)));
});
test('red lines are compared with the title beside them, and the line at the foot of a letter belongs to the paper',()=>{
  const ids=new Map([['title',0],['BODY_FLOW',1],['edge',2]]),manifest={fields:[{key:'title',label:'标题'}]},text=(color,top)=>({color,top,bottom:top+5,left:40,right:170}),line=(top,red=true)=>({top,bottom:top+0.4,left:28,right:182,red,crossed:false});
  const look=(...pages)=>({count:pages.length,pages:pages.map(({texts,lines=[]},i)=>({page:i+1,width:210,height:297,texts,lines}))});
  const source=look({texts:[text(5,60),text(0,100),text(1,120)],lines:[line(80),line(268)]}),by=new Map([['title',[{page:1,...text(0,100)}]],['BODY_FLOW',[{page:1,...text(1,120)}]]]);
  const notes=(...pages)=>judge({look:look(...pages),ids,manifest,fields:{title:'关于示例的通知'},body:'正文'},{look:source,by,shared:new Set()}).map(n=>n.text);
  const first=(title,red,...more)=>({texts:[text(0,title),text(1,title+20),text(1,250)],lines:[line(red),line(268),...more]}),second={texts:[text(1,40)]};
  // 红线上面清掉一行字，红线和标题一起往上走；只有红线动了才算偏。
  assert.deepEqual(notes(first(90,70)),[]);
  assert.deepEqual(notes(first(100,70)),['标题上面的红线偏上约 10 毫米']);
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
test('only lines the imprint lost are reported, never where a page break or the engine makes the counts differ',()=>{
  const ids=new Map([['title',0],['BODY_FLOW',1],['edge',2],['cc',3]]),manifest={fields:[{key:'title',label:'标题'},{key:'cc',label:'抄送机关'}]},text=(color,top)=>({color,top,bottom:top+5,left:40,right:170}),line=(top,red=false)=>({top,bottom:top+0.4,left:28,right:182,red,crossed:false});
  const page=(texts,lines,n=1)=>({page:n,width:210,height:297,texts,lines}),title=text(0,60),body=text(1,80),cc=text(3,250);
  const look={count:1,pages:[page([title,body,cc],[line(247),line(258)])]},run=(...pages)=>{
    const by=new Map([['title',[{page:1,...title}]],['BODY_FLOW',[{page:1,...body}]],['cc',pages.flatMap(p=>p.texts.filter(t=>t.color===3).map(t=>({page:p.page,...t})))]]);
    return judge({look,ids,manifest,fields:{title:'关于示例的通知',cc:'抄送：示例市财政局。'},body:true},{look:{count:pages.length,pages},by,foot:by.get('cc'),shared:new Set()}).map(n=>n.text);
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
test('a value written after its column name is not judged by where the whole line sat',()=>{
  const rows=[...usual.slice(0,-1),p('日　　期：')],{parsed}=make(rows),line=parsed.blocks.find(b=>b.text.startsWith('日'));
  Object.assign(line,{disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:line.text.length,end:line.text.length}]});
  const {docx,order}=paintSample(parsed);
  assert.deepEqual([...placeSample(lookOf(docx),order,parsed.blocks).shared],['date']);
});
test('a page number written as a simple field takes its colour in the painted copies',()=>{
  // 引擎不理会 fldSimple 里的字是什么颜色，涂不上色就会被当成页脚是空的。
  const {parsed,compiled}=make(usual);
  for(const docx of [paintSample(parsed).docx,paintTemplate(compiled).template.cleanDocx]){
    const xml=readZip(docx).get('word/footer1.xml').toString();
    assert.doesNotMatch(xml,/w:fldSimple/);
    assert.match(xml,/begin.*PAGE.*separate.*<w:color w:val="\w{6}"\/>.*<w:t[^>]*>1<.*end/s);
  }
  assert.match(readZip(compiled.cleanDocx).get('word/footer1.xml').toString(),/w:fldSimple/);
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
test('names typed by the person are kept as they are but flagged when they carry a number, a date or a person',()=>{
  for(const name of ['示例市教育局通知模板','表彰优秀党员同志的通知','致离退休老同志的慰问信','干部同志任职通知']) assert.deepEqual(nameNotes({name,docType:'通知',summary:''}),[],name);
  for(const [name,mark] of [['王小明同志任职通知','王小明'],['关于张伟同志任职的通知','「张伟」'],['王小明的通知13900002222','13900002222'],['通知13900002222','13900002222'],['2023年11月8日通知','2023年11月8日']]) assert.match(nameNotes({name,docType:'通知'})[0]||'',new RegExp('模板名称里.*'+mark));
});
