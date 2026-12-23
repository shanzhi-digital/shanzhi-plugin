import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {auth,service,base} from './test-support.js';
import {createApiClient} from './api-client.js';
import {TemplateError} from './lib/common.js';

function cordisProxy(service){
  return new Proxy(service,{get(target,key,receiver){
    return key===Symbol.for('cordis.original') ? target : Reflect.get(target,key,receiver);
  }});
}
test('fresh Cordis proxies use the latest handle without invalidating or resubscribing',async t=>{
  const account=auth(), invalidate=t.mock.fn();
  const subscribe=t.mock.method(account,'onAiReadyAccountChange');
  const grant=t.mock.method(account,'getAiReadyDeviceGrant');
  const api=createApiClient({get:()=>cordisProxy(account)},{invalidate});
  t.after(()=>api.dispose());
  const first=await api.open();
  await api.open();
  await api.open();
  assert.equal(invalidate.mock.callCount(),0);
  assert.equal(subscribe.mock.callCount(),1);
  assert.equal(new Set(grant.mock.calls.map(call=>call.this)).size,3);
  first.verify();
});
test('replacing the underlying account invalidates old requests and moves the subscription',async t=>{
  const previous=auth(), next=auth(), invalidate=t.mock.fn();
  const subscribe=t.mock.method(next,'onAiReadyAccountChange');
  let current=previous;
  const api=createApiClient({get:()=>cordisProxy(current)},{invalidate});
  const first=await api.open();
  current=next;
  const second=await api.open();
  assert.equal(invalidate.mock.callCount(),1);
  assert.throws(first.verify,{code:'ACCOUNT_CHANGED'});
  assert.equal(subscribe.mock.callCount(),1);
  previous.switch();
  assert.equal(invalidate.mock.callCount(),1);
  second.verify();
  next.switch();
  assert.equal(invalidate.mock.callCount(),2);
  api.dispose();
  next.switch();
  assert.equal(invalidate.mock.callCount(),3);
});
test('hosts without the account grant and change APIs report AUTH',async ()=>{
  for(const account of [{},{...auth(),onAiReadyAccountChange:true},{...auth(),getAiReadyDeviceGrant:null},
    {...auth(),verifyAiReadyDeviceGrant:null}]){
    const api=createApiClient({get:()=>account});
    await assert.rejects(api.open(),e=>e instanceof TemplateError && e.code==='AUTH' && e.message==='请登录小智办公。');
    api.dispose();
  }
});

test('missing or invalid grants require login, unavailable verification reports NETWORK',async t=>{
  const account=auth(), api=createApiClient({get:()=>account},{pauses:[1,1]});
  t.after(()=>api.dispose());
  for(const value of [undefined,null,{}, {token:''},{token:'invalid',origin:'wrong'}]){
    account.getAiReadyDeviceGrant=async()=>value;
    await assert.rejects(api.open(),{code:'AUTH',message:'请登录小智办公。'});
  }
  for(const error of [Error('AIReady login verification is unavailable (503)'),TypeError('fetch failed'),Error('timeout')]){
    account.getAiReadyDeviceGrant=async()=>{throw error;};
    await assert.rejects(api.open(),{code:'NETWORK',message:'无法连接在线模板库，已自动重试仍未成功。请检查网络后再试。'});
  }
});

async function mock(t){
  const state=service(), requests=[];
  const server=createServer(async (req,res)=>{
    const parts=[];
    for await (const chunk of req) parts.push(chunk);
    const raw=Buffer.concat(parts);
    requests.push({method:req.method,url:req.url,auth:req.headers.authorization});
    if(state.redirect){res.writeHead(302,{location:'/unexpected'});res.end();return;}
    if(state.delay){state.delay();return;}
    const body=raw.length ? await new Response(raw,{headers:{'content-type':req.headers['content-type']}}).formData() : null;
    const answer=await state.fetch('http://localhost'+req.url,{method:req.method,headers:{Authorization:req.headers.authorization},redirect:'error',body});
    res.writeHead(answer.status,Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const account=auth('http://127.0.0.1:'+server.address().port);
  const api=createApiClient({get:()=>account},{allowTestHttp:true,pauses:[1,1]});
  t.after(()=>{api.dispose();server.closeAllConnections();server.close();});
  return {client:await api.open(),account,state,requests,server};
}
test('loopback mock exercises all six endpoints, authorization, multipart, queries and pinned download',async t=>{
  const {client,state,requests}=await mock(t);
  const d=state.detail;
  await client.list('通知');
  await client.save(null,{...d,clientRequestId:randomUUID()},state.cleanDocx);
  await client.save(d.id,{...d,clientRequestId:randomUUID(),expectedVersion:1},state.cleanDocx);
  assert.deepEqual(await client.detail(d.id,1),d);
  assert.deepEqual(await client.download(d.id,1,d.cleanHash),state.cleanDocx);
  assert.equal(await client.delete(d.id,1),null);
  assert.deepEqual(requests.map(r=>r.method+' '+r.url),['GET '+base+'?q='+encodeURIComponent('通知'),'POST '+base,'PUT '+base+'/'+d.id,
    'GET '+base+'/'+d.id+'?version=1','GET '+base+'/'+d.id+'/versions/1/clean-docx','DELETE '+base+'/'+d.id+'?expectedVersion=1']);
  assert.ok(requests.every(r=>r.auth==='Bearer test-only'));
  assert.equal(state.uploads[1].metadata.expectedVersion,1);
  assert.ok(!('expectedVersion' in state.uploads[0].metadata) && !('accountId' in state.uploads[0].metadata));
  assert.deepEqual(state.uploads[0].bytes,state.cleanDocx);
  state.badHash=true;
  await assert.rejects(client.download(d.id,1,d.cleanHash),{code:'HASH_MISMATCH'});
});
test('fixed messages on HTTP failures and no redirect, no offline fallback',async t=>{
  const {client,state,requests,server}=await mock(t);
  for(const status of [401,403,404,409,413,503]){
    state.status=status;
    await assert.rejects(client.list(),e=>e.code==='HTTP_'+status && !/private|test-only/.test(e.message));
  }
  state.status=0;
  state.redirect=true;
  await assert.rejects(client.list(),{code:'NETWORK'});
  assert.ok(requests.every(r=>r.url===base));
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await assert.rejects(client.list(),{code:'NETWORK'});
});
test('switch aborts an in-flight operation',async t=>{
  const {client,state,account}=await mock(t);
  const started=new Promise(resolve=>{state.delay=resolve;});
  const pending=client.list();
  await started;
  account.switch();
  await assert.rejects(pending,{code:'ACCOUNT_CHANGED'});
});
test('HTTPS required, no userinfo, URL path, invalid grant or default loopback',async ()=>{
  for (const origin of ['http://localhost','http://127.0.0.1','https://user@example.org','https://example.org/xyz','file:///tmp','http://foo.com']){
    const a=auth(origin),api=createApiClient({get:()=>a});
    await assert.rejects(api.open(),{code:'BAD_ORIGIN'});
    api.dispose();
  }
  const a=auth();
  a.verifyAiReadyDeviceGrant=()=>false;
  await assert.rejects(createApiClient({get:()=>a}).open(),{code:'AUTH'});
});
