import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {fixture,p} from './fixtures.js';
import vm from 'node:vm';
import {harness} from './test-support.js';

const source=readFileSync('client.js','utf8');
test('every RPC method and ordered key matches the host signature',()=>{
  const remote=readFileSync('remote-service.js','utf8');
  const host=new Map([...remote.matchAll(/^    async (\w+)\(([^)]*)\)/gm)].map(([,method,list])=>{
    const keys=list.split(',').map(x=>x.trim());
    assert.ok(keys.every(k=>/^[a-zA-Z]\w*$/.test(k)));
    if(keys.at(-1)==='signal') keys.pop();
    return [method,keys];
  }));
  assert.equal(host.size,15);
  assert.deepEqual(host.get('listPickLines'),['draftId','item','from','query']);
  assert.deepEqual(host.get('previewOutput'),['outputPath']);
  assert.deepEqual(host.get('getTemplateDetail'),['templateId','version']);
  assert.deepEqual(host.get('previewTemplate'),['templateId','version','mode','openExternal']);
  assert.deepEqual(host.get('openDocument'),['kind','targetId','revision','sessionId']);
  assert.deepEqual(host.get('previewImportDraft'),['draftId','expectedRevision','mode']);
  for(const method of ['confirmImportDraft','submitSupplementAndRender','openDocument']) assert.equal(host.get(method).at(-1),'sessionId');
  const seen=new Set();
  for(const [,name,args] of source.matchAll(/rpcCall\(connection,\s*"(\w+)",\s*\{([^}]*)\}/g)){
    assert.deepEqual(args.split(',').filter(Boolean).map(k=>k.split(':')[0].trim()),host.get(name),name);
    seen.add(name);
  }
  assert.deepEqual(seen,new Set(host.keys()));
  assert.doesNotMatch(remote,/Remote\(\{\}\)/);
});
function load(react={createElement:(type,props)=>({type,props})}){
  let client;
  vm.runInNewContext(source,{setTimeout:(...args)=>setTimeout(...args),clearTimeout:id=>clearTimeout(id),window:{__ModuleLoader__:{load(mod){client=mod.factory(()=>react);}}}});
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
  assert.equal(project({...finish,data:{...finish.data,jobId:undefined,outputPath:'/saved.docx'}})[0].outputPath,'/saved.docx');
  assert.equal(project({...start,data:{...start.data,name:'other'}},result).length,0);
  assert.equal(project(start,result,{data:{turn:1},surfaceOp:{op:'replace',startSeq:1,endSeq:2}}).length,0);
});
test('TurnTail passes the viewer and caller from conversation context, never from tool payloads',()=>{
  const openFile=()=>{},sidebarRight={},slots=new Map(),services={
    sidebarRight,
    slots:{inject(name,fn){fn();},register(meta,fn){slots.set(meta.name,{meta,render:fn});}},
    uiConversation:{events:{register(){}}}
  };
  load().apply({get:key=>services[key]});
  const items=[{kind:'gongwen-template-review',draftId:'d',sessionId:'forged'},
    {kind:'gongwen-draft-supplement',jobId:'j',sessionId:'forged'},
    {kind:'gongwen-generated-result',jobId:'out',sessionId:'forged'}];
  const turn={data:new Map([['gongwenTemplate',items]])};
  const {meta,render}=slots.get('conversation.chat.turnTail');
  assert.equal(typeof meta.inject,'function');
  const injected=meta.inject('sess-live');
  assert.deepEqual({...injected},{sessionId:'sess-live'});
  for(const ctx of [injected,{sessionId:'s'},{session:{id:'s'}},{}]){
    const tail=render({turn,openFile,...ctx});
    const cards=tail.type(tail.props);
    assert.deepEqual(Array.from(cards,card=>card.type.name),['Review','Supplement','Result']);
    for(const card of cards){
      assert.equal(card.props.sessionId,ctx.sessionId ?? ctx.session?.id);
      assert.equal(card.props.openFile,openFile);
      assert.equal(card.props.sidebarRight,sidebarRight);
    }
  }
});

// Retain hook state across simulated clicks on a card or plugin slot.
async function mountCard(item,{openFile,sidebarRight,sessionId='s',respond,uiWorkspace,slot,props,siblings=[],folded=false,more=[]}={}){
  const hooks=[],nodes=[],calls=[],slots=new Map();
  let cursor=0;
  const react={
    createElement(type,props,...children){
      if(typeof type==='function') return type({...props,children});
      const node={type,props,children:children.flat(Infinity)};
      nodes.push(node);
      return node;
    },
    useState(initial){
      const i=cursor++;
      if(!(i in hooks)) hooks[i]=initial;
      return [hooks[i],value=>{hooks[i]=typeof value==='function'?value(hooks[i]):value;}];
    },
    useRef(initial){return hooks[cursor++]??={current:initial};},
    useEffect(effect,deps){
      const i=cursor++, old=hooks[i];
      if(!old || deps?.some((d,k)=>d!==old[k])){
        const now=hooks[i]=[...deps || []];
        // 和真的一样，换掉、关掉以前先收尾。
        queueMicrotask(()=>{old?.off?.();const off=effect();if(typeof off==='function') now.off=off;});
      }
    }
  };
  const services={
    slots:{inject(name,fn){fn();},register(meta,fn){slots.set(meta.name,fn);}},
    uiConversation:{events:{register(){}}},sidebarRight,uiWorkspace,
    connection:{rpc:{async call(_,route,{args}){
      const method=route.split('/').at(-1);
      calls.push({method,args:{...args}});
      return {ok:true,value:await respond?.(method,args)};
    }}}
  };
  load(react).apply({get:key=>services[key]});
  const turn={data:new Map([['gongwenTemplate',[item,...more]]])};
  function render(){
    cursor=nodes.length=0;
    for(const name of siblings) slots.get(name)(props);
    if(slot) slots.get(slot)(props);
    else slots.get('conversation.chat.turnTail')({turn,sessionId,openFile});
    // 这次没画出来的部件算关掉了，再打开时从头来。
    for(const gone of hooks.splice(cursor)) gone?.off?.();
  }
  render();
  const initial=nodes.slice();
  await new Promise(resolve=>setImmediate(resolve));
  render();
  const button=label=>nodes.find(n=>n.type==='button' && (n.children.includes(label) || n.props['aria-label']===label));
  // 多数用例检查逐段明细，默认展开。
  const detail=button('逐段查看和修改 ▸');
  if(detail && !folded){detail.props.onClick();render();}
  return {
    nodes,calls,button,initial,
    async settle(){await new Promise(resolve=>setImmediate(resolve));render();},
    /** 整张卡片关掉再打开，例如切到别的对话又回来。 */
    async reopen(){for(const gone of hooks.splice(0)) gone?.off?.();render();await this.settle();},
    text:()=>nodes.flatMap(n=>n.children).filter(c=>typeof c==='string').join('\n'),
    async click(label){
      const el=button(label);
      assert.ok(el && !el.props.disabled,label);
      await el.props.onClick();
      render();
    },
    change(node,target){node.props.onChange({target});render();}
  };
}
const review={kind:'gongwen-template-review',draftId:'d'};
const block=(id,disposition,role,text,extra={})=>({id,part:'word/document.xml',disposition,role,text,slots:[],...extra});
const title={key:'title',label:'公文标题',required:true,policy:'model',kind:'single'};
const docNo={key:'doc_no',label:'发文字号',required:true,policy:'user_only',kind:'single'};
const draft={draftRevision:1,name:'通知模板',docType:'通知',templates:[],warnings:[],images:[],total:5,
  reviewCount:0,flowCount:2,blankCount:1,keepCount:0,removeCount:0,
  blocks:[block('b1','FIELD','doc_no','旧文号',{slots:[docNo]}),block('b2','FIELD','title','旧标题',{slots:[title]}),
    block('b3','FLOW','h1','旧章节'),block('b4','FLOW','body','旧段落'),block('b5','KEEP','body',' ')],
  fieldSummary:[{...docNo,id:'b1',index:1,sample:'示例政发〔2026〕12号'},
    {...title,id:'b2',index:2,sample:'关于开展重点工作专项督查的通知'}]};
const result={kind:'gongwen-generated-result',status:'GENERATED',jobId:'job',outputPath:'/tmp/成品 #1.docx'};
const control=(card,label)=>card.nodes.find(n=>n.type==='label' && n.children.includes(label))?.children.find(c=>c?.type);
const mode=(card,id)=>card.nodes.find(n=>n.type==='select' && n.props['aria-label']?.includes('#'+id));
const options=select=>select.children.filter(c=>c?.type==='option' && !c.props.disabled).map(c=>c.children[0]);
const preview=args=>({mode:args.mode,draftRevision:args.expectedRevision,previewPath:'/'+args.mode+'.docx',cleanHash:'master'});
test('请求超过 5 秒没回来时说明网络较慢，回来或出错后收起；生成预览时说的是检查版式',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let hold=false, release;
  const card=await mountCard(review,{respond(method,args){
    const value=method==='getImportDraft' ? draft : method==='previewImportDraft' ? preview(args) : undefined;
    return hold ? new Promise((resolve,reject)=>{release={done:()=>resolve(value),fail:()=>reject(Error('断开'))};}) : value;
  }});
  const slow='网络较慢，正在重试，请稍等…', waiting=async label=>{hold=true;const act=card.button(label).props.onClick();await card.settle();return {act};};
  for(const end of ['done','fail']){
    const {act}=await waiting('刷新');
    t.mock.timers.tick(4900);await card.settle();
    assert.ok(card.text().includes('处理中…')&&!card.text().includes(slow),end);
    t.mock.timers.tick(200);await card.settle();
    assert.ok(card.text().includes(slow)&&!card.text().includes('处理中…'),end);
    release[end]();await act;await card.settle();
    assert.ok(!card.text().includes(slow)&&!card.text().includes('处理中…'),end);
    hold=false;
    await card.click('刷新');
    // 上一次的计时不能带到下一次。
    t.mock.timers.tick(9000);await card.settle();
    assert.ok(!card.text().includes(slow),end);
  }
  // 预览要生成文件并量版式，慢不一定是网络的原因。
  const {act}=await waiting('预览模板效果');
  t.mock.timers.tick(5100);await card.settle();
  assert.ok(card.text().includes('正在生成并检查版式，请稍等…')&&!card.text().includes(slow));
  release.done();await act;
});
test('Review auto-saves edits, previews the new revision, switches views and confirms only the current master',async()=>{
  const files=[];
  let data=draft;
  const card=await mountCard(review,{openFile:path=>files.push(path),respond(method,args){
    if(method==='getImportDraft') return data;
    if(method==='updateImportDraft'){
      assert.equal(args.expectedRevision,data.draftRevision);
      data={...data,...args.patch,draftRevision:data.draftRevision+1};
      return {draftRevision:data.draftRevision};
    }
    if(method==='previewImportDraft') return preview(args);
    if(method==='confirmImportDraft') return {status:'SAVED',name:data.name,version:1};
  }});
  assert.deepEqual(card.calls[0],{method:'getImportDraft',args:{draftId:'d',page:1,pageSize:50,quick:true}});
  assert.match(card.text(),/已自动识别/);
  assert.match(card.text(),/AI 撰写 1.*人工填写 1.*正文区 2 段.*固定保留 0/s);
  assert.match(card.text(),/1.*发文字号.*例：示例政发〔2026〕12号.*2.*公文标题.*例：关于开展重点工作专项督查的通知/s);
  assert.doesNotMatch(card.text(),/保存修改|请先保存|原始定位|必填|仅人工填写|旧段落|摘要/);
  await card.click('模板详情与保存方式 ▸');
  assert.ok(control(card,'摘要'));
  card.change(control(card,'模板名称'),{value:'新模板'});
  await card.click('预览模板效果');
  assert.deepEqual({...card.calls[1].args.patch},{name:'新模板'});
  assert.equal(card.calls[1].method,'updateImportDraft');
  assert.deepEqual(card.calls[2],{method:'previewImportDraft',args:{draftId:'d',expectedRevision:2,mode:'annotated'}});
  assert.ok(card.button('确认并保存模板'));
  assert.ok(card.button('标注模式').props['aria-pressed']);
  assert.match(card.text(),/✓ 预览已生成（侧栏使用通用字体防乱码，母版与成品保留原字体）/);
  await card.click('成稿效果');
  assert.deepEqual(card.calls.at(-1),{method:'previewImportDraft',args:{draftId:'d',expectedRevision:2,mode:'clean'}});
  assert.ok(card.button('成稿效果').props['aria-pressed']);
  card.change(control(card,'文种'),{value:'报告'});
  assert.ok(!card.button('确认并保存模板') && !card.button('右侧查看') && card.button('预览模板效果'));
  await card.click('标注模式');
  assert.deepEqual(card.calls.filter(c=>c.method==='previewImportDraft').at(-1).args,{draftId:'d',expectedRevision:3,mode:'annotated'});
  assert.deepEqual(files,['/annotated.docx','/clean.docx','/annotated.docx']);
  await card.click('确认并保存模板');
  assert.deepEqual(card.calls.at(-1),{method:'confirmImportDraft',args:{draftId:'d',expectedRevision:3,expectedCleanHash:'master',sessionId:'s'}});
  assert.match(card.text(),/已保存.*新模板 · v1/s);
});
const outline=(doubts=[])=>({kind:'single',doubts,items:[
  {item:'title',label:'标题',text:'关于示例工作的通知',count:1,status:doubts.length?'ask':'found'},
  {item:'doc_no',label:'文号',text:'',count:0,status:'missing'},{item:'date',label:'日期',text:'',count:0,status:'absent'},{item:'body',label:'正文',text:'现将有关事项 …… 特此通知。',count:4,status:'found'}]});
test('the first screen shows the summary, asks one tap per doubt and keeps saving closed until none remain',async()=>{
  const doubts=['t','a','b','c'].map((id,i)=>({id,item:'title',question:'标题是哪一段？',reason:'疑问'+i,now:'「丙」',options:['「甲」','「乙」']}));
  let data={...draft,outline:outline(doubts)};
  const card=await mountCard(review,{folded:true,openFile:()=>{},respond(method,args){
    if(method==='getImportDraft') return data;
    if(method==='updateImportDraft'){
      data={...data,draftRevision:data.draftRevision+1,outline:outline(data.outline.doubts.filter(d=>d.id!==args.patch.answer.id))};
      return {draftRevision:data.draftRevision};
    }
    return preview(args);
  }});
  for(const words of ['关于示例工作的通知','请确认','没找到','来样里没有','✓ 已认出','有 4 处需要您确认']) assert.ok(card.text().includes(words),words);
  assert.match(card.text(),/待确认 4 项/);
  assert.doesNotMatch(card.text(),/需要填写 \/ 生成的区域|疑问3/);
  await card.click('查看其余 1 处');
  assert.match(card.text(),/疑问3/);
  await card.click('预览模板效果');
  assert.ok(card.button('请先确认上面 4 处').props.disabled);
  for(let i=0;i<4;i++){
    await card.click(i%2?'现在的识别没错：「丙」':'应该是：「乙」');
    const {args}=card.calls.filter(c=>c.method==='updateImportDraft').at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(args)),{draftId:'d',expectedRevision:i+1,patch:{answer:{id:doubts[i].id,choice:i%2?null:1}}});
  }
  assert.match(card.text(),/已自动识别/);
  await card.click('预览模板效果');
  assert.ok(!card.button('确认并保存模板').props.disabled);
});
const picked=args=>JSON.parse(JSON.stringify(args));
const pickLines=(item,over={})=>({draftRevision:1,item,limit:item.startsWith('body_')?1:4,total:62,from:0,size:30,selected:['b1'],lines:[{id:'b1',text:'关于示例工作'},{id:'b2',text:'的通知'},{id:'b9',text:'单元格',cell:true}],...over});
test('any of the six results can be corrected by pointing at the right paragraphs',async()=>{
  const lists=[];
  const card=await mountCard(review,{folded:true,respond(method,args){
    if(method==='listPickLines'){lists.push(picked(args));return pickLines(args.item,args.from?{from:args.from,lines:[{id:'b40',text:'靠后的一段'}]}:{});}
    if(method==='updateImportDraft') return {draftRevision:2};
    return {...draft,outline:outline()};
  }});
  await card.click('修改标题');
  assert.deepEqual(lists.at(-1),{draftId:'d',item:'title',from:null,query:''});
  assert.match(card.text(),/标题是哪几段？.*✓ 关于示例工作.*的通知.*单元格（表格里）.*后面还有 59 段.*就是选中的 1 段/s);
  await card.click('的通知');
  await card.click('▾ 后面还有 59 段');
  assert.deepEqual(lists.at(-1),{draftId:'d',item:'title',from:3,query:''});
  assert.match(card.text(),/靠后的一段.*就是选中的 2 段/s);
  await card.click('就是选中的 2 段');
  assert.deepEqual(picked(card.calls.filter(c=>c.method==='updateImportDraft').at(-1).args),{draftId:'d',expectedRevision:1,patch:{pick:{item:'title',ids:['b1','b2']}}});
  assert.doesNotMatch(card.text(),/标题是哪几段？/);
  await card.click('修改文号');
  await card.click('来样里没有');
  assert.deepEqual(picked(card.calls.filter(c=>c.method==='updateImportDraft').at(-1).args.patch),{pick:{item:'doc_no',ids:[]}});
  // 正文只指开头和结尾，各点一段。
  await card.click('修改正文');
  assert.ok(!card.button('来样里没有') && card.button('来样里没有正文'));
  await card.click('到哪里结束');
  assert.ok(!card.button('来样里没有正文'));
  assert.equal(lists.at(-1).item,'body_end');
  await card.click('的通知');
  await card.click('就是这一段');
  assert.deepEqual(picked(card.calls.filter(c=>c.method==='updateImportDraft').at(-1).args.patch),{pick:{item:'body_end',ids:['b2']}});
});
test('a choice made on an older draft is dropped when the draft changes, never sent with the new revision',async()=>{
  let data={...draft,outline:outline()}, listed=1;
  const card=await mountCard(review,{folded:true,respond:(method,args)=>method==='listPickLines'?pickLines(args.item,{draftRevision:listed}):method==='updateImportDraft'?{draftRevision:9}:data});
  await card.click('修改标题');
  assert.ok(card.button('就是选中的 1 段'));
  // 另一个窗口改过草稿，这里点了刷新。
  data={...data,draftRevision:2};
  listed=2;
  await card.click('刷新');
  assert.ok(!card.button('就是选中的 1 段'));
  await card.click('修改标题');
  assert.ok(card.button('就是选中的 1 段'));
  // 还没刷新就打开选择器时，先换成最新结果。
  await card.click('收起');
  data={...data,draftRevision:3};
  listed=3;
  await card.click('修改标题');
  assert.ok(!card.button('就是选中的 1 段'));
  assert.equal(card.calls.at(-1).method,'getImportDraft');
  assert.ok(!card.calls.some(c=>c.method==='updateImportDraft'));
});
test('unsaved edits survive when another window changed the draft',async()=>{
  const card=await mountCard(review,{folded:true,respond:(method,args)=>method==='listPickLines'?pickLines(args.item,{draftRevision:2}):{...draft,outline:outline()}});
  card.change(control(card,'模板名称'),{value:'本地新名'});
  await card.click('修改标题');
  // 先换成最新结果，手里的修改原样留着。
  assert.equal(control(card,'模板名称').props.value,'本地新名');
  assert.equal(card.calls.filter(c=>c.method==='getImportDraft').length,2);
  assert.ok(card.button('放弃修改'));
});
const failure=(code,message)=>Object.assign(Error(message),{local:true,code});
/** 接真实宿主。出错时和真的通道一样，带着错误码和说明回来。 */
const onHost=rpc=>(method,args)=>rpc[method](...structuredClone(Object.values(args))).catch(e=>{throw failure(e.code,e.message);});
test('导入卡刷新后，没提交的修改还在，别处的改动也换成最新；两边都改了的留手里的并提示',async()=>{
  const images=[{id:'img1',placement:'header',format:'png',supported:true,keep:false}];
  let data={...draft,summary:'',images,templates:[{id:'T',name:'通知',currentVersion:1}]};
  const sent=[], card=await mountCard(review,{openFile:()=>{},respond(method,args){
    if(method==='getImportDraft') return data;
    if(method==='updateImportDraft'){
      if(args.expectedRevision!==data.draftRevision) throw failure('REVISION_CONFLICT','内容已更新，请刷新核对卡，当前修订号为 '+data.draftRevision+'。');
      sent.push(picked(args));
      data={...data,name:args.patch.name,draftRevision:data.draftRevision+1};
      return {draftRevision:data.draftRevision};
    }
    return preview(args);
  }});
  card.change(control(card,'模板名称'),{value:'修改后的名称'});
  card.change(control(card,'保留 版头 · img1 · png'),{checked:true});
  card.change(mode(card,2),{value:'user_only'});
  await card.click('刷新');
  assert.equal(control(card,'模板名称').props.value,'修改后的名称');
  assert.equal(mode(card,2).props.value,'user_only');
  assert.doesNotMatch(card.text(),/也有新的改动/);
  // 另一个窗口改了名称、文种和标题字段的名称。
  data={...data,draftRevision:2,name:'别处的名称',docType:'函',blocks:data.blocks.map(b=>b.id==='b2'?{...b,slots:[{...title,label:'通知标题'}]}:b)};
  await card.click('预览模板效果');
  assert.match(card.text(),/请刷新核对卡/);
  await card.click('刷新');
  assert.equal(control(card,'模板名称').props.value,'修改后的名称');
  assert.equal(control(card,'文种').props.value,'函');
  assert.equal(control(card,'保留 版头 · img1 · png').props.checked,true);
  assert.match(card.text(),/「模板名称」也有新的改动，已先保留您手里的修改。不想要的话，请点「放弃修改」。/);
  await card.click('预览模板效果');
  assert.equal(sent.length,1);
  assert.equal(sent[0].expectedRevision,2);
  assert.deepEqual(sent[0].patch,{name:'修改后的名称',images:[{id:'img1',keep:true}],
    blocks:[{id:'b2',disposition:'FIELD',slots:[{...title,label:'通知标题',policy:'user_only'}]}]});
  // 交上去以后就不算没提交的了。
  assert.ok(!card.button('放弃修改') && card.button('确认并保存模板'));
  assert.doesNotMatch(card.text(),/也有新的改动/);
});
test('点「放弃修改」才清空手里的修改，之后刷新和重开都不再出现',async()=>{
  const card=await mountCard(review,{respond:()=>draft});
  assert.ok(!card.button('放弃修改'));
  card.change(control(card,'模板名称'),{value:'新名'});
  await card.click('放弃修改');
  assert.equal(control(card,'模板名称').props.value,'通知模板');
  assert.equal(card.calls.length,1);
  await card.click('刷新');
  await card.reopen();
  assert.equal(control(card,'模板名称').props.value,'通知模板');
  assert.ok(!card.button('放弃修改'));
});
test('导入卡关掉再打开，回到原来那一页，没提交的修改还在，已经提交的不会再冒出来',async()=>{
  let revision=1;
  const card=await mountCard(review,{respond:(method,args)=>method==='updateImportDraft'?{draftRevision:++revision}:
    {...draft,draftRevision:revision,summary:'',total:51,reviewCount:1,blocks:args.page===1?draft.blocks:[block('b51','REVIEW','body','末段')]}});
  await card.click('下一页');
  card.change(mode(card,51),{value:'REMOVE'});
  await card.click('模板详情与保存方式 ▸');
  card.change(control(card,'摘要'),{value:'写了一半的摘要'});
  await card.reopen();
  assert.match(card.text(),/2 \/ 2/);
  // 折叠着的地方也有没提交的修改时直接展开。
  assert.equal(control(card,'摘要').props.value,'写了一半的摘要');
  await card.click('上一页');
  const {patch}=picked(card.calls.find(c=>c.method==='updateImportDraft').args);
  assert.deepEqual(patch,{blocks:[{id:'b51',disposition:'REMOVE'}],summary:'写了一半的摘要'});
  await card.reopen();
  assert.match(card.text(),/1 \/ 2/);
  assert.ok(!card.button('放弃修改'));
});
test('刷新时段落已经重新分组：手里只改过的那几样放到新的字段上，已经一样的不再重复提交',async()=>{
  const cell=(id,key,label,over={})=>block(id,'FIELD','cell','原文'+id,{cell:true,slots:[{...title,key,label,kind:'cell',...over}]});
  let data={...draft,total:7,blocks:[...draft.blocks,cell('b6','unit','单位'),cell('b7','phone','电话')]};
  const sent=[], card=await mountCard(review,{openFile:()=>{},respond(method,args){
    if(method==='updateImportDraft'){sent.push(picked(args.patch));return {draftRevision:3};}
    return method==='getImportDraft'?data:preview(args);
  }});
  await card.click('查看详情 单位');
  card.change(control(card,'字段名称'),{value:'报送单位'});
  await card.click('查看详情 报送单位');
  card.change(mode(card,7),{value:'user_only'});
  await card.click('正文内容 · 2 段样式原型 · AI 撰写 ▸');
  card.change(mode(card,3),{value:'KEEP'});
  data={...data,draftRevision:2,blocks:[...draft.blocks.map(b=>b.id==='b3'?{...b,disposition:'KEEP'}:b),
    cell('b6','field_1','单位（第 1 行）',{required:false,origin:{key:'unit',label:'单位',required:true}}),cell('b7','phone','电话',{policy:'user_only'})]};
  await card.click('刷新');
  assert.match(card.text(),/「表格单元格 · #6」也有新的改动/);
  await card.click('预览模板效果');
  assert.deepEqual(sent,[{blocks:[{id:'b6',disposition:'FIELD',slots:[{...title,key:'field_1',label:'报送单位',kind:'cell',required:false,origin:{key:'unit',label:'单位',required:true}}]}]}]);
});
test('选好的升级对象又出了新版本时换成最新一版再提交，已经不在了的请用户重选',async()=>{
  let templates=[{id:'T',name:'通知',currentVersion:1}];
  const sent=[], card=await mountCard(review,{openFile:()=>{},respond(method,args){
    if(method==='updateImportDraft'){
      if(args.patch.expectedVersion!==templates[0].currentVersion) throw failure('REVISION_CONFLICT','这份模板刚在别处更新过，现在是第 2 版。请刷新后再操作。');
      sent.push(picked(args.patch));
      return {draftRevision:2};
    }
    return method==='getImportDraft'?{...draft,summary:'',overwriteTemplateId:null,expectedVersion:null,templates}:preview(args);
  }});
  const target=()=>control(card,'保存方式');
  await card.click('模板详情与保存方式 ▸');
  card.change(target(),{value:'T'});
  templates=[{id:'T',name:'通知',currentVersion:2}];
  await card.click('预览模板效果');
  assert.match(card.text(),/请刷新后再操作/);
  await card.click('刷新');
  assert.equal(target().props.value,'T');
  assert.match(card.text(),/「保存方式」也有新的改动/);
  // 没了的那一份不能悄悄换成别的，要重新选过才能预览。
  templates=[];
  await card.click('刷新');
  assert.match(card.text(),/您选的那份模板已经不在了，请重新选择保存方式。/);
  assert.equal(target().props.value,'T');
  assert.ok(target().children.some(o=>o?.props?.disabled && o.children.includes('请重新选择')));
  assert.ok(card.button('预览模板效果').props.disabled);
  templates=[{id:'T2',name:'通知二',currentVersion:2}];
  await card.click('刷新');
  assert.ok(card.button('预览模板效果').props.disabled);
  card.change(target(),{value:'T2'});
  assert.doesNotMatch(card.text(),/已经不在了/);
  await card.click('预览模板效果');
  assert.deepEqual(sent,[{overwriteTemplateId:'T2',expectedVersion:2}]);
});
test('新选的升级对象被删掉后，不会退回以前选过的那一份继续发布',async()=>{
  let data={...draft,summary:'',overwriteTemplateId:'A',expectedVersion:1,templates:[{id:'A',name:'甲',currentVersion:1},{id:'B',name:'乙',currentVersion:1}]};
  const card=await mountCard(review,{openFile:()=>{},respond(method,args){
    if(method==='updateImportDraft'){data={...data,...args.patch,draftRevision:data.draftRevision+1};return {draftRevision:data.draftRevision};}
    return method==='getImportDraft'?data:preview(args);
  }});
  const target=()=>control(card,'保存方式'), gone=()=>{
    assert.match(card.text(),/已经不在了，请重新选择保存方式/);
    for(const label of ['预览模板效果','确认发布新版本','标注模式','成稿效果']) assert.ok(!card.button(label) || card.button(label).props.disabled,label);
  };
  await card.click('预览模板效果');
  card.change(target(),{value:'B'});
  card.change(control(card,'摘要'),{value:'给乙的更新'});
  data={...data,templates:data.templates.slice(0,1)};
  await card.click('刷新');
  gone();
  assert.equal(control(card,'摘要').props.value,'给乙的更新');
  await card.reopen();
  gone();
  card.change(target(),{value:''});
  await card.click('预览模板效果');
  assert.deepEqual([data.overwriteTemplateId,data.summary],[null,'给乙的更新']);
  // 已经交上去的那一份后来被删，也一样要重新选。
  data={...data,overwriteTemplateId:'B',expectedVersion:1};
  await card.click('刷新');
  gone();
});
test('重新识别后字段变了，没提交的修改不会写到别的字段上，点名说明并留着，认回来时再放上去',async t=>{
  const {rpc,call,filePath}=await harness(t), para=(t,jc='left',sz=32)=>'<w:p><w:pPr><w:jc w:val="'+jc+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+sz+'"/></w:rPr><w:t>'+t+'</w:t></w:r></w:p>';
  const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
  await writeFile(filePath,fixture([para('关于开展示例工作的通知','center',44),para('各有关单位：'),para(long),para(long.replace('示例','试点')),para('银竹水务局　2025年7月31日','right'),para('2025年9月17日','right')].join('')));
  const item=await call('gwt_import',{filePath}), card=await mountCard(item,{openFile:()=>{},respond:onHost(rpc)});
  const slots=async()=>(await rpc.getImportDraft(item.draftId,1,50)).blocks.find(b=>b.id==='b5').slots.map(s=>[s.key,s.label,s.required]);
  const rename=async(from,to)=>{await card.click('查看详情 '+from);card.change(control(card,'字段名称'),{value:to});await card.click('查看详情 '+to);};
  await rename('成文日期','签约日期');
  card.change(control(card,'模板名称'),{value:'新名称'});
  // 别的窗口把日期指到了下一行，这一段只剩落款。
  await rpc.updateImportDraft(item.draftId,1,{pick:{item:'date',ids:['b6']}});
  await card.reopen();
  assert.match(card.text(),/「成文日期 · #5」的修改对不上重新识别后的字段，没有放进去，先替您留着/);
  assert.ok(card.button('放弃修改'));
  await card.click('预览模板效果');
  const [{patch}]=card.calls.filter(c=>c.method==='updateImportDraft').map(c=>picked(c.args));
  assert.deepEqual(patch,{name:'新名称'});
  assert.deepEqual(await slots(),[['signer','落款机关',false]]);
  // 交过别的修改、关掉再开，这一条还留着。
  await card.reopen();
  assert.match(card.text(),/「成文日期 · #5」的修改对不上/);
  await rpc.updateImportDraft(item.draftId,3,{pick:{item:'date',ids:['b5']}});
  // 认回来了但整段先清除着，不把它又变回字段。
  await rpc.updateImportDraft(item.draftId,4,{blocks:[{id:'b5',disposition:'REMOVE'}]});
  await card.click('刷新');
  assert.match(card.text(),/「成文日期 · #5」的修改对不上/);
  await rpc.updateImportDraft(item.draftId,5,{blocks:[{id:'b5',disposition:'FIELD'}]});
  await card.click('刷新');
  assert.doesNotMatch(card.text(),/对不上重新识别后的字段/);
  await card.click('预览模板效果');
  assert.deepEqual(await slots(),[['signer','落款机关',false],['date','签约日期',false]]);
});
test('同一段从日期改认成落款，原先对日期的修改不会写进落款；点「放弃修改」就不再提',async()=>{
  const day={...docNo,key:'date',label:'成文日期',required:false,start:0,end:10}, tail=slots=>block('b6','FIELD','date','2025年9月17日',{slots});
  let data={...draft,total:6,blocks:[...draft.blocks,tail([day])]};
  const card=await mountCard(review,{respond:()=>data});
  await card.click('查看详情 成文日期');
  card.change(control(card,'必填'),{checked:true});
  data={...data,draftRevision:2,blocks:[...draft.blocks,tail([{...day,key:'signer',label:'落款机关',family:'signer'}])]};
  await card.click('刷新');
  assert.equal(control(card,'必填').props.checked,false);
  assert.match(card.text(),/「成文日期 · #6」的修改对不上/);
  await card.click('刷新');
  assert.match(card.text(),/「成文日期 · #6」的修改对不上/);
  await card.click('放弃修改');
  await card.click('刷新');
  assert.doesNotMatch(card.text(),/对不上/);
  assert.ok(!card.button('放弃修改') && !card.calls.some(c=>c.method==='updateImportDraft'));
});
test('发现上次其实已经存好时，自动换上选好的升级对象，手里的修改还在，并说明这次还没存',async()=>{
  const notice='上次已经存好了，名称是「通知模板」。这次的修改还没存，要更新请选择升级那一份。';
  for(const step of ['改了再预览','直接确认']){
    let data={...draft,summary:'',overwriteTemplateId:null}, found=false;
    const card=await mountCard(review,{openFile:()=>{},respond(method,args){
      if(method==='getImportDraft') return data;
      if(method==='previewImportDraft') return preview(args);
      if(!found){
        found=true;
        data={...data,draftRevision:2,notice,overwriteTemplateId:'A',expectedVersion:1,templates:[{id:'A',name:'通知模板',currentVersion:1}]};
        throw failure('SAVED_EARLIER',notice+'已经替您选好，请重新预览后再保存。');
      }
      if(method==='updateImportDraft'){
        assert.equal(args.expectedRevision,2);
        data={...data,...args.patch,draftRevision:3};
        return {draftRevision:3};
      }
      return {status:'SAVED',name:data.name,version:2};
    }});
    if(step==='直接确认'){await card.click('预览模板效果');await card.click('确认并保存模板');}
    else {card.change(control(card,'模板名称'),{value:'改过的名称'});await card.click('预览模板效果');}
    assert.equal(control(card,'保存方式').props.value,'A',step);
    assert.equal(control(card,'模板名称').props.value,step==='直接确认'?'通知模板':'改过的名称');
    assert.match(card.text(),/上次已经存好了，名称是「通知模板」。这次的修改还没存/);
    assert.match(card.text(),/已经替您选好，请重新预览后再保存。/);
    assert.ok(!card.button('确认发布新版本') && !card.button('确认并保存模板'),step);
    await card.click('预览模板效果');
    await card.click('确认发布新版本');
    assert.match(card.text(),/已保存.* · v2/s);
  }
});
test('刷新才发现已经保存好时，说明手里没提交的修改没有存进去；取消时照宿主的说明显示',async()=>{
  let saved=false;
  const card=await mountCard(review,{respond:()=>saved?{draftId:'d',status:'SAVED',name:'通知模板',version:1}:draft});
  card.change(control(card,'模板名称'),{value:'改过的名称'});
  saved=true;
  await card.click('刷新');
  assert.match(card.text(),/已保存.*通知模板 · v1.*还没提交的修改没有存进去.*重新导入.*升级/s);
  const plain=await mountCard(review,{respond:()=>({draftId:'d',status:'SAVED',name:'通知模板',version:1})});
  assert.doesNotMatch(plain.text(),/没有存进去/);
  const note='本机草稿已取消；刚才那次保存可能已经成功，请到模板库里看一下。';
  const cancelled=await mountCard(review,{respond:method=>method==='cancelImportDraft'?{status:'CANCELLED',note}:draft});
  await cancelled.click('取消导入');
  assert.ok(cancelled.text().includes('导入已取消') && cancelled.text().includes(note));
});
test('清除后恢复表格字段，只改这一格，不碰已经换了编号的别的格子',async t=>{
  const {rpc,call,filePath,server}=await harness(t);
  const cells=(...row)=>'<w:tr>'+row.map(x=>'<w:tc>'+p(x)+'</w:tc>').join('')+'</w:tr>';
  await writeFile(filePath,fixture(p('{{标题}}')+p('{{正文}}')+'<w:tbl>'+cells('文号','示例来〔2026〕1号')+cells('文号','示例复〔2026〕2号')+'</w:tbl>'));
  const card=await mountCard(await call('gwt_import',{filePath}),{openFile:()=>{},respond:onHost(rpc)});
  const rename=async(from,to,required)=>{
    await card.click('查看详情 '+from);
    card.change(control(card,'字段名称'),{value:to});
    card.change(control(card,'必填'),{checked:required});
    await card.click('查看详情 '+to);
  };
  const id=text=>Number(card.nodes.find(n=>n.type==='select' && n.props['aria-label']?.startsWith(text+' · ')).props['aria-label'].match(/#(\d+)/)[1]);
  await rename('发文字号（第 1 行）','来文字号',true);
  await rename('发文字号（第 2 行）','复文字号',false);
  const [first,second]=[id('来文字号'),id('复文字号')];
  await card.click('预览模板效果');
  card.change(mode(card,first),{value:'REMOVE'});
  await card.click('预览模板效果');
  assert.match(card.text(),/字段 2\/12/);
  await card.click('已自动锁定 3 项固定版式（红头、页码等） ▸');
  card.change(mode(card,first),{value:'user_only'});
  // 恢复的这一格自己算一项，别的格子的名称和必填都不变。
  assert.match(card.text(),/字段 3\/12/);
  assert.deepEqual([id('来文字号'),id('复文字号')],[first,second]);
  // 还没交给宿主之前再改哪一格，都不会互相带过去。
  await rename('复文字号','回文字号',false);
  assert.equal(id('来文字号'),first);
  await rename('来文字号','来件字号',true);
  assert.equal(id('回文字号'),second);
  await card.click('预览模板效果');
  await card.click('确认并保存模板');
  const fields=server.uploads[0].metadata.manifest.fields.filter(f=>/字号/.test(f.label));
  assert.deepEqual(fields.map(f=>[f.label,f.required]),[['来件字号',true],['回文字号',false]]);
  assert.equal(new Set(fields.map(f=>f.key)).size,2);
});
test('a question about a missing body can be answered with there being none',async()=>{
  const ask={id:'q',item:'body_start',question:'正文从哪一段开始？',reason:'没有找到正文',now:'没有正文',options:[]};
  const card=await mountCard(review,{folded:true,respond:method=>method==='updateImportDraft'?{draftRevision:2}:{...draft,outline:outline([ask])}});
  await card.click('现在的识别没错：没有正文');
  assert.deepEqual(picked(card.calls.filter(c=>c.method==='updateImportDraft').at(-1).args.patch),{answer:{id:'q',choice:null}});
});
test('a question whose choices are all wrong leads to the same picker',async()=>{
  const ask={id:'q',item:'signer',question:'落款是哪一段？',reason:'示例疑问',now:'来样里没有',options:['「甲局」']};
  const card=await mountCard(review,{folded:true,respond:(method,args)=>method==='listPickLines'?pickLines(args.item,{selected:[]}):method==='updateImportDraft'?{draftRevision:2}:{...draft,outline:outline([ask])}});
  await card.click('都不对，我来指');
  assert.ok(card.button('就是选中的 0 段').props.disabled);
  await card.click('的通知');
  await card.click('就是选中的 1 段');
  assert.deepEqual(picked(card.calls.filter(c=>c.method==='updateImportDraft').at(-1).args.patch),{pick:{item:'signer',ids:['b2']}});
});
test('an unlikely document offers cancelling, and long text or column names never leave with the bulk clear',async()=>{
  const kind={id:'k',item:'kind',reason:'这份文件看起来不像一份公文',options:['就是一份公文，按整份识别']};
  const blocks=[...draft.blocks,block('b6','REVIEW','body','零散文字',{clearable:true}),block('b7','REVIEW','appendix','附件正文',{clearable:false})];
  const card=await mountCard(review,{folded:true,respond:()=>({...draft,blocks,total:7,reviewCount:2,outline:outline([kind])})});
  assert.ok(card.button('就是一份公文，按整份识别') && card.button('保持现在的识别') && card.button('取消导入') && !card.button('都不对，我来指'));
  assert.match(card.text(),/其中 1 段是大段文字、附件或表格栏目名/);
  await card.click('清除其中 1 段零散文字');
  assert.match(card.text(),/待确认段落（1 项）.*附件正文/s);
});
test('an item that is being asked about never says it does not block saving',async()=>{
  const items=outline().items.map(x=>x.item==='body'?{...x,status:'ask',hint:'来样的正文后面还有表格',at:'body_end'}:x);
  const card=await mountCard(review,{folded:true,respond:()=>({...draft,outline:{...outline([{id:'s',item:'body_start',reason:'开头拿不准',options:['从「甲」开始']}]),items}})});
  assert.match(card.text(),/请确认/);
  assert.doesNotMatch(card.text(),/建议看一眼|不影响保存/);
});
test('a reminder explains itself beside its row, opens the right end of the body and does not block saving',async()=>{
  const items=outline().items.map(x=>x.item==='body'?{...x,hint:'来样的正文后面还有表格',at:'body_end'}:x);
  const card=await mountCard(review,{folded:true,openFile:()=>{},respond:(method,args)=>method==='getImportDraft'?{...draft,outline:{...outline(),items}}:
    method==='listPickLines'?pickLines(args.item,{selected:[]}):method==='updateImportDraft'?{draftRevision:2}:preview(args)});
  assert.match(card.text(),/建议看一眼.*来样的正文后面还有表格.*1 项不影响保存/s);
  assert.match(card.text(),/已自动识别/);
  await card.click('修改正文');
  assert.equal(card.calls.at(-1).args.item,'body_end');
  await card.click('预览模板效果');
  assert.ok(!card.button('确认并保存模板').props.disabled);
});
test('old content cleared by default takes one line and can be handled one by one or cleared again',async()=>{
  let itemised=false;
  const card=await mountCard(review,{folded:true,respond:(method,args)=>{
    if(method==='updateImportDraft'){itemised=args.patch.answer.choice===null;return {draftRevision:2};}
    return {...draft,outline:{...outline(),cleared:[{id:'appendix_text',itemised,text:itemised?'旧附件改为逐段处理':'已清除旧附件（3 段文字和表格）'}]}};
  }});
  const sent=()=>picked(card.calls.filter(c=>c.method==='updateImportDraft').at(-1).args.patch);
  assert.match(card.text(),/已清除旧附件（3 段文字和表格）/);
  assert.doesNotMatch(card.text(),/需要您确认/);
  await card.click('改为逐段处理');
  assert.deepEqual(sent(),{answer:{id:'appendix_text',choice:null}});
  await card.click('改回一起清除');
  assert.deepEqual(sent(),{answer:{id:'appendix_text',choice:0}});
});
test('paragraphs covered by an open question are not listed one by one until the person chooses to',async()=>{
  const ask={id:'x',item:'other_text',reason:'还有 2 段文字没有归入正文，要不要清除？',options:['清除这些文字']};
  const old=asked=>['附件标题','附件单元格'].map((t,i)=>({...block('b'+(6+i),'REVIEW','appendix',t,{clearable:false}),...(asked?{asked}:{})}));
  let data={...draft,total:7,reviewCount:2,askedCount:2,blocks:[...draft.blocks,...old(true)],outline:outline([ask])};
  const card=await mountCard(review,{folded:true,openFile:()=>{},respond(method){
    if(method==='updateImportDraft'){data={...data,draftRevision:2,askedCount:0,blocks:[...draft.blocks,...old()],outline:outline()};return {draftRevision:2};}
    return data;
  }});
  assert.match(card.text(),/待确认 1 项/);
  assert.doesNotMatch(card.text(),/待确认段落|附件单元格/);
  await card.click('我要逐段选择');
  assert.match(card.text(),/待确认段落（2 项）.*附件单元格/s);
});
test('Review keeps manual actions after sidebar errors and exposes the selected overwrite target',async()=>{
  const files=[];
  const card=await mountCard(review,{
    openFile(path){files.push(path);return Promise.reject(Error('unmounted'));},
    respond:(method,args)=>method==='getImportDraft'?{...draft,templates:[{id:'T',name:'通知',currentVersion:1}],overwriteTemplateId:'T'}:preview(args)
  });
  assert.ok(control(card,'摘要'));
  await card.click('预览模板效果');
  assert.deepEqual(files,['/annotated.docx']);
  assert.ok(card.button('确认发布新版本'));
  assert.match(card.text(),/\/annotated\.docx/);
  await card.click('右侧查看');
  assert.equal(files.length,2);
  assert.match(card.text(),/右侧 Word 预览暂不可用/);
  await card.click('Word/WPS 打开');
  assert.deepEqual(card.calls.at(-1),{method:'openDocument',args:{kind:'preview',targetId:'d',revision:1,sessionId:'s'}});
});
test('pending items stay visible, fixed rows collapse, page numbers merge and blank spacers stay optional',async()=>{
  const footer={part:'word/footer1.xml',box:true};
  const blocks=[...draft.blocks,block('b6','KEEP','page','— 1 —',footer),block('b7','KEEP','page','— 2 —',footer),
    block('b8','REMOVE','protected','',{cell:true,readOnly:true}),block('b9','REVIEW','title','待核对',{part:'word/header1.xml'}),
    block('b10','KEEP','red_head','示例机关文件'),block('b11','REMOVE','body','已清除段落')];
  const card=await mountCard(review,{respond:()=>({...draft,blocks,total:11,keepCount:3,removeCount:2,reviewCount:1,warnings:['请核对图片']})});
  assert.match(card.text(),/待确认 1 项.*请核对图片.*待确认段落（1 项）.*待核对/s);
  assert.doesNotMatch(card.text(),/签字审核栏|显示排版空行|已合并|示例机关文件|已清除段落|下一页/);
  assert.deepEqual(options(mode(card,9)),['AI 撰写','每次填写','固定保留','清除历史']);
  await card.click('已自动锁定 5 项固定版式（红头、页码等） ▸');
  assert.match(card.text(),/页脚页码（已合并 2 处）/);
  assert.match(card.text(),/签字审核栏 · 留空/);
  assert.match(card.text(),/示例机关文件.*已清除段落/s);
  assert.ok(!mode(card,6) && !mode(card,7) && !mode(card,8) && !mode(card,5));
  await card.click('页脚页码（已合并 2 处） ▸');
  assert.ok(mode(card,6) && mode(card,7));
  card.change(mode(card,6),{value:'REMOVE'});
  assert.doesNotMatch(card.text(),/已合并/);
  card.change(control(card,'显示排版空行（1 个）'),{checked:true});
  assert.ok(mode(card,5));
  card.change(mode(card,9),{value:'model'});
  assert.doesNotMatch(card.text(),/待确认段落/);
  assert.match(card.text(),/已自动识别/);
  assert.equal(mode(card,9).props.value,'model');
});
test('bulk removal stays local until preview, allows single-row undo and discarding, and keeps other edits',async()=>{
  const blocks=[...draft.blocks,block('b6','REVIEW','body','原段落'),block('b7','REVIEW','body','原表格',{cell:true})];
  const data={...draft,blocks,total:7,reviewCount:2};
  const card=await mountCard(review,{openFile:()=>{},respond:(m,a)=>m==='getImportDraft'?data:m==='updateImportDraft'?{draftRevision:2}:preview(a)});
  await card.click('全部设为清除历史');
  assert.doesNotMatch(card.text(),/待确认段落|全部设为清除历史/);
  assert.equal(card.calls.length,1);
  await card.click('已自动锁定 2 项固定版式（红头、页码等） ▸');
  assert.equal(mode(card,6).props.value,'REMOVE');
  assert.ok(options(mode(card,6)).includes('待确认'));
  card.change(mode(card,6),{value:'REVIEW'});
  assert.match(card.text(),/待确认段落（1 项）/);
  await card.click('刷新');
  assert.match(card.text(),/待确认段落（1 项）/);
  await card.click('放弃修改');
  assert.match(card.text(),/待确认段落（2 项）/);
  assert.ok(!card.button('放弃修改'));
  assert.deepEqual(card.calls.map(c=>[c.method,c.args.quick]),[['getImportDraft',true],['getImportDraft',false]],'点「刷新」要联网取最新的模板列表');
  card.change(control(card,'模板名称'),{value:'本次模板'});
  card.change(mode(card,2),{value:'user_only'});
  await card.click('全部设为清除历史');
  card.change(mode(card,6),{value:'FLOW'});
  await card.click('预览模板效果');
  const edits=card.calls.filter(c=>c.method==='updateImportDraft');
  assert.equal(edits.length,1);
  const {patch}=edits[0].args;
  assert.equal(patch.name,'本次模板');
  assert.equal(patch.blocks[0].slots[0].policy,'user_only');
  assert.deepEqual(Array.from(patch.blocks.slice(1),b=>({...b})),[{id:'b6',disposition:'FLOW'},{id:'b7',disposition:'REMOVE'}]);
});

test('bulk removal submits only writable pending rows on this page and leaves the next page for review',async t=>{
  const {rpc,call,filePath,server}=await harness(t);
  await writeFile(filePath,fixture(p('{{标题}}')+p('{{正文}}')+'<w:tbl><w:tr><w:tc>'+p('领导签字')+p('旧签名')+
    '</w:tc></w:tr></w:tbl>'+p('历史文字').repeat(47)));
  const item=await call('gwt_import',{filePath});
  const card=await mountCard(item,{openFile:()=>{},respond:(method,args)=>rpc[method](...structuredClone(Object.values(args)))});
  await card.click('本页待确认全部清除');
  assert.match(card.text(),/待确认段落（1 项）.*其他页还有待确认段落/s);
  assert.ok(!card.button('本页待确认全部清除') && !card.button('全部设为清除历史'));
  await card.click('下一页');
  const patch=card.calls.find(c=>c.method==='updateImportDraft').args.patch;
  assert.deepEqual(Array.from(patch.blocks,b=>({...b})),Array.from({length:46},(_,i)=>({id:'b'+(i+5),disposition:'REMOVE'})));
  assert.equal(mode(card,51).props.value,'REVIEW');
  await card.click('全部设为清除历史');
  await card.click('预览模板效果');
  assert.ok(card.button('确认并保存模板'));
  assert.equal(server.uploads.length,0);
  const locked=await mountCard(review,{respond:()=>({...draft,reviewCount:1,
    blocks:[...draft.blocks,block('b6','REVIEW','protected','签批',{readOnly:true})]})});
  assert.ok(!locked.button('本页待确认全部清除') && !locked.button('全部设为清除历史'));
});

test('unified field modes respect locked policies, table cells and paragraph eligibility, and submit fine tuning',async()=>{
  const extra=[block('b6','FIELD','cell','单位',{cell:true,slots:[{...title,key:'unit',label:'单位',policy:'user_only',policyLocked:true}]}),
    block('b7','FIELD','title','旧标题',{slots:[title],part:'word/header1.xml'}),
    block('b8','KEEP','body','分节',{flowEligible:false})];
  const data={...draft,keepCount:1,total:8,blocks:[...draft.blocks,...extra],
    fieldSummary:[...draft.fieldSummary,{...extra[0].slots[0],id:'b6',index:3},{...draft.fieldSummary[1],id:'b7'}]};
  const card=await mountCard(review,{openFile:()=>{},respond:(m,a)=>m==='getImportDraft'?data:m==='updateImportDraft'?{draftRevision:2}:preview(a)});
  assert.equal(card.nodes.filter(n=>n.props?.style?.width===20 && n.children[0]==='2').length,2);
  assert.doesNotMatch(card.text(),/[①-⑫]/);
  assert.ok(!options(mode(card,1)).includes('AI 撰写'));
  assert.deepEqual(options(mode(card,2)),['AI 撰写','每次填写','正文区','固定保留','清除历史']);
  assert.deepEqual(options(mode(card,6)),['每次填写','固定保留','清除历史']);
  assert.ok(!options(mode(card,7)).includes('正文区'));
  await card.click('已自动锁定 1 项固定版式（红头、页码等） ▸');
  assert.ok(!options(mode(card,8)).includes('正文区'));
  await card.click('正文内容 · 2 段样式原型 · AI 撰写 ▸');
  assert.equal(mode(card,3).props.value,'FLOW');
  assert.match(card.text(),/旧章节.*旧段落/s);
  card.change(mode(card,3),{value:'KEEP'});
  assert.match(card.text(),/正文区 1 段/);
  card.change(mode(card,2),{value:'user_only'});
  assert.equal(mode(card,7).props.value,'user_only');
  await card.click('▾');
  assert.match(card.text(),/原始定位：发文字号 · #1 · 原文「旧文号」/);
  card.change(control(card,'字段名称'),{value:'文件编号'});
  card.change(control(card,'必填'),{checked:false});
  card.change(control(card,'多行'),{checked:true});
  await card.click('预览模板效果');
  const edits=card.calls.find(c=>c.method==='updateImportDraft').args.patch.blocks;
  assert.equal(edits.find(b=>b.id==='b2').slots[0].policy,'user_only');
  assert.equal(edits.find(b=>b.id==='b7').slots[0].policy,'user_only');
  assert.equal(edits.find(b=>b.id==='b3').disposition,'KEEP');
  assert.deepEqual({...edits.find(b=>b.id==='b1').slots[0]},{...docNo,label:'文件编号',required:false,kind:'multi'});
});
test('Review keeps pagination outside collapsed groups and saves before moving between pages of 50',async()=>{
  const card=await mountCard(review,{respond:(m,args)=>m==='getImportDraft'?{...draft,total:51,blocks:args.page===1?draft.blocks:[]}:{draftRevision:2}});
  card.change(control(card,'模板名称'),{value:'新模板'});
  await card.click('下一页');
  assert.equal(card.calls.at(-2).method,'updateImportDraft');
  assert.equal(card.calls.at(-1).args.page,2);
  assert.match(card.text(),/2 \/ 2/);
  assert.ok(card.button('下一页').props.disabled);
  await card.click('上一页');
  assert.equal(card.calls.at(-1).args.page,1);
});
test('Supplement checks missing fields and submits only human edits before displaying Result',async()=>{
  const job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题'},slots:[title,docNo],missing:[docNo,{key:'bodyMarkdown'}]};
  const card=await mountCard({kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3},
    {respond:m=>m==='getWritingJob'?job:result});
  assert.match(card.text(),/待补填项.*发文字号.*正文 \*.*已填写内容/s);
  assert.doesNotMatch(card.text(),/更多选填人工项/);
  assert.ok(!control(card,'公文标题 *') && !control(card,'输出目录（可选绝对路径）'));
  await card.click('已填写内容（可微调） ▸');
  assert.equal(control(card,'公文标题 *').props.value,'拟定标题');
  assert.ok(card.button('确认补充并生成').props.disabled);
  card.change(control(card,'发文字号 * · 仅人工填写'),{value:'新文号'});
  assert.ok(card.button('确认补充并生成').props.disabled);
  card.change(control(card,'正文 *'),{value:'正文内容'});
  await card.click('自定义保存目录（可选） ▸');
  card.change(control(card,'输出目录（可选绝对路径）'),{value:'/tmp'});
  await card.click('确认补充并生成');
  assert.deepEqual(structuredClone(card.calls.at(-1)),{method:'submitSupplementAndRender',
    args:{jobId:'job',expectedRevision:3,userFields:{doc_no:'新文号',bodyMarkdown:'正文内容'},outputDir:'/tmp',sessionId:'s'}});
  assert.ok(card.button('在右侧 Word 预览'));
  assert.match(card.text(),/成品交付结果卡/);
});
const manualSlots=[
  ['signer','落款机关'],['date','成文日期'],['note','附注'],['print_info','印发机关及日期']
].map(([key,label])=>({key,label,kind:'single',required:false,policy:'user_only'}));
function mountSupplement(fields){
  const job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题',...fields},
    slots:[title,docNo,...manualSlots],missing:[docNo]};
  return mountCard({kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3},
    {respond:m=>m==='getWritingJob'?job:result});
}
test('Supplement separates blank manual fields and allows submitting only the required edit',async()=>{
  const card=await mountSupplement({note:'　 '});
  assert.match(card.text(),/待补填项.*发文字号.*更多选填人工项（落款机关、成文日期等 4 项） ▸.*已填写内容（可微调） ▸/s);
  assert.doesNotMatch(card.text(),/留空则不在成品中显示/);
  await card.click('已填写内容（可微调） ▸');
  assert.equal(control(card,'公文标题 *').props.value,'拟定标题');
  for(const {label} of manualSlots) assert.ok(!control(card,label+' · 仅人工填写'),label);
  assert.ok(card.button('确认补充并生成').props.disabled);
  card.change(control(card,'发文字号 * · 仅人工填写'),{value:'新文号'});
  await card.click('确认补充并生成');
  assert.deepEqual(structuredClone(card.calls.at(-1)),{method:'submitSupplementAndRender',
    args:{jobId:'job',expectedRevision:3,userFields:{doc_no:'新文号'},outputDir:'',sessionId:'s'}});
});
test('同一份任务在两轮对话里都有补充卡，在哪张上填的另一张都看得见，刷新不会丢',async()=>{
  const item={kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3}, other={key:'addressee',label:'主送机关',required:true,policy:'user_only',kind:'single'};
  const job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题'},slots:[title,docNo,other],missing:[docNo,other]};
  let finish;
  const card=await mountCard(item,{more:[item],respond:m=>m==='getWritingJob' ? job : new Promise(r=>{finish=()=>r(result);})});
  const all=label=>card.nodes.filter(n=>n.type==='label' && n.children.includes(label)).map(n=>n.children.find(c=>c?.type));
  const no='发文字号 * · 仅人工填写', to='主送机关 * · 仅人工填写', values=()=>[no,to].map(l=>all(l).map(n=>n.props.value || ''));
  card.change(all(no)[0],{value:'甲填的文号'});
  card.change(all(to)[1],{value:'乙填的机关'});
  assert.deepEqual(values(),[['甲填的文号','甲填的文号'],['乙填的机关','乙填的机关']]);
  await card.click('刷新核对卡');
  await card.settle();
  assert.deepEqual(values(),[['甲填的文号','甲填的文号'],['乙填的机关','乙填的机关']]);
  // 等结果的工夫在另一张上接着改的，留在那一张。
  const sent=card.nodes.findLast(n=>n.type==='button' && n.children.includes('确认补充并生成')).props.onClick();
  await card.settle();
  card.change(all(to)[0],{value:'后来改的机关'});
  finish();
  await sent;
  await card.settle();
  assert.deepEqual(values(),[[''],['后来改的机关']]);
});
test('两张补充卡，交这一张时那一张刚改的保存目录还在，交上去的内容那一张也看得到',async()=>{
  const item={kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3}, tel={key:'phone',label:'电话',required:true,policy:'user_only',kind:'single'};
  let finish, job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题'},slots:[title,docNo,tel],missing:[docNo,tel]};
  const card=await mountCard(item,{more:[item],respond:(method,args)=>{
    if(method==='getWritingJob') return job;
    job={...job,jobRevision:4,fields:{...job.fields,...args.userFields},missing:[]};
    return new Promise(r=>{finish=()=>r(result);});
  }});
  const all=label=>card.nodes.filter(n=>n.type==='label' && n.children.includes(label)).map(n=>n.children.find(c=>c?.type)), button=label=>card.nodes.filter(n=>n.type==='button' && n.children.includes(label));
  const no='发文字号 * · 仅人工填写', phone='电话 * · 仅人工填写', dir='输出目录（可选绝对路径）';
  button('自定义保存目录（可选） ▸')[0].props.onClick();
  await card.settle();
  card.change(all(no)[1],{value:'甲填的文号'});
  card.change(all(phone)[1],{value:'5982'});
  card.change(all(dir)[0],{value:'/目录甲'});
  const sent=button('确认补充并生成').at(-1).props.onClick();
  await card.settle();
  // 等结果的工夫，另一张上又改了电话和目录。
  card.change(all(phone)[0],{value:'5013'});
  card.change(all(dir)[0],{value:'/目录乙'});
  finish();
  await sent;
  await card.settle();
  assert.deepEqual([all(phone)[0].props.value,all(dir)[0].props.value],['5013','/目录乙']);
  assert.equal(all(no)[0].props.value,'甲填的文号');
});
test('选好要升级的模板在别处又升了一版，刷新后提醒重新看过，交上去的是新版本',async()=>{
  const versions=[1,2], data=()=>({...draft,templates:[{id:'T',name:'通知',currentVersion:versions[0]}],overwriteTemplateId:'T',expectedVersion:1});
  const card=await mountCard(review,{respond:(method,args)=>method==='getImportDraft' ? data() : method==='updateImportDraft' ? {draftRevision:2} : preview(args)});
  assert.doesNotMatch(card.text(),/也有新的改动/);
  versions.shift();
  await card.click('刷新');
  await card.settle();
  assert.match(card.text(),/「保存方式」也有新的改动/);
  await card.click('预览模板效果');
  assert.deepEqual(structuredClone(card.calls.find(c=>c.method==='updateImportDraft').args.patch),{overwriteTemplateId:'T',expectedVersion:2});
});
test('Supplement keeps manual inputs in their loaded groups and submits optional and required edits together',async()=>{
  const card=await mountSupplement({note:'公开发布',print_info:'办公室印发'});
  const label='更多选填人工项（落款机关、成文日期）';
  await card.click(label+' ▸');
  assert.match(card.text(),/留空则不在成品中显示，填写后仅限本人修改。.*落款机关 · 仅人工填写.*成文日期 · 仅人工填写/s);
  assert.ok(!control(card,'附注 · 仅人工填写'));
  for(const value of ['善','善治市人民政府']){
    card.change(control(card,'落款机关 · 仅人工填写'),{value});
    assert.equal(control(card,'落款机关 · 仅人工填写').props.value,value);
    assert.ok(card.button(label+' ▾'));
  }
  await card.click(label+' ▾');
  await card.click('已填写内容（可微调） ▸');
  assert.equal(control(card,'附注 · 仅人工填写').props.value,'公开发布');
  assert.ok(!control(card,'落款机关 · 仅人工填写'));
  card.change(control(card,'发文字号 * · 仅人工填写'),{value:'新文号'});
  await card.click('确认补充并生成');
  assert.deepEqual(structuredClone(card.calls.at(-1)),{method:'submitSupplementAndRender',
    args:{jobId:'job',expectedRevision:3,userFields:{signer:'善治市人民政府',doc_no:'新文号'},outputDir:'',sessionId:'s'}});
});
test('清除后还没提交就恢复，跟着同编号字段现在的名称走，不把别处改回旧名称',async()=>{
  const blocks=[...draft.blocks,block('b6','FIELD','title','页眉标题',{slots:[title],part:'word/header1.xml'})];
  const card=await mountCard(review,{openFile:()=>{},respond:(m,a)=>m==='getImportDraft'?{...draft,blocks,total:6,fieldSummary:[...draft.fieldSummary,{...draft.fieldSummary[1],id:'b6'}]}:m==='updateImportDraft'?{draftRevision:2}:preview(a)});
  card.change(mode(card,6),{value:'REMOVE'});
  await card.click('查看详情 公文标题');
  card.change(control(card,'字段名称'),{value:'会议标题'});
  card.change(control(card,'必填'),{checked:false});
  await card.click('已自动锁定 1 项固定版式（红头、页码等） ▸');
  card.change(mode(card,6),{value:'user_only'});
  await card.click('预览模板效果');
  const {patch}=picked(card.calls.find(c=>c.method==='updateImportDraft').args);
  assert.deepEqual(patch.blocks.map(b=>[b.id,b.slots[0].label,b.slots[0].required,b.slots[0].policy]).sort(),[['b2','会议标题',false,'user_only'],['b6','会议标题',false,'user_only']]);
});
test('补充卡提交失败后刷新，填过的还在；助手又改了同一项时留手里的并提示',async()=>{
  let job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题'},hasBody:true,bodyMarkdown:'原稿',slots:[title,docNo,...manualSlots],missing:[docNo]}, ok=false;
  const item={kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3};
  const card=await mountCard(item,{respond(method){
    if(method==='getWritingJob') return job;
    if(!ok) throw failure('BUSY','上一步还在处理，请等几秒再点。');
    return result;
  }});
  const number='发文字号 * · 仅人工填写';
  card.change(control(card,number),{value:'新文号'});
  await card.click('已填写内容（可微调） ▸');
  card.change(control(card,'公文标题 *'),{value:'我改的标题'});
  await card.click('确认补充并生成');
  assert.equal(control(card,number).props.value,'新文号');
  await card.click('刷新核对卡');
  assert.equal(control(card,number).props.value,'新文号');
  // 改过的内容在折叠的地方时直接展开，不让人以为丢了。
  assert.equal(control(card,'公文标题 *').props.value,'我改的标题');
  assert.doesNotMatch(card.text(),/也有新的改动/);
  // 助手交了新的一稿，卡片收到新修订号自己刷新。
  job={...job,jobRevision:4,fields:{title:'助手的新标题'},bodyMarkdown:'助手的新稿'};
  item.jobRevision=4;
  await card.settle();
  await card.settle();
  assert.match(card.text(),/修订 4/);
  assert.equal(control(card,number).props.value,'新文号');
  assert.equal(control(card,'公文标题 *').props.value,'我改的标题');
  assert.equal(control(card,'正文 *').props.value,'助手的新稿');
  assert.match(card.text(),/「公文标题」也有新的改动，已先保留您手里的修改。不想要的话，请点「放弃修改」。/);
  ok=true;
  await card.click('确认补充并生成');
  assert.deepEqual(picked(card.calls.at(-1).args),{jobId:'job',expectedRevision:4,userFields:{doc_no:'新文号',title:'我改的标题'},outputDir:'',sessionId:'s'});
});
test('补充卡点「放弃修改」才清空，换成最新内容',async()=>{
  const card=await mountSupplement({});
  assert.ok(!card.button('放弃修改'));
  await card.click('已填写内容（可微调） ▸');
  card.change(control(card,'公文标题 *'),{value:'我改的标题'});
  await card.click('自定义保存目录（可选） ▸');
  card.change(control(card,'输出目录（可选绝对路径）'),{value:'/tmp'});
  await card.click('放弃修改');
  assert.equal(control(card,'公文标题 *').props.value,'拟定标题');
  assert.equal(control(card,'输出目录（可选绝对路径）').props.value,'');
  assert.ok(!card.button('放弃修改'));
  await card.click('刷新核对卡');
  await card.reopen();
  await card.click('已填写内容（可微调） ▸');
  assert.equal(control(card,'公文标题 *').props.value,'拟定标题');
});
test('返回结果再进来，没提交的内容和目录都在；提交成功后不再留着',async()=>{
  const job={jobRevision:4,templateName:'通知模板',version:1,fields:{title:'已有标题'},slots:[title],missing:[],hasBody:true,bodyMarkdown:'手填正文'};
  let revision=4;
  const card=await mountCard({...result,jobRevision:4},{respond:method=>method==='getWritingJob'?{...job,jobRevision:revision}:{...result,jobRevision:++revision}});
  const enter=async()=>{await card.click('修改 / 补充字段');await card.settle();};
  await enter();
  card.change(control(card,'公文标题 *'),{value:'改了一半的标题'});
  await card.click('自定义保存目录（可选） ▸');
  card.change(control(card,'输出目录（可选绝对路径）'),{value:'/tmp/文件夹'});
  await card.click('返回结果');
  await enter();
  assert.equal(control(card,'公文标题 *').props.value,'改了一半的标题');
  assert.equal(control(card,'输出目录（可选绝对路径）').props.value,'/tmp/文件夹');
  await card.reopen();
  await enter();
  await card.click('确认补充并生成');
  assert.deepEqual(picked(card.calls.at(-1).args),{jobId:'job',expectedRevision:4,userFields:{title:'改了一半的标题'},outputDir:'/tmp/文件夹',sessionId:'s'});
  await enter();
  assert.equal(control(card,'公文标题 *').props.value,'已有标题');
  assert.ok(!card.button('放弃修改'));
});
test('提交后仍有缺项时，已经收下的内容不再留在手里，保存目录还在',async()=>{
  let job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题'},slots:[title,docNo,...manualSlots],missing:[docNo]};
  const card=await mountCard({kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3},{respond(method,args){
    if(method==='getWritingJob') return job;
    job={...job,jobRevision:4,fields:{...job.fields,...args.userFields},missing:[manualSlots[0]]};
    return {status:'WAITING_USER'};
  }});
  card.change(control(card,'发文字号 * · 仅人工填写'),{value:'新文号'});
  await card.click('自定义保存目录（可选） ▸');
  card.change(control(card,'输出目录（可选绝对路径）'),{value:'/tmp'});
  await card.click('确认补充并生成');
  assert.equal(control(card,'输出目录（可选绝对路径）').props.value,'/tmp');
  await card.click('确认补充并生成');
  assert.deepEqual(picked(card.calls.filter(c=>c.method==='submitSupplementAndRender').at(-1).args),
    {jobId:'job',expectedRevision:4,userFields:{},outputDir:'/tmp',sessionId:'s'});
});
test('真实宿主：点生成时断网，刷新核对卡后内容还在，恢复后不用重填就能生成',async t=>{
  const {rpc,call,server}=await harness(t,{waits:[50],pauses:[]});
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const waiting=await call('gwt_render',{jobId,fields:{title:'标题',addressee:'各部门'},bodyMarkdown:'正文。'});
  const card=await mountCard(waiting,{respond:onHost(rpc)});
  const labels=['发文字号 * · 仅人工填写','落款机关 * · 仅人工填写','成文日期 * · 仅人工填写'];
  for(const [i,label] of labels.entries()) card.change(control(card,label),{value:'填写'+i});
  server.offline=true;
  await card.click('确认补充并生成');
  assert.match(card.text(),/内容都还在/);
  await card.click('刷新核对卡');
  for(const [i,label] of labels.entries()) assert.equal(control(card,label).props.value,'填写'+i);
  server.offline=false;
  await card.click('刷新核对卡');
  assert.doesNotMatch(card.text(),/也有新的改动/);
  for(const [i,label] of labels.entries()) assert.equal(control(card,label).props.value,'填写'+i);
  await card.click('确认补充并生成');
  assert.match(card.text(),/成品交付结果卡/);
});
test('Result prefers native openFile and uses the latest revision for legacy cards',async()=>{
  const files=[];
  const card=await mountCard(result,{openFile:path=>files.push(path),sidebarRight:{openResource:()=>files.push('fallback')},
    respond:method=>method==='previewOutput'?{previewPath:'/tmp/copy.docx'}:undefined});
  assert.match(card.text(),/右侧预览使用通用字体，成品文件保留原字体/);
  await card.click('在右侧 Word 预览');
  assert.deepEqual(files,['/tmp/copy.docx']);
  assert.deepEqual(card.calls,[{method:'previewOutput',args:{outputPath:result.outputPath}}]);
  await card.click('用本机 Word/WPS 打开');
  assert.deepEqual(card.calls.at(-1),{method:'openDocument',args:{kind:'output',targetId:'job',revision:null,sessionId:'s'}});
});
test('when no preview copy can be made the finished file still opens, with a warning about fonts',async()=>{
  const files=[];
  const card=await mountCard({...result,jobId:null},{openFile:path=>files.push(path),respond:()=>{throw Error('断开');}});
  assert.doesNotMatch(card.text(),/看不到汉字/);
  await card.click('在右侧 Word 预览');
  assert.deepEqual(files,[result.outputPath]);
  assert.match(card.text(),/右侧可能看不到汉字，请改用本机 Word\/WPS 打开/);
});
test('blank signature and date open for confirmation, and content notes mark the finished card',async()=>{
  const job={jobRevision:3,templateName:'通知模板',version:2,fields:{title:'拟定标题'},slots:[title,...manualSlots],missing:[],unconfirmed:['signer','date']};
  const card=await mountCard({kind:'gongwen-draft-supplement',jobId:'job',jobRevision:3},
    {respond:m=>m==='getWritingJob'?job:{...result,audit:{notes:['成品里落款机关是空的'],layout:{status:'ok',issues:[]}}}});
  assert.match(card.text(),/请核对落款机关、成文日期，确实不需要时可以留空。/);
  assert.ok(control(card,'成文日期 · 仅人工填写'));
  card.change(control(card,'成文日期 · 仅人工填写'),{value:'2026年1月1日'});
  await card.click('确认补充并生成');
  assert.match(card.text(),/已生成 · 待核对.*内容待核对.*成品里落款机关是空的/s);
});
test('the first screen keeps every line of an item, small remarks, what stays fixed and what to look at',async()=>{
  const items=outline().items.map(x=>x.item==='title'?{...x,text:'第一行标题\n第二行标题'}:x.item==='body'?{...x,note:'来样分成 4 节，写作时按您给的提纲来'}:x);
  const kept=['第一条','第二条','第三条'].map((t,i)=>({id:'k'+i,text:'固定保留'+t})),unsaid={total:11,open:2,lines:[{id:'b80',where:'标题上面',text:'仅供内部传阅',open:true,keep:true},{id:'b81',where:'版记',text:'没定的一行',open:true},{id:'b90',where:'正文后面',text:'旧正文的一行',old:true},{id:'b1',where:'标题上面',text:'示例市民政局',keep:true},...['二','三','四','五','六','七'].map((t,i)=>({id:'b2'+i,where:'标题下面',text:'第'+t+'行'}))]};
  const card=await mountCard(review,{folded:true,respond:()=>({...draft,metaNotes:['模板名称里有「王小明」，会跟着模板一起上传'],outline:{...outline(),items,kept,unsaid}})});
  const cell=card.nodes.filter(n=>n.props?.title==='第一行标题\n第二行标题')[0];
  assert.deepEqual([cell.props.style.whiteSpace,cell.props.style.overflowWrap,cell.props.style.textOverflow],['pre-line','anywhere',undefined]);
  // 小字说明只是说明，不算要看一眼的事。
  assert.match(card.text(),/来样分成 4 节/);
  assert.match(card.text(),/固定保留第一条.*固定保留第二条/s);
  assert.doesNotMatch(card.text(),/固定保留第三条/);
  assert.doesNotMatch(card.text(),/建议看一眼/);
  // 不会出现的几行一行行写全，旧正文里的排在最后；能原样留的才给「每份都留」。
  // 还没定、不处理就存不了的单独列在前面，每一行都能当场清除。
  assert.match(card.text(),/这 2 行还没定，不处理就不能保存.*每一行都要选一样.*仅供内部传阅.*没定的一行.*这 9 行已经清掉，不会出现在新公文里/s);
  assert.ok(card.button('每份都留 仅供内部传阅')&&card.button('清除 没定的一行')); assert.ok(!card.button('每份都留 没定的一行')&&!card.button('清除 示例市民政局'));
  assert.match(card.text(),/这 9 行已经清掉，不会出现在新公文里.*标题上面.*示例市民政局.*标题下面.*第二行.*第六行.*查看其余 2 行/s);
  assert.doesNotMatch(card.text(),/第七行|旧正文的一行/);
  assert.ok(card.button('每份都留 示例市民政局')); assert.ok(!card.button('每份都留 第二行'));
  await card.click('查看其余 2 行');
  assert.match(card.text(),/第七行.*旧正文里.*旧正文的一行.*后面还有 1 行没有列出/s);
  await card.click('每次填写 第二行');
  assert.deepEqual(Array.from(card.calls.findLast(c=>c.method==='updateImportDraft').args.patch.blocks,b=>({...b})),[{id:'b20',disposition:'FIELD',policy:'user_only',required:false}]);
  await card.click('清除 没定的一行');
  assert.deepEqual(Array.from(card.calls.findLast(c=>c.method==='updateImportDraft').args.patch.blocks,b=>({...b})),[{id:'b81',disposition:'REMOVE'}]);
  assert.match(card.text(),/模板名称里有「王小明」/);
});
test('what the trial drafts found is written beside its row, and a lost field keeps saving closed',async()=>{
  for(const [status,closed] of [['review',false],['stop',true]]){
    const layout={status,issues:[{item:'date',text:'「成文日期」不在来样的位置'}]};
    const card=await mountCard(review,{folded:true,openFile:()=>{},respond:(method,args)=>method==='getImportDraft'?{...draft,outline:outline()}:{...preview(args),layout}});
    await card.click('预览模板效果');
    assert.equal(card.text().match(/「成文日期」不在来样的位置/g).length,2);
    assert.match(card.text(),closed?/这份模板还不能保存/:/建议看一眼，不影响保存/);
    assert.equal(!!card.button(closed?'改好上面的问题才能保存':'确认并保存模板').props.disabled,closed);
  }
});
test('layout verdicts name what to look at, tell a pass from an unchecked one, and keep older records readable',async()=>{
  const card=async layout=>(await mountCard({...result,audit:{xmlValid:true,...(layout ? {layout} : {})}})).text();
  const review=await card({status:'review',issues:[{text:'第 2 页是空白的'},{item:'cc',text:'版记停在页面中间'}]});
  assert.match(review,/成品里有几处建议看一眼.*第 2 页是空白的.*版记停在页面中间/s);
  assert.match(review,/已生成 · 待核对/);
  // 0.1.x 存下来的记录，问题是一句话，不是对象。
  assert.match(await card({status:'review',issues:['第 1 页红线偏上约 10 毫米']}),/第 1 页红线偏上约 10 毫米/);
  assert.match(await card({status:'ok',issues:[]}),/✓ 已自动检查版式，没有发现问题/);
  // 太长的只看了头尾几页，照实说；有别的提醒时，版式没查成也要说。
  assert.match(await card({status:'ok',issues:[],ends:true}),/✓ 已自动检查版式，没有发现问题。这份比较长，只看了头两页和末两页，中间没查/);
  assert.match(await card({status:'review',issues:[{text:'甲'}],unfinished:true}),/甲.*这次没能自动检查版式/s);
  const unchecked=await card({status:'unchecked',issues:[]});
  assert.match(unchecked,/这次没能自动检查版式，请自己看一眼/);
  assert.doesNotMatch(unchecked,/没有发现问题/);
  for(const old of [undefined,{status:'none',issues:[],checked:[]}]) assert.doesNotMatch(await card(old),/自动检查|建议看一眼/);
});
test('自动检查有话要说时，结果卡不说必填项检查通过',async()=>{
  const text=async audit=>(await mountCard({...result,audit})).text();
  const hidden=await text({layout:{status:'review',issues:[{text:'「登记机关」写在不会显示的页眉页脚里，成品里看不到'}]}});
  assert.doesNotMatch(hidden,/必填项检查通过/);
  assert.match(hidden,/请对照下面的提醒.*「登记机关」.*成品里看不到/s);
  for(const audit of [{layout:{status:'ok',issues:[]}},undefined]) assert.match(await text(audit),/结构和必填项检查通过/);
});
test('persisted outputs need no job for encoded sidebar resources',async()=>{
  const resources=[];
  const sidebarRight={mounted:{getSnapshot:()=> 'live/1'},openResource:(url,opts)=>resources.push([url,opts.destination])};
  const card=await mountCard({...result,jobId:null},{sidebarRight});
  assert.ok(!card.button('用本机 Word/WPS 打开'));
  await card.click('在右侧 Word 预览');
  assert.deepEqual(resources[0],['dsh-resource://file/session/live%2F1//tmp/%E6%88%90%E5%93%81%20%231.docx','sidebar']);
  sidebarRight.mounted.getSnapshot=()=>null;
  const win=await mountCard({...result,outputPath:'C:\\My Docs\\a%.docx'},{sidebarRight,sessionId:'other id'});
  await win.click('在右侧 Word 预览');
  assert.deepEqual(resources[1],['dsh-resource://file/session/other%20id/C:/My%20Docs/a%25.docx','sidebar']);
  const minimal=await mountCard(result);
  await minimal.click('在右侧 Word 预览');
  assert.match(minimal.text(),/右侧 Word 预览暂不可用/);
});
test('Review edits a real draft and previews both modes before the single explicit upload',async t=>{
  const {rpc,call,filePath,server}=await harness(t);
  const item=await call('gwt_import',{filePath});
  const files=[];
  const card=await mountCard(item,{openFile:path=>files.push(path),
    respond:(method,args)=>rpc[method](...structuredClone(Object.values(args)))});
  const titleModes=()=>card.nodes.filter(n=>n.type==='select' && n.props['aria-label']?.startsWith('公文标题'));
  assert.equal(titleModes().length,3);
  card.change(titleModes()[0],{value:'user_only'});
  assert.ok(titleModes().every(n=>n.props.value==='user_only'));
  await card.click('预览模板效果');
  assert.ok(titleModes().every(n=>n.props.value==='user_only'));
  await card.click('成稿效果');
  assert.equal(files.length,2);
  assert.notEqual(files[0],files[1]);
  assert.equal(server.uploads.length,0);
  await card.click('确认并保存模板');
  assert.equal(server.uploads.length,1);
  assert.equal(server.uploads[0].metadata.manifest.fields.find(f=>f.key==='title').policy,'user_only');
  assert.match(card.text(),/已保存/);
});
test('a failed reload after save and preview blocks undo and confirmation until a successful refresh',async()=>{
  let saved=false,offline=true;
  const card=await mountCard(review,{openFile:()=>{},respond(method,args){
    if(method==='getImportDraft'){
      if(saved && offline) throw Error('offline');
      return {...draft,draftRevision:saved?2:1,total:6,reviewCount:saved?0:1,removeCount:saved?1:0,
        blocks:[...draft.blocks,block('b6',saved?'REMOVE':'REVIEW','body','旧段落')]};
    }
    if(method==='updateImportDraft'){saved=true;return {draftRevision:2};}
    if(method==='previewImportDraft') return preview(args);
    if(method==='confirmImportDraft') return {status:'SAVED',name:'模板',version:1};
  }});
  await card.click('全部设为清除历史');
  await card.click('预览模板效果');
  assert.deepEqual(card.calls.map(c=>c.method),['getImportDraft','updateImportDraft','previewImportDraft','getImportDraft']);
  assert.match(card.text(),/请点击「刷新」/);
  await card.click('已自动锁定 1 项固定版式（红头、页码等） ▸');
  assert.ok(!options(mode(card,6)).includes('待确认'));
  card.change(mode(card,6),{value:'REVIEW'});
  assert.equal(mode(card,6).props.value,'REMOVE');
  assert.ok(!card.button('确认并保存模板'));
  assert.ok(card.button('预览模板效果').props.disabled);
  await card.click('刷新');
  assert.match(card.text(),/请点击「刷新」/);
  offline=false;
  await card.click('刷新');
  assert.doesNotMatch(card.text(),/请点击「刷新」|待确认段落/);
  await card.click('预览模板效果');
  await card.click('确认并保存模板');
  assert.equal(card.calls.at(-1).args.expectedRevision,2);
  assert.equal(card.calls.filter(c=>c.method==='updateImportDraft').length,1);
});

test('a failed preview after a successful edit retries with the saved revision without a second update',async()=>{
  let revision=1, fail=true;
  const card=await mountCard(review,{openFile:()=>{},respond(method,args){
    if(method==='getImportDraft') return {...draft,draftRevision:revision};
    if(method==='updateImportDraft') return {draftRevision:++revision};
    if(method==='previewImportDraft' && fail){
      fail=false;
      throw new Error('not available');
    }
    return preview(args);
  }});
  card.change(control(card,'模板名称'),{value:'新名称'});
  await card.click('预览模板效果');
  assert.ok(!card.button('确认并保存模板'));
  await card.click('预览模板效果');
  assert.equal(card.calls.filter(c=>c.method==='updateImportDraft').length,1);
  assert.deepEqual(card.calls.at(-1).args,{draftId:'d',expectedRevision:2,mode:'annotated'});
  assert.ok(card.button('确认并保存模板'));
});

test('Review synchronizes repeated edits, live samples, policy tint and logo hint',async()=>{
  const blocks=[block('b1','FIELD','title','标题',{slots:[title]}),
    block('b2','FIELD','title','页眉',{part:'word/header1.xml',slots:[title]})];
  const data={...draft,blocks,total:2,fieldSummary:[],blankCount:0,images:[{id:'img1',placement:'header',format:'png',supported:true}]};
  const card=await mountCard(review,{respond:()=>data});
  assert.match(card.text(),/字段 1\/12.*检测到 1 张图片（默认剥离），若含红头\/徽标请在下方勾选保留/s);
  card.change(control(card,'保留 版头 · img1 · png'),{checked:true});
  assert.doesNotMatch(card.text(),/检测到 1 张图片/);
  const blue=mode(card,1).props.style.borderColor;
  assert.ok(blue);
  await card.click('▾');
  card.change(control(card,'字段名称'),{value:'联系电话'});
  assert.equal(card.text().match(/例：010-12345678/g).length,2);
  card.change(control(card,'必填'),{checked:false});
  card.change(control(card,'多行'),{checked:true});
  card.change(control(card,'字段名称'),{value:'成　文 时 间 ：'});
  assert.equal(card.text().match(/例：2026年5月18日/g).length,2);
  assert.equal(mode(card,2).props.value,'user_only');
  assert.notEqual(mode(card,2).props.style.borderColor,blue);
  assert.ok(!options(mode(card,2)).includes('AI 撰写'));
  await card.click('▾');
  for(const label of ['必填','多行']){
    const toggles=card.nodes.filter(n=>n.type==='label' && n.children.includes(label));
    assert.equal(toggles.length,2);
    assert.ok(toggles.every(n=>n.children[0].props.checked===(label==='多行')));
  }
});

test('renaming an existing field to a normalized English manual key locks its selector',async()=>{
  const blocks=[block('b1','FIELD','body','{{事项}}',{slots:[{...title,key:'item',label:'事项'}]})];
  const card=await mountCard(review,{respond:()=>({...draft,blocks,fieldSummary:[],total:1})});
  await card.click('查看详情 事项');
  for(const value of ['secret_level',' COPY_no ：','urgency','doc_no','issuer_person','date','signer','note','print_info','copies','共印份数','印发份数']){
    card.change(control(card,'字段名称'),{value});
    assert.equal(mode(card,1).props.value,'user_only',value);
    assert.ok(!options(mode(card,1)).includes('AI 撰写'));
    assert.equal(control(card,'必填').props.checked,true);
  }
});

test('a second secrecy field inherits the required flag from the current or another page',async()=>{
  const secret={...docNo,key:'secret_level',label:'密级和保密期限',required:true};
  for(const offPage of [false,true]){
    const blocks=[block('b1','REVIEW','body','旧内容')];
    if(!offPage) blocks.push(block('b2','FIELD','secret_level','秘密★1年',{slots:[secret]}));
    const data={...draft,blocks,reviewCount:1,total:offPage?51:2,fieldSummary:[{...secret,id:offPage?'b51':'b2',index:1}]};
    const card=await mountCard(review,{openFile:()=>{},respond:(m,a)=>m==='getImportDraft'?data:m==='updateImportDraft'?{draftRevision:2}:preview(a)});
    card.change(mode(card,1),{value:'model'});
    await card.click('查看详情 字段1');
    card.change(control(card,'字段名称'),{value:'密级'});
    assert.equal(control(card,'必填').props.checked,true);
    await card.click('预览模板效果');
    const [edit]=card.calls.find(c=>c.method==='updateImportDraft').args.patch.blocks;
    assert.equal(edit.required,true);
    assert.equal(edit.policy,'user_only');
  }
});

test('Review locks header keys and aliases, shows matching samples and defaults new header fields to optional',async()=>{
  const fields=[
    ['copy_no','份号','000001',['份 号：']],
    ['secret_level','密级和保密期限','秘密★1年',['密级','密级和保密期限','密级与保密期限','保 密 期 限：']],
    ['urgency','紧急程度','特急',['紧急程度','缓急','缓急程度']]
  ];
  const blocks=fields.map(([key,label],i)=>block('b'+(i+1),'FIELD',key,'旧值',
    {slots:[{key,label,required:false,policy:'user_only',kind:'single'}]}));
  blocks.push(block('b4','REVIEW','body','未识别'));
  const card=await mountCard(review,{respond:()=>({...draft,blocks,reviewCount:1,total:4,fieldSummary:[]})});
  for(const [i,[,label,sample]] of fields.entries()){
    assert.ok(mode(card,i+1).props['aria-label'].endsWith(label+' · #'+(i+1)));
    assert.ok(!options(mode(card,i+1)).includes('AI 撰写'));
    assert.ok(card.text().includes('例：'+sample));
  }
  card.change(mode(card,4),{value:'model'});
  await card.click('查看详情 字段4');
  for(const [key,,sample,aliases] of fields) for(const value of [key,...aliases]){
    card.change(control(card,'字段名称'),{value});
    assert.match(card.text(),/字段 3\/12.*人工填写 3/s);
    assert.equal(card.text().split('例：'+sample).length,3);
    assert.equal(mode(card,4).props.value,'user_only');
    assert.ok(!options(mode(card,4)).includes('AI 撰写'));
    assert.equal(control(card,'必填').props.checked,false);
  }
});

test('live unique field cap disables both preview entry points until extra field is removed',async()=>{
  const blocks=Array.from({length:12},(_,i)=>block('b'+(i+1),'FIELD','body','原文',{slots:[{...title,key:'x'+i,label:'项'+i}]}));
  blocks.push(block('b13','KEEP','body','固定文字'));
  const data={...draft,blocks,total:13,fieldSummary:[],blankCount:0,keepCount:1};
  const card=await mountCard(review,{openFile:()=>{},respond:(method,args)=>method==='getImportDraft'?data:preview(args)});
  assert.match(card.text(),/字段 12\/12/);
  await card.click('预览模板效果');
  await card.click('已自动锁定 1 项固定版式（红头、页码等） ▸');
  card.change(mode(card,13),{value:'model'});
  assert.match(card.text(),/字段 13\/12.*可填字段最多 12 项（当前 13 项），请将多余项改为固定保留或清除.*例：示例·字段13/s);
  for(const label of ['预览模板效果','成稿效果','标注模式']) assert.ok(card.button(label).props.disabled);
  card.change(mode(card,13),{value:'REMOVE'});
  assert.doesNotMatch(card.text(),/可填字段最多/);
  assert.ok(!card.button('预览模板效果').props.disabled);
});

test('a converted field matching an existing alias or normalized label keeps both previews enabled',async()=>{
  const blocks=Array.from({length:12},(_,i)=>block('b'+(i+1),'FIELD','body','原文',
    {slots:[i===0?title:{...title,key:'custom'+i,label:'项'+i}]}));
  blocks.push(block('b13','KEEP','body','固定文字'));
  const data={...draft,blocks,total:13,fieldSummary:[],blankCount:0,keepCount:1};
  const card=await mountCard(review,{openFile:()=>{},respond:(method,args)=>method==='getImportDraft'?data:preview(args)});
  await card.click('预览模板效果');
  await card.click('已自动锁定 1 项固定版式（红头、页码等） ▸');
  card.change(mode(card,13),{value:'model'});
  await card.click('查看详情 字段13');
  for(const value of ['标题','公文标题',' 公 文 标 题 ：','项１：']){
    card.change(control(card,'字段名称'),{value});
    assert.match(card.text(),/字段 12\/12/);
    assert.match(card.text(),/同编号字段共用填写方式/);
    for(const label of ['预览模板效果','成稿效果','标注模式']) assert.ok(!card.button(label).props.disabled);
  }
});

test('Result opens its own revision, returns without writes and re-renders optional fields with protected body',async()=>{
  const date={key:'date',label:'成文日期',required:false,kind:'single',policy:'user_only'};
  const job={jobRevision:4,templateName:'通知模板',version:1,fields:{title:'已有标题'},slots:[title,date],
    missing:[],hasBody:true,bodyMarkdown:'手填正文',protected:['bodyMarkdown']};
  const card=await mountCard({...result,jobRevision:3},{respond(method){
    if(method==='getWritingJob') return job;
    if(method==='submitSupplementAndRender') return {...result,outputPath:'/new.docx',jobRevision:5};
  }});
  await card.click('用本机 Word/WPS 打开');
  assert.deepEqual(card.calls[0].args,{kind:'output',targetId:'job',revision:3,sessionId:'s'});
  await card.click('修改 / 补充字段');
  await card.settle();
  assert.ok(card.button('更多选填人工项（成文日期） ▾'));
  assert.ok(control(card,'成文日期 · 仅人工填写'));
  assert.ok(card.button('已填写内容（可微调） ▾'));
  assert.equal(control(card,'正文 *').props.value,'手填正文');
  assert.ok(!control(card,'输出目录（可选绝对路径）'));
  await card.click('返回结果');
  assert.ok(card.button('修改 / 补充字段'));
  assert.ok(!card.calls.some(c=>c.method==='submitSupplementAndRender'));
  await card.click('修改 / 补充字段');
  await card.settle();
  card.change(control(card,'成文日期 · 仅人工填写'),{value:'2026年5月2日'});
  card.change(control(card,'正文 *'),{value:''});
  assert.ok(card.button('确认补充并生成').props.disabled);
  card.change(control(card,'正文 *'),{value:'手填定稿'});
  await card.click('确认补充并生成');
  assert.deepEqual(structuredClone(card.calls.at(-1)),{method:'submitSupplementAndRender',
    args:{jobId:'job',expectedRevision:4,userFields:{date:'2026年5月2日',bodyMarkdown:'手填定稿'},outputDir:'',sessionId:'s'}});
  assert.match(card.text(),/new.docx/);
  await card.click('用本机 Word/WPS 打开');
  assert.equal(card.calls.at(-1).args.revision,5);
});

test('off-page repeated fields reflect the current sample and policy without copying page data into the patch',async()=>{
  const data={...draft,total:51,blocks:[block('b1','FIELD','title','旧标题',{slots:[title]})],
    fieldSummary:['b1','b51'].map(id=>({...title,id,index:1,sample:'旧示例'}))};
  const card=await mountCard(review,{respond:(method,args)=>method==='getImportDraft'?
    {...data,blocks:args.page===1?data.blocks:[]}:{draftRevision:2}});
  await card.click('▾');
  card.change(control(card,'字段名称'),{value:'部门'});
  card.change(mode(card,1),{value:'user_only'});
  assert.match(card.text(),/字段 1\/12.*人工填写 1.*例：综合协调处/s);
  assert.doesNotMatch(card.text(),/旧示例/);
  await card.click('下一页');
  const {blocks}=card.calls.find(c=>c.method==='updateImportDraft').args.patch;
  assert.equal(blocks.length,1);
  assert.equal(blocks[0].slots[0].label,'部门');
  assert.equal(blocks[0].slots[0].policy,'user_only');
});

const templates=[
  {id:'a',name:'领导小组会议',docType:'纪要',currentVersion:2,slotCount:2,summary:'数字政务',updatedAt:'2026-12-21T01:02:03Z'},
  {id:'b',name:'部门工作安排',docType:'通知',currentVersion:1,slotCount:1,summary:'',updatedAt:'invalid'}
];
const slotProps={view:'page',subject:{kind:'bundle',pkg:{name:'@local/gongwen-template'}}};
const mountLibrary=(options={})=>mountCard(null,{slot:'settings.section',props:slotProps,
  respond(method,args){
    if(method==='listTemplates') return templates;
    if(method==='getTemplateDetail') return {fields:[docNo,title],hasBody:true};
    if(method==='previewTemplate') return {mode:args.mode,previewPath:'/tmp/预览 '+args.mode+'.docx',opened:args.openExternal};
  },...options});
const rows=card=>card.nodes.filter(n=>n.type==='li' && n.props.className==='gwt-row');
test('Library loads two skeletons, filters immediately, searches online and clears the search',async()=>{
  const card=await mountLibrary();
  assert.equal(card.initial.filter(n=>n.type==='li').length,2);
  assert.equal(rows(card).length,2);
  assert.match(card.text(),/2 个个人模板/);
  assert.match(card.text(),/数字政务 · 更新于 12月21日/);
  assert.doesNotMatch(card.text(),/无摘要 · 更新/);
  const search=()=>card.nodes.find(n=>n.type==='input');
  card.change(search(),{value:'政务'});
  assert.equal(rows(card).length,1);
  assert.ok(card.button('删除 领导小组会议'));
  await card.click('通知');
  assert.match(card.text(),/没有找到匹配的模板/);
  await card.click('清除筛选');
  await card.click('纪要');
  assert.equal(rows(card).length,1);
  await card.click('全部');
  card.change(search(),{value:'部门'});
  assert.equal(card.calls.length,1);
  await search().props.onKeyDown({key:'Enter'});
  await card.settle();
  assert.deepEqual(card.calls.at(-1),{method:'listTemplates',args:{query:'部门'}});
  await card.click('清空搜索');
  assert.equal(rows(card).length,2);
});
test('Library typing and clearing a server search never restore the previous account',async()=>{
  let account=[templates[0]];
  const card=await mountLibrary({respond:(_,args)=>account.filter(t=>t.name.includes(args.query))});
  assert.ok(card.button('删除 领导小组会议'));
  account=[templates[1],{...templates[0],id:'c',name:'新会议'}];
  const search=()=>card.nodes.find(n=>n.type==='input');
  for(const clear of ['button','input']){
    card.change(search(),{value:'部门'});
    await search().props.onKeyDown({key:'Enter'});
    await card.settle();
    assert.ok(card.button('删除 部门工作安排'));
    card.change(search(),{value:'会议'});
    assert.equal(rows(card).length,0);
    if(clear==='button') await card.click('清空搜索');
    else card.change(search(),{value:''});
    await card.settle();
    assert.deepEqual(card.calls.at(-1),{method:'listTemplates',args:{query:''}});
    assert.ok(card.button('删除 新会议'));
    assert.ok(!card.button('删除 领导小组会议'));
  }
});
test('Library preserves the selected type across server searches and reloads on clearing filters',async()=>{
  const card=await mountLibrary({respond:(_,args)=>args.query?[templates[1]]:templates});
  const search=()=>card.nodes.find(n=>n.type==='input');
  await card.click('纪要');
  card.change(search(),{value:'部门'});
  await search().props.onKeyDown({key:'Enter'});
  await card.settle();
  assert.equal(rows(card).length,0);
  assert.ok(card.button('纪要').props['aria-pressed']);
  await card.click('清除筛选');
  assert.deepEqual(card.calls.map(c=>c.args.query),['','部门','']);
  assert.equal(rows(card).length,2);
});
test('confirming an import reloads the mounted Library and Badge once',async()=>{
  let items=templates.slice(0,1);
  const card=await mountCard(review,{siblings:['settings.section','plugins.detail.badge'],props:slotProps,
    openFile:()=>{},respond(method,args){
      if(method==='listTemplates') return items;
      if(method==='getStatus') return {connected:true,items};
      if(method==='getImportDraft') return draft;
      if(method==='previewImportDraft') return preview(args);
      if(method==='confirmImportDraft'){
        items=templates;
        return {status:'SAVED',name:templates[1].name,version:1};
      }
    }});
  assert.equal(rows(card).length,1);
  assert.ok(card.nodes.some(n=>n.children.includes('个人模板 · 1')));
  await card.click('预览模板效果');
  await card.click('确认并保存模板');
  assert.equal(rows(card).length,2);
  assert.ok(card.nodes.some(n=>n.children.includes('个人模板 · 2')));
  for(const method of ['listTemplates','getStatus']) assert.equal(card.calls.filter(c=>c.method===method).length,2);
});
test('Library expands fields once per version and starts draft and import sessions',async()=>{
  const sessions=[];
  const card=await mountLibrary({uiWorkspace:{startSession:(id,opts)=>sessions.push([id,{...opts}])}});
  const toggleRow=async()=>{
    await card.nodes.find(n=>n.props?.className==='gwt-main').props.onClick();
    await card.settle();
  };
  await toggleRow();
  assert.deepEqual(card.calls.at(-1),{method:'getTemplateDetail',args:{templateId:'a',version:2}});
  assert.match(card.text(),/发文字号（人工）.*公文标题.*正文区/s);
  await toggleRow();
  assert.doesNotMatch(card.text(),/发文字号（人工）/);
  await toggleRow();
  assert.equal(card.calls.length,2);
  await card.click('起草');
  await card.click('导入新模板');
  assert.deepEqual(sessions,[
    [undefined,{prompt:'请使用我的「领导小组会议」模板起草一份公文：',whenDraftExists:'append'}],
    [undefined,{prompt:'请把我的公文文档保存为个人公文模板（可直接拖入或 @ 指定本机 .docx 文件）',whenDraftExists:'append'}]
  ]);
});
test('Library uses mounted sidebar resources, switches preview modes and explicitly opens Word',async()=>{
  const files=[];
  const card=await mountLibrary({sidebarRight:{mounted:{getSnapshot:()=>'s'},openResource:(url,options)=>files.push([url,options.destination])}});
  await card.click('预览');
  assert.deepEqual(card.calls.at(-1),{method:'previewTemplate',args:{templateId:'a',version:2,mode:'annotated',openExternal:false}});
  assert.deepEqual(files,[['dsh-resource://file/session/s//tmp/'+encodeURIComponent('预览 annotated.docx'),'sidebar']]);
  await card.click('成稿效果');
  assert.equal(card.calls.at(-1).args.mode,'clean');
  assert.match(card.text(),/预览 clean.docx/);
  await card.click('右侧查看');
  await card.click('用 Word/WPS 打开');
  assert.equal(files.length,3);
  assert.deepEqual(card.calls.at(-1).args,{templateId:'a',version:2,mode:'clean',openExternal:true});
});
test('Library without mounted sidebar opens externally and offers a copyable draft prompt',async()=>{
  const card=await mountLibrary();
  await card.click('起草');
  assert.match(card.text(),/请使用我的「领导小组会议」模板起草一份公文/);
  await card.click('预览');
  assert.deepEqual(card.calls.at(-1).args,{templateId:'a',version:2,mode:'annotated',openExternal:true});
  assert.equal(card.button('右侧查看').props.disabled,true);
  assert.match(card.text(),/预览 annotated.docx/);
});
test('Library requires confirmation before deleting all versions and refreshes on success',async()=>{
  let items=templates;
  const card=await mountLibrary({respond(method){
    if(method==='deleteTemplate') items=items.slice(1);
    return items;
  }});
  await card.click('删除 领导小组会议');
  assert.match(card.text(),/删除「领导小组会议」？.*全部版本（当前 v2）/s);
  await card.click('取消');
  assert.equal(card.calls.length,1);
  await card.click('删除 领导小组会议');
  await card.click('确认删除');
  assert.deepEqual(card.calls[1],{method:'deleteTemplate',args:{templateId:'a',expectedVersion:2}});
  assert.equal(card.calls[2].method,'listTemplates');
  assert.equal(rows(card).length,1);
  assert.equal(card.button('确认删除'),undefined);
});
test('Library errors offer retry, then empty state and import fallback',async()=>{
  let attempt=0;
  const card=await mountLibrary({respond(){if(!attempt++) throw Error('private');return [];}});
  assert.doesNotMatch(card.text(),/private|还没有个人公文模板/);
  await card.click('重试');
  assert.match(card.text(),/还没有个人公文模板/);
  await card.click('导入第一个模板');
  assert.match(card.text(),/请把我的公文文档保存为个人公文模板/);
});
test('detail actions keep management inside a dialog, and page shows Library before Examples',async()=>{
  const actions=await mountLibrary({slot:'plugins.detail.actions'});
  assert.equal(actions.calls.length,0);
  await actions.click('试用');
  assert.match(actions.text(),/列出我的个人公文模板，并帮我按模板起草一份公文/);
  await actions.click('管理模板');
  await actions.settle();
  const dialog=actions.nodes.find(n=>n.type==='dialog');
  assert.equal(dialog.props.className,'gwt-modal');
  assert.ok(dialog.children.some(n=>n.props?.className.includes('gwt-library')));
  await actions.click('关闭模板库');
  assert.equal(rows(actions).length,0);
  const page=await mountLibrary({slot:'plugins.bundle.config'});
  assert.equal(rows(page).length,2);
  assert.match(page.text(),/公文模板库.*试试这样问.*用我的通知模板起草一份会议通知/s);
  const summary=await mountLibrary({slot:'plugins.bundle.config',props:{view:'summary'}});
  assert.equal(summary.nodes.length,0);
});
test('badge waits for connection and displays count or disconnected state',async()=>{
  for(const connected of [true,false]){
    const badge=await mountLibrary({slot:'plugins.detail.badge',respond:()=>({connected,items:templates})});
    assert.equal(badge.initial.length,0);
    assert.ok(badge.nodes.some(n=>n.children.includes(connected?'个人模板 · 2':'模板库未连接')));
  }
});

test('failed external launch still offers the saved preview path without triggering another launch',async()=>{
  const card=await mountLibrary({respond(method,args){
    if(method==='listTemplates') return templates;
    if(args.openExternal) throw Object.assign(Error('未能唤起本机 Word/WPS'),{local:true,code:'OPEN_FAILED'});
    return {mode:args.mode,previewPath:'/tmp/手动打开.docx'};
  }});
  await card.click('预览');
  assert.deepEqual(card.calls.slice(1).map(call=>call.args.openExternal),[true,false]);
  assert.match(card.text(),/未能唤起本机 Word\/WPS.*手动打开.docx/s);
  assert.ok(card.button('重试'));
});
