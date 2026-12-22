import test from 'node:test';
import {writeFile,symlink} from 'node:fs/promises';
import {harness} from './test-support.js';
import assert from 'node:assert/strict';
import {trackA,trackB,trackC,fixture,p,ns,run,hiddenSample} from './fixtures.js';
import {parseDocx,MAIN} from './lib/ooxml-parser.js';
import {compileTemplate,auditPackage} from './lib/ooxml-compiler.js';
import {renderDocument,previewDocument,sampleValueForSlot} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
import {all,child,parseXml,textOf} from './lib/xml.js';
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
  const previewText=textOf(parseXml(xml(previewDocument(c))));
  ['示例市人民政府文件','示例政发〔2026〕12号','张明','关于开展重点工作专项督查的通知',
    '各县（区）人民政府，市政府各部门：','示例市人民政府办公室','2026年5月18日','（此件公开发布）',
    '抄送：市委各部门，市人大常委会办公室。','示例市人民政府办公室　2026年5月18日印发']
    .forEach((value,i)=>assert.ok(previewText.includes('①②③④⑤⑥⑦⑧⑨⑩'[i]+' '+value),value));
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
    assert.deepEqual(paragraphs.map(p=>all(p,'w:pStyle')[0].attrs['w:val']),['Title','Body','Level1','Level2','Body','Body','Body']);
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
  for(const part of [MAIN,...Object.keys(extra)]) assert.match(xml(clean,part),/w:highlight.*ABCDEF/);
  assert.match(xml(marked,'word/footer2.xml'),/w:highlight.*ABCDEF/);
  const final=renderDocument({...c,fields,bodyMarkdown},false).docx;
  assert.deepEqual(c.cleanDocx,original);
  assert.match(xml(c.cleanDocx),/w:rFonts[^>]+仿宋_GB2312[^>]*\/><w:b\/>[^<]*.*<w:t>⟦GWT:BODY_FLOW⟧/);
  for(const bytes of [c.cleanDocx,final]){
    assert.doesNotMatch(data(bytes),/专项督查|2026年5月18日|【正文示例】|[①-⑫]|E8F1FE|FEF3C7/);
    for(const part of [MAIN,...Object.keys(extra)]){
      for(const r of all(parseXml(xml(bytes,part)),'w:r')) assert.ok(child(child(r,'w:rPr'),'w:rFonts'));
      assert.ok(xml(bytes,part).includes(part==='word/styles.xml'?font.replace('仿宋_GB2312','方正小标宋简体'):font));
      assert.match(xml(bytes,part),/w:highlight w:val="yellow".*ABCDEF/);
    }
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
  assert.deepEqual(rows.map(b=>b.disposition),['REVIEW','REVIEW','FIELD','KEEP','KEEP','KEEP']);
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
  const c=compileTemplate(parseDocx(fixture(p('正文：{{正文}}（请立即执行）'))));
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
  assert.deepEqual(afterTable.blocks.slice(-2).map(b=>b.disposition),['REVIEW','REVIEW']);
  const split=parseDocx(fixture(p('{{正文}}')+p('中间文字')+p(' ')+p('','<w:pPr><w:sectPr/></w:pPr>')+p('{{正文}}')));
  split.blocks[1].disposition='KEEP';
  assert.throws(()=>compileTemplate(split),{code:'BAD_FLOW'});
  split.blocks[1].disposition='REMOVE';
  assert.equal(compileTemplate(split).bindings.anchors.length,1);
});

test('first nonempty run supplies FLOW font and size, pale colors darken only on annotated slots',()=>{
  const props='<w:rPr><w:rFonts w:eastAsia="仿宋"/><w:color w:val="FFFFFF" w:themeColor="background1"/>'+
    '<w:sz w:val="38"/><w:highlight w:val="yellow"/><w:shd w:fill="000080"/></w:rPr>';
  const c=compileTemplate(parseDocx(fixture('<w:p>'+run('固定 {{标题}}',props)+'</w:p><w:p><w:r><w:t/></w:r>'+
    run('{{正文}}',props.replace('FFFFFF','EAEAEA'))+'</w:p>')));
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
  assert.deepEqual(all(parseXml(xml(docx)),'w:p').map(textOf),['各单位、市财政局','各单位：','各单位']);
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
  const c=compileTemplate(parseDocx(fixture(p('抄送：{{cc}}。')+p('分送：{{cc}}')+p('{{cc}}.')+p('另发：{{cc}}（存档）'))));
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
