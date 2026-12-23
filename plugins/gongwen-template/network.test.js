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
  send=async(url,options)=>{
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
  return {...h,lib,state,inject,heal};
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
    const w=await world(t), run=await prepare(w), before=w.lib.rows.size;
    w.inject(match,transient[fault],1);
    await run();
    assert.equal(w.state.calls,1);
    assert.equal(w.lib.rows.size,before+(name==='保存新模板' ? 1 : name==='删除模板' ? -1 : 0));
  }));
  for(const fault of [...faults,...Object.keys(refusals)]) runs.push(t.test('一直'+fault+'：说清下一步，恢复后原样再点就能接上',async t=>{
    const w=await world(t), run=await prepare(w), status=refusals[fault];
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
test('保存其实已经成功时，改名再存不会多出一份，刷新后显示已保存',async t=>{
  const w=await world(t), id=await draft(w), {cleanHash}=await w.rpc.previewImportDraft(id,1);
  w.inject(SAVE,()=>{throw TypeError('fetch failed');},99,true);
  const error=await w.rpc.confirmImportDraft(id,1,cleanHash,'s').catch(e=>e);
  assert.equal(error.code,'NETWORK');
  assert.match(error.message,/可能已经存好.*不会存成两份/);
  w.heal();
  await assert.rejects(w.rpc.updateImportDraft(id,1,{name:'另一个名字'}),{code:'SAVED'});
  const card=await w.rpc.getImportDraft(id,1,20);
  assert.equal(card.status,'SAVED');
  assert.equal(card.version,1);
  assert.equal(w.lib.rows.size,2);
  assert.equal(w.lib.log.filter(s=>s==='POST ').length,3);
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
test('生成时断网，本人填的内容留在补充卡里，修订号不变，助手不能覆盖',async t=>{
  const w=await world(t), id=await job(w);
  w.inject(FILE,()=>{throw TypeError('fetch failed');});
  await assert.rejects(w.rpc.submitSupplementAndRender(id,1,values,'','s'),e=>/内容都还在/.test(e.message));
  const card=await w.rpc.getWritingJob(id);
  assert.equal(card.jobRevision,1);
  assert.equal(card.fields.signer,'落款');
  assert.equal(card.bodyMarkdown,'正文内容');
  assert.ok(card.protected.includes('bodyMarkdown'));
  w.heal();
  assert.equal((await w.call('gwt_render',{jobId:id,expectedRevision:1,fields:{title:'擅改'}})).code,'USER_ONLY');
  assert.equal((await w.rpc.submitSupplementAndRender(id,1,{},'','s')).status,'GENERATED');
});
test('助手生成时断网，内容已暂存，不用重发正文',async t=>{
  const w=await world(t), id=await job(w);
  await w.rpc.submitSupplementAndRender(id,1,{date:'日期',signer:'落款',doc_no:'文号'},'','s');
  w.inject(FILE,()=>{throw TypeError('fetch failed');});
  const failed=await w.call('gwt_render',{jobId:id,expectedRevision:2,fields:{title:'标题',addressee:'部门'},bodyMarkdown:'断网前写好的正文'});
  assert.equal(failed.code,'NETWORK');
  assert.match(failed.message,/已暂存.*不用重发/);
  w.heal();
  const result=await w.call('gwt_render',{jobId:id,expectedRevision:2});
  assert.equal(result.status,'GENERATED');
  assert.match(readZip(await readFile(result.outputPath)).get('word/document.xml').toString(),/断网前写好的正文/);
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
