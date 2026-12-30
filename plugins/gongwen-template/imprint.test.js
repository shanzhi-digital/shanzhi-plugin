// 版记：不管来样用哪种办法画线，成品里都是行的边框，字到哪里线就到哪里；没填的那一行和它的线一起去掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import {agree,fixture,ns,p,run} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument,sampleValueForSlot} from './lib/ooxml-renderer.js';
import {humanOnly} from './lib/common.js';
import {strokes} from './lib/graphics.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';
import {imprintOf,sunk} from './test-support.js';
import {change} from './lib/edit.js';
import {checkTemplate} from './lib/verify.js';

const size = n => '<w:rPr><w:sz w:val="'+n+'"/></w:rPr>', para = (text,{props='',fmt=size(32),inner=''}={}) => '<w:p><w:pPr>'+props+'</w:pPr>'+(text ? run(text,fmt) : '')+inner+'</w:p>';
const right = '<w:jc w:val="right"/>', page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>';
const head = para('关于历史事项的通知',{props:'<w:jc w:val="center"/>',fmt:size(44)})+para('各有关单位：')+para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',{props:'<w:ind w:firstLine="640"/>'})+para('示例市教育局',{props:right})+para('2026年10月7日',{props:right});
const cc = '抄送：示例市财政局。', print = '示例市教育局办公室　　　2026年10月7日印发', CC = '抄送：区委办公室。', PRINT = '云溪区应急管理局办公室2027年1月15日印发';
const field = (key,label,b) => ({disposition:'FIELD',role:key,slots:[{key,label,start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]});
function write(tail, values = {}, decide = () => undefined, styles = '') {
  const zip = readZip(fixture(head+tail,styles ? {'word/styles.xml':'<w:styles '+ns+'>'+styles+'</w:styles>'} : {}));
  zip.set(MAIN,zip.get(MAIN).toString().replace('<w:pgMar w:top="2222"/>',page));
  const parsed = parseDocx(writeZip(zip)), blocks = parsed.blocks.map(b => ({...b,...(decide(b) || (/^抄送/.test(b.text) ? field('cc','抄送',b) : /印发$/.test(b.text) ? field('print_info','印发机关和日期',b) : b.disposition === 'REVIEW' ? {disposition:'REMOVE',slots:[]} : {}))}));
  const docx = renderDocument({...compileTemplate({...parsed,blocks}),fields:{title:'关于开展冬季安全检查的通知',addressee:'各镇人民政府：',signer:'云溪区应急管理局',date:'2027年1月15日',cc:CC,print_info:PRINT.replace('2027','　2027'),...values},bodyMarkdown:'新正文第一段。'}).docx;
  return child(child(parseXml(readZip(docx).get(MAIN)),'w:document'),'w:body').children.filter(n => n.attrs);
}
const spaces = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"';
const wsp = (frame='',ln='',prst='line') => '<wps:wsp><wps:spPr>'+frame+'<a:prstGeom prst="'+prst+'"/>'+ln+'</wps:spPr></wps:wsp>';
const anchor = (rel,y,inner=wsp(),cy=0) => '<w:r><w:drawing '+spaces+'><wp:anchor><wp:positionV relativeFrom="'+rel+'"><wp:posOffset>'+y+'</wp:posOffset></wp:positionV><wp:extent cx="5600000" cy="'+cy+'"/><a:graphic><a:graphicData>'+inner+'</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const vml = (y,extra='') => '<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:line style="position:absolute;margin-left:0;margin-top:'+y+'pt;width:440pt;height:0pt">'+extra+'</v:line></w:pict></w:r>';
const under = n => para('',{inner:'<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">'+' '.repeat(n)+'</w:t></w:r>'}), blanks = n => para('').repeat(n);
const drawings = list => list.flatMap(n => [...all(n,'w:drawing'),...all(n,'w:pict')]).length, borders = list => all(list.findLast(n => n.name === 'w:tbl'),'w:tcBorders').flatMap(n => n.children);

test('版记的线不管怎么画，都改成行的边框，条数和先后照来样',()=>{
  const all3 = '—'+CC+'—'+PRINT+'—', group = '<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5600000" cy="400000"/><a:chOff x="0" y="1000"/><a:chExt cx="5600000" cy="800000"/></a:xfrm></wpg:grpSpPr>'+[1000,801000].map(y => wsp('<a:xfrm><a:off x="0" y="'+y+'"/><a:ext cx="5600000" cy="0"/></a:xfrm>')).join('')+'</wpg:wgp>';
  const made = {
    按段落摆的直线:para(cc,{inner:anchor('paragraph',12700)})+para(print,{inner:anchor('paragraph',12700)+anchor('paragraph',400000)}),
    三条都挂在最后一行:para(cc)+para(print,{inner:vml(-22)+vml(1)+vml(30)+vml(688)}),
    按页面摆的直线:para(cc)+para(print,{inner:anchor('page',9600000)+anchor('page',9100000)+anchor('page',9350000)}),
    段落边框:para(cc,{props:'<w:pBdr><w:top w:val="single" w:sz="8"/><w:bottom w:val="single" w:sz="4"/></w:pBdr>'})+para(print,{props:'<w:pBdr><w:bottom w:val="single" w:sz="8"/></w:pBdr>'}),
    带下划线的空格:under(40)+para(cc,{fmt:'<w:rPr><w:u w:val="single"/></w:rPr>'})+para(print,{fmt:'<w:rPr><w:u w:val="single"/></w:rPr>'})
  };
  for (const [name,tail] of Object.entries(made)) {
    const list = write(blanks(2)+tail);
    assert.equal(imprintOf(list),all3,name);
    assert.equal(drawings(list),0,name);
    assert.equal(list.flatMap(n => all(n,'w:u')).length,0,name);
  }
  // 几条线组合成一个图形。
  const grouped = write(blanks(2)+para(print,{inner:anchor('page',9200000,group,400000)}));
  assert.deepEqual([imprintOf(grouped),drawings(grouped)],['—'+PRINT+'—',0]);
  // 上下两段边框一样，合成一个框，中间没有线。
  const box = {props:'<w:pBdr><w:top w:val="single"/><w:bottom w:val="single"/></w:pBdr>'};
  assert.equal(imprintOf(write(para(cc,box)+para(print,box))),'—'+CC+PRINT+'—');
  // 来样没有线的，成品也没有。
  assert.equal(imprintOf(write(blanks(2)+para(cc)+para(print))),CC+PRINT);
});
test('同一份内容用六种画法各写一份，成品的版记一个样',()=>{
  const cell = t => '<w:tr><w:tc><w:tcPr><w:tcW w:w="9026" w:type="dxa"/></w:tcPr>'+para(t)+'</w:tc></w:tr>', table = place => '<w:tbl><w:tblPr>'+place+'<w:tblBorders><w:top w:val="single" w:sz="6"/><w:bottom w:val="single" w:sz="6"/><w:insideH w:val="single" w:sz="6"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="9026"/></w:tblGrid>'+cell(cc)+cell(print)+'</w:tbl>'+para('');
  const edge = '<w:pBdr><w:top w:val="single" w:sz="6"/><w:between w:val="single" w:sz="6"/><w:bottom w:val="single" w:sz="6"/></w:pBdr>', dash = para('—'.repeat(28));
  const made = {
    段落边框:para(cc,{props:edge})+para(print,{props:edge}), 普通表格:table(''), 浮动表格:table('<w:tblpPr w:vertAnchor="text" w:horzAnchor="page" w:tblpX="1600" w:tblpY="7200"/>'),
    图形线:para(cc,{inner:anchor('paragraph',12700)})+para(print,{inner:anchor('paragraph',12700)+anchor('paragraph',400000)}), 旧图形:para(cc,{inner:vml(1)})+para(print,{inner:vml(1)+vml(30)}), 字符线:dash+para(cc)+dash+para(print)+dash
  };
  for (const [name,tail] of Object.entries(made)) for (const [values,want] of [[{},'—'+CC+'—'+PRINT+'—'],[{print_info:''},'—'+CC+'—'],[{cc:''},'—'+PRINT+'—'],[{cc:'',print_info:''},'']]) {
    const list = write(blanks(8)+tail,values,b => /^—+$/.test(b.text) ? {disposition:'KEEP',slots:[]} : undefined);
    assert.equal(imprintOf(list),want,name);
    if (want) assert.deepEqual([sunk(list),borders(list).map(n => n.attrs['w:sz']).join()],[true,Array(want.split('—').length-1).fill('6').join()],name);
    assert.ok(!list.some(n => /—{4}/.test(textOf(n))) && !drawings(list),name);
  }
});
test('线的粗细和颜色照来样；画得有点斜的线不会变粗',()=>{
  const list = write(para(print,{inner:anchor('paragraph',12700,wsp('','<a:ln w="19050"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:ln>'))+anchor('paragraph',400000,wsp(),57150)}));
  assert.deepEqual(borders(list).map(n => [n.name,n.attrs['w:sz'],n.attrs['w:color']]),[['w:top','12','333333'],['w:bottom','6','auto']]);
  // 扁的矩形，高度就是粗细；老式画法的粗细写在里面。方框、画着别的东西的不是线。
  const of = xml => strokes(child(parseXml(xml.replace('<w:r>','<w:r '+ns+'>')),'w:r').children[0]).map(l => [l.from,Math.round(l.y),l.attrs['w:sz']]);
  assert.deepEqual(of(anchor('page',127000,wsp('','','rect'),12700)),[['page',200,'8']]);
  assert.deepEqual(of(vml(10,'<v:stroke weight="1.5pt"/>')),[['',200,'12']]);
  assert.deepEqual(of(anchor('page',127000,wsp('','','rect'),900000)),[]);
});
test('版记的字离上下两条线一样远，不压着下面的线；折成几行的行与行照来样的行距',()=>{
  const roomy = '<w:spacing w:line="560" w:lineRule="exact"/>', gap = (list, re) => child(child(all(list.findLast(n => n.name === 'w:tbl'),'w:p').find(p => re.test(textOf(p))),'w:pPr'),'w:spacing').attrs, pick = a => ['before','after','line','lineRule'].map(key => a['w:'+key]);
  const made = (values, re = /抄送/) => gap(write(blanks(2)+para(cc,{props:roomy,inner:anchor('paragraph',12700)})+para(print,{props:roomy,inner:anchor('paragraph',12700)}),values),re);
  // 16 磅的字写在 28 磅一行里，字自己占 22.4 磅，多出来的上下各 2.8 磅。
  assert.deepEqual(pick(made({})),['56','56','448','exact']);
  // 来样把字提升几磅躲开线的，平分以后不再提升。
  assert.equal(all(write(blanks(2)+para(print,{props:roomy,inner:anchor('paragraph',12700)}).replaceAll('<w:rPr>','<w:rPr><w:position w:val="12"/>')).findLast(n => n.name === 'w:tbl'),'w:position').length,0);
  // 机关靠左、日期靠右的一行，中间隔着右对齐的制表位，不算两行。
  assert.deepEqual(pick(made({},/印发/)),['56','56','448','exact']);
  assert.deepEqual(pick(made({cc:'抄送：'+'区委办公室，'.repeat(8)+'区政协办公室。'})),['0','56','560','exact']);
});
test('版记靠空行推下去、浮动、按页面摆线的，成品贴着页底；紧跟正文的照来样',()=>{
  const line = {inner:anchor('paragraph',12700)}, table = props => '<w:tbl><w:tblPr>'+props+'</w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>'+para(print)+'</w:tc></w:tr></w:tbl>'+para('');
  assert.equal(sunk(write(blanks(8)+para(print,line))),true);
  assert.equal(sunk(write(blanks(2)+para(print,line))),false);
  // 空行写着「编号 0」的就是没有编号；空行和版记之间隔着一行附注的，也是推下去的。
  const numbered = id => para('',{props:'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="'+id+'"/></w:numPr>'}).repeat(8), note = b => /^信息公开/.test(b.text) ? field('note','附注',b) : undefined, open = para('信息公开选项：主动公开');
  assert.equal(sunk(write(numbered(0)+para(print,line))),true);
  assert.deepEqual([8,2].map(n => sunk(write(blanks(n)+open+para(print,line),{note:'信息公开选项：依申请公开'},note))),[true,false]);
  // 这一行归到要清掉的旧内容里也一样，看写的是什么。正文最后一句、日期不是附注。
  const old = words => sunk(write(blanks(8)+para(words)+para(print,line),{},b => b.text === words ? {disposition:'REMOVE',role:'appendix',slots:[]} : undefined));
  assert.deepEqual(['（此件公开发布）','联系人：张三','现将有关事项通知如下，请认真执行。'].map(old),[true,true,false]);
  assert.equal(sunk(write(para('',{inner:'<w:r><w:br w:type="page"/></w:r>'})+para(print,line))),true);
  assert.equal(sunk(write(blanks(8)+table(''))),true);
  assert.equal(sunk(write(para(cc)+para(print,{inner:anchor('page',9600000)}))),true);
  // 按段落往下挪的，正文一长就掉出页面，不再这么写。
  const list = write(table('<w:tblpPr w:vertAnchor="text" w:horzAnchor="page" w:tblpX="1600" w:tblpY="7200"/>')), place = all(list.findLast(n => n.name === 'w:tbl'),'w:tblpPr')[0].attrs;
  assert.deepEqual([sunk(list),place['w:tblpY']],[true,undefined]);
  // 表格后面留着的那一段压到最小，也不留推位置的空行。
  const long = write(blanks(12)+para(print,line)+blanks(3)), at = long.findIndex(n => n.name === 'w:tbl');
  assert.deepEqual([textOf(long[at-1]),long.length-at],['2027年1月15日',3]);
});
test('贴着版记、离落款隔着几行的一行，跟着版记到页底，线还在它下面',()=>{
  const line = {inner:anchor('paragraph',12700)}, open = '信息公开选项：主动公开', NOTE = '信息公开选项：依申请公开', note = b => b.text === open ? field('note','附注',b) : undefined, two = (above,gap = 0) => blanks(above)+para(open)+blanks(gap)+para(cc,line)+para(print,line);
  const made = (above,gap,values = {}) => write(two(above,gap),{note:NOTE,...values},note), texts = list => all(list.findLast(n => n.name === 'w:tbl') || {children:[]},'w:tr').map(textOf);
  for (const [above,gap] of [[8,0],[3,1]]) assert.deepEqual(texts(made(above,gap)),[NOTE,CC,PRINT],above+' '+gap);
  assert.equal(imprintOf(made(8,0)),NOTE+'—'+CC+'—'+PRINT);
  // 紧跟着落款的、和版记隔开几行的，还在原来的地方。
  for (const [above,gap] of [[1,0],[2,0],[8,2]]) assert.deepEqual(texts(made(above,gap)),[CC,PRINT],above+' '+gap);
  // 落款自己贴着版记的不算。
  assert.deepEqual(texts(write(blanks(8)+para('2026年10月8日')+para(cc,line)+para(print,line),{},b => b.text === '2026年10月8日' ? field('date','日期',b) : undefined)).length,2);
  // 两条线都按各自的段落往下量，估出来落在同一处的，前一条在上面那一行下面。
  const drawn = blanks(8)+para(open,{inner:anchor('paragraph',500000)})+para(print,{inner:anchor('paragraph',372745)});
  assert.equal(imprintOf(write(drawn,{note:NOTE},note)),NOTE+'—'+PRINT+'—');
  // 没填的那一行不留；抄送、印发都没填的，只剩这一行，不留线。
  assert.deepEqual(texts(made(8,0,{note:''})),[CC,PRINT]);
  const only = made(8,0,{cc:'',print_info:''});
  assert.deepEqual([texts(only),borders(only)],[[NOTE],[]]);
});
test('没填抄送的，那一行和它的线去掉；都没填的整块去掉，不留线、不留空行',()=>{
  const three = blanks(8)+para(cc,{inner:anchor('paragraph',12700)})+para(print,{inner:anchor('paragraph',12700)+anchor('paragraph',400000)});
  assert.equal(imprintOf(write(three,{cc:''})),'—'+PRINT+'—');
  assert.equal(imprintOf(write(three,{print_info:''})),'—'+CC+'—');
  const none = write(three,{cc:'',print_info:''});
  assert.deepEqual([none.some(n => n.name === 'w:tbl'),drawings(none),textOf(none.at(-2))],[false,0,'2027年1月15日']);
});
test('版记本来就是表格的也重新写：两格并成一行，一格里几段的分成几行，清掉的几行不留空行',()=>{
  const cell = (inner,w,borders='') => '<w:tc><w:tcPr><w:tcW w:w="'+w+'" w:type="dxa"/>'+(borders ? '<w:tcBorders>'+borders+'</w:tcBorders>' : '')+'</w:tcPr>'+inner+'</w:tc>', rows = (props,...list) => '<w:tbl><w:tblPr>'+props+'</w:tblPr><w:tblGrid><w:gridCol w:w="6000"/><w:gridCol w:w="3000"/></w:tblGrid>'+list.map(r => '<w:tr>'+r+'</w:tr>').join('')+'</w:tbl>'+para('');
  const grid = '<w:tblBorders><w:top w:val="single" w:sz="8"/><w:bottom w:val="single" w:sz="8"/><w:insideH w:val="single" w:sz="4"/></w:tblBorders>';
  const two = rows(grid,cell(para(cc),9000),cell(para('示例市教育局办公室'),6000)+cell(para('2026年10月7日印发',{props:right}),3000));
  assert.deepEqual([imprintOf(write(two)),borders(write(two)).map(n => n.attrs['w:sz'])],['—'+CC+'—'+PRINT+'—',['8','4','8']]);
  assert.equal(all(write(two).findLast(n => n.name === 'w:tbl'),'w:tc').length,2);
  assert.equal(all(write(two).findLast(n => n.name === 'w:tbl'),'w:tab').filter(n => n.attrs['w:val'] === 'right').length,1);
  // 抄送分几行填的，表格里也是一行一段。
  const lined = write(two,{cc:CC+'\n区总工会。'},b => /^抄送/.test(b.text) ? {...field('cc','抄送',b),slots:[{...field('cc','抄送',b).slots[0],kind:'cell'}]} : undefined);
  assert.equal(all(all(lined.findLast(n => n.name === 'w:tbl'),'w:tr')[0],'w:p').length,2);
  const one = rows(grid,cell(para(cc)+para('各人民团体。')+para('示例市财政局。')+para(print),9000));
  assert.equal(imprintOf(write(one)),'—'+CC+PRINT+'—');
  assert.equal(imprintOf(write(one,{cc:''})),'—'+PRINT+'—');
  // 线写在表格样式里的也认得。
  const styled = write(rows('<w:tblStyle w:val="grid"/>',cell(para(print),9000)),{},undefined,'<w:style w:type="table" w:styleId="grid"><w:name w:val="grid"/><w:tblPr>'+grid+'</w:tblPr></w:style>');
  assert.equal(imprintOf(styled),'—'+PRINT+'—');
});
test('印发一行前面有空格的，旧单位名称一个字也不剩，日期照样靠右',()=>{
  for (const lead of ['  ','　']) {
    const text = lead+print+'   ', decide = b => /印发/.test(b.text) ? {disposition:'FIELD',role:'print_info',slots:[{key:'print_info',label:'印发机关和日期',start:lead.length,end:lead.length+print.length,kind:'single',required:false,policy:'user_only'}]} : undefined;
    const list = write(blanks(2)+para(text,{inner:anchor('paragraph',12700)}),{},decide), p = all(list.findLast(n => n.name === 'w:tbl'),'w:p')[0];
    assert.equal(textOf(p),lead+PRINT);
    assert.equal(all(p,'w:tab')[0].attrs['w:pos'],String(9026-320));
    assert.equal(write(blanks(2)+para(text),{print_info:''},decide).some(n => n.name === 'w:tbl'),false);
  }
});
test('印发一行不靠「印发」两个字认：只写「印」的、什么都不写的，日期一样靠右；没有日期的一行照来样',()=>{
  const tabs = text => { const list = write(blanks(2)+para(text,{inner:anchor('paragraph',12700)}),{},b => b.text === text ? field('print_info','印发机关和日期',b) : undefined); return all(all(list.findLast(n => n.name === 'w:tbl'),'w:p')[0],'w:tab').filter(n => n.attrs['w:val'] === 'right').length; };
  assert.deepEqual(['示例市教育局办公室　　　2026年10月7日印','示例市教育局办公室　　　2026年10月7日','示例市教育局办公室　　　二〇二六年十月七日','示例市教育局办公室印发'].map(tabs),[1,1,1,0]);
  // 居中写、中间一长串空格的，年份没写全、用星号代替的也认得。
  const wide = write(blanks(2)+para('示例市教育局办公室　　　　　202*年*月*日印',{props:'<w:jc w:val="center"/>',inner:anchor('paragraph',12700)}),{},b => /办公室/.test(b.text) ? field('print_info','印发机关和日期',b) : undefined);
  assert.equal(all(all(wide.findLast(n => n.name === 'w:tbl'),'w:p')[0],'w:tab').filter(n => n.attrs['w:val'] === 'right').length,1);
});
test('落款和版记排在同一页，版记不单独占一页',()=>{
  const line = {inner:anchor('paragraph',12700)};
  for (const gap of [1,8]) {
    const list = write(blanks(gap)+para(print,line)), at = list.findIndex(n => n.name === 'w:tbl'), from = list.findIndex(n => textOf(n) === '新正文第一段。');
    assert.ok(from > 0 && list.slice(from,at).every(n => all(n,'w:keepNext').length === 1),gap+' '+list.map(textOf).join('|'));
    // 表格后面那一小段几乎不占高度，版记正好排到页底时不会被挤到下一页，多出一张白纸。
    assert.deepEqual(all(list[at+1],'w:spacing').map(n => [n.attrs['w:line'],n.attrs['w:lineRule']]),[['1','exact']]);
  }
});
test('第一行的段前空白留在版记上面，线还在这一行字的上面；大半行字带下划线的也是线',()=>{
  const line = (side,extra) => ({props:'<w:pBdr><w:'+side+' w:val="single" w:sz="8"/></w:pBdr>'+extra}), list = write(para(cc,line('top','<w:spacing w:before="900" w:after="900"/>'))+para(print,line('bottom','<w:spacing w:before="900"/>')));
  assert.equal(imprintOf(list),'—'+CC+PRINT+'—');
  const at = list.findIndex(n => n.name === 'w:tbl'), space = n => all(n,'w:spacing')[0].attrs;
  assert.equal(space(list[at-1])['w:line'],'900');
  assert.deepEqual(all(list[at],'w:spacing').map(n => [n.attrs['w:before'],n.attrs['w:after']]),[['0','0'],['0','0']]);
  // 两个字的栏目名没有下划线，后面的内容有。
  const ruled = '<w:rPr><w:u w:val="single"/></w:rPr>', most = write(under(40)+para('抄送：',{inner:run('示例市财政局。',ruled)})+para(print,{fmt:ruled}));
  assert.equal(imprintOf(most),'—'+CC+'—'+PRINT+'—');
  // 上面清掉的那一行带下划线，它的下划线是版记最上面那条线。
  const open = write(para('信息公开选项：主动公开　　　　　　',{fmt:ruled})+para(print,{fmt:ruled}),{},b => /公开/.test(b.text) ? {disposition:'REMOVE',role:'appendix',slots:[]} : undefined);
  assert.equal(imprintOf(open),'—'+PRINT+'—');
  // 只有几个字带下划线的，不是线。
  assert.equal(imprintOf(write(para('抄送：示例市财政局、教育局、',{inner:run('公安局。',ruled)})+para(print))),CC+PRINT);
});
test('版记不另起一页：前面的分页、单独成节的都去掉，宽度跟着最后所在的那一节',()=>{
  const line = {inner:anchor('paragraph',12700)}, page = right => '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="'+right+'" w:bottom="1440" w:left="1440"/>', cut = (inner,extra='') => para('',{props:'<w:sectPr>'+inner+extra+'</w:sectPr>'});
  const breaks = list => list.flatMap(n => [...all(n,'w:br').filter(b => b.attrs['w:type'] === 'page'),...all(n,'w:pageBreakBefore'),...(n.name === 'w:p' ? all(n,'w:sectPr') : [])]).length, width = list => all(list.findLast(n => n.name === 'w:tbl'),'w:tblW')[0].attrs['w:w'];
  for (const before of [para('',{inner:'<w:r><w:br w:type="page"/></w:r>'}),blanks(2)+cut(page(1440))]) {
    const list = write(before+para(print,line));
    assert.deepEqual([breaks(list),imprintOf(list),sunk(list)],[0,'—'+PRINT,true]);
  }
  // 正文那一节右边距大一些，合成一节以后版记跟着变窄，日期还在右边。
  const narrow = write(cut(page(2440))+para(print,line)), tab = all(narrow.findLast(n => n.name === 'w:tbl'),'w:tab').find(n => n.attrs['w:val'] === 'right');
  assert.deepEqual([breaks(narrow),width(narrow),tab.attrs['w:pos']],[0,'8026','8026']);
  // 正文分栏，合不成一节的，版记那一节接着排，不换页。
  const columns = write(cut(page(1440),'<w:cols w:num="2" w:space="425"/>')+para(print,line));
  assert.deepEqual([breaks(columns),all(columns.at(-1),'w:type')[0]?.attrs['w:val']],[1,'continuous']);
  // 前面是横放的纸、版记在竖放的纸上，照来样分开，不挤到横放的那一页上。
  const turned = write(cut('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>')+para(print,line));
  assert.deepEqual([breaks(turned),all(turned.at(-1),'w:pgSz')[0].attrs['w:w'],all(turned.at(-1),'w:type').length,width(turned)],[1,'11906',0,'9026']);
});
test('「抄报」在版记最上面一行；「共印几份」清掉以后，下面那条线归印发一行',()=>{
  const line = {inner:anchor('paragraph',12700)}, decide = b => /^抄报/.test(b.text) ? field('field_1','抄报机关',b) : /^（共印/.test(b.text) ? {disposition:'REMOVE',slots:[]} : undefined;
  assert.equal(imprintOf(write(blanks(2)+para('抄报：示例市人民政府。',line)+para(cc)+para(print,line)+para('（共印20份）',line),{field_1:'区人民政府'},decide)),'—抄报：区人民政府。'+CC+'—'+PRINT+'—');
});
test('版记里的「共印30份」只换份数：写在印发下面、上面、同一行右边都认，不填时整行不出现',()=>{
  const line = {inner:anchor('paragraph',12700)}, parsed = tail => { const zip = readZip(fixture(head+tail)); return parseDocx(writeZip(zip)); };
  const own = q => q.blocks.filter(b => b.slots.some(s => s.key === 'copies')).map(b => { const s = b.slots.find(s => s.key === 'copies'); return [b.text.slice(s.start,s.end),s.label,s.required,s.policy]; });
  const made = {
    下面:[para(cc)+para(print,line)+para('            共印30份'),(n) => CC+'—'+PRINT+(n && '            共印'+n+'份')],
    写在括号里:[para(cc)+para(print,line)+para('（共印 30 份）'),(n) => CC+'—'+PRINT+(n && '（共印 '+n+' 份）')],
    存档共印:[para(cc)+para(print,line)+para('存档共印30份',{props:right}),(n) => CC+'—'+PRINT+(n && '存档共印'+n+'份')],
    上面:[para(cc)+para('（共印30份）',{props:right})+para(print,line),(n) => CC+(n && '（共印'+n+'份）')+'—'+PRINT],
    最上面一行:[para('共印30份')+para(print,line),(n) => (n && '共印'+n+'份')+'—'+PRINT],
    同一行右边:[para(cc)+para(print+'　（共印30份）',line),(n) => CC+'—'+PRINT+(n && '　（共印'+n+'份）')]
  };
  for (const [name,[tail,want]] of Object.entries(made)) {
    assert.deepEqual(own(parsed(blanks(2)+tail)),[['30','共印份数',false,'user_only']],name);
    const text = copies => imprintOf(write(blanks(2)+tail,{copies})).replace(/\t/g,'');
    assert.equal(text('20'),want('20'),name);
    assert.equal(text(''),want(''),name);
    // 用户把「共印」和括号一起写进来的，不写两遍。
    for (const value of ['20份','共印20份','（共印20份）','存档共印20份。']) assert.equal(text(value),want('20'),name+value);
  }
  // 和「校对：」写在一行的，从那一栏里分出来。
  const proof = parsed(para(cc)+para(print)+para('校对：示例市教育局办公室    共印26份'));
  assert.deepEqual(own(proof).map(x => x[0]),['26']);
  assert.ok(proof.blocks.every(b => b.slots.every(s => s.key === 'copies' || !b.text.slice(s.start,s.end).includes('共印'))));
  // 不挨着版记的，看不出是不是版记里的份数。一行里写着两个数的，也留给用户决定。
  assert.deepEqual(own(parsed(para('共印30份')+para('示例市教育局',{props:right})+para('2026年10月7日',{props:right}))),[]);
  assert.deepEqual(own(parsed(para(cc)+para(print)+para('共印 20 份，存档 2 份'))),[]);
});
test('共印份数只许人填，示例是一个数',()=>{
  assert.equal(sampleValueForSlot({key:'copies',label:'共印份数'}),'30');
  assert.equal(sampleValueForSlot({key:'field_1',label:'共印份数'}),'30');
  assert.ok(humanOnly('copies','份数') && humanOnly('field_1','共印份数') && humanOnly('field_1','印发份数'));
});
test('正文最后一段是「抄送：…」的，不并进下面的版记',()=>{
  const list = write(para('抄送：示例市公安局。')+para(cc)+para(print),{},b => /公安局/.test(b.text) ? {disposition:'FLOW',slots:[],role:'body'} : /^示例市教育局$|^2026/.test(b.text) ? {disposition:'REMOVE',slots:[]} : undefined);
  assert.equal(imprintOf(list),CC+PRINT);
  assert.ok(list.some(n => textOf(n) === '新正文第一段。'));
});
test('整份是一张表、没有标题也没有正文的，后面的版记照样重写',()=>{
  const list = write('<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>'+para('检查事项')+'</w:tc></w:tr></w:tbl>'+para('')+para(print,{inner:anchor('paragraph',12700)+anchor('paragraph',400000)}),{},b => b.role === 'print_info' || /印发$/.test(b.text) ? undefined : b.text === '检查事项' ? {disposition:'KEEP',role:'body',slots:[]} : {disposition:'REMOVE',role:'body',slots:[]});
  assert.equal(imprintOf(list),'—'+PRINT+'—');
  assert.equal(all(list.findLast(n => n.name === 'w:tbl'),'w:tab').filter(n => n.attrs['w:val'] === 'right').length,1);
});
test('印发一行后面隔着附件还有抄送的，各是各的，印发一行照样重写',()=>{
  const list = write(para(print,{inner:anchor('paragraph',12700)+anchor('paragraph',400000)})+Array.from({length:16},() => para('附件里的旧内容。')).join('')+para(cc),{},b => /旧内容/.test(b.text) ? {disposition:'REMOVE',role:'appendix',slots:[]} : undefined), table = list.find(n => n.name === 'w:tbl');
  assert.equal(imprintOf([table]),'—'+PRINT+'—');
  assert.ok(list.indexOf(table) < list.findIndex(n => textOf(n) === CC));
});
test('用很大的固定行距腾地方、两条线都画在这一段里的，行高照两条线的间距',()=>{
  const list = write(para(print,{props:'<w:spacing w:line="980" w:lineRule="exact"/>',inner:vml(22)+vml(45)})), table = list.findLast(n => n.name === 'w:tbl');
  assert.equal(imprintOf(list),'—'+PRINT+'—');
  const high = made => { const a = all(made,'w:spacing')[0].attrs; return ['line','before','after'].reduce((sum,key) => sum+Number(a['w:'+key]),0); };
  assert.deepEqual([all(table,'w:trHeight')[0].attrs['w:val'],high(table)],['460',460]);
  // 表格里写的行高只是最少多高，行距照旧。
  const own = write('<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="300"/></w:trPr><w:tc><w:tcPr/>'+para(print,{props:'<w:spacing w:line="560" w:lineRule="exact"/>'})+'</w:tc></w:tr></w:tbl>'+para(''));
  assert.equal(high(own.findLast(n => n.name === 'w:tbl')),560);
});
test('抄送分几行填写时每行单独成段，和第一行对齐',()=>{
  const list = write(para(cc,{props:'<w:ind w:left="1120" w:hanging="840"/>',inner:anchor('paragraph',12700)}),{cc:'抄送：区委办公室，\n区政协办公室。'}), rows = all(list.findLast(n => n.name === 'w:tbl'),'w:p');
  assert.deepEqual(rows.map(textOf),['抄送：区委办公室，','区政协办公室。']);
  assert.deepEqual(...rows.map(p => child(child(p,'w:pPr'),'w:ind').attrs));
});

test('版记上下是打出来的横线：横线不当成附注；量到版记在页底照样存得了，用户把那一行改成每次填写也存得了',()=>{
  const line = '─'.repeat(32), read = agree(parseDocx(fixture(p('关于印发示例工作要点的通知')+p('各镇人民政府，各部门：')+p('现将《示例工作要点》印发给你们，请结合工作实际，认真贯彻落实。')+p('')+p('示例市人民政府')+p('2026年5月30日')+p('')+p(line)+p('示例市人民政府办公室                       2026年5月30日印发')+p(line+'                    （共印120份）'))));
  const q = change(read,read.blocks.filter(b => b.disposition === 'REVIEW').map(b => ({id:b.id,disposition:'REMOVE'}))), row = q.blocks.find(b => b.text === line);
  assert.equal(row.disposition,'REMOVE');
  assert.ok(!q.blocks.some(b => b.slots.some(s => s.key === 'note')));
  for (const [parsed,own] of [[q,0],[change(q,[{id:row.id,disposition:'FIELD'}]),1]]) for (const facts of [undefined,{imprintAtBottom:true}]) {
    const c = compileTemplate(parsed,facts);
    assert.deepEqual(checkTemplate(parsed,c).stops,[]);
    assert.equal(c.manifest.fields.filter(f => f.key.startsWith('field_')).length,own);
    const out = renderDocument({...c,fields:Object.fromEntries(c.manifest.fields.map(f => [f.key,f.key === 'print_info' ? '示例市示例局办公室          2027年3月5日印发' : f.type === 'date' ? '2027年3月5日' : '示例内容'])),bodyMarkdown:'新的正文。'}).docx;
    const list = all(parseXml(readZip(out).get('word/document.xml')),'w:body')[0].children;
    assert.match(imprintOf(list),/示例市示例局办公室/);
    if (!own) assert.match(imprintOf(list),/^—/);
  }
});
