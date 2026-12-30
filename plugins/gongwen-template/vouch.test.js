// 要上传的每一个字、每一个取值，都要说得清是什么。前半是源头上换掉，后半是保存前的最后一道闸。
import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync} from 'node:zlib';
import {agree,cpu,fixture,ns,p,run} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {checkTemplate} from './lib/verify.js';
import {change} from './lib/edit.js';
import {strays} from './lib/gate.js';
import {unsaid} from './lib/ledger.js';
import {aliases} from './lib/blocks.js';
import {formFields,knownColumn} from './lib/columns.js';
import {plainHead} from './lib/kept.js';
import {isMark,isPageCode,knownFont,knownStyle,skeletonOf} from './lib/vouch.js';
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

test('各方分别签日期的协议都存得了：识别时用来起名的签字方，保存时都认得',()=>{
  const names = [...'甲乙丙丁'].map(x => x+'方').concat('出让 受让 竞得 挂牌 委托 受托 发包 承包 出租 承租 出借 借用 采购 供应 建设 施工 移交 接收 承诺 申请 推荐 担保 见证'.split(' ').flatMap(x => ['人','方','单位'].map(y => x+y)));
  assert.deepEqual(names.filter(x => !knownColumn(x)),[]);
  for (const [a,b] of [['出让方','受让方'],['发包单位','承包单位'],['甲方','见证方']]) {
    const day = '<w:p>'+run('签订日期：____年__月__日')+'</w:p>', q = agree(parseDocx(fixture(p('示例场地使用协议书')+p(long)+p(long)+p(a+'（盖章）：____________')+day+p(b+'（盖章）：____________')+day))), c = compileTemplate(q);
    assert.ok(c.manifest.fields.some(f => f.label === '成文日期（'+b+'）'),c.manifest.fields.map(f => f.label).join());
    assert.deepEqual(checkTemplate(q,c).stops,[]);
  }
});
test('我们自己起的名字，括号里的字保存时认不出的换成「第几处」，照样存得了；用户没定的名称照样拦',()=>{
  const day = '<w:p>'+run('签订日期：____年__月__日')+'</w:p>', q = agree(parseDocx(fixture(p('示例场地使用协议书')+p(long)+p(long)+p('甲方（盖章）：____________')+day+p('乙方（盖章）：____________')+day))), rename = name => ({...q,blocks:q.blocks.map(b => ({...b,slots:b.slots.map(s => s.label === '成文日期（乙方）' ? {...s,label:name} : s)}))});
  const odd = rename('成文日期（孙丙专用方）'), c = compileTemplate(odd);
  assert.ok(c.manifest.fields.some(f => f.label === '成文日期（第 2 处）'),c.manifest.fields.map(f => f.label).join());
  assert.doesNotMatch(JSON.stringify(c.manifest),/孙丙/);
  assert.deepEqual(checkTemplate(odd,c).stops,[]);
  const wrong = rename('孙丙的私事（乙方）');
  assert.match(checkTemplate(wrong,compileTemplate(wrong)).stops.map(s => s.text).join(),/栏目名/);
});
test('不认得的字体名，来样的字体表里写着用哪种字体代替的，换成那一种；代替的也不认得就去掉',()=>{
  const face = names => '<w:rPr><w:rFonts '+Object.entries(names).map(([k,v]) => 'w:'+k+'="'+v+'"').join(' ')+'/></w:rPr>', table = '<w:fonts '+ns+'>'+[['NEW','Times New Roman'],['孙丙专用字体','孙丙二号字体'],['宋体','SimSun']].map(([name,other]) => '<w:font w:name="'+name+'"><w:altName w:val="'+other+'"/></w:font>').join('')+'</w:fonts>';
  const sheet = parse(p('{{标题二}}').replace('<w:r>','<w:r>'+face({ascii:'NEW',hAnsi:'new',eastAsia:'宋体',cs:'孙丙专用字体'}))+p('{{正文}}'),{'word/fontTable.xml':table},link('ff','fontTable','fontTable.xml')), c = compileTemplate(sheet), files = readZip(c.cleanDocx), main = String(files.get('word/document.xml'));
  assert.match(main,/w:ascii="Times New Roman"/); assert.match(main,/w:hAnsi="Times New Roman"/); assert.match(main,/w:eastAsia="宋体"/);
  assert.doesNotMatch([...files.values()].map(String).join(),/NEW|new"|孙丙/);
  assert.deepEqual(checkTemplate(sheet,c).stops,[]);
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

test('闸：来样里的标记写成英文的，用户改了栏目名照样能存；编号不是标记名的仍然拦',()=>{
  const q = parseDocx(fixture(p('{{标题}}')+p('{{PROJECT_NAME}}')+p('{{正文}}'))), named = change(q,[{id:q.blocks[1].id,disposition:'FIELD',label:'项目名称'}]), c = compileTemplate(named);
  assert.deepEqual([c.manifest.fields[1].key,c.manifest.fields[1].label],['PROJECT_NAME','项目名称']); assert.deepEqual(strays(named,c),[]); assert.deepEqual(strays(q,compileTemplate(q)),[]);
  assert.equal(strays(named,{...c,manifest:{...c.manifest,fields:c.manifest.fields.map((f,i) => i ? {...f,key:'Kotonabe'} : f)}}).length,1);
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
  // 同一个标记在一段里写了几千遍，也只是一段。
  let q = parseDocx(fixture(p('{{标题}}')+p('姓名：{{姓名}}'.repeat(4000))+p('{{正文}}'))); q = change(q,[{id:q.blocks[1].id,disposition:'FIELD'}]); const c = compileTemplate(q), from = cpu(); assert.deepEqual(strays(q,c),[]); assert.ok(cpu()-from < 1500,String(cpu()-from));
});

// ---- 复审查出来的几类 ----
const sdt = (alias,inner,tag) => '<w:sdt><w:sdtPr>'+(tag ? '<w:tag w:val="'+tag+'"/>' : '')+'<w:alias w:val="'+alias+'"/></w:sdtPr><w:sdtContent>'+inner+'</w:sdtContent></w:sdt>';
const box = x => '<w:pict><v:shape style="width:200pt;height:33pt"><v:textbox><w:txbxContent><w:p>'+x+'</w:p></w:txbxContent></v:textbox></v:shape></w:pict>', twice = (a,b) => '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps">'+box(a)+'</mc:Choice><mc:Fallback>'+box(b)+'</mc:Fallback></mc:AlternateContent></w:r></w:p>';
const tab = n => '<w:r>'+'<w:tab/>'.repeat(n)+'</w:r>', head = t => '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+run(t,'<w:rPr><w:color w:val="FF0000"/><w:sz w:val="74"/></w:rPr>')+'</w:p>';
const lines = c => all(parseXml(readZip(c.cleanDocx).get('word/document.xml')),'w:p').map(n => { let t = ''; walk(n,x => { if (x !== n && x.name === 'w:p') return false; if (x.name === 'w:t') t += x.children.map(y => y.value).join(''); }); return t; }).filter(Boolean);

test('文本框的两份写法各按自己的断开算位置，制表符多几个少几个都换得干净',()=>{
  const name = sdt('姓名',run('林海峰')), pair = '姓名：⟦GWT:field_50b5b1d2abef⟧';
  for (const top of ['',head('林海峰科技公司文件')]) for (const [a,b] of [[0,0],[1,0],[3,0],[0,2],[2,1]]) {
    const r = compileTemplate(parseDocx(fixture(top+twice((a ? tab(a) : '')+name,(b ? tab(b) : '')+name)+p('{{标题}}')+p('{{正文}}'))));
    assert.deepEqual(lines(r).filter(x => /field_/.test(x)),['⟦GWT:field_50b5b1d2abef⟧','⟦GWT:field_50b5b1d2abef⟧'],[top.length,a,b].join()); assert.ok(!lines(r).some(x => /^林/.test(x) && !/公司/.test(x)));
  }
  // 栏目名和内容之间、内容中间断开的个数不同也一样。
  const own = n => run('姓名：')+(n ? tab(n) : '')+name+(n ? tab(n) : ''), q = parseDocx(fixture(twice(own(2),own(0))+p('{{标题}}')+p('{{正文}}'))), c = compileTemplate(q);
  assert.deepEqual(lines(c).filter(x => /field_/.test(x)),[pair,pair]); assert.deepEqual(strays(q,c),[]);
  // 用户改过归属以后也要各算各的。
  const again = change(q,[{id:q.blocks.find(b => b.twin).twin,disposition:'REMOVE'}]), back = change(again,[{id:q.blocks.find(b => b.twin).twin,disposition:'FIELD'}]);
  assert.doesNotMatch(lines(compileTemplate(again)).join(),/林海峰/); assert.deepEqual(lines(compileTemplate(back)).filter(x => /field_|林/.test(x)),[pair,pair]);
  // 别处改了一段，这里也不能乱。
  const elsewhere = change(q,[{id:q.blocks.find(b => b.text === '{{标题}}').id,disposition:'FIELD',label:'另一个名称'}]); assert.deepEqual(lines(compileTemplate(elsewhere)).filter(x => /field_50|林/.test(x)),[pair,pair]);
});

test('记着的字和这一段自己的字对不上时不照位置改：另一份写法整段清空，别的停下来',()=>{
  const q = parseDocx(fixture(twice(run('姓名：')+sdt('姓名',run('林海峰')),run('姓名：')+sdt('姓名',run('林海峰')))+p('{{标题}}')+p('联系人：{{联系人}}')+p('{{正文}}')));
  const other = f => ({...q,blocks:q.blocks.map(b => f(b) ? {...b,text:'另'+b.text} : b)});
  const c = compileTemplate(other(b => b.twin)); assert.deepEqual(lines(c).filter(x => /姓名|林/.test(x)),['姓名：⟦GWT:field_50b5b1d2abef⟧']);
  assert.throws(() => compileTemplate(other(b => /联系人/.test(b.text))),{code:'BAD_SLOT'});
  // 固定保留的也一样：核对的是记着的字，留下的是文件里的字，两样得是一回事。
  const red = parseDocx(fixture(head('示例市教育局文件')+p('{{标题}}')+p('{{正文}}'))); assert.equal(red.blocks[0].disposition,'KEEP');
  assert.throws(() => compileTemplate({...red,blocks:red.blocks.map((b,i) => i ? b : {...b,text:'示例市民政局文件'})}),{code:'BAD_SLOT'});
});

test('闸：留下的字要正好是用户同意的那一段，红头里有的字剩在别处也拦',()=>{
  const q = parseDocx(fixture(head('林海峰科技公司文件')+p('{{标题}}')+p('联系人：{{联系人}}联系电话：{{电话}}')+p('{{正文}}'))), c = compileTemplate(q), r = {q,c,files:readZip(c.cleanDocx)}, doc = 'word/document.xml', who = '联系人：⟦GWT:'+c.manifest.fields[1].key+'⟧';
  assert.deepEqual(strays(q,c),[]); assert.ok(String(r.files.get(doc)).includes('联系人：'));
  const put = (a,b) => { const x = touched(r,doc,t => { const out = t.replace(a,b); assert.notEqual(out,t); return out; }); return strays(q,x).length; };
  // 剩在填写位置旁边、自己单独一段、接在别的留下的字后面，或者留下的字只剩一半，都不是同意过的样子。
  assert.equal(put('联系人：','林海联系人：'),1); assert.equal(put('联系人：','联系人：林海'),1); assert.equal(put('<w:body>','<w:body>'+p('林海')),1); assert.equal(put('文件','文件联系人'),1); assert.equal(put('联系电话：','电话：'),1); assert.equal(put('联系人：','联系电话：'),1);
  assert.equal(put('<w:body>','<w:body>'+p('联系电话：')),0); assert.ok(who);
  // 字段名称也一样：正好是留下的一截才认，只是红头里的两个字不算。
  const called = label => strays(q,{...c,manifest:{...c.manifest,fields:c.manifest.fields.map((f,i) => i ? {...f,label} : f)}}).length; assert.equal(called('林海'),1); assert.equal(called('林海峰科技公司文件'),0);
});

test('识别认的栏目名，闸一定放行；说的是具体哪一家单位的都不认',()=>{
  for (const name of [...formFields,...aliases.keys(),'附件序号','副标题','题注','说明','联系信息','文件登记号']) assert.ok(knownColumn(name),name);
  for (const name of formFields) {
    const q = parseDocx(fixture(p('{{标题}}')+sdt(name,p('旧'))+p('{{正文}}'))), c = compileTemplate(q); assert.deepEqual(strays(q,c),[],name); assert.doesNotMatch(JSON.stringify(c.manifest),/待命名/,name);
    const row = parseDocx(fixture(p('{{标题}}')+'<w:tbl><w:tr><w:tc>'+p(name)+'</w:tc><w:tc>'+p('{{事项一}}')+'</w:tc></w:tr></w:tbl>'+p('{{正文}}'))); assert.notEqual(row.blocks[1].disposition,'REVIEW',name);
  }
  for (const name of ['申报学院','所在学院','学院名称','开户银行','工会主席','校工会主席签字','教学院长意见','学术委员会意见','推荐单位(部门)联系人','机构办公室主任签名','承办单位联系人','公司联系人','盖章(公司印章)']) assert.ok(knownColumn(name),name);
  for (const name of ['建设银行联系人','联合证券公司联系人','政府办公室','技术学院电话','管理学院','教育科研中心联系人','联合公司负责人']) {
    assert.ok(!knownColumn(name),name);
    const q = parseDocx(fixture(p('{{标题}}')+sdt(name,p('旧'))+p('{{正文}}'))), c = compileTemplate(q); assert.deepEqual(c.manifest.fields.map(f => f.label),['公文标题','待命名栏目1'],name);
    assert.equal(parseDocx(fixture(p('{{标题}}')+p(name+'：{{事项}}')+p('{{正文}}'))).blocks[1].disposition,'REVIEW',name);
    assert.equal(parseDocx(fixture(p('{{标题}}')+'<w:tbl><w:tr><w:tc>'+p(name)+'</w:tc><w:tc>'+sdt('事项',p('旧'))+'</w:tc></w:tr></w:tbl>'+p('{{正文}}'))).blocks[1].disposition,'REVIEW',name);
    assert.equal(strays(q,{...c,manifest:{...c.manifest,fields:c.manifest.fields.map((f,i) => i ? {...f,label:name} : f)}}).length,1,name);
  }
  // 「审批」「局」都是连接词，连起来是一家单位。
  assert.equal(parseDocx(fixture(p('{{标题}}')+p('审批局{{事项}}')+p('{{正文}}'))).blocks[1].disposition,'REVIEW'); assert.equal(parseDocx(fixture(p('{{标题}}')+p('现报送我局{{事项}}')+p('{{正文}}'))).blocks[1].disposition,'FIELD');
});

test('编号、字体名、样式名里夹不进号码和金额，同一个词重复几十遍也不慢',()=>{
  for (const [from,to] of [['一三九一二三四八七六五、%1','%1'],['第一章一九五九四二一七五九七%1','%1'],['（￥88.9）%1','%1'],['¥99.9 %1','%1'],['€7 %1','%1'],['第一百二十三条%1','%1'],['第%1条','第%1条'],['附件%1','附件%1'],['%10.%2','%10.%2'],['二十%1、','二十%1、']]) assert.equal(skeletonOf(from),to,from);
  for (const x of ['仿宋_GB13912348765','仿宋-87654321','方正仿宋_GBK12-34-56-78','仿宋_GB2312345;黑体_GB1234']) assert.equal(knownFont(x),'',x);
  for (const x of ['仿宋_GB2312','方正小标宋_GBK','仿宋_GB18030','汉仪细圆B5']) assert.equal(knownFont(x),x);
  for (const x of ['正文一三九标题一二三表格四八七','公文1二3四5六7标题','章小一','项三号']) assert.ok(!knownStyle(x),x);
  for (const x of ['表格文字','章标题','标题一','表格5号','正文 小四']) assert.ok(knownStyle(x),x);
  for (const x of ['一八七三六三一一.二二八四','€211.35一、','一一八一一一五一三一一','1.1.1.1.1.1.1']) assert.ok(!isMark(x),x);
  assert.ok(isPageCode(' PAGE \\* MERGEFORMAT ')); assert.ok(isPageCode('=PAGE-1')); assert.ok(!isPageCode('PAGE \\* GB1 GB3 GB9 GB1 GB2 GB3 GB4'));
  const start = cpu(); for (const t of ['附录'.repeat(30)+'甲','附录附'.repeat(20)+'%1','%1章'+'附录'.repeat(28)+'甲']) { skeletonOf(t); isMark(t); } assert.ok(cpu()-start < 100,String(cpu()-start));
});

test('尺寸、线宽、图形路径中间夹的号码带不走，原来的尺寸还在',()=>{
  const shape = more => '<w:p>'+run('{{事项}}')+'<w:r><w:pict><v:rect id="a" style="width:90pt;height:20pt;margin-left:'+more[0]+'pt" strokeweight="'+more[1]+'pt" stroked="t"/><v:shape id="b" path="m,l,21600r21600,'+more[2]+'l21600,xe" style="width:90pt;height:20pt" stroked="t"/></w:pict></w:r></w:p>';
  const doc = more => { const r = build(shape(more)); assert.deepEqual(strays(r.q,r.c),[],more.join()); return r.part('word/document.xml'); };
  assert.match(doc(['9.25','1.5','21600']),/margin-left:9\.25pt.*strokeweight="1\.5pt".*path="m,l,21600r21600,21600l21600,xe"/);
  const out = doc(['9.213912348765','1.13912348765','2139123487651600']); assert.doesNotMatch(out,/13912348765/); assert.match(out,/margin-left:9\.2139pt.*strokeweight="1\.1391pt"/);
});

test('控件的标签和标题都认识又不一样的照标签；只有认不出名称的才拿别的名称去对标记',()=>{
  const at = (...names) => { const q = parseDocx(fixture(p('{{标题}}')+p('姓名：{{姓名}}')+p('电话：').replace('</w:p>',sdt(names[0],run('旧'),names[1])+'</w:p>')+p('{{正文}}'))), of = t => q.blocks.find(b => b.text.startsWith(t)).slots[0]; return [of('姓名'),of('电话')]; };
  let [a,b] = at('姓名','电话'); assert.equal(b.label,'电话'); assert.notEqual(a.key,b.key);
  [a,b] = at('姓名','Text1'); assert.equal(b.label,'姓名'); assert.equal(a.key,b.key);
  [a,b] = at('日期','电话'); assert.equal(b.label,'电话');
});

test('页码的指令断成几截的合成一截，成品里还是会变的页码',()=>{
  const field = codes => '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'+codes.map(x => x[0] === '<' ? x : '<w:r><w:instrText xml:space="preserve">'+x+'</w:instrText></w:r>').join('')+'<w:r><w:fldChar w:fldCharType="separate"/></w:r>'+run('3')+'<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
  const codes = list => { const r = build(p('{{正文}}'),{'word/footer1.xml':'<w:ftr '+ns+'>'+field(list)+'</w:ftr>'}); assert.deepEqual(strays(r.q,r.c),[]); return all(parseXml(r.part('word/footer1.xml')),'w:instrText').map(n => n.children.map(x => x.value).join('')); };
  assert.deepEqual(codes([' PAGE ']),[' PAGE ']); assert.deepEqual(codes([' PA','GE ']),[' PAGE ']); assert.deepEqual(codes([' P','AGE \\* MERGE','FORMAT ']),[' PAGE \\* MERGEFORMAT ']);
  // 算式中间套着页码的，前后两截不能合到一起。
  const inner = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PA</w:instrText></w:r><w:r><w:instrText>GE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'+run('4')+'<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  assert.deepEqual(codes([' ','= ',inner,' - ','1 ']),[' = ',' PAGE ',' - 1 ']);
});

test('没有定义的样式引用，叫什么名字都去掉；图形的种类不和图形重号',()=>{
  const r = build(p(long,'<w:pPr><w:pStyle w:val="GwtStyle1"/></w:pPr>'),{'word/styles.xml':styles(style('Main','标题','<w:rPr><w:b/><w:sz w:val="96"/></w:rPr>'))});
  assert.doesNotMatch(r.part('word/document.xml')+r.c.prototypes,/pStyle/); assert.match(r.part('word/styles.xml'),/w:styleId="GwtStyle1"/);
  for (const n of [1,2,3,4]) {
    const drawn = build('<w:p>'+run('{{事项}}')+'<w:r><w:pict><v:shapetype id="GwtShape'+n+'" coordsize="21600,21600" path="m,l,21600r21600,21600l21600,xe"/><v:shape id="a" type="#GwtShape'+n+'" style="width:90pt;height:20pt" stroked="t"/><v:line id="b" from="0,0" to="90pt,0"/></w:pict></w:r></w:p>'), doc = drawn.part('word/document.xml');
    const ids = [...doc.matchAll(/<v:\w+ [^>]*?\bid="([^"]*)"/g)].map(m => m[1]); assert.equal(ids.length,3); assert.equal(new Set(ids).size,3,ids.join()); assert.ok(doc.includes('type="#'+/<v:shapetype [^>]*\bid="([^"]*)"/.exec(doc)[1]+'"'));
  }
});

test('红头写着某个人、某件事的，照样留但列给用户看',()=>{
  for (const t of ['陈子函','梁思远文件','林青河信访材料','江月笙拟调入银行','沈青与赵明劳动争议仲裁申请书','关于王磊的处理决定书','方正县张三诉李四材料']) assert.ok(!plainHead(t),t);
  for (const t of ['示例市教育局文件','万宁市人民政府文件','方正县委办公室','江苏省财政厅','会议纪要','金华市文件']) assert.ok(plainHead(t),t);
});

test('连接词里的单字拼不出人名；「请各单位于」「印发给你们」照样留',()=>{
  const at = t => parseDocx(fixture(p('{{标题}}')+p(t)+p('{{正文}}'))).blocks[1].disposition;
  for (const t of ['联系人于元元，电话：{{联系电话}}','（联系人于月：{{联系电话}}）','请与项贵元联系，电话：{{联系电话}}','经办人向和：{{联系电话}}','由于向之报送{{材料}}','联系人贵月月{{联系电话}}']) assert.equal(at(t),'REVIEW',t);
  for (const t of ['请各单位于{{截止日期}}前报送。','现将{{文件名称}}印发给你们，请结合实际认真贯彻执行。','请于{{截止日期}}前报送我局','根据{{依据}}的有关规定和要求','{{金额}}元','{{年度}}年{{月份}}月{{日}}日']) assert.equal(at(t),'FIELD',t);
});

test('带单位的尺寸换算成常用写法，纸张、页边距、字号都在；去掉了的要提醒',()=>{
  const body = '<w:p><w:pPr><w:spacing w:line="28pt" w:lineRule="exact"/><w:ind w:firstLine="32pt"/></w:pPr>'+run('{{事项}}','<w:rPr><w:sz w:val="16pt"/></w:rPr>')+'</w:p>', page = (w,h) => '<w:sectPr><w:pgSz w:w="'+w+'" w:h="'+h+'"/><w:pgMar w:top="37mm" w:right="26mm" w:bottom="35mm" w:left="1.1in" w:header="0" w:footer="0" w:gutter="0"/><w:docGrid w:type="linesAndChars" w:linePitch="579" w:charSpace="4294961151"/></w:sectPr>';
  const r = build(body+page('210mm','29.7cm'),{'word/styles.xml':styles(style('a','16pt'))}), doc = r.part('word/document.xml');
  assert.match(doc,/<w:pgSz w:w="11906" w:h="16838"\/>/); assert.match(doc,/<w:pgMar w:top="2098" w:right="1474" w:bottom="1984" w:left="1584"/); assert.match(doc,/w:line="560"/); assert.match(doc,/w:firstLine="640"/); assert.match(doc,/<w:sz w:val="32"\/>/); assert.match(doc,/w:charSpace="-6145"/);
  assert.doesNotMatch(r.c.notes.join(),/认不出来/); assert.deepEqual(strays(r.q,r.c),[]);
  assert.match(build(body+page('约二十一厘米','16838')).c.notes.join(),/纸张大小的写法认不出来/);
});

test('八位的表格样式开关、双行合一都留着，编号重新起',()=>{
  const r = build('<w:tbl><w:tblPr><w:tblLook w:val="000004A0"/></w:tblPr><w:tr><w:tc>'+p('联系电话')+'</w:tc><w:tc>'+p('{{电话}}')+'</w:tc></w:tr></w:tbl><w:p>'+run('联系人：','<w:rPr><w:eastAsianLayout w:id="-1391234567" w:combine="1"/></w:rPr>')+run('{{联系人}}')+'</w:p>'), doc = r.part('word/document.xml');
  assert.match(doc,/<w:tblLook w:val="04A0"\/>/); assert.match(doc,/<w:eastAsianLayout w:id="1" w:combine="1"\/>/); assert.doesNotMatch(r.all,/1391234567/); assert.deepEqual(strays(r.q,r.c),[]);
});

test('红头写着某个人的劳模工作室、请假、事迹，列给用户看；怪字体名写多少遍都不慢',()=>{
  for (const t of ['王建国劳模创新工作室文件','李卫东先进事迹材料','李卫东示例大学请假审批表']) assert.ok(!plainHead(t),t);
  for (const t of ['万宁市人民政府考核表','方正县委办公室','示例大学请假审批表']) assert.ok(plainHead(t),t);
  for (const x of ['国标黑体-GB/T 2312','方正宋体S-超大字符集(SIP)','宋体简体简体']) assert.equal(knownFont(x),x);
  const start = cpu(); for (let i = 0; i < 1500; i++) knownFont('宋体'+'简体'.repeat(16)+i%10+'某'); assert.ok(cpu()-start < 300,String(cpu()-start));
});

test('闸：说是页码的一段，去掉页码和标点还有别的字的，拦下',()=>{
  const foot = t => ({'word/footer1.xml':'<w:ftr '+ns+'>'+p(t)+'</w:ftr>'}), made = t => { const q = parseDocx(fixture(p('{{标题}}')+p('{{正文}}'),foot(t))); return {...q,blocks:q.blocks.map(b => /footer/.test(b.part) ? {...b,disposition:'KEEP',role:'page'} : b)}; };
  for (const t of ['— 3 —','第3页','第 3 页 共 10 页']) { const q = made(t); assert.deepEqual(strays(q,compileTemplate(q)),[],t); }
  // 编译会先停下来；编译没拦住的，闸也拦。
  // 「第1页」和换成会变的页码以后写着的一样，整段对得上，只能靠「页码里不该有别的字」这一条拦。
  for (const page of ['第3页','第1页']) {
    const q = made(page), c = compileTemplate(q), r = {q,c,files:readZip(c.cleanDocx)}, bad = {...q,blocks:q.blocks.map(b => b.role === 'page' ? {...b,text:page+'陈晴'} : b)}, part = [...r.files.keys()].find(x => /footer\d*\.xml$/.test(x));
    assert.equal(strays(bad,touched(r,part,t => t.replace('</w:p>',run('陈晴')+'</w:p>'))).length,1,page);
  }
});
