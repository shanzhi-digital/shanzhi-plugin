// 成品质量：识别正确以后，写出来的公文版式要和来样一致，没有空白页和残留。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,run,cpu} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {missingFields,renderDocument} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,el,parseXml,textOf} from './lib/xml.js';
import {createFormatter,describeLines,textWidth} from './lib/format.js';
import {inPoints} from './lib/adjust.js';
import { levelGuide, numberShape } from './lib/numbers.js';
import {blankTest} from './lib/tidy.js';
import {sha256} from './lib/common.js';
import {imprintOf,sunk} from './test-support.js';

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
  // 用例自己写了页脚引用的，不用夹具补的那一个。
  const auto = rels.includes('Target="footer') ? /(?:<w:footerReference[^>]*>)?<w:pgMar w:top="2222"\/>/ : '<w:pgMar w:top="2222"/>';
  zip.set(MAIN,zip.get(MAIN).toString().replace(auto,last));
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
  // 关系编号都换成了我们自己起的。核对页脚时看它指向哪个文件，再换回来样里的编号。
  const files = readZip(docx), place = data => new Map([...String(data).matchAll(/Id="([^"]*)"[^>]*Target="([^"]*)"/g)].map(m => [m[1],m[2]])), now = place(files.get('word/_rels/document.xml.rels')), then = new Map([...place(parsed.files.get('word/_rels/document.xml.rels'))].map(([id,to]) => [to,id]));
  for (const n of body.flatMap(n => all(n,'w:footerReference'))) { assert.match(n.attrs['r:id'],/^GwtPart\d+$/); n.attrs['r:id'] = then.get(now.get(n.attrs['r:id'])); }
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
    const {sections,body:nodes} = write(drop(parseDocx(sample(head+body)),'附件'));
    assert.equal(sections.length,1);
    assert.ok(!nodes.some(n => all(n,'w:br').some(b => b.attrs['w:type'] === 'page')));
    const date = nodes.findIndex(n => textOf(n) === '2027年1月15日'), last = nodes.findIndex(n => textOf(n).includes('印发'));
    assert.ok(date > 0 && last > date && last-date <= 2,nodes.map(textOf).join('|'));
    assert.equal(imprintOf(nodes),'—云溪区应急管理局办公室2027年1月15日印发—');
  }
  // 版记原来在横排页上，附件清掉以后只剩版记，接到竖排的正文后面。
  const turned = write(drop(parseDocx(sample(head+closing+sectionEnd(portrait)+appendix+imprint,landscape)),'附件'));
  assert.equal(turned.sections.length,1);
  assert.match(JSON.stringify(turned.sections[0]),/"w:w":"11906"/);
  // 横排页上另有保留的内容时版面不同，不强行合并。
  const kept = write(settled(parseDocx(sample(head+closing+sectionEnd(portrait)+appendix+para('意见反馈表',{jc:'center'}),landscape)),b => b.text === '意见反馈表' ? keep : /^附件$|分工表|旧责任人/.test(b.text) ? {...remove,drop:true} : undefined));
  assert.equal(kept.sections.length,2);
});
test('版记的上边线画在旧附件后面的空段落里时要留下',()=>{
  const line = '<w:p><w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r></w:p>';
  const parsed = parseDocx(sample(head+closing+para('附件')+para('一、逐项列出旧任务和旧责任人。',first)+line+para('示例市教育局办公室　　　2026年10月7日印发')));
  const cleared = drop(parsed,'附件'), at = cleared.blocks.findIndex(b => all(b.node,'v:line').length);
  cleared.blocks[at] = {...cleared.blocks[at],disposition:'REMOVE',drop:true};
  assert.equal(imprintOf(write(cleared).body),'—云溪区应急管理局办公室2027年1月15日印发');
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

const turnsAt = body => body.filter(n => all(n,'w:pageBreakBefore').some(b => b.attrs['w:val'] !== '0') || all(n,'w:br').some(b => b.attrs['w:type'] === 'page'));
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
  for (const text of ['新正文第一段','一、时间安排','新正文第二段']) assert.deepEqual([indent(paragraphOf(out,text))['w:firstLine'],indent(paragraphOf(out,text))['w:firstLineChars']],['640','0'],text);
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
test('主送前面那段让人填的下划线空格，填了主送就不留；名称自己带的下划线和前面的缩进照来样',()=>{
  const u = '<w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr>', plain = '<w:rPr><w:sz w:val="32"/></w:rPr>', space = (n,fmt) => '<w:r>'+fmt+'<w:t xml:space="preserve">'+' '.repeat(n)+'</w:t></w:r>';
  const body = para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',first)+closing, to = '区安委会各成员单位：';
  const made = line => { const q = parseDocx(sample(para('关于历史事项的通知',{jc:'center'})+'<w:p>'+line+'</w:p>'+body)); assert.ok(q.blocks[1].slots.some(s => s.key === 'addressee')); const p = paragraphOf(write(q,{addressee:to}).body,to.slice(0,-1)); return [textOf(p),all(p,'w:r').filter(r => all(r,'w:u').some(n => n.attrs['w:val'] !== 'none')).map(textOf).join('')]; };
  assert.deepEqual(made(space(15,u)+run('（科室）：',plain)),[to,'']);
  assert.deepEqual(made('<w:r>'+u+'<w:t xml:space="preserve">          （实习单位）</w:t></w:r>'+run('：',plain)),[to,to]);
  assert.deepEqual(made(run('示例市中心医院：',u)),[to,to]);
  assert.deepEqual(made(space(4,plain)+run('各有关单位：',plain)),['    '+to,'']);
});
test('提醒填写用的底色不带进成品，固定文字的底色照旧',()=>{
  const mark = '<w:sz w:val="32"/><w:highlight w:val="yellow"/><w:shd w:val="clear" w:fill="FFFF00"/>';
  const {body} = write(parseDocx(sample(para('关于【事项】的通知',{jc:'center',fmt:mark})+para('各有关单位：')+para('【此处填写正文，说明缘由和依据，语言简洁。】请结合实际认真抓好落实。',{...first,fmt:mark})+closing)),{},'新正文。\n# 新标题\n收尾。');
  for (const text of [fields.title,'新正文','收尾']) assert.doesNotMatch(xmlOf(paragraphOf(body,text)),/highlight|FFFF00/,text);
});
const numbered = levels => '<w:numbering '+ns+'>'+levels.map((lvls,i) => '<w:abstractNum w:abstractNumId="'+i+'">'+lvls.map(([start,fmt,text,ind,more = ''],k) => '<w:lvl w:ilvl="'+k+'"><w:start w:val="'+start+'"/><w:numFmt w:val="'+fmt+'"/>'+more+'<w:lvlText w:val="'+text+'"/>'+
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
  // 自动编号的章条，助手又手写了编号的不写两遍；引用别处的条款留着。
  const law = listed(head+para('旧总则',{num:num(1)})+['旧范围规定如下。','旧依据规定如下。'].map(t => para(t,{num:num(1,1)})).join('')+closing,[[[1,'chineseCounting','第%1章'],[1,'chineseCounting','第%2条']]]);
  for (const b of law.blocks) if (/^旧/.test(b.text)) Object.assign(b,{disposition:'FLOW',role:b.text === '旧总则' ? 'h1' : 'h2',slots:[]});
  const said = write(law,{},'# 第一章 总则\n## 第一条 适用范围。\n## 第十二条规定的情形除外。');
  assert.equal(JSON.parse(said.compiled.prototypes).h2.numbering,'auto');
  assert.deepEqual(said.texts.filter(t => /总则|适用|除外/.test(t)),['总则','适用范围。','第十二条规定的情形除外。']);
  // 二级标题用的是另一个列表，换到下一个一级标题时会接着往下数。
  const apart = para('旧部署',{...first,num:num(1)})+para('旧责任',{...first,num:num(2)})+para('旧分工',{...first,num:num(2)})+para('旧保障',{...first,num:num(1)})+para('旧经费',{...first,num:num(2)});
  const parsed = listed(head+apart+closing,[[[1,'chineseCounting','%1、']],[[1,'chineseCounting','（%1）','w:left="1280" w:hanging="640"']]]);
  for (const b of parsed.blocks) { if (/^旧(部署|保障)$/.test(b.text)) b.role = 'h1'; if (/^旧(责任|分工|经费)$/.test(b.text)) b.role = 'h2'; }
  const second = write(parsed,{},'# 甲部分\n## 分项一\n## 分项二\n# 乙部分\n## 分项三').body;
  assert.equal(textOf(paragraphOf(second,'分项三')),'（一）分项三');
  assert.equal(child(child(propsOf(paragraphOf(second,'分项三')),'w:numPr'),'w:numId').attrs['w:val'],'0');
});
test('标题的编号写法跟来样：章、条、分层数字、不编号的都照写',()=>{
  // 每行写成 [文字, 第几级]，没有级别的是正文。
  const made = (rows, markdown, levels) => {
    const body = head+rows.map(([text,,num = '']) => para(text,{...first,num})).join('')+closing, parsed = levels ? listed(body,levels) : parseDocx(sample(body)), roles = new Map(rows.map(([text,level]) => [text,level ? 'h'+level : 'body']));
    const {body:out,compiled} = write(settled(parsed,b => roles.has(b.text) && {disposition:'FLOW',role:roles.get(b.text),slots:[]}),{},markdown), texts = out.map(textOf), at = texts.indexOf(fields.addressee);
    return {out,styles:JSON.parse(compiled.prototypes),max:compiled.manifest.maxHeadingLevel,texts:texts.slice(at+1,texts.indexOf(fields.signer)).filter(Boolean)};
  };
  const long = '旧内容按照有关规定办理，具体办法由各单位结合实际另行制定。';
  // 条全篇连着数，换了章不从头。自己写了编号的不重复。
  assert.deepEqual(made([['第三章　旧总则',1],['第八条　旧依据',2],['第九条　旧范围',2],['第四章　旧职责',1],['第十条　旧分工',2]],'# 总则\n## 依据\n## 范围\n# 第二章　职责\n## 分工').texts,['第一章　总则','第一条　依据','第二条　范围','第二章　职责','第三条　分工']);
  // 分「第几部分」的，助手自己写了也不重复。
  const portions = made([['第一部分　旧形势',1],['一、旧背景',2],['第二部分　旧任务',1]],'# 形势\n## 背景\n# 第二部分　任务');
  assert.deepEqual([portions.texts,portions.styles.h1.count],[['第一部分　形势','一、背景','第二部分　任务'],'部分']);
  // 一百条以上的照样用汉字接着数。
  const many = made([['第一条　旧依据',1],['第二条　旧范围',1]],Array.from({length:120},() => '# 内容').join('\n')).texts;
  assert.deepEqual([9,98,99,100,109,110,119].map(i => many[i]),['十','九十九','一百','一百零一','一百一十','一百一十一','一百二十'].map(x => '第'+x+'条　内容'));
  // 1.1 前面的数是上一级的。
  assert.deepEqual(made([['一、旧部署',1],['1.1 旧任务',2],['1.2 旧责任',2],['1.2.1 旧要求',3]],'# 部署\n# 保障\n## 经费\n### 来源\n### 用途\n## 人员').texts,['一、部署','二、保障','2.1 经费','2.1.1 来源','2.1.2 用途','2.2 人员']);
  assert.deepEqual(made([['旧背景',1],['旧目标',1],['一、旧任务',1]],'# 背景\n# 目标').texts,['背景','目标']);
  // 正文里自己写着「第×条」的，它下面的从头数，它上面的章接着数。
  assert.deepEqual(made([['第一章 旧总则',1],['第一条 '+long,0],['（一）旧依据',2],['（二）旧范围',2],['第二条 '+long,0],['（一）旧分工',2],['第二章 旧职责',1]],'# 总则\n第一条 内容。\n## 依据\n## 范围\n第二条 内容。\n## 分工\n# 职责').texts,['第一章 总则','第一条 内容。','（一）依据','（二）范围','第二条 内容。','（一）分工','第二章 职责']);
  // 识别放进同一级的「一、」和「（一）」，按写法分到上下级。只有一条的不算，照多数。
  const mixed = made([['一、旧部署',1],['（一）旧任务',1],['（二）旧责任',1],['二、旧保障',1],['（一）旧经费',1]],'# 部署\n## 任务\n## 责任');
  assert.deepEqual([mixed.texts,!!mixed.styles.h2],[['一、部署','（一）任务','（二）责任'],true]);
  assert.equal(made([['一、旧部署',1],['二、旧保障',1],['（一）旧经费',1]],'# 部署').styles.h2,undefined);
  // 上一级空着的，高的那种放到上一级去。
  assert.deepEqual(made([['第一章 旧总则',1],['1、旧任务',3],['1.1 旧责任',3],['1.2 旧分工',3],['2、旧保障',3],['2.1 旧经费',3]],'# 总则\n## 任务\n### 责任\n### 分工').texts,['第一章 总则','1、任务','1.1 责任','1.2 分工']);
  // 「第一部分」和章一样写，下面的「一、」从头数。
  assert.deepEqual(made([['第一部分　旧现状',1],['一、旧任务',2],['二、旧责任',2],['第二部分　旧对策',1]],'# 现状\n## 任务\n# 第二部分 对策\n## 责任').texts,['第一部分　现状','一、任务','第二部分　对策','一、责任']);
  assert.deepEqual(made([['一、旧任务',1],['二、旧责任',1]],'# 任务\n第二部分　说明。\n# 责任').texts,['一、任务','第二部分　说明。','一、责任']);
  // 编号后面换行接名称的，换行不算编号的写法。
  assert.deepEqual(['第一部分\n旧现状','第一部分　：旧现状','第一章\n旧现状'].map(text => numberShape({text},0)),['第一部分','第一部分：','第一章']);
  // 「第一部分，……」「第一部分为……」是正文里的话，不当编号，不抢「一、」的一级。
  for (const [one,two] of [['第一部分，旧要求','第二部分，旧做法'],['第一部分为旧要求','第二部分为旧做法']]) assert.deepEqual(made([['一、旧任务',1],['二、旧责任',1],[one,1],[two,1],['三、旧保障',1]],'# 任务\n# 第一部分是责任').texts,['一、任务','二、第一部分是责任']);
  // 助手照来样写成「第十九  条」、「第 二 条」的，也是自己写的编号，不写两遍。
  assert.deepEqual(made([['第一条　旧任务',1],['第二条　旧责任',1]],'# 第一  条 任务\n# 第 二 条　责任').texts,['第一条　任务','第二条　责任']);
  // 编号后面隔开用的不换行空格、半角空格也算。
  for (const gap of ['\u00a0','\u2002']) assert.deepEqual(made([['第一条'+gap+'旧任务',1],['第二条'+gap+'旧责任',1]],'# 任务').texts,['第一条 任务']);
  // 来样标题前后空一行的照着空，挨着的只空一行，开头末尾不空。空着的一行留着分页的不算。
  const apart = (blank, markdown) => { const {body,texts} = write(settled(parseDocx(sample(head+['一','二'].map(n => blank+para('第'+n+'章 旧职责',{jc:'center'})+blank+para(long,first)).join('')+closing)),b => /^第.章/.test(b.text) ? {disposition:'FLOW',role:'h1',slots:[]} : b.text === long && {disposition:'FLOW',role:'body',slots:[]}),{},markdown), from = texts.indexOf(fields.addressee)+1, to = texts.indexOf(fields.signer); return {texts:texts.slice(from,to),body:body.slice(from,to)}; };
  const wide = apart(para(''),'# 总则\n内容一。\n# 职责\n# 附则');
  assert.deepEqual(wide.texts,['第一章 总则','','内容一。','','第二章 职责','','第三章 附则']);
  assert.ok(child(child(wide.body[1],'w:pPr'),'w:keepNext'),'空着的一行也和下面同页');
  assert.deepEqual(apart('<w:p><w:r><w:br w:type="page"/></w:r></w:p>','# 总则\n内容一。\n# 附则').texts,['第一章 总则','内容一。','第二章 附则']);
  // 自动编号的写法记下来认重复；长得出奇的保存前的闸不认，不记，照样能存。
  assert.deepEqual(['第%1章','（'.repeat(13)+'%1'+'）'.repeat(13)].map(text => made([['旧部署',1,num(1)],['旧任务',1,num(1)]],'# 部署',[[[1,'chineseCounting',text]]]).styles.h1.auto),['第一章　',undefined]);
  // 光有标题、下面空着、紧接着又是标题的，空行是留着填内容的，不照着空；上一级标题写着全文的不算。
  const loose = rows => made(rows.flatMap(row => [['',0],row]).concat([['',0]]),'# 任务').styles.h1.blank;
  assert.equal(loose([['一、旧任务',1],['二、旧责任',1],['三、旧保障',1]]),undefined);
  assert.deepEqual(loose([['一、旧任务',1],['旧做法已经写明，请各单位结合实际抓好落实。',0],['二、旧责任',1],['旧分工已经写明，请各单位结合实际抓好落实。',0],['三、旧保障',1],['旧经费已经写明，请各单位结合实际抓好落实。',0]]),[1,1]);
  assert.deepEqual(loose([['一、旧任务已经写明，请各单位抓好落实。',1],['二、旧责任已经写明，请各单位抓好落实。',1]]),[1,1]);
  // 模板不分条的，「第三条　……」是内容，不当成多写的编号去掉。
  assert.deepEqual(made([['一、旧部署',1],['（一）旧任务',2]],'# 部署\n## 第三条　关于经费\n## 第二章　关于人员\n## 1.2 关于分工').texts,['一、部署','（一）第三条　关于经费','（二）第二章　关于人员','（三）1.2 关于分工']);
  // 助手写的编号只有两种去掉：和模板同一种写法、数字正好轮到，或者整级都连着数。金额、年份、案号、条款引用是内容。
  const plain = [['一、旧部署',1],['（一）旧任务',2]], law = [['第一章 旧总则',1],['第一条 旧范围',2],['第二条 旧依据',2]], dotted = [['一、旧部署',1],['1.1 旧任务',2],['1.2 旧责任',2]], kept = (rows,lines) => made(rows,lines.join('\n')).texts;
  assert.deepEqual(kept(plain,['# 1.5 万元以下补贴标准','## （2026）京01民初123号案','## 第十二条规定的情形','## 5 个重点项目','## 五、六月份安排']),['一、1.5 万元以下补贴标准','（一）（2026）京01民初123号案','（二）第十二条规定的情形','（三）5 个重点项目','（四）五、六月份安排']);
  assert.deepEqual(kept(dotted,['# 部署','## 3.2%利率上限','## 1.5 万元以下','## 1.3 分工']),['一、部署','1.1 3.2%利率上限','1.2 1.5 万元以下','1.3 分工']);
  assert.deepEqual(kept(law,['# 第一章 总则','## 适用范围。','## 第十二条规定的情形，由办公室负责。','# 职责','## 第三条 分工。']),['第一章 总则','第一条 适用范围。','第二条 第十二条规定的情形，由办公室负责。','第二章 职责','第三条 分工。']);
  // 整级连着数的：换一种写法从一数的、同一种写法从别的数起的都去掉；引用别处的「第×条」不去掉。
  assert.deepEqual(kept(plain,['# 1. 部署','## 1）任务','## 2）责任','# 2. 保障','## 1）经费']),['一、部署','（一）任务','（二）责任','二、保障','（一）经费']);
  assert.deepEqual(kept(law,['# 总则','## 第二条 范围。','## 第三条 依据。']),['第一章 总则','第一条 范围。','第二条 依据。']);
  // 只有一条、数字又对不上的，不从一数起的，写法混着的，光有数字没有标点的，都留着。
  assert.deepEqual(kept(law,['# 总则','## 第十二条规定的情形除外。']),['第一章 总则','第一条 第十二条规定的情形除外。']);
  assert.deepEqual(kept(plain,['# 部署','## 2. 任务','## 3. 责任']),['一、部署','（一）2. 任务','（二）3. 责任']);
  assert.deepEqual(kept(plain,['# 部署','## 1 个中心','## 2 个基地']),['一、部署','（一）1 个中心','（二）2 个基地']);
  assert.deepEqual(kept(plain,['# 部署','## 1. 任务','## （二）责任']),['一、部署','（一）1. 任务','（二）责任']);
  assert.deepEqual(kept(dotted,['# 部署','## 1.1 亿元投资','## 分工']),['一、部署','1.1 1.1 亿元投资','1.2 分工']);
  assert.deepEqual(kept([['第一部分　旧现状',1],['第二部分　旧对策',1]],['# 第一部分现状','# 第二部分是对策']),['第一部分　现状','第二部分　第二部分是对策']);
  assert.deepEqual(kept(plain,['# 修改内容','## 第一条修改为以下内容','## 第二条修改为以下内容']),['一、修改内容','（一）第一条修改为以下内容','（二）第二条修改为以下内容']);
  // 换了写法的，小数、日期、数量、「几、几月」留着；小数后面空开、前面的数和上一级对得上的才是编号，一个也算。
  for (const text of ['3.1％的收益增幅','5.1假期值班安排','5.1 假期值班安排','5.1公里管线改造','1.1迎新值班安排','1.1公里管线改造','1.1 公里管线改造','2.1吨物资接收安排','1.5 万元以下补贴标准','1、2月份安排','一、二季度安排']) assert.deepEqual(kept(text[0] === '一' ? [['1. 旧部署',1],['2. 旧任务',1]] : plain,['# '+text]),[(text[0] === '一' ? '1. ' : '一、')+text]);
  for (const text of ['1.1 总体要求','1. 总体要求','1、总体要求','（一）总体要求','一、总体要求','1、2026年总体要求']) assert.deepEqual(kept(plain,['# '+text]),['一、'+text.replace(/^(?:1.1 |1. |1、|（一）|一、)/,'')]);
  assert.deepEqual(kept(plain,['# 3.1公里建设目标','# 3.2公里考核目标']),['一、3.1公里建设目标','二、3.2公里考核目标']);
  assert.deepEqual(kept(plain,['# 1.1 背景','# 1.2 目标']),['一、背景','二、目标']);
  assert.deepEqual(kept(plain,['# 部署','## 1.1公里管网','## 1.2公里道路']),['一、部署','（一）1.1公里管网','（二）1.2公里道路']);
  assert.deepEqual(kept(plain,['# 部署','## 3.1 管网','## 3.2 道路']),['一、部署','（一）3.1 管网','（二）3.2 道路']);
  assert.deepEqual(kept(plain,['# 部署','## 1.1 任务','## 1.2 责任','# 保障','## 2.1 经费']),['一、部署','（一）任务','（二）责任','二、保障','（一）经费']);
  assert.deepEqual(kept([...plain,['1.旧分工',3]],['# 部署','## 任务','## 责任','# 保障','## 经费','### 2.1.1 来源','### 2.1.2 用途']).slice(-2),['1.来源','2.用途']);
  // 引用别处条款的，连着写几条也不当编号；别的几条照样认。
  assert.deepEqual(kept(law,['# 总则','## 第十二条规定的情形，可以报销。','## 第十三条规定的情形，不予报销。']),['第一章 总则','第一条 第十二条规定的情形，可以报销。','第二条 第十三条规定的情形，不予报销。']);
  assert.deepEqual(kept(law,['# 总则','## 第三条 范围。','## 第五条所列事项另行规定。','## 第四条 依据。']),['第一章 总则','第一条 范围。','第二条 第五条所列事项另行规定。','第三条 依据。']);
  // 自动编号的条，换了章从不从头数看列表自己的设置：默认从头，写明不从头的一直数。和章不在一个列表里的，编译时改成手写。
  const clauses = (id, ilvl, more) => made([['旧总则',1,num(1)],['旧范围',2,num(id,ilvl)],['旧职责',1,num(1)],['旧分工',2,num(id,ilvl)]],'# 总则\n## 范围。\n# 职责\n## 第二条 分工。',[[[1,'chineseCounting','第%1章'],[1,'chineseCounting','第%2条','',more]],[[1,'chineseCounting','第%1条']]]).texts.at(-1);
  assert.deepEqual([clauses(1,1),clauses(1,1,'<w:lvlRestart w:val="0"/>'),clauses(1,1,'<w:lvlRestart w:val="1"/>'),clauses(2,0)],['第二条 分工。','分工。','第二条 分工。','第二条　分工。']);
  // 自动编号的列表接不上上一级、要改成手写时，也照列表的写法。
  assert.deepEqual(made([['旧部署',1,num(1)],['旧任务',2,num(2)],['旧责任',2,num(2)],['旧保障',1,num(1)]],'# 部署\n## 任务\n## 责任',[[[1,'chineseCounting','第%1章']],[[1,'decimal','第%1条']]]).texts,['部署','第1条　任务','第2条　责任']);
  // 同级标题一个挨一个的，不写「和下一段同页」，不然整串会一起挪到下一页。
  const {out} = made([['一、旧部署',1],['二、旧保障',1]],'# 部署\n# 保障\n内容。');
  assert.deepEqual(['一、部署','二、保障'].map(text => child(child(out.find(n => textOf(n) === text),'w:pPr'),'w:keepNext')?.attrs['w:val']),['0',undefined]);
});
test('分章分条的：章名居中，条的编号照来样加粗、全文是正文的样子，条全篇接着数；写作说明里说清每一级写什么',()=>{
  const fmt = (name,extra='') => '<w:rPr><w:rFonts w:eastAsia="'+name+'"/>'+extra+'<w:sz w:val="32"/></w:rPr>', chapter = text => '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+run(text,fmt('黑体'))+'</w:p>';
  const article = (n,text) => '<w:p><w:pPr><w:ind w:firstLine="640"/></w:pPr>'+run('第'+n+'条',fmt('黑体'))+run('　'+text,fmt('仿宋'))+'</w:p>', old = '为了加强旧档案管理，根据有关规定，制定本办法。各单位应当遵照执行，不得擅自变更。';
  const part = b => /^第.章/.test(b.text) ? {disposition:'FLOW',role:'h1',slots:[]} : /^第.条/.test(b.text) ? {disposition:'FLOW',role:'h2',slots:[]} : undefined;
  const {body,compiled} = write(settled(parseDocx(sample(head+chapter('第一章　旧总则')+article('一',old)+article('二',old)+chapter('第二章　旧附则')+article('三',old)+closing)),part),{},'# 总则\n## 为规范管理，制定本办法。本办法自印发之日起施行。\n## 第二条 各单位负责落实。\n# 附则\n## 本办法由办公室解释。');
  const lines = body.filter(p => /^第/.test(textOf(p))), styles = JSON.parse(compiled.prototypes);
  assert.deepEqual(lines.map(p => textOf(p)),['第一章　总则','第一条　为规范管理，制定本办法。本办法自印发之日起施行。','第二条　各单位负责落实。','第二章　附则','第三条　本办法由办公室解释。']);
  assert.deepEqual(lines.slice(0,2).map(p => [child(propsOf(p),'w:jc')?.attrs['w:val'],all(p,'w:r').map(r => all(r,'w:rFonts')[0].attrs['w:eastAsia']).join()]),[['center','黑体'],[undefined,'黑体,仿宋']]);
  // 整段的条文不和下一段绑在一页，章名还是绑着。
  assert.deepEqual(lines.slice(0,3).map(p => child(propsOf(p),'w:keepNext')?.attrs['w:val']),[undefined,'0','0']);
  assert.deepEqual(levelGuide(styles),{'#':'写这一章的名称，编号自动加「第几章」','##':'一段写一条的全文，编号自动加「第几条」'});
  // 只写条、不分章的，条还是条，不顶上去当章。
  assert.equal(textOf(write(settled(parseDocx(sample(head+chapter('第一章　旧总则')+article('一',old)+closing)),part),{},'## 各单位负责落实。').body.find(p => /落实/.test(textOf(p)))),'第一条　各单位负责落实。');
  assert.equal(levelGuide({h1:{count:'部分'}})['#'],'写这一部分的名称，编号自动加「第几部分」');
  // 不分章条的不多说；服务器上的样板写着别的字也不照搬。
  assert.deepEqual([{h1:{xml:''}},{h1:{count:'张三'}},null].map(levelGuide),[undefined,undefined,undefined]);
  // 0.1.7 存的模板照它原来的写法：去编号还是老办法，只是年份、案号不再当编号，不分两截，正文里的「第×条」不让编号从头数，标题都和下一段同页。
  const old1 = write(settled(parseDocx(sample(head+para('一、旧部署',first)+para('（一）旧任务',first)+closing)),b => /^(?:一、|（一）)旧/.test(b.text) && {disposition:'FLOW',role:b.text.startsWith('一') ? 'h1' : 'h2',slots:[]})).compiled, {body:kept,...rest1} = JSON.parse(old1.prototypes), {closing:_,was:__,...body0} = kept;
  const plainOld = renderDocument({...old1,prototypes:JSON.stringify({body:body0,...rest1}),fields,bodyMarkdown:'# 部署\n## 1.2 落实。逐项推进。\n## 5、检查\n第二条 内容。\n## 总结\n## （2026）京01民初123号案'}).docx, rows = all(parseXml(readZip(plainOld).get(MAIN)),'w:p').filter(p => /^（.）/.test(textOf(p)));
  assert.deepEqual(rows.map(p => [textOf(p),all(p,'w:t').length,child(propsOf(p),'w:keepNext').attrs['w:val']]),[['（一）1.2 落实。逐项推进。',1,undefined],['（二）检查',1,undefined],['（三）总结',1,undefined],['（四）（2026）京01民初123号案',1,undefined]]);
});
test('标题和正文写在一段里的，开头一句是标题的样子，后面是正文的样子',()=>{
  const bold = '<w:rFonts w:eastAsia="楷体"/><w:b/><w:sz w:val="32"/>', plain = '<w:rFonts w:eastAsia="仿宋"/><w:sz w:val="32"/>', cell = (text,fmt) => run(text,'<w:rPr>'+fmt+'</w:rPr>'), rest = '各单位要按照职责分工认真抓好落实，及时报告进展情况，确保按期完成各项任务，不得拖延。';
  const row = (...cells) => '<w:p><w:pPr><w:ind w:firstLine="640"/></w:pPr>'+cells.map(([text,fmt]) => cell(text,fmt)).join('')+'</w:p>', title = '<w:p><w:pPr><w:ind w:firstLine="640"/></w:pPr>'+cell('一、旧部署','<w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/>')+'</w:p>';
  const made = (rows, markdown) => {
    const body = head+title+rows.join('')+closing, {body:out} = write(settled(parseDocx(sample(body)),b => /^(?:一、旧|（.）|第.条)/.test(b.text) && {disposition:'FLOW',role:b.text.startsWith('一、') ? 'h1' : 'h2',slots:[]}),{},markdown);
    const look = r => (/楷/.test(r['w:eastAsia']) ? '楷' : /黑/.test(r['w:eastAsia']) ? '黑' : '仿');
    return out.filter(n => /^(?:（.）|第.条)/.test(textOf(n))).map(p => all(p,'w:r').map(r => look(all(r,'w:rFonts')[0]?.attrs || {})+(all(r,'w:b').length ? '粗' : '')+(all(r,'w:u').length ? '线' : '')+' '+textOf(r)));
  };
  const lines = '# 部署\n## 加强领导。成立工作专班。\n## 压实责任';
  // 开头一句是楷体加粗的，只到句号为止；单独成行的标题整行都是。
  assert.deepEqual(made([row(['（一）加强旧领导。',bold],[rest,plain]),row(['（二）压实旧责任。',bold],[rest,plain])],lines),[['楷粗 （一）','楷粗 加强领导。','仿 成立工作专班。'],['楷粗 （二）压实责任']]);
  // 来样多数断在冒号的也认冒号；断在句号的不认。标点归在后面一截的也算。
  const goal = '# 部署\n## 目标：建成平台。按期交付。\n## 加强领导。成立工作专班。', stop = (n,mark) => row(['（'+n+'）旧目标'+mark,bold],[rest,plain]), colon = [['楷粗 （一）','楷粗 目标：','仿 建成平台。按期交付。'],['楷粗 （二）','楷粗 加强领导。','仿 成立工作专班。']];
  assert.deepEqual(made([stop('一','：')],goal),colon);
  assert.deepEqual(made([stop('一','：'),stop('二','：'),stop('三','。')],goal),colon);
  assert.deepEqual(made([row(['（一）旧目标',bold],['：'+rest,plain])],goal),colon);
  assert.deepEqual(made([stop('一','：'),stop('二','。'),stop('三','。')],goal)[0],['楷粗 （一）','楷粗 目标：建成平台。','仿 按期交付。']);
  // 只有编号加粗的，后面的字不跟着加粗。
  assert.deepEqual(made([row(['第一条 ',bold],[rest,plain]),row(['第二条 ',bold],[rest,plain])],'# 部署\n## 加强领导'),[['楷粗 第一条 ','仿 加强领导']]);
  // 分界不在句号、冒号上的是强调，不当标题；填空的下划线不带走。
  assert.deepEqual(made([row(['（一）示例某，',bold],[rest,plain])],lines)[0],['仿 （一）','仿 加强领导。','仿 成立工作专班。']);
  assert.deepEqual(made([row(['（一）加强旧领导。',bold],[rest,plain+'<w:u w:val="single"/>'])],lines)[0],['楷粗 （一）','楷粗 加强领导。','仿 成立工作专班。']);
  // 小标题都是深红色的，颜色照来样；字数比后面的正文少，不算偶然。
  const deep = bold.replace('<w:b/>','<w:b/><w:color w:val="C00000"/>'), tone = write(settled(parseDocx(sample(head+title+['一','二'].map(n => row(['（'+n+'）加强旧领导。',deep],[rest,plain])).join('')+closing)),b => /^(?:一、旧|（.）)/.test(b.text) && {disposition:'FLOW',role:b.text.startsWith('一、') ? 'h1' : 'h2',slots:[]}),{},lines).body.find(n => /^（一）/.test(textOf(n)));
  assert.deepEqual(all(tone,'w:r').map(r => all(r,'w:color')[0]?.attrs['w:val']),['C00000','C00000',undefined]);
  // 整段都是一个样子、末尾有几个字不一样的，照整段的。
  assert.deepEqual(made([row(['（一）'+rest+'其中，',bold],['示例某某',plain])],lines)[0],['楷粗 （一）','楷粗 加强领导。','楷粗 成立工作专班。']);
  // 不到一半的段落开头有几个字的强调：整行照各段多数的字，不跟着碰巧选中的那一段加粗。
  assert.deepEqual(made([row(['（一）示例某，',bold],[rest,plain]),row(['（二）'+rest,plain]),row(['（三）'+rest,plain])],lines)[0],['仿 （一）','仿 加强领导。','仿 成立工作专班。']);
  // 条里头一句另有样子的，也只分编号和全文。
  assert.deepEqual(made([row(['第一条 ',plain.replace('仿宋','黑体')],['加强旧领导。',bold],[rest,plain])],'# 部署\n## 加强领导。成立工作专班。'),[['黑 第一条 ','仿 加强领导。成立工作专班。']]);
  // 只有编号另有样子的一级里，也有单独成行的标题：单独一行的整行照它，不把后面的字写成正文的样子。
  const number = n => row(['（'+n+'）',bold],[rest,plain]), solo = n => row(['（'+n+'）加强旧领导',bold]);
  assert.deepEqual(made([solo('一'),number('二')],'# 部署\n## 压实责任')[0],['楷粗 （一）压实责任']);
  assert.deepEqual(made([number('一'),number('二')],'# 部署\n## 压实责任')[0],['楷粗 （一）','仿 压实责任']);
  // 标题后面换行接正文的，分界不在标点上：编号和标题是一个样子，不算只有编号另有样子。
  assert.deepEqual(made([row(['（一）加强旧领导',bold],[rest,plain]),solo('二'),row(['（三）压实旧责任',bold],[rest,plain])],'# 部署\n## 压实责任')[0],['楷粗 （一）压实责任']);
  // 条只看编号：加粗多带了后面几个字的、整条很短的，都是编号加粗、全文照正文。
  for (const item of [[['第一条 示例某，',bold],[rest,plain]],[['第一条 ',bold],['加强旧领导',plain]]]) assert.deepEqual(made([row(...item)],'# 部署\n## 压实责任')[0],['楷粗 第一条 ','仿 压实责任']);
  // 带正文的段落里一半以上分两截的，后面照它的样子，单独成行的标题再多也不算在里头；来样只有单独成行的标题的，后面照正文的样子。
  const alone = n => row(['（'+n+'）加强旧领导',bold]), split = n => row(['（'+n+'）压实旧责任。',bold],[rest,plain.replace('仿宋','黑体')]), even = n => row(['（'+n+'）'+rest,plain]), text = row([rest,plain]);
  assert.deepEqual([[alone('一'),text],[alone('一'),alone('二'),split('三'),text],[split('一'),even('二'),text]].map(rows => made(rows,lines)[0]),['仿','黑','黑'].map(x => ['楷粗 （一）','楷粗 加强领导。',x+' 成立工作专班。']));
  // 带正文的多数整段一个样，照整段的；只有一句话的长段也是，短的一行还是标题的样子。
  const listed = [alone('一'),even('二'),even('三'),split('四'),text], one = '负责本地区示例工作的组织实施和监督检查，按月汇总进展情况，及时报告遇到的问题和下一步打算';
  assert.deepEqual(made(listed,'# 部署\n## 加强领导。成立工作专班。\n## '+one+'\n## 压实责任').map(x => x.map(t => t[0])),[['仿','仿','仿'],['仿','仿'],['楷']]);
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
  const at = texts.indexOf('云溪区应急管理局');
  assert.ok(at > 0,texts.join('|'));
  assert.equal(texts[at+1],'云溪区消防救援大队');
  assert.deepEqual(indent(body[at+1]),indent(body[at]));
  assert.ok(spotOf(body[at]).left > 14);
  // 段前空两行的落款，只有第一行前面空。
  const spaced = write(parseDocx(sample(head+para('示例市教育局',{jc:'right',props:'<w:spacing w:before="1120" w:after="80"/>'})+para('2026年10月7日',right))),{signer:'云溪区应急管理局\n云溪区消防救援大队'}).body;
  assert.deepEqual(['云溪区应急管理局','云溪区消防救援大队'].map(t => child(propsOf(paragraphOf(spaced,t)),'w:spacing').attrs).map(a => [a['w:before'],a['w:after']]),[['1120','0'],['0','80']]);
  // 主送只在最后补冒号。
  assert.deepEqual(texts.slice(1,3),['各镇人民政府：','区直各部门：']);
});
test('印发机关靠左、日期靠右，两样分在两格的并成一格',()=>{
  const line = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr><w:ind w:left="320"/></w:pPr>'+run('示例市教育局办公室　　　　　　2026年10月7日印发','<w:rPr><w:sz w:val="28"/></w:rPr>')+'</w:p>';
  const p = all(write(parseDocx(sample(head+closing+line))).body.findLast(n => n.name === 'w:tbl'),'w:p')[0], stop = all(propsOf(p),'w:tab')[0].attrs;
  // 版心 9026，左边空一个字，右边也空一个字。
  assert.deepEqual([stop['w:val'],stop['w:pos']],['right',String(9026-280)]);
  assert.equal(all(p,'w:r').flatMap(r => r.children.filter(n => n.name === 'w:tab')).length,1);
  assert.equal(textOf(p),'云溪区应急管理局办公室2027年1月15日印发');
  const cell = (t,w) => '<w:tc><w:tcPr><w:tcW w:w="'+w+'" w:type="dxa"/></w:tcPr>'+para(t,{fmt:'<w:sz w:val="28"/>'})+'</w:tc>';
  const parsed = parseDocx(sample(head+closing+'<w:tbl><w:tblGrid><w:gridCol w:w="5400"/><w:gridCol w:w="3600"/></w:tblGrid><w:tr>'+cell('示例市教育局办公室',5400)+cell('2026年10月7日印发',3600)+'</w:tr></w:tbl>'+para('')));
  const table = write(parsed).body.findLast(n => n.name === 'w:tbl');
  assert.equal(all(table,'w:tc').length,1);
  assert.equal(all(table,'w:tcW')[0].attrs['w:w'],'9026');
  assert.equal(all(table,'w:tab')[0].attrs['w:pos'],'9026');
});
test('缩进写「几个字」的，母版和成品里一律换成磅值：字比正文样式大，看到的也还是那么宽；字号和样式一致的不用换',()=>{
  const styles = '<w:styles '+ns+'><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/><w:rPr><w:sz w:val="21"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="two"><w:name w:val="two"/><w:basedOn w:val="a"/><w:pPr><w:ind w:firstLineChars="200" w:firstLine="420"/></w:pPr></w:style></w:styles>';
  const two = {props:'<w:pStyle w:val="two"/>'}, note = '（此件公开发布）', text = ['为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。','各单位要对照任务清单逐项推进，确保按期完成。'].map(t => para(t,two)).join('');
  const {body,compiled} = write(settled(parseDocx(sample(head.slice(0,head.indexOf('</w:p>')+6)+para('各有关单位：',{ind:'w:leftChars="100" w:left="210"'})+text+closing+para(note,{ind:'w:firstLineChars="200" w:firstLine="640"'}),portrait,{'word/styles.xml':styles})),b => b.text === note ? {...keep} : undefined));
  // 首行按这一段的字号，左右按正文样式的字号。
  assert.deepEqual(['各镇人民政府','新正文第一段',note].map(t => ['left','leftChars','firstLine','firstLineChars'].map(k => indent(paragraphOf(body,t))['w:'+k])),[['210','0',undefined,undefined],[undefined,undefined,'640','0'],[undefined,undefined,'640','0']]);
  assert.doesNotMatch(JSON.stringify(all(parseXml(readZip(compiled.cleanDocx).get(MAIN)),'w:ind'))+JSON.stringify(compiled.prototypes),/Chars[\\"]*:[\\"]*-?[1-9]/);
  // 来样这一段开头夹着一截小字，它自己只空出两个小字宽；新写的正文没有这截小字，照正文的字号空两个字。
  const mixed = '<w:p><w:pPr><w:ind w:firstLineChars="200" w:firstLine="420"/></w:pPr>'+run('','<w:rPr><w:sz w:val="21"/></w:rPr>')+run('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。','<w:rPr><w:sz w:val="32"/></w:rPr>')+'</w:p>';
  assert.equal(indent(paragraphOf(write(parseDocx(sample(head.slice(0,head.indexOf('</w:p>')+6)+mixed+mixed+closing))).body,'新正文第一段'))['w:firstLine'],'640');
  // 自己挂着自动编号的，编号那一级的缩进一项一项盖在样式上面：样式写着的字数照样算数，左缩进写几个字的还要加上编号的悬挂。
  const charsLeft = own => points(own,32,'w:firstLineChars'), points = (own, big = 32, name = 'w:firstLine') => { const d = parseXml('<w:document '+ns+'><w:body><w:p><w:pPr><w:pStyle w:val="two"/>'+own+'</w:pPr><w:r><w:rPr><w:sz w:val="'+big+'"/></w:rPr><w:t>字</w:t></w:r></w:p></w:body></w:document>'); inPoints(createFormatter(parseXml(styles),parseXml(numbering)),d); return all(d,'w:ind')[0]?.attrs[name]; }, num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>', numbering = '<w:numbering '+ns+'><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:pPr><w:ind w:left="900" w:hanging="420"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  assert.deepEqual(['',num,num+'<w:ind w:firstLineChars="100"/>',num+'<w:ind w:left="0" w:firstLine="640"/>'].map(own => points(own)),['640','640','320','640']);
  assert.equal(points(num+'<w:ind w:leftChars="400" w:left="1260" w:firstLineChars="0"/>',32,'w:left'),'1260');
  const bare = parseXml('<w:document '+ns+'><w:p><w:pPr>'+num+'</w:pPr></w:p></w:document>'), {left,first:dent} = createFormatter(parseXml(styles),parseXml(numbering)).paragraph(all(bare,'w:p')[0]);
  assert.deepEqual([left,dent],[900,-420]);
  // 识别看的那份清单不算编号的悬挂，编号顶格的小标题不会被说成没有空两格。
  const docs = new Map([[MAIN,bare],['word/styles.xml',parseXml(styles)],['word/numbering.xml',parseXml(numbering.replace('w:left="900"','w:left="420"'))]]), node = all(bare,'w:p')[0];
  node.children[0].children.unshift(el('w:pStyle',{'w:val':'two'}));
  assert.equal(describeLines([{id:'p1',node,part:MAIN,text:'一、总体要求',slots:[]}],docs)[0].indent,420);
  assert.equal(charsLeft(num+'<w:ind w:left="0" w:firstLine="640"/>'),'0');
  // 字和样式一样大的，怎么算都是两个字，照旧写字数，改了字号还会跟着变。
  assert.equal(points('',21),undefined);
});
test('附件说明前空一行，第二项和第一项对齐；来样不空行的不空',()=>{
  const markdown = '新正文。\n附件：1.任务分工表\n2.联系人名单\n10.材料清单';
  const {body,texts} = write(parseDocx(sample(head+closing)),{},markdown), at = texts.indexOf('附件：1.任务分工表');
  assert.equal(texts[at-1],'');
  assert.deepEqual([body[at],body[at+1],body[at+2]].map(p => ['leftChars','left','hangingChars','hanging'].map(k => indent(p)['w:'+k])),
    [['0','1920','0','1280'],['0','1920','0','320'],['0','2080','0','480']]);
  // 「附件：」单独一行时把第一项接上去。
  assert.ok(write(parseDocx(sample(head+closing)),{},'新正文。\n附件：\n1.任务分工表\n2.联系人名单').texts.includes('附件：1.任务分工表'));
  for (const name of ['附件：1.旧表','附：1.旧表']) {
    const tight = write(parseDocx(sample(head+para(name,first)+closing)),{},markdown);
    assert.equal(tight.texts[tight.texts.indexOf('附件：1.任务分工表')-1],'新正文。',name);
  }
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
  // 正文最后两段（最后一段只有一行）、空行、两行落款都跟着下一段走，日期不用。
  assert.deepEqual(body.slice(at-1,at+6).map(n => !!child(propsOf(n),'w:keepNext')),[true,true,true,true,true,true,false]);
  // 最后一段自己就有两行的，前面一段不用跟。
  const long = write(parseDocx(sample(head+closing)),{},'新正文第一段。\n'+'新正文第二段写得比较长，'.repeat(6)+'。').body;
  assert.equal(!!child(propsOf(paragraphOf(long,'新正文第一段')),'w:keepNext'),false);
  // 几个单位分开写的落款都算。
  const joint = parseDocx(sample(head+para('示例市教育局',right)+para('示例市公安局',right)+para('2026年10月7日',right))), second = joint.blocks.find(b => b.text === '示例市公安局');
  Object.assign(second,{disposition:'FIELD',role:'signer',slots:[{key:'field_2',label:'落款机关2',start:0,end:6,kind:'single',required:false,policy:'user_only'}]});
  const units = write(joint,{field_2:'云溪区消防救援大队'}).body;
  for (const text of ['新正文第二段',fields.signer,'云溪区消防救援大队']) assert.ok(child(propsOf(paragraphOf(units,text)),'w:keepNext'),text);
  // 来样正文写满一页、落款前面另起了一页的，新正文长短不同，落款接着正文排。
  const apart = write(parseDocx(sample(head+newPage+closing))).body;
  assert.equal(!!child(propsOf(paragraphOf(apart,'新正文第二段')),'w:keepNext'),true);
  assert.equal(turnsAt(apart).length,0);
});
test('抄送和印发都没填时，不留下空的版记框；只填一样的，空着的那行和它的线去掉',()=>{
  const edge = '<w:tcPr><w:tcBorders><w:top w:val="single"/><w:bottom w:val="single"/></w:tcBorders></w:tcPr>';
  const table = '<w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>'+edge+para('抄送：市委办公室。')+'</w:tc></w:tr><w:tr><w:tc>'+edge+para('示例市教育局办公室　　　2026年10月7日印发')+'</w:tc></w:tr></w:tbl>'+para('');
  const lines = '<w:p><w:pPr><w:pBdr><w:top w:val="single"/></w:pBdr></w:pPr></w:p>'+'<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr></w:pPr>'+run('示例市教育局办公室　　　2026年10月7日印发')+'</w:p>';
  // 版记的线也可以是画上去的直线。
  const drawn = '<w:p><w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>'+run('示例市教育局办公室　　　2026年10月7日印发')+'</w:p>';
  assert.equal(write(parseDocx(sample(head+closing+para('')+drawn)),{print_info:''}).body.flatMap(n => all(n,'v:line')).length,0);
  const spot = '<wp:positionV relativeFrom="paragraph"><wp:posOffset>127000</wp:posOffset></wp:positionV>', shape = '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:prstGeom prst="line"/></wps:spPr></wps:wsp></a:graphicData></a:graphic>';
  const anchored = drawn.replace(/<w:pict>.*<\/w:pict>/,'<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><wp:anchor>'+spot+shape+'</wp:anchor></w:drawing>');
  assert.equal(write(parseDocx(sample(head+closing+para('')+anchored)),{print_info:''}).body.flatMap(n => all(n,'w:drawing')).length,0);
  // 整块版记写在文本框里的，框和线一起去掉；填了就照留。
  const boxed = '<w:p><w:r><w:pict><v:shape id="box" style="position:absolute;width:442pt;height:72pt"><v:textbox><w:txbxContent>'+table.replace(/<w:tr><w:tc>.*?<\/w:tc><\/w:tr>/,'')+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>', boxes = value => write(parseDocx(sample(head+closing+para('')+boxed)),{print_info:value}).body.flatMap(n => all(n,'w:tbl')).length;
  assert.deepEqual([boxes(''),boxes(fields.print_info)],[0,1]);
  // 上边线也可以是一串带下划线的空格。
  const ruled = '<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">                              </w:t></w:r></w:p>';
  assert.equal(textOf(write(parseDocx(sample(head+closing+para('')+ruled+stamped)),{print_info:''}).body.at(-2)),fields.date);
  for (const imprint of [table,lines]) {
    const parsed = () => parseDocx(sample(head+closing+para('')+imprint));
    assert.equal(textOf(write(parsed(),{print_info:'',cc:''}).body.filter(n => n.name !== 'w:sectPr').at(-1)),fields.date);
    const kept = write(parsed(),{cc:''}).body;
    assert.ok(kept.some(n => textOf(n).includes('印发')));
    // 抄送那一行和它的线一起去掉，上下两条线还在。
    assert.equal(imprintOf(kept),'—云溪区应急管理局办公室2027年1月15日印发—');
  }
});
test('页脚里写死的页码换成会自己变的页码',()=>{
  const footer = text => '<w:ftr '+ns+'><w:p><w:r><w:t>— </w:t></w:r><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>'+text+'</w:t></w:r></w:p></w:ftr>', link = '<Relationship Id="foot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>';
  const made = (text, pick = q => q) => {
    const zip = readZip(sample(head+closing,'<w:footerReference w:type="default" r:id="foot"/>'+portrait,{'word/footer1.xml':footer(text)},link));
    zip.set('[Content_Types].xml',zip.get('[Content_Types].xml').toString().replace('</Types>','<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'));
    return parseXml(readZip(write(pick(parseDocx(writeZip(zip)))).docx).get('word/footer1.xml'));
  };
  // 分成几段写，每一段都带着来样的字号：写成 fldSimple 的，软件不理会里面的字号。
  const foot = made('11 —'), codes = all(foot,'w:instrText');
  assert.deepEqual(codes.map(n => textOf(n).trim()),['PAGE']);
  const field = all(foot,'w:r').filter(r => all(r,'w:fldChar').length || all(r,'w:instrText').length || textOf(r) === '1');
  assert.deepEqual(field.map(r => all(r,'w:sz')[0]?.attrs['w:val']),Array(5).fill('28'));
  assert.equal(all(foot,'w:t').map(textOf).join(''),'— 1 —');
  // 总页数前面隔着逗号的也认。
  const both = made('第10页，共12页',q => ({...q,blocks:q.blocks.map(b => /共12页/.test(b.text) ? {...b,disposition:'KEEP',role:'page',slots:[]} : b)}));
  assert.deepEqual(all(both,'w:instrText').map(n => textOf(n).trim()),['PAGE','NUMPAGES']);
  // 来样自己写成 fldSimple 的，也换成分段的写法，字号照旧。
  const own = parseXml(readZip(write(parseDocx(sample(head+closing,'<w:footerReference w:type="default" r:id="foot"/>'+portrait,{'word/footer1.xml':'<w:ftr '+ns+'><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>3</w:t></w:r></w:fldSimple></w:p></w:ftr>'},link))).docx).get('word/footer1.xml'));
  assert.equal(all(own,'w:fldSimple').length,0);
  assert.deepEqual(all(own,'w:r').map(r => all(r,'w:sz')[0]?.attrs['w:val']),Array(5).fill('28'));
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
test('版记两格并成一格时，宽度写法不同也和版心一样宽；格里画的线改成行的边框',()=>{
  const size = (w,type) => '<w:tcW w:w="'+w+'" w:type="'+type+'"/>', names = ['示例市教育局办公室','2026年10月7日印发'];
  for (const [a,b] of [[size('60%','pct'),size('40%','pct')],['',''],[size(5400,'dxa'),size(0,'auto')]]) {
    const cells = write(settled(parseDocx(sample(head+closing+grid([[names[0],a],[names[1],b]]))))).body.flatMap(n => all(n,'w:tc'));
    assert.equal(cells.length,1);
    assert.equal(all(cells[0],'w:tcW')[0].attrs['w:w'],'9026');
    assert.equal(all(cells[0],'w:tab').find(n => n.attrs['w:val'] === 'right').attrs['w:pos'],'9026');
  }
  const wide = size(5400,'dxa'), narrow = size(3600,'dxa'), line = '<w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>';
  const anchor = '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><wp:anchor><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV><wp:extent cx="5400000" cy="0"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:prstGeom prst="line"/></wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  for (const [left,right] of [[anchor,''],['',anchor],['',line]]) {
    const {body} = write(settled(parseDocx(sample(head+closing+grid([[names[0],wide,left],[names[1],narrow,right]])))));
    assert.equal(body.flatMap(n => [...all(n,'w:drawing'),...all(n,'v:line')]).length,0);
    assert.equal(imprintOf(body),'—云溪区应急管理局办公室2027年1月15日印发');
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
  assert.match(imprintOf(body),/^—抄送：区委办公室。/);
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
  const left = own => write(parseDocx(sample(head+closing+'<w:p><w:pPr><w:pStyle w:val="Line2"/>'+own+'</w:pPr></w:p>',portrait,{'word/styles.xml':styles}))).body.flatMap(n => all(n,'w:pStyle')).length;
  assert.equal(left(''),1);
  // 段落自己写明不要边框的，画不出线，照空段收掉。
  assert.equal(left('<w:pBdr><w:bottom w:val="none" w:sz="0"/></w:pBdr>'),0);
});
test('一项内容分几行填写时，分页跟着最后一行，印发日期照样靠右',()=>{
  const note = '<w:p><w:pPr><w:ind w:firstLine="640"/></w:pPr>'+run('（此件公开发布）','<w:rPr><w:sz w:val="32"/></w:rPr>')+'<w:r><w:br w:type="page"/></w:r></w:p>';
  const {body} = write(settled(parseDocx(sample(head+closing+note+para('附件2')+para('参会回执',{jc:'center'}))),b => /^(?:附件2|参会回执)$/.test(b.text) ? keep : undefined),{note:'（联系人：李四）\n（此件公开发布）'});
  // 附注后面的分页写在下一样东西上。
  assert.deepEqual(turnsAt(body).map(textOf),['附件2']);
  assert.deepEqual(body.map(textOf).filter(t => t.startsWith('（')),['（联系人：李四）','（此件公开发布）']);
  const issue = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr></w:pPr>'+run('示例市教育局办公室　　　　　　2026年10月7日印发','<w:rPr><w:sz w:val="28"/></w:rPr>')+'</w:p>';
  const last = all(write(parseDocx(sample(head+closing+issue)),{print_info:'云溪区应急管理局办公室\n云溪区消防救援大队办公室　2027年1月15日印发'}).body.at(-3),'w:p').at(-1);
  assert.equal(all(last,'w:r').flatMap(r => r.children).filter(n => n.name === 'w:tab').length,1);
});
test('自己写的标记两边留的下划线空白不动，标题旁边文本框里的制表符也不动',()=>{
  const u = '<w:rPr><w:sz w:val="32"/><w:u w:val="single"/></w:rPr>', own = '<w:p>'+run('单位名称：','<w:rPr><w:sz w:val="32"/></w:rPr>')+'<w:r>'+u+'<w:t xml:space="preserve">    {{单位名称}}    </w:t></w:r></w:p>';
  const compiled = compileTemplate(settled(parseDocx(sample(para('{{标题}}',{jc:'center'})+own+para('{{正文}}')))));
  const docx = renderDocument({...compiled,fields:Object.fromEntries(compiled.manifest.fields.map(f => [f.key,f.key === 'title' ? '工作证明' : '云溪区应急管理局'])),bodyMarkdown:'正文。'}).docx;
  assert.ok(textOf(parseXml(readZip(docx).get(MAIN))).includes('单位名称：    云溪区应急管理局    '));
  const box = '<w:r><w:pict><v:shape style="position:absolute;width:100pt;height:20pt"><v:textbox><w:txbxContent><w:p><w:r><w:tab/></w:r><w:r><w:t>内部资料</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>';
  const title = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+box+run('关于历史事项的通知','<w:rPr><w:sz w:val="44"/></w:rPr>')+'</w:p>';
  const {body} = write(settled(parseDocx(sample(head.replace(/^<w:p>.*?<\/w:p>/,title)+closing)),b => b.text.trim() === '内部资料' ? keep : undefined));
  assert.equal(all(body[0],'w:tab').length,1);
});
test('正文后面的空表格里画着版记线时，线不丢',()=>{
  const line = '<w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>';
  const {body} = write(settled(parseDocx(sample(head+closing+grid([['旧单位名单','',line]],[9000])+para('抄送：市委办公室。'))),b => b.text === '旧单位名单' ? remove : undefined),{cc:'区委办公室'});
  assert.equal(imprintOf(body),'—抄送：区委办公室。');
  assert.equal(body.filter(n => n.name === 'w:tbl').length,1);
});
test('空格用西文字体、前面是汉字时，按预览里更宽的排法缩短，不让签发人折行',()=>{
  const line = para('示教〔2026〕3号'+' '.repeat(28)+'签发人：张明',{fmt:'<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="32"/>'});
  const spaces = values => / {2,}/.exec(write(parseDocx(sample(redHead+line+head+closing)),values).texts.find(t => t.includes('签发人')))[0].length;
  const long = spaces({doc_no:'云应急发〔2027〕108号',issuer_person:'欧阳明远'});
  assert.ok(long >= 15 && long <= 19,String(long));
  assert.equal(spaces({doc_no:'示教〔2027〕8号',issuer_person:'李明'}),28);
});
const subtitle = (text = '（征求意见稿）') => para(text,{jc:'center',ind:'w:left="0"'}), title = para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'}), rest = head.slice(title.length);
/** 指定某一段作为选填的单独一栏。 */
const optional = (parsed,text,key,label) => settled(parsed,b => b.text === text ? {disposition:'FIELD',role:'subtitle',slots:[{key,label,start:0,end:text.length,kind:'single',required:false,policy:'user_only'}]} : undefined);
const blanks = (texts,from,to) => texts.slice(texts.findIndex(t => t.includes(from))+1,texts.findIndex(t => t.includes(to))).filter(t => !t.trim()).length;
test('副标题留空时整段去掉，前后的空行只留一处；填了就照来样',()=>{
  const made = value => write(optional(parseDocx(sample(title+para('')+subtitle()+para('')+para('')+rest+closing)),'（征求意见稿）','field_sub','副标题'),{field_sub:value}).texts;
  assert.equal(blanks(made(''),fields.title,fields.addressee),2);
  assert.deepEqual([made('（试行）').includes('（试行）'),blanks(made('（试行）'),fields.title,fields.addressee)],[true,3]);
  // 文号常在印发时才编，留着空行等人补。
  assert.equal(blanks(write(optional(parseDocx(sample(title+subtitle('示教〔2026〕3号')+para('')+rest+closing)),'示教〔2026〕3号','doc_no','发文字号'),{}).texts,fields.title,fields.addressee),2);
  // 标题分成两段、中间空着的，换上新标题后不留那几行。
  const split = para('示例市教育局',{jc:'center',fmt:'<w:sz w:val="44"/>'})+para('')+para('')+title+para('')+rest+closing, joint = parseDocx(sample(split)), at = joint.blocks.findIndex(b => b.text === '示例市教育局');
  const lines = {...joint,blocks:joint.blocks.map((b,i) => i === at ? {...b,disposition:'FIELD',role:'title',slots:[{key:'title',label:'公文标题',start:0,end:b.text.length,kind:'single',required:true,policy:'model'}]} : b.text === '关于历史事项的通知' ? {...b,...remove,role:'title_continuation'} : b)};
  assert.equal(blanks(write(settled(lines)).texts,fields.title,fields.addressee),1);
});
test('标题下面的旧单位、旧日期清掉以后，前后的空行不叠在一起',()=>{
  const {texts} = write(settled(parseDocx(sample(title+para('')+para('')+para('示例市教育局办公室编印',{jc:'center'})+para('')+rest+closing)),b => /编印/.test(b.text) ? remove : undefined));
  assert.equal(blanks(texts,fields.title,fields.addressee),2);
  // 旧目录整批清除时同样处理。
  const listed = title+para('')+para('目录',{jc:'center'})+para('')+para('第一部分旧概况')+para('')+para('')+rest+closing;
  assert.equal(blanks(write(settled(parseDocx(sample(listed)),b => /^(?:目录|第一部分旧概况)$/.test(b.text) ? {...remove,drop:true} : b.text ? undefined : {...keep,drop:false})).texts,fields.title,fields.addressee),2);
});
test('正文里的勾选小方框跟着旧正文一起去掉，不堆在新正文后面',()=>{
  const tick = '<w:r><w:pict><v:shape style="width:8.85pt;height:11.7pt"><v:textbox><w:txbxContent><w:p/></w:txbxContent></v:textbox></v:shape></w:pict></w:r>', option = '<w:p>'+tick+run('科研经费')+tick+run('学院经费')+'</w:p>';
  const {body,compiled} = write(settled(parseDocx(sample(head+option+option+closing)),b => /经费/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined));
  assert.equal(body.flatMap(n => all(n,'w:pict')).length,0);
  assert.deepEqual(compiled.notes.filter(n => /图形/.test(n)),[]);
});
test('正文和落款之间夹着联系人等栏目时，落款仍跟着正文走',()=>{
  const {body} = write(settled(parseDocx(sample(head+para('联系人：',first)+para('')+closing)),b => b.text === '联系人：' ? keep : undefined));
  for (const text of ['新正文第二段','联系人：',fields.signer]) assert.ok(child(propsOf(paragraphOf(body,text)),'w:keepNext'),text);
});
const redLine = (offset,cx = 5600000) => '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><wp:anchor><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>'+offset+'</wp:posOffset></wp:positionV><wp:extent cx="'+cx+'" cy="0"/>'+
  '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:prstGeom prst="line"/><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const drawnLine = inner => '<w:p>'+inner+'</w:p>', vmlLine = top => '<w:r><w:pict><v:line from="0,'+top+'pt" to="440pt,'+top+'pt" style="position:absolute" strokecolor="red"/></w:pict></w:r>';
test('函的页底红线固定在第一页页底，不跟着正文往后跑',()=>{
  const letter = line => sample(redHead+drawnLine(redLine(60000))+title+rest.replace('</w:p><w:p><w:pPr></w:pPr></w:p>','</w:p>').replace(/<\/w:p>$/,line+'</w:p>')+closing);
  const {body} = write(settled(parseDocx(letter(redLine(1322070)))),{},'新正文第一段。\n新正文第二段。\n新正文第三段。'), hosts = body.filter(n => all(n,'wp:anchor').length);
  // 两条线都挂在标题上面那一段，页底那条按离纸边 20 毫米定位。
  assert.equal(hosts.length,1);
  assert.ok(body.indexOf(hosts[0]) < body.findIndex(n => textOf(n) === fields.title));
  assert.deepEqual(all(hosts[0],'wp:positionV').map(n => [n.attrs.relativeFrom,textOf(n)]),[['paragraph','60000'],['page',String(16838*635-720000)]]);
  // 老式画法。
  const old = write(settled(parseDocx(letter(vmlLine(104))))).body.flatMap(n => all(n,'v:line'))[0];
  assert.match(old.attrs.style,/mso-position-vertical-relative:page/);
  assert.equal(old.attrs.from,'0,785.2pt');
  // WPS 存的老式画法，位置写在 style 里。
  const wps = '<w:r><w:pict><v:line style="position:absolute;left:0pt;margin-left:-8.4pt;margin-top:104.1pt;height:0pt;width:446.6pt" strokecolor="#FF0000"/></w:pict></w:r>';
  assert.match(write(settled(parseDocx(letter(wps)))).body.flatMap(n => all(n,'v:line'))[0].attrs.style,/margin-top:785\.2pt.*mso-position-vertical-relative:page/);
  // 紧挨着旧正文的红线不是页底那条，跟旧正文一起去掉。
  assert.equal(write(settled(parseDocx(letter(redLine(127000))))).body.filter(n => all(n,'wp:anchor').length).length,1);
});
const footers = (sections,pages) => {
  const names = Object.keys(pages), zip = readZip(sample(sections,'<w:footerReference w:type="default" r:id="'+names.at(-1)+'"/>'+portrait,Object.fromEntries(names.map((id,i) => ['word/footer'+(i+1)+'.xml','<w:ftr '+ns+'>'+pages[id]+'</w:ftr>'])),
    names.map((id,i) => '<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer'+(i+1)+'.xml"/>').join('')));
  zip.set('[Content_Types].xml',zip.get('[Content_Types].xml').toString().replace('</Types>',names.map((_,i) => '<Override PartName="/word/footer'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>').join('')+'</Types>'));
  return zip;
};
const pageField = '<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>', footRef = id => '<w:footerReference w:type="default" r:id="'+id+'"/>', refsOf = section => section.children.filter(n => n.name === 'w:footerReference').map(n => [n.attrs['w:type'],n.attrs['r:id']]);
const oldAppendix = para('附件')+para('任务分工表',{jc:'center'})+para('一、逐项列出旧任务和旧责任人。',first), stamped = para('示例市教育局办公室　　　2026年10月7日印发');
test('两节页边距只差一点、页脚距离不同时照样合并，版记不另起一页',()=>{
  const near = portrait.replace('w:right="1440"','w:right="1428" w:footer="1247"')+'<w:cols w:space="425"/>';
  const {sections} = write(drop(parseDocx(sample(head+closing+sectionEnd(portrait+'<w:cols w:space="720"/>')+oldAppendix+stamped,near)),'附件'));
  assert.equal(sections.length,1);
  // 纸张和页边距都照正文那一节。
  assert.deepEqual(['w:right','w:footer'].map(key => child(sections[0],'w:pgMar').attrs[key]),['1440',undefined]);
});
test('拿掉中间的分节以后，页码还在，也从头连续数',()=>{
  // 页脚写在附件那一节，版记那一节沿用。
  const zip = footers(head+closing+sectionEnd(portrait)+oldAppendix+sectionEnd(footRef('foot')+portrait)+stamped,{foot:pageField});
  zip.set(MAIN,zip.get(MAIN).toString().replace(/(<w:sectPr>)<w:footerReference [^>]*>((?:(?!<w:sectPr>).)*<\/w:sectPr><\/w:body>)/,'$1$2').replace(/<\/w:sectPr><\/w:body>/,'<w:pgNumType w:start="9"/></w:sectPr></w:body>'));
  const {sections} = write(drop(parseDocx(writeZip(zip)),'附件'));
  assert.equal(sections.length,1);
  assert.deepEqual(refsOf(sections[0]),[['default','foot']]);
  assert.equal(child(sections[0],'w:pgNumType')?.attrs['w:start'],undefined);
  // 版面不同、没法合并的，也不从第 9 页数起。
  const wide = write(settled(parseDocx(sample(head+closing+sectionEnd(portrait)+para('意见反馈表',{jc:'center'}),landscape+'<w:pgNumType w:start="9"/>')),b => b.text === '意见反馈表' ? keep : undefined)).sections;
  assert.deepEqual(wide.map(s => child(s,'w:pgNumType')?.attrs['w:start']),[undefined,undefined]);
});
test('前一节有页码、只放版记的后一节没有时，合并后每页都有页码',()=>{
  const {sections} = write(drop(parseDocx(writeZip(footers(head+closing+sectionEnd(footRef('foot')+portrait)+oldAppendix+stamped,{foot:pageField,none:'<w:p/>'}))),'附件'));
  assert.deepEqual([sections.length,refsOf(sections[0]),!!child(sections[0],'w:titlePg')],[1,[['default','foot']],false]);
});
test('只有附件那一节有页码时，拿掉附件后页码留给正文，从头数',()=>{
  const start = '<w:pgNumType w:start="2"/>', {sections} = write(drop(parseDocx(writeZip(footers(head+closing+sectionEnd(portrait+start)+oldAppendix,{foot:pageField}))),'附件'));
  assert.deepEqual([sections.length,refsOf(sections[0]),!!child(sections[0],'w:titlePg'),child(sections[0],'w:pgNumType')?.attrs['w:start']],[1,[['default','foot']],true,undefined]);
  // 版面不同并不成一节、纸宽只差一点取整误差的，页码照样留给正文。
  const apart = portrait.replace('w:w="11906"','w:w="11907"').replace('w:left="1440"','w:left="1800"'), zip = footers(head+closing+sectionEnd(portrait)+oldAppendix,{foot:pageField});
  zip.set(MAIN,zip.get(MAIN).toString().replace(new RegExp(portrait+'(?=</w:sectPr></w:body>)'),apart));
  assert.deepEqual(write(drop(parseDocx(writeZip(zip)),'附件')).sections.map(refsOf),[[['default','foot']]]);
  // 借来的页脚连离纸边多远一起借；自己原来就有的不变。
  const far = n => portrait.replace('w:left="1440"','w:left="1440" w:footer="'+n+'"'), edge = (own,lent) => { const zip = footers(head+closing+sectionEnd(far(own))+oldAppendix,{foot:pageField}); zip.set(MAIN,zip.get(MAIN).toString().replace(new RegExp(portrait+'(?=</w:sectPr></w:body>)'),far(lent))); return write(drop(parseDocx(writeZip(zip)),'附件')).sections.map(s => child(s,'w:pgMar').attrs['w:footer']); };
  assert.deepEqual(edge(0,1004),['1004']);
  const both = footers(head+closing+sectionEnd(footRef('foot')+far(1004))+para('意见反馈表',{jc:'center'}),{foot:pageField});
  both.set(MAIN,both.get(MAIN).toString().replace(new RegExp(portrait+'(?=</w:sectPr></w:body>)'),footRef('foot')+landscape.replace('w:left="1440"','w:left="1440" w:footer="500"')));
  assert.deepEqual(write(settled(parseDocx(writeZip(both)),b => b.text === '意见反馈表' ? keep : undefined)).sections.map(s => child(s,'w:pgMar').attrs['w:footer']),['1004','500']);
});
test('落款排成表格时，也不会单独占一页',()=>{
  const names = ['示例市教育局','示例市公安局'], parsed = settled(parseDocx(sample(head+grid(names.map(x => [x]))+para(''))),b => names.includes(b.text) ? {disposition:'FIELD',role:'signer',slots:[{key:['signer','field_2'][names.indexOf(b.text)],label:['落款机关','落款机关2'][names.indexOf(b.text)],start:0,end:6,kind:'single',required:false,policy:'user_only'}]} : undefined);
  assert.ok(child(propsOf(paragraphOf(write(parsed,{field_2:'云溪区消防救援大队'}).body,'新正文第二段')),'w:keepNext'));
});
test('红线画在页眉里时，标题上面的旧文字清掉后留着空行，标题不会压到红线上',()=>{
  const lead = para('内部资料　注意保存')+para('第三次会议材料'), choose = b => /^(?:内部资料|第三次)/.test(b.text) ? remove : b.part !== MAIN ? {...keep} : undefined;
  const above = header => {
    const zip = readZip(sample(lead+head+closing,'<w:headerReference w:type="default" r:id="top"/>'+portrait,{'word/header1.xml':'<w:hdr '+ns+'><w:p>'+header+'</w:p></w:hdr>'},'<Relationship Id="top" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'));
    const {body} = write(settled(parseDocx(writeZip(zip)),choose));
    return body.findIndex(n => textOf(n) === fields.title);
  };
  assert.deepEqual([above(redLine(1280795)),above('')],[2,0]);
});
test('标题里夹着数字时，整个标题用汉字的字体',()=>{
  const fonts = name => '<w:rPr><w:rFonts w:eastAsia="'+name+'"/><w:sz w:val="44"/></w:rPr>', mixed = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+run('某市',fonts('方正小标宋简体'))+run('2026',fonts('仿宋_GB2312'))+run('年度重点工作报告',fonts('方正小标宋简体'))+'</w:p>';
  const made = write(parseDocx(sample(mixed+rest+closing))).body[0], used = all(made,'w:r').find(r => textOf(r).trim());
  assert.equal(all(used,'w:rFonts')[0].attrs['w:eastAsia'],'方正小标宋简体');
});
test('字体写在样式里的，搬到标题那一段上也写全，不变成标题样式的字体',()=>{
  const face = (id,name,extra='') => '<w:style w:type="paragraph" w:styleId="'+id+'"'+(id === 'N' ? ' w:default="1"' : '')+'><w:rPr><w:rFonts w:eastAsia="'+name+'"/>'+extra+'<w:sz w:val="32"/></w:rPr></w:style>', styles = '<w:styles '+ns+'>'+face('N','仿宋')+face('K','楷体','<w:b/><w:i/>')+face('L','宋体')+'</w:styles>';
  const p = (style,...texts) => '<w:p><w:pPr><w:pStyle w:val="'+style+'"/></w:pPr>'+texts.map((t,i) => run(t,i < texts.length-1 ? '<w:rPr><w:b/></w:rPr>' : '')).join('')+'</w:p>', rest = '各单位要按照职责分工认真抓好落实，及时报告进展情况，确保按期完成各项任务，不得拖延。';
  const made = rows => {
    const {body} = write(settled(parseDocx(sample(head+p('N','一、旧部署')+p('N',rest)+rows+closing,portrait,{'word/styles.xml':styles})),b => /^(?:一、旧|（.）旧)/.test(b.text) ? {disposition:'FLOW',role:b.text.startsWith('一') ? 'h1' : 'h2',slots:[]} : b.text === rest ? {disposition:'FLOW',role:'body',slots:[]} : undefined),{},'# 部署\n## 加强领导。成立工作专班。');
    const line = body.find(n => /加强领导/.test(textOf(n)));
    return all(line,'w:r').map(r => [textOf(r),child(child(r,'w:rPr'),'w:rFonts')?.attrs['w:eastAsia'],['w:b','w:i'].map(k => child(child(r,'w:rPr'),k)?.attrs['w:val'])]);
  };
  // 来样这一级只有单独成行的标题：后面一句照正文的样子，标题样式里的字体、加粗、斜体都盖掉。
  assert.deepEqual(made(p('K','（一）旧任务')),[['（一）',undefined,[undefined,undefined]],['加强领导。',undefined,[undefined,undefined]],['成立工作专班。','仿宋',['0','0']]]);
  // 单独成行的标题用一种样式，写成一段的用另一种：两截照写成一段的，标题样式里的字体、加粗、斜体都盖掉。
  assert.deepEqual(made(p('K','（一）旧任务')+p('L','（二）旧责任。',rest)),[['（一）','宋体',[undefined,'0']],['加强领导。','宋体',[undefined,'0']],['成立工作专班。','宋体',['0','0']]]);
});
test('样子只从够资格的行里取：附件条目、开头的栏目不参加，一段一票',()=>{
  const long = '为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实，确保按期完成。', font = (name,size,extra='') => '<w:rFonts w:eastAsia="'+name+'"/>'+extra+'<w:sz w:val="'+size+'"/>', body = {...first,fmt:font('仿宋',32)};
  const made = (inner, markdown = '# 部署\n## 责任\n### 分工\n新正文第一段。', change = b => b) => { const parsed = settled(parseDocx(sample(title+inner+closing))), out = write({...parsed,blocks:parsed.blocks.map(b => ({...b,...change(b)}))},{},markdown); return out; };
  const spot = (out, words) => { const p = paragraphOf(out.body,words), r = all(p,'w:r').at(-1); return [all(r,'w:rFonts')[0]?.attrs['w:eastAsia'],all(r,'w:sz')[0]?.attrs['w:val'],indent(p)['w:firstLine'],child(propsOf(p),'w:jc')?.attrs['w:val'] || 'left']; };
  // 开头的「时间：」几行比正文段落多，也不当正文的样子。
  const heads = ['时间：2026年10月16日上午9时至11时30分，会期半天，请提前十分钟入场','地点：总部三层第二会议室，地下一层可以停车，请从东门进入，凭通知登记','参加人员：各科室主要负责人和业务骨干，因故不能参加的请提前书面请假','主持人：张三'].map(t => para(t,{fmt:font('黑体',28)})).join('');
  const flowed = b => /^(?:时间|地点|参加|主持|为做好)/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[],...(!b.text.startsWith('为') && {column:'head'})} : {};
  assert.deepEqual(spot(made(heads+para(long,body),'新正文第一段。',flowed),'新正文第一段'),['仿宋','32','640','left']);
  // 附件说明里编了号的条目，不当三级标题的样子：来样没有三级标题就只有两级。
  const parts = para('一、旧部署',{...first,fmt:font('黑体',32)})+para(long,body)+para('附件：1.旧工作方案',{ind:'w:left="1600" w:hanging="960"',fmt:font('仿宋',32)})+para('2.旧任务分工表',{ind:'w:left="1600"',fmt:font('仿宋',32)}), listed = b => /^(?:附件：|2\.旧)/.test(b.text) ? {disposition:'FLOW',role:b.text.startsWith('2') ? 'h3' : 'body',listed:true,slots:[]} : {};
  assert.equal(made(parts,'# 部署\n新正文第一段。',listed).compiled.manifest.maxHeadingLevel,2);
  // 只有附件条目的，用文档普通段落的样子。
  assert.deepEqual(spot(made(para('附件：1.旧工作方案',{ind:'w:left="1600"',fmt:font('楷体',30)}),'新正文第一段。',listed),'新正文第一段').slice(0,2),[undefined,undefined]);
  // 一段一票：很长的一段是例外，不压过两段普通的。拆成几行写的，后面几行顶格，不算。
  assert.equal(spot(made(para(long.repeat(5),{fmt:font('楷体',28)})+para(long,body).repeat(2),'新正文第一段。',b => b.text.startsWith('为做好') ? {disposition:'FLOW',role:'body',slots:[]} : {}),'新正文第一段')[0],'仿宋');
  const broken = '兹证明本单位以下同志的身份和工作情况，自参加工作以来', lines = para(broken,body)+para('一直在我单位从事相关岗位工作，现在是我单位在编在岗的正式人员',{fmt:font('仿宋',32)})+para('同意该同志报考，并承诺配合办理后续人事档案等各项手续。',{fmt:font('仿宋',32)});
  assert.equal(spot(made(lines,'新正文第一段。',b => /^(?:兹证明|一直|同意)/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : {}),'新正文第一段')[2],'640');
  // 只有一句加粗的「……如下：」不算一段像样的正文，照写成一段的标题。
  const told = para('现将旧的工作要求通知如下：',{...first,fmt:font('仿宋',32,'<w:b/>')})+['1.','2.'].map(n => para(n+long+long,body)).join('');
  const lead = made(told,'新正文第一段。',b => /^[12]\./.test(b.text) ? {disposition:'FLOW',role:'h3',slots:[]} : /^现将/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : {});
  assert.equal(all(paragraphOf(lead.body,'新正文第一段'),'w:b').length,0);
  // 没有编号的几长段误归到标题的，不压过两条真标题。
  const mixed = made(para('一、旧部署',{...first,fmt:font('黑体',32)})+para('二、旧保障',{...first,fmt:font('黑体',32)})+para(long+long,body).repeat(4),'# 部署',b => /^(?:[一二]、旧|为做好)/.test(b.text) ? {disposition:'FLOW',role:'h1',slots:[]} : {});
  assert.deepEqual(spot(mixed,'部署').slice(0,1).concat(textOf(paragraphOf(mixed.body,'部署'))),['黑体','一、部署']);
  // 整段推到右半边的几行也是。
  assert.equal(spot(made(para(long,{ind:'w:left="4480"',fmt:font('楷体',32)}).repeat(3)+para(long,body),'新正文第一段。',b => b.text === long ? {disposition:'FLOW',role:'body',slots:[]} : {}),'新正文第一段')[0],'仿宋');
  // 居中的几行比正文多，也不当正文的样子。
  assert.equal(spot(made(para('（二〇二六年十月七日第三次全体会议审议通过，自公布之日起施行）',{jc:'center',fmt:font('楷体',32)}).repeat(3)+para(long,body),'新正文第一段。',b => /^(?:（二|为做好)/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : {}),'新正文第一段')[3],'left');
});
test('正文只有两三段、写法票数一样的：顶格的换成首行空两个字的，字体字号照字数多的',()=>{
  const words = '为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实，确保按期完成。', fmt = (name,size,extra='') => '<w:rFonts w:eastAsia="'+name+'"/>'+extra+'<w:sz w:val="'+size+'"/>', flush = {fmt:fmt('仿宋',32)}, two = {...first,...flush};
  const spot = (...rows) => { const {body} = write(settled(parseDocx(sample(title+rows.map(([t,x]) => para(t,x)).join('')+closing)),b => b.text.startsWith('为做好') ? {disposition:'FLOW',role:'body',slots:[]} : undefined)), q = paragraphOf(body,'新正文第一段'), r = all(q,'w:r').at(-1); return [all(r,'w:rFonts')[0]?.attrs['w:eastAsia'],all(r,'w:sz')[0]?.attrs['w:val'],indent(q)['w:firstLine'],all(r,'w:b').some(n => n.attrs['w:val'] !== '0')]; };
  // 一段顶格、一段空两个字：谁在前、谁字多都照空两个字的。
  for (const rows of [[[words,flush],[words,two]],[[words,two],[words,flush]],[[words.repeat(4),flush],[words,two]]]) assert.deepEqual(spot(...rows),['仿宋','32','640',false]);
  // 取在前的首行已经空着的不动：挤在半边页面里的，写着空四个字看上去才是空两个字。
  assert.equal(spot([words,{...flush,ind:'w:firstLine="1280"'}],[words,two])[2],'1280');
  // 都不是空两个字的，照旧取在前面的。
  assert.equal(spot([words,{...flush,ind:'w:firstLine="960"'}],[words.repeat(2),flush])[2],'960');
  // 字号、字体一样一段：照字数多的。
  for (const other of [fmt('仿宋',30),fmt('楷体',32)]) for (const rows of [[[words,{...first,fmt:other}],[words.repeat(3),two]],[[words.repeat(3),two],[words,{...first,fmt:other}]]]) assert.deepEqual(spot(...rows),['仿宋','32','640',false]);
  // 加粗的字再多也是强调。
  assert.equal(spot([words,two],[words.repeat(3),{...first,fmt:fmt('仿宋',32,'<w:b/>')}])[3],false);
  // 票数不一样的不看这些：两段顶格、一段空两个字的照顶格，两段小字、一长段大字的照小字。
  assert.equal(spot([words,flush],[words,flush],[words,two])[2],undefined);
  assert.equal(spot([words,{...first,fmt:fmt('仿宋',30)}],[words,{...first,fmt:fmt('仿宋',30)}],[words.repeat(6),two])[1],'30');
});
test('来样正文多数段落没有首行缩进、只是让人填写的续行时，用有缩进的样子',()=>{
  const filled = title+para('兹证明本单位以下同志的身份和工作情况属实。',first)+para('　　　　　　　　，于某年某月至今在我单位从事相关岗位工作，现系我单位在编在岗正式人员。')+para('岗位工作期间遵守各项规章制度，同意其报考，并承诺配合办理后续人事档案等手续。')+closing;
  const {body} = write(settled(parseDocx(sample(filled)),b => /^(?:兹证明|　|岗位)/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined));
  assert.equal(indent(paragraphOf(body,'新正文第一段'))['w:firstLine'],'640');
  // 正文第一段就顶格的，照多数段落顶格。
  const flush = title+para('第一条为了加强管理工作，保障各方面合法权益，根据有关规定，结合实际，制定本办法。')+para('第二条本行政区域内的管理活动，适用本办法。')+para('各单位可以结合实际制定实施细则。',first)+closing;
  assert.equal(indent(paragraphOf(write(settled(parseDocx(sample(flush)),b => /^(?:第.条|各单位可)/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined)).body,'新正文第一段'))['w:firstLine'],undefined);
});
test('正文样子从真正的正文取：主送和正文写在一段里的，看换行以后那一截；样板顶格、长段落多数空两个字的，空两个字',()=>{
  const flow = re => b => re.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined, lead = (body,re) => spotOf(paragraphOf(write(settled(parseDocx(sample(title+body+closing)),flow(re))).body,'新正文第一段')).left;
  const long = '为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实，确保按期完成。', big = '<w:rPr><w:sz w:val="32"/></w:rPr>', line = '<w:r><w:br w:type="textWrapping"/></w:r>';
  assert.equal(lead('<w:p><w:pPr/>'+run('各县区人民政府：',big)+line+run('　　'+long,big)+'</w:p>',/^各县区/),2);
  // 换行以后那一截顶格的照来样，不拿第一行的首行缩进去套。
  assert.equal(lead('<w:p><w:pPr/>'+run('　　各县区人民政府：',big)+line+run(long,big)+'</w:p>',/各县区/),0);
  const short = para('领取人：'+'张三，'.repeat(20)), body = [first,{...first,ind:'w:firstLine="600"'},{...first,ind:'w:firstLine="660"'}].map((x,i) => para((i ? '各单位要按照要求，' : '')+long,x)).join('');
  assert.equal(lead(short+body,/^(?:领取|各单位要按|为做好)/),2);
  // 会议纪要：「会议时间：」几行顶格、字数更多，长段落只有一段，也照长段落空两个字。
  const heads = ['会议时间：2026年10月16日上午','会议地点：总部三层第二会议室','出席人员：张三、李四、王五'].map(t => para(t)).join('');
  assert.equal(lead(heads+para(long,first),/^(?:会议|出席|为做好)/),2);
  // 只有一段整段往里缩两个字、其余都是首行空两个字的，起点一样远也不是同一种写法，照多数。
  const mostly = write(settled(parseDocx(sample(title+para(long,{ind:'w:left="640"'})+para(long,first).repeat(3)+closing)),b => /^为做好/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined)).body;
  assert.deepEqual(['left','firstLine'].map(k => indent(paragraphOf(mostly,'新正文第一段'))['w:'+k]),[undefined,'640']);
  // 栏目下面又缩进去一层的几行是那一栏的内容，不当正文的样板；整段的只有加粗的一段，别的行都不加粗的，也不照它。
  const items = ['工作安排如下：','第一项内容如下：'].map(t => para(t,first)).join(''), under = ['看望同志，听取工作情况汇报；','召开座谈，研究下步重点工作。'].map(t => para(t,{ind:'w:firstLine="1280"'})).join(''), tail = ['会务联系方式如下：','车辆安排情况如下：'].map(t => para(t,first)).join('')+para(long+long,{...first,fmt:'<w:b/><w:sz w:val="32"/>'});
  const inset = write(settled(parseDocx(sample(title+items+under+tail+closing)),b => b.disposition === 'FLOW' || /如下|座谈|看望|为做好/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[],column:/如下/.test(b.text) ? 'mid' : undefined} : undefined)).body, got = paragraphOf(inset,'新正文第一段');
  assert.equal(spotOf(got).left,2);
  assert.equal(all(got,'w:b').some(n => n.attrs['w:val'] !== '0'),false);
  // 栏目和正文的缩进只差一点点的，是同一层。
  const near = write(settled(parseDocx(sample(title+para('工作安排如下：',{ind:'w:firstLine="630"'})+para(long,first).repeat(2)+para('一、'+long+long,{ind:'w:firstLine="900"'})+closing)),b => /如下/.test(b.text) ? {disposition:'FLOW',role:/^一/.test(b.text) ? 'h1' : 'body',slots:[],column:/安排/.test(b.text) ? 'head' : undefined} : undefined)).body;
  assert.equal(indent(paragraphOf(near,'新正文第一段'))['w:firstLine'],'640');
  // 左边往外伸、首行又缩回来同样多的，看上去是顶格。
  const level = ['会议时间：2026年10月16日上午','会议地点：总部三层第二会议室','出席人员：张三、李四、王五'].map(t => para(t,{ind:'w:left="-160" w:firstLine="160"'})).join('');
  assert.equal(lead(level+para(long,first),/^(?:会议|出席|为做好)/),2);
  // 少数几段整段往里缩一个字的，长段落多数只空首行两个字，照多数；整篇都往里缩的不动。
  const inward = {ind:'w:left="640" w:firstLine="640"'}, some = Array.from({length:3},(_,i) => para(long+'第'+i+'项。'.repeat(3),inward)).join(''), most = ['300','320','340','360','380','400'].map(v => para(long,{...first,props:'<w:spacing w:line="'+v+'" w:lineRule="exact"/>'})).join('');
  assert.deepEqual([lead(some+most,/^为做好/),lead(some,/^为做好/)],[2,4]);
  // 后面跟着一长串名单、往右空了六个字的，正文不跟着名单空。
  const names = Array.from({length:9},(_,i) => para('王某某　　县直有关部门负责同志'+i,{ind:'w:firstLine="1920"'})).join('');
  assert.equal(lead(para(long.slice(0,60),first)+names,/^(?!关于)(?!示例市)(?!\d)/),2);
});
test('标题下面清掉了一整段文字、再换一页才到主送的，标题不单独占一页',()=>{
  const turn = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>', made = words => { const {body} = write(settled(parseDocx(sample(title+para(words)+turn+rest+closing)),b => b.text === words ? remove : !b.text ? {...keep} : /^各有关单位/.test(b.text) ? {disposition:'FIELD',role:'addressee',slots:[{key:'addressee',label:'主送',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined)); return turnsAt(body).length; };
  assert.deepEqual([made('旧会议纪要的内容写在标题下面，'.repeat(6)),made('旧编制单位')],[0,1]);
});
test('没填的落款、日期上下垫着的空行只留一行，不把后面的栏目推到下一页',()=>{
  const gap = para('').repeat(4), parsed = () => settled(parseDocx(sample(head+gap+para('示例市教育局',right)+gap+para('2026年10月7日',right)+gap+para('（公开方式：主动公开）',first))),b => /^（公开/.test(b.text) ? {...keep} : undefined);
  const between = values => { const {body} = write(parsed(),values), at = text => body.findIndex(n => textOf(n).includes(text)); return at('公开方式')-at('新正文第二段')-1; };
  // 一行空白加两行没填的；都填了的照来样。
  assert.deepEqual([between({signer:'',date:''}),between({})],[3,14]);
});
test('版记前一长串空行不把版记推到下一页',()=>{
  const made = n => write(parseDocx(sample(head+closing+para('').repeat(n)+stamped))).body, gap = body => body.findIndex(n => textOf(n).includes('印发'))-body.findIndex(n => textOf(n) === fields.date)-1;
  // 靠空行推下去的，改成贴着页底，空行不要了。
  for (const n of [5,14]) assert.deepEqual([gap(made(n)),sunk(made(n))],[0,true]);
  assert.deepEqual([gap(made(4)),sunk(made(4))],[4,false]);
});
test('单独一页的封面，标题变长后不多出一页空白',()=>{
  const cover = end => write(settled(parseDocx(sample(title+para('').repeat(12)+end+rest+closing)))), named = body => body.findIndex(n => textOf(n) === fields.title);
  for (const end of [newPage,sectionEnd(portrait)]) {
    const {body} = cover(end), at = named(body);
    assert.ok(all(body[at+1],end === newPage ? 'w:pageBreakBefore' : 'w:sectPr').length,body.map(textOf).join('|'));
  }
  // 封面内容上下居中的，空行影响位置，不动。
  assert.equal(all(cover(sectionEnd(portrait+'<w:vAlign w:val="center"/>')).body[1],'w:sectPr').length,0);
});
test('正文里没有保留的图片不留空行，文末白色边框的空段和空图片也不多撑一页',()=>{
  const picture = '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:inline><wp:extent cx="304800" cy="304800"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const white = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="FFFFFF"/></w:pBdr></w:pPr></w:p>';
  const {texts,body} = write(parseDocx(sample(head+picture+picture+para('请各单位认真抓好落实，及时报送进展情况。',first)+closing+white+picture)));
  assert.deepEqual(texts.slice(-4),['新正文第一段。','新正文第二段。',fields.signer,fields.date]);
  assert.ok(!body.some(n => all(n,'w:drawing').length));
});
// 一行字看上去在哪：左边、中点、右边离版心左边多少个 16 磅的字。不管是用空格、缩进还是对齐摆的。
const spotOf = (p, area = 11906-2880) => {
  const f = indent(p) || {}, n = key => Number(f['w:'+key]) || 0, text = textOf(p), wide = t => [...t].reduce((sum,c) => sum+(c.codePointAt(0) > 255 ? 1 : 0.5),0), own = wide(text.trim()), lead = wide(/^\s*/.exec(text)[0]);
  const from = n('left')/320+n('firstLine')/320+lead, right = (area-n('right'))/320, jc = child(propsOf(p),'w:jc')?.attrs['w:val'], left = jc === 'center' ? (from+right-own)/2 : jc === 'right' ? right-own : from;
  return { left, mid:left+own/2, right:left+own };
};
test('靠缩进或空格摆在右边的落款，单位名称长短变了仍和日期对齐',()=>{
  const both = (body, name = fields.signer) => [name,fields.date].map(t => spotOf(paragraphOf(body,t)));
  const placed = lead => both(write(parseDocx(sample(head+lead('示例市高新技术产业开发区管理委员会')+para('2026年10月7日',{ind:'w:firstLine="5120"'})))).body);
  for (const lead of [text => para(text,{ind:'w:firstLine="3200"'}),text => para(' '.repeat(20)+text)]) {
    // 两行原来的中点都在第 19 个字上下，换了名称还对着同一条中线。
    const [name,date] = placed(lead);
    assert.ok(Math.abs(name.mid-date.mid) <= 0.1 && Math.abs(date.mid-19.5) <= 0.6,JSON.stringify([name,date]));
  }
  // 来样一行并排写两个单位、只填一个时，对着日期居中。
  const [name,date] = both(write(parseDocx(sample(head+para('示例市教育局'+' '.repeat(12)+'示例市公安局',{ind:'w:firstLine="1280"'})+para('2026年10月7日',{ind:'w:firstLine="5760"'})))).body);
  assert.ok(Math.abs(name.mid-date.mid) <= 0.1 && Math.abs(date.left-18) <= 1,JSON.stringify([name,date]));
  // 右边齐的，换长换短都是右边齐。
  for (const signer of ['云溪区应急管理局','云溪区住房和城乡建设局综合行政执法大队']) assert.deepEqual(both(write(parseDocx(sample(head+para('示例市教育局',{jc:'right',ind:'w:right="640"'})+para('2026年10月7日',{jc:'right',ind:'w:right="640"'}))),{signer}).body,signer).map(x => x.right.toFixed(1)),['26.2','26.2']);
  // 靠右的后面跟着几个空格的，字被往左顶；没有空格的、空格多得一行放不下的贴着右边。
  const pushed = tail => both(write(parseDocx(sample(head+para('示例市教育局'+tail,{jc:'right'})+para('2026年10月7日'+tail,{jc:'right'})))).body).map(x => x.mid.toFixed(1));
  assert.deepEqual(['\u2002'.repeat(8),' '.repeat(8),'\u3000'.repeat(4),'',' '.repeat(50)].map(pushed).map(([,date]) => Number(date)),[21,21,21,25,25]);
  // 空格宽度是估的：日期这一行只多出一点点，和放得下的单位那一行一样算，两行仍对齐。
  const full = {jc:'right',ind:'w:firstLine="5280"'}, close = both(write(parseDocx(sample(head+para('示例市教育局'+' '.repeat(8),full)+para('2026年10月7日'+' '.repeat(8),full)))).body);
  assert.ok(Math.abs(close[0].right-close[1].right) <= 0.1 && close[1].right < 25,JSON.stringify(close));
  // 单位靠缩进摆、日期靠右又带空格：不算空格两行才对得齐，就不算。
  const mixed = both(write(parseDocx(sample(head+para('示例市芗城区人民政府',{ind:'w:right="842" w:firstLine="4640"'})+para('2024年12月17日        ',{jc:'right',ind:'w:right="1282"'})))).body);
  assert.ok(Math.abs(mixed[0].mid-mixed[1].mid) <= 0.1 && Math.abs(mixed[1].mid-19.8) <= 0.6,JSON.stringify(mixed));
  // 都靠右、只有日期带一长串空格的，算上就散了，写它的软件没算：照样都贴着右边。
  const loose = both(write(parseDocx(sample(head+para('示例市教育局',{jc:'right'})+para('2026年10月7日'+'\u3000'.repeat(7),{jc:'right'})))).body);
  assert.deepEqual(loose.map(x => x.right.toFixed(1)),['28.2','28.2']);
  // 只有一个日期、写明靠右的，被空格顶到页面中间附近也不当成居中。
  const lone = write(parseDocx(sample(head+para('2026年10月7日'+' '.repeat(20),{jc:'right'})))).body;
  assert.equal(spotOf(paragraphOf(lone,fields.date)).right.toFixed(1),'18.2');
  // 单位在左、日期在右，本来就各摆各的，照各自的位置。
  const [far,day] = both(write(parseDocx(sample(head+para('示例市教育局',{jc:'left'})+para('2026年10月7日',{jc:'right'})))).body);
  assert.deepEqual([far.left,day.right.toFixed(1)],[0,'28.2']);
});
test('单位和日期写在一段里的，各自成段，位置照来样；一行里并排的两栏不拆',()=>{
  const slot = (key,start,end) => ({key,label:key === 'date' ? '成文日期' : '落款机关',start,end,kind:'single',required:false,policy:'user_only'}), day = '2026年10月7日';
  const made = (name,gap,props = {},inner = '') => { const text = gap+name, whole = para(text,{...props,inner:inner+run(day)}), at = gap.length; return write(settled(parseDocx(sample(head+whole)),b => b.text.endsWith(day) ? {disposition:'FIELD',role:'signer',slots:[slot('signer',at,at+name.trimEnd().length),slot('date',b.text.length-day.length,b.text.length)]} : undefined)).body; };
  // 用换行分开的；什么都不隔、靠窄缩进折行的。
  for (const [name,gap,props,inner] of [['示例市教育局','',{jc:'right'},'<w:r><w:br/></w:r>'],['示例市教育局办公室','',{ind:'w:left="5696"'}]]) {
    const body = made(name,gap,props,inner), [one,two] = [fields.signer,fields.date].map(t => paragraphOf(body,t));
    assert.ok(one !== two && textOf(one) === fields.signer && textOf(two) === fields.date,name);
    assert.ok(spotOf(two).left > 14 && Math.min(Math.abs(spotOf(one).mid-spotOf(two).mid),Math.abs(spotOf(one).right-spotOf(two).right)) <= 0.1,JSON.stringify([spotOf(one),spotOf(two)]));
    // 样式里有段前、段后的，拆开的两行之间也不多出空白。
    assert.deepEqual([[one,'w:after'],[two,'w:before']].map(([p,k]) => child(propsOf(p),'w:spacing')?.attrs[k]),['0','0'],name);
  }
  // 中间一长串空格、排不进一行，日期折到最左边的，来样看到的就是这样。
  const apart = made('示例市教育局'+' '.repeat(38),' '.repeat(30)), [left,low] = [fields.signer,fields.date].map(t => paragraphOf(apart,t));
  assert.ok(left !== low && spotOf(left).right === 21 && spotOf(low).left === 0,JSON.stringify([left,low].map(p => spotOf(p))));
  // 日期前面空得太多、照算放不下的，单位还照自己的位置：前面空 29 个半角空格，中间在第 17.5 个字。
  const [one] = [fields.signer].map(t => spotOf(paragraphOf(made('示例市教育局',' '.repeat(29),{},'<w:r><w:br/><w:t xml:space="preserve">'+' '.repeat(84)+'</w:t></w:r>'),t)));
  assert.ok(Math.abs(one.mid-17.5) <= 0.1,JSON.stringify(one));
  const body = made('示例市教育局'+' '.repeat(10),'');
  assert.equal(paragraphOf(body,fields.signer),paragraphOf(body,fields.date));
});
test('单位和日期有意错开的各照各的：单位右空两字、日期右空四字，或者日期首字往右移两字；差不到一个字的对齐成一条线',()=>{
  const both = (signer, date) => { const {body} = write(settled(parseDocx(sample(head+signer+date)))); return [fields.signer,fields.date].map(t => spotOf(paragraphOf(body,t))); }, at = (list, side) => list.map(x => Number(x[side].toFixed(1)));
  assert.deepEqual(at(both(para('示例市教育局',{jc:'right',ind:'w:right="640"'}),para('2026年10月7日',{jc:'right',ind:'w:right="1280"'})),'right'),[26.2,24.2]);
  assert.deepEqual(at(both(para('示例市第三中学',{ind:'w:left="5120"'}),para('2026年10月7日',{ind:'w:left="5760"'})),'left'),[16,18]);
  assert.deepEqual(at(both(para('示例市第三中学',{ind:'w:left="5120"'}),para('2026年10月7日',{ind:'w:left="5280"'})),'left'),[16,16]);
  // 只有一行、靠缩进摆过去的：离右边还远的日期固定中线，换成短日期两头各让一半；贴着右边的、单位右空两三个字的，固定右边。
  const alone = (text, ind, shown) => spotOf(paragraphOf(write(settled(parseDocx(sample(head+para(text,{ind}))),b => /^示例市高新/.test(b.text) ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined)).body,shown));
  for (const [text,ind,shown,side,want] of [['二〇二一年七月二十七日',4600,fields.date,'mid',19.9],['二〇二一年七月二十七日',5400,fields.date,'right',27.9],['示例市高新技术产业开发区管理委员会',2700,fields.signer,'right',25.4]]) {
    const at = alone(text,'w:firstLine="'+ind+'"',shown);
    assert.ok(Math.abs(at[side]-want) <= 0.2,ind+JSON.stringify(at));
  }
  // 都写明靠右的，左边碰巧对齐也不算左对齐：日期还在原来的地方，中间在第 20.3 个字。几家单位并排写的，照旧靠右。
  assert.equal(at(both(para('示例市第三中学校',{jc:'right',ind:'w:right="800"'}),para('2026年10月7日',{jc:'right',ind:'w:right="1280"'})),'mid')[1],20.3);
  assert.deepEqual(at(both(para('示例市教育局'+' '.repeat(6)+'示例市公安局',right),para('2026年10月7日',right)),'right'),[28.2,28.2]);
});
test('空格多得照算放不下的、分成两栏排的，位置量不准，单位跟着日期；半角空格按半个字宽算',()=>{
  const both = (signer, date, more = '') => { const {body} = write(settled(parseDocx(sample(head+signer+date+more)))); return [fields.signer,fields.date].map(t => spotOf(paragraphOf(body,t))); };
  // 单位前面空了七十多格，一行放不下；日期空得正好。
  const [far,day] = both(para(' '.repeat(73)+'示例市人民政府办公室',{ind:'w:firstLine="1800"'}),para('2026年10月7日',{ind:'w:firstLine="5000"'}));
  assert.ok(Math.abs(far.mid-day.mid) <= 0.1 && Math.abs(day.mid-(5000/320+3.9)) <= 0.8,JSON.stringify([far,day]));
  // 右对齐的不管空多少，都顶到右边。
  assert.deepEqual(both(para(' '.repeat(73)+'示例市人民政府办公室',right),para(' '.repeat(20)+'2026年10月7日',right)).map(x => x.right.toFixed(1)),['28.2','28.2']);
  // 西文字体里的空格只有四分之一个字宽，单位靠空格、日期靠缩进摆在同一条中线上的，按半个字宽才对得齐。
  const narrow = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="32"/>', [name,own] = both(para(' '.repeat(32)+'示例市教育局',{fmt:narrow}),para('2026年10月7日',{ind:'w:firstLine="4850"'}));
  assert.ok(Math.abs(name.mid-own.mid) <= 0.1 && Math.abs(own.mid-19) <= 0.6,JSON.stringify([name,own]));
  // 日期写成叉的，一个叉占一个字宽：从第 10.75 个字起、11 个字，中间在第 16.25 个字。
  const [,crossed] = both(para('示例市教育局',{ind:'w:firstLine="4000"'}),para('××××年××月××日',{ind:'w:firstLine="3440"'}));
  assert.ok(Math.abs(crossed.mid-16.25) <= 0.1,JSON.stringify(crossed));
  // 分两栏排的，看不出在哪一栏，照常见的写法：日期右边空四个字，单位对着日期。
  const parsed = parseDocx(sample(head+para('示例市教育局',{jc:'left'})+para('2026年10月7日',{jc:'left'}),portrait+'<w:cols w:num="2" w:space="425"/>')), {body} = write(settled(parsed)), [one,two] = [fields.signer,fields.date].map(t => spotOf(paragraphOf(body,t)));
  assert.ok(Math.abs(one.mid-two.mid) <= 0.1 && one.left > 14,JSON.stringify([one,two]));
});
test('带着栏目名的签字一行，名称太长放不下时整行往左让；往右推了好几个字的栏目名只写磅值，和日期对得齐',()=>{
  const label = '作者（签字）：', made = ind => { const q = settled(parseDocx(sample(head+para(label,{ind})+para('2026年10月7日',{ind:'w:firstLine="5120" w:firstLineChars="1600"'}))),b => b.text === label ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:label.length,end:label.length,kind:'single',required:false,policy:'user_only'}]} : undefined); return paragraphOf(write(q,{signer:'云溪区住房和城乡建设局办公室'}).body,label); };
  for (const ind of ['w:left="4737"','w:firstLine="4737"']) { const p = made(ind); assert.ok(spotOf(p).right <= 28.2 && spotOf(p).left > 4,ind+JSON.stringify(indent(p))); }
  // 字之间加宽了的，照加宽以后的长度让。
  const loose = made('w:left="4737"'), airy = (() => { const q = settled(parseDocx(sample(head+para(label,{ind:'w:left="4737"',fmt:'<w:spacing w:val="40"/><w:sz w:val="32"/>'})+para('2026年10月7日',{ind:'w:firstLine="5120"'}))),b => b.text === label ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:label.length,end:label.length,kind:'single',required:false,policy:'user_only'}]} : undefined); return paragraphOf(write(q,{signer:'云溪区住房和城乡建设局办公室'}).body,label); })();
  assert.ok(Number(indent(loose)['w:left'])-Number(indent(airy)['w:left']) > 40*15,JSON.stringify([indent(loose),indent(airy)]));
  // 中间只隔两三个空格的，收空格收不下，也是整行往左让；前面用空格推过去的，收前面的空格。
  const dated = (before, more, day = '2026年10月7日') => { const text = before+'日期：   '+day, q = settled(parseDocx(sample(head+para('单位（盖章）：')+para(text,more))),b => b.text === text ? {disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:text.indexOf('2026'),end:text.length,kind:'single',required:false,policy:'user_only'}]} : undefined); return paragraphOf(write(q,{date:'2027年11月15日'}).body,'日期'); };
  const pushed = dated('',{ind:'w:firstLine="5760" w:firstLineChars="1800"'}), spaced = dated(' '.repeat(36),{ind:'w:left="19" w:hanging="19"'},'2026 年 10 月 17 日   ');
  assert.ok(Number(indent(pushed)['w:firstLine']) < 5760 && spotOf(pushed).right <= 28.2,JSON.stringify([indent(pushed),spotOf(pushed)]));
  assert.ok(/^ {20,35}日期：   2027/.test(textOf(spaced)),textOf(spaced));
  // 居中的一行前面垫着空格、缩进是零点几个字的负数，也一样收。
  assert.ok(/^ {10,40}日期：   2027/.test(textOf(dated(' '.repeat(49),{jc:'center',ind:'w:left="-20" w:leftChars="-6" w:firstLine="7" w:firstLineChars="2"'}))));
  const short = write(settled(parseDocx(sample(head+para('（盖单位公章）',{ind:'w:firstLine="4480" w:firstLineChars="1400"'})+closing)),b => b.text.startsWith('（盖') ? {...keep} : undefined)).body;
  assert.deepEqual([indent(paragraphOf(short,'盖单位公章'))['w:firstLine'],indent(paragraphOf(short,'盖单位公章'))['w:firstLineChars']],['4480','0']);
  const hung = write(settled(parseDocx(sample(head+para('（盖单位公章）',{ind:'w:left="2240" w:leftChars="700" w:hanging="640" w:hangingChars="200"'})+closing)),b => b.text.startsWith('（盖') ? {...keep} : undefined)).body;
  assert.deepEqual(['w:leftChars','w:hangingChars'].map(key => indent(paragraphOf(hung,'盖单位公章'))[key]),['0','0']);
});
test('附注靠一长串空行推到页底的，只留两行空行，免得掉到下一页；只隔三四行的照来样',()=>{
  const gap = n => { const {body} = write(settled(parseDocx(sample(head+closing+para('').repeat(n)+para('（此件公开发布）'))),b => b.text === '（此件公开发布）' ? {...keep} : undefined)), at = body.findIndex(p => /公开发布/.test(textOf(p))); return body.slice(0,at).reverse().findIndex(p => textOf(p).trim()); };
  assert.deepEqual([12,3].map(gap),[2,3]);
});
test('附注和落款排在一页上，不自己占一页',()=>{
  // 附注写成联系人、电话两栏的也一样；另起一页、另起一节的附件不跟着。
  const joined = between => { const label = '联系人：', text = label+'王某某', {body} = write(settled(parseDocx(sample(head+closing+between+para(text))),b => b.text === text ? {disposition:'FIELD',role:'custom',slots:[{key:'contact',label:'联系人',start:label.length,end:text.length,kind:'single',required:false,policy:'user_only'}]} : undefined),{contact:'陈某某'}), from = body.findIndex(p => textOf(p) === fields.date); return all(body[from],'w:keepNext').some(n => n.attrs['w:val'] !== '0'); };
  assert.deepEqual(['',newPage,sectionEnd(portrait)].map(joined),[true,false,false]);
  const {body} = write(settled(parseDocx(sample(head+closing+para('').repeat(2)+para('（联系人：王某某，电话：0571-88886666）'))),b => /^（联系人/.test(b.text) ? {disposition:'FIELD',role:'note',slots:[{key:'note',label:'附注',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined),{note:'（此件公开发布）'}), at = body.findIndex(p => /公开发布/.test(textOf(p))), from = body.findIndex(p => textOf(p) === fields.date);
  assert.deepEqual(body.slice(from,at).map(p => all(p,'w:keepNext').some(n => n.attrs['w:val'] !== '0')),[true,true,true]);
});
test('来样几家单位并排写在一行里，填的也是并排写的，还从来样的地方写起',()=>{
  const gap = ' '.repeat(12), made = signer => write(parseDocx(sample(head+para('示例市教育局'+gap+'示例市公安局',{ind:'w:firstLine="1280"'})+para('2026年10月7日',{ind:'w:firstLine="5760"'}))),{signer});
  const spot = (out, words) => { const p = paragraphOf(out.body,words), ind = child(child(p,'w:pPr'),'w:ind').attrs; return [child(child(p,'w:pPr'),'w:jc').attrs['w:val'],Number(ind['w:left'])+Number(ind['w:firstLine'] || 0)]; };
  assert.deepEqual(spot(made('云溪区财政局'+gap+'云溪区公安局'),'云溪区财政局'),['left',1280]);
  // 分两行写的，每行都从那里写起。只写一家的照旧对着日期。
  const two = made('云溪区财政局'+gap+'云溪区公安局\n云溪区教育局'+gap+'云溪区民政局');
  assert.deepEqual([spot(two,'云溪区财政局'),spot(two,'云溪区教育局')],[['left',1280],['left',1280]]);
  assert.equal(spot(made('云溪区财政局'),'云溪区财政局')[0],'center');
});
test('几家单位并排写在一行里、后面没有日期的，还从来样的地方写起',()=>{
  const row = '示例市教育局        示例市财政局', {body} = write(settled(parseDocx(sample(head+para(row,{ind:'w:firstLine="640"'}))),b => b.text === row ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:0,end:row.length,kind:'single',required:false,policy:'user_only'}]} : undefined));
  assert.equal(spotOf(paragraphOf(body,fields.signer)).left,2);
});
test('一行里写几栏的，前面一栏没填时后面的栏目还在来样的地方；填了的、后面没有栏目的不垫空格',()=>{
  const text = '联系人：王某某　　　　联系电话：12345678', at = '联系电话：', slot = (key,label,value) => ({key,label,start:text.indexOf(value),end:text.indexOf(value)+value.length,kind:'single',required:false,policy:'user_only'});
  const line = values => write(settled(parseDocx(sample(head+para(text,first)+closing)),b => b.text === text ? {disposition:'FIELD',role:'custom',slots:[slot('contact','联系人','王某某'),slot('phone','联系电话','12345678')]} : undefined),values).texts.find(t => t.startsWith('联系人：'));
  const empty = line({contact:'',phone:''});
  assert.equal(empty.indexOf(at),text.indexOf(at));
  assert.ok(empty.endsWith(at));
  assert.equal(line({contact:'陈某',phone:''}),'联系人：陈某　　　　联系电话：');
  // 后面几栏也都没填、没有字可对的，不垫。
  const bare = '王某某　　　　12345678', {texts} = write(settled(parseDocx(sample(head+para('联系人：'+bare,first)+closing)),b => b.text === '联系人：'+bare ? {disposition:'FIELD',role:'custom',slots:[['contact','王某某'],['phone','12345678']].map(([key,value]) => ({key,label:key,start:b.text.indexOf(value),end:b.text.indexOf(value)+value.length,kind:'single',required:false,policy:'user_only'}))} : undefined),{contact:'',phone:''});
  assert.ok(texts.includes('联系人：　　　　'),JSON.stringify(texts));
  // 一段排成两行，前一行的编号填长了，照收前面的空格，不因为后一行空着就少收。
  const long = '证券代码：601860       证券简称：示例银行          公告编号：2023-037  转债代码：113037       转债简称：示例转债', keys = ['601860','示例银行','2023-037','113037','示例转债'];
  const row = write(settled(parseDocx(sample(head+para(long,{fmt:'<w:sz w:val="24"/>'})+closing)),b => b.text === long ? {disposition:'FIELD',role:'custom',slots:keys.map((value,i) => ({key:'k'+i,label:'第'+i+'栏',start:long.indexOf(value),end:long.indexOf(value)+value.length,kind:'single',required:false,policy:'user_only'}))} : undefined),{k0:'',k1:'',k2:'云应急发〔2027〕8号',k3:'',k4:''}).texts.find(t => t.startsWith('证券代码'));
  assert.ok(textWidth(row.slice(0,row.indexOf('8号')+2),1)/20 <= 9026/240,row);
});
test('来样印着横线、「年　月　日」等人手填的，不填时原样留着，横线也在；填了就换掉，来样写着内容的不留',()=>{
  const line = '<w:sz w:val="32"/><w:u w:val="single"/>', part = (t,u) => run(t,'<w:rPr>'+(u ? line : '<w:sz w:val="32"/>')+'</w:rPr>').replace('<w:t>','<w:t xml:space="preserve">');
  // 每一行：标签、要填的那几截（文字、有没有下划线）、后面的字。
  const row = (label, cells, tail = '', role = 'custom', key = 'k') => {
    const value = cells.map(([t]) => t).join(''), text = label+value+tail, slot = {key,label:'栏目',start:label.length,end:label.length+value.length,kind:'single',required:false,policy:'user_only'};
    const parsed = settled(parseDocx(sample(head+'<w:p>'+part(label)+cells.map(([t,u]) => part(t,u)).join('')+(tail ? part(tail) : '')+'</w:p>'+closing)),b => b.text === text ? {disposition:'FIELD',role,slots:[slot]} : undefined);
    const show = values => { const p = write(parsed,values).body.find(n => textOf(n).startsWith(label)); return p && all(p,'w:r').filter(r => textOf(r)).map(r => [textOf(r),all(r,'w:u').some(u => u.attrs['w:val'] === 'single')]); };
    return [show({[key]:''}),show({[key]:'填好的内容'})?.map(([t]) => t).join('')];
  };
  assert.deepEqual(row('填表日期：',[['　　年　月　日',false]]),[[['填表日期：',false],['　　',false],['年　月　日',false]],'填表日期：　　填好的内容']);
  assert.deepEqual(row('单位名称：',[['        ',true]],'（盖章）'),[[['单位名称：',false],['        ',true],['（盖章）',false]],'单位名称：填好的内容（盖章）']);
  assert.deepEqual(row('签字日期：',[['    ',true],['年',false],['  ',true],['月',false],['  ',true],['日',false]])[0],[['签字日期：',false],['    ',true],['年',false],['  ',true],['月',false],['  ',true],['日',false]]);
  // 归成附注的也一样；来样写着具体内容的附注，不填时照旧整行去掉。
  assert.deepEqual(row('电子邮箱：',[['________',false]],'','note','note')[0],[['电子邮箱：',false],['________',false]]);
  assert.equal(row('电子邮箱：',[['办公室邮箱',false]],'','note','note')[0],undefined);
  // 只印了年份、月日空着的，年份换成一样宽的空白；连月份都写着的是旧日期，照旧去掉。
  assert.deepEqual(row('日期：',[['2026年____月____日',false]])[0],[['日期：',false],['____年____月____日',false]]);
  assert.deepEqual(row('日期：',[['2026',false],['    ',true],['年　月　日',false]])[0],[['日期：',false],['    ',false],['    ',true],['年　月　日',false]]);
  assert.deepEqual(row('日期：',[['二〇二六年　月　日',false]])[0],[['日期：',false],['　　　　年　月　日',false]]);
  for (const old of ['2026年11月　日','2026年1月5日']) assert.deepEqual(row('日期：',[[old,false]])[0],[['日期：',false]]);
  // 没有横线、没有年月日的空格不算。
  assert.deepEqual(row('联系人：',[['      ',false]])[0].map(([t]) => t).join('').trim(),'联系人：');
  assert.doesNotMatch(JSON.stringify(compileTemplate(parseDocx(sample(head+closing))).bindings),/blanks/);
});
test('单位和日期写在一行、中间隔着带下划线的空格的，还是一行；分散对齐的填长了也收空格',()=>{
  const name = '示例活动领导小组办公室', day = '2026年10月7日', text = name+' '.repeat(16)+day, rule = '<w:sz w:val="30"/><w:u w:val="single"/>';
  const slot = (key,label,value) => ({key,label,start:text.indexOf(value),end:text.indexOf(value)+value.length,kind:'single',required:false,policy:'user_only'});
  const line = signer => write(settled(parseDocx(sample(para(text,{jc:'distribute',fmt:rule})+head)),b => b.text === text ? {disposition:'FIELD',role:'signer',slots:[slot('signer','落款机关',name),slot('date','成文日期',day)]} : undefined),{signer}).body.find(n => textOf(n).startsWith(signer));
  const same = line(fields.signer), long = line('云溪区冬季安全生产检查工作领导小组办公室');
  assert.deepEqual([all(same,'w:br').length,textOf(same)],[0,fields.signer+' '.repeat(16)+fields.date]);
  const gap = /(\s+)\d/.exec(textOf(long))[1].length;
  assert.ok(gap >= 2 && gap < 16,textOf(long));
});
test('字段写在文本框里的，填得比来样多占几行，框就长高几行，新旧两种画法一起改；不多占的不动，旧模板照旧',()=>{
  const words = '示教发〔2026〕12号', long = '云溪区应急管理局办公室综合协调发〔2027〕128号', inside = '<w:txbxContent>'+para(words,{jc:'center',props:'<w:spacing w:line="520" w:lineRule="exact"/>'})+'</w:txbxContent>';
  const V = 'xmlns:v="urn:schemas-microsoft-com:vml"', D = 'http://schemas.openxmlformats.org/drawingml/2006/', W = 'http://schemas.microsoft.com/office/word/2010/wordprocessing';
  const old = style => '<v:shape id="b" type="#_x0000_t202" style="'+style+'"><v:textbox>'+inside+'</v:textbox></v:shape>', wsp = (size, off = '') => '<wps:wsp xmlns:wps="'+W+'Shape"><wps:spPr><a:xfrm>'+off+size+'</a:xfrm></wps:spPr><wps:txbx>'+inside+'</wps:txbx><wps:bodyPr/></wps:wsp>';
  const both = (shape, vml, uri = W+'Shape') => '<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps"><w:drawing><wp:anchor xmlns:wp="'+D+'wordprocessingDrawing" xmlns:a="'+D+'main"><wp:extent cx="2876550" cy="428625"/><wp:wrapNone/><wp:docPr id="9" name="t"/><a:graphic><a:graphicData uri="'+uri+'">'+shape+'</a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict '+V+'>'+vml+'</w:pict></mc:Fallback></mc:AlternateContent></w:r>';
  const made = (drawing, value, change = c => c) => {
    const q = settled(parseDocx(sample(para('',{inner:drawing})+head+closing)),b => b.text === words ? {disposition:'FIELD',role:'doc_no',slots:[{key:'doc_no',label:'发文字号',start:0,end:words.length,kind:'single',required:false,policy:'user_only'}]} : undefined), c = change(compileTemplate(q));
    const doc = parseXml(readZip(renderDocument({...c,fields:{...fields,doc_no:value},bodyMarkdown:'新正文。'}).docx).get(MAIN)), of = (name, key) => all(doc,name).map(n => n.attrs[key]);
    return {whole:of('wp:extent','cy'),own:of('a:ext','cy'),inner:of('a:chExt','cy'),style:[...of('v:group','style'),...of('v:shape','style')].map(t => /(?:^|;)height:([^;]*)/.exec(t)[1]),space:of('v:group','coordsize')};
  };
  // 一行 26 磅，就是 330200。
  const plain = both(wsp('<a:ext cx="2876550" cy="428625"/>'),old('position:absolute;width:226.5pt;height:33.75pt'));
  const same = {whole:['428625'],own:['428625'],inner:[],style:['33.75pt'],space:[]};
  assert.deepEqual(made(plain,long),{...same,whole:['758825'],own:['758825'],style:['59.75pt']});
  for (const value of ['','云应急发〔2027〕8号',words]) assert.deepEqual(made(plain,value),same,value);
  assert.deepEqual(made(plain,long,c => ({...c,bindings:{anchors:c.bindings.anchors}})),same);
  // 套在组合图形里、里外比例是一比二的：外框跟着长，比例不变。
  const group = '<wpg:wgp xmlns:wpg="'+W+'Group"><wpg:grpSpPr><a:xfrm><a:ext cx="2876550" cy="428625"/><a:chExt cx="5753100" cy="857250"/></a:xfrm></wpg:grpSpPr>'+wsp('<a:ext cx="5753100" cy="857250"/>')+'</wpg:wgp>';
  const joined = made(both(group,'<v:group style="width:226.5pt;height:33.75pt" coordsize="4530,675">'+old('position:absolute;left:0;top:0;width:4530;height:675')+'</v:group>',W+'Group'),long);
  assert.deepEqual(joined,{whole:['758825'],own:['758825','1517650'],inner:['1517650'],style:['59.75pt','1195'],space:['4530,1195']});
});
test('单位名称后面带「（加盖公章）」的，填两家时第二家不掉到最左边，这几个字只写一次',()=>{
  const pair = '云溪区应急管理局\n云溪区消防救援大队', name = '示例市教育局';
  const place = (lead, signer = pair, mark = '（加盖公章）') => { const text = lead+name+mark, {body} = write(settled(parseDocx(sample(head+para(text)+para(' '.repeat(28)+'2026年10月7日'))),b => b.text === text ? {disposition:'FIELD',role:'signer',slots:[{key:'signer',label:'落款机关',start:lead.length,end:lead.length+name.length,kind:'single',required:true,policy:'user_only'}]} : undefined),{signer}); return body.filter(p => /云溪区/.test(textOf(p)) && !/印发/.test(textOf(p))); };
  for (const mark of ['（加盖公章）','（单位公章）：','（签字）（盖章）']) {
    const rows = place(' '.repeat(24),pair,mark);
    assert.deepEqual(rows.map(p => textOf(p).trim()),['云溪区应急管理局','云溪区消防救援大队'+mark]);
    assert.equal(spotOf(rows[0]).left,spotOf(rows[1]).left);
  }
  // 太长放不下的，两行往左让得一样多。
  const long = place(' '.repeat(30),'云溪区应急管理局\n云溪区住房和城乡建设局');
  assert.equal(spotOf(long[0]).left,spotOf(long[1]).left);
  assert.ok(spotOf(long[1]).right <= 28.3,JSON.stringify(long.map(p => spotOf(p))));
});
test('来样把日期一段写成从右往左排的，按它看上去的位置写，这个开关去掉',()=>{
  const {body} = write(settled(parseDocx(sample(head+para('示例市教育局',{jc:'right',ind:'w:right="1452"'})+para('2026年10月7日',{props:'<w:bidi/>',ind:'w:firstLine="1360"'})))));
  const date = paragraphOf(body,fields.date), signer = paragraphOf(body,fields.signer);
  assert.equal(all(date,'w:bidi')[0].attrs['w:val'],'0');
  // 两行对着同一条中线，都在右半边。
  const middle = p => (spotOf(p).left+spotOf(p).right)/2;
  assert.ok(Math.abs(middle(date)-middle(signer)) < 0.5 && middle(date) > 18,JSON.stringify([spotOf(date),spotOf(signer)]));
});
test('没有线、只用来摆落款的小表格拆开，换成一行一段；有线的表单不动',()=>{
  const made = side => write(settled(parseDocx(sample(head+'<w:tbl><w:tblPr><w:tblBorders><w:top w:val="'+side+'"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>'+para('示例市教育局',{jc:'right'})+para('2026年10月7日',{jc:'right'})+'</w:tc></w:tr></w:tbl>'+para(''))))).body;
  assert.deepEqual([made('none'),made('single')].map(body => body.filter(n => n.name === 'w:tbl').length),[0,1]);
  assert.ok(Math.abs(spotOf(paragraphOf(made('none'),fields.signer)).right-28.2) <= 0.1);
  // 表格往右缩进、前面隔着空格子、整张靠右的，落款还在原来格子的中间；浮动的不拆。
  const placed = (props, grid) => write(settled(parseDocx(sample(head+'<w:tbl><w:tblPr>'+props+'</w:tblPr><w:tblGrid>'+grid.map(w => '<w:gridCol w:w="'+w+'"/>').join('')+'</w:tblGrid><w:tr>'+grid.map((w,i) => '<w:tc>'+(i < grid.length-1 ? para('') : para('示例市教育局',{jc:'center'})+para('2026年10月7日',{jc:'center'}))+'</w:tc>').join('')+'</w:tr></w:tbl>'+para(''))))).body;
  for (const [props,grid,mid] of [['<w:tblInd w:w="4390" w:type="dxa"/>',[4444],4390+2222],['',[5000,3000],6500],['<w:jc w:val="right"/>',[4000],9026-2000],['<w:jc w:val="center"/>',[5000,3000],513+6500]]) {
    const body = placed(props,grid);
    assert.deepEqual([body.some(n => n.name === 'w:tbl'),...[fields.signer,fields.date].map(t => Math.abs(spotOf(paragraphOf(body,t)).mid-mid/320) <= 0.1)],[false,true,true],props+grid);
  }
  // 没写列宽的，当作占满一行。
  assert.ok(Math.abs(spotOf(paragraphOf(write(settled(parseDocx(sample(head+'<w:tbl><w:tblPr/><w:tr><w:tc>'+closing+'</w:tc></w:tr></w:tbl>'+para(''))))).body,fields.date)).right-28.2) <= 0.1);
  assert.ok(placed('<w:tblpPr w:tblpX="4000" w:horzAnchor="margin" w:vertAnchor="text"/>',[4000]).some(n => n.name === 'w:tbl'));
});
test('版记的文字都清除以后，画的线也不留下',()=>{
  const line = '<w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>', drawn = text => '<w:p>'+line+run(text)+'</w:p>';
  const {body} = write(settled(parseDocx(sample(head+closing+para('')+drawn('内部传阅：各科室。')+drawn('存档二份'))),b => /传阅|存档/.test(b.text) ? remove : undefined));
  assert.equal(body.flatMap(n => all(n,'v:line')).length,0);
  // 线也可以是上面一串带下划线的空格。
  const rule = '<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">                    </w:t></w:r></w:p>';
  assert.equal(textOf(write(settled(parseDocx(sample(head+closing+para('').repeat(3)+rule+para('内部传阅：各科室。'))),b => /传阅/.test(b.text) ? remove : undefined)).body.at(-2)),fields.date);
});
test('一格里清掉整篇旧正文以后，不留下几页空白',()=>{
  const cell = '<w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>'+para('事迹材料',{jc:'center'})+Array.from({length:60},(_,i) => para('旧正文第'+i+'段内容。')).join('')+'</w:tc></w:tr></w:tbl>'+para('');
  const {body} = write(settled(parseDocx(sample(head+closing+newPage+cell)),b => /^旧正文/.test(b.text) ? remove : b.text === '事迹材料' ? keep : undefined));
  assert.ok(all(body.find(n => n.name === 'w:tbl'),'w:p').length <= 9);
});
test('改动段落属性时，来样里次序不对的属性一并按规范排好',()=>{
  const messy = '<w:p><w:pPr><w:jc w:val="right"/><w:spacing w:line="560"/><w:ind w:right="640"/></w:pPr>'+run('示例市教育局')+'</w:p>'+para('2026年10月7日',right);
  const names = propsOf(paragraphOf(write(parseDocx(sample(head+messy))).body,fields.signer)).children.map(n => n.name);
  assert.deepEqual(names,['w:keepNext','w:spacing','w:ind','w:jc']);
  // 没有改动过的段落、照来样写的正文同样排好。
  const loose = text => '<w:p><w:pPr><w:jc w:val="both"/><w:ind w:firstLine="640"/></w:pPr>'+run(text)+'</w:p>';
  const {body} = write(parseDocx(sample(title+loose('为做好相关工作，现将有关事项通知如下，请结合实际抓好落实。')+loose('各单位要对照任务清单逐项推进，确保按期完成。')+closing)),{},'新正文第一段。\n新正文第二段。\n新正文第三段。');
  assert.deepEqual(propsOf(paragraphOf(body,'新正文第一段')).children.map(n => n.name),['w:ind','w:jc']);
});
const letterHead = redHead+drawnLine(redLine(60000))+title+rest, lineAt = body => body.flatMap((n,i) => all(n,'wp:positionV').map(v => [i,v.attrs.relativeFrom,Number(textOf(v))]));
test('页底红线搬家时，同一处的文字留在原来的段落，两条线的间距不变',()=>{
  const joined = redLine(1322070).replace('<w:r>','<w:r><w:t>联系人王五</w:t>')+redLine(1360170);
  const {body,texts} = write(settled(parseDocx(sample(letterHead+closing+drawnLine(joined))),b => /王五/.test(b.text) ? remove : undefined));
  assert.ok(!texts.join('').includes('王五'));
  assert.deepEqual(lineAt(body).map(([i,...x]) => x),[['paragraph',60000],['page',9972130],['page',9972130+38100]]);
  // 红框不是线，不留。
  const box = redLine(1322070).replace('cy="0"','cy="1800000"').replace('prst="line"','prst="rect"');
  assert.deepEqual(lineAt(write(settled(parseDocx(sample(letterHead.replace(/<\/w:p>$/,box+'</w:p>')+closing)))).body).map(x => x[1]),['paragraph']);
  // 老式画法只写了起点的，不出错。
  write(settled(parseDocx(sample(letterHead.replace(/<\/w:p>$/,vmlLine(104).replace(/ to="[^"]*"/,'')+'</w:p>')+closing))));
});
test('旧附件里的红线跟着附件去掉，保留下来的附件里的红线不搬到第一页',()=>{
  const old = para('附件')+para('任务分工表',{jc:'center'})+para('一、逐项列出旧任务和旧责任人。',{...first,inner:redLine(1322070)});
  assert.equal(lineAt(write(drop(parseDocx(sample(letterHead+closing+newPage+old)),'附件')).body).length,1);
  const kept = write(settled(parseDocx(sample(letterHead+closing+newPage+para('附件2')+para('参会回执',{jc:'center',inner:redLine(1322070)}))),b => /^(?:附件2|参会回执)$/.test(b.text) ? keep : undefined)).body;
  assert.deepEqual(lineAt(kept).map(x => x[1]),['paragraph','paragraph']);
});
test('附注一行里分几栏的，一栏都没填时整行去掉，填了一栏的整行留下；正文后面的联系人一行没填也留着',()=>{
  const line = '（联系人：王某，联系电话：0000-0000）', slot = (key,label,text) => ({key,label,start:line.indexOf(text),end:line.indexOf(text)+text.length,kind:'single',required:false,policy:'user_only'});
  const made = (names,values,role) => write(settled(parseDocx(sample(head+closing+para(line,first))),b => b.text === line ? {disposition:'FIELD',role,slots:[slot(names[0],'联系人','王某'),slot(names[1],'联系电话','0000-0000')]} : undefined),values).texts.at(-1);
  const note = ['note_a1b2c3d4e5f6','note_f6e5d4c3b2a1'], other = ['field_a1b2c3d4e5f6','field_f6e5d4c3b2a1'];
  assert.equal(made(note,{},'note'),fields.date);
  assert.equal(made(note,{[note[0]]:'李某'},'note'),'（联系人：李某，联系电话：）');
  assert.equal(made(other,{},'aux'),'（联系人：，联系电话：）');
});
test('附注留空时，挂在它上面的页底红线留下；表格后面必须有的那一段也留下',()=>{
  const note = para('（此件公开发布）',{...first,inner:redLine(1322070)});
  assert.equal(lineAt(write(parseDocx(sample(head+closing+note)),{note:''}).body).length,1);
  // 上面一串带下划线的空格是它的上边线，跟着一起去掉。
  const rule = '<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">                    </w:t></w:r></w:p>';
  assert.equal(textOf(write(parseDocx(sample(head+closing+para('').repeat(3)+rule+para('（此件公开发布）',first))),{note:''}).body.at(-2)),fields.date);
  const tail = write(settled(parseDocx(sample(head+closing+grid([['抄送：市委办公室。']],[9000])+para('（此件公开发布）',first))),b => /公开/.test(b.text) ? {disposition:'FIELD',role:'note',slots:[{key:'note',label:'附注',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : undefined),{note:'',cc:'区委办公室'}).body;
  assert.deepEqual(tail.slice(-2).map(n => n.name),['w:p','w:sectPr']);
});
test('清掉附件以后，附件自己的页眉和页码样式不套到正文上',()=>{
  const zip = footers(head+closing+sectionEnd(footRef('own')+portrait)+oldAppendix+sectionEnd(footRef('other')+portrait)+stamped,{own:pageField,other:pageField.replace('<w:p>','<w:p><w:r><w:t>— </w:t></w:r>')});
  zip.set(MAIN,zip.get(MAIN).toString().replace(/<w:footerReference [^>]*>(?=(?:(?!<w:sectPr>).)*<\/w:sectPr><\/w:body>)/,''));
  const {sections} = write(drop(parseDocx(writeZip(zip)),'附件'));
  assert.deepEqual([sections.length,refsOf(sections[0]),!!child(sections[0],'w:titlePg')],[1,[['default','own']],false]);
  // 正文那一节首页不显示页码、后面显示，版记那一节没有页码。
  const turned = write(drop(parseDocx(writeZip(footers(head+closing+sectionEnd(footRef('foot')+portrait+'<w:titlePg/>')+oldAppendix+stamped,{foot:pageField,none:'<w:p/>'}))),'附件')).sections;
  assert.deepEqual([turned.length,refsOf(turned[0]),!!child(turned[0],'w:titlePg')],[1,[['default','foot']],true]);
});
test('没有图源的浮动图片不当成线条，模板照常保存；图片旁边的分页留下',()=>{
  const float = (blip,rest = '') => '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:anchor><wp:positionV relativeFrom="paragraph"><wp:posOffset>100</wp:posOffset></wp:positionV><wp:extent cx="304800" cy="304800"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill>'+blip+'</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'+rest+'</w:p>';
  for (const source of [float('<a:blip/>')+head+closing,head+float('')+closing,head+closing+float('<a:blip/>')]) assert.equal(write(settled(parseDocx(sample(source)))).body.flatMap(n => all(n,'w:drawing')).length,0);
  const paged = write(settled(parseDocx(sample(head+closing+float('<a:blip/>',run('旧图说明')+'<w:r><w:br w:type="page"/></w:r>')+para('附件2')+para('参会回执',{jc:'center'}))),b => b.text === '旧图说明' ? remove : /^(?:附件2|参会回执)$/.test(b.text) ? keep : undefined)).body;
  assert.deepEqual(turnsAt(paged).map(textOf),['附件2']);
});
test('附件回执里的日期栏不当作落款，申请表的各行不锁在一起',()=>{
  const receipt = grid([['单位','日期'],['','2026年10月7日'],['备注','']].map(x => x.join('')).map(x => [x || '备注']),[9000]);
  const {body} = write(settled(parseDocx(sample(head+closing+newPage+para('附件2')+para('参会回执',{jc:'center'})+receipt+para(''))),b => b.text === '2026年10月7日' && b.cell ? {disposition:'FIELD',role:'date',slots:[{key:'date',label:'成文日期',start:0,end:b.text.length,kind:'single',required:false,policy:'user_only'}]} : b.cell || /^(?:附件2|参会回执)$/.test(b.text) ? keep : undefined));
  assert.ok(child(propsOf(paragraphOf(body,'新正文第二段')),'w:keepNext'));
  assert.equal(all(body.find(n => n.name === 'w:tbl'),'w:keepNext').length,0);
});
test('正常缩进两个字的「日期：」和左对齐的落款不挪位',()=>{
  const {body} = write(settled(parseDocx(sample(head+para('联系人：',first)+para('日期：二〇二六年十二月二十五日',first))),b => b.text === '联系人：' ? keep : undefined));
  assert.equal(indent(paragraphOf(body,'日期：'))['w:firstLine'],'640');
});
test('联合落款里有一行放不下时，各行一起缩短，左边仍然对齐',()=>{
  const {body} = write(parseDocx(sample(head+para('示例市教育局',{ind:'w:firstLine="5120"'})+para('2026年10月7日',{ind:'w:firstLine="5120"'}))),{signer:'云溪区高新技术产业开发区管理委员会应急管理局\n云溪区公安局'});
  assert.equal(indent(paragraphOf(body,'云溪区高新')) ['w:firstLine'],indent(paragraphOf(body,'云溪区公安局'))['w:firstLine']);
});
test('保留下来的附件里，留给人手写的横线和空行不减少',()=>{
  const rule = '<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">                    </w:t></w:r></w:p>', form = para('附件2')+para('意见建议：');
  const choose = b => /^(?:附件2|意见建议：)$/.test(b.text) || !b.text.trim() && b.text ? {...keep,drop:false} : undefined;
  const count = extra => write(settled(parseDocx(sample(head+closing+extra+form+rule.repeat(8)+para('')+para('')+para(''))),choose)).body.filter(n => all(n,'w:u').length).length;
  assert.deepEqual([count(newPage),count('')],[8,8]);
});
test('画着版记上边线的旧段落清除以后，下面还有版记表格的，线留下',()=>{
  const line = '<w:r><w:pict><v:line from="0,0" to="440,0" style="position:absolute"/></w:pict></w:r>';
  const {body} = write(settled(parseDocx(sample(head+closing+'<w:p>'+line+run('内部传阅：各科室。')+'</w:p>'+grid([['抄送：市委办公室。']],[9000])+para(''))),b => /传阅/.test(b.text) ? remove : undefined),{cc:'区委办公室'});
  assert.equal(imprintOf(body),'—抄送：区委办公室。');
});
// 偶数页的页眉页脚要开着「奇偶页不同」才会显示。
const oddEven = {part:{'word/settings.xml':'<w:settings '+ns+'><w:evenAndOddHeaders/></w:settings>'},rel:'<Relationship Id="set" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>'};
test('版记单独成一节、只有那一节带页码时，正文写长了第二页也有页码',()=>{
  const rels = ['blank','paged'].map((id,i) => '<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer'+(i+1)+'.xml"/>').join('');
  const parts = {'word/footer1.xml':'<w:ftr '+ns+'><w:p/></w:ftr>','word/footer2.xml':'<w:ftr '+ns+'><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>2</w:t></w:r></w:fldSimple></w:p></w:ftr>'};
  const ref = id => '<w:footerReference w:type="default" r:id="'+id+'"/>', start = '<w:pgNumType w:start="2"/>';
  const imprint = para('示例市教育局办公室　　　2026年10月7日印发');
  const refs = s => s.children.filter(n => n.name === 'w:footerReference').map(n => [n.attrs['w:type'],n.attrs['r:id']]);
  // 前后两节版面不同、没法合成一节时，也要有页码。首页照来样不显示。
  for (const own of ['',ref('blank')]) {
    const {sections} = write(parseDocx(sample(head+closing+sectionEnd(own+portrait+start+'<w:docGrid w:type="lines"/>')+imprint,ref('paged')+portrait+start,parts,rels)));
    assert.ok(child(sections[0],'w:titlePg'));
    assert.deepEqual(refs(sections[0]).find(([type]) => type === 'default'),['default','paged']);
    assert.deepEqual(refs(sections[0]).filter(([type]) => type === 'first'),own ? [['first','blank']] : []);
    const names = sections[0].children.map(n => n.name);
    assert.ok(names.indexOf('w:titlePg') < names.indexOf('w:docGrid') && names.indexOf('w:titlePg') > names.indexOf('w:pgMar'),names.join());
  }
  // 来样一页一节，第一页的页码是打在正文里的一行字：看上去第一页有页码，成品第一页也要有。
  const {sections:[first]} = write(settled(parseDocx(sample(head+closing+para('- 1 -')+sectionEnd(portrait)+imprint,ref('paged')+portrait,parts,rels))));
  assert.ok(!child(first,'w:titlePg') && refs(first).some(([type,id]) => type === 'default' && id === 'paged'),JSON.stringify(refs(first)));
  // 奇偶页的页脚分开写的，第二页用的是偶数页那一个，也要带上。
  const even = '<w:footerReference w:type="even" r:id="even"/>', more = rels+'<Relationship Id="even" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer3.xml"/>'+oddEven.rel;
  const both = write(parseDocx(sample(head+closing+sectionEnd(portrait+start+'<w:docGrid w:type="lines"/>')+imprint,even+ref('paged')+portrait+start,{...parts,...oddEven.part,'word/footer3.xml':parts['word/footer2.xml']},more)));
  assert.deepEqual(refs(both.sections[0]).sort(),[['default','paged'],['even','even']]);
  // 后面是保留下来的附件时，正文没有页码是来样的意思，不加。
  const kept = write(settled(parseDocx(sample(head+closing+sectionEnd(portrait+start+'<w:docGrid w:type="lines"/>')+para('附件')+para('填表说明',{jc:'center'}),ref('paged')+portrait+start,parts,rels)),b => /^(?:附件|填表说明)$/.test(b.text) ? keep : undefined));
  assert.equal(child(kept.sections[0],'w:titlePg'),undefined);
});
test('正文和落款之间夹着书签标记时，落款也不会单独占一页',()=>{
  const {body} = write(parseDocx(sample(head+'<w:bookmarkStart w:id="1" w:name="a"/><w:bookmarkEnd w:id="1"/>'+para('')+closing)));
  const at = body.findIndex(n => textOf(n) === '新正文第二段。'), end = body.findIndex(n => textOf(n) === fields.date);
  assert.ok(at > 0 && end > at);
  assert.ok(body.slice(at,end).filter(n => n.name === 'w:p').every(n => child(propsOf(n),'w:keepNext')));
  assert.ok(body.filter(n => /bookmark/.test(n.name)).every(n => !child(n,'w:pPr')));
});
test('标题有一行靠缩进摆在中间、其余几行居中，或者悬挂缩进时，换成长标题也居中',()=>{
  const big = '<w:sz w:val="44"/>', rest = para('各有关单位：')+para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',first)+closing;
  const lined = [para('示例市人民政府',{jc:'both',ind:'w:firstLine="2970"',fmt:big})+para('关于历史事项的通知',{jc:'center',fmt:big}),
    para('示例市普惠托育服务',{jc:'center',ind:'w:left="3519" w:hanging="3080"',fmt:big})+para('发展示范项目工作专班',{jc:'center',ind:'w:left="3519" w:hanging="3080"',fmt:big}),
    para('“我的黄河我的家”第二届沿黄省（区）大学生短视频征集展播活动作品原创声明',{ind:'w:left="891" w:right="337" w:hanging="863"',fmt:'<w:sz w:val="42"/>'})];
  for (const title of lined) {
    const parsed = parseDocx(sample(title+rest)), to = parsed.blocks.findIndex(b => b.text === '各有关单位：');
    parsed.blocks.slice(0,to).forEach((b,i) => Object.assign(b,i ? {disposition:'REMOVE',role:'title_continuation',slots:[]} : {disposition:'FIELD',role:'title',slots:[{key:'title',label:'标题',start:0,end:b.text.length,kind:'single',required:true,policy:'model'}]}));
    const line = paragraphOf(write(settled(parsed)).body,fields.title);
    const look = child(propsOf(line),'w:jc')?.attrs['w:val'], ind = child(propsOf(line),'w:ind')?.attrs || {};
    assert.equal(look,'center',title.slice(0,160));
    assert.ok(['w:left','w:firstLine','w:hanging'].every(key => !Number(ind[key])),JSON.stringify(ind));
  }
});
test('首行缩进的磅值溢出、只有字数是真的时，落款不折行',()=>{
  const odd = chars => ({ind:'w:firstLineChars="'+chars+'" w:firstLine="31680"',jc:'left'});
  // 名称长短差得多的走挪动缩进，只差一个字的走缩短空格，两条路都要算对。
  for (const name of ['示例市教育局','示例市人民政府']) {
    const {body} = write(parseDocx(sample(head+para(name,odd(1450))+para('2026年10月7日',odd(1400))))), ind = child(propsOf(paragraphOf(body,fields.signer)),'w:ind').attrs;
    assert.ok(ind['w:firstLineChars'] === '0' && Number(ind['w:left'])+Number(ind['w:firstLine']) <= 14.5*320,name+JSON.stringify(ind));
  }
});
test('带编号的段落顶格、正文开头几段空两字时，正文照开头几段',()=>{
  const item = n => para(n+'. 开展专项检查。'+'各单位要对照任务清单逐项推进，认真抓好落实，确保按期完成各项任务。'.repeat(4));
  const {body} = write(parseDocx(sample(head+Array.from({length:18},(_,i) => item(i+1)).join('')+closing)));
  assert.equal(child(propsOf(paragraphOf(body,'新正文第一段。')),'w:ind')?.attrs['w:firstLine'],'640');
});
test('图片做的项目符号去掉图以后，编号定义里不留空壳',()=>{
  const zip = readZip(sample(head+closing.replace('<w:p>','<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'),portrait,{'word/numbering.xml':'<w:numbering '+ns+'><w:numPicBullet w:numPicBulletId="0"><w:pict><v:shape id="dot"><v:imagedata r:id="pic"/></v:shape></w:pict></w:numPicBullet><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="·"/><w:lvlPicBulletId w:val="0"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'},
    '<Relationship Id="num" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'));
  zip.set('[Content_Types].xml',zip.get('[Content_Types].xml').toString().replace('</Types>','<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
  const made = readZip(write(parseDocx(writeZip(zip))).docx).get('word/numbering.xml').toString();
  assert.doesNotMatch(made,/numPicBullet|lvlPicBulletId/);
  assert.match(made,/<w:lvlText w:val="·"\/>/);
});
// 长文档：封面、目录、正文、附件各自成节。下面几条来自按两两组合自造的一批来样。
const pageFoot = '<w:ftr '+ns+'><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>';
const longDoc = (parts,even = {part:{},rel:''}) => {
  const rels = ['arab','roman'].map((id,i) => '<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer'+(i+1)+'.xml"/>').join('')+even.rel;
  const body = parts.map(([content,section],i) => content+(i < parts.length-1 ? sectionEnd(section) : '')).join('');
  const parsed = parseDocx(sample(body,parts.at(-1)[1],{'word/footer1.xml':pageFoot,'word/footer2.xml':pageFoot,...even.part},rels)), start = parsed.blocks.findIndex(b => b.text.startsWith('为做好相关工作'));
  // 正文从「为做好相关工作」那一段起，前面的空段不算正文。
  return {...parsed,blocks:parsed.blocks.map((b,i) => i < start && b.disposition === 'FLOW' ? {...b,...(b.text.trim() ? remove : keep)} : b)};
};
const footLink = (id,type='default') => '<w:footerReference w:type="'+type+'" r:id="'+id+'"/>', begin = (n,fmt='') => '<w:pgNumType'+(fmt ? ' w:fmt="'+fmt+'"' : '')+' w:start="'+n+'"/>';
const cover = para('')+para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'})+para(''), contents = para('目录',{jc:'center'})+para('第一章历史情况……………1')+para('第二章历史措施……………3');
const chapter = para('为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',first)+para('各单位要对照任务清单逐项推进，确保按期完成。',first);
const sweep = b => /目录|……/.test(b.text) ? {...remove,drop:true} : /^资料页/.test(b.text) ? remove : undefined;
const shapeOf = s => ({ foot:s.children.filter(n => n.name === 'w:footerReference').map(n => n.attrs['w:type']+':'+n.attrs['r:id']), start:child(s,'w:pgNumType')?.attrs['w:start'], fmt:child(s,'w:pgNumType')?.attrs['w:fmt'], first:!!child(s,'w:titlePg'), type:child(s,'w:type')?.attrs['w:val'] });
test('目录和资料页清掉以后，它们占的那几节整节去掉，页眉页脚和起始页码交给正文',()=>{
  // 正文没有自己写页脚，沿用的是目录那一节的。
  const {sections,body} = write(settled(longDoc([[cover,portrait],[para('资料页一'),portrait],[contents,footLink('arab')+portrait+begin(1)],[chapter+closing,portrait]]),sweep));
  assert.equal(sections.length,2);
  assert.deepEqual(shapeOf(sections[1]),{foot:['default:arab'],start:'1',fmt:undefined,first:false,type:undefined});
  assert.ok(all(body[body.findIndex(n => textOf(n).includes('新正文第一段'))-1],'w:sectPr').length);
  // 正文写着自己的页脚时照正文的，目录的罗马数字不带过来。
  const own = write(settled(longDoc([[cover,portrait],[contents,footLink('roman')+portrait+begin(1,'upperRoman')],[chapter+closing,footLink('arab')+portrait+begin(1,'decimal')]]),sweep)).sections;
  assert.deepEqual(own.map(shapeOf).at(-1),{foot:['default:arab'],start:'1',fmt:'decimal',first:false,type:undefined});
  assert.equal(own.length,2);
});
test('整页封面清掉以后，标题排在第一页，页码从 1 数起',()=>{
  // 封面不显示页码、从 0 数起，去掉以后正文不能从 0 开始，也不能不显示。
  const {sections,body} = write(settled(longDoc([[para('资料页封面',{jc:'center'}),footLink('arab')+portrait+begin(0)+'<w:titlePg/>'],[head+closing,portrait]]),sweep));
  assert.equal(sections.length,1);
  assert.deepEqual(shapeOf(sections[0]),{foot:['default:arab'],start:'1',fmt:undefined,first:false,type:undefined});
  assert.equal(textOf(body.find(n => textOf(n).trim())),fields.title);
  // 红头图片那一节和标题在同一页上时，空着的位置留给人补红头。
  const spare = write(settled(longDoc([[para('')+para(''),portrait],[head+closing,'<w:type w:val="continuous"/>'+portrait]])));
  assert.deepEqual([spare.sections.length,spare.texts.indexOf(fields.title)],[1,3]);
});
test('封面和目录都清掉、正文原来接着目录排时，不留下空的一节',()=>{
  const {sections} = write(settled(longDoc([[para('资料页封面',{jc:'center'}),portrait],[contents,footLink('roman')+portrait+begin(1,'upperRoman')],[head+closing,footLink('arab')+'<w:type w:val="continuous"/>'+portrait+begin(1,'decimal')]]),sweep));
  assert.deepEqual(sections.map(shapeOf),[{foot:['default:arab'],start:'1',fmt:'decimal',first:false,type:'nextPage'}]);
});
test('正文原来靠第一章的段前分页另起一页时，新正文也另起一页，后面各段不跟着分页',()=>{
  const turn = p => child(propsOf(p),'w:pageBreakBefore'), chapterOne = props => '<w:p><w:pPr>'+props+'</w:pPr>'+run('一、历史基本情况','<w:rPr><w:sz w:val="32"/></w:rPr>')+'</w:p>';
  const styles = '<w:styles '+ns+'><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:pPr><w:pageBreakBefore/></w:pPr></w:style></w:styles>';
  for (const props of ['<w:pStyle w:val="H1"/>','<w:pageBreakBefore/>']) {
    const zip = readZip(sample(cover+chapterOne(props)+chapter+para('二、历史总体要求')+chapter+para('三、历史保障措施')+chapter+closing));
    zip.set('word/styles.xml',styles);
    const {body} = write(settled(parseDocx(writeZip(zip)),b => b.text === '一、历史基本情况' ? {disposition:'FLOW',role:'h1',slots:[]} : undefined),{},'新正文第一段。\n# 总体要求\n新正文第二段。\n# 保障措施\n新正文第三段。');
    assert.ok(turn(paragraphOf(body,'新正文第一段')),props);
    for (const text of ['新正文第二段','新正文第三段']) assert.equal(turn(paragraphOf(body,text)),undefined,text);
    // 只有第一章写着分页的，后面几章不跟着各起一页。
    assert.equal(turn(paragraphOf(body,'保障措施')),undefined);
  }
});
test('页眉页脚写在第一节、中间几节都清掉时，正文照样沿用；目录和正文连着排的也整节去掉',()=>{
  const {sections} = write(settled(longDoc([[para('资料页封面',{jc:'center'}),footLink('arab')+footLink('roman','even')+portrait+begin(1)],[contents,portrait+begin(1)],[para('资料页二'),portrait+begin(1)],[head+closing,portrait+begin(1)]],oddEven),sweep));
  assert.deepEqual(sections.map(shapeOf),[{foot:['default:arab','even:roman'],start:'1',fmt:undefined,first:false,type:undefined}]);
  assert.equal(write(settled(longDoc([[contents,portrait],[head+closing,'<w:type w:val="continuous"/>'+portrait]]),sweep)).sections.length,1);
});
test('标题那一节没有页码、后一节另有首页页脚时，照样合成一节，落款不另起一页',()=>{
  const {sections} = write(settled(longDoc([[head,portrait],[chapter+closing,footLink('roman','first')+footLink('arab')+portrait+begin(1)+'<w:titlePg/>']])));
  assert.deepEqual(sections.map(shapeOf),[{foot:['default:arab'],start:undefined,fmt:undefined,first:true,type:undefined}]);
});
test('前面的旧封面、旧目录清掉以后，从单数页起的正文改成另起一页，不再空出一页',()=>{
  const odd = '<w:type w:val="oddPage"/>', made = front => write(settled(longDoc([...front,[chapter+closing,odd+footLink('arab')+portrait]]),sweep)).sections.at(-1);
  assert.equal(shapeOf(made([[cover,portrait],[contents,portrait]])).type,'nextPage');
  // 前面什么都没清掉的，是来样排版的意思，不改。
  assert.equal(shapeOf(made([[cover,portrait]])).type,'oddPage');
});
test('正文接着目录排在同一页的，目录去掉以后正文另起一页',()=>{
  const {sections} = write(settled(longDoc([[cover,portrait],[contents,footLink('arab')+portrait+begin(1)],[chapter+closing,'<w:type w:val="continuous"/>'+portrait]]),sweep));
  assert.deepEqual(sections.map(shapeOf)[1],{foot:['default:arab'],start:'1',fmt:undefined,first:false,type:'nextPage'});
  assert.equal(sections.length,2);
});
test('封面单独成节时，正文几节合并后每页都有页码，从来样写的那一页数起',()=>{
  // 前言没有页码，后面的正文才有：合并以后整个正文都有。
  for (const start of [begin(1),begin(1,'numberInDash')]) {
    const {sections} = write(settled(longDoc([[cover,portrait],[chapter,portrait],[chapter+closing,footLink('arab')+portrait+start]])));
    assert.equal(sections.length,2);
    assert.deepEqual(shapeOf(sections[1]),{foot:['default:arab'],start:'1',fmt:/Dash/.test(start) ? 'numberInDash' : undefined,first:false,type:undefined});
  }
  // 标题就在正文第一页上的，第一页照来样不显示。
  const {sections} = write(settled(longDoc([[head,portrait],[chapter+closing,footLink('arab')+portrait+begin(2)]])));
  assert.deepEqual(sections.map(shapeOf),[{foot:['default:arab'],start:undefined,fmt:undefined,first:true,type:undefined}]);
});
test('正文中间夹着横排的图时，图去掉以后前后合成一节，落款接着正文排',()=>{
  const wide = para('资料页横排图',{jc:'center'}), {sections,texts,compiled} = write(settled(longDoc([[head,footLink('arab')+portrait],[wide,landscape],[chapter+closing,portrait]]),b => /横排图/.test(b.text) ? {disposition:'FLOW',role:'body',slots:[]} : undefined));
  assert.equal(sections.length,1);
  assert.match(JSON.stringify(sections[0]),/"w:w":"11906"/);
  assert.deepEqual(compiled.notes.filter(n => /分节/.test(n)),[]);
  assert.ok(texts.at(-2) === fields.signer && texts.at(-1) === fields.date);
});
test('连着的几处分页只留一处，最前面的和分节前后多出来的都去掉',()=>{
  const count = out => turnsAt(out.body).length, at = out => out.body.findIndex(n => all(n,'w:br').some(isBreak) || textOf(n).trim());
  const lead = write(settled(longDoc([[newPage+para('')+head+closing,portrait]])));
  assert.equal(count(lead),0);
  const double = write(settled(longDoc([[cover+newPage+para('')+newPage+chapter+closing,portrait]])));
  assert.equal(count(double),1);
  const beside = write(settled(longDoc([[cover+newPage+para(''),portrait],[newPage+chapter+closing,portrait]])));
  assert.equal(count(beside),0);
  assert.equal(beside.sections.length,2);
  assert.ok(at(double) >= 0);
});
test('版记单独成一节、页边距又和正文不同时，旧附件清掉后版记接着落款排',()=>{
  const imprint = para('抄送：市委办公室。')+para('示例市教育局办公室　　　2026年10月7日印发'), other = portrait.replace('w:left="1440"','w:left="1700"');
  const {sections,body} = write(settled(longDoc([[head+closing,portrait],[para('附件')+para('一、逐项列出旧任务和旧责任人。',first),footLink('arab')+portrait],[imprint,footLink('arab')+other]]),b => /^附件$|旧责任人/.test(b.text) ? {...remove,drop:true} : undefined));
  assert.equal(sections.length,1);
  assert.match(JSON.stringify(sections[0]),/"w:left":"1440"/);
  // 正文那一节没有页码、版记那一节有的，页码留给正文，第一页照来样不显示。
  assert.deepEqual(shapeOf(sections[0]),{foot:['default:arab'],start:undefined,fmt:undefined,first:true,type:undefined});
  assert.ok(body.findIndex(n => textOf(n).includes('印发')) > body.findIndex(n => textOf(n) === fields.date));
});
test('几家单位分两行并排写的落款，第二行填了也对着日期',()=>{
  const parsed = parseDocx(sample(head+para('示例市教育局'+' '.repeat(12)+'示例市公安局')+para('示例市文化馆')+para('2026年10月7日',{ind:'w:firstLine="5760"'}))), second = parsed.blocks.find(b => b.text === '示例市文化馆');
  Object.assign(second,{disposition:'FIELD',role:'signer',slots:[{key:'field_2',label:'落款机关2',start:0,end:6,kind:'single',required:false,policy:'user_only'}]});
  const {body} = write(parsed,{field_2:'云溪区消防救援大队'}), middle = text => spotOf(paragraphOf(body,text)).mid;
  assert.ok(Math.abs(middle('云溪区消防救援大队')-middle(fields.date)) <= 0.6,[middle('云溪区消防救援大队'),middle(fields.date)].join());
});
test('新正文的小标题和下面一段排在同一页，不留在页底；普通段落不受影响',()=>{
  const {body} = write(parseDocx(sample(head+closing)),{},'# 一、突出重点\n新正文第一段。\n新正文第二段。\n新正文第三段。\n新正文第四段。'), next = text => !!child(propsOf(paragraphOf(body,text)),'w:keepNext');
  assert.deepEqual([next('突出重点'),next('新正文第一段'),next('新正文第二段')],[true,false,false]);
});
test('旧正文里的流程图、单独的线条，不留在新正文后面',()=>{
  const line = (id,extra='') => '<w:p><w:r><w:pict><v:line id="'+id+'" from="0,0" to="20,40" style="position:absolute"'+(extra ? '>'+extra+'</v:line>' : '/>')+'</w:pict></w:r></w:p>';
  const arrow = id => line(id,'<v:stroke endarrow="block"/>'), made = drawing => write(settled(parseDocx(sample(head+drawing+para('图示说明了各环节的先后次序，请参照执行。',first)+closing)),b => b.text ? undefined : {disposition:'FLOW',role:'body',slots:[]}));
  const chart = made(arrow('a')+line('b')+arrow('c'));
  assert.equal(chart.body.flatMap(n => all(n,'v:line')).length,0);
  // 写新公文用不上，不用提醒。
  assert.deepEqual([chart.compiled.dropped,chart.compiled.notes.filter(n => /图/.test(n))],[[],[]]);
  // 红头里红色的五角星每一份都该有，留着。
  const star = '<w:p><w:r><w:pict><v:shape id="s" style="position:absolute;margin-left:200pt;margin-top:10pt;width:20pt;height:20pt" fillcolor="#FF0000"/></w:pict></w:r></w:p>', {compiled,body} = write(parseDocx(sample(star+head+closing)));
  assert.deepEqual([body.flatMap(n => all(n,'v:shape')).length,compiled.dropped],[1,[]]);
  const drawn = '<w:p><w:r><w:drawing><wp:anchor behindDoc="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:positionH relativeFrom="column"><wp:align>center</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>83185</wp:posOffset></wp:positionV><wp:extent cx="288290" cy="288290"/><wp:wrapNone/><wp:docPr id="3" name="s"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="288290" cy="288290"/></a:xfrm><a:prstGeom prst="star5"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>';
  assert.equal(write(parseDocx(sample(drawn+head+closing))).body.flatMap(n => all(n,'wps:wsp')).length,1);
  assert.equal(made(line('b')).body.flatMap(n => all(n,'v:line')).length,0);
});
test('附注、落款自带的分隔线跟着那一段留下，旧附件上的线去掉',()=>{
  const line = '<w:r><w:pict><v:line style="position:absolute" from="0,0" to="440pt,0"/></w:pict></w:r>', count = b => b.flatMap(n => all(n,'v:line')).length, note = para('（此件公开发布）',{...first,inner:line});
  assert.equal(count(write(parseDocx(sample(head+closing+note)),{note:'（此件依申请公开）'}).body),1);
  assert.equal(count(write(parseDocx(sample(head+closing+note)),{note:''}).body),0);
  assert.equal(count(write(drop(parseDocx(sample(head+closing+para('附件')+para('一、逐项列出旧任务和旧责任人。',{...first,inner:line}))),'附件')).body),0);
  // 上下两条线组合在一起的也一样。
  const pair = para('（此件公开发布）',{...first,inner:'<w:r><w:pict><v:group style="position:absolute;width:420pt;height:24pt" coordorigin="0,0" coordsize="8400,480"><v:line style="position:absolute;left:0;top:0;width:8400;height:1"/><v:line style="position:absolute;left:0;top:480;width:8400;height:1"/></v:group></w:pict></w:r>'});
  assert.deepEqual(['（此件依申请公开）',''].map(note => count(write(parseDocx(sample(head+closing+pair)),{note}).body)),[2,0]);
  // Word 自带的水平线，宽度写 0 就是通栏。
  const rule = para('',{inner:'<w:r><w:pict xmlns:o="urn:schemas-microsoft-com:office:office"><v:rect style="width:0;height:1.5pt" o:hr="t" o:hralign="center" fillcolor="#808080" stroked="f"/></w:pict></w:r>'});
  assert.equal(write(parseDocx(sample(head+closing+rule+para('（此件公开发布）',first))),{note:'（此件依申请公开）'}).body.flatMap(n => all(n,'v:rect')).length,1);
  // 单独占一段的，夹在日期和附注中间就留下；附注没填，或者下面只有旧附件，就去掉。
  const alone = para('',{inner:line}), open = para('（此件公开发布）',first);
  assert.equal(count(write(parseDocx(sample(head+closing+alone+open)),{note:'（此件依申请公开）'}).body),1);
  assert.equal(count(write(parseDocx(sample(head+closing+alone+open)),{note:''}).body),0);
  assert.equal(count(write(drop(parseDocx(sample(head+closing+alone+para('附件')+para('一、逐项列出旧任务和旧责任人。',first))),'附件')).body),0);
});
test('红头是浮动的文本框时，文号上面的旧文字清掉后留着空行，文号不会被红头盖住',()=>{
  const box = '<w:p><w:r><w:pict><v:rect id="top" style="position:absolute;margin-left:0;margin-top:0;width:430pt;height:120pt"><v:textbox><w:txbxContent>'+para('示例市教育局文件',{jc:'center',fmt:'<w:color w:val="FF0000"/><w:sz w:val="52"/>'})+'</w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>';
  const at = top => { const {body} = write(settled(parseDocx(sample(top+para('')+para('旧教字〔201')+para('示教发〔2026〕6号',{jc:'center'})+head+closing)),b => /^旧教字/.test(b.text) ? remove : b.box ? {...keep,role:'red_head'} : undefined),{doc_no:'云应急发〔2027〕8号'}); return body.findIndex(n => textOf(n).includes('云应急发')); };
  assert.equal(at(box),3);
  // 没有浮动红头的照旧往上收。
  assert.equal(at(''),1);
});
test('正文分两栏的来样，版记那一节不照着分栏排',()=>{
  const imprint = para('示例市教育局办公室　　　2026年10月7日印发'), columns = '<w:type w:val="continuous"/>'+portrait+'<w:cols w:num="2" w:space="425"/>';
  const {sections} = write(settled(longDoc([[head+closing,columns],[para('附件')+para('一、逐项列出旧任务和旧责任人。',first),portrait],[imprint,portrait.replace('w:left="1440"','w:left="1700"')]]),b => /^附件$|旧责任人/.test(b.text) ? {...remove,drop:true} : undefined));
  assert.equal(sections.length,2);
  assert.equal(child(sections.at(-1),'w:cols')?.attrs['w:num'],undefined);
});
test('艺术字换成的文本框写明是哪种图形，不写的话小智办公自带的转换器整份打不开',()=>{
  const art = (id,name,more) => '<w:p><w:r><w:pict><v:shapetype id="_x0000_t136" path="m@7,l@8,m@5,21600l@6,21600e"><v:textpath on="t" fitshape="t"/></v:shapetype><v:shape id="'+id+'" type="#_x0000_t136" style="position:absolute;margin-left:0;margin-top:0;width:430pt;height:60pt" '+more+'><v:textpath on="t" fitshape="t" style="font-family:&quot;宋体&quot;" string="'+name+'"/></v:shape></w:pict></w:r></w:p>';
  // 来样声明过和没声明过这个命名空间的都要能用。
  for (const more of ['fillcolor="red"','fillcolor="red" xmlns:o="urn:schemas-microsoft-com:office:office" o:spid="_x0000_s1026"']) {
    const {docx} = write(settled(parseDocx(sample(art('a','示例市教育局文件',more)+head+closing)),b => b.box ? {...keep,role:'red_head'} : undefined));
    const xml = readZip(docx).get(MAIN).toString(), types = xml.match(/<v:shapetype [^>]*>/g) || [];
    assert.equal(types.length,1);
    assert.match(types[0],/o:spt="202"/);
    assert.match(xml.match(/<w:document [^>]*>/)[0],/xmlns:o="urn:schemas-microsoft-com:office:office"/);
    parseXml(xml);
  }
});
test('单位名称很长、只好往左让的落款，留一点余量，最后一个字不会掉到下一行',()=>{
  const name = '云溪区住房和城乡建设局综合行政执法大队', width = (11906-2880)/320;
  for (const [was,ind] of [['示例市教育局示例处','w:firstLineChars="1700" w:firstLine="5440"'],['示例市教育局示例处','w:firstLine="5440"'],['示例市教育局'+' '.repeat(12)+'示例市公安局','w:firstLineChars="0" w:firstLine="0"']]) {
    const {body} = write(parseDocx(sample(head+para(was,{ind})+para('2026年10月7日',{ind:'w:firstLineChars="2000" w:firstLine="6400"'}))),{signer:name}), at = paragraphOf(body,name), f = indent(at), room = width-(Number(f['w:left'])+Number(f['w:right']))/320;
    assert.ok(room >= name.length+0.06 && spotOf(at).right > width-4,was+JSON.stringify(f));
  }
});
test('封面上的旧文字清掉以后，换页前面剩下的一长串空行不会多撑出一页',()=>{
  const gap = para('').repeat(12), title = '<w:p><w:pPr><w:pageBreakBefore/><w:jc w:val="center"/></w:pPr>'+run('关于做好示例工作的通知','<w:rPr><w:sz w:val="44"/></w:rPr>')+'</w:p>';
  const body = para('各示例单位：')+para('为做好示例工作，现将有关事项通知如下，请遵照执行。',first)+closing, turn = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const between = (text,more='') => { const {body:list} = write(settled(parseDocx(sample(text,more)),b => b.text === '征询文件' ? keep : /^旧项目/.test(b.text) ? remove : undefined)), at = list.findIndex(n => textOf(n) === '征询文件'); return list.slice(at+1,list.findIndex(n => textOf(n).includes(fields.title))).filter(n => !textOf(n).trim() && !all(n,'w:br').length && !all(n,'w:sectPr').length).length; };
  const front = gap+para('征询文件',{jc:'center'})+gap+para('旧项目甲乙丙',{jc:'center'})+gap;
  assert.equal(between(front+title+body),0);
  assert.equal(between(front+turn+title.replace('<w:pageBreakBefore/>','')+body),0);
  assert.equal(between(front+sectionEnd(portrait)+title.replace('<w:pageBreakBefore/>','')+body),0);
  // 不换页、接着往下排的，空行是间距，要留。
  assert.ok(between(front+title.replace('<w:pageBreakBefore/>','')+body) > 0);
  // 整页垂直居中的，空行也占位置，去掉会挪动上面的字。
  assert.ok(between(front+sectionEnd(portrait+'<w:vAlign w:val="center"/>')+title.replace('<w:pageBreakBefore/>','')+body) > 0);
});
test('后面几节清空以后并不进来的，页码借给正文，第一页照来样不显示',()=>{
  const made = (last,first=true) => write(settled(longDoc([[head+closing,footLink('blank')+portrait+(first ? '<w:titlePg/>' : '')],[para('附件')+para('一、逐项列出旧任务和旧责任人。',{ind:'w:firstLine="640"'}),footLink('arab')+last]]),b => /^附件$|旧责任人/.test(b.text) ? {...remove,drop:true} : undefined)).sections;
  for (const first of [true,false]) {
    const sections = made(portrait.replace('w:top="1440"','w:top="1168"'),first);
    assert.equal(sections.length,1);
    assert.deepEqual([shapeOf(sections[0]).foot.includes('default:arab'),shapeOf(sections[0]).first],[true,true]);
  }
  // 横排那一节的页码是按横排的宽度摆的，不借。
  assert.ok(!shapeOf(made(landscape)[0]).foot.includes('default:arab'));
});
const narrow = portrait.replace('w:left="1440"','w:left="1800"').replace('w:bottom="1440"','w:bottom="850"'), opening2 = para('关于历史事项的通知',{jc:'center',fmt:'<w:sz w:val="44"/>'})+para('各有关单位：');
test('正文和落款之间分了节、页边距又差得多的，落款接着正文排，不单独占一页',()=>{
  const text = para('一、为做好相关工作，现将有关事项通知如下，请结合实际认真抓好落实。',first), note = para('（此件公开发布）',first), imprint = para('示例市教育局办公室　　　2026年10月7日印发');
  const rule = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="1" w:color="000000"/></w:pBdr></w:pPr></w:p>';
  for (const [name,rest] of Object.entries({ 只有落款:closing, 有附注:closing+note, 有附注和版记:closing+note+imprint, 有签名横线:para('示例市教育局',right)+rule+para('2026年10月7日',right), 和一段正文同在后一节:text+closing })) for (const [one,two] of [[portrait,narrow],[footLink('arab')+portrait,narrow],[portrait,footLink('arab')+narrow],[portrait,'<w:type w:val="oddPage"/>'+narrow+'<w:docGrid w:type="lines" w:linePitch="312"/>']]) {
    const {sections,compiled} = write(settled(longDoc([[opening2+chapter,one],[rest,two]])));
    assert.equal(sections.length,1,name);
    assert.match(JSON.stringify(sections[0]),/"w:left":"1440"/,name);
    assert.equal(child(sections[0],'w:type')?.attrs['w:val'],undefined);
    assert.ok(!compiled.notes.some(n => /另起一页/.test(n)),name);
    // 页码无论原来写在哪一节，都还在。
    if ((one+two).includes('arab')) assert.ok(shapeOf(sections[0]).foot.includes('default:arab'),name);
  }
});
test('分节的设置写明「关闭」和没写是一回事，照样合并；版面一样的，落款后面有保留的内容也合并',()=>{
  const form = '<w:tbl><w:tr><w:tc>'+para('审批意见')+'</w:tc></w:tr></w:tbl>', made = (one,two,rest='') => write(settled(longDoc([[opening2+chapter,one],[closing+rest,two]]),b => b.text === '审批意见' ? keep : undefined)).sections.length;
  assert.equal(made(portrait+'<w:rtlGutter w:val="0"/>',narrow),1);
  assert.equal(made(portrait+'<w:bidi w:val="0"/>',portrait),1);
  // 正文和落款只有一节，后面在同一页上的内容也跟着。
  assert.equal(made(portrait+'<w:rtlGutter/>',narrow),1);
  assert.equal(made(portrait,portrait,form),1);
});
test('落款那一节横排、分栏，或者还有保留的内容时，落款也接着正文排，不另起一页',()=>{
  const form = '<w:tbl><w:tr><w:tc>'+para('审批意见')+'</w:tc></w:tr></w:tbl>', made = parts => { const {sections,compiled} = write(settled(longDoc(parts),b => b.text === '审批意见' ? keep : b.text === '附件一览' ? {...keep,role:'aux'} : undefined)); assert.ok(!compiled.notes.some(n => /另起一页/.test(n))); return sections.map(s => [child(s,'w:pgSz').attrs['w:w'],child(s,'w:cols')?.attrs['w:num'] || '1',child(s,'w:type')?.attrs['w:val'] || ''].join()); };
  const main = opening2+chapter, columns = '<w:cols w:num="2" w:space="425"/>', one = '11906,1,';
  // 横放的是清掉的旧附件，落款回到正文的纸上。
  assert.deepEqual(made([[main,portrait],[closing,landscape]]),[one]);
  assert.deepEqual(made([[main,portrait],[closing,narrow+columns]]),[one]);
  assert.deepEqual(made([[main,portrait],[closing+form,narrow]]),[one]);
  assert.deepEqual(made([[main,portrait],[closing+para('附件一览')+para(''),narrow]]),[one]);
  // 正文分两栏、落款不分栏的，照来样分两种排，中间不换页。
  assert.deepEqual(made([[main,portrait+columns],[closing,narrow]]),['11906,2,','11906,1,continuous']);
  // 落款就在正文那一节，后面是保留的横放的附件，照来样分开。
  assert.deepEqual(made([[main+closing,portrait],[para('附件一览'),landscape]]),[one,'16838,1,']);
  // 自己单独成一节的版记并进正文那一节，不另占一页。
  assert.deepEqual(made([[main+closing,portrait],[para('示例市教育局办公室　　　2026年10月7日印发'),narrow]]),[one]);
});
test('日期那一行前面还有别的栏目，或者带着左缩进居中的，落款对着日期本身',()=>{
  const wide = text => [...text].reduce((n,c) => n+(c.codePointAt(0) > 255 ? 1 : 0.5),0), pair = '示例市教育局'+' '.repeat(13)+'示例财政局', width = (11906-2880)/320;
  const spot = (date,props) => { const {body} = write(parseDocx(sample(head+para(pair)+para(date,props)))), p = paragraphOf(body,fields.signer), day = body.find(n => textOf(n).includes(fields.date)); return [spotOf(p).mid,textOf(day),spotOf(day).mid]; };
  // 「联系电话：」后面空出一大段才是日期，中点只看日期。
  const [name,text] = spot('联系电话：'+' '.repeat(18)+'2026年10月7日',{}), at = text.indexOf(fields.date);
  assert.ok(Math.abs(name-(wide(text.slice(0,at))+wide(fields.date)/2)) <= 1,[name,text].join());
  // 居中的一行，左缩进和行首的空格都会把字往右推。
  const [other,,day] = spot(' '.repeat(14)+'2026年10月7日',{jc:'center',ind:'w:left="2100"'}), left = 2100/320;
  assert.ok(Math.abs(other-day) <= 0.1 && Math.abs(day-(left+(width-left)/2+14*0.5/2)) <= 1,[other,day].join());
});
test('空白的落款、日期控件挨着旧附件时，不当成空段落删掉，模板照样能存',()=>{
  const control = (name,inner = para('')) => '<w:sdt><w:sdtPr><w:alias w:val="'+name+'"/><w:tag w:val="'+name+'"/></w:sdtPr><w:sdtContent>'+inner+'</w:sdtContent></w:sdt>', old = para('附件')+para('旧附件内容若干，应当清除。');
  const turns = ['<w:p><w:r><w:br w:type="page"/></w:r></w:p>',sectionEnd(portrait),'<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>',para('').repeat(3),''];
  for (const turn of turns) for (const tail of [control('落款')+control('日期')+old,control('落款')+old+control('日期'),control('落款',para('  '))+control('日期')+turn+old,old+turn+control('落款')+control('日期')]) {
    const {texts} = write(settled(parseDocx(sample(para('{{标题}}')+para('{{正文}}')+turn+tail))));
    for (const text of [fields.signer,fields.date]) assert.ok(texts.includes(text),turn+tail);
    assert.ok(!texts.some(t => /旧附件/.test(t)));
  }
});
test('抄报、抄送、分送、报送各用自己的抬头，只写了抬头的不算填过',()=>{
  const product = (name,value,before = '') => {
    const parsed = settled(parseDocx(sample(para('{{标题}}')+para('{{正文}}')+para(before+'{{'+name+'}}')))), compiled = compileTemplate(parsed), {key} = compiled.manifest.fields.find(f => f.label.includes(name));
    if (missingFields(compiled.manifest,{...fields,[key]:value},'新正文。').some(f => f.key === key)) return {missing:true};
    const docx = renderDocument({...compiled,fields:{...fields,[key]:value},bodyMarkdown:'新正文。'}).docx;
    return {missing:false,last:all(parseXml(readZip(docx).get(MAIN)),'w:p').map(textOf).at(-1)};
  };
  for (const name of ['抄报','抄送','分送','报送']) {
    assert.deepEqual(product(name,'市政府'),{missing:false,last:name+'：市政府。'});
    assert.equal(product(name,name+'：市政府。').last,name+'：市政府。');
    assert.equal(product(name,'市政府',name+'：').last,name+'：市政府');
    for (const empty of [name+'：',name+'：。',name+':',' 。']) assert.ok(product(name,empty).missing,name+empty);
  }
  // 抬头写错的，以模板的栏目为准。抄送栏里本人写的「抄报：」照留。
  assert.equal(product('抄报','抄送：市政府。').last,'抄报：市政府。');
  assert.equal(product('抄送','抄报：市政府。').last,'抄报：市政府。');
  // 「报送单位」是填表的单位，不是抬头。
  assert.equal(product('报送单位','市教育局').last,'市教育局');
});
// 自造的极端文件：几千处分节、几千层继承的样式、一字一块的标题、几千行的字段。真实文件离得很远，但不能让整个软件停住。
test('分节、样式继承、碎文字块和多行字段特别多时也不卡',()=>{
  const quick = (name,run) => { const start = cpu(), value = run(), took = cpu()-start; assert.ok(took < 3000,name+' 用了 '+Math.round(took)+' 毫秒'); return value; };
  const pieces = n => Array.from({length:n},(_,i) => run('关于开展检查的通知'[i%9])).join(''), control = (name,inner) => '<w:sdt><w:sdtPr><w:tag w:val="'+name+'"/></w:sdtPr><w:sdtContent>'+inner+'</w:sdtContent></w:sdt>';
  const parts = n => parseDocx(sample(para('{{标题}}')+Array.from({length:n},() => '<w:p><w:pPr><w:sectPr>'+portrait+'</w:sectPr></w:pPr>'+run('{{正文}}')+'</w:p>').join('')+para('{{落款}}')+para('{{日期}}')));
  const many = parts(900), huge = parts(1100);
  assert.equal(quick('分节',() => write(many)).sections.length,1);
  assert.throws(() => compileTemplate(huge),{code:'LIMIT',message:/1101 处分节，超过上限 1000 处/});
  const styles = '<w:styles '+ns+'>'+Array.from({length:2500},(_,i) => '<w:style w:type="paragraph" w:styleId="S'+i+'"><w:name w:val="S'+i+'"/>'+(i ? '<w:basedOn w:val="S'+(i-1)+'"/>' : '')+'<w:rPr><w:sz w:val="32"/></w:rPr></w:style>').join('')+'</w:styles>';
  quick('样式继承',() => write(parseDocx(sample(control('标题','<w:p><w:pPr><w:pStyle w:val="S2499"/></w:pPr>'+pieces(4500)+'</w:p>')+para('{{正文}}'),portrait,{'word/styles.xml':styles}))));
  const broken = compileTemplate(parseDocx(sample(control('标题','<w:p>'+pieces(9000)+'</w:p>')+para('{{正文}}'))));
  // 空出来的文字块不留在模板里。
  assert.ok(readZip(broken.cleanDocx).get(MAIN).toString().match(/<w:r>/g).length < 5);
  const noted = compileTemplate(parseDocx(sample(para('{{标题}}')+para('{{正文}}')+para('{{说明}}')+para('{{说明}}')))), {key} = noted.manifest.fields.find(f => f.label === '说明');
  const make = lines => renderDocument({...noted,fields:{...fields,[key]:Array(lines).fill('甲').join('\n')},bodyMarkdown:'新正文。'});
  quick('五百行',() => make(500));
  assert.throws(() => make(501),{code:'BAD_VALUE',message:/「说明」有 501 行，超过上限 500 行/});
  // 以前保存的模板里还带着几千个空文字块。
  const files = readZip(noted.cleanDocx), old = files.get(MAIN).toString().replace(/(<w:r>(?:(?!<\/w:r>).)*⟦GWT:field_\w+⟧<\/w:t><\/w:r>)/,'$1'+'<w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t></w:t></w:r>'.repeat(4000));
  files.set(MAIN,Buffer.from(old));
  const cleanDocx = writeZip(files), big = quick('旧模板',() => renderDocument({...noted,cleanDocx,cleanHash:sha256(cleanDocx),fields:{...fields,[key]:Array(100).fill('甲').join('\n')},bodyMarkdown:'新正文。'}));
  assert.ok(readZip(big.docx).get(MAIN).length < 200000);
});
test('样式继承只看起作用的几层，先后不变：近的盖住远的，近处没写的才往上找',()=>{
  const style = (id,on,ppr,rpr) => '<w:style w:type="paragraph" w:styleId="'+id+'"><w:name w:val="'+id+'"/>'+(on ? '<w:basedOn w:val="'+on+'"/>' : '')+'<w:pPr>'+ppr+'</w:pPr><w:rPr>'+rpr+'</w:rPr></w:style>';
  const doc = parseXml('<w:styles '+ns+'>'+style('D','C','<w:ind w:firstLine="640"/>','')+style('C','B','<w:ind w:left="200"/>','<w:sz w:val="32"/>')+style('B','A','<w:ind w:left="900" w:firstLine="1"/>','<w:sz w:val="44"/><w:b/>')+
    style('A','D','<w:jc w:val="center"/><w:pBdr><w:bottom w:val="single"/></w:pBdr>','<w:b w:val="0"/><w:rFonts w:eastAsia="仿宋"/>')+'</w:styles>');
  const {paragraph} = createFormatter(doc), look = id => { const {size,bold,font,left,first,align} = paragraph(child(parseXml('<w:document '+ns+'><w:p><w:pPr><w:pStyle w:val="'+id+'"/></w:pPr>'+run('字')+'</w:p></w:document>'),'w:document').children[0]); return [size,bold,font,left,first,align]; };
  assert.deepEqual(look('D'),[16,true,'仿宋',200,640,'center']);
  assert.deepEqual(look('B'),[22,true,'仿宋',900,1,'center']);
  // 边框写在最上层，几层继承下来都算有线；绕成一圈的也不会停不下来。
  const blank = blankTest(doc), p = id => el('w:p',{},[el('w:pPr',{},[el('w:pStyle',{'w:val':id})])]);
  assert.deepEqual(['A','B','C','D','E'].map(id => blank(p(id))),[false,false,false,false,true]);
});
test('双方各写各的日期，第二处也按落款日期排，不会被挪去对齐第一处',()=>{
  // 单位和日期居中对齐：日期右边空四个字，单位右边空三个字。
  const day = {jc:'right',ind:'w:right="1280"'}, unit = {jc:'right',ind:'w:right="1440"'}, far = {jc:'right',ind:'w:right="800"'}, other = {jc:'right',ind:'w:right="640"'};
  const parsed = settled(parseDocx(sample(head+para('示例市教育局',unit)+para('2026年10月7日',day)+para('示例市公安局',far)+para('2026年10月9日',other))));
  const slotOf = text => parsed.blocks.find(b => b.text === text).slots[0], second = slotOf('2026年10月9日');
  assert.match(second.label,/^成文日期/);
  assert.notEqual(second.key,'date');
  const {body} = write(parsed,{[slotOf('示例市公安局').key]:'云溪区公安局',[second.key]:'2027年1月8日'}), of = text => propsOf(paragraphOf(body,text));
  // 右边留的空照来样，不跟着第一处改。
  assert.ok(Math.abs(spotOf(paragraphOf(body,'2027年1月8日')).right-26.2) <= 0.8);
  // 第二家单位跟着它的日期走，不会单独留在上一页。
  assert.ok(child(of('云溪区公安局'),'w:keepNext'));
  // 第一处是几家并排落款、只填了一家时，要挪到日期上方。另一方的日期不跟着挪。
  const joint = parseDocx(sample(head+para('示例市教育局      示例市公安局')+para('2026年10月7日',{ind:'w:firstLine="5400"'})+para('示例市法院')+para('2026年10月9日',{ind:'w:firstLine="960"'})));
  const field = (text,key,label) => Object.assign(joint.blocks.find(b => b.text === text),{disposition:'FIELD',role:/日/.test(text) ? 'date' : 'signer',slots:[{key,label,start:0,end:text.length,kind:'single',required:false,policy:'user_only'}]});
  field('示例市教育局      示例市公安局','signer','落款机关'); field('2026年10月7日','date','成文日期'); field('示例市法院','field_2','落款机关2'); field('2026年10月9日','field_3','成文日期（乙方）');
  const moved = write(settled(joint),{field_2:'云溪区法院',field_3:'2027年1月8日'}).body, left = text => spotOf(paragraphOf(moved,text)).left;
  assert.ok(left('云溪区应急管理局') > 14);
  assert.ok(Math.abs(left('2027年1月8日')-3) <= 1,String(left('2027年1月8日')));
});
test('字段旁边有几千个空格时，留空生成不会卡住',()=>{
  const wide = ' '.repeat(2500), parsed = settled(parseDocx(sample(head+closing+para('旧的抄送'+wide+'（')))), b = parsed.blocks.find(x => x.text.startsWith('旧的抄送'));
  Object.assign(b,{disposition:'FIELD',role:'cc',slots:[{key:'cc',label:'抄送机关',start:0,end:4,kind:'single',required:false,policy:'user_only'}]});
  const began = cpu();
  write(parsed);
  assert.ok(cpu()-began < 1500);
});
test('抬头中间带空格、写着「机关」的，不重复抬头，留空时整行去掉，只写抬头的不算填过',()=>{
  const compiled = text => compileTemplate(settled(parseDocx(sample(para('{{标题}}')+para('{{正文}}')+para('示例局',right)+para('2026年5月1日',right)+para(text)))));
  const last = (text,value) => { const c = compiled(text), slot = c.manifest.fields.at(-1); return all(parseXml(readZip(renderDocument({...c,fields:{...fields,[slot.key]:value},bodyMarkdown:'新正文。'}).docx).get(MAIN)),'w:p').map(textOf).filter(Boolean).at(-1); };
  for (const value of ['抄报：新单位。','新单位','抄 报 ：新单位','抄报机关：新单位。']) assert.equal(last('抄 报：旧处室。',value),'抄 报：新单位。',value);
  assert.equal(last('抄 报：旧处室。',''),fields.date);
  const slot = label => ({fields:[{key:'f1',label,required:true,policy:'model',kind:'single'}],flow:false});
  for (const label of ['报送机关','抄送机关','抄 报 机 关','分送']) for (const value of [label+'：',label+'：。',label.replace('机关','')+' ：']) assert.equal(missingFields(slot(label),{f1:value},'').length,1,label+value);
  assert.equal(missingFields(slot('报送机关'),{f1:'报送机关：市政府'},'').length,0);
});
test('同一段里重复很多标记、后面跟一长串空格，生成时不卡；很深的样式继承、碎页眉配很多分节也不卡',()=>{
  const quick = (name,limit,run) => { const start = cpu(), value = run(), took = cpu()-start; assert.ok(took < limit,name+' 用了 '+Math.round(took)+' 毫秒'); return value; };
  const marks = compileTemplate(settled(parseDocx(sample(para('{{标题}}')+para('{{正文}}')+'<w:p>'+run('{{说明}}').repeat(120)+'<w:r><w:t xml:space="preserve">'+' '.repeat(120000)+'</w:t></w:r></w:p>')))), slot = marks.manifest.fields.at(-1);
  quick('重复标记',1500,() => renderDocument({...marks,fields:{...fields,[slot.key]:'甲'},bodyMarkdown:'新正文。'}));
  const deep = Array.from({length:3000},(_,i) => '<w:style w:type="paragraph" w:styleId="S'+i+'"><w:name w:val="S'+i+'"/>'+(i ? '<w:basedOn w:val="S'+(i-1)+'"/>' : '')+'<w:rPr><w:sz w:val="32"/></w:rPr></w:style>').join('');
  const formatter = createFormatter(parseXml('<w:styles '+ns+'>'+deep+'</w:styles>')), at = i => el('w:p',{},[el('w:pPr',{},[el('w:pStyle',{'w:val':'S'+i})]),el('w:r',{},[el('w:t',{},[{name:'#text',value:'字'}])])]);
  quick('每层都用',1000,() => { for (let i = 0; i < 3000; i++) formatter.paragraph(at(i)); });
  // 八百多处分节共用一个页眉，页眉里的文字一字一块。
  const zip = readZip(sample(para('{{标题}}')+('<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="hd"/>'+portrait+'</w:sectPr></w:pPr>'+run('{{正文}}')+'</w:p>').repeat(850)+para('{{落款}}')+para('{{日期}}'),portrait,{'word/header1.xml':'<w:hdr '+ns+'><w:sdt><w:sdtPr><w:tag w:val="登记机关"/></w:sdtPr><w:sdtContent><w:p>'+run('字').repeat(9000)+'</w:p></w:sdtContent></w:sdt></w:hdr>'}));
  const parsed = settled(parseDocx(writeZip(zip)));
  quick('碎页眉',1500,() => compileTemplate(parsed));
});
