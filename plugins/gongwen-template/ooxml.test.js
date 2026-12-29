import test from 'node:test';
import {writeFile,symlink} from 'node:fs/promises';
import {harness} from './test-support.js';
import assert from 'node:assert/strict';
import {sha256} from './lib/common.js';
import {readBindings,readStyles} from './lib/handed.js';
import {cpu,trackA,trackB,trackC,fixture,ns,run,hiddenSample,agree} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate,auditPackage} from './lib/ooxml-compiler.js';
import {overview} from './lib/review.js';
import {renderDocument,previewDocument,sampleValueForSlot} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';
// 用例把文字格式写在段落属性里，这里移到文字上。Word 不会把段落标记的格式用到文字。
const p = (t,props='') => {
  const fmt = /<w:rPr>.*?<\/w:rPr>/.exec(props)?.[0] || '';
  return '<w:p>'+props.replace(fmt,'')+run(t,fmt)+'</w:p>';
};
const xml = (buf,name=MAIN) => readZip(buf).get(name).toString();
const data = buf => [...readZip(buf).values()].map(b=>b.toString()).join('');
const bodyMarkdown='# 一、部署\n## （一）责任\n按时办结。';
const fields={title:'新通知',date:'2026年1月1日',doc_no:'新办〔2026〕1号',signer:'新办公室',addressee:'各单位：'};

test('A split tag, SDT, local preview, deterministic clean master, literal values and styles',()=>{
  const parsed = parseDocx(trackA());
  const c = compileTemplate(parsed);
  assert.deepEqual(c.cleanDocx,compileTemplate(parsed).cleanDocx);
  assert.match(xml(c.cleanDocx),/主题：⟦GWT:title⟧/);
  assert.doesNotMatch(data(c.cleanDocx),/2020|w:sdt/);
  assert.match(xml(previewDocument(c)),/① 关于开展重点工作专项督查的通知.*② 2026年5月18日.*【正文示例】/);
  const {docx,audit} = renderDocument({...c,fields:{...fields,title:'A&B <测试> $1'},bodyMarkdown});
  assert.match(xml(docx),/w:bookmarkStart.*w:b\/>.*A&amp;B &lt;测试&gt; \$1.*w:bookmarkEnd/);
  assert.equal(audit.visualPagination,'pending_preview');
  assert.doesNotMatch(data(docx),/⟦GWT:|\{\{|一、一、|（一）（一）/);
});
test('B strips revisions, metadata, seal, print table and both text box branches',()=>{
  const parsed = parseDocx(trackB());
  assert.equal(parsed.images.length,2);
  assert.ok(parsed.images.every(i=>!i.keep && i.thumbnail));
  assert.ok(![...readZip(compileTemplate(parsed).cleanDocx).keys()].some(k=>k.includes('media')));
  parsed.images.find(i=>i.placement==='header').keep=true;
  const c = compileTemplate(parsed), zip = readZip(c.cleanDocx);
  // 图片换成没有含义的文件名，公章没有勾选，不带走。
  assert.deepEqual([...zip.keys()].filter(k=>k.includes('media')),['word/media/image1.png']);
  assert.ok(!zip.has('word/comments.xml') && !zip.has('docProps/core.xml'));
  assert.match(xml(c.cleanDocx),/某市人民政府文件.*FF0000.*w:pgMar w:top="2222"/);
  assert.equal(c.manifest.fields.length,6);
  assert.equal(JSON.parse(c.prototypes).h1.numbering,'manual');
  assert.doesNotMatch(c.prototypes,/bookmark|sectPr|drawing|历史/);
  const {docx}=renderDocument({...c,fields,bodyMarkdown});
  for (const bytes of [c.cleanDocx,docx]) {
    assert.doesNotMatch(data(bytes),/2023|旧|历史|13800001111|w:comment|w:ins|w:del|w:vanish|seal/);
    for (const [name,buf] of readZip(bytes)) if (!name.endsWith('.png')) parseXml(buf);
  }
  assert.equal(xml(docx,'word/header1.xml').match(/新通知/g).length,2);
  assert.match(xml(docx),/GwtStyle1.*一、部署.*（一）责任.*按时办结/);
  for(const value of Object.values(fields)) assert.ok(xml(docx).includes(value));
});
test('C protected cells stay blank and form content wraps',()=>{
  const parsed = parseDocx(trackC());
  assert.equal(parsed.blocks.filter(b=>b.readOnly).length,2);
  const c=compileTemplate(parsed);
  const {docx}=renderDocument({...c,fields:{[c.manifest.fields[0].key]:'王二\n李三'}});
  assert.match(xml(docx),/王二.*w:br.*李三/);
  assert.equal(textOf(parseXml(xml(docx))),'姓名王二李三审核意见领导签字');
  parsed.blocks.find(b=>b.readOnly).disposition='KEEP';
  assert.throws(()=>compileTemplate(parsed),{code:'READ_ONLY'});
});
test('automatic numbering uses prototype without manual prefix',()=>{
  const parsed = parseDocx(fixture(p('关于巡查的通知')+p('各部门：')+p('一、检查','<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>')+p('原工作。'),{'word/numbering.xml':'<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="%1、"/></w:lvl></w:abstractNum><w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num></w:numbering>'},'<Relationship Id="num" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'));
  const c=compileTemplate(parsed);
  assert.equal(JSON.parse(c.prototypes).h1.numbering,'auto');
  const {docx}=renderDocument({...c,fields,bodyMarkdown:'# 一、动员\n新内容'});
  assert.match(xml(docx),/w:numPr.*>动员</);
  assert.doesNotMatch(xml(docx),/一、/);
});
test('unknown blocks require explicit action and historical fingerprint audit blocks unsafe KEEP',()=>{
  const parsed = parseDocx(fixture(p('联系人 13800001111')+p('{{标题}}')));
  assert.throws(()=>compileTemplate(parsed),{code:'REVIEW'});
  parsed.blocks[0].disposition='KEEP';
  assert.throws(()=>compileTemplate(parsed),{code:'RESIDUE'});
});
test('unsupported structures rejected, embedded objects and data binding warned and stripped',()=>{
  for(const part of ['_xmlsignatures/sig1.xml','word/vbaProject.bin','EncryptedPackage']) assert.throws(()=>parseDocx(fixture(p('{{标题}}'),{[part]:'x'})),{code:'UNSUPPORTED'});
  const parsed = parseDocx(fixture('<w:sdt><w:sdtPr><w:dataBinding/></w:sdtPr><w:sdtContent>'+p('{{标题}}')+'</w:sdtContent></w:sdt>',{'word/embeddings/ole.bin':'secret'}));
  assert.ok(parsed.warnings.length>=2);
  assert.doesNotMatch(data(compileTemplate(parsed).cleanDocx),/secret|dataBinding/);
});
test('package audit rejects revisions, unresolved tags, missing slots, wrong hash and bindings',()=>{
  const c=compileTemplate(parseDocx(trackA()));
  const args={...c,fields,bodyMarkdown};
  for (const override of [{fields:{}},{cleanHash:'abc'},{bindings:{anchors:[]}},{fields:{...fields,title:'{{遗留}}'}}]) assert.throws(()=>renderDocument({...args,...override}));
  const files=readZip(renderDocument(args).docx);
  files.set('word/footer1.xml','<w:ftr '+ns+'><w:ins/></w:ftr>');
  assert.throws(()=>auditPackage(writeZip(files)),{code:'INTEGRITY'});
});
test('hidden character styles inherited through basedOn are removed',()=>{
  const styles='<w:styles '+ns+'><w:style w:styleId="Private"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:styleId="Nested"><w:basedOn w:val="Private"/></w:style></w:styles>';
  const doc=fixture('<w:p><w:r><w:rPr><w:rStyle w:val="Nested"/></w:rPr><w:t>不允许上传</w:t></w:r><w:r><w:t>{{标题}}</w:t></w:r></w:p>',{'word/styles.xml':styles});
  const c=compileTemplate(parseDocx(doc));
  assert.doesNotMatch(data(c.cleanDocx),/不允许上传|vanish/);
});
test('combined approval cells and spaced column labels leave no historic decisions',()=>{
  const parsed=parseDocx(fixture(p('{{标题}}')+'<w:tbl><w:tr><w:tc>'+p('审核意见：')+p('历史决定')+'</w:tc></w:tr><w:tr><w:tc>'+p('领导 签字')+'</w:tc><w:tc>'+p('历史签名')+'</w:tc></w:tr></w:tbl>'));
  const doc=compileTemplate(parsed);
  assert.doesNotMatch(xml(doc.cleanDocx),/历史/);
  assert.match(xml(doc.cleanDocx),/审核意见.*领导 签字/);
});
test('multiple tags retain intervening text and footer page fields',()=>{
  const parsed=parseDocx(fixture(p('项目{{事项}} · {{部门}}'),{'word/footer1.xml':'<w:ftr '+ns+'><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>'},'<Relationship Id="ft" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'));
  parsed.blocks.find(b=>b.part.includes('footer')).disposition='KEEP';
  const c=compileTemplate(parsed);
  const {docx}=renderDocument({...c,fields:Object.fromEntries(c.manifest.fields.map(s=>[s.key,s.label]))});
  assert.match(xml(docx),/项目事项 · 部门/);
  assert.match(xml(docx,'word/footer1.xml'),/begin.*<w:instrText[^>]*> PAGE <.*separate.*<w:t[^>]*>1<.*end/s);
});

test('fields without a stored result vanish together with their operands',()=>{
  for(const instr of ['  TOC \\o 1-3','pageref 书签','date \\@ yyyy','SAVEDATE','INCLUDETEXT C:\\private\\个人资料.docx','AcmeCorp\\Contracts\\employee.docx',
    'InternalOnly hidden','PAGE \\@ 私有格式','https://private.invalid/正文','/Users/private/路径','旧内容','']){
    for(const field of ['<w:fldSimple w:instr="'+instr+'"/>','<w:r><w:instrText>'+instr+'</w:instrText></w:r>']){
      const parsed=parseDocx(fixture(p('{{标题}}')+'<w:p>'+run('见')+field+run('附件')+'</w:p>'));
      assert.equal(parsed.blocks[1].text,'见附件',instr);
      parsed.blocks[1].disposition='KEEP';
      assert.doesNotMatch(data(compileTemplate(parsed).cleanDocx),/TOC|书签|yyyy|DATE|private|Acme|Internal|私有|路径|旧内容/,instr);
    }
  }
});

test('hyperlink fields keep only the visible words and drop addresses in every branch',()=>{
  const mark=type=>'<w:r><w:fldChar w:fldCharType="'+type+'"/></w:r>';
  const instr=t=>'<w:r><w:instrText xml:space="preserve">'+t+'</w:instrText></w:r>';
  const url='https://internal.invalid/旧系统?user=王五';
  const complex=(...parts)=>'<w:p>'+run('{{标题}}见')+mark('begin')+parts.map(instr).join('')+mark('separate')+run('办事指南')+mark('end')+run('。')+'</w:p>';
  const simple='<w:p>'+run('{{标题}}见')+'<w:fldSimple w:instr=" HYPERLINK &quot;'+url+'&quot; ">'+run('办事指南')+'</w:fldSimple>'+run('。')+'</w:p>';
  const shape='<w:p><w:r><w:pict><v:shape id="s" href="'+url+'" o:gfxdata="5pen" xmlns:o="urn:schemas-microsoft-com:office:office"/></w:pict></w:r></w:p>';
  for(const body of [complex(' HYPERLINK "'+url+'" '),complex(' HYPER','LINK \\l "书签王五" '),simple]){
    const parsed=parseDocx(fixture(body+shape));
    assert.equal(parsed.blocks[0].text,'{{标题}}见办事指南。');
    const out=data(compileTemplate(agree(parsed)).cleanDocx);
    assert.match(out,/办事指南/);
    assert.doesNotMatch(out,/internal|王五|HYPERLINK|fldChar|instrText|fldSimple|gfxdata|href/);
  }
  for(const nested of [complex(' HYPERLINK "x" ').replace(run('办事指南'),mark('begin')+instr(' TOC ')+mark('separate')+run('1')+mark('end')),
    '<w:p>'+run('{{标题}}')+instr(' HYPERLINK "x" ')+'</w:p>',complex(' HYPERLINKED "x" ')]) assert.doesNotMatch(data(compileTemplate(agree(parseDocx(fixture(nested)))).cleanDocx),/HYPERLINK|TOC|fldChar|instrText/);
});
test('machine-written control labels never become fields, while readable names keep their policy',()=>{
  const control=(tag,alias,text)=>'<w:sdt><w:sdtPr>'+(alias?'<w:alias w:val="'+alias+'"/>':'')+(tag?'<w:tag w:val="'+tag+'"/>':'')+'</w:sdtPr><w:sdtContent>'+p(text)+'</w:sdtContent></w:sdt>';
  const slots=(...args)=>parseDocx(fixture(control(...args)+p('{{标题}}'))).blocks[0].slots.map(s=>[s.key,s.policy]);
  assert.deepEqual(slots('xs:block:1f','xs:BODY|body-1','旧段落'),[]);
  assert.deepEqual(slots('xs:slot:1f','成文日期','2025年6月1日'),[['date','user_only']]);
  assert.deepEqual(slots('ctl_1','成文日期','2025年6月1日'),[['date','user_only']]);
  assert.deepEqual(slots('事项','xs:SLOT|1','旧事项').map(s=>s[1]),['model']);
  // 名称尾部的冒号、写在名称里的姓名和号码都不进入字段名。
  const labels=(...args)=>parseDocx(fixture(control(...args)+p('{{标题}}'))).blocks[0].slots.map(s=>s.label);
  assert.deepEqual(slots('ctl_1','成文日期：','2025年6月1日'),[['date','user_only']]);
  assert.deepEqual(labels('xs:slot:1','经办人：张三',''),['经办人']);
  assert.deepEqual(labels('xs:slot:1','１３８００００１１１１',''),[]);
  assert.deepEqual(parseDocx(fixture(p('{{SIGNER}}')+p('{{Date}}'))).blocks.map(b=>b.slots[0].key),['signer','date']);
  // 导出时还没拟标题：控件标明了位置，仍能认出标题、主送和正文。
  const place=text=>parseDocx(fixture(control('xs:slot:1','xs:TITLE|title-1',text)+p('各单位：')+p('第一段。')+p('第二段。')));
  const parsed=place('');
  assert.deepEqual(parsed.blocks.map(b=>[b.disposition,b.slots[0]?.key]),[['FIELD','title'],['FIELD','addressee'],['FLOW',undefined],['FLOW',undefined]]);
  const {docx}=renderDocument({...compileTemplate(parsed),fields:{title:'新标题',addressee:'各单位：'},bodyMarkdown:'新正文。'});
  assert.match(xml(docx),/新标题.*各单位：.*新正文。/);
  assert.equal(place('普通文字').blocks[0].disposition,'REVIEW');
  assert.deepEqual(parseDocx(fixture(p('内部参考','<w:pPr><w:jc w:val="center"/></w:pPr>')+control('xs:slot:1','xs:TITLE|t','')+p('正文。'))).blocks.map(b=>b.slots[0]?.key || b.disposition),['REVIEW','title','FLOW']);
  // 控件写在段落里面，或正文恰好以文种结尾，都以标明的位置为准。
  const inline='<w:p><w:sdt><w:sdtPr><w:alias w:val="xs:TITLE|t"/></w:sdtPr><w:sdtContent><w:r/></w:sdtContent></w:sdt></w:p>';
  for(const body of [inline+p('各单位：')+p('正文。'),control('xs:slot:1','xs:TITLE|t','')+p('请各单位转发这份通知')+p('正文。')])
    assert.deepEqual(parseDocx(fixture(body)).blocks.map(b=>b.slots[0]?.key || b.disposition).filter(x=>x==='title' || x==='FLOW').join(),body===inline+p('各单位：')+p('正文。')?'title,FLOW':'title,FLOW,FLOW');
});
test('number and date variants are recognised with their original wording kept for the user',()=>{
  const right='<w:pPr><w:jc w:val="right"/></w:pPr>',center='<w:pPr><w:jc w:val="center"/></w:pPr>';
  const read=(no,date)=>{
    const parsed=parseDocx(fixture(p(no,center)+p('关于做好防汛工作的通知',center)+p('各单位：')+p('请抓好落实。')+p('示例市水务局',right)+p(date,right)));
    return Object.fromEntries(parsed.blocks.flatMap(b=>b.disposition==='FLOW'?[['flow',b.text]]:b.slots.map(s=>[s.key,b.text.slice(s.start,s.end)])));
  };
  for(const no of ['示水发〔2025〕3号','示水发[2025]3号','示水发［2025］3号','示水发（2025）3号','示水发(2025) 3 号','示水发〔２０２５〕３号','示水发〔2025〕第3号'])
    for(const date of ['2025年6月1日','2025.6.1','2025-06-01','2025/6/1','２０２５年６月１日','二〇二五年六月一日'])
      assert.deepEqual(read(no,date),{doc_no:no,title:'关于做好防汛工作的通知',addressee:'各单位：',flow:'请抓好落实。',signer:'示例市水务局',date},no+date);
  assert.equal(read('示例科技（成都）有限公司〔2025〕3号','2025年6月1日').doc_no,'示例科技（成都）有限公司〔2025〕3号');
  assert.equal(read('示例科技(成都)有限公司[2025]3号','2025年6月1日').doc_no,'示例科技(成都)有限公司[2025]3号');
  // 标题里带年份括号或正文里带日期的句子不受影响。
  assert.equal(read('示水发〔2025〕3号','2025年6月1日').title,'关于做好防汛工作的通知');
  const plain=parseDocx(fixture(p('关于印发（2025）年度计划的通知',center)+p('各单位：')+p('会议定于2025.6.1召开。')));
  assert.equal(plain.blocks[0].slots[0].key,'title');
  assert.equal(plain.blocks[2].disposition,'FLOW');
});
test('full-width numbers, bracket variants, identity numbers and cached page text cannot reach the master',()=>{
  const keep=text=>{
    const parsed=parseDocx(fixture(p('{{标题}}')+p(text)));
    Object.assign(parsed.blocks[1],{disposition:'KEEP',slots:[],role:'body'});
    return parsed;
  };
  for(const text of ['１３８００００１１１１','金额５０万元','编号[2025]3号','（２０２５）第３号','510104199003071234','￥１，２００元','2025年６月1日'])
    assert.throws(()=>compileTemplate(keep(text)),{code:'RESIDUE'},text);
  assert.throws(()=>compileTemplate(parseDocx(fixture(p('{{５０万元}}')))),{code:'RESIDUE'});
  for(const text of ['联系电话：','审核意见','第一条','2012年版']) assert.ok(compileTemplate(keep(text)));
  for(const text of ['申请人：李甲','联系人:王五 分机8','签发人： 张三丰','经办人：欧阳小明，转综合科','签发人：张　三','审核人: 李 四 2 人','姓名：王五（签字）','联系人：张三电话：','经办人：李四 签字'])
    assert.throws(()=>compileTemplate(keep(text)),{code:'RESIDUE',message:/具体姓名/},text);
  for(const text of ['负责人签字：','联系人：见附件','申请人：','负责人：（签字）','审核人：意见','联系人：XXX','审核人：年 月 日','负责人：   ','联系人：职务：']) assert.ok(compileTemplate(keep(text)),text);
  // 同一段里字段以外的文字、字段名本身也要查。
  assert.throws(()=>compileTemplate(agree(parseDocx(fixture(p('{{标题}}')+p('联系人：张三，电话：{{电话}}'))))),{code:'RESIDUE',message:/\{\{联系人\}\}/});
  assert.ok(compileTemplate(parseDocx(fixture(p('{{标题}}')+p('联系人：{{联系人}}，电话：{{电话}}')))));
  assert.throws(()=>compileTemplate(parseDocx(fixture(p('{{经办人：张三}}')))),{code:'RESIDUE',message:/字段名/});
  const mark=type=>'<w:r><w:fldChar w:fldCharType="'+type+'"/></w:r>';
  const footer=cached=>parseDocx(fixture(p('{{标题}}'),{'word/footer1.xml':'<w:ftr '+ns+'><w:p>'+mark('begin')+'<w:r><w:instrText> PAGE </w:instrText></w:r>'+
    mark('separate')+run(cached)+mark('end')+'</w:p></w:ftr>'})).blocks.at(-1);
  assert.equal(footer('12').disposition,'KEEP');
  assert.equal(footer('甲乙').disposition,'REVIEW');
});
test('only layout switches are rebuilt from document settings, never variables or identifiers',()=>{
  const office='http://schemas.microsoft.com/office/word';
  const mode=(name,val,uri=office)=>'<w:compatSetting w:name="'+name+'" w:uri="'+uri+'" w:val="'+val+'"/>';
  const settings=body=>({'word/settings.xml':'<w:settings '+ns+'>'+body+'<w:docVars><w:docVar w:name="旧变量" w:val="王五"/></w:docVars><w:rsids><w:rsid w:val="00AA"/></w:rsids></w:settings>'});
  const compiled=body=>compileTemplate(parseDocx(fixture(p('{{标题}}')+p('{{正文}}'),settings(body))));
  const kept='<w:evenAndOddHeaders/><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:useFELayout/><w:spaceForUL w:val="1"/>'+mode('compatibilityMode',15)+'</w:compat><w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/>';
  const on=compiled('<w:zoom w:percent="100"/><w:documentProtection w:edit="forms" w:hash="abcd"/>'+kept.replace('</w:compat>','<w:useWord95 w:val="王五"/><w:useFELayout w:val="王五"/>'+
    mode('compatibilityMode',99)+mode('王五',1)+mode('enableOpenTypeFeatures',1,'http://王五')+'</w:compat>')+'<w:defaultTabStop w:val="13800001111"/><w:attachedSchema w:val="王五"/>');
  const {docx}=renderDocument({...on,fields:{title:'新通知'},bodyMarkdown:'新正文。'});
  for(const bytes of [on.cleanDocx,docx,previewDocument(on)]){
    assert.equal(xml(bytes,'word/settings.xml').replace(/^<w:settings [^>]*>|<\/w:settings>$/g,''),kept);
    assert.match(xml(bytes,'word/_rels/document.xml.rels'),/relationships\/settings" Target="settings.xml"/);
    assert.match(xml(bytes,'[Content_Types].xml'),/PartName="\/word\/settings.xml" ContentType="[^"]*wordprocessingml.settings\+xml"/);
    assert.doesNotMatch(data(bytes),/旧变量|王五|rsid|13800001111|abcd/);
  }
  assert.ok(!readZip(compiled('<w:zoom w:percent="100"/>').cleanDocx).has('word/settings.xml'));
  const broken=parseDocx(fixture(p('{{标题}}'),{'word/settings.xml':'<w:settings '+ns+'><w:compat>'}));
  assert.ok(broken.warnings.some(w=>w.includes('排版设置')));
  assert.ok(!readZip(compileTemplate(broken).cleanDocx).has('word/settings.xml'));
  for(const extra of ['<w:docVars/>','<w:compat><w:useWord95/></w:compat>']){
    const forged=readZip(docx);
    forged.set('word/settings.xml',Buffer.from(xml(docx,'word/settings.xml').replace('</w:settings>',extra+'</w:settings>')));
    assert.throws(()=>auditPackage(writeZip(forged)),{code:'INTEGRITY'});
  }
});
test('a section break inside the body no longer pushes the signature onto a new page',()=>{
  const size='<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1928"/>',grid='<w:docGrid w:type="lines"/>';
  const ref=(kind,id,type='default')=>'<w:'+kind+'Reference w:type="'+type+'" r:id="'+id+'"/>';
  const right='<w:pPr><w:jc w:val="right"/></w:pPr>';
  const rels=['ft1','ft2'].map((id,i)=>'<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer'+(i+1)+'.xml"/>').join('');
  const footers={'word/footer1.xml':'<w:ftr '+ns+'>'+p('1')+'</w:ftr>','word/footer2.xml':'<w:ftr '+ns+'>'+p('2')+'</w:ftr>'};
  const read=(one,two)=>{
    const zip=readZip(fixture(p('关于历史事项的函','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各单位：')+p('第一段。')+'<w:p><w:pPr><w:sectPr>'+one+'</w:sectPr></w:pPr></w:p>'+p('第二段。')+
      p('示例单位',right)+p('2024年XX月XX日',right)+'<w:sectPr>'+two+'</w:sectPr>',footers,rels));
    // 夹具末尾自带一节，去掉。
    zip.set('word/document.xml',Buffer.from(zip.get('word/document.xml').toString().replace(/<w:sectPr>(?:(?!<w:sectPr>).)*<\/w:sectPr><\/w:body>/,'</w:body>')));
    const parsed=parseDocx(writeZip(zip));
    const c=compileTemplate(parsed),out=xml(renderDocument({...c,fields:{title:'新函',addressee:'各单位：',signer:'新单位'},bodyMarkdown:'新正文。'}).docx).replace(/GwtPart\d+/g,id=>'ft'+new RegExp('Id="'+id+'"[^>]*footer(\\d)').exec(xml(c.cleanDocx,'word/_rels/document.xml.rels'))[1]);
    return {notes:c.notes,sections:out.match(/<w:sectPr>.*?<\/w:sectPr>/g),out};
  };
  // 第一页没有页码、第二节起有：合成一节，首页留空，其余页沿用第二节页脚，页码从头连续。
  const plain=read(size+'<w:pgNumType w:start="1"/>'+grid,ref('footer','ft1')+size+'<w:pgNumType w:start="2"/>'+grid);
  assert.deepEqual(plain.sections,['<w:sectPr>'+ref('footer','ft1')+size+'<w:pgNumType w:start="1"/><w:titlePg/>'+grid+'</w:sectPr>']);
  assert.deepEqual(plain.notes,[]);
  assert.match(plain.out,/新正文。<\/w:t><\/w:r><\/w:p><w:p><w:pPr><w:keepNext\/><w:ind [^>]*w:right="0"[^>]*\/><w:jc w:val="right"\/><\/w:pPr><w:r><w:t>新单位</);
  // 页码样式以后一节为准，节类型排在脚注设置之后。
  const ordered=read('<w:footnotePr/><w:type w:val="nextPage"/>'+size+'<w:pgNumType w:fmt="upperRoman" w:start="1"/>'+grid,ref('footer','ft1')+'<w:footnotePr/>'+size+'<w:pgNumType w:fmt="numberInDash" w:start="2"/>'+grid);
  assert.deepEqual(ordered.sections,['<w:sectPr>'+ref('footer','ft1')+'<w:footnotePr/><w:type w:val="nextPage"/>'+size+'<w:pgNumType w:fmt="numberInDash" w:start="1"/><w:titlePg/>'+grid+'</w:sectPr>']);
  // 第二节没写页脚时沿用第一节，不需要首页不同。
  assert.deepEqual(read(ref('footer','ft1')+size+grid,size+grid).sections,['<w:sectPr>'+ref('footer','ft1')+size+grid+'</w:sectPr>']);
  // 两节页脚不同时，第一节的页脚只用在首页。第一节本就区分首页时沿用它的首页页脚。
  assert.deepEqual(read(ref('footer','ft1')+size+grid,ref('footer','ft2')+size+grid).sections,
    ['<w:sectPr>'+ref('footer','ft2')+ref('footer','ft1','first')+size+'<w:titlePg/>'+grid+'</w:sectPr>']);
  assert.deepEqual(read(ref('footer','ft1','first')+ref('footer','ft2')+'<w:type w:val="continuous"/>'+size+'<w:titlePg/>'+grid,size+grid).sections,
    ['<w:sectPr>'+ref('footer','ft2')+ref('footer','ft1','first')+'<w:type w:val="continuous"/>'+size+'<w:titlePg/>'+grid+'</w:sectPr>']);
  // 属性先后不同不算版面不同。
  assert.equal(read(size+grid,'<w:pgSz w:h="16838" w:w="11906"/><w:pgMar w:top="1928"/>'+grid).sections.length,1);
  // 版面、行号、装订方向不同，或后一节另有首页页脚时，都照正文那一节。
  for(const [one,two] of [[size+grid,size.replace('w:w="11906"','w:w="16838"')+grid],[size+'<w:lnNumType w:countBy="1"/>'+grid,size+grid],[size+'<w:rtlGutter/>'+grid,size+grid],
    [ref('footer','ft1')+size+grid,ref('footer','ft2')+ref('footer','ft2','first')+size+'<w:titlePg/>'+grid]]){
    const kept=read(one,two);
    assert.deepEqual(kept.sections,['<w:sectPr>'+one+'</w:sectPr>']);
    assert.deepEqual(kept.notes,[]);
  }
});
test('the settings relationship never reuses an id from the sample',()=>{
  const rel='<Relationship Id="GwtSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>';
  const c=compileTemplate(parseDocx(fixture(p('{{标题}}'),{'word/footer1.xml':'<w:ftr '+ns+'>'+p('1')+'</w:ftr>','word/settings.xml':'<w:settings '+ns+'><w:evenAndOddHeaders/></w:settings>'},rel)));
  const ids=[...xml(c.cleanDocx,'word/_rels/document.xml.rels').matchAll(/ Id="([^"]*)"/g)].map(m=>m[1]);
  assert.ok(ids.includes('GwtSettings') && ids.every(id=>/^Gwt(?:Part\d+|Settings)$/.test(id)),ids.join());
  const forged=readZip(c.cleanDocx);
  forged.set('word/_rels/document.xml.rels',Buffer.from(xml(c.cleanDocx,'word/_rels/document.xml.rels').replace('GwtPart1','GwtSettings')));
  assert.throws(()=>auditPackage(writeZip(forged),true),{code:'INTEGRITY',message:/编号重复/});
});
test('slot count errors tell an empty template from an oversized form',()=>{
  const empty=parseDocx(fixture(p('固定栏目')));
  empty.blocks[0].disposition='KEEP';
  assert.throws(()=>compileTemplate(empty),{code:'SLOT_COUNT',message:/没有识别到需要填写的位置/});
  assert.throws(()=>compileTemplate(parseDocx(fixture(Array.from({length:13},(_,i)=>p('{{栏目'+i+'}}')).join('')))),{code:'SLOT_COUNT',message:/可填字段有 13 项/});
});
test('content that cannot be kept outside ordinary text is announced',()=>{
  const math='<w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x=1</m:t></m:r></m:oMath></w:p>';
  assert.ok(parseDocx(fixture(p('{{标题}}')+math)).warnings.some(w=>w.includes('公式')));
  assert.deepEqual(parseDocx(fixture(p('{{标题}}'))).warnings,[]);
  const odd='<w:p><w:r><w:drawing><d:anchor xmlns:d="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"/></w:drawing></w:r></w:p>';
  for(const text of [odd,odd.replace(/xmlns:d="([^"]*)"/,"xmlns:d = '$1'")]) assert.equal(all(parseDocx(fixture(p('{{标题}}')+text)).docs.get(MAIN),'wp:anchor').length,1);
});
test('complex fields validate complete instructions and never disclose arbitrary fragments',()=>{
  const mark=type=>'<w:r><w:fldChar w:fldCharType="'+type+'"/></w:r>';
  const field=(parts,separate=true)=>mark('begin')+parts.map(t=>'<w:r><w:instrText>'+t+'</w:instrText></w:r>').join('')+
    (separate?mark('separate')+run('1'):'')+mark('end');
  const parse=content=>parseDocx(fixture(p('{{标题}}'),{'word/footer1.xml':'<w:ftr '+ns+'><w:p>'+content+'</w:p></w:ftr>'}));
  for(const separate of [true,false]){
    for(const [parts,kept] of [[['TO','C \\o 1-3'],''],[['AcmeCorp','\\Contracts\\employee.docx'],''],[['PAGE ','InternalOnly'],'PAGE'],[['PAGE ','PAGE'],'PAGE']]){
      const parsed=parse(field(parts,separate));
      assert.equal(all(parsed.docs.get('word/footer1.xml'),'w:instrText').map(textOf).join('').trim(),kept);
      assert.equal(all(parsed.docs.get('word/footer1.xml'),'w:fldChar').length,kept ? 2+separate : 0);
    }
    const c=compileTemplate(parse(field([' PA','GE \\* MERGE','FORMAT '],separate)+field(['NUM','PAGES'])));
    assert.match(xml(c.cleanDocx,'word/footer1.xml'),/w:instrText/);
  }
  assert.equal(textOf(parse(mark('begin')+'<w:r><w:instrText>InternalOnly</w:instrText></w:r>').docs.get('word/footer1.xml')),'');
});

test('table and drawing metadata and nested runs of a hidden paragraph never reach the master',()=>{
  const parsed=parseDocx(hiddenSample());
  assert.doesNotMatch(parsed.blocks.map(b=>b.text).join(''),/旧/);
  const c=compileTemplate(parsed);
  assert.equal(c.compileAudit.historicalResidue,0);
  assert.deepEqual(c.bindings.anchors,[{part:MAIN,key:'title'}]);
  assert.match(xml(c.cleanDocx),/wp:docPr.*pic:cNvPr/);
  assert.doesNotMatch(data(c.cleanDocx),/旧|13800001111|tblDescription|tblCaption|vanish|(?:\s|:)(?:descr|title)=/);
});
test('historical entities in style names never leave the sample',()=>{
  for(const value of ['电话 138 0000 1111','旧发〔2023〕17号','2023年12月1日','预算50万元']){
    const parsed=parseDocx(fixture(p('{{标题}}'),{'word/styles.xml':'<w:styles '+ns+'><w:style w:styleId="Local"><w:name w:val="'+value+'"/></w:style></w:styles>'}));
    const made=xml(compileTemplate(parsed).cleanDocx,'word/styles.xml');
    assert.ok(!made.includes(value) && /w:styleId="GwtStyle1"><w:name w:val="模板样式 1"/.test(made),made);
  }
});
test('historical sentences on either side of explicit slots still block compilation',()=>{
  const sentence='本次会议确定由办公室负责处理后续事项';
  for(const value of [sentence+'{{标题}}','{{标题}}'+sentence,'{{标题}}'+sentence+'{{日期}}']){
    assert.throws(()=>compileTemplate(agree(parseDocx(fixture(p(value))))),{code:'RESIDUE'});
  }
});
test('manual and automatic headings retain amounts, dates and a second apparent prefix',()=>{
  for(const auto of [false,true]){
    const props=i=>auto?'<w:pPr><w:numPr><w:ilvl w:val="'+i+'"/><w:numId w:val="2"/></w:numPr></w:pPr>':'';
    const c=compileTemplate(parseDocx(fixture(p('关于安排的通知')+p('一、工作',props(0))+p('（一）计划',props(1)),
      auto?{'word/numbering.xml':'<w:numbering '+ns+'/>'}:{})));
    const styles=JSON.parse(c.prototypes);
    for(const level of ['h1','h2']) assert.equal(styles[level].numbering,auto?'auto':'manual');
    const {docx}=renderDocument({...c,fields,bodyMarkdown:'# 1.5亿元资金安排\n## 2026.12.18行动计划\n## （二）2. 方案\n## 1．5亿元'});
    assert.equal(textOf(parseXml(xml(docx))),fields.title+(auto
      ? '1.5亿元资金安排2026.12.18行动计划2. 方案1．5亿元'
      : '一、1.5亿元资金安排（一）2026.12.18行动计划（二）2. 方案（三）1．5亿元'));
  }
});
test('inline mutually exclusive runs keep one branch so offsets and coverage stay whole',()=>{
  for(const value of ['旧通知','{{标题}}']){
    const [b]=parseDocx(fixture('<w:p><mc:AlternateContent><mc:Choice Requires="wps">'+run(value)+'</mc:Choice><mc:Fallback>'+run(value)+'</mc:Fallback></mc:AlternateContent></w:p>')).blocks;
    assert.equal(b.text,value);
    assert.deepEqual(b.slots.map(s=>[s.start,s.end]),value[0]==='{' ? [[0,6]] : b.slots.map(s=>[0,3]));
  }
});

const aligned = (align,size,color) => '<w:pPr><w:jc w:val="'+align+'"/><w:rPr><w:sz w:val="'+size+'"/>'+
  (color ? '<w:color w:val="'+color+'"/>' : '')+'</w:rPr></w:pPr>';
const centered = aligned('center',44);
const right = aligned('right',32);
const table = content => '<w:tbl><w:tr><w:tc>'+content+'</w:tc></w:tr></w:tbl>';
const formRow = (...cells) => '<w:tr>'+cells.map(content=>'<w:tc>'+content+'</w:tc>').join('')+'</w:tr>';
const form = (...rows) => '<w:tbl>'+rows.join('')+'</w:tbl>';

test('fixed form headings survive around a table without consuming the writable title',()=>{
  for(const suffix of ['发文稿纸','发文审批单','审批单','签发单','请 示 报 告 卡 片','审批表','登记表','处理单','呈批表','会签单']){
    const heading='广西自然资源职业技术学院'+suffix;
    const body=p(heading,centered), rows=form(formRow(p('标题'),p('旧标题')));
    for(const sample of [body+rows,rows+body,table(body)+rows]){
      const parsed=parseDocx(fixture(sample));
      const head=parsed.blocks.find(b=>b.text===heading);
      assert.deepEqual([head.role,head.disposition],['red_head','KEEP']);
      const c=compileTemplate(parsed);
      assert.deepEqual(c.manifest.fields.map(s=>[s.key,s.kind]),[['title','cell']]);
      assert.equal(textOf(parseXml(xml(c.cleanDocx))).split(heading).length,2);
    }
  }
  const variable=parseDocx(fixture(p('×××单位审批单',centered)));
  assert.equal(variable.blocks[0].slots[0].key,'title');
});

test('two-column form fields keep their labels, including spaced cc and printing time next to a real imprint',()=>{
  const labels=['主送','主送机关','抄 送','抄送机关','附件','文件名称','文件标题','文件编号','拟稿部门','拟稿单位','拟稿人',
    '填报部门','填报单位','填报人','填报时间','编印时间','印发时间','校对','密级','缓急','紧急程度','份数','印数',
    '用印部门','用印时间','用印内容','处理情况','报告内容','请示事项'];
  for(const label of labels){
    const parsed=parseDocx(fixture(form(formRow(p(label),p(label==='抄 送'?'':'旧内容')))));
    const [name,value]=parsed.blocks;
    assert.equal(name.disposition,'KEEP',label);
    assert.equal(value.disposition,'FIELD',label);
    assert.equal(value.slots[0].kind,'cell');
    const c=compileTemplate(parsed);
    assert.ok(textOf(parseXml(xml(c.cleanDocx))).startsWith(label));
    assert.doesNotMatch(xml(c.cleanDocx),/旧内容/);
    if (['密级','缓急','紧急程度'].includes(label)) {
      assert.equal(value.slots[0].policy,'user_only');
      assert.equal(value.slots[0].required,false);
    }
  }
  const parsed=parseDocx(fixture(form(formRow(p('抄送'),p('')),formRow(p('文件标题'),p('关于印发旧文件的通知')),
    formRow(p('旧机关'),p('2024年5月7日印发')),formRow(p('抄送：某单位。')),formRow(p('旧机关印制')))));
  assert.deepEqual(parsed.blocks.map(b=>b.disposition),['KEEP','FIELD','KEEP','FIELD','REMOVE','FIELD','FIELD','REVIEW']);
  // 写着日期的那一行是版记，另一行「旧机关印制」留给用户决定。
  parsed.blocks.at(-1).disposition='REMOVE';
  assert.doesNotMatch(data(compileTemplate(parsed).cleanDocx),/旧机关|旧文件|某单位|2024/);
});

test('approval columns discard decisions and explicit tags, including two-line college labels',()=>{
  const names=['审核意见','领导签字','审批意见','签章','签名','签发','会签','核稿','复核','领导批示','批示意见',
    '院长意见','书记意见','校领导意见','负责人意见','分管领导意见','主要领导意见','会签意见','核稿意见','部门意见',
    '签字','拟稿部门|负责人','分管院领导|意见','党委书记|意见','办公室核稿','部门会签'];
  const rows=names.map(name=>formRow(name.split('|').map(t=>p(t)).join(''),p('历史批示')+p('{{历史签名}}')));
  const parsed=parseDocx(fixture(form(...rows,formRow(p('拟稿')+p('部门'),p('原部门')))));
  const decisions=parsed.blocks.filter(b=>b.readOnly);
  assert.equal(decisions.length,2*names.length);
  assert.ok(decisions.every(b=>b.disposition==='REMOVE' && !b.slots.length));
  const c=compileTemplate(parsed);
  assert.deepEqual(c.manifest.fields.map(s=>s.label),['拟稿部门']);
  const clean=textOf(parseXml(xml(c.cleanDocx)));
  assert.ok(clean.startsWith(names.join('').replaceAll('|','')));
  assert.doesNotMatch(clean,/历史|原部门/);
  decisions[0].disposition='KEEP';
  assert.throws(()=>compileTemplate(parsed),{code:'READ_ONLY'});
});

test('combined and adjacent sign-off cells retain just their printed labels across runs',()=>{
  const signed='<w:p>'+run('领 导')+run('批 示：同意')+run('旧方案13800001111')+'</w:p>';
  const parsed=parseDocx(fixture(p('{{标题}}')+form(
    formRow(signed+p('历史领导')+p('{{签章}}')),formRow(p('核稿：{{旧人}}')),formRow(p('签字')+p('旧人')),
    formRow(p('签发：')+p('旧签发'),p('会签：')+p('旧会签')),
    formRow(p('分管院领导')+p('意见：')+p('同意。')),formRow(p('复核:')),
    formRow(p('审核意见未通过')))));
  assert.ok(parsed.blocks.slice(1).every(b=>b.readOnly && !b.slots.length));
  const c=compileTemplate(parsed);
  assert.equal(textOf(parseXml(xml(c.cleanDocx))),'⟦GWT:title⟧领 导批 示：核稿：签字签发：会签：分管院领导意见：复核:');
  assert.doesNotMatch(data(c.cleanDocx),/旧|同意|历史|13800001111/);
  assert.ok(parsed.historical.has('13800001111'));
});

test('split and odd-column approvals strip inline decisions and their explicit slots before imprint handling',()=>{
  const parsed=parseDocx(fixture(p('{{标题}}')+form(
    formRow(p('分管院领导')+p('意 见：同意{{旧签名}}')+p('历史决定')),
    formRow(p('抄送：'),p('校对签字：{{签字人}}')))));
  const protectedRows=parsed.blocks.filter(b=>b.readOnly);
  assert.deepEqual(protectedRows.map(b=>[b.text,b.disposition]),[
    ['分管院领导','KEEP'],['意 见：','KEEP'],['历史决定','REMOVE'],['校对签字：','KEEP']]);
  assert.ok(protectedRows.every(b=>!b.slots.length));
  const c=compileTemplate(parsed);
  assert.doesNotMatch(data(c.cleanDocx),/签字人|旧签名|同意|历史决定/);
  assert.match(textOf(parseXml(xml(c.cleanDocx))),/分管院领导意 见：.*校对签字：/);
});

test('approval labels retain styled text only through the colon even when trailing marks contain no text',()=>{
  const marks='<w:sym w:font="Wingdings" w:char="F0FE"/><w:br/><w:pict><v:shape id="signature"/></w:pict>'+
    '<w:drawing/><mc:AlternateContent><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent>';
  for(const suffix of ['','旧决定']){
    const label='<w:p>'+centered+run('审批')+'<w:r><w:rPr><w:b/></w:rPr><w:t>意见：'+suffix+'</w:t>'+
      marks+'</w:r><w:r>'+marks+'</w:r></w:p>';
    const c=compileTemplate(parseDocx(fixture(p('{{标题}}')+table(label))));
    assert.match(xml(c.cleanDocx),/w:jc.*审批.*w:b\/>.*意见：/);
    assert.doesNotMatch(xml(c.cleanDocx),/旧决定|w:sym|w:pict|w:drawing|mc:AlternateContent|w:br|signature/);
  }
});

test('names in approval values never become fixed labels, even when followed by a signature keyword',()=>{
  const parsed=parseDocx(fixture(p('{{标题}}')+form(
    formRow(p('审核意见'),p('张三签字：同意')+p('签字')),
    formRow(p('复核'),p('留档签名')+p('李四')),
    formRow(p('会签'),p('签名：王五')))));
  const c=compileTemplate(parsed);
  // 单独一段「签字」是印好的栏目名，留下；连着姓名和意见的都清掉。
  assert.equal(textOf(parseXml(xml(c.cleanDocx))),'⟦GWT:title⟧审核意见签字复核会签');
  assert.ok(parsed.blocks.filter(b=>b.disposition==='REMOVE').every(b=>b.readOnly));
});

test('an approval column loses only what was filled in, the printed names and the empty date stay',()=>{
  const kept=(...cells)=>textOf(parseXml(xml(compileTemplate(parseDocx(fixture(p('{{标题}}')+form(formRow(...cells))))).cleanDocx))).replace('⟦GWT:title⟧','');
  for(const [cells,want] of [
    [['签名：　　　年　　月　　日'],'签名：　　　年　　月　　日'],
    [['签名：张三　　　年　　月　　日'],'签名：　　　年　　月　　日'],
    [['签名：张三　2026年5月3日'],'签名：'],
    [['签名：张三　2026　年　　月　　日'],'签名：'],
    [['签名：张三　二〇二六年　　月　　日'],'签名：'],
    [['审核意见','同意，张三|（盖章）|年　　月　　日'],'审核意见（盖章）年　　月　　日'],
    [['审核意见','同意，张三　　　年　　月　　日'],'审核意见　　　年　　月　　日'],
    [['审核意见','2026年5月3日'],'审核意见'],
    [['审核意见','同意从　　年　　月　　日起执行。'],'审核意见'],
    [['审核意见','张三|李四主任|审核人签名：李四|青禾县教育局（盖章）'],'审核意见'],
    [['审核意见','审核人签名：＿＿＿　日期：＿＿年＿＿月＿＿日'],'审核意见审核人签名：＿＿＿　日期：＿＿年＿＿月＿＿日']
  ]) assert.equal(kept(...cells.map(c=>c.split('|').map(x=>p(x)).join(''))),want,cells.join('｜'));
  // 空白日期旁边画着的签名、打着的勾也算填过的。
  const marked='<w:p><w:r><w:t>签名：</w:t><w:drawing/><w:sym w:font="Wingdings" w:char="F0FE"/><w:tab/><w:t>　年　月　日</w:t></w:r></w:p>';
  const made=xml(compileTemplate(parseDocx(fixture(p('{{标题}}')+form(formRow(marked))))).cleanDocx);
  assert.match(made,/签名：.*w:tab.*　年　月　日/); assert.doesNotMatch(made,/w:drawing|w:sym/);
});

test('legacy qualified approval columns stay locked even if a decision mentions printing',()=>{
  const parsed=parseDocx(fixture(p('{{标题}}')+form(
    formRow(p('财务处审核意见'),p('{{历史签名}}')),
    formRow(p('未知栏目'),p('其他'),p('领导签字确认'),p('同意印发')))));
  const decisions=parsed.blocks.filter(b=>b.readOnly);
  assert.deepEqual(decisions.map(b=>b.text),['{{历史签名}}','同意印发']);
  assert.ok(decisions.every(b=>b.disposition==='REMOVE' && !b.slots.length));
});

test('manual form labels lock conflicting explicit value slots through compilation',()=>{
  const parsed=parseDocx(fixture(form(formRow(p('密级'),p('{{内容}}')),formRow(p('缓急'),p('{{事项}}')),
    formRow(p('份号'),p('{{编号}}')))));
  const slots=parsed.blocks.flatMap(b=>b.slots);
  assert.equal(slots.length,3);
  assert.ok(slots.every(s=>s.policyLocked && s.policy==='user_only' && !s.required));
  assert.ok(compileTemplate(parsed).manifest.fields.every(s=>s.policy==='user_only' && !s.required));
});

test('side-by-side form labels cannot consume each other or turn a signature into a writable value',()=>{
  const parsed=parseDocx(fixture(form(
    formRow(p('密级：'),p('紧急程度： ')),formRow(p('主送：'),p('校对签字：')+p('旧签名')),
    formRow(p('报告内容：')+p('')),formRow(p('抄送：')+p(''),p('共印：    份')))));
  assert.ok(parsed.blocks[3].readOnly && parsed.blocks[4].readOnly);
  const c=compileTemplate(parsed);
  assert.deepEqual(c.manifest.fields.map(s=>[s.label,s.kind]),[
    ['密级和保密期限','cell'],['紧急程度','cell'],['主送机关','cell'],['报告内容','cell'],['抄送机关','cell'],['共印份数','cell']]);
  const values={secret_level:'机密★2年',urgency:'加急',addressee:'综合办',[c.manifest.fields[3].key]:'新内容'};
  const {docx}=renderDocument({...c,fields:values});
  assert.equal(textOf(parseXml(xml(docx))).replace(/\s/g,''),'密级：机密★2年紧急程度：加急主送：综合办校对签字：报告内容：新内容');
});

test('zero numId cancels inherited numbering and ilvl without numbering.xml',()=>{
  const numbering = id => '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="'+id+'"/></w:numPr>';
  const styles = '<w:styles '+ns+'><w:style w:styleId="List"><w:pPr>'+numbering(3)+'</w:pPr></w:style></w:styles>';
  const props = id => '<w:pPr><w:pStyle w:val="List"/>'+numbering(id)+'</w:pPr>';
  const sample = id => fixture(p('工作通知')+p('一、新安排',props(id))+p('正文段',props(0)),{'word/styles.xml':styles});
  const parsed = parseDocx(sample(0));
  assert.deepEqual(parsed.blocks.slice(1).map(b=>[b.role,b.numbering]),[['h1','manual'],['body','manual']]);
  const c = compileTemplate(parsed);
  assert.equal(JSON.parse(c.prototypes).h1.numbering,'manual');
  assert.match(xml(renderDocument({...c,fields,bodyMarkdown:'# 动员'}).docx),/w:numId w:val="0".*一、动员/);
  assert.throws(()=>compileTemplate(parseDocx(sample(2))),{code:'BAD_NUMBERING'});
});

test('PANOSE and numeric layout attributes are not prose, descriptive story attributes still audited',()=>{
  const digits = '02020603050405020304';
  const fonts = '<w:fonts '+ns+'><w:font w:name="Arial"><w:panose1 w:val="'+digits+'"/></w:font></w:fonts>';
  const part = '<w:p xmlns:w14="urn:test" w14:paraId="13800001111" w14:textId="'+digits+'">'+
    '<w:pPr><w:ind w:left="'+digits+'"/><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="'+digits+'"/></w:rPr></w:pPr>'+
    '<w:bookmarkStart w:id="'+digits+'" w:name="Test"/>'+run('{{标题}}')+'</w:p>';
  const control = '<w:sdt><w:sdtPr><w:tag w:val="电话"/></w:sdtPr><w:sdtContent>'+p('13800001111')+'</w:sdtContent></w:sdt>';
  const c = compileTemplate(parseDocx(fixture(part+control,{'word/fontTable.xml':fonts})));
  assert.match(xml(previewDocument(c),'word/fontTable.xml'),/02020603050405020304/);
  const unsafe = '<w:hdr '+ns+'><w:p><w:r><w:pict><v:shape style="width:12pt" name="电话13800001111"/></w:pict></w:r></w:p></w:hdr>';
  // 图形上的说明直接去掉，中文英文一样。
  assert.doesNotMatch(xml(compileTemplate(parseDocx(fixture(part,{'word/header1.xml':unsafe}))).cleanDocx,'word/header1.xml'),/电话|13800001111/);
  assert.doesNotMatch(xml(compileTemplate(parseDocx(fixture(part,{'word/header1.xml':unsafe.replace('电话13800001111','tel 13800001111')}))).cleanDocx,'word/header1.xml'),/tel|13800001111/);
});

test('PAGE and NUMPAGES fields and pure header/footer numbers survive compilation and rendering',()=>{
  const footer = '<w:ftr '+ns+'><w:p>'+run('—  ')+
    '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGE \\* MERGEFORMAT </w:instrText>'+
    '<w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r>'+run('  —')+
    '</w:p>'+p('-2-')+p('– 3 –')+'</w:ftr>';
  const header = '<w:hdr '+ns+'><w:p>'+run('共')+'<w:fldSimple w:instr=" NUMPAGES ">'+run('3')+'</w:fldSimple>'+run('页')+'</w:p></w:hdr>';
  const parsed = parseDocx(fixture(p('{{标题}}'),{'word/footer1.xml':footer,'word/header1.xml':header},
    '<Relationship Id="hd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'));
  assert.deepEqual(parsed.blocks.filter(b=>b.part!==MAIN).map(b=>b.disposition),Array(4).fill('KEEP'));
  const {docx} = renderDocument({...compileTemplate(parsed),fields});
  assert.match(xml(docx,'word/footer1.xml'),/PAGE .*MERGEFORMAT.*-2-.*– 3 –/);
  assert.match(xml(docx,'word/header1.xml'),/NUMPAGES/);
});

test('table masthead, split title, compound number and signer, one body and optional closing fields',()=>{
  const compound = '<w:p>'+run('  示办〔2024〕')+run('XX号  ')+'<w:r><w:tab/></w:r>'+run('签发人： ')+run('张 三  ','<w:rPr><w:b/></w:rPr>')+'</w:p>';
  const sample = table(p('XXX机关',aligned('distribute',72,'C00000')))+compound+
    p('XXX机关',centered)+p('关于XXX的报告',centered)+p('各有关单位：')+
    p('现将情况报告如下：')+p('一、工作')+p('')+p('附件：材料')+p('','<w:pPr><w:sectPr/></w:pPr>')+p('第二份材料')+p('')+
    p('XXX机关（全称）',right)+p('2024年XX月XX日',right)+p('（联系人：XXX）')+
    table(p('抄送：XXX，')+p('XXXXX。')+p('XXX机关 2024年XX月XX日印发'));
  const parsed = parseDocx(fixture(sample));
  assert.equal(parsed.docType,'报告');
  assert.deepEqual(parsed.blocks.slice(2,5).map(b=>b.disposition),['FIELD','REMOVE','FIELD']);
  assert.deepEqual(parsed.blocks.slice(5,11).map(b=>b.disposition),Array(6).fill('FLOW'));
  assert.equal(parsed.blocks.at(-2).disposition,'REMOVE');
  const c = compileTemplate(parsed);
  assert.deepEqual(c.manifest.fields.map(s=>[s.key,s.label,s.required,s.policy]),[
    ['red_head','发文机关标志',true,'model'],['doc_no','发文字号',true,'user_only'],
    ['issuer_person','签发人',true,'user_only'],['title','公文标题',true,'model'],
    ['addressee','主送机关',true,'model'],['signer','落款机关',false,'user_only'],
    ['date','成文日期',false,'user_only'],['note_3303b56982a0','联系人',false,'user_only'],
    ['cc','抄送机关',false,'model'],['print_info','印发机关及日期',false,'user_only']
  ]);
  assert.equal(c.compileAudit.historicalResidue,0);
  assert.equal(c.bindings.anchors.filter(a=>a.key==='BODY_FLOW').length,1);
  const previewText=textOf(parseXml(xml(previewDocument(c))));
  ['示例市人民政府文件','示例政发〔2026〕12号','张明','关于开展重点工作专项督查的通知',
    '各县（区）人民政府，市政府各部门：','示例市人民政府办公室','2026年5月18日','张明）',
    '抄送：市委各部门，市人大常委会办公室。','示例市人民政府办公室2026年5月18日印发']
    .forEach((value,i)=>assert.ok(previewText.includes('①②③④⑤⑥⑦⑧⑨⑩'[i]+' '+value),value));
  const {docx}=renderDocument({...c,fields:{red_head:'新机关',title:'新标题',doc_no:'新号',issuer_person:'李四',addressee:'各部门：'},bodyMarkdown:'新正文'});
  assert.match(xml(docx),/  新号.*<w:tab\/>.*签发人： .*<w:b\/>.*李四  /);
  assert.equal(textOf(parseXml(xml(docx))).replace(/\s/g,''),'新机关新号签发人：李四新标题各部门：新正文');
  // 正文、落款、版记只有一节，填没填都一样。
  assert.equal(xml(docx).match(/<w:sectPr/g).length,1);
  assert.equal(xml(renderDocument({...c,fields:{red_head:'新机关',title:'新标题',doc_no:'新号',issuer_person:'李四',addressee:'各部门：',print_info:'新机关 2027年1月15日印发'},bodyMarkdown:'新正文'}).docx).match(/<w:sectPr/g).length,1);
  assert.doesNotMatch(data(c.cleanDocx),/XXX|2024|张 三|第二份材料/);
});

test('fixed minutes masthead does not consume the title and body lead-ins are not addressees',()=>{
  const parsed = parseDocx(fixture(p('议 事 纪 要',aligned('center',100,'FF2020'))+
    p('XXX机关    2024年X月XX日',aligned('center',28))+p('XXX机关',centered)+p('XXX专题会议纪要',centered)+
    p('会议议定事项如下：')+p('部署工作。')+table(p('送：XXX')+p('办公室印发'))+p('（共印X份）')));
  assert.equal(parsed.docType,'纪要');
  assert.equal(parsed.blocks[0].disposition,'KEEP');
  assert.equal(parsed.blocks[4].disposition,'FLOW');
  const c = compileTemplate(parsed);
  assert.deepEqual(c.manifest.fields.map(s=>s.key),['signer','date','title','cc','print_info','copies']);
  assert.equal(textOf(parseXml(xml(renderDocument({...c,fields:{title:'新纪要'},bodyMarkdown:'新正文'}).docx))).replace(/\s/g,''),'议事纪要新纪要新正文');
});

test('placeholder and concrete number variants, dates and document type fallbacks',()=>{
  for (const [number,date,type] of [['甲〔2025〕12号','20XX年×月×日','批复'],['乙〔20XX〕×号','XXXX年__月__日','函'],['丙〔XXXX〕X号','2024年X月2日','通知']]) {
    const parsed = parseDocx(fixture(p(number+' 签发人:某人')+p('关于项目的'+type,centered)+p('事项如下。')+p(date)));
    assert.equal(parsed.docType,type);
    assert.equal(parsed.blocks[2].disposition,'FLOW');
    assert.deepEqual(compileTemplate(parsed).manifest.fields.map(s=>s.key),['doc_no','issuer_person','title','date']);
  }
  assert.equal(parseDocx(fixture(p('项目安排',centered)+p('妥否，请批示。'))).docType,'请示');
  assert.equal(parseDocx(fixture(p('示例机关',aligned('distribute',56,'FF0000')))).docType,'红头文件');
  assert.equal(parseDocx(fixture(p('{{标题}}'))).docType,'公文');
});

test('placeholder dates and manually indented signatures stay outside the body',()=>{
  for(const [number,date,indent] of [
    ['成体××〔20××〕×号','20××年×月×日','      '],
    ['校办【20__】__号','20__年__月__日','　'.repeat(6)],
    ['校办〔××××〕××号','××××年××月××日','  　　  ']
  ]){
    const parsed=parseDocx(fixture(p(number)+p('关于项目的通知',centered)+p('工作安排。')+
      p(indent+'校办公室')+p(indent+date)));
    assert.deepEqual(parsed.blocks.map(b=>b.slots[0]?.key || b.disposition),['doc_no','title','FLOW','signer','date']);
    const c=compileTemplate(parsed);
    assert.deepEqual(c.manifest.fields.filter(s=>!s.required).map(s=>s.key),['signer','date']);
    const {docx}=renderDocument({...c,fields,bodyMarkdown:'新正文'});
    assert.deepEqual(all(parseXml(xml(docx)),'w:p').slice(-2).map(n=>[textOf(n),Number(all(n,'w:ind')[0].attrs['w:left']) > 500]),[[fields.signer,true],[fields.date,true]]);
  }
  const invalid=parseDocx(fixture(p('校办〔    〕×号')+p('关于项目的通知')+p('     请按时办理。')+p('20__年__月__日')));
  assert.equal(invalid.blocks[0].slots[0].key,'doc_no');
  assert.equal(invalid.blocks[2].disposition,'FLOW');
});

test('only numbered, entirely placeholder attachment examples after a template signature are cleared',()=>{
  const letter=p('工作通知',centered)+p('旧正文。')+p('附件：1.×××××')+p('示例学院',right)+p('20××年×月×日',right);
  const samples=p('附件1')+p('×(2号小标宋）×××',centered)+p('一、黑体3号×××××')+p('（一）楷体3号××××。')+
    p('1.仿宋3号××××')+p('附件2')+p('关于××××××',centered)+p('一、××××（一级标题）')+p('××××。');
  const parsed=parseDocx(fixture(letter+samples+table(p('抄送：原单位。'))));
  assert.ok(parsed.blocks.slice(5,-1).every(b=>b.disposition==='REMOVE' && !b.readOnly));
  const c=compileTemplate(parsed);
  assert.doesNotMatch(data(c.cleanDocx),/附件|×××|黑体3号|原单位/);
  // 附件里夹着实际内容的，按旧附件默认清除，说明一声。
  for(const extra of [p('实际费用×××元'),table(p('数据')),p('','<w:r><w:drawing/></w:r>')]){
    const mixed=parseDocx(fixture(letter+samples+extra));
    assert.deepEqual(overview(mixed).cleared.map(x=>x.id),['appendix_text']);
    assert.doesNotMatch(data(compileTemplate(mixed).cleanDocx),/附件|×××|实际费用|数据/);
  }
  // 附件里还有标记的，附件要留着，不能默认清掉。
  const marked=parseDocx(fixture(letter+samples+p('{{项目}}')));
  assert.equal(marked.blocks[5].disposition,'REVIEW');
  assert.throws(()=>compileTemplate(marked),{code:'REVIEW'});
});

test('front table numbers retain cell slots and standalone issuers replace only the name',()=>{
  const number='成体××〔20××〕×号';
  const split='<w:p>'+centered+run('  签发')+run('人： ')+run('郝某')+run('某  ')+'</w:p>';
  for(const [head,kind,prefix] of [
    [table(p(number))+split,'single','  签发人： '],
    [table(p(number+'   签发人:张三')),'cell','   签发人:'],
    [table(p(number)+p('签发人：郝某某')),'cell','签发人：']
  ]){
    const parsed=parseDocx(fixture(head+p('关于工作安排的请示',centered)+p('旧正文。')));
    const c=compileTemplate(parsed);
    assert.deepEqual(c.manifest.fields.slice(0,2).map(s=>[s.key,s.kind,s.required,s.policy]),[
      ['doc_no','cell',true,'user_only'],['issuer_person',kind,true,'user_only']]);
    assert.equal(c.manifest.fields[2].key,'title');
    const master=textOf(parseXml(xml(c.cleanDocx)));
    assert.ok(master.includes(prefix+'⟦GWT:issuer_person⟧'));
    assert.doesNotMatch(master,/郝某某|张三|成体/);
    const {docx}=renderDocument({...c,fields:{...fields,issuer_person:'签发人：李四'},bodyMarkdown:'新正文'});
    assert.ok(textOf(parseXml(xml(docx))).includes(prefix+'李四'));
  }
  for (const start of [p('工作通知'),p('{{正文}}')]){
    const parsed=parseDocx(fixture(start+table(p(number))));
    assert.equal(parsed.blocks.at(-1).disposition,'REVIEW');
  }
});

test('only opening text boxes with masthead features become fixed or fillable agency marks',()=>{
  const box=(value,props)=>'<w:p><w:r><w:pict><w:txbxContent>'+p(value,props)+'</w:txbxContent></w:pict></w:r></w:p>';
  const red=aligned('left',36,'FF0000');
  const heads=box('沈 阳 医 学 院 文 件',aligned('center',32,'FF0000'))+box('沈  阳  医  学  院',red)+
    box('中共示例市教育工作指导委员会',aligned('distribute',80,'C00000'))+box('× × × 大 学',red);
  const parsed=parseDocx(fixture(heads+p('关于工作的通知')+p('正文。')));
  assert.deepEqual(parsed.blocks.filter(b=>b.box).map(b=>[b.role,b.disposition]),[
    ['red_head','KEEP'],['red_head','KEEP'],['red_head','KEEP'],['red_head','FIELD']]);
  const c=compileTemplate(parsed);
  assert.match(xml(c.cleanDocx),/沈 阳 医 学 院 文 件.*中共示例市教育工作指导委员会.*⟦GWT:red_head⟧/);
  const strong=aligned('center',72,'FF0000');
  for(const body of [box('普通文字'),box('关于归档的文件',centered),p('工作通知')+box('某学院文件',red),
    box('某学院文件'),box('某学院文件',aligned('left',32,'FF0000')),box('本周五前，提交文件',strong),
    ...['请','各','根据','关于','为','经'].map(start=>box(start+'报送文件',strong)),
    p('未分类').repeat(12)+box('某学院文件',red)]){
    assert.equal(parseDocx(fixture(body)).blocks.find(b=>b.box).disposition,'REVIEW');
  }
  // 带号码的红字不会自动保留，用户硬要保留时也会被拦下。
  const numbered=parseDocx(fixture(box('联系13800001111文件',red)+p('{{标题}}'))), phone=numbered.blocks.find(b=>b.box);
  assert.equal(phone.disposition,'REVIEW');
  phone.disposition='KEEP';
  assert.throws(()=>compileTemplate(numbered),{code:'RESIDUE'});
  const prose='请各部门于本周五前报送预算调整文件';
  const ambiguous=parseDocx(fixture(box(prose)+p('{{标题}}')));
  const line=ambiguous.blocks.find(b=>b.box);
  assert.equal(line.disposition,'REVIEW');
  assert.ok(ambiguous.historical.has(prose));
  line.disposition='KEEP';
  assert.throws(()=>compileTemplate(ambiguous),{code:'RESIDUE'});
});

test('explicit header patterns take priority over red type and do not crowd out a fixed masthead',()=>{
  const red=aligned('center',72,'FF0000');
  const parsed=parseDocx(fixture(p('000001',red)+p('绝密★长期',red)+p('特急',red)+p('某高校办公室文件')+
    table(p('校办〔20__〕_号',red))+p('签发人：张三',red)+p('工作通知',centered)+p('旧正文。')));
  assert.deepEqual(parsed.blocks.slice(0,7).map(b=>b.role),['copy_no','secret_level','urgency','red_head','doc_no','issuer_person','title']);
  const c=compileTemplate(parsed);
  assert.doesNotMatch(data(c.cleanDocx),/张三|000001|绝密|特急|20__/);
  assert.match(xml(c.cleanDocx),/某高校办公室文件/);
});

test('copy number, secrecy including headers and urgency are optional manual fields in both previews',()=>{
  const header='word/header1.xml';
  const parsed=parseDocx(fixture(p('000036')+p('秘密 ★ 1年')+p('特急')+p('工作通知')+p('123456')+p('机密★2月')+p('加急'),
    {[header]:'<w:hdr '+ns+'>'+p('绝密☆长期')+'</w:hdr>'},
    '<Relationship Id="hd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'));
  assert.deepEqual(parsed.blocks.slice(4,7).map(b=>b.disposition),['FLOW','FLOW','FLOW']);
  const c=compileTemplate(parsed);
  assert.deepEqual(c.manifest.fields.slice(0,3).map(s=>[s.key,s.label,s.policy,s.required]),[
    ['copy_no','份号','user_only',false],['secret_level','密级和保密期限','user_only',false],['urgency','紧急程度','user_only',false]]);
  assert.equal(c.bindings.anchors.filter(a=>a.key==='secret_level').length,2);
  assert.doesNotMatch(data(c.cleanDocx),/000036|绝密|秘密|特急/);
  for(const mode of ['annotated','clean']){
    const bytes=previewDocument(c,mode);
    assert.match(textOf(parseXml(xml(bytes))),/000001.*秘密★1年.*特急/);
    assert.ok(textOf(parseXml(xml(bytes,header))).includes('秘密★1年'));
  }
  const blank=renderDocument({...c,fields:{title:'新通知'},bodyMarkdown:'新正文'}).docx;
  assert.equal(textOf(parseXml(xml(blank))),'新通知新正文');
  assert.equal(textOf(parseXml(xml(blank,header))),'');
  const filled=renderDocument({...c,fields:{title:'新通知',secret_level:'机密★3年'},bodyMarkdown:'新正文'}).docx;
  assert.equal(textOf(parseXml(xml(filled,header))),'机密★3年');
  for(const [copy,secret,urgency] of [['XXXXXX','机密*××月','加急'],['××××××','绝密☆2日','特提'],['______','秘密★__','平急']]){
    const head=parseDocx(fixture(p(copy)+p(secret)+p(urgency)+p('{{标题}}')));
    assert.deepEqual(head.blocks.slice(0,3).map(b=>b.slots[0].key),['copy_no','secret_level','urgency']);
  }
  const other=parseDocx(fixture(p('12345')+p('秘密资料')+p('普通')+p('{{标题}}'),{
    [header]:'<w:hdr '+ns+'>'+p('加急')+'</w:hdr>','word/footer2.xml':'<w:ftr '+ns+'>'+p('机密★1年')+'</w:ftr>'}));
  assert.equal(other.blocks.filter(b=>b.disposition==='REVIEW').length,4);
  assert.equal(other.blocks.find(b=>b.part===header).role,'urgency');
});

test('header copy number and urgency take precedence over fixed page numbers',()=>{
  const header='word/header1.xml';
  const parsed=parseDocx(fixture(p('{{标题}}'),{[header]:'<w:hdr '+ns+'>'+p('000036')+p('特急')+p('— 2 —')+'</w:hdr>'}));
  const rows=parsed.blocks.filter(b=>b.part===header);
  assert.deepEqual(rows.map(b=>[b.disposition,b.role]),[['FIELD','copy_no'],['FIELD','urgency'],['KEEP','page']]);
  assert.ok(rows.slice(0,2).every(b=>b.slots[0].required===false && b.slots[0].policy==='user_only'));
  const c=compileTemplate(parsed);
  // 写死的页码改成会自己变的。
  const made=xml(renderDocument({...c,fields:{title:'通知'}}).docx,header);
  assert.match(made,/<w:t[^>]*>— <\/w:t><\/w:r><w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText[^>]*> PAGE </);
  assert.equal(all(parseXml(made),'w:t').map(textOf).join(''),'— 1 —');
});

test('OLE2 signature and legacy file extensions share the conversion message',async t=>{
  const message = '该文件为旧版 .doc/.wps 格式，暂不支持直接导入，请先用 Word 或 WPS 另存为 .docx 后重试。';
  const ole = Buffer.from('d0cf11e0a1b11ae1','hex');
  assert.throws(()=>parseDocx(ole),{code:'BAD_FILE',message});
  const {call,filePath,rpc}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath});
  assert.equal((await rpc.getImportDraft(draftId,1,10)).docType,'通知');
  await writeFile(filePath,ole);
  await writeFile(filePath+'.doc',ole);
  await symlink(filePath+'.doc',filePath+'.link.docx');
  for(const suffix of ['', '.doc', '.WPS', '.link.docx']) {
    const error=await call('gwt_import',{filePath:filePath+suffix});
    assert.equal(error.code,'BAD_FILE');
    assert.equal(error.message,message);
  }
});

test('only local previews remove run fonts and replace sample run decoration, including cloned prototypes',()=>{
  const font='<w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312"/>';
  const props='<w:rPr>'+font+'<w:b/><w:i/><w:color w:val="C00000"/><w:sz w:val="32"/><w:szCs w:val="32"/>'+
    '<w:highlight w:val="yellow"/><w:shd w:val="clear" w:fill="ABCDEF"/></w:rPr>';
  const para=(text,style)=>'<w:p><w:pPr><w:pStyle w:val="'+style+'"/><w:pBdr><w:bottom w:val="single"/></w:pBdr>'+
    '<w:spacing w:line="560"/><w:ind w:firstLine="640"/><w:jc w:val="both"/></w:pPr>'+run(text,props)+'</w:p>';
  const extra={
    'word/header1.xml':'<w:hdr '+ns+'>'+para('{{标题}}','Header')+'</w:hdr>',
    'word/footer2.xml':'<w:ftr '+ns+'>'+para('— 1 —','Footer')+'</w:ftr>',
    'word/styles.xml':'<w:styles '+ns+'><w:style w:styleId="Title">'+props.replace('仿宋_GB2312','方正小标宋简体')+'</w:style></w:styles>'
  };
  const parsed=parseDocx(fixture(para('{{标题}} / {{日期}}','Title')+para('{{正文}}','Body')+
    para('一、旧标题','Level1')+para('（一）旧小节','Level2'),extra));
  for(const [i,role] of ['body','h1','h2'].entries()) Object.assign(parsed.blocks[i+1],{role,disposition:'FLOW'});
  const c=compileTemplate(parsed), original=Buffer.from(c.cleanDocx);
  const marked=previewDocument(c), clean=previewDocument(c,'clean');
  assert.deepEqual(marked,previewDocument(c,'annotated'));
  const title='关于开展重点工作专项督查的通知', date='2026年5月18日';
  for(const bytes of [marked,clean]){
    assert.doesNotMatch(data(bytes),/w:rFonts|待填：|正文生成区|⟦GWT:/);
    assert.match(xml(bytes),/w:pBdr.*w:spacing.*w:ind.*w:jc.*w:b\/.*w:i\/.*C00000.*w:sz .*w:szCs/);
    assert.equal(textOf(parseXml(xml(bytes,'word/header1.xml'))),(bytes===marked?'① ':'')+title);
    const paragraphs=all(parseXml(xml(bytes)),'w:p');
    // 没有定义的样式引用去掉，有定义的换成我们自己起的编号。
    assert.deepEqual(paragraphs.map(p=>all(p,'w:pStyle')[0]?.attrs['w:val']),['GwtStyle1',...Array(6).fill(undefined)]);
    const text=paragraphs.map(textOf);
    assert.equal(text[0],bytes===marked?'① '+title+' / ② '+date:title+' / '+date);
    assert.equal(text[2],'一、督查重点内容');
    assert.equal(text[3],'（一）重点任务推进情况');
    assert.equal(text.at(-1),'特此通知。');
    const length=text.slice(1).join('').length;
    assert.ok(length>=250 && length<=300,length);
  }
  const markedDoc=parseXml(xml(marked));
  assert.match(textOf(markedDoc),/【正文示例】为掌握/);
  assert.equal(textOf(markedDoc).replace(/[①②] |【正文示例】/g,''),textOf(parseXml(xml(clean))));
  for(const r of all(markedDoc,'w:r')){
    const shades=all(r,'w:shd');
    if(textOf(r)===' / '){
      assert.equal(shades[0].attrs['w:fill'],'ABCDEF');
      assert.equal(all(r,'w:highlight').length,1);
      continue;
    }
    assert.equal(all(r,'w:highlight').length,0);
    assert.equal(shades.length,1);
    assert.deepEqual({...shades[0].attrs},{'w:val':'clear','w:color':'auto','w:fill':textOf(r).includes(date)?'FEF3C7':'E8F1FE'});
  }
  assert.doesNotMatch(data(clean),/[①-⑫]|【正文示例】|E8F1FE|FEF3C7/);
  // 底色是提醒填写用的：整段都是字段或正文的不带进成品，固定文字和样式里的照旧。
  const kept=[MAIN,'word/footer2.xml','word/styles.xml'];
  for(const part of kept) assert.match(xml(clean,part),/w:highlight.*ABCDEF/);
  assert.doesNotMatch(xml(clean,'word/header1.xml'),/w:highlight|ABCDEF/);
  assert.match(xml(marked,'word/footer2.xml'),/w:highlight.*ABCDEF/);
  const final=renderDocument({...c,fields,bodyMarkdown},false).docx;
  assert.deepEqual(c.cleanDocx,original);
  assert.match(xml(c.cleanDocx),/w:rFonts[^>]+仿宋_GB2312[^>]*\/><w:b\/>[^<]*.*<w:t>⟦GWT:BODY_FLOW⟧/);
  for(const bytes of [c.cleanDocx,final]){
    assert.doesNotMatch(data(bytes),/专项督查|2026年5月18日|【正文示例】|[①-⑫]|E8F1FE|FEF3C7/);
    for(const part of [MAIN,...Object.keys(extra)]){
      for(const r of all(parseXml(xml(bytes,part)),'w:r')) assert.ok(child(child(r,'w:rPr'),'w:rFonts'));
      assert.ok(xml(bytes,part).includes(part==='word/styles.xml'?font.replace('仿宋_GB2312','方正小标宋简体'):font));
      if(kept.includes(part)) assert.match(xml(bytes,part),/w:highlight w:val="yellow".*ABCDEF/);
      else assert.doesNotMatch(xml(bytes,part),/w:highlight|ABCDEF/);
    }
    for(const r of all(parseXml(xml(bytes)),'w:r')) assert.equal(all(r,'w:highlight').length,/^ \/ $|⟧ \/ ⟦|新通知 \/ /.test(textOf(r))?1:0,textOf(r));
  }
});
test('custom table and unknown labels use the same samples in both modes',()=>{
  const c=compileTemplate(parseDocx(trackC()));
  assert.match(xml(previewDocument(c)),/① 张明/);
  assert.match(xml(previewDocument(c,'clean')),/>张明</);
  for(const [label,pattern] of [['经办人姓名',/张明/],['部门',/处/],['金额',/元/],['联系电话',/\d{8}/],['申请日期',/2026年/],['专栏',/^示例·专栏$/]]){
    assert.match(sampleValueForSlot({key:'custom',label}),pattern);
  }
});

test('mixed page fields retain review and explicit slots, only alternate non-page boxes warn',()=>{
  const simple='<w:fldSimple w:instr=" SECTIONPAGES ">'+run('IV')+'</w:fldSimple>';
  const complex='<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>'+
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'+run('III')+'<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const page='<w:p>'+run('第 ')+complex+run(' 页 / 共 ')+simple+run('页 · －')+'</w:p>';
  const box=content=>'<w:p><w:r><w:pict><w:txbxContent>'+content+'</w:txbxContent></w:pict></w:r></w:p>';
  const alt=content=>'<mc:AlternateContent><mc:Choice Requires="wps">'+box(content)+'</mc:Choice><mc:Fallback>'+box(page)+'</mc:Fallback></mc:AlternateContent>';
  const parse=content=>parseDocx(fixture(p('{{标题}}'),{'word/footer1.xml':'<w:ftr '+ns+'>'+content+'</w:ftr>'}));
  const parsed=parse('<w:p>'+run('经办人：李敏    第 ')+complex+run(' 页')+'</w:p>'+
    '<w:p>'+simple+run(' 核对：王明')+'</w:p><w:p>'+run('{{标题}}')+simple+'</w:p>'+box(page)+alt(page));
  const rows=parsed.blocks.filter(b=>b.part!==MAIN && b.text);
  assert.deepEqual(rows.map(b=>b.disposition),['REVIEW','REVIEW','REVIEW','KEEP','KEEP','KEEP']);
  assert.equal(rows[2].slots[0].key,'title');
  assert.ok(rows.slice(3).every(b=>b.role==='page'));
  assert.throws(()=>compileTemplate(parsed),{code:'REVIEW'});
  assert.deepEqual(parsed.warnings,[]);
  assert.deepEqual(parse(box(p('普通文本框'))+alt(p(' '))).warnings,[]);
  assert.deepEqual(parse(alt(p('其他信息'))).warnings,['检测到文本框含兼容排版分支，请预览确认文字无重复显示。']);
});

test('normalized Chinese tags preserve manual policy and distinct print fields',()=>{
  const labels=['发 文 字 号','成　文　日　期','落款单位','签 发：','签署人','发文单位','成文时间','印 发 机关','印发日期','附 注：'];
  const parsed=parseDocx(fixture(labels.map(label=>p('{{'+label+'}}')).join('')));
  const slots=parsed.blocks.map(b=>b.slots[0]);
  assert.deepEqual(slots.slice(0,7).map(s=>s.key),['doc_no','date','signer','issuer_person','issuer_person','signer','date']);
  assert.deepEqual(slots.slice(0,3).map(s=>s.label),['发文字号','成文日期','落款机关']);
  assert.notEqual(slots[7].key,slots[8].key);
  assert.ok(compileTemplate(parsed).manifest.fields.every(s=>s.policy==='user_only'));
});

test('inline body tags retain fixed text and automatic flow stops at structural boundaries',()=>{
  const c=compileTemplate(agree(parseDocx(fixture(p('正文：{{正文}}（请立即执行）')))));
  assert.equal(c.manifest.flow,false);
  assert.equal(textOf(parseXml(xml(renderDocument({...c,fields:{body:'内容'}}).docx))),'正文：内容（请立即执行）');
  assert.equal(parseDocx(fixture(p('  {{正文}}　'))).blocks[0].disposition,'FLOW');
  for(const obstacle of [table(p('{{部门}}')),p('{{事项}}'),table(p('领导签字'))]){
    const parsed=parseDocx(fixture(p('有关通知')+p('前段。')+obstacle+p('后段。')));
    assert.equal(parsed.blocks[1].disposition,'FLOW');
    assert.equal(parsed.blocks.at(-1).disposition,'REVIEW');
    parsed.blocks.at(-1).disposition='FLOW';
    assert.throws(()=>compileTemplate(parsed),{code:'BAD_FLOW',message:'正文区段落须连续排列，不能跨越表格或固定段落，请调整分段归属。'});
  }
  const afterTable=parseDocx(fixture(p('有关通知')+table(p('{{标题}}'))+p('各部门：')+p('后段。')));
  assert.deepEqual(afterTable.blocks.slice(-2).map(b=>b.slots[0]?.key || b.disposition),['addressee','FLOW']);
  const split=parseDocx(fixture(p('{{正文}}')+p('中间文字')+p(' ')+p('','<w:pPr><w:sectPr/></w:pPr>')+p('{{正文}}')));
  split.blocks[1].disposition='KEEP';
  assert.throws(()=>compileTemplate(split),{code:'BAD_FLOW'});
  split.blocks[1].disposition='REMOVE';
  assert.equal(compileTemplate(split).bindings.anchors.length,1);
});

test('first nonempty run supplies FLOW font and size, pale colors darken only on annotated slots',()=>{
  const props='<w:rPr><w:rFonts w:eastAsia="仿宋"/><w:color w:val="FFFFFF" w:themeColor="background1"/>'+
    '<w:sz w:val="38"/><w:highlight w:val="yellow"/><w:shd w:fill="000080"/></w:rPr>';
  const c=compileTemplate(agree(parseDocx(fixture('<w:p>'+run('固定 {{标题}}',props)+'</w:p><w:p><w:r><w:t/></w:r>'+
    run('{{正文}}',props.replace('FFFFFF','EAEAEA'))+'</w:p>'))));
  assert.match(JSON.parse(c.prototypes).body.xml,/仿宋.*w:sz w:val="38"/);
  const [fixed,...touched]=all(parseXml(xml(previewDocument(c))),'w:r');
  assert.equal(child(child(fixed,'w:rPr'),'w:color').attrs['w:val'],'FFFFFF');
  for(const r of touched){
    assert.deepEqual({...all(r,'w:color')[0].attrs},{'w:val':'1F2937'});
    assert.equal(all(r,'w:highlight').length,0);
    assert.equal(all(r,'w:shd').length,1);
  }
  const final=renderDocument({...c,fields,bodyMarkdown:'正文'}).docx;
  for(const buf of [c.cleanDocx,final,previewDocument(c,'clean')]){
    assert.match(xml(buf),/FFFFFF.*EAEAEA.*w:sz w:val="38"/);
    assert.doesNotMatch(xml(buf),/1F2937/);
  }
  assert.match(xml(final),/仿宋.*正文/);
});

test('only standalone non-cell addressees gain a missing full-width colon',()=>{
  const c=compileTemplate(parseDocx(fixture(p('{{addressee}}')+p('{{addressee}}：')+p('主送：{{addressee}}'))));
  const lines=addressee=>all(parseXml(xml(renderDocument({...c,fields:{addressee}}).docx)),'w:p').map(textOf);
  assert.deepEqual(lines('善治市人民政府'),['善治市人民政府：','善治市人民政府：','主送：善治市人民政府']);
  assert.equal(lines('各单位  ')[0],'各单位：');
  for(const value of ['各单位：','各单位:']) assert.equal(lines(value)[0],value);

  const cell=compileTemplate(parseDocx(fixture(table(p('{{addressee}}')))));
  const {docx}=renderDocument({...cell,fields:{addressee:'市政府'}});
  assert.equal(textOf(parseXml(xml(docx))),'市政府');
});

test('inline recipients and shared paragraph and table addressees use occurrence punctuation',()=>{
  const c=compileTemplate(parseDocx(fixture(p('{{addressee}}、{{cc}}')+p('{{addressee}}')+table(p('{{addressee}}')))));
  const {docx}=renderDocument({...c,fields:{addressee:'各单位',cc:'市财政局'}});
  // 表格后面按规定留一个空段落。
  assert.deepEqual(all(parseXml(xml(docx)),'w:p').map(textOf),['各单位、市财政局','各单位：','各单位','']);
});

test('empty optional cc clears only dedicated wrappers across runs',()=>{
  const split=(...parts)=>'<w:p>'+parts.map(t=>run(t)).join('')+'</w:p>';
  const parsed=parseDocx(fixture(split('抄','送：','{{cc}}','。')+split('分','送：','{{cc}}')+
    split('{{cc}}','。')+p('{{cc}}')+p('备注：{{cc}}')+p('{{addressee}}、{{cc}}')));
  for(const b of parsed.blocks) for(const s of b.slots) if(s.key==='cc') s.required=false;
  const c=compileTemplate(parsed);
  for(const cc of ['',' 　\t','抄送：','分送：。','送: .']){
    const {docx}=renderDocument({...c,fields:{cc,addressee:'各单位'}});
    assert.deepEqual(all(parseXml(xml(docx)),'w:p').map(textOf),['','','','','备注：','各单位、'],cc);
  }
  assert.match(textOf(parseXml(xml(previewDocument(c,'annotated')))),/抄送：① 市委各部门/);
});

test('standalone cc in an imported imprint fills only missing punctuation and stays empty when blank',()=>{
  const c=compileTemplate(parseDocx(fixture(table(p('抄送：原单位。')))));
  assert.equal(textOf(parseXml(xml(c.cleanDocx))),'⟦GWT:cc⟧');
  for(const [cc,expected] of [
    ['市财政局、市审计局','抄送：市财政局、市审计局。'],
    ['  市财政局  ','抄送：市财政局。'],
    ['抄送：市财政局','抄送：市财政局。'],
    ['送：市财政局。','送：市财政局。'],
    ['分送：市审计局','分送：市审计局。'],
    ['分送:市审计局.','分送:市审计局.'],
    ['市审计局。','抄送：市审计局。'],
    ['',''],[' 　\t','']
  ]){
    const {docx}=renderDocument({...c,fields:{cc}});
    assert.equal(textOf(parseXml(xml(docx))),expected,cc);
  }
});

test('cc respects fixed labels and punctuation on either side of each occurrence',()=>{
  const c=compileTemplate(agree(parseDocx(fixture(p('抄送：{{cc}}。')+p('分送：{{cc}}')+p('{{cc}}.')+p('另发：{{cc}}（存档）')))));
  const lines=cc=>all(parseXml(xml(renderDocument({...c,fields:{cc}}).docx)),'w:p').map(textOf);
  assert.deepEqual(lines('市财政局'),['抄送：市财政局。','分送：市财政局','市财政局.','另发：市财政局（存档）']);
  assert.equal(lines('分送：市财政局。')[0],'抄送：市财政局。');
});

test('slot punctuation is resolved per occurrence across runs before adding badges',()=>{
  const tagged='<w:p>'+run('抄')+run('送：')+run('{{cc}}')+run('。')+'</w:p>'+
    p('（{{note}}）')+p('{{addressee}}：')+p('签发人：{{issuer_person}}')+p('{{cc}}')+p('送: {{cc}}.');
  const c=compileTemplate(parseDocx(fixture(tagged)));
  const lines=bytes=>all(parseXml(xml(bytes)),'w:p').map(textOf);
  for(const mode of ['annotated','clean']){
    const badge=i=>mode==='clean'?'':'①②③④'[i]+' ';
    assert.deepEqual(lines(previewDocument(c,mode)),[
      '抄送：'+badge(0)+'市委各部门，市人大常委会办公室。','（'+badge(1)+'此件公开发布）',
      badge(2)+'各县（区）人民政府，市政府各部门：','签发人：'+badge(3)+'张明',
      badge(0)+'抄送：市委各部门，市人大常委会办公室。','送: '+badge(0)+'市委各部门，市人大常委会办公室.']);
  }
  const final=renderDocument({...c,fields:{cc:'送: 部门。',note:'(公开)',addressee:'各单位::',issuer_person:'签发人： 王明'}}).docx;
  assert.deepEqual(lines(final),['抄送：部门。','（公开）','各单位：','签发人：王明','送: 部门。','送: 部门.']);
});

test('sample body headings adapt to the allowed level including zero',()=>{
  const c=compileTemplate(parseDocx(fixture(p('{{正文}}'))));
  for(const maxHeadingLevel of [0,1,2,3]) for(const mode of ['annotated','clean']){
    const text=textOf(parseXml(xml(previewDocument({...c,manifest:{...c.manifest,maxHeadingLevel}},mode))));
    assert.ok(text.includes('特此通知。'));
    ['一、督查重点内容','（一）重点任务推进情况','1.项目进度与资金使用'].forEach((title,i)=>{
      assert.equal(text.includes(title),maxHeadingLevel>i);
    });
  }
});
// 编译自造的来样，待确认的都当作清掉。
const settledMaster = z => { const q = parseDocx(z); for (const b of q.blocks) if (b.disposition === 'REVIEW') b.disposition = 'REMOVE'; return compileTemplate(q); };
const written = (c, values, body='内容。') => renderDocument({...c,fields:values,bodyMarkdown:body}).docx, texts = docx => all(parseXml(xml(docx)),'w:p').map(textOf).filter(t => t.trim());
const keyOf = (c, label) => c.manifest.fields.find(f => f.label === label).key;
test('填进页眉的编号只有数字，也不当成页码，跟着空出来的末节去掉',()=>{
  const sect = refs => '<w:sectPr>'+refs+'<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const header = (id,text) => ['<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="'+id+'.xml"/>',{['word/'+id+'.xml']:'<w:hdr '+ns+'>'+text+'</w:hdr>'}];
  const made = (text,values) => {
    const [rel,file] = header('h1',text), c = settledMaster(fixture(p('{{标题}}')+p('{{正文}}')+'<w:p><w:pPr>'+sect('')+'</w:pPr></w:p>'+p('{{收件单位}}')+sect('<w:headerReference w:type="default" r:id="h1"/>'),file,rel));
    c.manifest = {...c.manifest,fields:c.manifest.fields.map(f => f.label === '收件单位' ? {...f,required:false} : f)};
    return /headerReference/.test(xml(written(c,{title:'新通知',...Object.fromEntries(Object.entries(values).map(([k,v]) => [keyOf(c,k),v]))})));
  };
  assert.equal(made(p('{{编号}}'),{编号:'132789'}),true);
  // 只有页码的，空出来的末节照旧去掉。
  assert.equal(made('<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>2</w:t></w:r></w:fldSimple></w:p>',{}),false);
});
test('没写分节属性的文件也能编译，成品补上一节；前面有过分节的，纸张照前面那一节',()=>{
  const bare = z => { const files = Object.fromEntries([...readZip(z)].map(([n,d]) => [n,d.toString()])); files[MAIN] = files[MAIN].replace(/<w:sectPr>(?:(?!<w:sectPr>).)*<\/w:sectPr>(?=<\/w:body>)/,''); return writeZip(files); };
  const size = body => { const z = bare(fixture(body)); assert.doesNotMatch(xml(z).slice(-60),/sectPr/); return {...child(all(parseXml(xml(written(settledMaster(z),{title:'新通知'}))),'w:sectPr').at(-1),'w:pgSz').attrs}; };
  assert.deepEqual(size(p('{{标题}}')+p('{{正文}}')),{'w:w':'11906','w:h':'16838'});
  assert.deepEqual(size(p('{{标题}}')+'<w:p><w:pPr><w:sectPr><w:pgSz w:w="10000" w:h="14000"/></w:sectPr></w:pPr></w:p>'+p('{{正文}}')),{'w:w':'10000','w:h':'14000'});
  // 分节属性夹在段落中间的，挪回最后。
  const files = Object.fromEntries([...readZip(fixture(p('{{标题}}')+p('{{正文}}')+p('{{落款}}')))].map(([n,d]) => [n,d.toString()])), [sect] = /<w:sectPr>.*<\/w:sectPr>/s.exec(files[MAIN]);
  files[MAIN] = files[MAIN].replace(sect,'').replace(p('{{正文}}'),sect+p('{{正文}}'));
  assert.match(xml(written(settledMaster(writeZip(files)),{title:'新通知',signer:'新办公室'})),/新通知.*内容。.*新办公室(?:(?!<w:p>).)*<w:sectPr>(?:(?!<w:sectPr>).)*<\/w:body>/s);
});
test('几行的字段又写了一遍栏目名，先去掉再数行数',()=>{
  const c = settledMaster(fixture(p('{{标题}}')+p('{{正文}}')+p('签发人：{{签发人}}'))), key = keyOf(c,'签发人');
  c.manifest = {...c.manifest,fields:c.manifest.fields.map(f => f.key === key ? {...f,kind:'multi'} : f)};
  assert.deepEqual(texts(written(c,{title:'新通知',[key]:'签发人：\n示例甲\n示例乙'})).slice(-2),['签发人：示例甲','　　　　示例乙']);
  assert.deepEqual(texts(written(c,{title:'新通知',[key]:'签发人：\n示例甲'})).slice(-1),['签发人：示例甲']);
});
test('一行连一个字都放不下时照样排，不出错；几万字的一段、几千个空文字块都不卡',()=>{
  const c = settledMaster(fixture(p('{{标题}}')+p('{{正文}}','<w:pPr><w:ind w:firstLine="8900"/></w:pPr>')+p('{{落款}}')+p('{{日期}}'))), values = {title:'新通知',signer:'新办公室',date:'2026年1月2日'};
  assert.deepEqual(texts(written(c,values,'示')),['新通知','示','新办公室','2026年1月2日']);
  const box = settledMaster(fixture(p('{{标题}}')+p('{{正文}}')+'<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:17pt;height:40pt"><v:textbox><w:txbxContent>'+p('{{说明}}')+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>'));
  assert.ok(texts(written(box,{title:'新通知',[keyOf(box,'说明')]:'示例说明'})).includes('示例说明'));
  const spent = run => { const from = cpu(); run(); return cpu()-from; };
  const plain = settledMaster(fixture(p('{{标题}}')+p('{{正文}}')+p('{{落款}}')+p('{{日期}}'))), long = spent(() => written(plain,values,'示'.repeat(60000)));
  assert.ok(long < 1000,'60000 字用了 '+long+' 毫秒');
  const tabbed = settledMaster.bind(null,fixture(p('{{标题}}')+p('{{正文}}')+'<w:p><w:r><w:t>{{落款}}</w:t>'+'<w:tab/>'.repeat(40000)+'</w:r></w:p>')), tabs = spent(tabbed);
  assert.ok(tabs < 1500,'四万个制表符用了 '+tabs+' 毫秒');
  const parsed = parseDocx(fixture(p('关于开展示例工作的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各示例单位：')+p('各单位要按照有关规定认真办理，并及时上报。')+p('示例市办公室','<w:pPr><w:jc w:val="right"/></w:pPr>')+p('2025年6月1日','<w:pPr><w:jc w:val="right"/></w:pPr>')+'<w:p>'+run('星城')+'<w:r><w:t></w:t></w:r>'.repeat(4500)+run('办公室　2025年6月1日印发')+'</w:p>'));
  for (const b of parsed.blocks) if (b.disposition === 'REVIEW') b.disposition = 'REMOVE';
  assert.equal(parsed.blocks.at(-1).role,'print_info');
  const many = spent(() => compileTemplate(parsed));
  assert.ok(many < 1000,'4500 个空块用了 '+many+' 毫秒');
});
test('长得像版记的普通表格不按版记收拾：放标题的能生成，空着的一行也留着；真的版记记着是第几张表',()=>{
  const table = (rows,wide='<w:tblW w:w="9026" w:type="dxa"/>') => '<w:tbl><w:tblPr>'+wide+'<w:tblInd w:w="0" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="9026"/></w:tblGrid>'+rows.map(r => '<w:tr><w:tc><w:tcPr><w:tcW w:w="9026" w:type="dxa"/><w:tcBorders/></w:tcPr>'+r+'</w:tc></w:tr>').join('')+'</w:tbl>';
  for (const wide of [undefined,'']) assert.deepEqual(texts(written(settledMaster(fixture(table([p('{{标题}}')],wide)+p('{{正文}}'))),{title:'新通知'})),['新通知','内容。']);
  const c = settledMaster(fixture(p('{{标题}}')+p('{{正文}}')+table([p('{{收件单位}}'),p('')]))), rows = docx => all(parseXml(xml(docx)),'w:tr').length;
  assert.equal(c.bindings.imprint,undefined);
  assert.equal(rows(written(c,{title:'新通知',[keyOf(c,'收件单位')]:'示例单位'})),2);
  // 登记的第几张被改成指着普通表格的，当没有。
  for (const imprint of [0,1,99,-1]) assert.equal(xml(written({...c,bindings:{...c.bindings,imprint}},{title:'新通知',[keyOf(c,'收件单位')]:'示例单位'})),xml(written(c,{title:'新通知',[keyOf(c,'收件单位')]:'示例单位'})));
  // 前面另有一张表格的，记的是第二张；没填抄送时那一行收起来，前面的表格不动。
  const full = settledMaster(fixture(p('{{标题}}')+table([p('{{收件单位}}'),p('')])+p('{{正文}}')+p('抄送：{{抄送}}')+p('示例市办公室　2025年6月1日印发'))), values = {title:'新通知',[keyOf(full,'收件单位')]:'示例单位',print_info:'示例市办公室　2026年1月2日印发'};
  full.manifest = {...full.manifest,fields:full.manifest.fields.map(f => f.label === '抄送' ? {...f,required:false} : f)};
  assert.equal(full.bindings.imprint,1);
  const filled = (c,cc) => written(c,{...values,[keyOf(full,'抄送')]:cc});
  assert.deepEqual(['抄送：示例市教育局',''].map(cc => rows(filled(full,cc))),[4,3]);
  // 早先存的模板没记第几张，看骨架认；多一样、少一样属性的都不算。
  const {imprint:_,...before} = full.bindings, body = parts => (Object.fromEntries([...readZip(full.cleanDocx)].map(([n,d]) => [n,n === MAIN ? parts(d.toString()) : d]))), old = change => { const cleanDocx = writeZip(body(change)); return {...full,bindings:before,cleanDocx,cleanHash:sha256(cleanDocx)}; }, last = (from,to) => t => { const at = t.lastIndexOf(from); assert.ok(at > 0,from); return t.slice(0,at)+to+t.slice(at+from.length); };
  assert.equal(filled(old(t => t),'').equals(filled(full,'')),true);
  for (const change of [last('</w:tblCellMar>','</w:tblCellMar><w:tblLook w:val="04A0"/>'),last('<w:cantSplit/>',''),last('<w:vAlign w:val="center"/>',''),last('<w:tblInd w:w="0" w:type="dxa"/>','')]) assert.equal(rows(filled(old(change),'')),4);
  // 拿成品当来样再导一次，还认得是版记。
  const again = settledMaster(filled(full,'抄送：示例市教育局'));
  assert.match(textOf(all(parseXml(xml(again.cleanDocx)),'w:tbl')[again.bindings.imprint]),/print_info/);
});
test('模板的样板和绑定被改过的，多出来的文字、域代码、算不出来的尺寸都不进成品，也不报错',()=>{
  const c = settledMaster(fixture(p('{{标题}}')+p('{{正文}}')+p('{{落款}}')+p('{{日期}}'))), values = {title:'新通知',signer:'新办公室',date:'2026年1月2日'}, body = '# 加强领导。各单位落实。\n内容。';
  const loose = {...c,manifest:{...c.manifest,fields:c.manifest.fields.map(f => f.key === 'date' ? {...f,required:false} : f)}}, styles = JSON.parse(c.prototypes), sheet = own => JSON.stringify({...styles,h1:{...structuredClone(styles.body),...own}});
  const plain = xml(written({...c,prototypes:sheet({})},values,body)), out = change => xml(written({...c,...change},values,body)), bound = own => ({prototypes:sheet({}),bindings:{...c.bindings,...own}});
  // 换成别的内容的，和没有这一项写出来一样。
  for (const own of [{beside:{signer:'abc'}},{beside:{signer:-5}},{beside:{signer:1e9}},{beside:[1]},{beside:null},{boxes:{[MAIN]:['-Infinity']}},{boxes:{[MAIN]:'x'}},{blanks:'x'},{imprint:'1'},{imprint:99}]) assert.equal(out(bound(own)),plain,JSON.stringify(own));
  for (const own of [{blank:{}},{blank:[1]},{blank:['1','1']},{blank:[2,0]},{mark:{}},{mark:5},{mark:'旧签署人一、'},{count:[]},{count:'旧章'},{long:{xml:5}},{long:{xml:'<w:p><w:r/>'}},{long:{xml:'<w:p><w:r/></w:p>'}}]) assert.equal(out({prototypes:sheet(own)}),plain,JSON.stringify(own));
  const bindings = readBindings({beside:{a:12,b:'12',c:-1,d:1e9,e:null},boxes:{x:[1,2],y:[1,'2'],z:[NaN]},blanks:{a:[['年 月',true]],b:[['年',1]],c:'年'}});
  assert.deepEqual({...bindings,imprint:0},{blanks:{a:[['年 月',true]]},beside:{a:12},boxes:{x:[1,2]},imprint:0});
  for (const bad of ['{',null,'null',5,'{"body":{"xml":"<w:p>"}}']) assert.deepEqual(readStyles(bad,{'xmlns:w':'w'}),{});
  const read = readStyles(sheet({mark:'第一章',auto:'旧签署人一、',count:'章',was:{}}),{'xmlns:w':'w'}).h1;
  assert.deepEqual([read.mark,read.auto,read.count,read.was],['第一章',undefined,'章',undefined]);
  assert.equal(readStyles(sheet({count:'旧章'}),{'xmlns:w':'w'}).h1.count,undefined);
  const dated = blanks => texts(written({...loose,bindings:{...c.bindings,blanks}},{title:'新通知',signer:'新办公室'})).at(-1);
  assert.equal(dated({date:[['旧签署人胡某某',false]]}),'新办公室');
  assert.equal(dated({date:[['　　年　月　日',false]]}),'　　年　月　日');
  // 哪一级的样板不是样板，只当那一级没有；数字算出来是无穷大的、位数离谱的不带，颜色这样像数字的不动。
  for (const bad of [false,0,'',5,'x',[],{},{xml:5}]) assert.equal(xml(written({...c,prototypes:JSON.stringify({...styles,h3:bad})},values,'内容。')),xml(written(c,values,'内容。')),JSON.stringify(bad));
  const sheets = props => out({prototypes:JSON.stringify({...styles,body:{...styles.body,xml:'<w:p><w:pPr><w:ind w:left="1e400" w:firstLine="640"/></w:pPr><w:r><w:rPr>'+props+'</w:rPr></w:r></w:p>'}})}).match(/<w:p>(?:(?!<w:p>).)*内容。/)[0];
  for (const v of ['1e500','Infinity','NaN','-Infinity','99999999999','0x20','']) assert.doesNotMatch(sheets('<w:sz w:val="'+v+'"/><w:spacing w:val="'+v+'"/>'),/Infinity|NaN|1e|99999|0x|w:sz w|w:left=/,v);
  assert.match(sheets('<w:color w:val="1E5000"/><w:sz w:val="32"/><w:spacing w:val="-4"/>'),/w:firstLine="640".*<w:color w:val="1E5000"\/>.*<w:sz w:val="32"\/>/);
  // 样板里只有排版属性留下。
  const dirty = '<w:r><w:rPr><w:rStyle w:val="a1"/><w:b/><w:rPrChange w:author="旧作者"/></w:rPr><w:t>旧说明</w:t><w:instrText>AUTHOR</w:instrText></w:r>', long = out({prototypes:sheet({long:{xml:'<w:p><w:hyperlink><w:r><w:t>旧链接</w:t></w:r></w:hyperlink>'+dirty.repeat(3)+'</w:p>'}})});
  assert.match(long,/<w:rStyle w:val="a1"\/><w:b\/>/);
  const whole = out({prototypes:sheet({xml:'<w:p><w:pPr><w:jc w:val="center"/><w:sectPr/><w:pPrChange w:author="旧作者"/></w:pPr>'+dirty+'<w:sdt/></w:p>'})});
  assert.match(whole,/<w:jc w:val="center"\/>/);
  for (const x of [long,whole]) assert.doesNotMatch(x,/旧|instrText|AUTHOR|sdt|Change/);
});
