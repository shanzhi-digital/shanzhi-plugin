import test from 'node:test';
import {writeFile,symlink} from 'node:fs/promises';
import {harness} from './test-support.js';
import assert from 'node:assert/strict';
import {trackA,trackB,trackC,fixture,p,ns,run,hiddenSample} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate,auditPackage} from './lib/ooxml-compiler.js';
import {renderDocument,previewDocument} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {parseXml,textOf} from './lib/xml.js';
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
  assert.match(xml(previewDocument(c)),/w:highlight.*待填：公文标题.*正文生成区/);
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
  assert.ok(zip.has('word/media/logo.png'));
  assert.ok(!zip.has('word/media/seal.png') && !zip.has('word/comments.xml') && !zip.has('docProps/core.xml'));
  assert.match(xml(c.cleanDocx),/某市人民政府文件.*FF0000.*w:pgMar w:top="2222"/);
  assert.equal(c.manifest.fields.length,5);
  assert.equal(JSON.parse(c.prototypes).h1.numbering,'manual');
  assert.doesNotMatch(c.prototypes,/bookmark|sectPr|drawing|历史/);
  const {docx}=renderDocument({...c,fields,bodyMarkdown});
  for (const bytes of [c.cleanDocx,docx]) {
    assert.doesNotMatch(data(bytes),/2023|旧|历史|13800001111|w:comment|w:ins|w:del|w:vanish|seal/);
    for (const [name,buf] of readZip(bytes)) if (!name.endsWith('.png')) parseXml(buf);
  }
  assert.equal(xml(docx,'word/header1.xml').match(/新通知/g).length,2);
  assert.match(xml(docx),/Local.*一、部署.*（一）责任.*按时办结/);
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
  for(const bytes of [fixture(p('{{标题}}'),{'_xmlsignatures/sig1.xml':'x'}),fixture('<w:tbl><w:tbl>'+p('x')+'</w:tbl></w:tbl>')]) assert.throws(()=>parseDocx(bytes));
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
  assert.match(xml(docx,'word/footer1.xml'),/w:fldSimple w:instr=" PAGE "/);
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
test('compile audit detects historical entities in retained attributes outside paragraph text',()=>{
  for(const value of ['电话 138 0000 1111','旧发〔2023〕17号','2023年12月1日','预算50万元']){
    const parsed=parseDocx(fixture(p('{{标题}}'),{'word/styles.xml':'<w:styles '+ns+'><w:style w:styleId="Local"><w:name w:val="'+value+'"/></w:style></w:styles>'}));
    assert.throws(()=>compileTemplate(parsed),{code:'RESIDUE'});
  }
});
test('historical sentences on either side of explicit slots still block compilation',()=>{
  const sentence='本次会议确定由办公室负责处理后续事项';
  for(const value of [sentence+'{{标题}}','{{标题}}'+sentence,'{{标题}}'+sentence+'{{日期}}']){
    assert.throws(()=>compileTemplate(parseDocx(fixture(p(value)))),{code:'RESIDUE'});
  }
});
test('manual and automatic headings retain amounts, dates and a second apparent prefix',()=>{
  for(const auto of [false,true]){
    const props=i=>auto?'<w:pPr><w:numPr><w:ilvl w:val="'+i+'"/><w:numId w:val="2"/></w:numPr></w:pPr>':'';
    const c=compileTemplate(parseDocx(fixture(p('关于安排的通知')+p('一、工作',props(0))+p('（一）计划',props(1)),
      auto?{'word/numbering.xml':'<w:numbering '+ns+'/>'}:{})));
    const styles=JSON.parse(c.prototypes);
    for(const level of ['h1','h2']) assert.equal(styles[level].numbering,auto?'auto':'manual');
    const {docx}=renderDocument({...c,fields,bodyMarkdown:'# 1.5亿元资金安排\n## 2026.12.18行动计划\n## 一、2. 方案\n## 1．5亿元'});
    assert.equal(textOf(parseXml(xml(docx))),fields.title+(auto
      ? '1.5亿元资金安排2026.12.18行动计划2. 方案1．5亿元'
      : '一、1.5亿元资金安排（一）2026.12.18行动计划（二）2. 方案（三）1．5亿元'));
  }
});
test('inline mutually exclusive runs are rejected before offsets or coverage can merge branches',()=>{
  for(const value of ['旧通知','{{标题}}']){
    const doc=fixture('<w:p><mc:AlternateContent><mc:Choice Requires="wps">'+run(value)+'</mc:Choice><mc:Fallback>'+run(value)+'</mc:Fallback></mc:AlternateContent></w:p>');
    assert.throws(()=>parseDocx(doc),{code:'UNSUPPORTED',message:/兼容分支/});
  }
});

const aligned = (align,size,color) => '<w:pPr><w:jc w:val="'+align+'"/><w:rPr><w:sz w:val="'+size+'"/>'+
  (color ? '<w:color w:val="'+color+'"/>' : '')+'</w:rPr></w:pPr>';
const centered = aligned('center',44);
const right = aligned('right',32);
const table = content => '<w:tbl><w:tr><w:tc>'+content+'</w:tc></w:tr></w:tbl>';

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
  const fonts = '<w:fonts '+ns+'><w:font w:name="Test"><w:panose1 w:val="'+digits+'"/></w:font></w:fonts>';
  const part = '<w:p xmlns:w14="urn:test" w14:paraId="13800001111" w14:textId="'+digits+'">'+
    '<w:pPr><w:ind w:left="'+digits+'"/><w:rPr><w:color w:val="'+digits+'"/></w:rPr></w:pPr>'+
    '<w:bookmarkStart w:id="'+digits+'" w:name="Test"/>'+run('{{标题}}')+'</w:p>';
  const control = '<w:sdt><w:sdtPr><w:tag w:val="电话"/></w:sdtPr><w:sdtContent>'+p('13800001111')+'</w:sdtContent></w:sdt>';
  const c = compileTemplate(parseDocx(fixture(part+control,{'word/fontTable.xml':fonts})));
  assert.match(xml(previewDocument(c),'word/fontTable.xml'),/02020603050405020304/);
  const unsafe = '<w:hdr '+ns+'><w:p><w:r><w:pict><v:shape style="width:12pt" name="电话13800001111"/></w:pict></w:r></w:p></w:hdr>';
  assert.throws(()=>compileTemplate(parseDocx(fixture(part,{'word/header1.xml':unsafe}))),{code:'RESIDUE'});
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
    ['date','成文日期',false,'user_only'],['note','附注',false,'user_only'],
    ['cc','抄送机关',false,'model'],['print_info','印发机关及日期',false,'user_only']
  ]);
  assert.equal(c.compileAudit.historicalResidue,0);
  assert.equal(c.bindings.anchors.filter(a=>a.key==='BODY_FLOW').length,1);
  assert.match(xml(previewDocument(c)),/待填：发文字号.*待填：签发人/);
  const {docx}=renderDocument({...c,fields:{red_head:'新机关',title:'新标题',doc_no:'新号',issuer_person:'李四',addressee:'各部门：'},bodyMarkdown:'新正文'});
  assert.match(xml(docx),/  新号.*<w:tab\/>.*签发人： .*<w:b\/>.*李四  /);
  assert.equal(textOf(parseXml(xml(docx))).replace(/\s/g,''),'新机关新号签发人：李四新标题各部门：新正文');
  assert.equal(xml(docx).match(/<w:sectPr/g).length,2);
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
  assert.deepEqual(c.manifest.fields.map(s=>s.key),['signer','date','title','cc','print_info']);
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
