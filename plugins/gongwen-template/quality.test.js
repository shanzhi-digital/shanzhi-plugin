// 成品质量：识别正确以后，写出来的公文版式要和来样一致，没有空白页和残留。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,run} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';

const para = (text,{jc='',ind='',num='',fmt='<w:sz w:val="32"/>',inner='',props=''}={}) => '<w:p><w:pPr>'+num+props+(ind ? '<w:ind '+ind+'/>' : '')+(jc ? '<w:jc w:val="'+jc+'"/>' : '')+'</w:pPr>'+
  (text ? run(text,'<w:rPr>'+fmt+'</w:rPr>') : '')+inner+'</w:p>';
const first = {ind:'w:firstLine="640"'}, right = {jc:'right'};
const head = [para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'}),para('各有关单位：'),para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',first),
  para('各单位要对照任务清单逐项推进，确保按期完成。',first)].join('');
const closing = para('示例市教育局',right)+para('2026年10月7日',right);
const portrait = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>', landscape = '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>';
const sectionEnd = size => '<w:p><w:pPr><w:sectPr>'+size+'</w:sectPr></w:pPr></w:p>';
const newPage = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
// 夹具自带的收尾分节没有纸张大小，换成常见的 A4。
function sample(body,last=portrait,extra={},rels='') {
  const zip = readZip(fixture(body,extra,rels));
  zip.set(MAIN,zip.get(MAIN).toString().replace('<w:pgMar w:top="2222"/>',last));
  return writeZip(zip);
}
/** 旧附件整批清除，其余按识别结果。 */
const drop = (parsed,from) => ({...parsed,blocks:parsed.blocks.map((b,i,list) => {
  const start = list.findIndex(x => x.text === from);
  return start >= 0 && i >= start && b.part === MAIN && b.text.trim() && b.role !== 'print_info' && !b.slots.some(s => s.key === 'print_info') ? {...b,disposition:'REMOVE',drop:true,slots:[]} : b.disposition === 'REVIEW' ? {...b,disposition:'REMOVE',slots:[]} : b;
})});
const fields = {title:'关于开展冬季安全检查的通知',addressee:'各镇人民政府：',signer:'云溪区应急管理局',date:'2027年1月15日',print_info:'云溪区应急管理局办公室　2027年1月15日印发'};
function write(parsed,values={},bodyMarkdown='新正文第一段。\n新正文第二段。') {
  const compiled = compileTemplate(parsed), docx = renderDocument({...compiled,fields:{...fields,...values},bodyMarkdown}).docx;
  const body = child(child(parseXml(readZip(docx).get(MAIN)),'w:document'),'w:body').children.filter(n => n.attrs);
  return {compiled,docx,body,texts:body.filter(n => n.name === 'w:p').map(textOf),sections:body.flatMap(n => all(n,'w:sectPr'))};
}

test('清掉旧附件以后，它前后的分节、分页和空段落不留成空白页',()=>{
  const appendix = para('附件',{})+para('任务分工表',{jc:'center'})+para('')+para('一、逐项列出旧任务和旧责任人。',first);
  // 附件单独成一节，横排：整节去掉，落款所在的竖排页收尾。
  const turned = write(drop(parseDocx(sample(head+closing+sectionEnd(portrait)+appendix+para('')+para(''),landscape)),'附件'));
  assert.equal(turned.sections.length,1);
  assert.match(JSON.stringify(turned.sections[0]),/"w:w":"11906"/);
  assert.deepEqual(turned.texts.slice(-2),['云溪区应急管理局','2027年1月15日']);
  assert.deepEqual(turned.compiled.notes.filter(n => /分节/.test(n)),[]);
  // 分节符挂在日期那一段上时同样处理。
  const dated = write(drop(parseDocx(sample(head+para('示例市教育局',right)+'<w:p><w:pPr><w:jc w:val="right"/><w:sectPr>'+portrait+'</w:sectPr></w:pPr>'+run('2026年10月7日')+'</w:p>'+appendix,landscape)),'附件'));
  assert.equal(dated.sections.length,1);
  assert.equal(dated.texts.at(-1),'2027年1月15日');
  // 附件前面用分页符另起一页，后面还有一串空段落。
  const paged = write(drop(parseDocx(sample(head+closing+newPage+appendix+para('')+para(''))),'附件'));
  assert.equal(paged.texts.at(-1),'2027年1月15日');
  assert.ok(!paged.body.some(n => all(n,'w:br').some(b => b.attrs['w:type'] === 'page')));
});
test('旧附件夹在落款和版记之间时，清掉后版记接在落款后面',()=>{
  const imprint = '<w:p><w:pPr><w:pBdr><w:top w:val="single"/><w:bottom w:val="single"/></w:pBdr></w:pPr>'+run('示例市教育局办公室　　　2026年10月7日印发')+'</w:p>';
  const appendix = para('附件')+para('任务分工表',{jc:'center'})+para('一、逐项列出旧任务和旧责任人。',first);
  for (const body of [closing+sectionEnd(portrait)+appendix+sectionEnd(portrait)+appendix.replace('附件','附件2')+para('')+para('')+para('')+imprint,closing+newPage+appendix+para('')+para('')+para('')+newPage+imprint]) {
    const {sections,texts,body:nodes} = write(drop(parseDocx(sample(head+body)),'附件'));
    assert.equal(sections.length,1);
    assert.ok(!nodes.some(n => all(n,'w:br').some(b => b.attrs['w:type'] === 'page')));
    const date = texts.indexOf('2027年1月15日'), last = texts.findIndex(t => t.includes('印发'));
    assert.ok(date > 0 && last > date && last-date <= 2,texts.join('|'));
  }
  // 附件后面另有横排的正文以外内容时版面不同，不强行合并。
  const kept = write(drop(parseDocx(sample(head+closing+sectionEnd(portrait)+appendix+imprint,landscape)),'附件'));
  assert.equal(kept.sections.length,2);
});
test('版记的上边线画在旧附件后面的空段落里时要留下',()=>{
  const line = '<w:p><w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r></w:p>';
  const parsed = parseDocx(sample(head+closing+para('附件')+para('一、逐项列出旧任务和旧责任人。',first)+line+para('示例市教育局办公室　　　2026年10月7日印发')));
  const cleared = drop(parsed,'附件'), at = cleared.blocks.findIndex(b => all(b.node,'v:line').length);
  cleared.blocks[at] = {...cleared.blocks[at],disposition:'REMOVE',drop:true};
  assert.equal(write(cleared).body.flatMap(n => all(n,'v:line')).length,1);
});
test('可选字段留空后，文末不留空段落；表格后面必须有的那一段照留',()=>{
  const {texts} = write(parseDocx(sample(head+closing+para('')+para('')+para('（此件公开发布）')+para('')+para(''))),{note:''});
  assert.equal(texts.at(-1),'2027年1月15日');
  const table = '<w:tbl><w:tr><w:tc>'+para('抄送：旧单位。')+'</w:tc></w:tr></w:tbl>';
  const {body} = write(parseDocx(sample(head+closing+table+para('')+para(''))),{cc:'区委办公室'});
  assert.deepEqual(body.slice(-3).map(n => n.name),['w:tbl','w:p','w:sectPr']);
  // 带边框的空段落是一条线，不能当空段落删掉。
  const ruled = write(parseDocx(sample(head+closing+'<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr></w:pPr></w:p>'+para(''))));
  assert.equal(all(ruled.body.at(-2),'w:pBdr').length,1);
});

const xmlOf = node => JSON.stringify(node), propsOf = p => child(p,'w:pPr'), indent = p => child(propsOf(p),'w:ind')?.attrs || {};
const paragraphOf = (body,text) => body.find(n => n.name === 'w:p' && textOf(n).includes(text));
test('标题在来样里用换行分成几行，换上新标题后不留多余的空行',()=>{
  const title = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="44"/></w:rPr><w:t>示例市教育局</w:t><w:br/><w:t>关于开展历史事项</w:t><w:br/><w:t>检查的通知</w:t></w:r></w:p>';
  const {body} = write(parseDocx(sample(title+head.slice(head.indexOf('</w:p>')+6)+closing)));
  assert.equal(all(paragraphOf(body,fields.title),'w:br').length,0);
});
test('来样正文首行靠打空格缩进时，新正文同样空两个字',()=>{
  const body = ['　　为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。','　　一、工作安排','　　各单位要对照任务清单逐项推进，确保按期完成。'].map(t => para(t)).join('');
  const {body:out} = write(parseDocx(sample(para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'})+para('各有关单位：')+body+closing)),{},'新正文第一段。\n# 时间安排\n新正文第二段。');
  for (const text of ['新正文第一段','一、时间安排','新正文第二段']) assert.deepEqual([indent(paragraphOf(out,text))['w:firstLine'],indent(paragraphOf(out,text))['w:firstLineChars']],['640','200'],text);
  // 本来就设了首行缩进的不重复加。
  assert.equal(indent(paragraphOf(write(parseDocx(sample(head+closing))).body,'新正文第一段'))['w:firstLine'],'640');
});
test('标题靠缩进或空格摆在中间的，换上长短不同的标题仍然居中',()=>{
  const big = {fmt:'<w:sz w:val="44"/>'}, rest = head.slice(head.indexOf('</w:p>')+6)+closing;
  // 版心 9026，22 磅一个字 440。三行各自居中。
  const lines = [['示例市教育局关于印发',2313],['《历史事项检查管理办法》',1873],['的通知',3853]].map(([t,left]) => para(t,{...big,ind:'w:left="'+left+'"'})).join('');
  const {body} = write(parseDocx(sample(lines+rest))), title = paragraphOf(body,fields.title);
  assert.equal(child(propsOf(title),'w:jc').attrs['w:val'],'center');
  assert.equal(indent(title)['w:left'],'0');
  const spaced = paragraphOf(write(parseDocx(sample(para('　　　　　关于历史事项的通知',big)+rest))).body,fields.title);
  assert.equal(child(propsOf(spaced),'w:jc').attrs['w:val'],'center');
  assert.equal(textOf(spaced),fields.title);
  // 顶格的标题照旧顶格。
  assert.equal(child(propsOf(paragraphOf(write(parseDocx(sample(para('关于历史事项的通知',{...big,fmt:'<w:b/><w:sz w:val="44"/>'})+rest))).body,fields.title)),'w:jc'),undefined);
});
test('空白模板里日期前面的下划线空格，填上日期后不留下来',()=>{
  const u = '<w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr>', plain = '<w:rPr><w:sz w:val="32"/></w:rPr>';
  const date = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r>'+plain+'<w:t xml:space="preserve">                    </w:t></w:r><w:r>'+u+'<w:t xml:space="preserve">      </w:t></w:r>'+run('年',plain)+'<w:r>'+u+'<w:t xml:space="preserve">    </w:t></w:r>'+run('月',plain)+'<w:r>'+u+'<w:t xml:space="preserve">    </w:t></w:r>'+run('日',plain)+'</w:p>';
  const out = paragraphOf(write(parseDocx(sample(head+para('示例市教育局',right)+date))).body,fields.date);
  assert.equal(textOf(out),' '.repeat(20)+fields.date);
  assert.equal(all(out,'w:r').filter(r => all(r,'w:u').length && textOf(r)).length,0);
});
test('提醒填写用的底色不带进成品，固定文字的底色照旧',()=>{
  const mark = '<w:sz w:val="32"/><w:highlight w:val="yellow"/><w:shd w:val="clear" w:fill="FFFF00"/>';
  const {body} = write(parseDocx(sample(para('关于【事项】的通知',{jc:'center',fmt:mark})+para('各有关单位：')+para('【此处填写正文，说明缘由和依据，语言简洁。】请结合实际认真抓好落实。',{...first,fmt:mark})+closing)),{},'新正文。\n# 新标题\n收尾。');
  for (const text of [fields.title,'新正文','收尾']) assert.doesNotMatch(xmlOf(paragraphOf(body,text)),/highlight|FFFF00/,text);
});
const numbered = levels => '<w:numbering '+ns+'>'+levels.map((lvls,i) => '<w:abstractNum w:abstractNumId="'+i+'">'+lvls.map(([start,fmt,text,ind],k) => '<w:lvl w:ilvl="'+k+'"><w:start w:val="'+start+'"/><w:numFmt w:val="'+fmt+'"/><w:lvlText w:val="'+text+'"/>'+
  (ind ? '<w:pPr><w:ind '+ind+'/></w:pPr>' : '')+'</w:lvl>').join('')+'</w:abstractNum>').join('')+levels.map((_,i) => '<w:num w:numId="'+(i+1)+'"><w:abstractNumId w:val="'+i+'"/></w:num>').join('')+'</w:numbering>';
const num = (id,level=0) => '<w:numPr><w:ilvl w:val="'+level+'"/><w:numId w:val="'+id+'"/></w:numPr>';
const listed = (body,levels) => {
  const bytes = sample(body,portrait,{'word/numbering.xml':numbered(levels)},'<Relationship Id="num" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'), zip = readZip(bytes);
  zip.set('[Content_Types].xml',zip.get('[Content_Types].xml').toString().replace('</Types>','<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
  return parseDocx(writeZip(zip));
};
test('自动编号从头数起，下级标题不能随上级重新开始时改成手写编号',()=>{
  const body = para('一、历史部署',first)+para('旧工作安排和旧责任分工已经完成，请各单位对照检查。',first)+para('旧措施落实',{...first,num:num(1)})+para('旧监督检查',{...first,num:num(1)})+para('旧保障措施',{...first,num:num(1)});
  const {docx,body:out} = write(listed(head+body+closing,[[[2,'chineseCounting','%1、']]]),{},'# 总体要求\n新正文。');
  assert.match(readZip(docx).get('word/numbering.xml').toString(),/<w:start w:val="1"\/>/);
  assert.equal(textOf(paragraphOf(out,'总体要求')),'总体要求');
  // 二级标题用的是另一个列表，换到下一个一级标题时会接着往下数。
  const apart = para('旧部署',{...first,num:num(1)})+para('旧责任',{...first,num:num(2)})+para('旧分工',{...first,num:num(2)})+para('旧保障',{...first,num:num(1)})+para('旧经费',{...first,num:num(2)});
  const parsed = listed(head+apart+closing,[[[1,'chineseCounting','%1、']],[[1,'chineseCounting','（%1）','w:left="1280" w:hanging="640"']]]);
  for (const b of parsed.blocks) { if (/^旧(部署|保障)$/.test(b.text)) b.role = 'h1'; if (/^旧(责任|分工|经费)$/.test(b.text)) b.role = 'h2'; }
  const second = write(parsed,{},'# 甲部分\n## 分项一\n## 分项二\n# 乙部分\n## 分项三').body;
  assert.equal(textOf(paragraphOf(second,'分项三')),'（一）分项三');
  assert.equal(child(child(propsOf(paragraphOf(second,'分项三')),'w:numPr'),'w:numId').attrs['w:val'],'0');
});
test('正文不带自动编号，条款由写作的人自己写',()=>{
  const clause = t => para(t,{num:num(1)});
  const parsed = listed(head.slice(0,head.indexOf('为做好')-200 > 0 ? head.lastIndexOf('<w:p>',head.indexOf('为做好')) : 0)+clause('为规范示例工作，提高办理质量，根据有关规定，结合实际制定本办法。')+clause('本办法适用于全市各级各类单位开展的示例工作，法律法规另有规定的从其规定。')+clause('示例工作坚持公开透明、注重实效的原则，按照职责分工推进。')+closing,[[[1,'chineseCounting','第%1条','w:left="640" w:hanging="0"']]]);
  for (const b of parsed.blocks) if (b.numbering === 'auto') Object.assign(b,{role:'body',disposition:'FLOW'});
  const p = paragraphOf(write(parsed).body,'新正文第一段');
  assert.equal(child(child(propsOf(p),'w:numPr'),'w:numId').attrs['w:val'],'0');
  assert.equal(indent(p)['w:firstLine'],'640');
});
test('手写编号的标点跟着来样走',()=>{
  const body = para('一、历史部署',first)+para('(一)旧责任',first)+para('1．旧分工',first)+para('2．旧经费',first)+para('旧工作安排已经完成，请各单位对照检查。',first);
  const {texts} = write(parseDocx(sample(head+body+closing)),{},'# 部署\n## 责任\n### 分工\n### 经费');
  assert.deepEqual(texts.slice(2,6),['一、部署','(一)责任','1．分工','2．经费']);
});
test('联合落款和分行的主送，每行都和第一行同样缩进',()=>{
  const signer = para('　　　　　　　　　　　　　　示例市教育局',{ind:'w:firstLine="640"'})+para('　　　　　　　　　　　　　　2026年10月7日',{ind:'w:firstLine="640"'});
  const {body,texts} = write(parseDocx(sample(head+signer)),{signer:'云溪区应急管理局\n云溪区消防救援大队',addressee:'各镇人民政府：\n区直各部门'});
  const at = texts.indexOf('　'.repeat(14)+'云溪区应急管理局');
  assert.ok(at > 0,texts.join('|'));
  assert.equal(texts[at+1],'　'.repeat(14)+'云溪区消防救援大队');
  assert.deepEqual(indent(body[at+1]),indent(body[at]));
  // 段前空两行的落款，只有第一行前面空。
  const spaced = write(parseDocx(sample(head+para('示例市教育局',{jc:'right',props:'<w:spacing w:before="1120" w:after="80"/>'})+para('2026年10月7日',right))),{signer:'云溪区应急管理局\n云溪区消防救援大队'}).body;
  assert.deepEqual(['云溪区应急管理局','云溪区消防救援大队'].map(t => child(propsOf(paragraphOf(spaced,t)),'w:spacing').attrs).map(a => [a['w:before'],a['w:after']]),[['1120','0'],['0','80']]);
  // 主送只在最后补冒号。
  assert.deepEqual(texts.slice(1,3),['各镇人民政府：','区直各部门：']);
});
test('附注认成几段时，成品里只写一次',()=>{
  const parsed = parseDocx(sample(head+closing+para('（联系人电话另行通知）',first)+para('（此件公开发布）',first)+para('说明：另行通知',first)));
  for (const b of parsed.blocks) if (/通知）$|公开|^说明/.test(b.text)) Object.assign(b,{disposition:'FIELD',role:'note',given:false,slots:[{key:'note',label:'附注',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]});
  assert.equal(write(parsed,{note:'（此件公开发布）'}).texts.filter(t => t.includes('公开发布')).length,1);
});
test('印发机关靠左、日期靠右，两样分在两格的并成一格',()=>{
  const line = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr><w:ind w:left="320"/></w:pPr>'+run('示例市教育局办公室　　　　　　2026年10月7日印发','<w:rPr><w:sz w:val="28"/></w:rPr>')+'</w:p>';
  const p = paragraphOf(write(parseDocx(sample(head+closing+line))).body,'印发'), stop = all(propsOf(p),'w:tab')[0].attrs;
  // 版心 9026，左边空一个字，右边也空一个字。
  assert.deepEqual([stop['w:val'],stop['w:pos']],['right',String(9026-280)]);
  assert.equal(all(p,'w:r').flatMap(r => r.children.filter(n => n.name === 'w:tab')).length,1);
  assert.equal(textOf(p),'云溪区应急管理局办公室2027年1月15日印发');
  const cell = (t,w) => '<w:tc><w:tcPr><w:tcW w:w="'+w+'" w:type="dxa"/></w:tcPr>'+para(t,{fmt:'<w:sz w:val="28"/>'})+'</w:tc>';
  const parsed = parseDocx(sample(head+closing+'<w:tbl><w:tblGrid><w:gridCol w:w="5400"/><w:gridCol w:w="3600"/></w:tblGrid><w:tr>'+cell('示例市教育局办公室',5400)+cell('2026年10月7日印发',3600)+'</w:tr></w:tbl>'+para('')));
  const table = write(parsed).body.find(n => n.name === 'w:tbl');
  assert.equal(all(table,'w:tc').length,1);
  assert.equal(all(table,'w:gridSpan')[0].attrs['w:val'],'2');
  assert.equal(all(table,'w:tcW')[0].attrs['w:w'],'9000');
  assert.equal(all(table,'w:tab')[0].attrs['w:pos'],String(9000-216));
});
test('附件说明前空一行，第二项和第一项对齐；来样不空行的不空',()=>{
  const markdown = '新正文。\n附件：1.任务分工表\n2.联系人名单\n10.材料清单';
  const {body,texts} = write(parseDocx(sample(head+closing)),{},markdown), at = texts.indexOf('附件：1.任务分工表');
  assert.equal(texts[at-1],'');
  // Word 里 leftChars 是首行的起点，left 是折行后的位置。
  assert.deepEqual([body[at],body[at+1],body[at+2]].map(p => ['leftChars','left','hangingChars','hanging'].map(k => indent(p)['w:'+k])),
    [['200','1920','400','1280'],['500','1920','100','320'],['500','2080','150','480']]);
  // 「附件：」单独一行时把第一项接上去。
  assert.ok(write(parseDocx(sample(head+closing)),{},'新正文。\n附件：\n1.任务分工表\n2.联系人名单').texts.includes('附件：1.任务分工表'));
  const tight = write(parseDocx(sample(head+para('附件：1.旧表',first)+closing)),{},markdown);
  assert.equal(tight.texts[tight.texts.indexOf('附件：1.任务分工表')-1],'新正文。');
});
test('同一行靠空格隔开的内容变长时缩短空格，不折行；放得下时一个空格也不动',()=>{
  const masthead = para('示例市教育局文件',{jc:'center',fmt:'<w:color w:val="FF0000"/><w:sz w:val="72"/>'})+para('示教〔2026〕3号'+'　'.repeat(9)+'签发人：张明');
  const parsed = () => parseDocx(sample(masthead+head+closing));
  const long = write(parsed(),{doc_no:'云溪应急委办函〔2027〕108号',issuer_person:'欧阳明远'}).texts.find(t => t.includes('签发人'));
  assert.ok(/〕108号　{2,}签发人：欧阳明远$/.test(long) && [...long].reduce((n,ch) => n+(ch.codePointAt(0) > 255 ? 1 : 0.5),0) <= 28.2,long);
  assert.ok(write(parsed(),{doc_no:'示教〔2027〕4号',issuer_person:'张明'}).texts.includes('示教〔2027〕4号'+'　'.repeat(9)+'签发人：张明'));
});
test('附件说明的条目不当作标题的样子',()=>{
  const body = para('一、历史部署',first)+para('旧工作安排已经完成，请各单位对照检查。',first)+para('1.旧分工',first)+para('附件：1.旧任务分工表',first)+para('2.旧联系人名单',{ind:'w:firstLine="1600"'})+para('3.旧材料清单',{ind:'w:firstLine="1600"'})+closing;
  const parsed = parseDocx(sample(head+body));
  for (const b of parsed.blocks) if (/^\d\.旧/.test(b.text)) b.role = 'h3';
  const {body:out,compiled} = write(parsed,{},'# 部署\n## 责任\n### 分工');
  assert.equal(indent(paragraphOf(out,'分工'))['w:firstLine'],'640');
  assert.equal(compiled.manifest.maxHeadingLevel,3);
});
test('来样正文开头是让人填写的下划线空白时，不当成首行缩进',()=>{
  const blank = '<w:r><w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">            </w:t></w:r>';
  const body = '<w:p><w:pPr><w:ind w:firstLine="640"/></w:pPr>'+blank+run('同志，经研究同意加入我单位，现将有关情况予以证明，请接洽办理为盼。','<w:rPr><w:sz w:val="32"/></w:rPr>')+'</w:p>';
  const {body:out} = write(parseDocx(sample(para('工作证明',{jc:'center',fmt:'<w:sz w:val="44"/>'})+body+closing)));
  assert.equal(indent(paragraphOf(out,'新正文第一段'))['w:firstLine'],'640');
});
test('落款和日期不分在两页，也不会单独占一页',()=>{
  const {body} = write(parseDocx(sample(head+para('')+para('')+closing)),{signer:'云溪区应急管理局\n云溪区消防救援大队'}), at = body.findIndex(n => textOf(n).includes('新正文第二段'));
  // 正文最后一段、空行、两行落款都跟着下一段走，日期不用。
  assert.deepEqual(body.slice(at-1,at+6).map(n => !!child(propsOf(n),'w:keepNext')),[false,true,true,true,true,true,false]);
  // 几个单位分开写的落款都算。
  const joint = parseDocx(sample(head+para('示例市教育局',right)+para('示例市公安局',right)+para('2026年10月7日',right))), second = joint.blocks.find(b => b.text === '示例市公安局');
  Object.assign(second,{disposition:'FIELD',role:'signer',slots:[{key:'field_2',label:'落款机关2',start:0,end:6,kind:'single',required:false,policy:'user_only'}]});
  const units = write(joint,{field_2:'云溪区消防救援大队'}).body;
  for (const text of ['新正文第二段',fields.signer,'云溪区消防救援大队']) assert.ok(child(propsOf(paragraphOf(units,text)),'w:keepNext'),text);
  // 落款前面另起一页的，照来样。
  const apart = write(parseDocx(sample(head+newPage+closing))).body;
  assert.equal(!!child(propsOf(paragraphOf(apart,'新正文第二段')),'w:keepNext'),false);
  assert.equal(!!child(propsOf(paragraphOf(apart,fields.signer)),'w:keepNext'),true);
});
test('抄送和印发都没填时，不留下空的版记框；填了一样就照来样',()=>{
  const edge = '<w:tcPr><w:tcBorders><w:top w:val="single"/><w:bottom w:val="single"/></w:tcBorders></w:tcPr>';
  const table = '<w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>'+edge+para('抄送：市委办公室。')+'</w:tc></w:tr><w:tr><w:tc>'+edge+para('示例市教育局办公室　　　2026年10月7日印发')+'</w:tc></w:tr></w:tbl>'+para('');
  const lines = '<w:p><w:pPr><w:pBdr><w:top w:val="single"/></w:pBdr></w:pPr></w:p>'+'<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr></w:pPr>'+run('示例市教育局办公室　　　2026年10月7日印发')+'</w:p>';
  // 版记的线也可以是画上去的直线。
  const drawn = '<w:p><w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>'+run('示例市教育局办公室　　　2026年10月7日印发')+'</w:p>';
  assert.equal(write(parseDocx(sample(head+closing+para('')+drawn)),{print_info:''}).body.flatMap(n => all(n,'v:line')).length,0);
  const spot = '<wp:positionV relativeFrom="paragraph"><wp:posOffset>127000</wp:posOffset></wp:positionV>', shape = '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:prstGeom prst="line"/></wps:spPr></wps:wsp></a:graphicData></a:graphic>';
  const anchored = drawn.replace(/<w:pict>.*<\/w:pict>/,'<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><wp:anchor>'+spot+shape+'</wp:anchor></w:drawing>');
  assert.equal(write(parseDocx(sample(head+closing+para('')+anchored)),{print_info:''}).body.flatMap(n => all(n,'w:drawing')).length,0);
  for (const imprint of [table,lines]) {
    const parsed = () => parseDocx(sample(head+closing+para('')+imprint));
    assert.equal(textOf(write(parsed(),{print_info:'',cc:''}).body.filter(n => n.name !== 'w:sectPr').at(-1)),fields.date);
    const kept = write(parsed(),{cc:''}).body;
    assert.ok(kept.some(n => textOf(n).includes('印发')));
    assert.equal(kept.filter(n => n.name === 'w:tbl' || child(propsOf(n),'w:pBdr')).length,imprint === table ? 1 : 2);
  }
});
test('页脚里写死的页码换成会自己变的页码',()=>{
  const footer = text => '<w:ftr '+ns+'><w:p><w:r><w:t>— </w:t></w:r><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>'+text+'</w:t></w:r></w:p></w:ftr>', link = '<Relationship Id="foot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>';
  const made = text => {
    const zip = readZip(sample(head+closing,'<w:footerReference w:type="default" r:id="foot"/>'+portrait,{'word/footer1.xml':footer(text)},link));
    zip.set('[Content_Types].xml',zip.get('[Content_Types].xml').toString().replace('</Types>','<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'));
    return parseXml(readZip(write(parseDocx(writeZip(zip))).docx).get('word/footer1.xml'));
  };
  const foot = made('11 —'), field = all(foot,'w:fldSimple');
  assert.deepEqual(field.map(n => n.attrs['w:instr'].trim()),['PAGE']);
  assert.match(xmlOf(field[0]),/"w:sz".*"28"/);
  assert.equal(all(foot,'w:p').map(textOf).join(''),'— 1 —');
});
test('居中的一行靠空格隔开时，变长了同样缩短空格',()=>{
  const line = para('〔2026〕3号'+' '.repeat(34)+'签发人：张明',{jc:'center'}), masthead = para('示例市教育局文件',{jc:'center',fmt:'<w:color w:val="FF0000"/><w:sz w:val="72"/>'});
  const text = write(parseDocx(sample(masthead+line+head+closing)),{doc_no:'云应急发〔2027〕108号',issuer_person:'欧阳明远'}).texts.find(t => t.includes('签发人'));
  assert.ok(/号 {2,}签发人：欧阳明远$/.test(text) && [...text].reduce((n,ch) => n+(ch.codePointAt(0) > 255 ? 1 : 0.5),0) <= 28.5,text);
});
test('批注框里的说明清除以后，框也不留在标题旁边',()=>{
  const box = '<w:p><w:r><w:pict><v:oval style="position:absolute;width:100pt;height:40pt"><v:textbox><w:txbxContent>'+para('标题用二号小标宋')+'</w:txbxContent></v:textbox></v:oval></w:pict></w:r></w:p>';
  const parsed = parseDocx(sample(box+head+closing));
  for (const b of parsed.blocks) if (b.text === '标题用二号小标宋') Object.assign(b,{disposition:'REMOVE',slots:[]});
  assert.equal(write(parsed).body.flatMap(n => all(n,'v:oval')).length,0);
});
test('正文后面的表格内容全部清除以后，不留下空表格',()=>{
  const cell = text => '<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>'+para(text)+'</w:tc>', table = (...cells) => '<w:tbl><w:tblGrid><w:gridCol w:w="4500"/></w:tblGrid><w:tr>'+cells.map(cell).join('')+'</w:tr></w:tbl>'+para('');
  const clear = parsed => { for (const b of parsed.blocks) if (b.cell && /旧/.test(b.text)) Object.assign(b,{disposition:'REMOVE',slots:[]}); return parsed; };
  const gone = write(clear(parseDocx(sample(head+closing+table('旧单位【待补：日期】','')))));
  assert.equal(gone.body.filter(n => n.name === 'w:tbl').length,0);
  assert.equal(gone.texts.at(-1),fields.date);
  // 只清除了一部分的表格照留。
  const parsed = clear(parseDocx(sample(head+closing+table('旧单位名称','审核栏目'))));
  Object.assign(parsed.blocks.find(b => b.text === '审核栏目'),{disposition:'KEEP',slots:[]});
  assert.equal(write(parsed).body.filter(n => n.name === 'w:tbl').length,1);
});
test('靠空格顶到右边的文号，没有比来样长就一个空格也不动，长了只按多出来的缩',()=>{
  // 按宽空格估算已经超出一行，来样实际放得下，说明本机空格更窄。
  const line = para(' '.repeat(40)+'示教函〔2026〕46号'), masthead = para('示例市教育局文件',{jc:'center',fmt:'<w:color w:val="FF0000"/><w:sz w:val="72"/>'});
  const spaces = doc_no => /^ */.exec(write(parseDocx(sample(masthead+line+head+closing)),{doc_no}).texts.find(t => t.includes('〔2027〕')))[0].length;
  assert.equal(spaces('示教函〔2027〕8号'),40);
  // 段落设了居中、又靠空格顶到右边的，长了同样缩。
  const centered = para(' '.repeat(39)+'示教〔2026〕6号',{jc:'center'});
  assert.match(write(parseDocx(sample(redHead+centered+head+closing)),{doc_no:'云应急发〔2027〕8号'}).texts.find(t => t.includes('〔2027〕')),/^ {30,38}云/);
  // 多两个字，少四个空格。
  assert.equal(spaces('示教安全函〔2027〕46号'),36);
});
test('个别居中的表名不当标题样板，真正的短标题照样用',()=>{
  const long = i => para('（'+'一二三四'[i]+'）旧工作安排。各单位要对照任务清单逐项推进，明确责任人和完成时限，确保按期完成各项任务。',first);
  const parsed = parseDocx(sample(head+[0,1,2,3].map(long).join('')+para('（五）旧任务分工表',{jc:'center'})+closing));
  for (const b of parsed.blocks) if (/^（.）旧/.test(b.text)) Object.assign(b,{role:'h2',disposition:'FLOW',slots:[]});
  const p = paragraphOf(write(parsed,{},'# 部署\n## 责任').body,'责任');
  assert.equal(child(propsOf(p),'w:jc'),undefined);
  assert.equal(indent(p)['w:firstLine'],'640');
  const titled = parseDocx(sample(head+[0,1,2,3].map(long).join('')+para('（五）旧任务分工',{...first,fmt:'<w:b/><w:sz w:val="32"/>'})+closing));
  for (const b of titled.blocks) if (/^（.）旧/.test(b.text)) Object.assign(b,{role:'h2',disposition:'FLOW',slots:[]});
  assert.equal(all(paragraphOf(write(titled,{},'# 部署\n## 责任').body,'责任'),'w:b').length,1);
});
const settled = (parsed, choose = () => undefined) => ({...parsed,blocks:parsed.blocks.map(b => ({...b,...(choose(b) || (b.disposition === 'REVIEW' ? {disposition:'REMOVE',slots:[]} : {}))}))});
const keep = {disposition:'KEEP',slots:[]}, remove = {disposition:'REMOVE',slots:[]}, isBreak = n => n.attrs['w:type'] === 'page';
const redHead = para('示例市教育局文件',{jc:'center',fmt:'<w:color w:val="FF0000"/><w:sz w:val="72"/>'});
const grid = (cells,widths = [5400,3600]) => '<w:tbl><w:tblGrid>'+widths.map(w => '<w:gridCol w:w="'+w+'"/>').join('')+'</w:tblGrid><w:tr>'+cells.map(([text,size = '',inner = '']) => '<w:tc>'+(size && '<w:tcPr>'+size+'</w:tcPr>')+para(text,{fmt:'<w:sz w:val="28"/>',inner})+'</w:tc>').join('')+'</w:tr></w:tbl>'+para('');
test('组合图形里还有红线时，清除框里的文字不连带删掉红线',()=>{
  const group = '<w:p><w:r><w:pict><v:group style="position:absolute;width:440pt;height:60pt"><v:line from="0,50" to="440,50" strokecolor="red"/><v:shape style="position:absolute;width:100pt;height:20pt"><v:textbox><w:txbxContent>'+para('此处填写份号')+'</w:txbxContent></v:textbox></v:shape></v:group></w:pict></w:r></w:p>';
  const {body} = write(settled(parseDocx(sample(redHead+group+head+closing))));
  assert.deepEqual(['v:line','v:shape'].map(name => body.flatMap(n => all(n,name)).length),[1,0]);
  // 批注的引线、流程图的箭头离了文字没有用处，跟着框一起拿掉。
  assert.equal(write(settled(parseDocx(sample(redHead+group.replace(' strokecolor="red"','')+head+closing)))).body.flatMap(n => all(n,'v:line')).length,0);
});
test('机关名里有生僻字时，缩短空格不会误删后面的字',()=>{
  const line = para('示教〔2026〕3号'+'　'.repeat(9)+'签发人：张明');
  assert.match(write(parseDocx(sample(redHead+line+head+closing)),{doc_no:'𠮷溪应急委办函〔2027〕108号',issuer_person:'欧阳明远'}).texts.find(t => t.includes('108')),/^𠮷溪应急委办函〔2027〕108号　{2,}签发人：欧阳明远$/);
});
test('版记两格并成一格时，宽度写法不同也占满两列，格里有图形就不并',()=>{
  const size = (w,type) => '<w:tcW w:w="'+w+'" w:type="'+type+'"/>', names = ['示例市教育局办公室','2026年10月7日印发'];
  for (const [a,b] of [[size('60%','pct'),size('40%','pct')],['',''],[size(5400,'dxa'),size(0,'auto')]]) {
    const cells = write(settled(parseDocx(sample(head+closing+grid([[names[0],a],[names[1],b]]))))).body.flatMap(n => all(n,'w:tc'));
    assert.equal(cells.length,1);
    assert.equal(all(cells[0],'w:gridSpan')[0]?.attrs['w:val'],'2');
    assert.match(all(cells[0],'w:tcW')[0]?.attrs['w:w'] ?? '0',/^\d+$/);
    assert.equal(all(cells[0],'w:tab').find(n => n.attrs['w:val'] === 'right').attrs['w:pos'],'8784');
  }
  const wide = size(5400,'dxa'), narrow = size(3600,'dxa'), line = '<w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>';
  const anchor = '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><wp:anchor><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:prstGeom prst="line"/></wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  for (const [left,right] of [[anchor,''],['',anchor],['',line]]) {
    const {body} = write(settled(parseDocx(sample(head+closing+grid([[names[0],wide,left],[names[1],narrow,right]])))));
    assert.equal(body.flatMap(n => [...all(n,'w:drawing'),...all(n,'v:line')]).length,1);
    assert.ok(body.some(n => textOf(n).includes('云溪区应急管理局办公室')));
  }
});
test('清掉前一个附件、保留后一个时，后一个仍然另起一页',()=>{
  const cell = '<w:tcW w:w="4500" w:type="dxa"/>', first = para('附件1')+grid([['旧单位名单',cell],['旧责任人名单',cell]]), second = para('附件2')+para('参会回执',{jc:'center'})+grid([['单位名称',cell],['联系电话',cell]]);
  for (const step of [newPage,sectionEnd(portrait)]) {
    const {body} = write(settled(parseDocx(sample(head+closing+step+first+step+second)),b => /^(?:附件1|旧)/.test(b.text) ? remove : /^(?:附件2|参会回执|单位名称|联系电话)$/.test(b.text) ? keep : undefined));
    const at = body.findIndex(n => textOf(n) === '附件2'), from = body.findIndex(n => textOf(n) === fields.date), turns = body.slice(from,at+1).filter(n => all(n,'w:sectPr').length || all(n,'w:pageBreakBefore').length || all(n,'w:br').some(isBreak));
    assert.equal(turns.length,1);
    assert.ok(!body.some(n => n.name === 'w:tbl' && !textOf(n).trim()));
  }
});
test('白字配深色底的标题，底色照留',()=>{
  const title = fill => '<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="'+fill+'"/><w:jc w:val="center"/></w:pPr>'+run('关于历史事项的通知','<w:rPr>'+(fill === 'C00000' ? '<w:color w:val="FFFFFF"/>' : '')+'<w:sz w:val="44"/></w:rPr>')+'</w:p>';
  const shades = fill => all(write(parseDocx(sample(head.replace(/^<w:p>.*?<\/w:p>/,title(fill))+closing))).body[0],'w:shd').length;
  assert.deepEqual([shades('C00000'),shades('FFFF00')],[1,0]);
});
test('版记上方带边框的空段，不跟着旧附件一起清掉',()=>{
  const edge = '<w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="8"/></w:pBdr></w:pPr></w:p>', appendix = para('附件')+para('任务分工表',{jc:'center'})+para('一、逐项列出旧任务和旧责任人。',first);
  const {body} = write(settled(parseDocx(sample(head+closing+newPage+appendix+edge+para('抄送：市委办公室。')+para('示例市教育局办公室　　　2026年10月7日印发'))),b => b.old === 'appendix' && b.disposition === 'REVIEW' ? {...remove,drop:true} : undefined),{cc:'区委办公室'});
  assert.equal(body.filter(n => all(n,'w:pBdr').length).length,1);
  assert.ok(!body.some(n => all(n,'w:br').some(isBreak)));
});
test('抄送写在版头时，留空不影响下面的红线',()=>{
  const red = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:color="FF0000"/></w:pBdr></w:pPr></w:p>';
  const {body} = write(settled(parseDocx(sample(redHead+para('示教〔2026〕3号',{jc:'center'})+para('抄送：市委办公室。')+red+head+closing))),{doc_no:'云应急发〔2027〕8号',cc:''});
  assert.equal(body.filter(n => all(n,'w:pBdr').length).length,1);
});
test('清掉正文后面的旧表格，落款前的空行照来样',()=>{
  const {texts} = write(settled(parseDocx(sample(head+grid([['旧单位名单'],['旧责任人名单']])+para('')+para('')+closing)),b => /^旧/.test(b.text) ? {...remove,drop:true} : undefined));
  assert.deepEqual(texts.slice(-6),['新正文第二段。','','','','云溪区应急管理局','2027年1月15日']);
});
test('正文只有短条目和附件说明时，新正文仍用来样的字号和缩进',()=>{
  const items = ['一、会议时间：另行通知','二、会议地点：第一会议室','三、参会人员：各科室负责人','附件：1.参会回执'].map(t => para(t,first)).join('');
  const p = paragraphOf(write(settled(parseDocx(sample(para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'})+para('各有关单位：')+items+closing)))).body,'新正文第一段');
  assert.equal(all(p,'w:sz')[0]?.attrs['w:val'],'32');
  assert.equal(indent(p)['w:firstLine'],'640');
});
test('段首误打的一个空格、自动编号后面的空格，都不算缩进',()=>{
  const slip = parseDocx(sample(para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'})+para('各有关单位：')+para(' 为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',first)+closing));
  assert.equal(indent(paragraphOf(write(slip).body,'新正文第一段'))['w:firstLine'],'640');
  const item = t => para('　'+t,{num:num(1)}), work = para('旧工作安排和旧责任分工已经完成，请各单位对照检查。',first);
  const parsed = listed(head+item('旧总体要求')+work+item('旧保障措施')+work+closing,[[[1,'chineseCounting','%1、','w:left="640" w:hanging="640"']]]);
  for (const b of parsed.blocks) if (b.numbering === 'auto') Object.assign(b,{role:'h1',disposition:'FLOW',slots:[]});
  assert.deepEqual(indent(paragraphOf(write(settled(parsed),{},'# 新标题\n新正文。').body,'新标题')),{});
});
test('边框写在上级样式里的空段也是分隔线，不删',()=>{
  const styles = '<w:styles '+ns+'><w:style w:type="paragraph" w:styleId="Line"><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8"/></w:pBdr></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Line2"><w:basedOn w:val="Line"/></w:style></w:styles>';
  const {body} = write(parseDocx(sample(head+closing+'<w:p><w:pPr><w:pStyle w:val="Line2"/></w:pPr></w:p>',portrait,{'word/styles.xml':styles})));
  assert.equal(body.flatMap(n => all(n,'w:pStyle')).length,1);
});
test('一项内容分几行填写时，分页跟着最后一行，印发日期照样靠右',()=>{
  const note = '<w:p><w:pPr><w:ind w:firstLine="640"/></w:pPr>'+run('（此件公开发布）','<w:rPr><w:sz w:val="32"/></w:rPr>')+'<w:r><w:br w:type="page"/></w:r></w:p>';
  const {body} = write(settled(parseDocx(sample(head+closing+note+para('附件2')+para('参会回执',{jc:'center'}))),b => /^(?:附件2|参会回执)$/.test(b.text) ? keep : undefined),{note:'（联系人：李四）\n（此件公开发布）'});
  assert.deepEqual(body.filter(n => all(n,'w:br').some(isBreak)).map(textOf),['（此件公开发布）']);
  const issue = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr></w:pPr>'+run('示例市教育局办公室　　　　　　2026年10月7日印发','<w:rPr><w:sz w:val="28"/></w:rPr>')+'</w:p>';
  const last = write(parseDocx(sample(head+closing+issue)),{print_info:'云溪区应急管理局办公室\n云溪区消防救援大队办公室　2027年1月15日印发'}).body.at(-2);
  assert.equal(all(last,'w:r').flatMap(r => r.children).filter(n => n.name === 'w:tab').length,1);
});
test('自己写的标记两边留的下划线空白不动，标题旁边文本框里的制表符也不动',()=>{
  const u = '<w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr>', own = '<w:p>'+run('单位名称：','<w:rPr><w:sz w:val="32"/></w:rPr>')+'<w:r>'+u+'<w:t xml:space="preserve">    {{单位名称}}    </w:t></w:r></w:p>';
  const compiled = compileTemplate(settled(parseDocx(sample(para('{{标题}}',{jc:'center'})+own+para('{{正文}}')))));
  const docx = renderDocument({...compiled,fields:Object.fromEntries(compiled.manifest.fields.map(f => [f.key,f.key === 'title' ? '工作证明' : '云溪区应急管理局'])),bodyMarkdown:'正文。'}).docx;
  assert.ok(textOf(parseXml(readZip(docx).get(MAIN))).includes('单位名称：    云溪区应急管理局    '));
  const box = '<w:r><w:pict><v:shape style="position:absolute;width:100pt;height:20pt"><v:textbox><w:txbxContent><w:p><w:r><w:tab/></w:r><w:r><w:t>内部资料</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>';
  const title = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+box+run('关于历史事项的通知','<w:rPr><w:sz w:val="44"/></w:rPr>')+'</w:p>';
  const {body} = write(settled(parseDocx(sample(head.replace(/^<w:p>.*?<\/w:p>/,title)+closing)),b => b.text === '内部资料' ? keep : undefined));
  assert.equal(all(body[0],'w:tab').length,1);
});
test('正文后面的空表格里画着版记线时，线不丢',()=>{
  const line = '<w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>';
  const {body} = write(settled(parseDocx(sample(head+closing+grid([['旧单位名单','',line]],[9000])+para('抄送：市委办公室。'))),b => b.text === '旧单位名单' ? remove : undefined),{cc:'区委办公室'});
  assert.equal(body.flatMap(n => all(n,'v:line')).length,1);
});
test('空格用西文字体、前面是汉字时，按预览里更宽的排法缩短，不让签发人折行',()=>{
  const line = para('示教〔2026〕3号'+' '.repeat(28)+'签发人：张明',{fmt:'<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="32"/>'});
  const spaces = values => / {2,}/.exec(write(parseDocx(sample(redHead+line+head+closing)),values).texts.find(t => t.includes('签发人')))[0].length;
  const long = spaces({doc_no:'云应急发〔2027〕108号',issuer_person:'欧阳明远'});
  assert.ok(long >= 15 && long <= 19,String(long));
  assert.equal(spaces({doc_no:'示教〔2027〕8号',issuer_person:'李明'}),28);
});
