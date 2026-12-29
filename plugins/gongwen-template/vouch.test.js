// 要上传的每一个字、每一个取值，都要说得清是什么。前半是源头上换掉，后半是保存前的最后一道闸。
import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync} from 'node:zlib';
import {agree,cpu,fixture,ns,p,run} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {checkTemplate} from './lib/verify.js';
import {strays} from './lib/gate.js';
import {unsaid} from './lib/ledger.js';
import {isMark,knownFont,knownStyle,skeletonOf} from './lib/vouch.js';
import {all,parseXml,serializeXml,walk} from './lib/xml.js';
import {readZip,writeZip} from './lib/zip.js';

const kind = type => 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type, link = (id,type,target) => '<Relationship Id="'+id+'" Type="'+kind(type)+'" Target="'+target+'"/>';
const chunk = (type,data) => { const body = Buffer.concat([Buffer.from(type),data]), n = Buffer.alloc(4), crc = Buffer.alloc(4); n.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([n,body,crc]); };
const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n','latin1'),chunk('IHDR',Buffer.from([0,0,0,1,0,0,0,1,8,2,0,0,0])),chunk('IDAT',deflateSync(Buffer.from([0,255,0,0]))),chunk('IEND',Buffer.alloc(0))]);
const num = (id,level = 0) => '<w:pPr><w:numPr><w:ilvl w:val="'+level+'"/><w:numId w:val="'+id+'"/></w:numPr></w:pPr>';
const list = (...texts) => '<w:numbering '+ns+'>'+texts.map((t,i) => '<w:abstractNum w:abstractNumId="'+(i+40)+'"><w:nsid w:val="1A2B3C4D"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="'+t+'"/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>').join('')+texts.map((t,i) => '<w:num w:numId="'+(i+70)+'"><w:abstractNumId w:val="'+(i+40)+'"/></w:num>').join('')+'</w:numbering>';
const styles = inner => '<w:styles '+ns+'>'+inner+'</w:styles>', style = (id,name,more = '',type = 'paragraph') => '<w:style w:type="'+type+'" w:styleId="'+id+'"><w:name w:val="'+name+'"/>'+more+'</w:style>';
const long = '各单位要按照有关规定认真办理，具体办法结合实际另行制定，并及时上报。', numbered = link('nn','numbering','numbering.xml');
const parse = (body,extra,rels) => { const q = agree(parseDocx(fixture(p('{{标题}}')+body,extra,rels))); return {...q,blocks:q.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE'} : b),images:q.images.map(x => ({...x,keep:x.supported}))}; };
const build = (...x) => { const q = parse(...x), c = compileTemplate(q), files = readZip(c.cleanDocx); return {q,c,files,part:name => String(files.get(name) || ''),all:[...files].map(([name,data]) => name+data.toString('latin1')+data).join()+c.prototypes+JSON.stringify([c.manifest,c.bindings])}; };

test('来样里每一种属性、每一处文字换成人名和电话，都到不了要上传的东西里',()=>{
  const shape = '<w:p><w:r><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" path="m,l,21600r21600,21600l21600,xe"/><v:shape id="s1" type="#_x0000_t202" style="width:90pt;height:20pt" stroked="f" xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox inset="0,0,0,0"><w:txbxContent>'+p('{{文号}}')+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
  const picture = '<w:p><w:r><w:pict><v:shape id="p1" style="width:9pt;height:9pt"><v:imagedata r:id="img" gain="2"/></v:shape></w:pict></w:r></w:p>';
  const body = p('一、总体要求','<w:pPr><w:pStyle w:val="H"/><w:spacing w:line="560" w:lineRule="exact"/></w:pPr>')+p(long,num(70))+'<w:p><w:bookmarkStart w:id="3" w:name="bm"/>'+run(long,'<w:rPr><w:rStyle w:val="C"/><w:rFonts w:ascii="Arial" w:eastAsia="仿宋"/><w:color w:val="FF0000"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr>')+'<w:bookmarkEnd w:id="3"/></w:p>'+shape+picture+
    '<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tr><w:tc><w:tcPr><w:vAlign w:val="center"/></w:tcPr>'+p('联系电话')+'</w:tc><w:tc><w:sdt><w:sdtPr><w:alias w:val="电话"/><w:tag w:val="t"/></w:sdtPr><w:sdtContent>'+p('略')+'</w:sdtContent></w:sdt></w:tc></w:tr></w:tbl>';
  const extra = {'word/styles.xml':styles('<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:cs="宋体"/></w:rPr></w:rPrDefault></w:docDefaults><w:latentStyles w:count="1"><w:lsdException w:name="Normal" w:uiPriority="0"/></w:latentStyles>'+style('N','Normal')+style('H','heading 1','<w:basedOn w:val="N"/><w:next w:val="N"/><w:link w:val="C"/><w:uiPriority w:val="9"/>')+style('C','标题 1 字符','','character')+style('T','Table Grid','','table')),
    'word/numbering.xml':list('（%1）'),'word/header1.xml':'<w:hdr '+ns+'>'+p('{{页眉}}','<w:pPr><w:pStyle w:val="N"/><w:jc w:val="center"/></w:pPr>')+'</w:hdr>',
    'word/fontTable.xml':'<w:fonts '+ns+'><w:font w:name="仿宋"><w:altName w:val="FangSong"/><w:panose1 w:val="02010609060101010101"/><w:charset w:val="86"/><w:family w:val="modern"/><w:pitch w:val="fixed"/></w:font></w:fonts>',
    'word/theme/theme1.xml':'<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Hans" typeface="宋体"/></a:majorFont></a:fontScheme></a:themeElements></a:theme>',
    'word/settings.xml':'<w:settings '+ns+'><w:zoom w:percent="100"/><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>','word/media/a.png':png};
  const rels = numbered+link('ft','fontTable','fontTable.xml')+link('th','theme','theme/theme1.xml')+link('se','settings','settings.xml')+link('img','image','media/a.png'), base = readZip(fixture(p('{{标题}}')+body,extra,rels));
  const spots = [];
  for (const [part,data] of base) if (/\.(?:xml|rels)$/.test(part)) walk(parseXml(data),(n,up) => { for (const key of Object.keys(n.attrs || {})) if (!key.startsWith('xmlns')) spots.push([part,n.name,key]); if (n.name === '#text' && up.at(-1)?.name !== 'w:t') spots.push([part,up.at(-1).name,'']); });
  const kinds = [...new Map(spots.map(x => [x.join(),x])).values()], words = ['麴翊谌13912345678','Kotonabe Berifikon'];
  let through = 0;
  for (const [part,name,key] of kinds) for (const word of words) for (const value of [() => word,old => old+word]) {
    const doc = parseXml(base.get(part)); walk(doc,(n,up) => { if (key && n.name === name && key in n.attrs) n.attrs[key] = value(n.attrs[key]); if (!key && n.name === '#text' && up.at(-1)?.name === name) n.value = value(n.value); });
    let q, c;
    try { q = agree(parseDocx(writeZip(new Map([...base,[part,Buffer.from(serializeXml(doc))]])))); c = compileTemplate({...q,blocks:q.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE'} : b),images:q.images.map(x => ({...x,keep:x.supported}))}); } catch { continue; }
    through++;
    const out = [...readZip(c.cleanDocx)].map(([file,data]) => file+data).join()+c.prototypes+JSON.stringify([c.manifest,c.bindings]);
    for (const piece of ['麴翊谌','13912345678','Kotonabe','Berifikon']) assert.ok(!out.includes(piece),[part,name,key,piece].join(' '));
  }
  // 塞得少了、都编不成了，这一条就白测了。
  assert.ok(kinds.length > 80 && through > kinds.length*3,kinds.length+' '+through);
});

test('关系、样式、列表、书签、图形的编号都是我们自己起的，引用跟着改；没有定义的样式去掉引用',()=>{
  const r = build(p(long,'<w:pPr><w:pStyle w:val="秦小川"/></w:pPr>')+p(long,'<w:pPr><w:pStyle w:val="没定义的王磊"/></w:pPr>')+p('落实经费',num(70))+'<w:p><w:bookmarkStart w:id="13912345678" w:name="陈青舟"/>'+run('{{事项}}')+'<w:bookmarkEnd w:id="13912345678"/></w:p><w:p><w:r><w:pict><v:shape id="陈青舟图" style="width:9pt;height:9pt"><v:imagedata r:id="Kotonabe13912345678"/></v:shape></w:pict></w:r></w:p>',
    {'word/styles.xml':styles(style('秦小川','heading 1','<w:next w:val="没定义的王磊"/>')),'word/numbering.xml':list('（%1）'),'word/media/a.png':png},numbered+link('Kotonabe13912345678','image','media/a.png'));
  assert.doesNotMatch(r.all,/秦小川|王磊|陈青舟|Kotonabe|13912345678|w:numId w:val="70"|w:abstractNumId="40"/);
  const doc = r.part('word/document.xml'), rels = r.part('word/_rels/document.xml.rels'), id = /<v:imagedata r:id="([^"]*)"/.exec(doc)[1];
  assert.match(id,/^GwtImage\d+$/); assert.ok(rels.includes('Id="'+id+'"'));
  assert.match(r.c.prototypes,/<w:pStyle w:val=\\"GwtStyle1\\"\/>/); assert.match(r.part('word/styles.xml'),/w:styleId="GwtStyle1"/); assert.doesNotMatch(r.part('word/styles.xml'),/w:next/);
  assert.equal(strays(r.q,r.c).length,0);
});

test('样式名、字体名只留认识的：别的样式叫「模板样式」，别的字体去掉这一项',()=>{
  const r = build('<w:p><w:pPr><w:pStyle w:val="a"/></w:pPr>'+run('{{事项}}','<w:rPr><w:rFonts w:ascii="Kotonabe Sans" w:hAnsi="Times New Roman" w:eastAsia="王磊体"/></w:rPr>')+'</w:p>'+p('{{正文}}'),{'word/styles.xml':styles(style('a','王磊的正文')+style('b','heading 1')+style('c','Kotonabe')+style('d','公文正文'))});
  const names = all(parseXml(r.part('word/styles.xml')),'w:name').map(n => n.attrs['w:val']);
  assert.deepEqual(names.filter(x => /^模板样式 \d+$/.test(x)).length >= 1 && names.filter(x => /王磊|Kotonabe/.test(x)),[]);
  assert.match(r.part('word/document.xml'),/<w:rFonts w:hAnsi="Times New Roman"\/>/); assert.doesNotMatch(r.all,/王磊|Kotonabe/);
  for (const x of ['仿宋_GB2312','方正小标宋简体','汉仪细圆B5','Times New Roman','游明朝','ABCDEF+SimSun']) assert.ok(knownFont(x),x);
  for (const x of ['王磊体','Kotonabe Sans','13912345678','方正王磊宋','var(--font)']) assert.equal(knownFont(x),'',x);
  for (const x of ['heading 1','Normal','Table Grid']) assert.ok(knownStyle(x),x);
  for (const x of ['wang正文','正文-xu','王磊','Kotonabe','13912345678']) assert.ok(!knownStyle(x),x);
});

test('自动编号的文字只留骨架，中文英文一个规矩；先清编号再取样板，每级前面的字整串都是骨架',()=>{
  for (const [from,to] of [['第%1章','第%1章'],['（%1）','（%1）'],['%1.','%1.'],['附件%1：','附件%1：'],['Alice Novak - %1.','%1.'],['王磊%1、','%1、'],['13912345678 %1','%1'],['%1 秦小川','%1']]) assert.equal(skeletonOf(from).replace(/^[\s-]+|\s+$/g,''),to,from);
  for (const x of ['一、','（1）','第一条　','1. ','无']) assert.ok(isMark(x),x);
  for (const x of ['一、王磊','Alice 1.','第一条陈青舟','13912345678、']) assert.ok(!isMark(x),x);
  for (const t of ['Alice Novak - %1.','陈青舟%1、','%1、秦小川13912345678']) {
    const r = build(p('加强领导',num(70))+p(long)+p('落实经费',num(70))+p(long)+p('示例市办公室')+p('2025年6月1日'),{'word/numbering.xml':list(t)},numbered);
    assert.doesNotMatch(r.all,/Alice|Novak|陈青舟|秦小川|13912345678/,t);
    for (const s of Object.values(JSON.parse(r.c.prototypes))) assert.ok(!s.mark || isMark(s.mark) || /^\(\)|^[.．、] ?$/.test(s.mark),s.mark);
    assert.equal(strays(r.q,r.c).length,0,t);
  }
});

test('部件名后面跟着电话号码的改名，样板里不留关系编号',()=>{
  const header = '<w:hdr '+ns+'>'+p('{{页眉}}')+'</w:hdr>', r = build(p('{{正文}}'),{'word/header13912345678.xml':header});
  assert.doesNotMatch([...r.files].map(([name,data]) => name+data).join(),/13912345678/); assert.match(r.part('word/header1.xml')+[...r.files.keys()],/header\d{0,4}\.xml/);
  assert.equal(all(parseXml(r.part('word/_rels/document.xml.rels')),'Relationship').filter(n => /header/.test(n.attrs.Type)).length,1);
  const odd = build(p(long,'<w:pPr><w:headerReference r:id="陈青舟13912345678"/><w:jc w:val="both"/></w:pPr>')+p('{{事项}}')); assert.doesNotMatch(odd.all,/陈青舟|13912345678|\sr:id=\\?"(?!Gwt)/);
});

test('红头看不出是单位、文种的，照样留但列给用户看',()=>{
  const red = t => '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:color w:val="FF0000"/><w:sz w:val="72"/></w:rPr><w:t>'+t+'</w:t></w:r></w:p>';
  const notes = t => { const q = parseDocx(fixture(red(t)+p('关于开展示例检查的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各有关单位：')+p(long)+p('示例市教育局')+p('2023年11月8日'))); assert.equal(q.blocks[0].role,'red_head',t); return compileTemplate({...q,blocks:q.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b)}).notes.join(); };
  for (const t of ['郄雯曦','Amy Chen','Kotonabe Berifikon']) assert.match(notes(t),new RegExp('核对.*'+t),t);
  for (const t of ['示例市教育局文件','示例市人民政府','示例大学']) assert.doesNotMatch(notes(t),/核对/,t);
});

test('书签、图形、合起来撑宽的几截字重新编号，成对的仍然成对；认不出的标记去掉，里面的段落留下',()=>{
  const shape = (id,type) => '<w:p><w:r><w:pict><v:shapetype id="'+id+'" coordsize="21600,21600" path="m,l,21600r21600,21600l21600,xe"/><v:shape type="#'+id+'" style="width:90pt;height:20pt" stroked="t"/></w:pict></w:r></w:p>';
  const fit = t => run(t,'<w:rPr><w:fitText w:val="1200" w:id="1391234567"/></w:rPr>');
  const r = build('<w:p><w:bookmarkStart w:id="77" w:name="_陈青舟"/>'+fit('联系')+fit('电话')+run('：{{电话}}')+'<w:bookmarkEnd w:id="77"/></w:p>'+shape('Kotonabe')+'<w:陈晴 w:val="x">'+p('联系人：{{联系人}}')+'</w:陈晴>'), doc = r.part('word/document.xml');
  assert.doesNotMatch(r.all,/陈晴|陈青舟|Kotonabe|1391234567/);
  assert.match(doc,/<w:bookmarkStart w:id="1" w:name="GwtMark1"\/>/); assert.match(doc,/<w:bookmarkEnd w:id="1"\/>/);
  assert.equal((doc.match(/<w:fitText [^>]*w:id="1"/g) || []).length,2);
  const type = /<v:shapetype [^>]*\bid="([^"]*)"/.exec(doc)[1]; assert.match(type,/^GwtShape\d+$/); assert.ok(doc.includes('type="#'+type+'"'));
  assert.match(doc,/联系人：/); assert.deepEqual(strays(r.q,r.c),[]);
  // 样式上多写了一个说不清的取值，只去掉这个取值，样式和指着它的都在。
  const extra = build('<w:p><w:pPr><w:pStyle w:val="Local"/></w:pPr>'+run('{{事项}}')+'</w:p>',{'word/styles.xml':styles(style('Local','Normal','<w:rPr><w:sz w:val="36"/></w:rPr>').replace('<w:style ','<w:style w:val="陈晴" '))});
  assert.doesNotMatch(extra.all,/陈晴/); assert.match(extra.part('word/styles.xml'),/w:sz w:val="36"/); assert.match(extra.part('word/document.xml'),/<w:pStyle w:val="GwtStyle1"/); assert.deepEqual(strays(extra.q,extra.c),[]);
});
test('排版设置里的取值也查：语言代号的位置写不了名字',()=>{
  const made = lang => { const r = build(p('{{正文}}'),{'word/settings.xml':'<w:settings '+ns+'><w:defaultTabStop w:val="420"/><w:themeFontLang w:val="'+lang+'" w:eastAsia="zh-CN"/></w:settings>'},link('se','settings','settings.xml')); assert.deepEqual(strays(r.q,r.c),[]); return r.part('word/settings.xml'); };
  assert.match(made('en-US'),/w:val="420".*w:val="en-US" w:eastAsia="zh-CN"/); assert.match(made('en-Wanglei'),/w:val="420"/); assert.doesNotMatch(made('en-Wanglei'),/Wanglei/);
});

// ---- 保存前的最后一道闸 ----
const sound = () => build(p('联系电话：{{电话}}')+p(long)+'<w:p><w:r><w:pict><v:shape id="p1" style="width:9pt;height:9pt"><v:imagedata r:id="img"/></v:shape></w:pict></w:r></w:p>'+p('落实经费',num(70)),{'word/numbering.xml':list('（%1）'),'word/media/a.png':png},numbered+link('img','image','media/a.png'));
const touched = (r,part,f) => ({...r.c,cleanDocx:writeZip(new Map([...r.files].map(([name,data]) => [name,name === part ? Buffer.from(f(String(data))) : data])))});
test('闸：源头漏过来的，不论写在哪里都不让存，并说清是哪一类',()=>{
  const r = sound(), doc = 'word/document.xml', swap = (a,b) => t => { const out = t.replace(a,b); assert.notEqual(out,t,String(a)); return out; };
  assert.deepEqual(strays(r.q,r.c),[]); assert.ok(!checkTemplate(r.q,r.c).stops.length);
  const image = [...r.files.keys()].find(x => /media/.test(x)), proto = f => ({...r.c,prototypes:f(r.c.prototypes)}), field = more => ({...r.c,manifest:{...r.c.manifest,fields:r.c.manifest.fields.map((x,i) => i ? x : {...x,...more})}});
  const cases = {
    文字:[touched(r,doc,swap('联系电话：','联系电话陈晴：')),'没有经过确认的文字'],
    段落外面的字:[touched(r,doc,swap('<w:body>','<w:body><w:r><w:t>陈晴</w:t></w:r>')),'没有经过确认的文字'],
    文件名:[{...r.c,cleanDocx:writeZip(new Map([...r.files,['word/陈晴.xml',Buffer.from('<x/>')]]))},'文件名'],
    样式编号:[touched(r,'word/styles.xml',swap(/w:styleId="[^"]*"/,'w:styleId="陈晴"')),'样式编号'],
    样式名:[touched(r,'word/styles.xml',swap(/<w:name w:val="[^"]*"/,'<w:name w:val="陈晴"')),'样式名'],
    字体名:[touched(r,'word/styles.xml',swap('<w:rPr>','<w:rPr><w:rFonts w:ascii="Kotonabe"/>')),'字体名'],
    编号文字:[touched(r,'word/numbering.xml',swap('（%1）','陈晴%1')),'自动编号里的文字'],
    关系编号:[touched(r,doc,swap(/r:id="Gwt[^"]*"/,'r:id="陈晴"')),'关系编号'],
    取值:[touched(r,doc,swap('style="','style="陈晴:1;')),'取值'],
    数字里藏号码:[touched(r,doc,swap('<w:body>','<w:body><w:p><w:pPr><w:ind w:left="13912345678"/></w:pPr></w:p>')),'取值'],
    认不出的标记:[touched(r,doc,swap('<w:body>','<w:body><w:陈晴/>')),'认不出的标记'],
    部件清单:[touched(r,'word/_rels/document.xml.rels',swap(/Id="GwtImage/,'Id="陈晴GwtImage')),'部件清单'],
    图片:[{...r.c,cleanDocx:writeZip(new Map([...r.files].map(([name,data]) => [name,name === image ? Buffer.concat([data,Buffer.from('陈晴')]) : data])))},'图片里的附带信息'],
    栏目名:[field({label:'陈晴'}),'栏目名'],
    栏目名里的单位:[field({label:'旧港物流有限公司联系人'}),'栏目名'],
    字段的设置:[field({陈晴:1}),'字段的设置'],
    填写位置:[{...r.c,bindings:{...r.c.bindings,陈晴:1}},'填写位置的登记'],
    版记是第几张表:[{...r.c,bindings:{...r.c.bindings,imprint:99}},'填写位置的登记'],
    版记写成字:[{...r.c,bindings:{...r.c.bindings,imprint:'陈晴'}},'填写位置的登记'],
    样板里自动编号的字:[proto(t => { const s = JSON.parse(t); s.body.auto = '陈晴一、'; return JSON.stringify(s); }),'自动编号里的文字'],
    样板里的样子:[proto(t => { const s = JSON.parse(t); s.body.xml = s.body.xml.replace('<w:p>','<w:p><w:pPr><w:pStyle w:val="陈晴"/></w:pPr>'); return JSON.stringify(s); }),'样式编号'],
    样板里的字:[proto(t => { const s = JSON.parse(t); s.body.mark = 'Alice 1.'; return JSON.stringify(s); }),'自动编号里的文字'],
    读不出来:[{...r.c,prototypes:'{'},'读不出来的部分'],
  };
  for (const [name,[c,want]] of Object.entries(cases)) {
    const found = strays(r.q,c); assert.equal(found.length,1,name); assert.ok(found[0].text.includes(want),name+'：'+found[0].text); assert.doesNotMatch(found[0].text,/陈晴|Kotonabe|Alice|旧港/,name);
    assert.ok(checkTemplate(r.q,c).stops.some(x => x.text === found[0].text),name);
  }
});

test('闸：用户同意留下的字、自己起的栏目名照样能存，成品也照常生成',()=>{
  const q = agree(parseDocx(fixture(p('{{标题}}')+p('根据《示例条例》，{{陈晴老师的要求}}')+p('{{正文}}')))), c = compileTemplate(q);
  assert.deepEqual(strays(q,c),[]); assert.equal(c.manifest.fields[1].label,'陈晴老师的要求');
  assert.match(renderDocument({...c,fields:{title:'关于示例的通知',[c.manifest.fields[1].key]:'新要求'},bodyMarkdown:'新正文。'}).docx.length+'',/^\d+$/);
});

test('标记旁边说不清的字列进「不会出现在新公文里」，不先去掉数字再判断',()=>{
  for (const t of ['{{发文代字}}第23号','第79期　{{发布日期}}','陈晴电话：{{电话}}','Amy Chen {{经办人}}']) { const q = parseDocx(fixture(p('{{标题}}')+p(t)+p('{{正文}}'))); assert.equal(q.blocks[1].disposition,'REVIEW',t); assert.ok(unsaid(q).lines.some(x => x.text === t.replace(/\s+/g,' ')),t); }
  for (const t of ['第{{期号}}期','联系电话：{{电话}}','附件1：{{附件}}']) assert.equal(parseDocx(fixture(p('{{标题}}')+p(t)+p('{{正文}}'))).blocks[1].disposition,'FIELD',t);
});

test('一行用制表符、换行隔开几栏的，闸照样认得留下的字；断开后面多出来的字照样拦',()=>{
  const cut = {制表符:'</w:t><w:tab/><w:t>',换行:'</w:t><w:br/><w:t>'};
  for (const [name,x] of Object.entries(cut)) {
    const r = build(p('联系人：{{联系人}}'+x+'联系电话：{{电话}}')); assert.equal(r.q.blocks[1].disposition,'FIELD',name); assert.deepEqual(strays(r.q,r.c),[],name);
    const at = r.part('word/document.xml').indexOf(/<w:(?:tab|br)\/>/.exec(r.part('word/document.xml'))[0]), more = touched(r,'word/document.xml',t => t.slice(0,at)+t.slice(at).replace('联系电话：','陈晴联系电话：')); assert.equal(strays(r.q,more).length,1,name);
    for (const old of ['陈晴','第23号','Amy Chen']) { const q = parseDocx(fixture(p('{{标题}}')+p('联系电话：{{电话}}'+x+old)+p('{{正文}}'))); assert.equal(q.blocks[1].disposition,'REVIEW',name+old); assert.ok(unsaid(q).lines.some(l => l.text.includes(old)),name+old); }
  }
});

test('清名字、过闸都不会被长空格、长编号拖住',()=>{
  const blank = ' '.repeat(60000), many = 'a1-'.repeat(20000);
  const start = cpu();
  for (const x of [blank,many,'第'+blank+'章','%1'.repeat(20000),'方正'.repeat(20000)]) { knownFont(x); knownStyle(x); skeletonOf(x); isMark(x); }
  assert.ok(cpu()-start < 400,String(cpu()-start));
});
