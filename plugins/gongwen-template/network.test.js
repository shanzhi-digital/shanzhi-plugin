import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {harness,service,auth,base} from './test-support.js';
import {createApiClient} from './api-client.js';
import {readZip} from './lib/zip.js';

// 等待都调到毫秒级，逻辑和正式环境相同。
const quick={waits:[100,100,100],pauses:[1,1],stallMs:100};
const values={title:'标题',date:'日期',signer:'落款',doc_no:'文号',addressee:'部门',bodyMarkdown:'正文内容'};
const reply=data=>Response.json({code:200,message:'ok',data});
/** 真的会存取的模板库：按请求号去重、同名冲突、版本冲突、删除，和后端约定一致。 */
function library(server){
  const rows=new Map([[server.item.id,{...server.detail,bytes:server.cleanDocx}]]), done=new Map(), log=[];
  const head=({manifest,bindings,prototypes,bytes,version,accountId,...row})=>row;
  const refuse=status=>new Response('private',{status});
  async function answer(url,{method,body}){
    const {pathname,searchParams}=new URL(url), [id,,version,file]=pathname.slice(base.length+1).split('/');
    log.push(method+' '+pathname.slice(base.length));
    if(method==='GET' && !id) return reply({accountId:server.accountId,items:[...rows.values()].map(head)});
    if(method==='POST' || method==='PUT'){
      const metadata=JSON.parse(body.get('metadata')), bytes=Buffer.from(await body.get('cleanDocx').arrayBuffer());
      if(done.has(metadata.clientRequestId)) return reply(done.get(metadata.clientRequestId));
      if([...rows.values()].some(r=>r.name===metadata.name && r.id!==id)) return refuse(409);
      const old=rows.get(id);
      if(method==='PUT' && old?.currentVersion!==metadata.expectedVersion) return refuse(409);
      const {clientRequestId,expectedVersion,...rest}=metadata, next=(old?.currentVersion || 0)+1;
      const row={...server.detail,...rest,id:id || randomUUID(),currentVersion:next,version:next};
      rows.set(row.id,{...row,bytes});
      done.set(clientRequestId,row);
      return reply(row);
    }
    const row=rows.get(id);
    if(!row) return refuse(404);
    if(method==='DELETE'){
      if(Number(searchParams.get('expectedVersion'))!==row.currentVersion) return refuse(409);
      rows.delete(id);
      return reply(null);
    }
    if(file) return new Response(row.bytes,{headers:{'X-Template-Version':version,'X-Template-Clean-Hash':row.cleanHash}});
    const {bytes,...detail}=row;
    return reply(detail);
  }
  return {rows,log,answer};
}
const never=()=>new Promise(()=>{});
const broken=error=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"code":200,'));if(error) c.error(TypeError('terminated'));}}));
// 前面几种重试可能就好，后面几种重试没有用。
const transient={
  连不上:()=>{throw TypeError('fetch failed');}, 一直没回应:never, 断在一半:()=>broken(true), 传到一半停住:()=>broken(false),
  出错500:()=>new Response('private',{status:500}), 出错503:()=>new Response('private',{status:503}),
  返回网页:()=>new Response('<html>请先登录网络</html>'), 内容不完整:()=>reply(null)
};
const refusals={登录过期401:401, 没有权限403:403, 不存在404:404, 版本冲突409:409};
const plain=(message,name)=>{
  assert.match(message,/请/,name+' 没有说下一步：'+message);
  assert.doesNotMatch(message,/undefined|null|哈希|HTTP|JSON|XML|参数|private|test-only|fetch/i,name+' 不是大白话：'+message);
};
async function world(t,options={}){
  let send;
  const h=await harness(t,{...quick,fetchImpl:(...args)=>send(...args),openExternal(){},...options});
  const lib=library(h.server), state={fault:null,times:0,calls:0};
  let watch=null;
  send=async(url,options)=>{
    if(watch?.match.test(options.method+' '+new URL(url).pathname.slice(base.length))) await watch.run([url,options]);
    // 只在指定的那一步出错，前面核对账号的请求照常。
    if(state.fault && state.match(options.method+' '+new URL(url).pathname.slice(base.length)) && state.times-->0){
      state.calls++;
      if(state.reach) await lib.answer(url,options);
      return state.fault();
    }
    return lib.answer(url,options);
  };
  const inject=(match,fault,times=99,reach=false)=>Object.assign(state,{match:s=>match.test(s),fault,times,reach,calls:0});
  const heal=()=>{state.fault=null;};
  // 请求发出时先看一眼，用来模拟服务器过一阵才存上。
  const capture=(match,run)=>{watch={match,run};return ()=>{watch=null;};};
  return {...h,lib,state,inject,heal,capture};
}
const LIST=/^GET $/, DETAIL=/^GET \/[^/]+$/, FILE=/clean-docx$/, SAVE=/^(?:POST|PUT)/, DELETE=/^DELETE/;
// 每个会联网的操作：先准备好场景，再返回可以重复执行的一次点击。
const operations={
  '模板列表':[LIST,async w=>()=>w.rpc.listTemplates()],
  '模板详情':[DETAIL,async w=>()=>w.rpc.getTemplateDetail(w.server.item.id,1)],
  '模板预览':[FILE,async w=>()=>w.rpc.previewTemplate(w.server.item.id,1)],
  '删除模板':[DELETE,async w=>()=>w.rpc.deleteTemplate(w.server.item.id,1)],
  '导入来样':[LIST,async w=>()=>tool(w,'gwt_import',{filePath:w.filePath})],
  '开始写作':[DETAIL,async w=>()=>tool(w,'gwt_prepare',{templateId:w.server.item.id})],
  '打开核对卡':[LIST,async w=>{const d=await draft(w);return ()=>w.rpc.getImportDraft(d,1,20);}],
  '点选修改':[LIST,async w=>{const d=await draft(w);return ()=>w.rpc.updateImportDraft(d,1,{summary:'改过'});}],
  '预览母版':[LIST,async w=>{const d=await draft(w);return ()=>w.rpc.previewImportDraft(d,1);}],
  '保存新模板':[SAVE,async w=>{const d=await draft(w), p=await w.rpc.previewImportDraft(d,1);return ()=>w.rpc.confirmImportDraft(d,1,p.cleanHash,'s');}],
  '升级模板':[SAVE,async w=>{
    const d=await draft(w);
    await w.rpc.updateImportDraft(d,1,{overwriteTemplateId:w.server.item.id});
    const p=await w.rpc.previewImportDraft(d,2);
    return ()=>w.rpc.confirmImportDraft(d,2,p.cleanHash,'s');
  }],
  '打开补充卡':[LIST,async w=>{const j=await job(w);return ()=>w.rpc.getWritingJob(j);}],
  '助手生成':[FILE,async w=>{
    const j=await job(w);
    await w.rpc.submitSupplementAndRender(j,1,values,'','s');
    return ()=>tool(w,'gwt_render',{jobId:j,expectedRevision:2});
  }],
  '本人提交并生成':[FILE,async w=>{const j=await job(w);return ()=>w.rpc.submitSupplementAndRender(j,1,values,'','s');}]
};
async function tool(w,name,args){
  const value=await w.call(name,args);
  if(value.status==='ERROR') throw Object.assign(Error(value.message),{code:value.code});
  return value;
}
const draft=async w=>(await tool(w,'gwt_import',{filePath:w.filePath})).draftId;
const job=async w=>(await tool(w,'gwt_prepare',{templateId:w.server.item.id})).jobId;

const codes={连不上:'NETWORK',断在一半:'NETWORK',一直没回应:'TIMEOUT',传到一半停住:'TIMEOUT',出错500:'HTTP_500',出错503:'HTTP_503',返回网页:'BAD_RESPONSE',内容不完整:'BAD_RESPONSE'};
for(const [name,[match,prepare]] of Object.entries(operations)) test(name,{concurrency:4},async t=>{
  // 删除成功本来就没有内容，下载的是文件，都没有「内容不完整」这回事。
  const faults=Object.keys(transient).filter(fault=>fault!=='内容不完整' || ![FILE,DELETE].includes(match));
  const runs=[];
  for(const fault of faults) runs.push(t.test('偶尔'+fault+'：自动重试后成功，不重复保存',async t=>{
    const w=await world(t,{recentMs:0}), run=await prepare(w), before=w.lib.rows.size;
    w.inject(match,transient[fault],1);
    await run();
    assert.equal(w.state.calls,1);
    assert.equal(w.lib.rows.size,before+(name==='保存新模板' ? 1 : name==='删除模板' ? -1 : 0));
  }));
  for(const fault of [...faults,...Object.keys(refusals)]) runs.push(t.test('一直'+fault+'：说清下一步，恢复后原样再点就能接上',async t=>{
    const w=await world(t,{recentMs:0}), run=await prepare(w), status=refusals[fault];
    w.inject(match,status ? ()=>new Response('private',{status}) : transient[fault]);
    const error=await run().then(()=>assert.fail('应当失败'),e=>e);
    plain(error.message,name+' '+fault);
    assert.equal(error.code,status ? 'HTTP_'+status : codes[fault]);
    assert.equal(w.state.calls,status ? 1 : 3);
    w.heal();
    await run();
    assert.ok(w.lib.rows.size<=2);
  }));
  await Promise.all(runs);
});
test('刚核对过账号时，核对卡上的点选、修改和预览不联网；刷新和保存照样联网',async t=>{
  const w=await world(t), d=await draft(w), sent=w.lib.log.length;
  w.inject(/./,transient.连不上);
  const card=await w.rpc.getImportDraft(d,1,20,true);
  assert.equal(card.templates.length,1);
  assert.ok((await w.rpc.listPickLines(d,'title',null,'')).lines.length);
  assert.equal((await w.rpc.updateImportDraft(d,1,{summary:'断网时改的'})).draftRevision,2);
  const {cleanHash}=await w.rpc.previewImportDraft(d,2);
  assert.equal(w.state.calls,0);
  assert.equal(w.lib.log.length,sent);
  await assert.rejects(w.rpc.getImportDraft(d,1,20),{code:'NETWORK'});
  await assert.rejects(w.rpc.confirmImportDraft(d,2,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  assert.equal((await w.rpc.confirmImportDraft(d,2,cleanHash,'s')).status,'SAVED');
});
test('不联网的几步也认得账号切换；保存或删除模板以后重新取列表',async t=>{
  const w=await world(t), d=await draft(w), other=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(d,1), names=async()=>(await w.rpc.getImportDraft(other,1,20,true)).templates.length;
  assert.equal(await names(),1);
  await w.rpc.confirmImportDraft(d,1,cleanHash,'s');
  assert.equal(await names(),2);
  await w.rpc.deleteTemplate(w.server.item.id,1);
  assert.equal(await names(),1);
  w.account.switch();
  const sent=w.lib.log.length;
  await assert.rejects(w.rpc.listPickLines(other,'title',null,''),{code:'NOT_FOUND'});
  assert.ok(w.lib.log.length>sent,'换账号以后要重新核对');
});
test('保存没收到回音的，下一次点选先联网看是不是已经存好',async t=>{
  const w=await world(t), id=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(id,1);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  await assert.rejects(w.rpc.confirmImportDraft(id,1,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  assert.equal((await w.rpc.getImportDraft(id,1,20,true)).status,'SAVED');
});
test('宿主核对登录时断网也会重试，宿主不理会取消时照样按时放弃',async t=>{
  const w=await world(t), get=w.account.getAiReadyDeviceGrant.bind(w.account);
  let left=2, seen=0;
  w.account.getAiReadyDeviceGrant=async()=>{seen++;if(left-->0) throw Error('AIReady could not be reached over HTTPS');return get();};
  assert.equal((await w.rpc.listTemplates()).length,1);
  assert.equal(seen,3);
  w.account.getAiReadyDeviceGrant=never;
  await assert.rejects(w.rpc.listTemplates(),e=>{plain(e.message,'核对登录');return e.code==='TIMEOUT';});
});
test('取消后立刻停下，不再重试',async t=>{
  for(const step of ['grant','list']){
    const w=await world(t,{waits:[5000]}), stop=new AbortController();
    let calls=0;
    const hang=()=>{calls++;setTimeout(()=>stop.abort(),5);return never();};
    if(step==='grant') w.account.getAiReadyDeviceGrant=hang; else w.inject(LIST,hang);
    const started=performance.now();
    const result=await w.tools.gwt_list.execute({},{agent:{id:'s'},callId:'c',signal:stop.signal});
    assert.equal(result.code,'CANCELLED');
    assert.ok(performance.now()-started<2000,step+' 没有立刻停');
    assert.equal(calls,1);
  }
});
test('传得慢但一直有进展时不会被当成超时',async t=>{
  const w=await world(t), bytes=w.server.cleanDocx, size=Math.ceil(bytes.length/8);
  w.inject(FILE,()=>new Response(new ReadableStream({async start(c){
    for(let i=0;i<bytes.length;i+=size){await new Promise(r=>setTimeout(r,25));c.enqueue(new Uint8Array(bytes.subarray(i,i+size)));}
    c.close();
  }}),{headers:{'X-Template-Version':'1','X-Template-Clean-Hash':w.server.item.cleanHash}}),1);
  await w.rpc.previewTemplate(w.server.item.id,1);
  assert.equal(w.state.calls,1);
});
test('删除其实已经成功、只是没收到回音时，重试和再点一次都算删除成功',async t=>{
  const w=await world(t), {id}=w.server.item;
  w.inject(DELETE,()=>{throw TypeError('fetch failed');},1,true);
  assert.deepEqual(await w.rpc.deleteTemplate(id,1),{deleted:true});
  assert.equal(w.lib.rows.size,0);
  assert.deepEqual(await w.rpc.deleteTemplate(id,1),{deleted:true});
});
test('保存其实已经成功时，没改过内容的刷新后显示已保存，再点一次也不会多出一份',async t=>{
  const w=await world(t), lose=()=>w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  const id=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(id,1);
  lose();
  const error=await w.rpc.confirmImportDraft(id,1,cleanHash,'s').catch(e=>e);
  assert.equal(error.code,'NETWORK');
  assert.match(error.message,/可能已经存好.*不会存成两份/);
  w.heal();
  const card=await w.rpc.getImportDraft(id,1,20);
  assert.equal(card.status,'SAVED');
  assert.equal(card.version,1);
  assert.equal((await w.rpc.confirmImportDraft(id,1,cleanHash,'s')).status,'SAVED');
  await assert.rejects(w.rpc.updateImportDraft(id,1,{name:'另一个名字'}),{code:'SAVED'});
  assert.equal(w.lib.rows.size,2);
  assert.equal(w.lib.log.filter(s=>s==='POST ').length,3);
});
test('保存其实已经成功、用户又改了名称时，说明这次的修改还没存，选好升级那一份，不存成两份',async t=>{
  const w=await world(t), id=await draft(w), first=await w.rpc.previewImportDraft(id,1), {name}=await w.rpc.getImportDraft(id,1,20);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  await assert.rejects(w.rpc.confirmImportDraft(id,1,first.cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  const told=e=>{assert.equal(e.code,'SAVED_EARLIER');assert.ok(e.message.includes('上次已经存好了，名称是「'+name+'」'));assert.match(e.message,/这次的修改还没存.*升级那一份.*替您选好.*重新预览/);return true;};
  await assert.rejects(w.rpc.updateImportDraft(id,1,{name:'另一个名字',summary:'新的摘要'}),told);
  // 没刷新的窗口再点多少次都是同样的说明，不会混成别的提示。
  await assert.rejects(w.rpc.updateImportDraft(id,1,{name:'另一个名字'}),told);
  const card=await w.rpc.getImportDraft(id,1,20), saved=card.templates.find(t=>t.name===name);
  assert.equal(card.status,undefined);
  assert.deepEqual([card.draftRevision,card.overwriteTemplateId,card.expectedVersion],[2,saved.id,1]);
  assert.match(card.notice,/上次已经存好了.*这次的修改还没存/);
  await w.rpc.updateImportDraft(id,2,{name:'另一个名字',summary:'新的摘要'});
  const next=await w.rpc.previewImportDraft(id,3), result=await w.rpc.confirmImportDraft(id,3,next.cleanHash,'s');
  assert.deepEqual([result.id,result.name,result.summary,result.version],[saved.id,'另一个名字','新的摘要',2]);
  assert.equal(w.lib.rows.size,2);
});
test('改完再存的途中，上次的保存才存上：第二次确认会先查到它，不会说成新修改已保存',async t=>{
  const w=await world(t), id=await draft(w), first=await w.rpc.previewImportDraft(id,1), {name}=await w.rpc.getImportDraft(id,1,20);
  let late;
  // 请求已经到了服务器，过一阵才真正存上。
  w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  const kept=w.capture(SAVE,args=>{late ||= args;});
  await assert.rejects(w.rpc.confirmImportDraft(id,1,first.cleanHash,'s'),{code:'NETWORK'});
  kept();
  w.heal();
  await w.rpc.updateImportDraft(id,1,{name:'另一个名字',summary:'新的摘要'});
  const next=await w.rpc.previewImportDraft(id,2);
  await w.lib.answer(...late);
  await assert.rejects(w.rpc.confirmImportDraft(id,2,next.cleanHash,'s'),e=>e.code==='SAVED_EARLIER' && e.message.includes('「'+name+'」'));
  assert.equal(w.lib.rows.size,2);
  // 原来的预览作废，要看过选好的升级对象再存。
  await assert.rejects(w.rpc.confirmImportDraft(id,2,next.cleanHash,'s'),{code:'SAVED_EARLIER'});
  const card=await w.rpc.getImportDraft(id,1,20);
  assert.deepEqual([card.name,card.summary,card.draftRevision],['另一个名字','新的摘要',3]);
  const again=await w.rpc.previewImportDraft(id,3), result=await w.rpc.confirmImportDraft(id,3,again.cleanHash,'s');
  assert.deepEqual([result.name,result.summary,result.version],['另一个名字','新的摘要',2]);
  assert.equal(w.lib.rows.size,2);
});
test('上次的保存比第二次请求还晚存上、第二次因为重名没存成时，之后仍能认出上次那一份',async t=>{
  const w=await world(t), id=await draft(w), first=await w.rpc.previewImportDraft(id,1);
  let late;
  w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  const kept=w.capture(SAVE,args=>{late ||= args;});
  await assert.rejects(w.rpc.confirmImportDraft(id,1,first.cleanHash,'s'),{code:'NETWORK'});
  kept();
  w.heal();
  await w.rpc.updateImportDraft(id,1,{summary:'新的摘要'});
  const next=await w.rpc.previewImportDraft(id,2);
  // 第二次的请求正要处理时，第一次的才存上。
  const undo=w.capture(SAVE,()=>w.lib.answer(...late));
  await assert.rejects(w.rpc.confirmImportDraft(id,2,next.cleanHash,'s'),{code:'HTTP_409'});
  undo();
  const card=await w.rpc.getImportDraft(id,1,20);
  assert.match(card.notice,/上次已经存好了/);
  assert.ok(card.overwriteTemplateId);
  assert.equal(card.summary,'新的摘要');
  assert.equal(w.lib.rows.size,2);
});
test('存好以后用户自己改选了别的保存方式，只说明情况，不替他改回来',async t=>{
  const w=await world(t), {id:other}=w.server.item, id=await draft(w), first=await w.rpc.previewImportDraft(id,1);
  let late;
  w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  const kept=w.capture(SAVE,args=>{late ||= args;});
  await assert.rejects(w.rpc.confirmImportDraft(id,1,first.cleanHash,'s'),{code:'NETWORK'});
  kept();
  w.heal();
  await w.rpc.updateImportDraft(id,1,{overwriteTemplateId:other});
  const next=await w.rpc.previewImportDraft(id,2);
  await w.lib.answer(...late);
  await assert.rejects(w.rpc.confirmImportDraft(id,2,next.cleanHash,'s'),e=>e.code==='SAVED_EARLIER' && /请核对保存方式/.test(e.message) && !/替您选好/.test(e.message));
  assert.equal((await w.rpc.getImportDraft(id,1,20)).overwriteTemplateId,other);
});
test('库里本来就有一份一模一样的，请求没到服务器时不会认成刚存的，也不会替用户选它去升级',async t=>{
  const w=await world(t), first=await draft(w), p=await w.rpc.previewImportDraft(first,1), old=await w.rpc.confirmImportDraft(first,1,p.cleanHash,'s');
  // 同一份文件再导入一次，名称、摘要、版式全都一样，这次的请求没有送到。
  const id=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(id,1), lose=()=>w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  assert.equal(cleanHash,p.cleanHash);
  lose();
  await assert.rejects(w.rpc.confirmImportDraft(id,1,cleanHash,'s'),{code:'NETWORK'});
  await assert.rejects(w.rpc.confirmImportDraft(id,1,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  assert.equal((await w.rpc.getImportDraft(id,1,20)).status,undefined);
  await w.rpc.updateImportDraft(id,1,{name:'另一个名字'});
  const card=await w.rpc.getImportDraft(id,1,20);
  assert.deepEqual([card.draftRevision,card.overwriteTemplateId,card.notice],[2,null,undefined]);
  const next=await w.rpc.previewImportDraft(id,2), saved=await w.rpc.confirmImportDraft(id,2,next.cleanHash,'s');
  assert.deepEqual([saved.name,saved.version],['另一个名字',1]);
  assert.notEqual(saved.id,old.id);
  assert.deepEqual([w.lib.rows.get(old.id).name,w.lib.rows.get(old.id).currentVersion],[old.name,1]);
});
test('升级没收到回音、用户又改了内容时，接着升级同一份的下一版',async t=>{
  const w=await world(t), {id}=w.server.item, d=await draft(w);
  await w.rpc.updateImportDraft(d,1,{overwriteTemplateId:id,summary:'新版'});
  const {cleanHash}=await w.rpc.previewImportDraft(d,2);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  await assert.rejects(w.rpc.confirmImportDraft(d,2,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  await assert.rejects(w.rpc.updateImportDraft(d,2,{summary:'再改一次'}),{code:'SAVED_EARLIER'});
  const card=await w.rpc.getImportDraft(d,1,20);
  assert.deepEqual([card.overwriteTemplateId,card.expectedVersion],[id,2]);
  await w.rpc.updateImportDraft(d,card.draftRevision,{summary:'再改一次'});
  const next=await w.rpc.previewImportDraft(d,card.draftRevision+1);
  assert.equal((await w.rpc.confirmImportDraft(d,card.draftRevision+1,next.cleanHash,'s')).version,3);
  assert.deepEqual([w.lib.rows.size,w.lib.rows.get(id).summary],[1,'再改一次']);
});
test('保存没收到回音就取消导入时，说明可能已经存上；没存过的照常取消',async t=>{
  const w=await world(t), id=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(id,1);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  await assert.rejects(w.rpc.confirmImportDraft(id,1,cleanHash,'s'),{code:'NETWORK'});
  // 这时还断着网，本机的草稿照样能清掉。
  w.inject(LIST,()=>{throw TypeError('fetch failed');});
  const result=await w.rpc.cancelImportDraft(id), note='本机草稿已取消；刚才那次保存可能已经成功，请到模板库里看一下。';
  assert.deepEqual([result.status,result.note],['CANCELLED',note]);
  assert.equal(w.records.at(-1).data.note,note);
  w.heal();
  assert.equal(w.lib.rows.size,2);
  await assert.rejects(w.rpc.getImportDraft(id,1,20),{code:'NOT_FOUND'});
  const other=await draft(w);
  assert.equal((await w.rpc.cancelImportDraft(other)).note,undefined);
  // 服务器明确没有收下的，也不用多说。
  const refused=await draft(w), p=await w.rpc.previewImportDraft(refused,1);
  w.inject(SAVE,()=>new Response('private',{status:400}));
  await assert.rejects(w.rpc.confirmImportDraft(refused,1,p.cleanHash,'s'),{code:'HTTP_400'});
  assert.equal((await w.rpc.cancelImportDraft(refused)).note,undefined);
});
test('发现上次已经存好以后再取消，说明那一份还在模板库里',async t=>{
  const w=await world(t), id=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(id,1), {name}=await w.rpc.getImportDraft(id,1,20);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  await assert.rejects(w.rpc.confirmImportDraft(id,1,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  await assert.rejects(w.rpc.updateImportDraft(id,1,{name:'另一个名字'}),{code:'SAVED_EARLIER'});
  assert.equal((await w.rpc.cancelImportDraft(id)).note,'本机草稿已取消；上次存好的「'+name+'」还在模板库里。');
});
test('保存确实没有成功时，改名再存照常，只有一份',async t=>{
  const w=await world(t), id=await draft(w), first=await w.rpc.previewImportDraft(id,1);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  await assert.rejects(w.rpc.confirmImportDraft(id,1,first.cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  await w.rpc.updateImportDraft(id,1,{name:'另一个名字'});
  const next=await w.rpc.previewImportDraft(id,2);
  assert.equal((await w.rpc.confirmImportDraft(id,2,next.cleanHash,'s')).name,'另一个名字');
  assert.equal(w.lib.rows.size,2);
});
test('模板库里原本就有同名同版式的模板时，不会误说成已保存',async t=>{
  const w=await world(t), first=await draft(w), p=await w.rpc.previewImportDraft(first,1);
  await w.rpc.confirmImportDraft(first,1,p.cleanHash,'s');
  const again=await draft(w);
  await w.rpc.updateImportDraft(again,1,{summary:'新的摘要'});
  const {cleanHash}=await w.rpc.previewImportDraft(again,2);
  assert.equal(cleanHash,p.cleanHash);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  await assert.rejects(w.rpc.confirmImportDraft(again,2,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  await assert.rejects(w.rpc.confirmImportDraft(again,2,cleanHash,'s'),{code:'HTTP_409',message:/已经有同名的模板/});
  assert.equal((await w.rpc.getImportDraft(again,1,20)).summary,'新的摘要');
});
test('两份草稿升级同一份模板，断网的那份不会把别人的结果当成自己的',async t=>{
  const w=await world(t), {id}=w.server.item, ready=async summary=>{
    const d=await draft(w);
    await w.rpc.updateImportDraft(d,1,{overwriteTemplateId:id,name:'通知模板',summary});
    return {d,hash:(await w.rpc.previewImportDraft(d,2)).cleanHash};
  };
  const [one,two]=[await ready('甲'),await ready('乙')];
  w.inject(SAVE,()=>{throw TypeError('fetch failed');});
  await assert.rejects(w.rpc.confirmImportDraft(two.d,2,two.hash,'s'),{code:'NETWORK'});
  w.heal();
  await w.rpc.confirmImportDraft(one.d,2,one.hash,'s');
  assert.equal((await w.rpc.getImportDraft(two.d,1,20)).summary,'乙');
  await assert.rejects(w.rpc.confirmImportDraft(two.d,2,two.hash,'s'),{code:'HTTP_409'});
});
test('升级其实已经成功、只是没收到回音时，刷新后显示已保存，不会再升一版',async t=>{
  const w=await world(t), {id}=w.server.item, d=await draft(w);
  await w.rpc.updateImportDraft(d,1,{overwriteTemplateId:id,summary:'新版'});
  const {cleanHash}=await w.rpc.previewImportDraft(d,2);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  await assert.rejects(w.rpc.confirmImportDraft(d,2,cleanHash,'s'),{code:'NETWORK'});
  w.heal();
  const card=await w.rpc.getImportDraft(d,1,20);
  assert.deepEqual([card.status,card.version],['SAVED',2]);
  assert.equal(w.lib.rows.get(id).currentVersion,2);
});
test('生成时断网，本人填的内容留在补充卡里，助手不能覆盖，原样再点就能接上',async t=>{
  const w=await world(t), id=await job(w), submit=(revision,fields)=>w.rpc.submitSupplementAndRender(id,revision,fields,'','s');
  w.inject(FILE,()=>{throw TypeError('fetch failed');});
  await assert.rejects(submit(1,values),e=>/内容都还在/.test(e.message));
  const card=await w.rpc.getWritingJob(id);
  assert.equal(card.jobRevision,2);
  assert.equal(card.fields.signer,'落款');
  assert.equal(card.bodyMarkdown,'正文内容');
  assert.ok(card.protected.includes('bodyMarkdown'));
  await assert.rejects(submit(1,values),{code:'NETWORK'});
  assert.equal((await w.rpc.getWritingJob(id)).jobRevision,2);
  w.heal();
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:2,fields:{title:'擅改'}})).code,'USER_ONLY');
  // 同一个窗口原样再点，或者改了其中一项再点，都不用刷新。
  const result=await submit(1,{...values,title:'改过的标题'});
  assert.equal(result.jobRevision,3);
  assert.match(readZip(await readFile(result.outputPath)).get('word/document.xml').toString(),/改过的标题/);
  await assert.rejects(submit(1,values),{code:'REVISION_CONFLICT'});
});
test('点生成时第一次联网就失败，本人填的内容也已收进任务，刷新还在，助手改不了，恢复后再点就能接上',async t=>{
  const w=await world(t), id=await job(w), submit=(revision,fields)=>w.rpc.submitSupplementAndRender(id,revision,fields,'','s');
  w.inject(LIST,()=>{throw TypeError('fetch failed');});
  await assert.rejects(submit(1,values),{code:'NETWORK',message:/内容都还在/});
  // 断着网反复点，不会一直加修订号。
  await assert.rejects(submit(1,values),{code:'NETWORK',message:/内容都还在/});
  w.heal();
  const card=await w.rpc.getWritingJob(id);
  assert.equal(card.jobRevision,2);
  assert.equal(card.fields.signer,'落款');
  assert.equal(card.bodyMarkdown,'正文内容');
  assert.deepEqual([...card.protected].sort(),Object.keys(values).sort());
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:1,fields:{title:'擅改'}})).code,'USER_ONLY');
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:1})).code,'REVISION_CONFLICT');
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:2,bodyMarkdown:'擅改'})).code,'USER_ONLY');
  const result=await submit(1,values);
  assert.deepEqual([result.status,result.jobRevision],['GENERATED',3]);
  assert.match(readZip(await readFile(result.outputPath)).get('word/document.xml').toString(),/正文内容/);
});
test('先收进任务再联网，修订号只加一次；不合格的、对不上对话的不收',async t=>{
  const w=await world(t), id=await job(w), submit=(revision,fields,session='s')=>w.rpc.submitSupplementAndRender(id,revision,fields,'',session);
  w.inject(LIST,()=>{throw TypeError('fetch failed');});
  await assert.rejects(submit(1,{...values,title:'字'.repeat(501)}),{code:'BAD_VALUE'});
  await assert.rejects(submit(1,values,'other'),{code:'NOT_FOUND'});
  await assert.rejects(submit(3,values),{code:'REVISION_CONFLICT'});
  w.heal();
  const card=await w.rpc.getWritingJob(id);
  assert.deepEqual([card.jobRevision,card.fields,card.protected],[1,{},[]]);
  assert.equal((await submit(1,{title:'标题'})).jobRevision,2);
  assert.equal((await submit(2,values)).jobRevision,3);
  assert.equal((await submit(3,{})).jobRevision,4);
});
test('任务快过期时本人点了提交，联网慢也不会过期；对不上对话的提交不续期',async t=>{
  t.mock.timers.enable({apis:['setInterval','Date']});
  const w=await world(t), minutes=n=>t.mock.timers.tick(n*60*1000), slow=()=>w.capture(LIST,()=>{t.mock.timers.tick(2000);});
  const id=await job(w);
  minutes(30-1/60);
  const undo=slow();
  assert.equal((await w.rpc.submitSupplementAndRender(id,1,values,'','s')).status,'GENERATED');
  undo();
  assert.equal((await w.rpc.getWritingJob(id)).fields.signer,'落款');
  const other=await job(w);
  minutes(30-1/60);
  await assert.rejects(w.rpc.submitSupplementAndRender(other,1,values,'','other'),{code:'NOT_FOUND'});
  t.mock.timers.tick(2000);
  await assert.rejects(w.rpc.getWritingJob(other),{code:'NOT_FOUND'});
});
test('行数超过上限时整份都不收，不加修订号，也不锁住字段',async t=>{
  const w=await world(t);
  for(const field of w.lib.rows.get(w.server.item.id).manifest.fields) if(field.key==='addressee') field.kind='multi';
  const id=await job(w), lines=n=>Array.from({length:n},(_,i)=>'第'+i).join('\n');
  await assert.rejects(w.rpc.submitSupplementAndRender(id,1,{...values,addressee:lines(501)},'','s'),{code:'BAD_VALUE',message:/「主送机关」有 501 行，超过上限 500 行/});
  const card=await w.rpc.getWritingJob(id);
  assert.deepEqual([card.jobRevision,Object.keys(card.fields),card.bodyMarkdown,card.protected],[1,[],'',[]]);
  // 助手交的也一样，正好 500 行的照收。
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:1,fields:{addressee:lines(501)}})).code,'BAD_VALUE');
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:1,fields:{addressee:lines(500)}})).status,'WAITING_USER');
});
test('暂存的内容没让对方看过，就不会混进对方提交的成品',async t=>{
  const w=await world(t), fail=()=>w.inject(FILE,()=>{throw TypeError('fetch failed');}), submit=(id,revision,fields)=>w.rpc.submitSupplementAndRender(id,revision,fields,'','s');
  const id=await job(w);
  // 只让本人填三项，标题和正文由助手写，助手才改得动。
  await w.call('gwt_render',{jobId:id,fields:{title:'第一稿',addressee:'部门'},bodyMarkdown:'第一稿正文'});
  await submit(id,2,{date:'日期',signer:'落款',doc_no:'文号'});
  fail();
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:3,fields:{title:'第二稿'},bodyMarkdown:'第二稿正文'})).code,'NETWORK');
  w.heal();
  await assert.rejects(submit(id,3,{doc_no:'新文号'}),{code:'REVISION_CONFLICT',message:/请刷新/});
  assert.equal((await w.rpc.getWritingJob(id)).fields.title,'第二稿');
  // 两个窗口都是本人时一样。
  fail();
  await assert.rejects(submit(id,4,{title:'甲窗口改的'}),{code:'NETWORK'});
  w.heal();
  await assert.rejects(submit(id,4,{doc_no:'乙窗口补的'}),{code:'REVISION_CONFLICT'});
  assert.equal((await submit(id,5,{doc_no:'看过以后补的'})).status,'GENERATED');
});
test('同时开着两个窗口，后交的为准，先交的不会过一会儿又盖回来',async t=>{
  const w=await world(t,{waits:[5000,5000,5000],stallMs:5000}), id=await job(w), submit=title=>w.rpc.submitSupplementAndRender(id,1,{...values,title},'','s');
  // 两次提交都卡在联网，先放行第一次。
  const gates=[], arrived=n=>new Promise(r=>{const look=()=>gates.length>=n ? r() : setTimeout(look,2);look();});
  w.capture(LIST,()=>new Promise(r=>gates.push(r)));
  const first=submit('先前的标题');
  await arrived(1);
  const second=submit('后来更正的标题');
  await arrived(2);
  gates[0]();
  await assert.rejects(first,{code:'REVISION_CONFLICT'});
  gates[1]();
  assert.equal((await second).status,'GENERATED');
  w.capture(/$^/);
  assert.equal((await w.rpc.getWritingJob(id)).fields.title,'后来更正的标题');
});
test('已经取消的提交不收内容，也不算本人看过空着的日期；没说是哪一份的不替他挑',async t=>{
  const w=await world(t), first=await job(w), other=await job(w), done=AbortSignal.abort();
  await assert.rejects(w.rpc.submitSupplementAndRender(first,1,{title:'取消的标题'},'','s',done),{code:'CANCELLED'});
  const card=await w.rpc.getWritingJob(first);
  assert.deepEqual([card.jobRevision,card.fields.title,card.protected],[1,undefined,[]]);
  await assert.rejects(w.rpc.submitSupplementAndRender('',1,values,'','s'),{code:'NOT_FOUND'});
  for (const id of [first,other]) assert.equal((await w.rpc.getWritingJob(id)).fields.title,undefined);
});
test('保存的回应没说存成哪一份、第几版，不当作已经存好',async t=>{
  for (const odd of [{version:1},{id:'tpl'},{id:'tpl',version:0}]) {
    const w=await world(t), {draftId}=await w.call('gwt_import',{filePath:w.filePath}), {cleanHash}=await w.rpc.previewImportDraft(draftId,1);
    // 回应说成功了，其实没存上。
    w.inject(SAVE,()=>reply({accountId:w.server.accountId,cleanHash,...odd}));
    await assert.rejects(w.rpc.confirmImportDraft(draftId,1,cleanHash,'s'),{code:'BAD_RESPONSE',message:/再点一次保存/});
    w.heal();
    assert.equal((await w.rpc.confirmImportDraft(draftId,1,cleanHash,'s')).status,'SAVED');
  }
});
test('升级模板时回应的不是加一版的那一份，不当作已经存好，改过的内容还在',async t=>{
  for (const version of [1,3]) {
    const w=await world(t), {draftId}=await w.call('gwt_import',{filePath:w.filePath}), {id}=w.server.item;
    const {draftRevision}=await w.rpc.updateImportDraft(draftId,1,{overwriteTemplateId:id,expectedVersion:1,name:'改过的名称'}), {cleanHash}=await w.rpc.previewImportDraft(draftId,draftRevision);
    w.inject(SAVE,()=>reply({accountId:w.server.accountId,id,cleanHash,name:'通知模板',version}));
    await assert.rejects(w.rpc.confirmImportDraft(draftId,draftRevision,cleanHash,'s'),{code:'BAD_RESPONSE',message:/再点一次保存/},String(version));
    assert.equal((await w.rpc.getImportDraft(draftId,1,1)).name,'改过的名称');
    w.heal();
    const saved=await w.rpc.confirmImportDraft(draftId,draftRevision,cleanHash,'s');
    assert.deepEqual([saved.status,saved.version],['SAVED',2]);
  }
});
test('助手生成时断网，内容已暂存，带上新修订号就不用重发正文',async t=>{
  const w=await world(t), id=await job(w);
  await w.rpc.submitSupplementAndRender(id,1,{date:'日期',signer:'落款',doc_no:'文号'},'','s');
  w.inject(FILE,()=>{throw TypeError('fetch failed');});
  const failed=await w.call('gwt_render',{jobId:id,expectedRevision:2,fields:{title:'标题',addressee:'部门'},bodyMarkdown:'断网前写好的正文'});
  assert.equal(failed.code,'NETWORK');
  assert.match(failed.message,/已暂存.*expectedRevision 填 3.*不用重发/);
  w.heal();
  const result=await w.call('gwt_render',{jobId:id,expectedRevision:3});
  assert.equal(result.status,'GENERATED');
  assert.match(readZip(await readFile(result.outputPath)).get('word/document.xml').toString(),/断网前写好的正文/);
});
test('断网时一直在点也算在操作，不会过期；真过期了不再说内容还在',async t=>{
  const w=await world(t,{ttlMs:1500,waits:[20]}), d=await draft(w), j=await job(w), nap=ms=>new Promise(r=>setTimeout(r,ms));
  const tries=[()=>w.rpc.getImportDraft(d,1,20),()=>w.rpc.submitSupplementAndRender(j,1,values,'','s'),()=>w.rpc.getWritingJob(j)];
  w.inject(LIST,()=>{throw TypeError('fetch failed');},1e9);
  for(let i=0;i<8;i++){
    for(const run of tries) await assert.rejects(run(),{code:'NETWORK',message:/都还在/});
    await nap(300);
  }
  w.heal();
  assert.equal((await w.rpc.getImportDraft(d,1,20)).draftId,d);
  assert.equal((await w.rpc.getWritingJob(j)).jobId,j);
  w.inject(LIST,()=>{throw TypeError('fetch failed');},1e9);
  await nap(3200);
  for(const run of tries) await assert.rejects(run(),e=>e.code==='NETWORK' && !/还在/.test(e.message));
});
test('服务器没有开通模板库时，不说成「这份模板不在了」',async t=>{
  const w=await world(t);
  w.inject(LIST,()=>new Response('private',{status:404}));
  await assert.rejects(w.rpc.listTemplates(),{code:'HTTP_404',message:/模板库.*没有开通.*联系管理员/});
});
test('保存失败后磁盘上不留半截成品',async t=>{
  const w=await world(t), id=await job(w), before=(await readdir(w.dir)).length;
  w.inject(FILE,()=>broken(true));
  await assert.rejects(w.rpc.submitSupplementAndRender(id,1,values,'','s'));
  assert.equal((await readdir(w.dir)).length,before);
});
test('真实套接字：连上后不应答、应答到一半断开，换新连接后成功',async t=>{
  const state=service();
  let turn=0;
  const server=createServer(socket=>{
    socket.on('error',()=>{});
    socket.once('data',()=>{
      const body=JSON.stringify({code:200,data:{accountId:'21',items:state.items}}), head='HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n\r\n';
      if(turn===0){turn++;return;}
      if(turn===1){turn++;socket.write(head+body.slice(0,10));setTimeout(()=>socket.destroy(),5);return;}
      socket.end(head+body);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const api=createApiClient({get:()=>auth('http://127.0.0.1:'+server.address().port)},{allowTestHttp:true,...quick,waits:[150,500,500]});
  t.after(()=>api.dispose());
  assert.equal((await (await api.open()).list()).items.length,1);
  assert.equal(turn,2);
});
