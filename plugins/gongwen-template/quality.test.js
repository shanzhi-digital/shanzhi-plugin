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
