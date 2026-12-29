// 模板会带出去什么：正文以外的地方也不能留着旧内容。这些地方在核对卡上看不到，要逐个部件查。
import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync,inflateSync} from 'node:zlib';
import {fixture,ns,p,run,cpu} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {cleanImage} from './lib/media.js';
import {readZip,writeZip} from './lib/zip.js';
import {sha256 as sha} from './lib/common.js';

const link = (id,type,target) => '<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type+'" Target="'+target+'"/>';
const text = data => Buffer.from(data).toString('latin1')+Buffer.from(data).toString();
/** 编译再写一份，返回母版、成品和单独保存的清单，方便一起查。 */
function carried(parsed) {
  const c = compileTemplate(parsed), docx = renderDocument({...c,fields:Object.fromEntries(c.manifest.fields.map(f => [f.key,'新填的内容'])),bodyMarkdown:c.manifest.flow ? '# 总体要求\n新正文。' : ''}).docx;
  const all = [readZip(c.cleanDocx),readZip(docx)], rest = JSON.stringify([c.manifest,c.bindings,c.prototypes]);
  return {c,master:all[0],product:all[1],says:word => all.some(files => [...files].some(([name,data]) => name.includes(word) || text(data).includes(word))) || rest.includes(word)};
}
const chunk = (type,data) => { const body = Buffer.concat([Buffer.from(type),data]), n = Buffer.alloc(4), crc = Buffer.alloc(4); n.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([n,body,crc]); };
const png = (rgb,...extra) => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n','latin1'),chunk('IHDR',Buffer.from([0,0,0,1,0,0,0,1,8,2,0,0,0])),...extra,chunk('IDAT',deflateSync(Buffer.from([0,...rgb]))),chunk('IEND',Buffer.alloc(0))]);
const red = png([255,0,0]), blue = png([0,0,255]), pixels = data => data.subarray(data.indexOf('IDAT')-4,data.indexOf('IEND')).toString('hex');
const mediaOf = files => [...files].filter(([name]) => name.startsWith('word/media/'));

test('一处图形引用两张图时，只带走勾选的那一张',()=>{
  const shape = attrs => '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata '+attrs+'/></v:shape></w:pict></w:r></w:p>', o = ' xmlns:o="urn:schemas-microsoft-com:office:office"';
  const make = attrs => parseDocx(fixture(p('{{标题}}')+shape(attrs)+p('{{正文}}'),{'word/media/a.png':red,'word/media/b.png':blue},link('one','image','media/a.png')+link('two','image','media/b.png')));
  for (const [attrs,choose,want] of [['r:id="one" r:pict="two"',[0],red],['r:id="one" o:relid="two"'+o,[1],blue],['r:id="one" o:relid="two"'+o,[0],red],['r:id="one" o:relid="two"'+o,[],null]]) {
    const parsed = make(attrs);
    parsed.images.forEach((image,i) => { image.keep = choose.includes(i); });
    const {master,product} = carried(parsed);
    for (const files of [master,product]) assert.deepEqual(mediaOf(files).map(([,data]) => pixels(data)),want ? [pixels(want)] : [],attrs+choose);
  }
});
test('保留的图片只带画面，不带作者、时间、说明，也不用原来的文件名',()=>{
  const noted = png([255,0,0],chunk('tEXt',Buffer.from('Author\0OLDauthor')),chunk('eXIf',Buffer.from('OLDexif')),chunk('tIME',Buffer.from([7,228,1,2,3,4,5])));
  const picture = id => '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="'+id+'"/></v:shape></w:pict></w:r></w:p>';
  const parsed = parseDocx(fixture(p('{{标题}}')+picture('one')+picture('two')+p('{{正文}}'),{'word/media/OLDfile13800001021.png':Buffer.concat([noted,Buffer.from('OLDtail')]),'word/media/bad.png':'x'},link('one','image','media/OLDfile13800001021.png')+link('two','image','media/bad.png')));
  parsed.images.forEach(image => { image.keep = true; });
  const {c,master,product,says} = carried(parsed);
  assert.ok(!says('OLD') && !says('13800001021'));
  for (const files of [master,product]) assert.deepEqual(mediaOf(files).map(([name,data]) => [name,pixels(data)]),[['word/media/image1.png',pixels(red)]]);
  // 读不通的图没法清干净，不带走，并告诉用户。
  assert.ok(c.notes.some(n => /1 张图片/.test(n)));
});
test('各种图片去掉附带信息以后，画面数据一个字节不变',()=>{
  const seg = (mark,data) => { const b = Buffer.from([0xff,mark,0,0]); b.writeUInt16BE(data.length+2,2); return Buffer.concat([b,data]); };
  const exif = turn => { const b = Buffer.from('4578696600004d4d002a000000080001011200030000000100000000000000004f4c44','hex'); b.writeUInt16BE(turn,24); return b; };
  const frame = Buffer.concat([seg(0xdb,Buffer.alloc(65,1)),seg(0xc0,Buffer.from([8,0,1,0,1,1,1,17,0])),seg(0xc4,Buffer.from([0,1,...Array(15).fill(0),5])),seg(0xda,Buffer.from([1,1,0,0,63,0])),Buffer.from([1,2,0xff,0,3,0xff,0xd0,4])]);
  const jfif = Buffer.concat([Buffer.from('JFIF\0'),Buffer.from([1,1,0,0,1,0,1,1,1,9,9,9])]);
  const jpeg = Buffer.concat([Buffer.from([0xff,0xd8]),seg(0xe0,jfif),seg(0xe1,exif(6)),seg(0xe1,Buffer.from('http://ns.adobe.com/xap/1.0/\0OLDxmp')),seg(0xed,Buffer.from('Photoshop 3.0\0OLDiptc')),seg(0xfe,Buffer.from('OLDcomment')),frame,Buffer.from([0xff,0xd9]),Buffer.from('OLDtail')]);
  const clean = cleanImage(jpeg,'jpg');
  assert.ok(!text(clean).includes('OLD') && clean.includes(frame));
  // 照片是横是竖靠拍摄信息里的方向，单独留下。
  assert.equal(clean.readUInt16LE(clean.indexOf('Exif')+24),6);
  assert.ok(!cleanImage(Buffer.concat([jpeg.subarray(0,2),seg(0xe1,exif(1)),frame]),'jpeg').includes('Exif'));
  const drawing = Buffer.from([0x2c,0,0,0,0,1,0,1,0,0,2,2,0x44,1,0]), sub = t => Buffer.concat([Buffer.from([t.length]),Buffer.from(t),Buffer.from([0])]);
  const head = Buffer.concat([Buffer.from('GIF89a'),Buffer.from([1,0,1,0,0x80,0,0,0,0,0,255,255,255])]), delay = Buffer.from([0x21,0xf9,4,0,9,0,0,0]), loop = Buffer.concat([Buffer.from([0x21,0xff,11]),Buffer.from('NETSCAPE2.0'),Buffer.from([3,1,0,0,0])]);
  const gif = Buffer.concat([head,loop,Buffer.from([0x21,0xfe]),sub('OLDcomment'),delay,drawing,Buffer.from([0x3b]),Buffer.from('OLDtail')]);
  assert.deepEqual(cleanImage(gif,'gif'),Buffer.concat([head,loop,delay,drawing,Buffer.from([0x3b])]));
  const bmp = Buffer.alloc(58);
  bmp.write('BM'); bmp.writeUInt32LE(54,10); bmp.writeUInt32LE(40,14); bmp.writeInt32LE(1,18); bmp.writeInt32LE(1,22); bmp.writeUInt16LE(1,26); bmp.writeUInt16LE(24,28); bmp.write('OLD',6); bmp.set([1,2,3],54);
  const plain = cleanImage(Buffer.concat([bmp,Buffer.from('OLDtail')]),'bmp');
  assert.ok(!text(plain).includes('OLD'));
  assert.deepEqual([plain.length,...plain.subarray(54,57)],[58,1,2,3]);
  for (const [data,kind] of [['x','png'],['GIF89a','gif'],['BM','bmp'],[red.subarray(0,40),'png'],[jpeg.subarray(0,30),'jpg'],[red,'jpg'],[red,'svg']]) assert.equal(cleanImage(Buffer.from(data),kind),null,kind);
});
const styled = (id,name,more = '') => '<w:style w:type="paragraph" w:customStyle="1" w:styleId="'+id+'"><w:name w:val="'+name+'"/>'+more+'<w:rPr><w:sz w:val="36"/></w:rPr></w:style>';
test('自建样式的名字、别名和编号里夹着旧内容的，换成没有含义的名字，引用一起改；普通样式名不动',()=>{
  const styles = '<w:styles '+ns+'>'+styled('S13800001111','旧样式赵甲专用','<w:aliases w:val="别名13900002222"/><w:next w:val="S13800001111"/>')+styled('Sub','公文 正文 Char1','<w:basedOn w:val="S13800001111"/>')+styled('a3','样式 仿宋_GB2312 三号 首行缩进:  2 字符')+'</w:styles>';
  const at = '<w:pPr><w:pStyle w:val="S13800001111"/></w:pPr>', parsed = parseDocx(fixture(p('{{标题}}',at)+p('{{正文}}',at),{'word/styles.xml':styles}));
  const {master,product,c,says} = carried(parsed);
  for (const word of ['赵甲','13800001111','13900002222','w:aliases']) assert.ok(!says(word),word);
  for (const files of [master,product]) {
    const xml = text(files.get('word/styles.xml')), id = /<w:style [^>]*w:styleId="(GwtStyle\d+)"/.exec(xml)?.[1];
    assert.ok(id);
    for (const place of ['<w:next w:val="'+id+'"/>','<w:basedOn w:val="'+id+'"/>','w:val="公文 正文 Char1"','w:val="样式 仿宋_GB2312 三号 首行缩进:  2 字符"']) assert.ok(xml.includes(place),place);
    assert.ok(text(files.get(MAIN)).includes('<w:pStyle w:val="'+id+'"/>') && c.prototypes.includes(id));
  }
});
test('英文样式名和来样原文重合的也换掉，通用的英文名不动',()=>{
  const styles = '<w:styles '+ns+'>'+styled('HuaxingBody','Huaxing Body')+styled('ListPara','List Paragraph 1')+'</w:styles>', at = '<w:pPr><w:pStyle w:val="HuaxingBody"/></w:pPr>';
  const parsed = parseDocx(fixture(p('{{标题}}',at)+p('HUAXING 集团有关情况说明。')+p('{{正文}}'),{'word/styles.xml':styles}));
  const {says,master} = carried({...parsed,blocks:parsed.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b)});
  assert.ok(!says('Huaxing') && text(master.get('word/styles.xml')).includes('List Paragraph 1'));
});
test('自动编号里夹着的旧文字去掉，只留编号用字；用不到的编号、字体、主题名不带走',()=>{
  const level = (i,words) => '<w:lvl w:ilvl="'+i+'"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="'+words+'"/></w:lvl>', kind = (id,...levels) => '<w:abstractNum w:abstractNumId="'+id+'"><w:name w:val="旧编号名"/>'+levels.join('')+'</w:abstractNum>', num = id => '<w:num w:numId="'+(id+1)+'"><w:abstractNumId w:val="'+id+'"/></w:num>';
  const numbering = '<w:numbering '+ns+'>'+kind(0,level(0,'旧编号赵甲13800001111第%1条'),level(1,'附件%1.%2：'),level(2,'甲发〔2023〕17号（%3）'))+kind(1,level(0,'没人用的钱乙%1'))+num(0)+num(1)+'</w:numbering>';
  const fonts = '<w:fonts '+ns+'><w:font w:name="仿宋"/><w:font w:name="孙丙专用字体"/></w:fonts>', theme = '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="李丁主题"><a:themeElements><a:clrScheme name="李丁配色"/></a:themeElements></a:theme>';
  const body = p('关于开展示例检查的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各单位：')+p('加强组织领导','<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>')+'<w:p>'+run('各单位要高度重视，认真抓好落实，确保取得实效。','<w:rPr><w:rFonts w:eastAsia="仿宋"/></w:rPr>')+'</w:p>';
  const parsed = parseDocx(fixture(body,{'word/numbering.xml':numbering,'word/fontTable.xml':fonts,'word/theme/theme1.xml':theme},link('n','numbering','numbering.xml')+link('f','fontTable','fontTable.xml')+link('t','theme','theme/theme1.xml')));
  const {c,master,says} = carried({...parsed,blocks:parsed.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b)});
  for (const word of ['赵甲','13800001111','钱乙','旧编号名','孙丙','李丁']) assert.ok(!says(word),word);
  const xml = text(master.get('word/numbering.xml'));
  assert.ok(xml.includes('w:val="第%1条"') && xml.includes('w:val="附件%1.%2："') && xml.includes('w:val="（%3）"'),xml);
  const defined = master.get('word/numbering.xml').toString();
  assert.deepEqual([defined.match(/<w:abstractNum /g).length,defined.match(/<w:num /g).length],[1,1]);
  assert.ok(text(master.get('word/fontTable.xml')).includes('仿宋'));
  assert.ok(c.notes.some(n => /自动编号里/.test(n)));
});
test('编辑权限、作者、修订编号和打印机设置都不带走，不留没有编号的空壳',()=>{
  const body = '<w:p w:rsidR="00AB12CD" w14:paraId="0ABCDEF1" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">'+run('{{标题}}')+'</w:p><w:permStart w:id="1" w:ed="owner.chen@example.org"/><w:p>'+'<w:permStart w:id="2" w:edGrp="everyone"/>'+run('{{正文}}')+'<w:permEnd w:id="2"/></w:p><w:permEnd w:id="1"/><w:p><w:r><w:pict><v:line from="0,0" to="440pt,0" class="OLDclass" target="OLDtarget" style="position:absolute"/></w:pict></w:r></w:p>';
  const zip = readZip(fixture(body,{'word/printerSettings/printerSettings1.bin':'abc'},link('ps','printerSettings','printerSettings/printerSettings1.bin')));
  zip.set(MAIN,Buffer.from(zip.get(MAIN).toString().replace('</w:sectPr>','<w:printerSettings r:id="ps"/></w:sectPr>')));
  const {master,product,says} = carried(parseDocx(writeZip(zip)));
  for (const word of ['owner.chen','w:perm','w:rsid','paraId','printerSettings','OLD']) assert.ok(!says(word),word);
  // 以前保存的模板里已经带着的，写成品时去掉。
  const old = compileTemplate(parseDocx(fixture(p('{{标题}}')+p('{{正文}}')))), files = readZip(old.cleanDocx);
  files.set(MAIN,Buffer.from(files.get(MAIN).toString().replace('<w:body>','<w:body><w:permStart w:id="1" w:ed="owner.chen@example.org"/>').replace('</w:sectPr>','<w:printerSettings/></w:sectPr>').replace(/(<w:sectPr>)/,'<w:permEnd w:id="1"/>$1')));
  assert.ok(master && product);
  const cleanDocx = writeZip(files), docx = renderDocument({...old,cleanDocx,cleanHash:sha(cleanDocx),fields:{title:'新标题'},bodyMarkdown:'新正文。'}).docx;
  assert.doesNotMatch(readZip(docx).get(MAIN).toString(),/w:perm|printerSettings/);
});
// 正文一节、落款一节，两节的页边距不同。heads 是两节各自的页眉引用，parts 是各个页眉的内容。
const twoSections = (heads,parts,{end = '',settings,images = {},rels = '',tail = p('{{落款}}')+p('{{日期}}')} = {}) => {
  const size = left => '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="'+left+'"/>', headers = Object.fromEntries(Object.entries(parts).map(([n,body]) => ['word/header'+n+'.xml','<w:hdr '+ns+'>'+body+'</w:hdr>']));
  const zip = readZip(fixture(p('{{标题}}')+p('{{正文}}')+'<w:p><w:pPr><w:sectPr>'+heads[0]+size(1200)+'</w:sectPr></w:pPr></w:p>'+tail,{...headers,...images,...(settings ? {'word/settings.xml':'<w:settings '+ns+'>'+settings+'</w:settings>'} : {})},Object.keys(parts).map(n => link('h'+n,'header','header'+n+'.xml')).join('')+(settings ? link('set','settings','settings.xml') : '')+rels));
  zip.set(MAIN,Buffer.from(zip.get(MAIN).toString().replace(/<w:sectPr>(?:<w:headerReference[^>]*>)?<w:pgMar w:top="2222"\/>/,'<w:sectPr>'+heads[1]+size(2000)+end)));
  return parseDocx(writeZip(zip));
};
const headed = (n,type = 'default') => '<w:headerReference w:type="'+type+'" r:id="h'+n+'"/>', settle = q => ({...q,blocks:q.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:b.part === MAIN ? 'REMOVE' : 'KEEP',slots:[]} : b)});
const sections = files => files.get(MAIN).toString().match(/<w:sectPr/g).length, labels = c => c.manifest.fields.map(f => f.label);
test('页眉只写在落款那一节，里面有字段、保留的图片或文字时，正文这一节直接用上，不丢也不另起一页',()=>{
  const image = '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="im"/></v:shape></w:pict></w:r></w:p>';
  const field = carried(twoSections(['',headed(1)],{1:p('{{收件单位}}')}));
  assert.equal(sections(field.product),1);
  assert.ok(labels(field.c).includes('收件单位') && text(field.product.get(MAIN)).includes('headerReference') && text(field.product.get('word/header1.xml')).includes('新填的内容'));
  // 第一页就看得到：正文写得短，不一定有第二页。
  assert.doesNotMatch(field.product.get(MAIN).toString(),/w:titlePg/);
  const words = carried(settle(twoSections(['',headed(1)],{1:p('内部资料')})));
  assert.equal(sections(words.product),1);
  assert.ok(words.says('内部资料'));
  const picture = twoSections(['',headed(1)],{1:image},{images:{'word/media/a.png':red,'word/_rels/header1.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+link('im','image','media/a.png')+'</Relationships>'}});
  // 没勾选的图片不留，照常并成一节；勾选了的不能丢。
  for (const keep of [false,true]) {
    const {product} = carried({...picture,images:picture.images.map(i => ({...i,keep}))});
    assert.deepEqual([sections(product),mediaOf(product).length],[1,keep ? 1 : 0]);
  }
  // 两节的页眉一模一样，或者落款那一节的页眉是空的，照常合并。
  for (const parts of [{1:p('内部资料'),2:p('内部资料')},{1:p('内部资料'),2:'<w:p/>'}]) {
    const same = carried(settle(twoSections([headed(1),headed(2)],parts)));
    assert.equal(sections(same.product),1);
    assert.ok(same.says('内部资料'));
  }
});
test('页眉里的旧文字清掉以后留一个空段，软件不会自己补一段带横线的页眉样式',()=>{
  const q = twoSections([headed(1),headed(1)],{1:p('旧单位旧规程')}), {product} = carried({...q,blocks:q.blocks.map(b => b.part === MAIN ? b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b : {...b,disposition:'REMOVE',slots:[]})});
  assert.match(text(product.get('word/header1.xml')),/<w:hdr[^>]*><w:p\/><\/w:hdr>/);
});
test('哪一节都显示不出来的页眉页脚不带走，只在那里出现的字段不再要求填写',()=>{
  const parts = {1:p('示例市专用页眉'),2:p('{{收件单位}}')};
  for (const [type,end,settings,shown] of [['first','',undefined,false],['first','<w:titlePg/>',undefined,false],['even','',undefined,false],['even','','<w:evenAndOddHeaders/>',true],['even','','<w:evenAndOddHeaders w:val="0"/>',false]]) {
    const {c,product} = carried(settle(twoSections([headed(1),headed(1)+headed(2,type)],parts,{end,settings})));
    assert.equal(labels(c).includes('收件单位'),shown,type+end+settings);
    assert.equal([...product].some(([name,data]) => name.startsWith('word/header') && text(data).includes('GWT') || name === 'word/header2.xml'),shown,type+end+settings);
    assert.equal(c.notes.some(n => /「收件单位」/.test(n)),!shown);
  }
});
test('空出来的最后一节带着填好的页眉字段时，字段还在',()=>{
  // 最后一节只有可以不填的附注。没填时这一节空着，页眉里的字段填了就要留下。
  const q = settle(twoSections(['',headed(1)],{1:p('{{收件单位}}')},{tail:p('{{附注}}')})), c = compileTemplate({...q,blocks:q.blocks.map(b => ({...b,slots:b.slots.map(s => s.key === 'note' ? {...s,required:false} : s)}))}), key = c.manifest.fields.find(f => f.label === '收件单位').key;
  const {docx} = renderDocument({...c,fields:{title:'新标题',[key]:'市教研室'},bodyMarkdown:'新正文。'});
  assert.equal(sections(readZip(docx)),1);
  assert.ok(text(readZip(docx).get('word/header1.xml')).includes('市教研室'));
});
test('样式名、编号里的字再长、重复再多也不卡；自己换出来的名字不再换第二次',()=>{
  const slow = '正文'.repeat(60)+'赵', count = '编号'.repeat(60)+'赵', dots = '.'.repeat(40000)+'赵甲%1.';
  const words = Array.from({length:20000},(_,i) => 'w'+i.toString(26).replace(/\d/g,d => 'qrstuvwxyz'[d])+'word').join(' '), long = Array.from({length:300},(_,i) => styled('Q'+i,'Quote Style Name Body Text '+i)).join('');
  const parsed = parseDocx(fixture(p('{{标题}}','<w:pPr><w:pStyle w:val="Slow"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>')+p(words)+p('{{正文}}'),{'word/styles.xml':'<w:styles '+ns+'>'+styled('Slow',slow)+styled('Own','模板样式 7')+long+'</w:styles>',
    'word/numbering.xml':'<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:lvlText w:val="'+count+'%1"/></w:lvl><w:lvl w:ilvl="1"><w:lvlText w:val="'+dots+'"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'},link('n','numbering','numbering.xml')));
  const start = cpu(), {master} = carried({...parsed,blocks:parsed.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b)}), took = cpu()-start;
  assert.ok(took < 3000,'用了 '+Math.round(took)+' 毫秒');
  const xml = master.get('word/styles.xml').toString();
  assert.ok(!xml.includes('赵') && xml.includes('模板样式 7'));
  assert.ok(!master.get('word/numbering.xml').toString().includes('赵'));
});
test('来样里本来就没写关系编号的链接、图表不拦保存，去掉后不留空壳',()=>{
  const dml = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
  const line = '<w:p><w:r><w:drawing><wp:inline '+dml+'><wp:extent cx="5000000" cy="0"/><wp:docPr id="1" name="line"><a:hlinkClick tooltip="OLDtip"/></wp:docPr><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvCnPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5000000" cy="0"/></a:xfrm><a:prstGeom prst="line"/></wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const chart = '<w:p><w:r><w:drawing><wp:inline '+dml+'><wp:extent cx="5000000" cy="900000"/><wp:docPr id="2" name="chart"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="ch"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const {product,says} = carried(parseDocx(fixture(p('{{标题}}')+line+chart+p('{{正文}}'),{'word/charts/chart1.xml':'<c:chartSpace '+dml+'/>'},link('ch','chart','charts/chart1.xml'))));
  assert.ok(!says('OLDtip') && !says('hlinkClick') && !says('c:chart'));
  assert.equal(product.get(MAIN).toString().match(/<w:drawing>/g)?.length,1);
});
test('扩展名和实际格式对不上的图片照样保留；只在不显示的页眉里的图片说明没有保留',()=>{
  const picture = id => '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="'+id+'"/></v:shape></w:pict></w:r></w:p>';
  const wrong = parseDocx(fixture(p('{{标题}}')+picture('one')+p('{{正文}}'),{'word/media/a.gif':red},link('one','image','media/a.gif')));
  wrong.images.forEach(image => { image.keep = true; });
  assert.deepEqual(mediaOf(carried(wrong).product).map(([name,data]) => [name,pixels(data)]),[['word/media/image1.png',pixels(red)]]);
  const hidden = settle(twoSections([headed(1),headed(1)+headed(2,'first')],{1:p('内部资料'),2:picture('im')},{images:{'word/media/a.png':red,'word/_rels/header2.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+link('im','image','media/a.png')+'</Relationships>'}}));
  hidden.images.forEach(image => { image.keep = true; });
  const {c,product} = carried(hidden);
  assert.equal(mediaOf(product).length,0);
  assert.ok(c.notes.some(n => /1 张图片只在不会显示的页眉页脚里/.test(n)),c.notes.join());
});
// 下面几条来自最后一轮复审。
const colours = (more = []) => {
  // 一份最小的颜色配置：128 字节的头、标签表，后面是各标签的内容。
  const tags = [['cprt','text\0\0\0\0OLDcopyright 13800001111\0'],['desc','desc\0\0\0\0\0\0\0\x05OLDd\0'],['rXYZ','XYZ \0\0\0\0'+'\0\0\x83\x04'.repeat(3)],['dmnd','mluc\0\0\0\0\0\0\0\x01\0\0\0\x0cenUSOLDmaker'],['priv','zzzz\0\0\0\0OLDprivate'],...more];
  let at = 132+tags.length*12;
  const table = Buffer.alloc(4+tags.length*12), bodies = [];
  table.writeUInt32BE(tags.length);
  tags.forEach(([name,body],i) => {
    const data = Buffer.from(body,'latin1'), padded = Buffer.concat([data,Buffer.alloc((4-data.length%4)%4)]);
    table.write(name,4+i*12,'latin1'); table.writeUInt32BE(at,8+i*12); table.writeUInt32BE(data.length,12+i*12);
    bodies.push(padded); at += padded.length;
  });
  const out = Buffer.concat([Buffer.alloc(128),table,...bodies]);
  out.writeUInt32BE(out.length,0); out.write('mntrRGB XYZ ',12); out.write('acsp',36);
  return out;
};
const app2 = (icc,seq = 1,total = 1) => { const body = Buffer.concat([Buffer.from('ICC_PROFILE\0'),Buffer.from([seq,total]),icc]), h = Buffer.from([0xff,0xe2,0,0]); h.writeUInt16BE(body.length+2,2); return Buffer.concat([h,body]); };
const smallJpeg = (...more) => Buffer.concat([Buffer.from([0xff,0xd8]),...more,Buffer.from([0xff,0xc0,0,11,8,0,1,0,1,1,1,17,0,0xff,0xda,0,8,1,1,0,0,63,0,1,2,0xff,0xd9])]);
test('图片颜色配置里的版权、描述、设备文字清掉，颜色数据不动；读不通的颜色配置不带',()=>{
  const icc = colours(), kept = Buffer.from('XYZ \0\0\0\0'+'\0\0\x83\x04'.repeat(3),'latin1'), ok = data => { assert.ok(!text(data).includes('OLD') && !text(data).includes('13800001111')); return data; };
  const jpeg = ok(cleanImage(smallJpeg(app2(icc)),'jpeg'));
  assert.ok(jpeg.includes(kept) && jpeg.includes('ICC_PROFILE'));
  // 颜色配置太大时分成几段存。
  assert.ok(ok(cleanImage(smallJpeg(app2(icc.subarray(0,200),1,2),app2(icc.subarray(200),2,2)),'jpeg')).includes(kept));
  const withIcc = data => png([255,0,0],chunk('iCCP',Buffer.concat([Buffer.from('OLDname\0\0'),deflateSync(data)])));
  const clean = cleanImage(withIcc(icc),'png'), at = clean.indexOf('iCCP');
  const inner = ok(inflateSync(clean.subarray(at+4+5,at+4+clean.readUInt32BE(at-4))));
  assert.ok(inner.includes(kept) && inner.readUInt32BE(0) === inner.length);
  assert.equal(pixels(clean),pixels(withIcc(icc)));
  for (const broken of [Buffer.from('OLDbroken'),Buffer.concat([Buffer.alloc(128),Buffer.from('cprtOLDtel 13800001111')])]) for (const data of [cleanImage(withIcc(broken),'png'),cleanImage(smallJpeg(app2(broken)),'jpeg')]) assert.ok(!ok(data).includes('ICC_PROFILE') && !data.includes('iCCP'));
});
test('图片里规定了长度的地方，多出来的不带走；和图片类型对不上的、和文字指到同一段的颜色标签也不带',()=>{
  const seg = (mark,...x) => { const data = Buffer.concat(x.map(y => Buffer.from(y))), h = Buffer.from([0xff,mark,0,0]); h.writeUInt16BE(data.length+2,2); return Buffer.concat([h,data]); };
  // 调色方式那一段只有十二个字节有规定，里面的版本、标志也不照抄。
  const adobe = cleanImage(smallJpeg(seg(0xee,'Adobe',[0,100,79,76,68,49,1],'OLDname 13800001111')),'jpeg');
  assert.ok(!text(adobe).includes('OLD') && !text(adobe).includes('13800001111')); assert.deepEqual([...adobe.subarray(adobe.indexOf('Adobe'),adobe.indexOf('Adobe')+12)],[...Buffer.from('Adobe'),0,100,0,0,0,0,1]);
  // 算术编码的照片 Word 本来就不显示，读不通，整张不带。
  assert.equal(cleanImage(smallJpeg(seg(0xcc,'OLDname')),'jpeg'),null);
  // 文字标签和颜色标签指到同一段的，整个配置不要。
  const shared = colours([['gXYZ','XYZ \0\0\0\0'+'\0\0\x83\x04'.repeat(3)]]), entry = [...Array(shared.readUInt32BE(128)).keys()].map(i => 132+i*12), at = name => entry.find(i => shared.toString('latin1',i,i+4) === name);
  shared.copy(shared,at('cprt')+4,at('gXYZ')+4,at('gXYZ')+12); shared.write('OLDn',shared.readUInt32BE(at('gXYZ')+4)+4,'latin1');
  assert.ok(!cleanImage(smallJpeg(app2(shared)),'jpeg').includes('ICC_PROFILE')); assert.ok(cleanImage(smallJpeg(app2(colours())),'jpeg').includes('ICC_PROFILE'));
  // 彩色图的透明色规定是六个字节，写成一长串的不是透明色。
  assert.ok(!cleanImage(png([255,0,0],chunk('tRNS',Buffer.from('OLDname'))),'png').includes('OLDname')); assert.ok(cleanImage(png([255,0,0],chunk('tRNS',Buffer.from([0,255,0,0,0,0]))),'png').includes('tRNS'));
});
test('老式 BMP 的高度没有负数，又高又窄的图不会被截短',()=>{
  const b = Buffer.alloc(26+768+50000*4,7);
  b.write('BM'); b.writeUInt32LE(b.length,2); b.writeUInt32LE(794,10); b.writeUInt32LE(12,14); b.writeUInt16LE(1,18); b.writeUInt16LE(50000,20); b.writeUInt16LE(1,22); b.writeUInt16LE(8,24);
  assert.equal(cleanImage(b,'bmp').length,b.length);
});
test('图片的关系编号、样式开关的各种写法、潜在样式名、字体别名、编号里的英文都不带出旧内容',()=>{
  const id = 'OldName_13800003123.png', picture = '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="'+id+'"/></v:shape></w:pict></w:r></w:p>';
  const styles = on => '<w:styles '+ns+'><w:latentStyles w:count="2"><w:lsdException w:name="owner_13800007777"/><w:lsdException w:name="Old Name"/><w:lsdException w:name="Medium Shading 1 Accent 6"/></w:latentStyles>'+styled('OldNameBody','OldName Body').replace('w:customStyle="1"','w:customStyle="'+on+'"').replace('<w:rPr>','<w:rPr><w:rFonts w:ascii="黑体" w:hAnsi="楷体" w:eastAsia="仿宋" w:cs="Times"/>')+'</w:styles>';
  const fonts = '<w:fonts '+ns+'><w:font w:name="仿宋"><w:altName w:val="王小星专用13800008888"/></w:font><w:font w:name="楷体"><w:altName w:val="华文楷体"/></w:font><w:font w:name="黑体"><w:altName w:val="王小星"/></w:font><w:font w:name="Times"><w:altName w:val="Times New Roman"/></w:font></w:fonts>';
  // 编号引用里另写了一遍命名空间的，也要认得出来。
  const listed = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:val="4"/></w:numPr></w:pPr>';
  const numbering = '<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="OldName-%1."/></w:lvl><w:lvl w:ilvl="1"><w:lvlText w:val="Table %2"/></w:lvl></w:abstractNum><w:num w:numId="4"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
  for (const on of ['1','true','on']) {
    const look = '<w:pPr><w:pStyle w:val="OldNameBody"/></w:pPr>';
    const parsed = parseDocx(fixture(p('关于开展示例检查的通知',look.replace('</w:pPr>','<w:jc w:val="center"/></w:pPr>'))+p('各单位：')+picture+p('为做好有关工作，现将有关事项通知如下，请认真抓好落实。')+p('一、加强组织领导',listed)+p('由 OldName 负责的具体事项另行通知，格式见 Table 一项，字体用 Times New Roman。'),{'word/styles.xml':styles(on),'word/fontTable.xml':fonts,'word/numbering.xml':numbering,['word/media/'+id]:red},link(id,'image','media/'+id)+link('f','fontTable','fontTable.xml')+link('n','numbering','numbering.xml')));
    parsed.images.forEach(image => { image.keep = true; });
    const {c,master,product,says} = carried({...parsed,blocks:parsed.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b)});
    for (const word of ['OldName','Old Name','13800003123','13800007777','13800008888','王小星']) assert.ok(!says(word),on+word);
    assert.equal(mediaOf(product).length,1);
    assert.ok(master.get('word/styles.xml').toString().includes('Medium Shading 1 Accent 6') && master.get('word/fontTable.xml').toString().includes('华文楷体') && master.get('word/fontTable.xml').toString().includes('Times New Roman'));
    assert.match(master.get('word/numbering.xml').toString(),/<w:num w:numId="1">/);
    assert.match(master.get('word/numbering.xml').toString(),/w:lvlText w:val="%1\.".*w:lvlText w:val="Table %2"/);
    assert.ok(c.notes.some(n => /自动编号里.*OldName/.test(n)));
  }
});
test('一处图形引用几张图时，每个引用各记各的：页眉不会因为备用图相同就当成一样，第五百张也不会漏',()=>{
  const o = ' xmlns:o="urn:schemas-microsoft-com:office:office"', two = (a,b) => '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="'+a+'" o:relid="'+b+'"'+o+'/></v:shape></w:pict></w:r></w:p>';
  const rels = (...xs) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+xs.map(([id,file]) => link(id,'image','media/'+file)).join('')+'</Relationships>', green = png([0,255,0]);
  const q = twoSections([headed(1),headed(2)],{1:two('a','s'),2:two('a','s')},{images:{'word/media/a1.png':red,'word/media/a2.png':blue,'word/media/a0.png':green,'word/_rels/header1.xml.rels':rels(['a','a1.png'],['s','a0.png']),'word/_rels/header2.xml.rels':rels(['a','a2.png'],['s','a0.png'])}});
  q.images.forEach(image => { image.keep = true; });
  // 前后两节的页眉各有各的图：第一页照前一节，后面各页照后一节。
  const {product,c} = carried(q);
  assert.equal(sections(product),1);
  assert.deepEqual(mediaOf(product).map(([,data]) => pixels(data)).sort(),[red,blue,green].map(pixels).sort());
  assert.deepEqual(c.dropped,[]);
  const one = '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="x"/></v:shape></w:pict></w:r></w:p>';
  const many = parseDocx(fixture(p('{{标题}}')+one.repeat(499)+two('b','c')+p('{{正文}}'),{'word/media/x.png':green,'word/media/b.png':red,'word/media/c.png':blue},link('x','image','media/x.png')+link('b','image','media/b.png')+link('c','image','media/c.png')));
  many.images.forEach(image => { image.keep = image.id === 'img500'; });
  assert.deepEqual(mediaOf(carried(many).product).map(([,data]) => pixels(data)),[pixels(red)]);
});
test('合节以后只在第二页起才显示的字段、被后一节沿用的页眉，都不会丢',()=>{
  const at = left => '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="'+left+'"/>', end = (x,more = '') => '<w:p><w:pPr><w:sectPr>'+more+x+'</w:sectPr></w:pPr></w:p>';
  const doc = (body,last) => { const zip = readZip(fixture(body,{'word/header1.xml':'<w:hdr '+ns+'>'+p('{{登记机关}}')+'</w:hdr>'},link('h1','header','header1.xml'))); zip.set(MAIN,Buffer.from(zip.get(MAIN).toString().replace(/<w:sectPr>(?:<w:headerReference[^>]*>)?<w:pgMar w:top="2222"\/>/,'<w:sectPr>'+last))); return parseDocx(writeZip(zip)); };
  const front = p('{{标题}}')+p('{{正文}}'), close = p('{{落款}}')+p('{{日期}}');
  // 页眉只在落款那一节：合起来以后第一页也要看得到这一栏。
  const same = carried(doc(front+end(at(1440))+close,headed(1)+at(1440)));
  assert.equal(sections(same.product),1);
  assert.doesNotMatch(same.product.get(MAIN).toString(),/w:titlePg/);
  // 第三节沿用第二节的页眉。
  const third = carried(doc(front+end(at(1200))+close+end(at(1800),headed(1))+p('{{附送单位}}'),at(2000)));
  assert.ok(labels(third.c).includes('登记机关') && third.product.has('word/header1.xml'));
  assert.ok(!third.c.notes.some(n => /不会显示/.test(n)));
});
test('不显示的页眉去掉以后，它的必填也不留在同名字段上',()=>{
  const q = twoSections(['',headed(1)+headed(2,'even')],{1:p('内部资料'),2:p('{{抄送机关}}')},{tail:p('{{落款}}')+p('{{日期}}')+p('抄送：区办公室。')});
  const cc = parsed => compileTemplate(settle(parsed)).manifest.fields.find(f => f.key === 'cc');
  assert.equal(cc(q).required,false);
});
test('落款、日期都留空时，末节页眉里的固定文字和图片照样留着；只有页码的不留',()=>{
  const image = '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="im"/></v:shape></w:pict></w:r></w:p>', rels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+link('im','image','media/a.png')+'</Relationships>';
  const made = (header,images = {},end = '') => {
    const q = settle(twoSections(['',headed(1)],{1:header},{images,end})), blocks = q.blocks.map(b => ({...b,slots:b.slots.map(s => /^(?:signer|date)$/.test(s.key) ? {...s,required:false} : s)})), c = compileTemplate({...q,images:q.images.map(i => ({...i,keep:true})),blocks});
    return readZip(renderDocument({...c,fields:{title:'新标题'},bodyMarkdown:'新正文。'}).docx);
  };
  for (const files of [made(p('内部资料')),made(image,{'word/media/a.png':red,'word/_rels/header1.xml.rels':rels})]) assert.ok(sections(files) === 1 && files.get(MAIN).toString().includes('headerReference'));
  // 落款那一节分栏、只有页码的，照正文那一节。
  assert.equal(sections(made('<w:p><w:fldSimple w:instr=" PAGE ">'+run('2')+'</w:fldSimple></w:p>',{},'<w:cols w:num="2" w:space="425"/>')),1);
});
