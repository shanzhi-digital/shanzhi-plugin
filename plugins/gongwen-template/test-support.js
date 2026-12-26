import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {trackB} from './fixtures.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {setupGongwenTemplate} from './index.js';
import {all,child,textOf} from './lib/xml.js';

export function assertLossless(value) {
  assert.deepEqual(value,JSON.parse(JSON.stringify(value)));
  if(value && typeof value === 'object'){
    assert.equal(Object.getPrototypeOf(value),Array.isArray(value)?Array.prototype:Object.prototype);
    assert.equal(Reflect.ownKeys(value).length,Object.keys(value).length+(Array.isArray(value)?1:0));
    for(const child of Object.values(value)) assertLossless(child);
  }
  return value;
}
export const base = '/api/client/gongwen-templates';
export function service() {
  const id=randomUUID();
  const {cleanDocx,cleanHash,manifest,bindings,prototypes}=compileTemplate(parseDocx(trackB()));
  const item={id,name:'通知模板',docType:'通知',summary:'部门通知',scope:'personal',currentVersion:1,slotCount:5,cleanHash,cleanSizeBytes:cleanDocx.length};
  const detail={...item,accountId:'21',version:1,manifest,bindings,prototypes};
  const state={cleanDocx,detail,item,items:[item],accountId:'21',calls:[],uploads:[],offline:false,status:0};
  state.fetch = async (url,options) => {
    const {pathname,search}=new URL(url), {method,headers,body,redirect,signal}=options;
    assert.equal(headers.Authorization,'Bearer test-only');
    assert.equal(redirect,'error');
    assert.ok(pathname.startsWith(base) && !pathname.includes('/sys/'));
    state.calls.push({pathname,method,search});
    if (state.offline) throw Error('private test-only');
    if (state.status) return new Response('private test-only',{status:state.status});
    const json=data=>Response.json({code:200,message:'ok',data});
    if (method==='DELETE') return json(null);
    if (method==='POST'||method==='PUT'){
      const metadata=JSON.parse(body.get('metadata')), bytes=Buffer.from(await body.get('cleanDocx').arrayBuffer());
      state.uploads.push({metadata,bytes,method});
      return json({...detail,...metadata,version:method==='POST'?1:2});
    }
    if (pathname===base) return json({accountId:state.accountId,items:state.items});
    if (pathname===base+'/'+id) return json(detail);
    if (pathname===base+'/'+id+'/versions/1/clean-docx') return new Response(state.badHash ? Buffer.from('bad') : state.cleanDocx,
      {headers:{'X-Template-Version':'1','X-Template-Clean-Hash':detail.cleanHash}});
    throw Error('unknown route');
  };
  return state;
}
export function auth(origin='https://example.invalid') {
  const listeners=new Set();
  return {
    origin,
    getAiReadyDeviceGrant() {return {origin:this.origin,token:'test-only'};},
    verifyAiReadyDeviceGrant(g) {return g.origin===this.origin;},
    onAiReadyAccountChange(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    switch(){for(const fn of listeners) fn();}
  };
}
export async function harness(t,options={}) {
  const dir=await mkdtemp(join(process.cwd(),'.gwt-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const filePath=join(dir,'source.docx');
  await writeFile(filePath,trackB());
  const server=service(), account=auth(), tools={}, records=[];
  const session={snapshotEvents:()=>[{type:'turn/start',data:{turn:3}}]};
  const sessions={get:id=>id==='s'?session:null,activeSessionId:'s'};
  const services={officeKit:options.officeKit,deepseekAccount:account,sessions,tools:{register:def=>{tools[def.name]=def;}}};
  const ctx={get:key=>services[key],plugin(ctor){services.remote=new ctor(ctx);}};
  const instance=setupGongwenTemplate(ctx,{outputDir:dir,tempDir:dir,fetchImpl:server.fetch,
    appendPluginRecord(_session,type,data){records.push({type,data});},...options});
  t.after(()=>instance.dispose());
  async function call(name,args={},id='s'){
    const value=await tools[name].execute(args,{agent:{id},callId:'c'});
    assertLossless(value);
    assert.doesNotMatch(JSON.stringify(value),/test-only|private|13800001111/);
    return value;
  }
  return {dir,filePath,tools,records,sessions,call,account,server,dispose:instance.dispose,rpc:services.remote||instance.remoteHandlers};
}

/** 成品里的版记写成一行字，看线和字的先后，如「—抄送：某某。—某某办公室2027年1月15日印发—」。没有版记表格时为空串。 */
export function imprintOf(list) {
  const table = list.findLast(n => n.name === 'w:tbl' && /印发|抄送/.test(textOf(n))), sides = child(child(table,'w:tblPr'),'w:tblBorders'), on = n => !!n && !['none','nil'].includes(n.attrs['w:val']);
  const edge = (row,name) => all(row,'w:tcBorders').some(b => on(child(b,name))), rows = all(table,'w:tr');
  return rows.map((row,i) => (edge(row,'w:top') || i && edge(rows[i-1],'w:bottom') || on(child(sides,i ? 'w:insideH' : 'w:top')) ? '—' : '')+all(row,'w:p').map(textOf).join('/')).join('')+(rows.length && (edge(rows.at(-1),'w:bottom') || on(child(sides,'w:bottom'))) ? '—' : '');
}
/** 版记是不是贴着页底。 */
export const sunk = list => all(list.findLast(n => n.name === 'w:tbl'),'w:tblpPr').some(n => n.attrs['w:tblpYSpec'] === 'bottom' && n.attrs['w:vertAnchor'] === 'margin');
