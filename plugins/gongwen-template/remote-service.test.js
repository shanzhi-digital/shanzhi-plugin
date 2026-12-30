import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {readFile,stat,access,writeFile,realpath,rename,symlink} from 'node:fs/promises';
import {harness,assertLossless} from './test-support.js';
import {hiddenSample,fixture,p,run} from './fixtures.js';
import {createStore} from './lib/state-store.js';
import {readZip} from './lib/zip.js';

async function rpcHarness(t,options={}){
  let ctx;
  const methods=[];
  const typert={TypertRemoteService:class {constructor(c,name){assert.equal(name,'gongwenTemplate');ctx=c;}},
    Remote(fn,context){assert.equal(fn.name,context.name);methods.push(fn.name);context.addInitializer(()=>{});},
    RemoteError:class extends Error { constructor(code,message){super(message);this.code=code;} }};
  const host=await harness(t,{typert,...options});
  assert.equal(methods.length,15);
  return {...host,ctx};
}
test('draft summary includes all pages, all slots and only active fields',async t=>{
  const {call,filePath,rpc}=await rpcHarness(t);
  await writeFile(filePath,fixture(p('单独核对')+p(' ')+p('{{标题}} {{日期}}')+p('{{正文}}')));
  const {draftId}=await call('gwt_import',{filePath});
  const page=assertLossless(await rpc.getImportDraft(draftId,1,1));
  assert.equal(page.total,4);
  assert.equal(page.blocks.length,1);
  assert.equal(page.reviewCount,1);
  assert.equal(page.blankCount,1);
  assert.equal(page.flowCount,1);
  assert.equal(page.keepCount,0);
  assert.equal(page.removeCount,0);
  assert.deepEqual(page.fieldSummary,[
    {id:'b3',key:'title',label:'公文标题',required:true,policy:'model',index:1,sample:'关于开展重点工作专项督查的通知'},
    {id:'b3',key:'date',label:'成文日期',required:true,policy:'user_only',index:2,sample:'2026年5月18日'}
  ]);
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:'b1',disposition:'KEEP'},{id:'b3',disposition:'REMOVE'}]});
  const updated=await rpc.getImportDraft(draftId,2,1);
  assert.equal(updated.reviewCount,0);
  assert.equal(updated.blankCount,1);
  assert.equal(updated.keepCount,1);
  assert.equal(updated.removeCount,1);
  assert.deepEqual(updated.fieldSummary,[]);
});
test('openDocument accepts only a live preview ID and its owning session',async t=>{
  const opened=[];
  const {call,filePath,rpc}=await rpcHarness(t,{openExternal:path=>opened.push(path)});
  const {draftId}=await call('gwt_import',{filePath});
  const open=()=>rpc.openDocument('preview',draftId,null,'s');
  await assert.rejects(open(),{code:'NOT_FOUND',message:'请先生成预览或成品文档。'});
  const {previewPath}=await rpc.previewImportDraft(draftId,1);
  for(const id of ['other',' ',undefined]) await assert.rejects(rpc.openDocument('preview',draftId,null,id),{code:'NOT_FOUND'});
  await assert.rejects(rpc.openDocument('forged',draftId,null,'s'),{code:'INVALID_ARGUMENT'});
  await assert.rejects(rpc.openDocument('preview',' ',null,'s'),{code:'INVALID_ARGUMENT'});
  for(const id of ['missing',filePath,previewPath]) await assert.rejects(rpc.openDocument('preview',id,null,'s'),{code:'NOT_FOUND'});
  await assert.rejects(rpc.openDocument('output',draftId,null,'s'),{code:'NOT_FOUND'});
  const path=await realpath(previewPath);
  assert.deepEqual(assertLossless(await open()),{opened:true,path});
  await rpc.updateImportDraft(draftId,1,{name:'更新'});
  await assert.rejects(open(),{code:'NOT_FOUND'});
  assert.deepEqual(opened,[path]);
});
test('openDocument opens the generated output only for the bound account and session',async t=>{
  const opened=[];
  const {call,rpc,server}=await rpcHarness(t,{openExternal:async path=>opened.push(path)});
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const open=()=>rpc.openDocument('output',jobId,null,'s');
  await assert.rejects(open(),{code:'NOT_FOUND'});
  const values={title:'标题',date:'日期',signer:'落款',doc_no:'文号',addressee:'部门',bodyMarkdown:'正文'};
  const {outputPath}=await rpc.submitSupplementAndRender(jobId,1,values,'','s');
  const path=await realpath(outputPath);
  await assert.rejects(rpc.openDocument('output',jobId,null,'other'),{code:'NOT_FOUND'});
  assert.deepEqual(assertLossless(await open()),{opened:true,path});
  server.accountId='22';
  await assert.rejects(open(),{code:'ACCOUNT_CHANGED'});
  assert.deepEqual(opened,[path]);
});
test('openDocument masks launch errors and rejects missing or redirected files',async t=>{
  let launches=0;
  const {call,filePath,rpc}=await rpcHarness(t,{openExternal(){launches++;throw Error('private');}});
  const {draftId}=await call('gwt_import',{filePath});
  const {previewPath}=await rpc.previewImportDraft(draftId,1);
  const open=()=>rpc.openDocument('preview',draftId,null,'s');
  await assert.rejects(open(),{code:'OPEN_FAILED',message:'未能唤起本机 Word/WPS，请使用右侧预览或手动打开文件路径。'});
  await rename(previewPath,previewPath+'.txt');
  await assert.rejects(open(),{code:'NOT_FOUND'});
  await symlink(previewPath+'.txt',previewPath);
  await assert.rejects(open(),{code:'NOT_FOUND'});
  assert.equal(launches,1);
});
function cordisProxy(service){
  return new Proxy(service,{get(target,key,receiver){
    return key===Symbol.for('cordis.original') ? target : Reflect.get(target,key,receiver);
  }});
}
test('import survives fresh Cordis account and session proxies through preview and confirmation',async t=>{
  const {ctx,call,filePath,server,rpc,sessions,records}=await rpcHarness(t);
  const get=ctx.get, getSession=sessions.get;
  ctx.get=key=>key==='deepseekAccount'?cordisProxy(get(key)):get(key);
  sessions.get=id=>id==='s'?cordisProxy(getSession(id)):null;
  const {draftId,draftRevision}=await call('gwt_import',{filePath});
  const draft=await rpc.getImportDraft(draftId,1,10);
  assert.equal(draft.draftId,draftId);
  const preview=await rpc.previewImportDraft(draftId,draftRevision);
  const saved=await rpc.confirmImportDraft(draftId,draftRevision,preview.cleanHash,'s');
  assert.equal(saved.status,'SAVED');
  assert.equal(server.uploads.length,1);
  assert.equal(server.uploads[0].method,'POST');
  assert.equal(server.uploads[0].metadata.cleanHash,preview.cleanHash);
  assert.equal(records.length,1);
});
test('missing or replaced sessions cannot confirm a draft with the same session ID',async t=>{
  const {call,filePath,server,rpc,sessions}=await harness(t);
  const original=sessions.get('s');
  sessions.get=()=>cordisProxy(original);
  const {draftId}=await call('gwt_import',{filePath});
  const {cleanHash}=await rpc.previewImportDraft(draftId,1);
  for(const session of [null,cordisProxy({...original})]){
    sessions.get=()=>session;
    await assert.rejects(rpc.confirmImportDraft(draftId,1,cleanHash,'s'),{code:'NOT_FOUND'});
  }
  assert.equal(server.uploads.length,0);
});
test('RPC binary decoration, page and image decisions, preview bound to hash, revision and session, idempotent POST',async t=>{
  const {call,filePath,server,rpc,records,sessions}=await rpcHarness(t);
  const source=await readFile(filePath);
  const {draftId:id}=await call('gwt_import',{filePath});
  const page=assertLossless(await rpc.getImportDraft(id,1,4));
  assert.equal(page.blocks.length,4);
  assert.equal(page.images.length,2);
  assert.ok(page.images.every(i=>!i.keep));
  const first=await rpc.previewImportDraft(id,1);
  await rpc.updateImportDraft(id,1,{name:'通知',docType:'通知',summary:'通用',images:[{id:page.images.find(i=>i.placement==='header').id,keep:true}],
    blocks:[{id:page.blocks[3].id,label:'文稿标题',required:true}]});
  await assert.rejects(access(first.previewPath));
  await assert.rejects(rpc.confirmImportDraft(id,1,first.cleanHash,'s'),{code:'REVISION_CONFLICT'});
  await assert.rejects(rpc.confirmImportDraft(id,2,first.cleanHash,'s'),{code:'HASH_MISMATCH'});
  const preview=await rpc.previewImportDraft(id,2);
  assert.notEqual(preview.cleanHash,first.cleanHash);
  await assert.rejects(rpc.confirmImportDraft(id,2,'bad','s'),{code:'HASH_MISMATCH'});
  sessions.activeSessionId='other';
  await assert.rejects(rpc.confirmImportDraft(id,2,preview.cleanHash,'s'),{code:'NOT_FOUND'});
  sessions.activeSessionId='s';
  assert.equal(server.uploads.length,0);
  const saved=await rpc.confirmImportDraft(id,2,preview.cleanHash,'s');
  assert.equal(saved.status,'SAVED');
  await assert.rejects(access(preview.previewPath));
  assert.deepEqual(await rpc.confirmImportDraft(id,2,preview.cleanHash,'s'),saved);
  assert.equal(server.uploads.length,1);
  const {metadata,bytes}=server.uploads[0];
  assert.equal(metadata.cleanHash,preview.cleanHash);
  assert.match(metadata.clientRequestId,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  assert.doesNotMatch(JSON.stringify(metadata),/historical|旧|原文|sampleValue|accountId|userId|13800001111/);
  assert.ok(readZip(bytes).has('word/media/image1.png'));
  assert.equal(records.length,1);
  assert.deepEqual(await readFile(filePath),source);
});
test('PUT and DELETE carry expectedVersion, no accidental creation or deletion',async t=>{
  const {call,filePath,server,rpc}=await harness(t);
  const status=await rpc.getStatus();
  assert.equal(status.accountId,'21');
  const {draftId}=await call('gwt_import',{filePath});
  const id=server.item.id;
  await rpc.updateImportDraft(draftId,1,{overwriteTemplateId:id});
  const preview=await rpc.previewImportDraft(draftId,2);
  await rpc.confirmImportDraft(draftId,2,preview.cleanHash,'s');
  assert.equal(server.uploads[0].method,'PUT');
  assert.equal(server.uploads[0].metadata.expectedVersion,1);
  await assert.rejects(rpc.deleteTemplate(id,2),{code:'REVISION_CONFLICT'});
  await rpc.deleteTemplate(id,1);
  assert.equal(server.calls.at(-1).search,'?expectedVersion=1');
});
test('cancel and account change remove previews, drafts and jobs, never the original',async t=>{
  const {call,filePath,rpc,account}=await harness(t);
  for (const cancel of [true,false]){
    const {draftId}=await call('gwt_import',{filePath});
    const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
    const preview=await rpc.previewImportDraft(draftId,1);
    if(cancel) await rpc.cancelImportDraft(draftId);
    else account.switch();
    await assert.rejects(access(preview.previewPath));
    await access(filePath);
    await assert.rejects(rpc.getImportDraft(draftId,1,10));
    if(!cancel) await assert.rejects(rpc.getWritingJob(jobId));
  }
});
test('account mismatch invalidates local state even without notification',async t=>{
  const {call,filePath,rpc,server}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath});
  server.accountId='22';
  await assert.rejects(rpc.getImportDraft(draftId,1,10),{code:'ACCOUNT_CHANGED'});
  await assert.rejects(rpc.getImportDraft(draftId,1,10),{code:'NOT_FOUND'});
});
test('offline cancellation and expiry discard only generated previews',async t=>{
  const {call,filePath,rpc,server}=await harness(t,{ttlMs:500});
  const first=await call('gwt_import',{filePath});
  const p=await rpc.previewImportDraft(first.draftId,1);
  server.offline=true;
  await rpc.cancelImportDraft(first.draftId);
  await assert.rejects(access(p.previewPath));
  server.offline=false;
  const next=await call('gwt_import',{filePath});
  const q=await rpc.previewImportDraft(next.draftId,1);
  await new Promise(resolve=>setTimeout(resolve,1100));
  await assert.rejects(access(q.previewPath));
  await assert.rejects(rpc.getImportDraft(next.draftId,1,10),{code:'NOT_FOUND'});
  await access(filePath);
});
test('failure after upload uses identical idempotency key on retry',async t=>{
  const {call,filePath,rpc,server}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath});
  const {cleanHash}=await rpc.previewImportDraft(draftId,1);
  const push=server.uploads.push.bind(server.uploads);
  server.uploads.push=item=>{push(item);throw Error('response interrupted');};
  await assert.rejects(rpc.confirmImportDraft(draftId,1,cleanHash,'s'),{code:'NETWORK'});
  server.uploads.push=push;
  await rpc.confirmImportDraft(draftId,1,cleanHash,'s');
  assert.deepEqual(server.uploads[0],server.uploads[1]);
});
test('upload contains only the visible slot and no hidden history or descriptive metadata',async t=>{
  const {call,filePath,server,rpc}=await harness(t);
  await writeFile(filePath,hiddenSample());
  const {draftId}=await call('gwt_import',{filePath});
  const preview=await rpc.previewImportDraft(draftId,1);
  assert.equal(preview.compileAudit.historicalResidue,0);
  await rpc.confirmImportDraft(draftId,1,preview.cleanHash,'s');
  const [{metadata,bytes}]=server.uploads;
  assert.equal(metadata.bindings.anchors.length,1);
  const parts=[...readZip(bytes).values()].map(b=>b.toString());
  assert.doesNotMatch(JSON.stringify(metadata)+parts.join(''),/旧|13800001111|tblDescription|tblCaption|vanish/);
});
test('write RPCs require a matching caller even when old sessions still exist',async t=>{
  const {call,filePath,server,rpc,sessions,records}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath});
  const {cleanHash}=await rpc.previewImportDraft(draftId,1);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const values={title:'标题',date:'日期',signer:'落款',doc_no:'文号',addressee:'部门',bodyMarkdown:'正文'};
  const confirm=id=>rpc.confirmImportDraft(draftId,1,cleanHash,id);
  const submit=id=>rpc.submitSupplementAndRender(jobId,1,values,'',id);
  for(const [active,caller] of [[undefined,undefined],[undefined,'other'],['s','other'],['other','s'],['s',undefined]]){
    sessions.activeSessionId=active;
    await assert.rejects(confirm(caller),{code:'NOT_FOUND'});
    await assert.rejects(submit(caller),{code:'NOT_FOUND'});
  }
  delete sessions.activeSessionId;
  sessions.currentSessionId=()=>'other';
  await assert.rejects(confirm('s'),{code:'NOT_FOUND'});
  await assert.rejects(submit('s'),{code:'NOT_FOUND'});
  delete sessions.currentSessionId;
  assert.equal(server.uploads.length,0);
  assert.equal(records.length,0);
  assert.equal((await rpc.getWritingJob(jobId)).jobRevision,1);
  assert.equal((await confirm('s')).status,'SAVED');
  assert.equal((await submit('s')).status,'GENERATED');
});

test('preview modes share one clean master and repeated field keys share one badge across parts',async t=>{
  const {call,filePath,rpc,server}=await rpcHarness(t);
  const {draftId}=await call('gwt_import',{filePath});
  const page=assertLossless(await rpc.getImportDraft(draftId,1,2));
  const titles=page.fieldSummary.filter(f=>f.key==='title');
  assert.equal(titles.length,3);
  assert.ok(titles.every(f=>f.index===2 && f.sample==='关于开展重点工作专项督查的通知'));
  assert.deepEqual(page.fieldSummary.map(f=>f.index),[1,2,3,4,5,6,2,2]);
  const preview=async mode=>assertLossless(await rpc.previewImportDraft(draftId,1,mode));
  const initial=await preview(null);
  assert.equal(initial.mode,'annotated');
  const marked=await preview('annotated');
  assert.equal(marked.mode,'annotated');
  assert.equal(marked.draftRevision,1);
  const parts=readZip(await readFile(marked.previewPath));
  for(const f of page.fieldSummary) assert.ok(parts.get(f.id===titles[1].id||f.id===titles[2].id?'word/header1.xml':'word/document.xml')
    .toString().includes('①②③④⑤⑥'[f.index-1]+' '+f.sample));
  const clean=await preview('clean');
  assert.equal(clean.mode,'clean');
  assert.equal(clean.cleanHash,marked.cleanHash);
  assert.deepEqual(clean.compileAudit,marked.compileAudit);
  assert.notEqual(clean.previewPath,marked.previewPath);
  await assert.rejects(access(marked.previewPath));
  await assert.rejects(preview('invalid'),{code:'INVALID_ARGUMENT'});
  const xml=readZip(await readFile(clean.previewPath)).get('word/document.xml').toString();
  assert.match(xml,/关于开展重点工作专项督查的通知.*特此通知/);
  assert.doesNotMatch(xml,/①|【正文示例】|w:shd/);
  assert.equal(server.uploads.length,0);
  const saved=await rpc.confirmImportDraft(draftId,1,marked.cleanHash,'s');
  assert.equal(saved.status,'SAVED');
  assert.equal(saved.cleanHash,clean.cleanHash);
  const master=readZip(server.uploads[0].bytes).get('word/document.xml').toString();
  assert.match(master,/⟦GWT:BODY_FLOW⟧/);
  assert.doesNotMatch(master,/专项督查|特此通知|【正文示例】/);
});

test('a human revision follows the last successful direct model render turn and call',async t=>{
  const {call,tools,rpc,sessions,records,server}=await rpcHarness(t);
  const events=[{type:'turn/start',data:{turn:1}}];
  sessions.get('s').snapshotEvents=()=>events;
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const first=await rpc.submitSupplementAndRender(jobId,1,{
    title:'标题',date:'日期',signer:'落款',doc_no:'文号',addressee:'部门'
  },'','s');
  const render=(turn,expectedRevision)=>{
    const callId='render-'+turn;
    events.push({type:'tool/call',data:{turn,callId}});
    return tools.gwt_render.execute({jobId,expectedRevision,bodyMarkdown:'新正文'},{agent:{id:'s'},callId});
  };
  const generated=assertLossless(await render(2,first.jobRevision));
  assert.equal(generated.status,'GENERATED');
  server.badHash=true;
  assert.equal((await render(3,generated.jobRevision)).code,'HASH_MISMATCH');
  server.badHash=false;
  const revision=await rpc.submitSupplementAndRender(jobId,generated.jobRevision,{title:'修订标题'},'','s');
  assert.equal(records.at(-1).type,'plugin:gongwen-template/completion');
  assert.deepEqual(records.at(-1).data,{turn:2,callId:'render-2',...revision});
});

test('opening an exact output revision never substitutes the latest file',async t=>{
  const opened=[];
  const {call,filePath,rpc}=await rpcHarness(t,{openExternal:path=>opened.push(path)});
  const {draftId}=await call('gwt_import',{filePath});
  const preview=await rpc.previewImportDraft(draftId,1);
  await assert.rejects(rpc.openDocument('preview',draftId,2,'s'),{code:'NOT_FOUND'});
  await rpc.openDocument('preview',draftId,1,'s');
  const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
  const first=await rpc.submitSupplementAndRender(jobId,1,{title:'甲',date:'日期',signer:'落款',doc_no:'文号',addressee:'部门',bodyMarkdown:'正文'},'','s');
  const last=await rpc.submitSupplementAndRender(jobId,2,{title:'乙'},'','s');
  const open=revision=>rpc.openDocument('output',jobId,revision,'s');
  const stale={code:'NOT_FOUND',message:'该版本的成品文件已失效，请重新生成或查看最新版本。'};
  for(const rev of [1,4,'2',2.1,Number.MAX_SAFE_INTEGER+1]) await assert.rejects(open(rev),stale);
  await assert.rejects(rpc.openDocument('output',jobId,2,'other'),{code:'NOT_FOUND'});
  await open(first.jobRevision);
  await open(null);
  await rename(first.outputPath,first.outputPath+'.gone');
  await assert.rejects(open(first.jobRevision),stale);
  assert.deepEqual(opened,[await realpath(preview.previewPath),first.outputPath,last.outputPath]);
});

test('repeated fields share edits across pages, keeping cell kind and manual restrictions',async t=>{
  const {call,filePath,rpc,server}=await rpcHarness(t);
  await writeFile(filePath,fixture(p('{{标题}}')+p('').repeat(50)+p('{{标题}}')+
    '<w:tbl><w:tr><w:tc>'+p('{{标题}}')+'</w:tc></w:tr></w:tbl>'));
  const {draftId}=await call('gwt_import',{filePath});
  const attributes={label:'议题',required:false,policy:'user_only',kind:'multi'};
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:'b1',slots:[{key:'title',...attributes}]}]});
  const page=await rpc.getImportDraft(draftId,2,50);
  assert.deepEqual(page.blocks.map(b=>[b.id,b.slots[0]?.kind]),[['b51',undefined],['b52','multi'],['b53','cell']]);
  assert.ok(page.fieldSummary.every(s=>s.label==='议题' && !s.required && s.policy==='user_only'));
  await rpc.updateImportDraft(draftId,2,{blocks:[{id:'b53',label:'发　文 单 位 ：',policy:'model'}]});
  const changed=await rpc.getImportDraft(draftId,1,1);
  assert.equal(changed.blocks[0].slots[0].kind,'multi');
  assert.ok(changed.fieldSummary.every(s=>s.label==='发　文 单 位 ：' && s.policy==='user_only'));
  const preview=await rpc.previewImportDraft(draftId,3);
  await rpc.confirmImportDraft(draftId,3,preview.cleanHash,'s');
  assert.deepEqual(server.uploads[0].metadata.manifest.fields,[{key:'title',...attributes,label:'发　文 单 位 ：'}]);
});

test('template names come from the unit and the type, never from the file name',async t=>{
  const {call,rpc,dir}=await rpcHarness(t);
  async function name(filename,content){
    const filePath=dir+'/'+filename;
    await writeFile(filePath,fixture(content));
    const {draftId}=await call('gwt_import',{filePath});
    return (await rpc.getImportDraft(draftId,1,10)).name;
  }
  const notice=p('有关事项的通知')+p('安排如下。');
  assert.equal(await name('王小明同志处分通知（2026版）-V2.1（1）.docx',notice),'通知模板');
  assert.equal(await name('20261219.docx',p('滨海市人民政府文件')+notice),'滨海市人民政府通知模板');
  // 单位那一行带着手机号的，不用。
  assert.equal(await name('〔2026〕1号.docx',p('13900002222文件')+notice),'通知模板');
  assert.equal(await name('工作安排.docx',p('{{标题}}')),'新公文模板');
});
test('a red heading that does not read as a unit is left out of the template name',async t=>{
  const {call,rpc,dir}=await rpcHarness(t);
  async function name(filename,content){
    const filePath=dir+'/'+filename;
    await writeFile(filePath,fixture(content));
    return (await rpc.getImportDraft((await call('gwt_import',{filePath})).draftId,1,10)).name;
  }
  // 版头的大红字可能是谁的名字。
  const red=text=>'<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'+run(text,'<w:rPr><w:color w:val="FF0000"/><w:sz w:val="72"/></w:rPr>')+'</w:p>',rest=p('关于开展示例检查的通知','<w:pPr><w:jc w:val="center"/></w:pPr>')+p('各有关单位：')+p('为做好示例工作，请各单位认真对照要求开展检查，并于月底前报送情况。')+p('示例市教育局')+p('2023年11月8日');
  assert.equal(await name('红头一.docx',red('郄雯曦')+rest),'通知模板');
  assert.equal(await name('红头二.docx',red('示例市教育局')+rest),'示例市教育局通知模板');
});

test('a typed name is kept as it is, and flagged when it carries a person or a number',async t=>{
  const {call,rpc,filePath}=await rpcHarness(t);
  await writeFile(filePath,fixture(p('关于开展工作的通知')+p('安排如下。')));
  const {draftId}=await call('gwt_import',{filePath});
  assert.deepEqual((await rpc.getImportDraft(draftId,1,10)).metaNotes,[]);
  const {draftRevision}=await rpc.updateImportDraft(draftId,1,{name:'王小明同志任职通知13900002222'}),draft=await rpc.getImportDraft(draftId,1,10);
  assert.deepEqual([draft.draftRevision,draft.name],[draftRevision,'王小明同志任职通知13900002222']);
  assert.match(draft.metaNotes[0],/模板名称里.*王小明/);
});

test('editing a signer leaves its unchanged optional date and a separate required date intact',async t=>{
  const {call,rpc,filePath}=await rpcHarness(t);
  const center='<w:pPr><w:jc w:val="center"/></w:pPr>';
  await writeFile(filePath,fixture(p('示例机关 2026年5月1日',center)+p('工作通知')+p('请各单位按时办理。')+p('{{日期}}')));
  const {draftId}=await call('gwt_import',{filePath});
  const [pair]=(await rpc.getImportDraft(draftId,1,10)).blocks;
  assert.deepEqual(pair.slots.map(s=>s.key),['signer','date']);
  const slots=[{...pair.slots[0],label:'发文单位'},pair.slots[1]];
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:pair.id,disposition:'FIELD',slots}]});
  const {fieldSummary}=await rpc.getImportDraft(draftId,1,10);
  assert.equal(fieldSummary.find(s=>s.key==='signer').label,'发文单位');
  assert.deepEqual(fieldSummary.filter(s=>s.key==='date').map(s=>s.required),[false,true]);
});

test('a label-only edit unifies optional automatic and required explicit occurrences',async t=>{
  const {call,rpc,filePath}=await rpcHarness(t);
  const right='<w:pPr><w:jc w:val="right"/></w:pPr>';
  await writeFile(filePath,fixture(p('工作通知')+p('安排。')+p('示例机关',right)+p('2026年5月1日',right)+p('{{日期}}')));
  const {draftId}=await call('gwt_import',{filePath});
  const dates=async()=> (await rpc.getImportDraft(draftId,1,10)).fieldSummary.filter(s=>s.key==='date');
  assert.deepEqual((await dates()).map(s=>s.required),[false,true]);
  await rpc.updateImportDraft(draftId,1,{blocks:[{id:'b4',label:'发文日期'}]});
  assert.ok((await dates()).every(s=>!s.required && s.label==='发文日期' && s.policy==='user_only'));
});

test('saved template details normalize field policies and expose only display metadata',async t=>{
  const {rpc,server}=await rpcHarness(t);
  const {id,name,docType}=server.item, updatedAt='2026-12-21T10:00:00Z';
  assert.ok(!Object.hasOwn((await rpc.listTemplates())[0],'updatedAt'));
  server.item.updatedAt=server.detail.updatedAt=updatedAt;
  server.detail.summary=null;
  server.detail.manifest.fields=[{key:'doc_no',label:'文号',policy:'model',private:true}];
  assert.equal((await rpc.listTemplates())[0].updatedAt,updatedAt);
  assert.deepEqual(assertLossless(await rpc.getTemplateDetail(id,null)),{
    id,name,docType,updatedAt,summary:'',version:1,hasBody:true,
    fields:[{key:'doc_no',label:'文号',required:false,policy:'user_only',kind:'single'}]
  });
  for(const args of [[null],[' '],[id,0],[id,1.5],[id,Number.MAX_SAFE_INTEGER+1]])
    await assert.rejects(rpc.getTemplateDetail(...args),{code:'INVALID_ARGUMENT'});
});
test('saved previews pin the master, cache per mode, open externally and expire on account switch',async t=>{
  const opened=[];
  const {rpc,server,account}=await rpcHarness(t,{openExternal:path=>opened.push(path)});
  const {id}=server.item;
  server.badHash=true;
  await assert.rejects(rpc.previewTemplate(id,1),{code:'HASH_MISMATCH'});
  server.badHash=false;
  const marked=assertLossless(await rpc.previewTemplate(id,null));
  const path=marked.previewPath;
  assert.match(path,/gwt-tpl-preview-[a-f0-9-]+\.docx$/);
  assert.equal((await stat(path)).mode & 0o777,0o600);
  const xml=async file=>readZip(await readFile(file)).get('word/document.xml').toString();
  assert.match(await xml(path),/【正文示例】/);
  assert.deepEqual(marked,{templateId:id,version:1,mode:'annotated',previewPath:path,opened:false});
  assert.deepEqual(await rpc.previewTemplate(id,1,'annotated',true),{...marked,opened:true});
  assert.deepEqual(opened,[await realpath(path)]);
  assert.equal(server.calls.filter(c=>c.pathname.endsWith('/clean-docx')).length,2);
  const clean=await rpc.previewTemplate(id,1,'clean',false);
  assert.notEqual(clean.previewPath,path);
  assert.doesNotMatch(await xml(clean.previewPath),/【正文示例】/);
  account.switch();
  for(const file of [path,clean.previewPath]) await assert.rejects(access(file),{code:'ENOENT'});
});
test('saved previews reject invalid arguments and never open a redirected path',async t=>{
  const opened=[];
  const {rpc,server,filePath}=await rpcHarness(t,{openExternal(path){opened.push(path);throw Error('private');}});
  const {id}=server.item;
  for(const args of [[filePath],[' '],[42],[id,-1],[id,'1'],[id,1,'raw'],[id,1,null,filePath]])
    await assert.rejects(rpc.previewTemplate(...args),{code:'INVALID_ARGUMENT'});
  await assert.rejects(rpc.previewTemplate(id,2),{code:'HASH_MISMATCH'});
  const {previewPath}=await rpc.previewTemplate(id,1);
  await rename(previewPath,previewPath+'.old');
  await symlink(filePath,previewPath);
  await assert.rejects(rpc.previewTemplate(id,1,null,true),{code:'OPEN_FAILED',message:'未能唤起本机 Word/WPS，请使用右侧预览或手动打开文件路径。'});
  assert.equal(opened.length,1);
  assert.notEqual(opened[0],await realpath(filePath));
  assert.notEqual(opened[0],previewPath);
  await access(filePath);
});
test('dispose removes saved previews',async t=>{
  const {server,ctx,dir}=await rpcHarness(t);
  const store=createStore(ctx,{fetchImpl:server.fetch,tempDir:dir});
  let path;
  try { path=(await store.remote.previewTemplate(server.item.id)).previewPath; }
  finally { store.dispose(); }
  await assert.rejects(access(path),{code:'ENOENT'});
});

async function versionedPreviews(t,openExternal){
  const {server,ctx,dir,filePath}=await rpcHarness(t);
  const {id}=server.item;
  const store=createStore(ctx,{tempDir:dir,openExternal,async fetchImpl(url,options){
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('/'+id)){
      return Response.json({code:200,data:{...server.detail,version:Number(searchParams.get('version'))}});
    }
    if(pathname.endsWith('/clean-docx')){
      return new Response(server.cleanDocx,{headers:{
        'X-Template-Version':pathname.split('/').at(-2),'X-Template-Clean-Hash':server.detail.cleanHash
      }});
    }
    return server.fetch(url,options);
  }});
  t.after(()=>store.dispose());
  return {store,id,filePath};
}
test('only twenty saved previews are retained and eviction leaves import previews intact',async t=>{
  const {store,id,filePath}=await versionedPreviews(t);
  const {draftId}=await store.stage({filePath},{sessionId:'s'});
  const draft=await store.remote.previewImportDraft(draftId,1);
  const paths=[];
  for(let version=1;version<=21;version++) paths.push((await store.remote.previewTemplate(id,version)).previewPath);
  await assert.rejects(access(paths.shift()),{code:'ENOENT'});
  await Promise.all(paths.map(path=>access(path)));
  await access(draft.previewPath);
});

test('preview eviction skips active launches and busy files and respects cache hits',async t=>{
  const launched=Promise.withResolvers(), release=Promise.withResolvers();
  const {store,id}=await versionedPreviews(t,path=>{launched.resolve(path);return release.promise;});
  const preview=async v=>(await store.remote.previewTemplate(id,v)).previewPath;
  const opening=store.remote.previewTemplate(id,1,'annotated',true);
  const active=await launched.promise;
  const busy=await preview(2), recent=await preview(3), oldest=await preview(4);
  const others=[];
  for(let v=5;v<=20;v++) others.push(await preview(v));
  assert.equal(await preview(3),recent);
  const unlink=fs.unlinkSync;
  const locked=new Set([busy]);
  const attempted=[];
  const mock=t.mock.method(fs,'unlinkSync',path=>{
    attempted.push(path);
    if(locked.has(path)) throw Object.assign(Error('locked'),{code:'EBUSY'});
    return unlink(path);
  });
  syncBuiltinESMExports();
  try {
    others.push(await preview(21));
    assert.deepEqual(attempted,[busy,oldest]);
    await assert.rejects(access(oldest),{code:'ENOENT'});
    for(const path of [recent,...others]) locked.add(path);
    // All twenty are now locked or opening. The next miss may temporarily exceed the cap.
    others.push(await preview(22));
    await Promise.all([active,busy,recent,...others].map(path=>access(path)));
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
    release.resolve();
    await opening;
  }
  others.push(await preview(23));
  for(const path of [active,busy]) await assert.rejects(access(path),{code:'ENOENT'});
  await Promise.all([recent,...others].map(path=>access(path)));
});
