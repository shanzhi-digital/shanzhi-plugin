import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {harness,assertLossless} from './test-support.js';
import {toToolOutput} from './tool-output.js';
import {readZip,writeZip} from './lib/zip.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {sha256} from './lib/common.js';
import {fixture,ns,run,p} from './fixtures.js';

test('exact surface, import summary without sample, realpath guard, unknown parameters and online errors',async t=>{
  const {call,filePath,tools,server,dir}=await harness(t);
  assert.deepEqual(Object.keys(tools),['gwt_import','gwt_list','gwt_prepare','gwt_render']);
  const draft=await call('gwt_import',{filePath});
  assert.equal(draft.kind,'gongwen-template-review');
  assert.ok(!draft.blocks && !draft.images);
  const wrong=join(dir,'sample.txt'),link=join(dir,'link.docx');
  await writeFile(wrong,await readFile(filePath));
  await symlink(wrong,link);
  assert.equal((await call('gwt_import',{filePath:link})).code,'BAD_FILE');
  for (const name of Object.keys(tools)) assert.equal((await call(name,{token:'abc'})).code,'INVALID_ARGUMENT');
  assert.equal((await call('gwt_list')).items[0].name,'通知模板');
  server.offline=true;
  for(const name of Object.keys(tools)) assert.equal((await call(name,name==='gwt_import'?{filePath}:{})).code,'NETWORK');
});
test('exact-name resolution, real candidates and no prose or samples in schema',async t=>{
  const {call,server}=await harness(t);
  server.detail.manifest.fields[0].sampleValue='旧文件';
  const job=await call('gwt_prepare',{templateName:'通知模板'});
  assert.equal(job.jobRevision,1);
  assert.equal(job.fields.length,6);
  assert.deepEqual(job.fields.filter(s=>s.policy==='user_only').map(s=>s.key),['doc_no','signer','date','print_info']);
  assert.doesNotMatch(JSON.stringify(job),/sampleValue|旧|cleanDocx|prototypes/);
  assert.equal((await call('gwt_prepare',{templateName:'找不到'})).candidates[0].id,server.item.id);
  server.items.push({...server.item,id:'other'});
  assert.equal((await call('gwt_prepare',{templateName:'通知模板'})).candidates.length,2);
  assert.equal((await call('gwt_prepare',{templateId:server.item.id})).version,1);
  assert.equal((await call('gwt_render')).candidates.length,2);
});
test('draft preservation, protected fields, revision conflict, human confirmation and pinned online re-render',async t=>{
  const {call,rpc,server,records}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
  for (const field of ['doc_no','成文日期','signer']) assert.equal((await call('gwt_render',{fields:{[field]:'擅填'}})).code,'USER_ONLY');
  assert.equal((await call('gwt_render',{fields:{未知:'x'}})).code,'UNKNOWN_FIELD');
  assert.equal((await call('gwt_render',{bodyMarkdown:'x'.repeat(60001)})).code,'BAD_BODY');
  const waiting=await call('gwt_render',{fields:{公文标题:'本次安排',addressee:'各部门：'},bodyMarkdown:'# 落实\n请办理。'});
  assert.equal(waiting.status,'WAITING_USER');
  assert.ok(waiting.draftPreserved);
  assert.equal(waiting.missing.length,3);
  assert.equal((await call('gwt_render',{jobId})).code,'REVISION_CONFLICT');
  assert.equal((await call('gwt_render',{jobId,expectedRevision:1})).code,'REVISION_CONFLICT');
  assert.equal((await call('gwt_render',{jobId,expectedRevision:2},'another')).code,'NOT_FOUND');
  assert.equal((await rpc.getWritingJob(jobId)).fields.title,'本次安排');
  const result=assertLossless(await rpc.submitSupplementAndRender(jobId,2,{doc_no:'新发〔2026〕1号',date:'2026年1月5日',signer:'新单位',title:'人工标题'},'','s'));
  assert.equal(result.status,'GENERATED');
  assert.equal(records[0].data.turn,3);
  assert.match(readZip(await readFile(result.outputPath)).get('word/document.xml').toString(),/人工标题.*落实.*请办理/);
  assert.equal((await call('gwt_render',{expectedRevision:3,fields:{title:'覆盖'}})).code,'USER_ONLY');
  const update={jobId,expectedRevision:3,fields:{title:null,主送机关:'全体同事：'}};
  server.item.currentVersion=2;
  server.offline=true;
  assert.equal((await call('gwt_render',update)).code,'NETWORK');
  server.offline=false;
  server.badHash=true;
  assert.equal((await call('gwt_render',update)).code,'HASH_MISMATCH');
  server.badHash=false;
  const output=await call('gwt_render',update);
  // 校验失败的那次已把新内容收进任务，占了修订 4。
  assert.equal(output.jobRevision,5);
  assert.equal(output.version,1);
  assert.match(readZip(await readFile(output.outputPath)).get('word/document.xml').toString(),/人工标题.*全体同事.*请办理/);
  assert.equal(server.calls.filter(c=>c.pathname.endsWith('/versions/1/clean-docx')).length,3);
  assert.ok(server.calls.every(c=>c.method==='GET'));
});
test('lossless output normalizes sparse arrays, cycles, numeric and object edge cases',()=>{
  const item={a:undefined,b:[,undefined,-0,Infinity,NaN,1n]};
  item.self=item;
  assert.deepEqual(assertLossless(toToolOutput(item)),{b:[null,null,0,null,null,'1'],self:null});
});
test('missing body can be supplied once by the user and stays protected',async t=>{
  const {call,rpc}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
  const waiting=await call('gwt_render',{jobId,fields:{title:'试验',addressee:'部门：'}});
  assert.ok(waiting.missing.some(s=>s.key==='bodyMarkdown'));
  const result=await rpc.submitSupplementAndRender(jobId,2,{doc_no:'文号',date:'日期',signer:'单位',bodyMarkdown:'人工正文。'},'','s');
  assert.equal(result.status,'GENERATED');
  assert.equal((await call('gwt_render',{jobId,expectedRevision:3,bodyMarkdown:'覆盖'})).code,'USER_ONLY');
});
test('restricted SDT keeps an overlapping explicit tag human-only through review, upload and rendering',async t=>{
  const {call,filePath,rpc,server}=await harness(t);
  await writeFile(filePath,fixture('<w:p><w:sdt><w:sdtPr><w:tag w:val="发文字号"/></w:sdtPr><w:sdtContent>'+
    run('{{编')+run('号}}')+'</w:sdtContent></w:sdt></w:p>'));
  const {draftId}=await call('gwt_import',{filePath});
  const card=assertLossless(await rpc.getImportDraft(draftId,1,10));
  assert.ok(card.warnings.some(w=>w.includes('发文字号') && w.includes('编号') && w.includes('核对')));
  const [block]=card.blocks;
  assert.equal(block.slots[0].policy,'user_only');
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:block.id,policy:'model'}]});
  const {cleanHash}=await rpc.previewImportDraft(draftId,2);
  await rpc.confirmImportDraft(draftId,2,cleanHash,'s');
  const [{metadata,bytes}]=server.uploads;
  Object.assign(server.detail,metadata);
  server.cleanDocx=bytes;
  const {jobId,fields}=await call('gwt_prepare',{templateId:server.item.id});
  assert.equal(fields.length,1);
  const [{key,policy}]=fields;
  assert.equal(policy,'user_only');
  assert.equal((await call('gwt_render',{jobId,fields:{[key]:'擅填'}})).code,'USER_ONLY');
  const waiting=await call('gwt_render',{jobId});
  assert.equal(waiting.status,'WAITING_USER');
  const result=assertLossless(await rpc.submitSupplementAndRender(jobId,waiting.jobRevision,{[key]:'新发〔2026〕1号'},'','s'));
  assert.equal(result.status,'GENERATED');
  assert.match(readZip(await readFile(result.outputPath)).get('word/document.xml').toString(),/新发〔2026〕1号/);
});

test('a lost column name shows on the local card and never in what the model reads or what is uploaded',async t=>{
  // 名称里可能带着具体的单位或项目。
  const secret='示例开发区二期项目部负责人签字',{call,filePath,rpc,server,records}=await harness(t),seen=[],ask=async(...a)=>{const value=await call(...a);seen.push(value);return value;};
  await writeFile(filePath,fixture([p('关于开展示例工作的通知','<w:pPr><w:jc w:val="center"/></w:pPr>'),p('各示例单位：'),p('为做好示例工作，现将有关事项通知如下，请各示例单位结合实际认真执行，并按时报送落实情况。'),p('示例市教育局'),p('2023年11月8日'),p(secret+'：')].join('')));
  const {draftId}=await ask('gwt_import',{filePath}),{draftRevision}=await rpc.getImportDraft(draftId,1,10);
  const {cleanHash,layout}=await rpc.previewImportDraft(draftId,draftRevision);
  assert.ok(layout.issues.some(x=>x.text.includes('没有放进模板') && x.text.includes(secret)));
  await rpc.confirmImportDraft(draftId,draftRevision,cleanHash,'s');
  const [{metadata,bytes}]=server.uploads;
  Object.assign(server.detail,metadata); server.cleanDocx=bytes;
  await ask('gwt_list');
  const {jobId}=await ask('gwt_prepare',{templateId:server.item.id});
  const made=await ask('gwt_render',{jobId,fields:{title:'关于工作的通知'},bodyMarkdown:'正文。'});
  assert.ok(!['ERROR'].includes(made.status),JSON.stringify(made));
  const uploaded=[...readZip(bytes)].map(([,data])=>data.toString()).join('');
  for(const text of [JSON.stringify(seen),JSON.stringify(metadata),JSON.stringify(records),uploaded]) assert.doesNotMatch(text,/示例开发区|二期项目部/);
});

test('a label equal to another field key never blocks filling either field by key',async t=>{
  const {call,rpc,filePath,server}=await harness(t);
  await writeFile(filePath,fixture(p('{{标题}}')+p('{{正文}}')+p('{{日期}}')));
  const {draftId}=await call('gwt_import',{filePath});
  const {fieldSummary}=await rpc.getImportDraft(draftId,1,10);
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:fieldSummary.find(s=>s.key==='title').id,label:'date'}]});
  const {cleanHash}=await rpc.previewImportDraft(draftId,2);
  await rpc.confirmImportDraft(draftId,2,cleanHash,'s');
  Object.assign(server.detail,server.uploads[0].metadata);
  server.cleanDocx=server.uploads[0].bytes;
  const {jobId,fields}=await call('gwt_prepare',{templateId:server.item.id});
  assert.deepEqual(fields.map(s=>[s.key,s.label]),[['title','date'],['date','成文日期']]);
  const result=await rpc.submitSupplementAndRender(jobId,1,{title:'关于工作的通知',date:'2026年8月1日',bodyMarkdown:'正文。'},'','s');
  assert.equal(result.status,'GENERATED');
  const {fields:filled}=await rpc.getWritingJob(jobId);
  assert.deepEqual([filled.title,filled.date],['关于工作的通知','2026年8月1日']);
  // 键匹配不到时仍按唯一名称认，两处同名的不猜。
  assert.equal((await rpc.submitSupplementAndRender(jobId,2,{成文日期:'2026年8月2日'},'','s')).status,'GENERATED');
  assert.equal((await rpc.getWritingJob(jobId)).fields.date,'2026年8月2日');
  server.detail.manifest.fields[1].label='date';
  const again=await call('gwt_prepare',{templateId:server.item.id});
  await assert.rejects(rpc.submitSupplementAndRender(again.jobId,1,{成文日期:'x'},'','s'),{code:'UNKNOWN_FIELD'});
});

test('a required field that only sits in an unused header is named on the result, never reported as fine',async t=>{
  const {call,rpc,server}=await harness(t), header='<w:hdr '+ns+'>'+p('{{登记机关}}')+'</w:hdr>', rel='<Relationship Id="hd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>';
  const made=compileTemplate(parseDocx(fixture(p('{{标题}}')+p('{{正文}}'),{'word/header1.xml':header},rel))), key=made.manifest.fields.find(f=>f.label==='登记机关').key;
  // 旧版保存的模板：页眉还在包里，没有哪一节引用它。
  const files=readZip(made.cleanDocx), main='word/document.xml';
  files.set(main,Buffer.from(files.get(main).toString().replace(/<w:headerReference[^>]*>/,'')));
  const old=writeZip(files), generate=async cleanDocx=>{
    Object.assign(server.detail,{manifest:made.manifest,bindings:made.bindings,prototypes:made.prototypes,cleanHash:sha256(cleanDocx)});
    server.cleanDocx=cleanDocx;
    const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
    return (await rpc.submitSupplementAndRender(jobId,1,{title:'标题',[key]:'新办公室',bodyMarkdown:'正文。'},'','s')).audit;
  };
  const audit=await generate(old);
  // 本机没有渲染引擎时照样查得出来。
  assert.equal(audit.layout.status,'review');
  assert.match(audit.layout.issues.map(n=>n.text).join(),/「登记机关」.*成品里看不到.*重新导入/);
  const fine=await generate(made.cleanDocx);
  assert.deepEqual(fine.layout,{status:'unchecked',issues:[]});
});

test('renaming an existing slot to secret_level prevents model writes through the original key',async t=>{
  const {call,rpc,filePath,server}=await harness(t);
  await writeFile(filePath,fixture(p('{{事项}}')));
  const {draftId}=await call('gwt_import',{filePath});
  const [item]=(await rpc.getImportDraft(draftId,1,10)).fieldSummary;
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:item.id,label:'secret_level',policy:'model'}]});
  const [renamed]=(await rpc.getImportDraft(draftId,1,10)).fieldSummary;
  assert.deepEqual([renamed.key,renamed.label,renamed.policy,renamed.required],[item.key,'secret_level','user_only',true]);
  const {cleanHash}=await rpc.previewImportDraft(draftId,2);
  await rpc.confirmImportDraft(draftId,2,cleanHash,'s');
  Object.assign(server.detail,server.uploads[0].metadata);
  server.cleanDocx=server.uploads[0].bytes;
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  assert.equal((await call('gwt_render',{jobId,fields:{[item.key]:'擅填'}})).code,'USER_ONLY');
});

test('header aliases stay optional and human-only from import to model and human render',async t=>{
  const {call,filePath,rpc,server}=await harness(t);
  const labels=['份 号：','密级','密级和保密期限','密 级 与 保 密 期 限','保密期限','紧急程度','缓急','缓急程度'];
  await writeFile(filePath,fixture(labels.map(label=>p('{{'+label+'}}')).join('')+p('{{标题}}')));
  const {draftId}=await call('gwt_import',{filePath});
  const {fieldSummary}=assertLossless(await rpc.getImportDraft(draftId,1,20));
  assert.deepEqual(fieldSummary.slice(0,-1).map(s=>s.key),['copy_no','secret_level','secret_level','secret_level',
    'secret_level','urgency','urgency','urgency']);
  assert.ok(fieldSummary.slice(0,-1).every(s=>s.policy==='user_only' && !s.required));
  const {cleanHash}=await rpc.previewImportDraft(draftId,1);
  await rpc.confirmImportDraft(draftId,1,cleanHash,'s');
  const [{metadata,bytes}]=server.uploads;
  Object.assign(server.detail,metadata);
  server.cleanDocx=bytes;
  const {jobId,bodyGuide}=await call('gwt_prepare',{templateId:server.item.id});
  assert.deepEqual(bodyGuide.userOnlyFields,['copy_no','secret_level','urgency']);
  for(const key of [...bodyGuide.userOnlyFields,'份号','密级和保密期限','紧急程度']){
    assert.equal((await call('gwt_render',{jobId,fields:{[key]:'擅填'}})).code,'USER_ONLY');
  }
  const result=await call('gwt_render',{jobId,fields:{title:'新通知'}});
  assert.equal(result.status,'GENERATED');
  const manual=await rpc.submitSupplementAndRender(jobId,result.jobRevision,{copy_no:'000123',secret_level:'秘密★2年',urgency:'平急'},'','s');
  assert.match(readZip(await readFile(manual.outputPath)).get('word/document.xml').toString(),/000123.*秘密★2年.*平急.*新通知/);
});

test('body guide mirrors field permissions and available styles and gives precise validation errors',async t=>{
  const {call,server}=await harness(t);
  server.detail.manifest.maxHeadingLevel=1;
  const {jobId,bodyGuide}=await call('gwt_prepare',{templateName:'通知模板'});
  assert.deepEqual(bodyGuide,{outline:'缘由、事项、要求',tone:'正式、准确、简洁',maxHeadingLevel:1,hasBody:true,
    availableStyles:Object.keys(JSON.parse(server.detail.prototypes)),maxParagraphs:2000,
    modelFields:['title','addressee'],userOnlyFields:['doc_no','signer','date','print_info']});
  // 来样分章分条的，说清每一级写什么；标题只写了编号的退回去。
  const kept=server.detail.prototypes;
  server.detail.prototypes=JSON.stringify({...JSON.parse(kept),h1:{...JSON.parse(kept).h1,count:'章'}});
  const parted=await call('gwt_prepare',{templateName:'通知模板'});
  assert.equal(parted.bodyGuide.levels['#'],'写这一章的名称，编号自动加「第几章」');
  assert.equal((await call('gwt_render',{jobId:parted.jobId,bodyMarkdown:'# 第一章\n正文。'})).code,'BAD_BODY');
  server.detail.prototypes=kept;
  for(const title of ['标题\n换行','字'.repeat(501),'{{标记}}']){
    const error=await call('gwt_render',{jobId,fields:{title}});
    assert.equal(error.code,'BAD_VALUE');
    assert.equal(error.message,'字段「公文标题」不符合要求（单行上限 500 字且不可换行，多行上限 8000 字，且不可含模板标记）。');
  }
  const error=await call('gwt_render',{jobId,bodyMarkdown:'段落\n'.repeat(2001)});
  assert.equal(error.code,'BAD_BODY');
  assert.equal(error.message,'正文段落数超过上限 2000 段，请合并精简后重试。');
  server.detail.manifest.flow=false;
  server.detail.prototypes={};
  const guide=(await call('gwt_prepare',{templateName:'通知模板'})).bodyGuide;
  assert.deepEqual(guide,{...bodyGuide,outline:'仅填字段',maxHeadingLevel:0,hasBody:false,availableStyles:[]});
});

test('generated jobs allow human completion of optional fields and later changes to protected body',async t=>{
  const {call,rpc,server}=await harness(t);
  for(const field of server.detail.manifest.fields) if(field.policy==='user_only') field.required=false;
  const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
  const first=await call('gwt_render',{jobId,fields:{title:'通知',addressee:'各单位'},bodyMarkdown:'原稿'});
  assert.equal(first.status,'WAITING_USER');
  assert.deepEqual(first.missing.map(s=>[s.key,s.required]),[['signer',false],['date',false]]);
  const before=assertLossless(await rpc.getWritingJob(jobId));
  assert.deepEqual(before.unconfirmed,['signer','date']);
  assert.equal(before.hasBody,true);
  assert.equal(before.bodyMarkdown,'原稿');
  assert.deepEqual(before.missing,[]);
  await rpc.submitSupplementAndRender(jobId,2,{date:'2026年8月1日',signer:'市政府',bodyMarkdown:'人工修订'},'','s');
  const job=await rpc.getWritingJob(jobId);
  assert.ok(job.protected.includes('bodyMarkdown'));
  assert.equal(job.bodyMarkdown,'人工修订');
  assert.equal((await call('gwt_render',{jobId,expectedRevision:3,bodyMarkdown:'替换'})).code,'USER_ONLY');
  const final=await rpc.submitSupplementAndRender(jobId,3,{bodyMarkdown:'人工定稿'},'','s');
  assert.equal(final.jobRevision,4);
  assert.match(readZip(await readFile(final.outputPath)).get('word/document.xml').toString(),/人工定稿.*市政府.*2026年8月1日/);
});
