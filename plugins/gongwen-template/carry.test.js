// 模板会带出去什么：正文以外的地方也不能留着旧内容。这些地方在核对卡上看不到，要逐个部件查。
import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync} from 'node:zlib';
import {fixture,ns,p,run} from './fixtures.js';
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
  const frame = Buffer.concat([seg(0xdb,Buffer.alloc(65,1)),seg(0xc0,Buffer.from([8,0,1,0,1,1,1,17,0])),seg(0xc4,Buffer.alloc(20,1)),seg(0xda,Buffer.from([1,1,0,0,63,0])),Buffer.from([1,2,0xff,0,3,0xff,0xd0,4])]);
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
test('落款那一节的页眉里有字段、保留的图片或文字时不并进正文，也不丢',()=>{
  const image = '<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="im"/></v:shape></w:pict></w:r></w:p>';
  const field = carried(twoSections(['',headed(1)],{1:p('{{收件单位}}')}));
  assert.equal(sections(field.product),2);
  assert.ok(labels(field.c).includes('收件单位') && text(field.product.get(MAIN)).includes('headerReference') && text(field.product.get('word/header1.xml')).includes('新填的内容'));
  assert.ok(field.c.notes.some(n => /落款会另起一页/.test(n)),field.c.notes.join());
  const words = carried(settle(twoSections(['',headed(1)],{1:p('内部资料')})));
  assert.equal(sections(words.product),2);
  assert.ok(words.says('内部资料'));
  const picture = twoSections(['',headed(1)],{1:image},{images:{'word/media/a.png':red,'word/_rels/header1.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+link('im','image','media/a.png')+'</Relationships>'}});
  // 没勾选的图片不留，照常并成一节；勾选了的不能丢。
  for (const keep of [false,true]) {
    const {product} = carried({...picture,images:picture.images.map(i => ({...i,keep}))});
    assert.deepEqual([sections(product),mediaOf(product).length],keep ? [2,1] : [1,0]);
  }
  // 两节的页眉一模一样，或者落款那一节的页眉是空的，照常合并。
  for (const parts of [{1:p('内部资料'),2:p('内部资料')},{1:p('内部资料'),2:'<w:p/>'}]) {
    const same = carried(settle(twoSections([headed(1),headed(2)],parts)));
    assert.equal(sections(same.product),1);
    assert.ok(same.says('内部资料'));
  }
});
test('哪一节都显示不出来的页眉页脚不带走，只在那里出现的字段不再要求填写',()=>{
  const parts = {1:p('示例市专用页眉'),2:p('{{收件单位}}')};
  for (const [type,end,settings,shown] of [['first','',undefined,false],['first','<w:titlePg/>',undefined,true],['even','',undefined,false],['even','','<w:evenAndOddHeaders/>',true],['even','','<w:evenAndOddHeaders w:val="0"/>',false]]) {
    const {c,product} = carried(settle(twoSections([headed(1),headed(1)+headed(2,type)],parts,{end,settings})));
    assert.equal(labels(c).includes('收件单位'),shown,type+end+settings);
    assert.equal([...product].some(([name,data]) => name.startsWith('word/header') && text(data).includes('GWT') || name === 'word/header2.xml'),shown,type+end+settings);
    assert.equal(c.notes.some(n => /「收件单位」/.test(n)),!shown);
  }
});
test('字段写在不会显示的页眉里时，成品如实说明没有覆盖；空出来的最后一节带着填好的页眉字段时留下',()=>{
  // 旧版保存的模板：页眉还在包里，没有哪一节引用它。
  const made = compileTemplate(twoSections(['',headed(1)],{1:p('{{收件单位}}')})), files = readZip(made.cleanDocx), values = Object.fromEntries(made.manifest.fields.map(f => [f.key,'新填的内容']));
  files.set(MAIN,Buffer.from(files.get(MAIN).toString().replace(/<w:headerReference[^>]*>/,'')));
  const cleanDocx = writeZip(files), render = more => renderDocument({...made,fields:values,bodyMarkdown:'新正文。',...more}).audit.requiredSlotsCovered;
  assert.deepEqual([render({}),render({cleanDocx,cleanHash:sha(cleanDocx)})],[true,false]);
  // 最后一节只有可以不填的附注。没填时这一节空着，页眉里的字段填了就要留下。
  const q = settle(twoSections(['',headed(1)],{1:p('{{收件单位}}')},{tail:p('{{附注}}')})), c = compileTemplate({...q,blocks:q.blocks.map(b => ({...b,slots:b.slots.map(s => s.key === 'note' ? {...s,required:false} : s)}))}), key = c.manifest.fields.find(f => f.label === '收件单位').key;
  const {docx,audit} = renderDocument({...c,fields:{title:'新标题',[key]:'市教研室'},bodyMarkdown:'新正文。'});
  assert.ok(audit.requiredSlotsCovered && sections(readZip(docx)) === 2);
});
test('样式名、编号里的字再长、重复再多也不卡；自己换出来的名字不再换第二次',()=>{
  const slow = '正文'.repeat(60)+'赵', count = '编号'.repeat(60)+'赵', dots = '.'.repeat(40000)+'赵甲%1.';
  const words = Array.from({length:20000},(_,i) => 'w'+i.toString(26).replace(/\d/g,d => 'qrstuvwxyz'[d])+'word').join(' '), long = Array.from({length:300},(_,i) => styled('Q'+i,'Quote Style Name Body Text '+i)).join('');
  const parsed = parseDocx(fixture(p('{{标题}}','<w:pPr><w:pStyle w:val="Slow"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>')+p(words)+p('{{正文}}'),{'word/styles.xml':'<w:styles '+ns+'>'+styled('Slow',slow)+styled('Own','模板样式 7')+long+'</w:styles>',
    'word/numbering.xml':'<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:lvlText w:val="'+count+'%1"/></w:lvl><w:lvl w:ilvl="1"><w:lvlText w:val="'+dots+'"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'},link('n','numbering','numbering.xml')));
  const start = performance.now(), {master} = carried({...parsed,blocks:parsed.blocks.map(b => b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b)}), took = performance.now()-start;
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
