// 换上新内容以后，来样靠空格、缩进、线条摆出来的位置还在。每条都来自没见过的来样里真实出过的毛病。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,run} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';
import {imprintOf,sunk} from './test-support.js';

const size = n => '<w:rPr><w:sz w:val="'+n+'"/></w:rPr>', under = '<w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr>';
const para = (text,{props='',fmt=size(32),inner=''}={}) => '<w:p><w:pPr>'+props+'</w:pPr>'+(text ? run(text,fmt) : '')+inner+'</w:p>';
const spaces = (n,fmt=size(32)) => '<w:r>'+fmt+'<w:t xml:space="preserve">'+' '.repeat(n)+'</w:t></w:r>';
const center = '<w:jc w:val="center"/>', right = '<w:jc w:val="right"/>', page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>', area = 11906-2880;
const title = para('关于历史事项的通知',{props:center,fmt:size(44)}), text = para('各有关单位：')+para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',{props:'<w:ind w:firstLine="640"/>'})+para('各单位要对照任务清单逐项推进，确保按期完成。',{props:'<w:ind w:firstLine="640"/>'});
const closing = para('示例市教育局',{props:right})+para('2026年10月7日',{props:right});
const fields = {title:'关于开展冬季安全检查的通知',addressee:'各镇人民政府：',signer:'云溪区应急管理局',date:'2027年1月15日',doc_no:'云应急发〔2027〕8号',print_info:'云溪区应急管理局办公室　2027年1月15日印发'};
function write(body, { styles, decide = () => undefined, values = {}, markdown = '新正文第一段。\n新正文第二段。' } = {}) {
  const zip = readZip(fixture(body,styles ? {'word/styles.xml':'<w:styles '+ns+'>'+styles+'</w:styles>'} : {}));
  zip.set(MAIN,zip.get(MAIN).toString().replace('<w:pgMar w:top="2222"/>',page));
  const parsed = parseDocx(writeZip(zip)), blocks = parsed.blocks.map(b => ({...b,...(decide(b) || (b.disposition === 'REVIEW' ? {disposition:'REMOVE',slots:[]} : {}))}));
  const compiled = compileTemplate({...parsed,blocks}), docx = renderDocument({...compiled,fields:{...fields,...values},bodyMarkdown:markdown}).docx, xml = readZip(docx).get(MAIN).toString();
  const list = child(child(parseXml(xml),'w:document'),'w:body').children.filter(n => n.attrs);
  return { compiled, xml, list, find:words => list.flatMap(n => all(n,'w:p').length ? all(n,'w:p') : [n]).find(p => textOf(p).includes(words)) };
}
const indent = p => child(child(p,'w:pPr'),'w:ind')?.attrs || {}, align = p => child(child(p,'w:pPr'),'w:jc')?.attrs['w:val'];

test('和红线组合在一起的艺术字红头，挪到组合外面，大小和位置照原来的；红线还在组合里',()=>{
  // 组合宽 442.2 磅，刻度 8844，一格 0.05 磅。
  const group = (style,inner) => '<w:p><w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:group style="'+style+'width:442.2pt;height:139.5pt" coordorigin="1531,4053" coordsize="8844,2790">'+inner+'</v:group></w:pict></w:r></w:p>';
  const art = '<v:shape id="a" type="#_x0000_t136" style="position:absolute;left:1843;top:4253;height:1077;width:8220" fillcolor="#FF0000"><v:textpath on="t" fitshape="t" style="font-family:宋体" string="示例市人民政府文件"/></v:shape>', line = '<v:line id="b" style="position:absolute;left:1531;top:6843;height:0;width:8844" strokecolor="#FF0000"/>';
  const made = (style,inner) => parseXml(write(group(style,inner)+title+text+closing,{decide:b => b.box ? {disposition:'KEEP',role:'red_head',slots:[]} : undefined}).xml);
  const doc = made('position:absolute;left:0pt;margin-left:5pt;margin-top:70pt;z-index:9;',art+line), shape = all(doc,'v:shape')[0], style = Object.fromEntries(shape.attrs.style.split(';').map(x => x.split(':')));
  assert.equal(all(all(doc,'v:group')[0],'v:shape').length,0);
  assert.equal(all(all(doc,'v:group')[0],'v:line').length,1);
  assert.deepEqual(['width','height','margin-left','margin-top'].map(key => parseFloat(style[key]).toFixed(1)),['411.0','53.9','20.6','80.0']);
  assert.equal(style['z-index'],'9');
  assert.ok(Number(all(shape,'w:sz')[0].attrs['w:val']) > 90);
  // 组合里只有艺术字时，不留空壳；跟着文字走的组合没有固定位置，不动。
  assert.equal(all(made('position:absolute;margin-left:5pt;margin-top:70pt;',art),'v:group').length,0);
  assert.equal(all(all(made('',art+line),'v:group')[0],'v:shape').length,1);
});
test('样式的字比实际的大时，挪到右边的落款只写宽度，不会被顶出版心',()=>{
  const styles = '<w:style w:type="paragraph" w:styleId="big"><w:name w:val="big"/><w:rPr><w:sz w:val="70"/></w:rPr></w:style>', made = style => indent(write(title+text+para('示例市教育局'+' '.repeat(12)+'示例市公安局',{props:style+'<w:ind w:firstLineChars="100" w:firstLine="320"/>'})+para('2026年10月7日',{props:right}),{styles}).find(fields.signer));
  for (const at of [made('<w:pStyle w:val="big"/>'),made('')]) {
    assert.deepEqual(['left','right','firstLine'].map(key => at['w:'+key+'Chars']),['0','0','0']);
    assert.ok(Number(at['w:left']) > 5000 && area-Number(at['w:left'])-Number(at['w:right']) >= 8*320,JSON.stringify(at));
  }
});
test('版记居中写、中间一长串空格的，机关和日期还在原来的两头，换长名称也不挤到一起',()=>{
  const line = '示例市教育局办公室'+' '.repeat(20)+'2026年10月7日印发', made = props => write(title+text+closing+para(line,{props,fmt:size(28)})).find('印发');
  // 一共 28.5 个 14 磅的字，居中时两边各空 (9026-7980)/2。
  const p = made(center), stop = all(child(p,'w:pPr'),'w:tab')[0]?.attrs;
  assert.equal(align(p),'left');
  assert.equal(all(p,'w:r').flatMap(r => r.children.filter(n => n.name === 'w:tab')).length,1);
  assert.ok(Math.abs(Number(indent(p)['w:firstLine'])+Number(stop['w:pos'])-area) <= 1,JSON.stringify([indent(p),stop]));
  assert.ok(Number(indent(p)['w:firstLine']) > 300 && Number(indent(p)['w:firstLine']) < 800);
  assert.equal(all(child(made(right),'w:pPr'),'w:tab')[0].attrs['w:pos'],String(area));
  // 中间只隔一两个空格的，就是要居中。
  const close = write(title+text+closing+para('示例市教育局办公室 2026年10月7日印发',{props:center})).find('印发');
  assert.equal(align(close),'center');
});
test('版记里机关和日期的字号不同，照字数多的那种',()=>{
  const made = write(title+text+closing+'<w:p>'+run('示例市教育局　　　　　　',size(32))+['2026','年','10','月','7','日','印发'].map(t => run(t,size(28))).join('')+'</w:p>').find('印发');
  assert.equal(all(made,'w:sz').at(-1).attrs['w:val'],'28');
});
test('文号两边都是带下划线的空白时，前面的空白留着，文号不贴到最左边；只有前面空着的是让人填的，照旧换掉',()=>{
  const line = after => '<w:p>'+spaces(16,under)+run('〔2022〕9号',under)+(after ? spaces(15,under) : '')+'</w:p>', pick = b => /〔2022〕/.test(b.text) ? {disposition:'FIELD',role:'doc_no',slots:[{key:'doc_no',label:'发文字号',start:b.text.indexOf('〔'),end:b.text.indexOf('号')+1,kind:'single',required:false,policy:'user_only'}]} : undefined;
  const made = after => textOf(write(line(after)+title+text+closing,{decide:pick}).find('云应急发'));
  assert.match(made(true),/^ {6,}云应急发〔2027〕8号 {15}$/);
  assert.match(made(false),/^云应急发/);
});
test('空白模板的标题写着一串 ×，按一个字宽或半个字宽量，摆在中间的换成真正的居中',()=>{
  const p = write(para('关于××××××（事由）的请示',{props:'<w:ind w:left="3400" w:hanging="2200"/>',fmt:size(44)})+text+closing).find(fields.title);
  assert.equal(align(p),'center');
  assert.equal(indent(p)['w:left'],'0');
  // 有的软件把 × 排成半个字宽，按半个字宽摆在中间的也认。
  assert.equal(align(write(para('关于××××××有关意见的复函',{props:'<w:ind w:left="1777"/>',fmt:size(44)})+text+closing).find(fields.title)),'center');
});
const rule = '<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:line id="x" from="0,2pt" to="440pt,2pt" style="position:absolute" strokecolor="black"/></w:pict></w:r>', edge = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6"/></w:pBdr></w:pPr></w:p>';
const gone = {disposition:'REMOVE',drop:true,slots:[]}, lines = made => made.list.flatMap(n => all(n,'v:line')).length+made.list.flatMap(n => all(n,'w:pBdr')).length;
test('回执、旧附件清掉以后，它上面的横线一起去掉，不单独占一页',()=>{
  const receipt = para('')+para('回　执',{props:center})+para('是否接受邀请：□是　□否');
  for (const line of [para('',{inner:rule}),edge]) assert.equal(lines(write(title+text+closing+line+receipt,{decide:b => /回　执|是否接受/.test(b.text) ? gone : undefined})),0);
  // 落款下面孤零零的一条线，看不出用途，也不留。
  assert.equal(lines(write(title+text+closing+para('',{inner:rule}))),0);
});
test('清掉「共印几份」时，版记下面那条线留着；再往下的旧文字和线照旧去掉',()=>{
  const imprint = para('示例市教育局办公室　　　2026年10月7日印发'), copies = inner => para('（共印2份）',{inner}), decide = b => /共印|旧说明/.test(b.text) ? {disposition:'REMOVE',slots:[]} : undefined;
  for (const [end,made] of [['—',copies(rule)],['—',edge+copies('')],['—',copies(rule)+para('旧说明文字',{inner:rule})]]) {
    const {list} = write(title+text+closing+imprint+made,{decide});
    assert.equal(imprintOf(list),'云溪区应急管理局办公室2027年1月15日印发'+end);
    assert.equal(list.flatMap(n => all(n,'v:line')).length,0);
  }
});
test('栏目名后面填两家单位的，第二家对着第一家排，不掉到最左边',()=>{
  const made = props => write(title+text+para('单位名称：旧单位名称',{props})+para('2026年10月7日',{props}),{decide:b => /^单位名称/.test(b.text) ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:5,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined,values:{signer:'云溪区应急管理局\n云溪区消防救援大队'}});
  const left = made('<w:ind w:firstLineChars="1300" w:firstLine="4160"/>'), [one,two] = ['云溪区应急管理局','云溪区消防救援大队'].map(left.find);
  assert.notEqual(one,two);
  assert.equal(textOf(one),'单位名称：云溪区应急管理局');
  assert.equal(textOf(two),'　　　　　云溪区消防救援大队');
  assert.deepEqual(indent(two),indent(one));
  // 靠右的本来就对得齐，不拆。
  const same = made(right);
  assert.equal(same.find('云溪区应急管理局'),same.find('云溪区消防救援大队'));
});
const cell = (inner,w=4500) => '<w:tc><w:tcPr><w:tcW w:w="'+w+'" w:type="dxa"/></w:tcPr>'+inner+'</w:tc>', table = rows => '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>'+rows.map(r => '<w:tr>'+r.map(x => cell(x)).join('')+'</w:tr>').join('')+'</w:tbl>';
test('文末表格后面规定要留的空段落压到最小，表格排满一页时不会多出一张空白页',()=>{
  const made = write(title+text+table([[para('示例市教育局',{props:center}),para('示例市公安局',{props:center})],[para(''),para('2026年10月7日',{props:center})]])+para('').repeat(3)), last = made.list.filter(n => n.name === 'w:p').at(-1), props = child(last,'w:pPr');
  assert.equal(made.list.at(-3).name,'w:tbl');
  assert.deepEqual([child(props,'w:spacing').attrs['w:line'],child(props,'w:spacing').attrs['w:lineRule'],child(child(props,'w:rPr'),'w:sz').attrs['w:val']],['1','exact','2']);
});
test('封面上的日期不和标题绑在一起，标题变长也不会空出第一页',()=>{
  const made = write(title+para('').repeat(3)+para('2026年8月7日',{props:center})+'<w:p><w:r><w:br w:type="page"/></w:r></w:p>'+text,{decide:b => b.text === '2026年8月7日' ? {disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:0,end:9,kind:'single',required:false,policy:'user_only'}]} : undefined});
  assert.equal(child(child(made.find(fields.title),'w:pPr'),'w:keepNext'),undefined);
});
test('日期里只有数字那一截被选中时，汉字用旁边汉字的字体，不会显示不出来',()=>{
  const font = (east,n=32) => '<w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="'+east+'"/><w:sz w:val="'+n+'"/></w:rPr>', date = '<w:p><w:pPr>'+right+'</w:pPr>'+[['2026','Calibri'],['年','宋体'],['8','Calibri'],['月','宋体'],['7','Calibri'],['日','宋体']].map(([t,f]) => run(t,font(f))).join('')+'</w:p>';
  assert.equal(all(write(title+text+para('示例市教育局',{props:right})+date).find(fields.date),'w:rFonts')[0].attrs['w:eastAsia'],'宋体');
});
const numbering = '<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
test('单元格里带自动编号的旧文字清掉以后，编号不单独留下；本来就空着的编号照留',()=>{
  const num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr>', zip = readZip(fixture(title+text+closing+table([[para('姓名'),para('已入组多少例',{props:num})],[para('序号'),para('',{props:num})]]),{'word/numbering.xml':numbering},'<Relationship Id="num" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'));
  const parsed = parseDocx(writeZip(zip)), blocks = parsed.blocks.map(b => ({...b,...(b.cell && /^(?:姓名|序号)$/.test(b.text) ? {disposition:'KEEP',role:'label',slots:[]} : b.disposition === 'REVIEW' || /已入组/.test(b.text) ? {disposition:'REMOVE',slots:[]} : {})}));
  const doc = parseXml(readZip(compileTemplate({...parsed,blocks}).cleanDocx).get(MAIN)), ids = all(all(doc,'w:tbl')[0],'w:numId').map(n => n.attrs['w:val']);
  assert.deepEqual(ids,['0','1']);
});
test('正文的样式写着和下一段排在一起时，新正文不跟着连成一整块',()=>{
  const styles = '<w:style w:type="paragraph" w:styleId="b"><w:name w:val="b"/><w:pPr><w:keepNext/></w:pPr></w:style>', styled = text.replaceAll('<w:ind w:firstLine="640"/>','<w:pStyle w:val="b"/><w:ind w:firstLine="640"/>');
  assert.equal(child(child(write(title+styled+closing,{styles,markdown:'新正文第一段。\n新正文第二段。\n新正文第三段。'}).find('新正文第一段'),'w:pPr'),'w:keepNext').attrs['w:val'],'0');
});
test('来样标题只有一行、行距写得很大时，新标题折成几行也不散开，只有一行的还在原处；来样本来就有几行的照来样',()=>{
  const at = (words,props,styles) => { const p = write(para(words,{props:props+center,fmt:size(44)})+text+closing,{styles}).find(fields.title); return child(child(p,'w:pPr'),'w:spacing')?.attrs || {}; };
  const pick = s => [s['w:before'],s['w:after'],s['w:line'],s['w:lineRule']], loose = '<w:spacing w:line="600" w:lineRule="auto"/>', long = '关于印发示例市推进城乡供水一体化和农村饮水安全巩固提升三年行动实施方案的通知';
  // 22 磅的字 2.5 倍行距，一行高 71.5 磅；改成 33 磅，多出来的 38.5 磅段前段后各一半。
  assert.deepEqual(pick(at('关于历史事项的通知',loose)),['385','385','660','exact']);
  assert.deepEqual(pick(at('关于历史事项的通知','<w:spacing w:before="200" w:after="100" w:line="600" w:lineRule="auto"/>')),['585','485','660','exact']);
  assert.deepEqual(pick(at(long,loose)),[undefined,undefined,'600','auto']);
  // 标题后面换行写着令号、日期的，那一截不是标题；换行写的还是标题，就是本来有几行。
  const broken = second => { const p = write('<w:p><w:pPr>'+loose+center+'</w:pPr>'+run('关于历史事项的通知',size(44))+'<w:r>'+size(44)+'<w:br w:type="textWrapping"/></w:r>'+run(second,size(32))+'</w:p>'+text+closing).find(fields.title); return child(child(p,'w:pPr'),'w:spacing').attrs; };
  for (const second of ['示例市人民政府令 第2号','（2026年10月7日发布）']) assert.equal(broken(second)['w:line'],'660',second);
  assert.equal(broken('和有关事项的说明')['w:line'],'600');
  // 平常的行距不动。
  assert.deepEqual(pick(at('关于历史事项的通知','<w:spacing w:line="700" w:lineRule="exact"/>')),[undefined,undefined,'700','exact']);
});
test('标题第一行靠缩进摆在中间、第二行自己居中又写满了的，也改成居中',()=>{
  const gone = b => /^关于印发/.test(b.text) ? {disposition:'REMOVE',role:'title_continuation',slots:[]} : undefined, made = second => write(para('示例市教育局示例处',{props:'<w:ind w:firstLine="2530"/>',fmt:size(44)})+para('关于印发示例市示例领域示例项目管理办法（修订）的通知',{props:second,fmt:size(44)})+text+closing,{decide:gone}).list.find(p => textOf(p) === fields.title);
  assert.equal(align(made(center)),'center');
});
test('标题前面垫着的空格是小号字的，按空格自己的字号量，摆在中间的照样改成真正的居中',()=>{
  // 9 磅的空格，按标题的 22 磅量会以为偏在右边。
  const words = '关于历史事项的通知', half = Math.round((area-words.length*440)/2/90), p = write('<w:p>'+spaces(half,size(18))+run(words,size(44))+'</w:p>'+text+closing).find(fields.title);
  assert.equal(align(p),'center');
  assert.equal(textOf(p),fields.title);
});
test('标题前面清掉了一整页封面、没有分页的，垫着的空行一起不要；只清掉上面一行文号的，空行照留',()=>{
  const at = body => write(body+title+text+closing,{decide:b => /^旧/.test(b.text) ? {disposition:'REMOVE',slots:[]} : undefined}).list.findIndex(n => textOf(n) === fields.title), blank = n => para('',{props:'<w:spacing w:line="560" w:lineRule="exact"/>'}).repeat(n);
  assert.deepEqual([at(blank(3)+para('旧封面标题')+blank(18)+para('旧编制单位')+blank(3)),at(blank(5)+para('旧文号')+blank(1))],[0,6]);
  // 前面还有别的页的，也看这一页上清掉了多少。
  const cover = para('示教发〔2026〕6号',{props:center})+'<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  assert.deepEqual([at(cover+para('旧前言')+blank(20)+para('旧起草单位')+blank(3)),at(cover+blank(3)+para('旧编号')+blank(1))].map(n => n-1),[0,4]);
});
test('标题顶格写满一整行的，换上长标题后各行居中',()=>{
  const wide = t => align(write(para(t,{fmt:size(36)})+text+closing).find(fields.title));
  assert.equal(wide('关于开展全市历史事项专项检查和整改落实工作的通知'),'center');
  assert.equal(wide('关于历史事项的通知'),undefined);
});
const shape = (type,inner='') => '<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape type="#_x0000_t'+type+'" style="position:absolute;margin-left:0;margin-top:0;width:90pt;height:40pt">'+inner+'</v:shape></w:pict></w:r>', box = t => shape(3,'<v:textbox><w:txbxContent>'+para(t)+'</w:txbxContent></v:textbox>');
test('旧附件和标题下面的流程图，框里的字清掉后箭头也去掉，占的空行一起收走；后面的版记线照留',()=>{
  const chart = para('',{inner:box('登录财务处网页')})+para('')+para('',{inner:shape(67)})+para('')+para('',{inner:box('提交申请材料')}), drawn = made => made.list.flatMap(n => all(n,'v:shape')).length, blanks = (made,from,to) => { const at = t => made.list.findIndex(n => textOf(n).includes(t)); return at(to)-at(from)-1; };
  const decide = b => b.box ? {disposition:'REMOVE',slots:[]} : undefined, top = write(title+chart+text+closing,{decide});
  assert.equal(drawn(top),0);
  assert.equal(blanks(top,fields.title,fields.addressee),0);
  const below = write(title+text+closing+chart+para('',{inner:rule})+para('示例市教育局办公室　　　2026年10月7日印发'),{decide});
  assert.deepEqual([drawn(below),imprintOf(below.list)],[0,'—'+'云溪区应急管理局办公室2027年1月15日印发']);
  // 用户留着框里字的图，整张都不动。
  assert.equal(drawn(write(title+text+closing+chart,{decide:b => b.box ? {disposition:'KEEP',role:'label',slots:[]} : undefined})),3);
});
test('旧内容里的图形默认不留，只留红头里的字和线、标题下面的长横线、函件页底的红线和写着要保留的字的框',()=>{
  const v = (name,style,extra='',inner='') => '<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:'+name+' style="position:absolute;'+style+'"'+extra+'>'+inner+'</v:'+name+'></w:pict></w:r>', flat = 'width:440pt;height:0pt', left = body => write(body).list.flatMap(n => all(n,'w:pict')).length, told = body => { const {notes,dropped} = write(body).compiled; return dropped.length > 0 || notes.some(n => /图形|线条/.test(n)); };
  const masthead = para('示例市教育局文件',{props:center,fmt:'<w:rPr><w:color w:val="FF0000"/><w:sz w:val="72"/></w:rPr>'}), black = para('',{inner:v('line',flat)}), blue = para('',{inner:v('line','width:60pt;height:0pt')}), empty = para('',{inner:v('rect','width:150pt;height:80pt')});
  // 红线的颜色有的写在里面一层。
  const red = para('',{inner:v('line','margin-top:0;'+flat,'','<v:stroke color="#FF0000" weight="1.75pt"/>')});
  assert.deepEqual([left(masthead+red+title+text+closing),told(masthead+red+title+text+closing)],[1,false]);
  assert.deepEqual([left(title+black+text+closing),told(title+black+text+closing)],[1,false]);
  for (const stray of [title+blue+text+closing,title+empty+text+closing,title+text+empty+closing,title+text+closing+black,title+text+closing+red]) assert.deepEqual([left(stray),told(stray)],[0,false]);
  // 离所在段落很远的红线在页底。
  assert.equal(left(title+text+para('示例市教育局',{props:right,inner:v('line','margin-top:300pt;'+flat,' strokecolor="red"')})+para('2026年10月7日',{props:right})),1);
  // 图片放在文本框里、图又没有保留的，框也不留。
  const framed = para('',{inner:v('shape','width:200pt;height:90pt','','<v:textbox><w:txbxContent><w:p><w:r><w:pict><v:shape style="width:12pt;height:12pt"><v:imagedata r:id="none"/></v:shape></w:pict></w:r></w:p></w:txbxContent></v:textbox>')});
  assert.equal(left(title+text+closing+framed),0);
});
test('正文前面的大表格内容全部清掉时，空表格不进模板，大的提醒用户；留着栏目名的只留那一行',()=>{
  const rows = n => table(Array.from({length:n},(_,i) => [para('旧设备名称'+i),para('旧参数说明'+i)])), made = (n,decide) => write(title+rows(n)+text+closing,{decide:b => decide(b) || (b.text === '关于历史事项的通知' ? {disposition:'FIELD',role:'title',slots:[{key:'title',label:'公文标题',start:0,end:9,kind:'single',required:true,policy:'model'}]} : /为做好|各单位要/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined)});
  const clear = b => b.cell ? {disposition:'REMOVE',slots:[]} : undefined, tables = m => m.list.filter(n => n.name === 'w:tbl').length;
  assert.deepEqual([tables(made(5,clear)),tables(made(2,clear))],[0,0]);
  assert.ok(made(5,clear).compiled.notes.some(n => /1 张表格的内容全部清除/.test(n)));
  const one = made(5,b => b.cell ? /名称0/.test(b.text) ? {disposition:'KEEP',role:'label',slots:[]} : {disposition:'REMOVE',slots:[]} : undefined).list.filter(n => n.name === 'w:tbl');
  assert.deepEqual([one.length,all(one[0],'w:tr').length],[1,1]);
});
test('清掉「□初次申请」这类选项时，符号字体写的勾选框一起清掉；本来只有勾选框的格子不动',()=>{
  const sym = '<w:r><w:sym w:font="Wingdings" w:char="00A8"/></w:r>', option = '<w:p>'+sym+run('首次申请旧选项')+sym+run('再次申请旧选项')+'</w:p>';
  const made = write(title+text+closing+table([[para('申请类别'),option],[para('是否同意'),'<w:p>'+sym+'</w:p>']]),{decide:b => b.cell && b.text.trim() ? /旧选项/.test(b.text) ? {disposition:'REMOVE',slots:[]} : {disposition:'KEEP',role:'label',slots:[]} : undefined});
  const cells = all(made.list.find(n => n.name === 'w:tbl'),'w:tc').map(c => all(c,'w:sym').length);
  assert.deepEqual(cells,[0,0,0,1]);
});
const first = '<w:ind w:firstLine="640"/>';
test('正文第一处是带下划线的填空，或者有一段是加粗划线的范文，新正文不会整篇跟着划线、加粗',()=>{
  const blankFill = '<w:p><w:pPr>'+first+'</w:pPr>'+run('某某单位名称',under)+run('汇入示例学院的旧项目资金已于上月到账，该项资金主要用于旧调研差旅和旧学术交流活动。')+'</w:p>', marks = p => ['w:u','w:b','w:spacing'].filter(name => all(p,name).length);
  assert.deepEqual(marks(write(title+blankFill+closing).find('新正文第一段')),[]);
  const bold = '<w:rPr><w:b/><w:sz w:val="32"/><w:u w:val="thick"/></w:rPr>', model = '<w:p><w:pPr>'+first+'</w:pPr>'+run('请参照下面划线的这段话填写：')+run('我已认真阅读旧考试公告的全部告知事项，严格遵守以上各项要求。如有违反，自愿承担一切后果，绝无怨言。',bold)+'</w:p>';
  assert.deepEqual(marks(write(title+para('参加面试的旧考生须认真阅读旧考试公告，知悉告知事项、证明义务和相关要求，自愿承担相关责任。',{props:first})+model+closing).find('新正文第一段')),[]);
  // 来样正文大多就是这样写的，照来样。
  assert.deepEqual(marks(write(title+para('全部划线的旧正文第一段，说明有关情况。',{props:first,fmt:under})+para('全部划线的旧正文第二段，请逐项落实。',{props:first,fmt:under})+closing).find('新正文第一段')),['w:u']);
});
test('日期前面空得多、差一点就放不下的，按汉字和数字之间自动加的间距算，不把「日」字折到下一行',()=>{
  const line = (label,n,blankDate) => write(title+text+'<w:p>'+spaces(n)+run(label+blankDate,size(32))+'</w:p>',{decide:b => b.text.includes(blankDate) ? {disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:b.text.indexOf(blankDate),end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined}).find(fields.date);
  const room = area/320, taken = p => { const t = textOf(p); return [...t].reduce((n,ch) => n+(ch.codePointAt(0) > 255 ? 1 : 0.5),0)+1.25; };
  const p = line('日期：',Math.floor((room-3-6)*2),'年   月   日');
  assert.ok(taken(p) <= room,textOf(p));
  // 放得下的一个空格也不动。
  assert.equal(/^ */.exec(textOf(line('日期：',10,'年   月   日')))[0].length,10);
});
test('落款有右缩进的，联合落款里较长的一家不把最后一个字折下去',()=>{
  const props = center+'<w:ind w:right="1280"/>', made = write(title+text+para(' '.repeat(35)+'示例市教育局',{props}),{values:{signer:'云溪区应急管理局\n云溪区消防救援支队'}}), p = made.find('云溪区消防救援支队');
  assert.ok(/^ */.exec(textOf(p))[0].length*160+9*320 <= area-1280,textOf(p));
});
test('标题居中又写着首行缩进的，新标题一行放不下时去掉缩进，放得下时照来样',()=>{
  const made = t => write(para('关于历史事项的通知',{props:center+'<w:ind w:firstLine="880" w:firstLineChars="200"/>',fmt:size(44)})+text+closing,{values:{title:t}}).find(t);
  assert.equal(indent(made('关于进一步做好全区既有住宅小区电动自行车充电设施建设工作的通知'))['w:firstLine'],'0');
  assert.equal(indent(made('关于开展检查的通知'))['w:firstLine'],'880');
});
test('封面标题变长占掉的行从空行里扣，落款不会单独掉到下一页',()=>{
  const cover = para('').repeat(5)+title+para('').repeat(8)+para('示例市教育局',{props:center})+para('2026年10月7日',{props:center,inner:'<w:r><w:br w:type="page"/></w:r>'}), decide = b => b.text === '示例市教育局' ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:0,end:6,kind:'single',required:false,policy:'user_only'}]} : b.text === '2026年10月7日' ? {disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:0,end:10,kind:'single',required:false,policy:'user_only'}]} : undefined;
  const gap = (t,body = text) => { const {list} = write(cover+body,{decide,values:{title:t}}), at = x => list.findIndex(n => textOf(n).includes(x)); return at(fields.signer)-at(t)-1; };
  assert.equal(gap('关于开展检查的通知'),8);
  assert.equal(gap('关于进一步做好全区既有住宅小区电动自行车充电设施建设和安全管理工作的通知'),7);
  // 没有主送机关，换页直接写在正文第一段上的也一样。
  assert.equal(gap('关于进一步做好全区既有住宅小区电动自行车充电设施建设和安全管理工作的通知',text.slice(text.indexOf('</w:p>')+6)),7);
});
test('正文区只有居中的一两行可照时，新正文也不居中',()=>{
  const p = write(title+para('联系手机：旧号码旧号码旧号码',{props:center})+closing,{decide:b => /^联系手机/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined}).find('新正文第一段');
  assert.deepEqual([align(p),indent(p)['w:firstLine']],['both','640']);
});
test('版记表格里「分送」一行清掉以后不留空行，线不跟着少',()=>{
  const row = t => '<w:tr>'+cell(para(t),9000)+'</w:tr>', side = (name,val) => '<w:'+name+' w:val="'+val+'" w:sz="4" w:space="0" w:color="auto"/>';
  const made = top => write(title+text+closing+'<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>'+side('top',top)+side('bottom','single')+side('insideH','single')+'</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>'+row('分送：相关旧单位')+row('示例市教育局办公室　　　2026年10月7日印发')+'</w:tbl>'+para(''),{decide:b => /^分送/.test(b.text) ? {disposition:'REMOVE',slots:[]} : /印发$/.test(b.text) ? {disposition:'FIELD',role:'print_info',slots:[{key:'print_info',label:'印发机关和日期',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined}).list.find(n => n.name === 'w:tbl');
  for (const top of ['none','single']) assert.deepEqual([all(made(top),'w:tr').length,all(made(top),'w:tcBorders').map(n => child(n,'w:top').attrs['w:val'])],[1,['single']],top);
});
test('整行旧字都清掉、旁边还有空格子等着填的，这一行留着，填的内容写得进去',()=>{
  const slot = (key,label) => ({disposition:'FIELD',role:key,slots:[{key,label,start:0,end:0,kind:'single',required:false,policy:'user_only'}]}), gone = {disposition:'REMOVE',slots:[]};
  const row = (a,b) => [para(a),para(b)], values = {field_day:'2027年1月20日'};
  const imprint = write(title+text+closing+table([row('旧日期',''),row('抄送：市财政局。','旧主管部门')])+para('示例市教育局办公室印发'),{values,decide:b => /^旧/.test(b.text) ? gone : b.cell && !b.text ? slot('field_day','办理日期') : undefined});
  assert.ok(imprint.find(values.field_day),'版记表格');
  const above = write(title+table([row('旧名称',''),row('旧参数','旧说明'),row('旧数量','旧备注')])+text+closing,{values,decide:b => b.cell ? b.text ? gone : slot('field_day','办理日期') : b.text === '关于历史事项的通知' ? {disposition:'FIELD',role:'title',slots:[{key:'title',label:'公文标题',start:0,end:9,kind:'single',required:true,policy:'model'}]} : /为做好|各单位要/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined});
  assert.ok(above.find(values.field_day),'正文前面的表格');
  assert.ok(!above.compiled.notes.some(n => /空表格没有放进模板/.test(n)),'表格还在，不能说没有放进模板');
});
test('正文样板单独画着红字提示、多数文字不是红的，新正文不带红色；整篇都是红字的照来样',()=>{
  const look = (font,color) => '<w:rPr><w:rFonts w:eastAsia="'+font+'"/>'+(color ? '<w:color w:val="'+color+'"/>' : '')+'<w:sz w:val="32"/></w:rPr>';
  const drawn = rest => all(write(title+'<w:p>'+run('本人自愿参加本次活动并',look('仿宋',rest))+run('（填写活动名称和报名编号）',look('楷体','FF0000'))+run('承诺遵守各项规定所报',look('宋体',rest))+'</w:p>'+closing).find('新正文第一段'),'w:r').some(r => all(r,'w:color').some(n => n.attrs['w:val'] === 'FF0000'));
  assert.deepEqual([drawn(''),drawn('FF0000')],[false,true]);
});
test('标题拆成两行、只有头一行画着下划线的，新标题不带下划线；整个标题都画着的照来样',()=>{
  const lines = second => write(para('示例市第一中学',{props:center,fmt:under})+para('2026年自主招生实施方案',{props:center,fmt:second})+text+closing,{decide:b => b.text === '示例市第一中学' ? {disposition:'FIELD',role:'title',slots:[{key:'title',label:'标题',start:0,end:7,kind:'single',required:true,policy:'model'}]} : /^2026年自主/.test(b.text) ? {disposition:'REMOVE',role:'title_continuation',slots:[]} : undefined}).find(fields.title);
  const drawn = p => all(p,'w:r').some(r => textOf(r).trim() && all(r,'w:u').length);
  assert.deepEqual([drawn(lines(size(32))),drawn(lines(under))],[false,true]);
});
test('文号和签发人写在一行、来样正好占满的，把自动间距算进去，签发人的名字不折到下一行',()=>{
  const old = '示例府〔2026〕111号', n = Math.floor(area/160)-19-14, p = write('<w:p>'+run(old,size(32))+spaces(n)+run('签发人：王小明',size(32))+'</w:p>'+title+text+closing,{values:{doc_no:'示例应发〔2027〕8号',issuer_person:'周明远'},decide:b => b.text.startsWith(old) ? {disposition:'FIELD',role:'doc_no',slots:[{key:'doc_no',label:'发文字号',start:0,end:old.length,kind:'single',required:false,policy:'user_only'},{key:'issuer_person',label:'签发人',start:b.text.length-3,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined}).find('签发人');
  assert.ok(/ +(?=签发人)/.exec(textOf(p))[0].length < n,textOf(p));
});
test('标题和正文带着白底的，写进成品改成没有底；白底上铺灰点的去掉',()=>{
  const shade = (val,fill) => '<w:rPr><w:sz w:val="44"/><w:shd w:val="'+val+'" w:color="auto" w:fill="'+fill+'"/></w:rPr>';
  const made = write(para('关于历史事项的通知',{props:center,fmt:shade('clear','FFFFFF')})+para('为做好相关工作，现将有关事项通知如下，请各单位遵照执行。',{props:'<w:ind w:firstLine="640"/>',fmt:shade('pct15','FFFFFF')})+closing);
  const fills = t => all(made.find(t),'w:shd').map(n => n.attrs['w:fill']);
  assert.deepEqual([fills(fields.title),fills('新正文第一段')],[['auto'],[]]);
});
test('正文只能照「时间：」这样第一行顶在外面的栏目时，新正文首行空两个字；整段都这么排的长段落照来样',()=>{
  const made = t => indent(write(title+para(t,{props:'<w:ind w:left="1280" w:hanging="1280"/>'})+closing,{decide:b => b.text === t ? {disposition:'FLOW',role:'body',slots:[]} : undefined}).find('新正文第一段'));
  const short = made('会议地点：第一会议室和第二会议室'), long = made('第一项工作要求各有关单位按照职责分工抓好落实，建立台账，明确责任人和完成时限，每月月底以前报送进展情况，年底统一组织考核。');
  assert.deepEqual([short['w:left'],short['w:firstLine'],short['w:hanging'],long['w:left'],long['w:hanging']],['0','640',undefined,'1280','1280']);
});
test('简报编印单位那一行下面画着版头红线的，清掉文字以后线还在',()=>{
  const line = '<w:pBdr><w:bottom w:val="single" w:sz="18" w:space="3" w:color="FF0000"/></w:pBdr>', {list} = write(para('第　　期',{props:center})+para('示例市教育局办公室编　　　2026年10月7日',{props:line})+title+text+closing,{decide:b => /办公室编/.test(b.text) ? {disposition:'REMOVE',slots:[]} : undefined});
  const at = list.findIndex(n => textOf(n).includes(fields.title));
  assert.ok(list.slice(0,at).some(p => all(p,'w:pBdr').length && !textOf(p).trim()));
});
test('版记从第一条线到印发一行都排在一起，不从中间分到两页',()=>{
  const line = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="1" w:color="000000"/></w:pBdr></w:pPr></w:p>', field = (key,label,b) => ({disposition:'FIELD',role:key,slots:[{key,label,start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]});
  const {list} = write(title+text+closing+line+para('抄送：示例市财政局。')+line+para('示例市教育局办公室　　　2026年10月7日印发')+line,{values:{cc:'抄送：区委办公室。'},decide:b => /^抄送/.test(b.text) ? field('cc','抄送',b) : /印发$/.test(b.text) ? field('print_info','印发机关和日期',b) : undefined});
  assert.equal(imprintOf(list),'—抄送：区委办公室。—'+'云溪区应急管理局办公室2027年1月15日印发'+'—');
  const rows = all(list.findLast(n => n.name === 'w:tbl'),'w:tr');
  assert.deepEqual(rows.map(r => [all(r,'w:keepNext').length,all(r,'w:cantSplit').length]),[[1,1],[0,1]]);
});
