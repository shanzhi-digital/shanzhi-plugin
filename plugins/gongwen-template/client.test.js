import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync('client.js','utf8');
test('every RPC method and ordered key matches the host signature',()=>{
  const remote=readFileSync('remote-service.js','utf8');
  const host=new Map([...remote.matchAll(/^    async (\w+)\(([^)]*)\)/gm)].map(([,method,list])=>{
    const keys=list.split(',').map(x=>x.trim());
    assert.ok(keys.every(k=>/^[a-zA-Z]\w*$/.test(k)));
    if(keys.at(-1)==='signal') keys.pop();
    return [method,keys];
  }));
  assert.equal(host.size,10);
  for(const method of ['confirmImportDraft','submitSupplementAndRender']) assert.equal(host.get(method).at(-1),'sessionId');
  const seen=new Set();
  for(const [,name,args] of source.matchAll(/rpcCall\(connection,\s*"(\w+)",\s*\{([^}]*)\}/g)){
    assert.deepEqual(args.split(',').filter(Boolean).map(k=>k.split(':')[0].trim()),host.get(name),name);
    seen.add(name);
  }
  assert.deepEqual(seen,new Set(host.keys()));
  assert.doesNotMatch(remote,/Remote\(\{\}\)/);
});
function load(){
  let client;
  const react={createElement:(type,props)=>({type,props})};
  vm.runInNewContext(source,{window:{__ModuleLoader__:{load(mod){client=mod.factory(()=>react);}}}});
  return client;
}
test('Cordis slots, hook-free detail guards and page isolation',()=>{
  const client=load(), slots=new Map(), services={
    slots:{inject(name,fn){fn();},register(meta,fn){slots.set(meta.name,fn);}},
    uiConversation:{events:{register(e){assert.equal(e.kind,'gongwenTemplate');}}}
  };
  client.apply(new Proxy({get:key=>services[key]},{get(o,k){assert.equal(k,'get');return o[k];}}));
  assert.equal(slots.size,5);
  for (const key of ['plugins.detail.actions','plugins.detail.badge']){
    assert.equal(slots.get(key)({subject:{kind:'bundle',pkg:{name:'other'}}}),null);
    assert.ok(slots.get(key)({subject:{kind:'bundle',pkg:{name:'@local/gongwen-template'}}}));
  }
  assert.equal(slots.get('plugins.bundle.config')({view:'summary'}),null);
});
test('conversation projection persists completion, ignores another tool and invalidates replaced calls',()=>{
  const def=load().eventDefinition;
  const start={type:'tool/call',seq:1,data:{turn:1,callId:'a',name:'gwt_render'}};
  const result={type:'tool/result',seq:2,surfaceOp:'append',data:{turn:1,message:{source:{callId:'a'},content:[{type:'text',text:JSON.stringify({kind:'gongwen-draft-supplement',jobId:'j'})}]}}};
  const finish={type:'plugin:gongwen-template/completion',seq:3,data:{turn:1,kind:'gongwen-generated-result',jobId:'j'}};
  const project=(...events)=>{
    let state=def.start({}, {event:events.shift()});
    for(const event of events) state=def.update({state},{event});
    return def.buildLocationData({state},'turn').value;
  };
  assert.equal(project(start,result)[0].jobId,'j');
  assert.equal(project(start,result,finish)[0].kind,'gongwen-generated-result');
  assert.equal(project({...start,data:{...start.data,name:'other'}},result).length,0);
  assert.equal(project(start,result,{data:{turn:1},surfaceOp:{op:'replace',startSeq:1,endSeq:2}}).length,0);
});
test('write cards take the caller from conversation context, never from tool payloads',()=>{
  const slots=new Map(),services={
    slots:{inject(name,fn){fn();},register(meta,fn){slots.set(meta.name,fn);}},
    uiConversation:{events:{register(){}}}
  };
  load().apply({get:key=>services[key]});
  const items=[{kind:'gongwen-template-review',draftId:'d',sessionId:'forged'},
    {kind:'gongwen-draft-supplement',jobId:'j',sessionId:'forged'}];
  const turn={data:new Map([['gongwenTemplate',items]])};
  for(const ctx of [{sessionId:'s'},{session:{id:'s'}},{}]){
    const tail=slots.get('conversation.chat.turnTail')({turn,...ctx});
    const cards=tail.type(tail.props);
    assert.equal(cards.length,2);
    for(const card of cards) assert.equal(card.props.sessionId,ctx.sessionId ?? ctx.session?.id);
  }
});
