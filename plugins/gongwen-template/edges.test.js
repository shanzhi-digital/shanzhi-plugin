// 版头、版记和页眉页脚里每份都一样的文字要留下，写给这一份的内容要能单独填。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {readZip} from './lib/zip.js';
import {imageNotes,openDoubts} from './lib/review.js';
const para=(t,align='left',size=16,{red=false,extra='',body=''}={})=>'<w:p><w:pPr>'+extra+'<w:jc w:val="'+align+'"/></w:pPr>'+body+'<w:r><w:rPr>'+(red?'<w:color w:val="FF0000"/>':'')+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), right=t=>para(t,'right'), blank='<w:p/>', table=(...cells)=>'<w:tbl><w:tr>'+cells.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr></w:tbl>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
const usual=[title('关于开展示例工作的通知'),blank,para('各示例单位：'),para(long),para(long)], closing=[blank,right('示例市教育局'),right('2026年11月8日')];
const edge=(tag,...rows)=>'<w:'+tag+' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+rows.join('')+'</w:'+tag+'>';
const link=(id,type)=>'<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type+'" Target="'+type+'1.xml"/>';
const framed=(head,foot,rows=[...usual,...closing])=>parseDocx(fixture(rows.join(''),{'word/header1.xml':edge('hdr',para(head,'center')),'word/footer1.xml':edge('ftr',para(foot,'center'))},link('h1','header')+link('f1','footer')));
const parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const find=(q,t)=>q.blocks.find(b=>b.text.includes(t)), at=(q,part)=>q.blocks.find(b=>b.part.includes(part)&&b.text.trim());

test('the issuing body in the page header and footer stays, this issue\'s own words do not',()=>{
  for(const [head,foot] of [['示例市教育局','示例市教育局发布'],['示例市人民政府规章','X示例市人民政府发布　'],['示例市人民政府行政规范性文件','示例市人民政府办公室发布']]) {
    const q=framed(head,foot);
    assert.deepEqual([at(q,'header1').disposition,at(q,'footer1').disposition],['KEEP','KEEP'],head);
    assert.ok(readZip(compileTemplate(q).cleanDocx).get('word/header1.xml').toString().includes(head));
  }
  assert.equal(at(framed('询问通知书','示例'),'header1').disposition,'KEEP');
  // 期号、日期和这一份的题目每次都不一样，交给用户决定。
  for(const head of ['2026年第7期刊登','关于开展示例工作的通知','2026全球示例教育创新国际会议','王小明']) assert.equal(at(framed(head,'第1页'),'header1').disposition,'REVIEW',head);
});
test('a header naming the kind of document after the place stays as well',()=>{
  // 「常」「江」也是姓氏，后面跟着省市县区名的说的是地方。
  for(const head of ['常州市行政规范性文件','示例县规范性文件','江北新区行政规范性文件','示例省人民政府规章','示例自治州规章']){
    const q=framed(head,'第1页'); assert.equal(at(q,'header1').disposition,'KEEP',head);
    assert.ok(readZip(compileTemplate(q).cleanDocx).get('word/header1.xml').toString().includes(head));
  }
  // 写着这一份的名称、期号、年份的，旁边还写着别的的，照旧交给用户。
  for(const head of ['关于示例市行政规范性文件','示例市行政规范性文件管理办法','示例市行政规范性文件第5期','2026年示例市规范性文件','示例市行政规范性文件　　王小明','王小明规范性文件']) assert.equal(at(framed(head,'第1页'),'header1').disposition,'REVIEW',head);
});
test('a masthead printed in black still is one',()=>{
  const file=parse(title('示例市人力资源和社会保障局文件',36),para('示人社发〔2026〕37号','center'),usual,closing);
  assert.deepEqual([find(file,'保障局文件').disposition,find(file,'保障局文件').role],['KEEP','red_head']);
  assert.deepEqual(openDoubts(file),[]);
  const minutes=parse(para('示例大学校长办公会纪要','center',26,{red:true}),para('第18期','center'),title('示例大学2026年第18次校长办公会纪要'),blank,para(long),para(long));
  assert.deepEqual([find(minutes,'校长办公会纪要').disposition,find(minutes,'第18次').slots[0]?.key],['KEEP','title']);
  // 下面没有期号的，还是要看它是不是标题。
  assert.equal(parse(title('示例大学校长办公会纪要'),blank,para(long),para(long)).blocks[0].slots[0]?.key,'title');
});
test('a print line with an empty date is still filled in each time',()=>{
  for(const t of ['示例市第一医院院长办公室【待补：印发日期】印发','示例市教育局办公室　XXXX年X月X日印发']) {
    const q=parse(usual,closing,table(t)); assert.equal(find(q,'印发').slots[0]?.key,'print_info',t);
  }
});
test('spaces inside the copy label do not hide it from the imprint',()=>{
  const q=parse(usual,closing,para('附件'),title('示例工作任务清单'),para(long),para('抄  报：示例市自然资源局。'),para('抄  送：区委办，区人大办，区政协办。'),para('示例市教育局办公室　　2026年3月27日印发'));
  for(const t of ['抄  报','抄  送','印发']) { assert.equal(find(q,t).disposition,'FIELD',t); assert.notEqual(find(q,t).old,'appendix',t); }
  assert.ok(find(q,'抄  报').slots[0].start>find(q,'抄  报').text.indexOf('：'));
});
test('only a joint closing can be filled with several lines',()=>{
  const kinds=(...rows)=>parse(usual,rows).blocks.filter(b=>b.role==='signer').flatMap(b=>b.slots.map(s=>s.kind)), day=right('2026年11月8日');
  assert.deepEqual(kinds(closing),['single']);
  assert.deepEqual(kinds(blank,right('示例市教育局'),right('示例市民政局'),day),['multi','multi']);
  assert.deepEqual(kinds(blank,para('示例市教育局　　　　示例市民政局'),day),['multi']);
});
test('the place for a seal stays, a note telling where to stamp does not, neither is a field',()=>{
  const at=t=>find(parse(usual,blank,right('示例市教育局'),right(t),right('2026年11月8日')),t);
  assert.deepEqual(at('（公章）').disposition,'KEEP'); assert.deepEqual(at('〔此处加盖红色印章〕').disposition,'REMOVE');
  assert.equal(at('（此件公开发布）').disposition,'FIELD');
  // 写着具体单位的不能原样留下。
  assert.notEqual(at('（示例市教育局章）').disposition,'KEEP');
});
test('a print line inside a text box is filled in each time',()=>{
  const box=t=>'<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>'+table(t)+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
  const q=parse(usual,closing,box('示例市教育局办公室　2026年11月8日印发'));
  assert.deepEqual(find(q,'印发').slots.map(s=>s.key),['print_info']);
});
test('a flat picture in the masthead is pointed out as a rule',()=>{
  const drawing=(cx,cy)=>'<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="'+cx+'" cy="'+cy+'"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
  const withImage=(cx,cy,rows)=>parseDocx(fixture(rows('<w:p>'+drawing(cx,cy)+'</w:p>').join(''),{'word/media/a.png':png},'<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/>'));
  const head=line=>[para('示例市教育局文件','center',36,{red:true}),para('示教发〔2026〕3号','center'),line,...usual,...closing];
  assert.match(imageNotes(withImage(5600000,25400,head)).img1,/横线/);
  assert.deepEqual(imageNotes(withImage(1400000,1400000,head)),{});
  assert.deepEqual(imageNotes(withImage(5600000,25400,line=>[...usual,line,...closing])),{});
});
test('a live page number may have a comma in the middle',()=>{
  const shown=t=>'<w:r><w:t xml:space="preserve">'+t+'</w:t></w:r>', field=(code,n)=>'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> '+code+' </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'+shown(n)+'<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const foot=inner=>parseDocx(fixture([...usual,...closing].join(''),{'word/footer1.xml':edge('ftr','<w:p>'+inner+'</w:p>')},link('f1','footer')));
  for(const mark of ['，',',','、','']){
    const q=foot(shown('第')+field('PAGE','10')+shown('页'+mark+'共')+field('NUMPAGES','10')+shown('页')), b=at(q,'footer1');
    assert.deepEqual([b.disposition,b.role],['KEEP','page'],mark);
    const out=readZip(compileTemplate(q).cleanDocx).get('word/footer1.xml').toString(); assert.match(out,/ PAGE /); assert.match(out,/ NUMPAGES /); assert.ok(out.includes('页'+mark+'共'));
  }
  // 旁边另写着字的不是页码；写死的数字换不成会变的，不能每一页都印着「第10页」。
  assert.equal(at(foot(shown('第')+field('PAGE','10')+shown('页，王小明')),'footer1').disposition,'REVIEW');
  assert.equal(at(foot(shown('第10页，共10页')),'footer1').disposition,'REVIEW');
});
