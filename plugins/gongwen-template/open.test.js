import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateRawSync} from 'node:zlib';
import {fixture,ns,p,run} from './fixtures.js';
import {MAIN,parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {pick} from './lib/review.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';

// 各家办公软件存得出来的写法都要能打开、能保存、能写作，旧内容和域指令不残留。
const mark=type=>'<w:r><w:fldChar w:fldCharType="'+type+'"/></w:r>';
const instr=t=>'<w:r><w:instrText xml:space="preserve">'+t+'</w:instrText></w:r>';
const field=(code,shown)=>mark('begin')+instr(code)+(shown===undefined?'':mark('separate')+(shown&&!shown.startsWith('<')?run(shown):shown))+mark('end');
const simple=(code,shown)=>'<w:fldSimple w:instr="'+code+'">'+(shown?run(shown):'')+'</w:fldSimple>';
const para=(inner,props='')=>'<w:p>'+(props&&'<w:pPr>'+props+'</w:pPr>')+inner+'</w:p>';
const brk='<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const head=p('市办〔2023〕17号')+p('关于开展工作的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各单位：');
const words='为做好有关工作，经研究，现将有关事项通知如下，请各单位认真抓好落实。';
const tail=p('某办公室')+p('2023年12月3日');
const letter=(body='')=>head+p(words)+body+tail;
const story=(kind,inner)=>['word/'+kind+'1.xml','<w:'+(kind==='header'?'hdr':'ftr')+' '+ns+'>'+inner+'</w:'+(kind==='header'?'hdr':'ftr')+'>'];
const link=(id,type,target)=>'<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type+'" Target="'+target+'"/>';
const paper=(body,header='',footer='')=>fixture(body,Object.fromEntries([...(header?[story('header',header)]:[]),...(footer?[story('footer',footer)]:[])]),
  (header&&link('hd','header','header1.xml'))+(footer&&link('ft','footer','footer1.xml')));
const texts=parsed=>parsed.blocks.map(b=>b.text);
const data=bytes=>[...readZip(bytes)].filter(([k])=>!k.includes('media')).map(([,b])=>b.toString()).join('\n');
const settle=parsed=>({...parsed,blocks:parsed.blocks.map(b=>b.disposition==='REVIEW'?{...b,disposition:'REMOVE',slots:[]}:b)});
/** 打开、保存、写作走一遍，返回识别结果和成品。 */
function whole(bytes) {
  const parsed=parseDocx(bytes), master=compileTemplate(settle(parsed)), {fields,flow}=master.manifest;
  const {docx}=renderDocument({...master,fields:Object.fromEntries(fields.map(f=>[f.key,'新内容'])),bodyMarkdown:flow?'新正文。':''});
  return {parsed,master:data(master.cleanDocx),made:data(docx),docx};
}
const secret=/private|internal|王五|C:|Users|张三/;

// 以下是外壳和编码的写法。
const main=(edit,extra={})=>{const files=readZip(paper(letter(),p('某市办公室'),para(field(' PAGE ','1'))));files.set(MAIN,edit(files.get(MAIN).toString()));for(const [k,v] of Object.entries(extra)) files.set(k,v);return writeZip(files);};
const expect=['市办〔2023〕17号','关于开展工作的通知','各单位：',words,'某办公室','2023年12月3日'];
const same=(bytes,name)=>{const {parsed,made}=whole(bytes);assert.deepEqual(texts(parsed).filter(Boolean).slice(0,6),expect,name);assert.doesNotMatch(made,/为做好有关工作/,name);return {parsed,made};};
test('双字节、国标编码和带控制字符的文件都能读',()=>{
  const wide=(x,big)=>{const b=Buffer.from('\ufeff'+x,'utf16le');return big?b.swap16():b;};
  same(main(x=>wide('<?xml version="1.0" encoding="UTF-16"?>'+x)),'小端');
  same(main(x=>wide(x,true)),'大端');
  same(main(x=>'<?xml version="1.0" encoding="gb2312"?>'+x),'声明写错');
  const gbk=main(x=>{const s='<?xml version="1.0" encoding="GBK"?>'+x, codes=new Map();const decoder=new TextDecoder('gb18030');
    for(let a=0x81;a<0xff;a++) for(let b=0x40;b<0xff;b++) if(b!==0x7f){const c=decoder.decode(Buffer.from([a,b]));if(c.length===1&&!codes.has(c)) codes.set(c,[a,b]);}
    return Buffer.from([...s].flatMap(c=>c.charCodeAt(0)<128?[c.charCodeAt(0)]:codes.get(c)));});
  same(gbk,'国标');
  same(main(x=>x.replace('为做好','为\u0007做\u000b好').replace('各单位','&#x1F;各&#0;单位')+'\0\0'),'控制字符');
  assert.equal(textOf(parseXml('<a>&#xD83D;&#xDE00;</a>')),'😀');
  same(main(x=>x.replace('<w:body>','<!-- a -- b --><w:body>').replace('各单位：','各单位]]>').replace('各单位]]>','各单位：')),'注释');
});
test('换了前缀、省略前缀和“严格”格式的文件都能读，尺寸换算成常用单位',()=>{
  const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  same(main(x=>x.replaceAll('w:','ns0:').replace('xmlns:w=','xmlns:ns0=')),'换前缀');
  same(main(x=>x.replaceAll('w:','ns0:').replace('xmlns:w=','xmlns:w="urn:other" xmlns:ns0=').replace('<ns0:body>','<ns0:body xmlns:w="urn:more">')),'前缀另有他用');
  same(main(x=>x.replace(/<(\/?)w:/g,'<$1').replace('<document ','<document xmlns="'+W+'" ')),'省略前缀');
  const files=readZip(main(x=>x)), swap=s=>s.replaceAll('http://schemas.openxmlformats.org/wordprocessingml/2006/','http://purl.oclc.org/ooxml/wordprocessingml/')
    .replaceAll('http://schemas.openxmlformats.org/officeDocument/2006/','http://purl.oclc.org/ooxml/officeDocument/');
  for(const [k,v] of files) files.set(k,swap(v.toString()).replace('w:top="2222"','w:top="72pt"').replace('<w:jc w:val="center"/>','<w:spacing w:line="28.5pt"/><w:ind w:start="1cm"/><w:jc w:val="end"/><w:rPr><w:sz w:val="22pt"/></w:rPr>'));
  const {parsed,made}=same(writeZip(files),'严格');
  const doc=parsed.docs.get(MAIN), attr=(name,key)=>all(doc,name)[0].attrs[key];
  assert.equal(attr('w:pgMar','w:top'),'1440');
  assert.equal(attr('w:spacing','w:line'),'570');
  assert.equal(attr('w:ind','w:left'),'567');
  assert.equal(attr('w:jc','w:val'),'right');
  assert.equal(attr('w:sz','w:val'),'44');
  assert.doesNotMatch(made,/purl/);
});
test('图形用了少见的前缀时，红线和位置照样留下',()=>{
  const line='<w:p><w:r><w:drawing><d:anchor xmlns:d="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><d:positionH relativeFrom="page"><d:posOffset>120</d:posOffset></d:positionH>'+
    '<d:positionV relativeFrom="page"><d:posOffset>360</d:posOffset></d:positionV><d:extent cx="99" cy="0"/><graphic xmlns="http://schemas.openxmlformats.org/drawingml/2006/main"><graphicData uri="x"><wps:wsp/></graphicData></graphic></d:anchor></w:drawing></w:r></w:p>';
  const {made}=whole(fixture(head+line+p(words)+tail));
  assert.match(made,/<wp:anchor[^>]*>.*<wp:posOffset>120<\/wp:posOffset>.*<wp:posOffset>360<\/wp:posOffset>.*<a:graphic /);
});
const renamed=(map,edit=x=>x)=>{const files=readZip(main(x=>x)), out=new Map();
  for(const [k,v] of files){let s=v.toString();for(const [a,b] of Object.entries(map)) s=s.replaceAll(a.slice(5),b.replace(/^word\//,''));out.set(map[k]??k,edit(s,k));}
  return writeZip(out);};
test('部件换了名字也按关系找到：正文、页眉、页脚和样式',()=>{
  const {made}=same(renamed({'word/document.xml':'word/document2.xml','word/_rels/document.xml.rels':'word/_rels/document2.xml.rels','word/header1.xml':'word/header_a.xml','word/footer1.xml':'word/Footer-1.xml','word/styles.xml':'word/styles2.xml'}),'改名');
  assert.match(made,/<w:hdr[ >]/);
  assert.match(made,/instrText[^>]*> PAGE /);
  assert.match(made,/w:styleId="Local"/);
  // 换目录后，相对路径和绝对路径都要对上。
  const files=readZip(main(x=>x)), moved=new Map();
  for(const [k,v] of files) moved.set(k.replace(/^word\//,'content/'),v.toString().replace('Target="word/document.xml"','Target="/content/document.xml"').replaceAll('/word/','/content/'));
  same(writeZip(moved),'换目录');
  same(main(x=>x,{'word/_rels/document.xml.rels':readZip(main(x=>x)).get('word/_rels/document.xml.rels').toString().replace('</Relationships>',link('styles','theme','theme/theme1.xml')+'</Relationships>')}),'编号重复');
});
/** 按需要改动压缩包的写法，内容不变。 */
function repack(files,{big=false,name=x=>Buffer.from(x),flags=0x800,localFlags=flags,tail=Buffer.alloc(0),extra=[]}={}) {
  const local=[],central=[];let offset=0;
  const u16=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b;},u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
  const list=[...files,...extra];
  for(const [key,value] of list){
    const path=Buffer.isBuffer(key)?key:name(key),raw=Buffer.from(value),body=deflateRawSync(raw),crc=u32(crc32(raw));
    const sizes=big?[u32(0xffffffff),u32(0xffffffff)]:[u32(body.length),u32(raw.length)];
    const long=big?Buffer.concat([u16(1),u16(16),u64(raw.length),u64(body.length)]):Buffer.alloc(0);
    const longer=big?Buffer.concat([u16(1),u16(24),u64(raw.length),u64(body.length),u64(offset)]):Buffer.alloc(0);
    const front=Buffer.concat([u32(0x04034b50),u16(45),u16(localFlags),u16(8),u32(0),crc,...sizes,u16(path.length),u16(long.length),path,long,body]);
    central.push(Buffer.concat([u32(0x02014b50),u16(45),u16(45),u16(flags),u16(8),u32(0),crc,...sizes,u16(path.length),u16(longer.length),u16(0),u16(0),u16(0),u32(0),u32(big?0xffffffff:offset),path,longer]));
    local.push(front);offset+=front.length;
  }
  const directory=Buffer.concat(central);
  const far=big?Buffer.concat([u32(0x06064b50),u64(44),u16(45),u16(45),u32(0),u32(0),u64(list.length),u64(list.length),u64(directory.length),u64(offset),
    u32(0x07064b50),u32(0),u64(offset+directory.length),u32(1)]):Buffer.alloc(0);
  const end=Buffer.concat([u32(0x06054b50),u16(0),u16(0),u16(big?0xffff:list.length),u16(big?0xffff:list.length),u32(big?0xffffffff:directory.length),u32(big?0xffffffff:offset),u16(0)]);
  return Buffer.concat([...local,directory,far,end,tail]);
}
test('压缩包的各种写法都能读：大文件格式、反斜杠、国标文件名、末尾多出字节、前后标志不一致',()=>{
  const files=readZip(main(x=>x)), gbk=Buffer.from([0xcd,0xbc,0xc6,0xac,0x2e,0x74,0x78,0x74]);
  same(repack(files),'原样');
  same(repack(files,{big:true}),'大文件格式');
  same(repack(files,{name:x=>Buffer.from(x.replaceAll('/','\\'))}),'反斜杠');
  same(repack(files,{name:x=>Buffer.from('/'+x)}),'开头斜杠');
  same(repack(files,{flags:0,extra:[[gbk,'x'],['__MACOSX/._a:b','x'],['../x','x']]}),'国标和不规范的多余文件');
  same(repack(files,{tail:Buffer.from('\r\n</html>')}),'末尾多出字节');
  same(repack(files,{localFlags:0}),'标志不一致');
  same(repack(new Map([...files].map(([k,v])=>[k==='[Content_Types].xml'?'[content_types].xml':k==='_rels/.rels'?'_RELS/.rels':k,v]))),'大小写');
  assert.throws(()=>parseDocx(repack(files,{flags:0x801})),{code:'INVALID_ZIP',message:/加了密/});
  assert.throws(()=>parseDocx(repack(files).subarray(0,-9)),{code:'INVALID_ZIP',message:/损坏/});
});
test('名称过长的控件、很深的嵌套和很多图片都不拦',()=>{
  const control='<w:sdt><w:sdtPr><w:alias w:val="'+'很长的说明'.repeat(20)+'"/></w:sdtPr><w:sdtContent>'+p('控件里的内容')+'</w:sdtContent></w:sdt>';
  assert.ok(texts(whole(fixture(letter(control))).parsed).includes('控件里的内容'));
  const deep='<w:sdt><w:sdtContent>'.repeat(120)+p('很深')+'</w:sdtContent></w:sdt>'.repeat(120);
  assert.ok(texts(parseDocx(fixture(letter(deep)))).includes('很深'));
  const styles=Array.from({length:200},(_,i)=>'<w:style w:type="paragraph" w:styleId="S'+i+'"><w:name w:val="S'+i+'"/>'+(i?'<w:basedOn w:val="S'+(i-1)+'"/>':'')+'</w:style>').join('');
  parseDocx(fixture(letter(),{'word/styles.xml':'<w:styles '+ns+'>'+styles+'</w:styles>'}));
  const pictures=Array.from({length:600},()=>para('<w:r><w:pict><v:shape style="width:9pt"><v:imagedata r:id="im"/></v:shape></w:pict></w:r>')).join('');
  const parsed=parseDocx(fixture(letter()+pictures,{'word/media/a.png':'x'},link('im','image','media/a.png')));
  assert.equal(parsed.images.length,500);
  assert.ok(parsed.warnings.some(w=>/图片太多/.test(w)));
  assert.doesNotMatch(data(compileTemplate(settle(parsed)).cleanDocx),/imagedata/);
  const encoded=parseDocx(fixture(letter()+pictures.slice(0,pictures.indexOf('</w:p>')+6),{'word/media/图 1.png':'x'},link('im','image','media/%E5%9B%BE%201.png')));
  assert.equal(encoded.images.length,1);
});
