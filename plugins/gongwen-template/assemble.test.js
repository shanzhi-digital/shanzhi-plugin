// 写母版时正文从空的开始：来样里有主的东西一样一样搬进来，没人认领的不进来。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,run} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';
import {createFormatter} from './lib/format.js';
import {countHead} from './lib/regions.js';
import {imprintOf} from './test-support.js';

const size = n => '<w:rPr><w:sz w:val="'+n+'"/></w:rPr>', para = (text,{props='',fmt=size(32),inner=''}={}) => '<w:p><w:pPr>'+props+'</w:pPr>'+(text ? run(text,fmt) : '')+inner+'</w:p>';
const center = '<w:jc w:val="center"/>', right = '<w:jc w:val="right"/>', first = '<w:ind w:firstLine="640"/>', edge = (...sides) => '<w:pBdr>'+sides.map(side => '<w:'+side+' w:val="single" w:sz="8"/>').join('')+'</w:pBdr>';
const upright = left => '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="'+left+'"/>', page = upright(1440), wide = '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>';
const cut = inner => '<w:p><w:pPr><w:sectPr>'+inner+'</w:sectPr></w:pPr></w:p>', turn = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const title = para('关于历史事项的通知',{props:center,fmt:size(44)}), text = para('各有关单位：')+para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',{props:first})+para('各单位要对照任务清单逐项推进，确保按期完成。',{props:first});
const closing = para('示例市教育局',{props:right})+para('2026年10月7日',{props:right}), print = para('示例市教育局办公室　　　2026年10月7日印发',{props:edge('top','bottom')});
const grid = rows => '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single"/><w:bottom w:val="single"/><w:insideH w:val="single"/></w:tblBorders></w:tblPr>'+rows.map(row => '<w:tr>'+row.map(cell => '<w:tc>'+cell+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const line = '<w:r><w:pict><v:line style="position:absolute" from="0,0" to="440pt,0"/></w:pict></w:r>';
const keep = {disposition:'KEEP',role:'label',slots:[]}, gone = {disposition:'REMOVE',slots:[]};
const flow = {disposition:'FLOW',role:'body',slots:[]}, named = b => b.text === '关于历史事项的通知' ? {disposition:'FIELD',role:'title',slots:[{key:'title',label:'公文标题',start:0,end:9,kind:'single',required:true,policy:'model'}]} : b.text === '各有关单位：' ? {disposition:'FIELD',role:'addressee',slots:[{key:'addressee',label:'主送机关',start:0,end:6,kind:'single',required:true,policy:'model'}]} : /为做好|各单位要/.test(b.text) ? flow : undefined;
const fields = {title:'关于开展冬季安全检查的通知',addressee:'各镇人民政府：',signer:'云溪区应急管理局',date:'2027年1月15日',print_info:'云溪区应急管理局办公室　2027年1月15日印发'};
function write(body,{last = page,decide = () => undefined,values = {},extra = {},rels = ''} = {}) {
  const zip = readZip(fixture(body,extra,rels));
  zip.set(MAIN,zip.get(MAIN).toString().replace(/(?:<w:headerReference[^>]*>)?<w:pgMar w:top="2222"\/>/,last));
  const parsed = parseDocx(writeZip(zip)), blocks = parsed.blocks.map(b => ({...b,...(decide(b) || (b.disposition === 'REVIEW' ? gone : {}))})), compiled = compileTemplate({...parsed,blocks});
  const files = readZip(renderDocument({...compiled,fields:{...fields,...values},bodyMarkdown:'新正文第一段。\n新正文第二段。'}).docx), list = child(child(parseXml(files.get(MAIN)),'w:document'),'w:body').children.filter(n => n.attrs);
  return {compiled,files,list,texts:list.map(textOf),sections:list.flatMap(n => all(n,'w:sectPr')).concat(list.filter(n => n.name === 'w:sectPr' && !all(n,'w:sectPr').length))};
}
const pagesOf = made => made.sections.map(s => [child(s,'w:pgSz').attrs['w:w'],child(s,'w:pgMar').attrs['w:left']].join()), turns = made => made.list.filter(n => all(n,'w:pageBreakBefore').some(b => b.attrs['w:val'] !== '0') || all(n,'w:br').some(b => b.attrs['w:type'] === 'page'));

// 嵌在行里的线，左右不留空。
const flush = ';mso-wrap-distance-left:0;mso-wrap-distance-right:0';
test('浮动的表格留在自己那一页：后面一段另起一页时，中间隔一个段落',()=>{
  const float = grid([[para('单位名称')]]).replace('<w:tblPr>','<w:tblPr><w:tblpPr w:vertAnchor="text" w:tblpY="1"/>'), {list} = write(title+float+turn+text+closing,{decide:b => b.text === '单位名称' ? keep : undefined}), at = list.findIndex(n => n.name === 'w:tbl');
  assert.deepEqual([list[at+1],list[at+2]].map(n => [textOf(n),all(n,'w:pageBreakBefore').length]),[['',0],[fields.addressee,1]]);
});
test('没人认领的不进母版：清空的表格、边框、线、空节、空页一样都不留，有主的次序不变',()=>{
  const box = para('本公告内容真实准确，不存在虚假记载。',{props:edge('top','left','bottom','right')}), shell = grid([[para('旧设备名称')],[para('旧参数说明',{inner:line})],[para('',{inner:line})]]), clear = b => named(b) || (/真实准确|^旧/.test(b.text) ? gone : undefined);
  const want = [fields.title,fields.addressee,'新正文第一段。','新正文第二段。',fields.signer,fields.date,''];
  for (const [name,body] of Object.entries({
    标题下面的框:title+box+text+closing, 标题下面的填写线:title+para('旧课题名称',{inner:line})+para('旧填表日期',{inner:line})+text+closing, 标题下面的表格:title+shell+text+closing, 落款后面的表格:title+text+closing+shell, 另一页上的表格:title+text+closing+turn+shell+turn, 单独一节的表格:title+text+closing+cut(page)+shell+cut(wide)+para('旧附注说明'),
    看不见的标记:title+text+closing+turn+para('',{inner:'<mc:AlternateContent><mc:Choice Requires="wpsCustomData"><wpsCustomData:docfieldEnd xmlns:wpsCustomData="http://www.wps.cn/officeDocument/2013/wpsCustomData" id="1"/></mc:Choice></mc:AlternateContent>'})+para('旧签批'),
    落款后面的线:title+text+closing+para('',{props:edge('bottom')})+para('旧印发机关'), 封面:shell+turn+title+text+closing, 封面一节:para('旧封面')+shell+cut(wide)+title+text+closing
  })) {
    const made = write(body,{decide:clear});
    assert.deepEqual(made.texts,want,name);
    assert.deepEqual([pagesOf(made),turns(made).length,all(made.list[1],'w:pBdr').length],[['11906,1440'],0,0],name);
  }
});
test('表格只留有主的几行：清掉的行整行不进来，等人手写的空行跟着上面一行，竖着合并的格子由剩下的第一格起头',()=>{
  const merged = (text,how) => '<w:tcPr><w:vMerge'+(how ? ' w:val="restart"' : '')+'/></w:tcPr>'+para(text), form = grid([[para('旧编号'),para('旧说明')],[merged('旧类别',true),para('旧内容')],[merged(''),para('单位名称')],[merged(''),para('')],[para('旧备注'),para('旧数量')]]);
  const {list} = write(title+text+closing+turn+para('附件')+form,{decide:b => b.text === '附件' ? {...keep,role:'aux'} : b.text === '单位名称' ? keep : /^旧/.test(b.text) ? gone : named(b)}), rows = all(list.find(n => n.name === 'w:tbl'),'w:tr');
  assert.deepEqual(rows.map(row => textOf(row)),['单位名称','']);
  assert.deepEqual(rows.map(row => all(row,'w:vMerge')[0].attrs['w:val']),['restart',undefined]);
  // 同一张表里有签批栏的，签批栏照留、旧意见清空，别的行照样整行去掉。
  const signed = write(title+text+closing+turn+grid([[para('旧名称'),para('旧内容')],[para('审批意见'),para('同意，张某某')],[para('旧备注'),para('旧数量')]]),{decide:b => /^旧/.test(b.text) ? gone : named(b)}).list.find(n => n.name === 'w:tbl');
  assert.deepEqual(all(signed,'w:tc').map(textOf),['审批意见','']);
  // 格子里套着的表格也只留有主的几行。
  const nested = write(title+text+closing+turn+grid([[grid([[para('单位名称')],[para('旧内容')],[para('')]])+para('')]]),{decide:b => /^旧/.test(b.text) ? gone : b.text === '单位名称' ? keep : named(b)}).list.find(n => n.name === 'w:tbl');
  assert.deepEqual(all(nested,'w:tr').map(textOf),['单位名称','单位名称']);
  // 空段写着编号 0 就是没有编号，不当成等人手写的一行；真带编号的留下。
  const listed = id => { const q = parseDocx(fixture(title+para('单位名称')+cut(page)+para('',{props:'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="'+id+'"/></w:numPr>'})+cut(page)+para('旧摘要'))), c = compileTemplate({...q,blocks:q.blocks.map(b => ({...b,...(b.text === '单位名称' ? keep : /^旧/.test(b.text) ? gone : named(b) || {...keep,role:'body'})}))}); return all(parseXml(readZip(c.cleanDocx).get(MAIN)),'w:sectPr').length; };
  assert.deepEqual([listed(0),listed(3)],[1,2]);
  // 没有正文的表单，去掉的行、去掉的段里画着线的，不算丢了图形，照样能存。
  const parsed = parseDocx(fixture(title+grid([[para('单位名称')+para('旧承诺',{inner:line})],[para('旧说明',{inner:line})]]))), form2 = compileTemplate({...parsed,blocks:parsed.blocks.map(b => ({...b,...(b.text === '单位名称' ? keep : /^旧/.test(b.text) ? gone : named(b))}))});
  assert.deepEqual(all(parseXml(readZip(form2.cleanDocx).get(MAIN)),'w:tc').map(textOf),['单位名称']);
  // 栏目名也清掉了的，只剩空格子，不留。
  const bare = write(title+text+closing+turn+grid([[para('单位名称'),para('')],[para('旧栏目'),para('同意（盖章）　　年　月　日')]]),{decide:b => /^旧/.test(b.text) ? gone : b.text === '单位名称' ? keep : /盖章/.test(b.text) ? {...gone,role:'protected',readOnly:true} : named(b)}).list.find(n => n.name === 'w:tbl');
  assert.deepEqual(all(bare,'w:tr').map(textOf),['单位名称']);
  // 按页面定位的整幅表格改成跟着文字排，窄的、跟着文字定位的不动。
  const float = (anchor,width) => all(write(title+text+closing+turn+grid([[para('单位名称'),para('')]]).replace('<w:tblPr>','<w:tblPr><w:tblpPr w:vertAnchor="'+anchor+'" w:tblpY="3000"/>').replace('</w:tblPr>','</w:tblPr><w:tblGrid><w:gridCol w:w="'+width+'"/><w:gridCol w:w="'+width+'"/></w:tblGrid>'),{decide:b => b.text === '单位名称' ? keep : named(b)}).list.find(n => n.name === 'w:tbl'),'w:tblpPr').length;
  assert.deepEqual([float('page',4200),float('page',1500),float('text',4200)],[0,1,1]);
  // 一格里清掉一大篇的，只留一处空行，要填的位置还在。
  const cell = write(title+text+closing+turn+grid([[para('事迹材料')+para('')+Array.from({length:30},(_,i) => para('旧事迹第'+i+'段。')).join('')+para('')+para('')+para('盖章')]]),{decide:b => /材料|盖章/.test(b.text) ? keep : /^旧/.test(b.text) ? gone : named(b)}).list.find(n => n.name === 'w:tbl');
  assert.deepEqual(all(cell,'w:p').map(textOf),['事迹材料','','','盖章']);
});
test('正文和落款只有一节，照正文那一节的纸张；纸张方向不同的附件和它后面的版记照来样分开',()=>{
  assert.deepEqual(pagesOf(write(title+text+cut(page)+closing,{last:upright(2000)})),['11906,1440']);
  // 横放的附件保留：附件自己一节；版记原来在竖放的纸上，还回到竖放的纸上，不压在表格上。
  const form = para('附件')+grid([[para('单位名称'),para('联系电话')]]), decide = b => /^(?:单位名称|联系电话)$/.test(b.text) ? keep : b.text === '附件' ? {...keep,role:'aux'} : named(b);
  const kept = write(title+text+closing+cut(page)+form+cut(wide)+print,{decide});
  assert.deepEqual(pagesOf(kept),['11906,1440','16838,1440','11906,1440']);
  assert.equal(imprintOf(kept.list),'—'+'云溪区应急管理局办公室2027年1月15日印发—');
  // 附件那一页开头的一行认成了附注，也还在附件那一页上，不提到落款下面。
  const noted = write(title+text+closing+turn+para('（此件公开发布）')+grid([[para('单位名称'),para('')]]),{values:{note:'（此件依申请公开）'},decide:b => /公开/.test(b.text) ? {disposition:'FIELD',role:'note',slots:[{key:'note',label:'附注',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : b.text === '单位名称' ? keep : named(b)});
  assert.deepEqual(turns(noted).map(textOf),['（此件依申请公开）']);
  // 附件清掉以后，横放的一节不留，跟着它排的版记回到正文那一节。
  assert.deepEqual(pagesOf(write(title+text+closing+cut(page)+form+print,{last:wide,decide:b => /^(?:单位名称|联系电话|附件)$/.test(b.text) ? gone : named(b)})),['11906,1440']);
});
test('线跟着它挨着的内容走：旁边的内容清掉了就不留，紧接着旧正文的填空横线也不留',()=>{
  const under = '<w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr>', blank = '<w:p><w:r>'+under+'<w:t xml:space="preserve">'+' '.repeat(40)+'</w:t></w:r></w:p>', lines = made => made.list.filter(n => all(n,'w:pBdr').length || all(n,'v:line').length || all(n,'w:u').length).length;
  assert.equal(lines(write(title+text+blank+blank+closing)),0);
  // 落款里签名用的横线留着。
  assert.equal(lines(write(title+text+para('示例市教育局',{props:right})+blank+para('2026年10月7日',{props:right}))),1);
  // 红头里黑色的横线，上下的字都清掉了的不留，挨着文号的留。
  const head = (above,below) => write(para(above,{props:center})+para('',{inner:line})+para(below,{props:center})+title+text+closing,{decide:b => /^旧/.test(b.text) ? gone : undefined,values:{doc_no:'云应急发〔2027〕8号'}});
  assert.deepEqual([lines(head('旧单位名称','旧发布日期')),lines(head('示教发〔2026〕6号','旧发布日期'))],[0,1]);
});
const picture = cy => '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:inline><wp:extent cx="5581650" cy="'+cy+'"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="im"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
const slim = {rels:'<Relationship Id="im" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/>',extra:{'word/media/a.png':Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=','base64')}};
test('红头下面用扁图片画的红线：图片不带走，原处换成一条一样长、一样粗的红线',()=>{
  const made = (cy,color = 'FF0000',place = d => d) => write(para('示例市教育局文件',{props:center,fmt:'<w:rPr><w:color w:val="'+color+'"/><w:sz w:val="72"/></w:rPr>'})+para('示教发〔2026〕6号',{props:center})+place(picture(cy))+title+text+closing,{decide:b => /局文件$/.test(b.text) ? {disposition:'KEEP',role:'red_head',slots:[]} : undefined,values:{doc_no:'云应急发〔2027〕8号'},...slim});
  const thin = made(38100), at = thin.texts.indexOf(fields.title);
  assert.deepEqual(all(thin.list[at-1],'v:rect').map(n => [n.attrs.style,n.attrs.fillcolor]),[['width:439.5pt;height:3pt'+flush,'#FF0000']]);
  assert.equal(all(thin.list[at-1],'w:pBdr').length,0);
  assert.ok(![...thin.files.keys()].some(name => name.startsWith('word/media/')));
  // 不是线的图片只空出原来的位置；上面没有红字的，照字的颜色画。
  assert.equal(made(900000).list.flatMap(n => all(n,'v:rect')).length,0);
  // 浮动的细图画在那一段下面。
  const loose = made(38100,'FF0000',d => d.replaceAll('wp:inline','wp:anchor'));
  assert.deepEqual(all(loose.list[loose.texts.indexOf(fields.title)-1],'w:bottom').map(n => n.attrs['w:color']),['FF0000']);
  const dark = made(38100,'000000');
  assert.deepEqual(all(dark.list[dark.texts.indexOf(fields.title)-1],'v:rect').map(n => n.attrs.fillcolor),['#000000']);
});
test('附注上面、红头表格里、页脚里用细长图片画的线，照样画线，颜色照挨着的字；旧字清掉了的不画',()=>{
  const bottoms = (list, words) => { const at = list.flatMap(n => all(n,'w:p')), i = at.findIndex(p => textOf(p).includes(words)); return at.slice(0,i+1).flatMap(p => all(p,'v:rect')).map(n => n.attrs.fillcolor); };
  const note = words => write(title+text+closing+picture(22860)+para(words),{...slim,decide:b => b.text === words ? /^旧/.test(words) ? gone : {disposition:'FIELD',role:'note',slots:[{key:'note',label:'附注',start:0,end:words.length,kind:'single',required:false,policy:'user_only'}]} : undefined,values:{note:'本文书一式三份。'}});
  assert.deepEqual(bottoms(note('本文书一式两份。').list,'本文书一式三份'),['#000000']);
  // 线和下面的附注排在一页上。
  assert.equal(all(note('本文书一式两份。').list.find(n => all(n,'v:rect').length),'w:keepNext').length,1);
  assert.equal(note('旧说明').list.flatMap(n => all(n,'v:rect')).length,0);
  const red = '<w:rPr><w:color w:val="FF0000"/><w:sz w:val="72"/></w:rPr>', head = '<w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>'+[para('示例市教育局文件',{props:center,fmt:red}),picture(38100)].map(p => '<w:tr><w:tc>'+p+'</w:tc></w:tr>').join('')+'</w:tbl>';
  assert.deepEqual(bottoms(write(head+title+text+closing,{...slim,decide:b => /局文件$/.test(b.text) ? {disposition:'KEEP',role:'red_head',slots:[]} : undefined}).list,fields.title),['#FF0000']);
  const foot = '<w:ftr '+ns+'>'+picture(24130)+para('示例市人民政府发布',{fmt:'<w:rPr><w:color w:val="005192"/></w:rPr>'})+'</w:ftr>', type = '<Relationship Id="ft9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer9.xml"/>';
  const {files} = write(title+text+closing,{last:'<w:footerReference w:type="default" r:id="ft9"/>'+page,rels:slim.rels+type,extra:{...slim.extra,'word/footer9.xml':foot,'word/_rels/footer9.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+slim.rels+'</Relationships>'},decide:b => b.text === '示例市人民政府发布' ? keep : undefined});
  assert.deepEqual(all(parseXml(files.get('word/footer9.xml')),'v:rect').map(n => n.attrs.fillcolor),['#005192']);
  // 老画法的细图一样换；浮动的画在那一段下面。
  const footer = drawing => parseXml(write(title+text+closing,{last:'<w:footerReference w:type="default" r:id="ft9"/>'+page,rels:slim.rels+type,extra:{...slim.extra,'word/footer9.xml':foot.replace(picture(24130),drawing),'word/_rels/footer9.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+slim.rels+'</Relationships>'},decide:b => b.text === '示例市人民政府发布' ? keep : undefined}).files.get('word/footer9.xml'));
  const old = place => '<w:p><w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape style="'+place+'width:439.5pt;height:1.9pt"><v:imagedata r:id="im"/></v:shape></w:pict></w:r></w:p>', lines = doc => [all(doc,'v:rect').map(n => n.attrs.style),all(doc,'w:bottom').map(n => n.attrs['w:color'])];
  assert.deepEqual([old(''),old('position:absolute;margin-top:9pt;'),picture(24130).replaceAll('wp:inline','wp:anchor')].map(d => lines(footer(d))),[[['width:439.5pt;height:1.9pt'+flush],[]],[[],['005192']],[[],['005192']]]);
});
test('红头搬完和来样对一遍：少了的单位、文号、红线记下来；打出来的一串横线原样留着',()=>{
  const red = n => '<w:rPr><w:color w:val="FF0000"/><w:sz w:val="'+n+'"/></w:rPr>', unit = words => para(words,{props:center,fmt:red(72)}), dashes = para('————————————————————',{fmt:red(32)}), ruled = '<w:pBdr><w:bottom w:val="single" w:sz="12" w:color="FF0000"/></w:pBdr>';
  const lost = (body, more) => write(body+title+text+closing,{...more,decide:b => /局$|文件$/.test(b.text) && b.text !== '示例市教育局' ? /^旧/.test(b.text) ? gone : {disposition:'KEEP',role:'red_head',slots:[]} : /^—|^旧|^注|号$/.test(b.text) ? gone : named(b)}).compiled.dropped.map(d => [d.region,d.kind,d.text].filter(Boolean).join(' '));
  assert.deepEqual(lost(unit('示例市公安局文件')+dashes),[]);
  // 旁边的小号红字是说明，不算红头。
  assert.deepEqual(lost(unit('示例市公安局')+unit('旧示例市财政局')+para('旧示教发〔2026〕3号')+para('注：红字是说明',{fmt:red(21)})+para('旧线',{props:ruled})),['head text 旧示例市财政局','head text 旧示教发〔2026〕3号']);
  // 红线照设计不会少，万一少了也要报。
  const q = parseDocx(fixture(unit('示例市公安局')+para('',{props:ruled})+title+text+closing)), blocks = q.blocks.map(b => ({...b,...named(b)})), main = q.docs.get(MAIN), recount = countHead(main,blocks,new Set(),createFormatter(q.docs.get('word/styles.xml')));
  assert.deepEqual(recount(),[]);
  for (const n of all(main,'w:pPr')) n.children = n.children.filter(c => c.name !== 'w:pBdr');
  assert.deepEqual(recount(),[{region:'head',kind:'line'}]);
  // 打出来的横线整行没了，也算少一条红线。黑的不算红线。
  for (const [fmt,want] of [[red(32),[{region:'head',kind:'line'}]],[size(32),[]]]) {
    const q = parseDocx(fixture(unit('示例市公安局')+para('————————————————————',{fmt})+title+text+closing)), main = q.docs.get(MAIN), typed = q.blocks.find(b => /^—/.test(b.text)), recount = countHead(main,q.blocks.map(b => b === typed ? {...b,disposition:'KEEP'} : {...b,...named(b)}),new Set(),createFormatter(q.docs.get('word/styles.xml')));
    assert.deepEqual(recount(),[]);
    const body = all(main,'w:body')[0];
    body.children = body.children.filter(n => n !== typed.node);
    assert.deepEqual(recount(),want);
  }
  assert.deepEqual(lost(picture(1500000),slim),['head image']);
  assert.deepEqual(lost(unit('示例市公安局文件')+picture(1500000),slim),[]);
  const made = write(unit('示例市公安局文件')+dashes+title+text+closing,{decide:b => /局文件$/.test(b.text) ? {disposition:'KEEP',role:'red_head',slots:[]} : /^—/.test(b.text) ? gone : named(b)}), at = made.texts.indexOf(fields.title);
  // 换成段落的下边框会低半行，也细了。
  assert.deepEqual(made.texts.slice(0,at).filter(t => t.includes('—')),['————————————————————']);
  assert.equal(made.list.slice(0,at).flatMap(n => all(n,'w:bottom')).length,0);
});
test('封面照来样单独一页：换页写在后一样东西上，封面下面的空行不带走，正文第一页另起',()=>{
  const cover = title+para('').repeat(8);
  for (const [step,sections,at] of [[turn,1,1],[cut(page),2,0]]) {
    const made = write(cover+step+para('')+text+closing);
    assert.deepEqual([made.sections.length,turns(made).length],[sections,at]);
    assert.deepEqual(made.texts.slice(0,4-at),[fields.title,'',...at ? [] : [''],fields.addressee].slice(0,4-at));
  }
  // 目录和标题在同一页上：目录去掉以后，它后面的换页也不要。目录自己一页的，不管是分页分开的还是空行撑开的，标题那一页还是封面；撑开的是清掉的文字，不算。
  const contents = para('目录',{props:center})+para('一、历史情况……………1')+para('二、历史措施……………3'), decide = b => /目录|……|^旧/.test(b.text) ? gone : !b.text && b.disposition === 'FLOW' ? {disposition:'KEEP',role:'body',slots:[]} : named(b);
  assert.deepEqual([contents+turn,turn+contents+turn,para('',{props:'<w:spacing w:line="700" w:lineRule="exact"/>'}).repeat(14)+contents+turn,para('旧起草说明',{props:'<w:spacing w:line="700" w:lineRule="exact"/>'}).repeat(14)+contents+turn].map(step => turns(write(title+step+text+closing,{decide})).length),[0,1,1,0]);
  // 封面上的日期把空行隔成两截的，合起来够半页也算。
  const airy = para('',{props:'<w:spacing w:line="700" w:lineRule="exact"/>'}).repeat(7), day = para('2026年8月',{props:center}), dated = b => b.text === '2026年8月' ? {disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:0,end:7,kind:'single',required:false,policy:'user_only'}]} : decide(b);
  const large = '<w:p><w:pPr><w:rPr><w:sz w:val="84"/></w:rPr></w:pPr></w:p>'.repeat(9);
  assert.deepEqual([airy+day+airy,large+day+large.slice(0,large.length/3),day].map(step => turns(write(title+step+contents+text,{decide:dated})).length),[1,1,0]);
  assert.equal(turns(write(title+contents+turn+text+closing,{decide:b => b.text === '目录' ? {...keep,role:'subtitle'} : decide(b)})).length,0);
  // 后一页开头的小标题认成了标题的续行，也不把封面和正文连到一起。同一页上的续行才跟着标题去掉。
  const again = b => /^旧/.test(b.text) ? {...gone,role:'title_continuation'} : named(b);
  assert.deepEqual([turn+para('旧填写说明'),para('旧标题第二行')].map(step => turns(write(title+step+text+closing,{decide:again})).length),[1,0]);
});
