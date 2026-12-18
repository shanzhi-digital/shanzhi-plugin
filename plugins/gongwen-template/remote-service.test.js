import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access,writeFile} from 'node:fs/promises';
import {harness,assertLossless} from './test-support.js';
import {hiddenSample} from './fixtures.js';
import {readZip} from './lib/zip.js';

test('RPC binary decoration, page and image decisions, preview bound to hash, revision and session, idempotent POST',async t=>{
  const methods=[];
  const typert={TypertRemoteService:class {constructor(c,name){assert.equal(name,'gongwenTemplate');}},
    Remote(fn,context){assert.equal(fn.name,context.name);methods.push(fn.name);context.addInitializer(()=>{});},
    RemoteError:class extends Error { constructor(code,message){super(message);this.code=code;} }};
  const {call,filePath,server,rpc,records,sessions}=await harness(t,{typert});
  assert.equal(methods.length,10);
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
  assert.ok(readZip(bytes).has('word/media/logo.png'));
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
