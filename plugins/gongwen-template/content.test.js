import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {blankClosing,closingInBody,contentNotes} from './lib/content.js';
import {bodyLines,plain} from './lib/ooxml-renderer.js';
import {readZip} from './lib/zip.js';
import {harness} from './test-support.js';

const field=(key,label,required=false)=>({key,label,required,policy:'user_only',kind:'single'});
const manifest={flow:true,maxHeadingLevel:2,fields:[{key:'title',label:'公文标题',required:true,policy:'model',kind:'single'},field('signer','落款机关'),field('date','成文日期')]};
const notes=(fields,bodyMarkdown='请落实。',extra={})=>contentNotes({docType:'通知',manifest,fields,bodyMarkdown,...extra});

test('only empty optional signature and date need the person to confirm',()=>{
  assert.deepEqual(blankClosing(manifest,{signer:' '}).map(s=>s.key),['signer','date']);
  assert.deepEqual(blankClosing(manifest,{signer:'市政府',date:'2026年1月1日'}),[]);
  assert.deepEqual(blankClosing({...manifest,fields:[field('signer','落款机关',true),field('note','附注')]},{}),[]);
  // 旧模板可能用大写字段键。
  const upper={...manifest,fields:[field('SIGNER','SIGNER'),field('DATE','DATE')]};
  assert.deepEqual(blankClosing(upper,{}).map(s=>s.key),['SIGNER','DATE']);
  assert.deepEqual(notes({SIGNER:'市政府',DATE:'2026年1月1日'},'请落实。',{manifest:upper}),[]);
  // 几方各写各的，漏了哪一方都要说清楚。
  const both={...manifest,fields:[...manifest.fields,field('field_2','落款机关2'),field('field_3','成文日期（乙方）'),field('field_4','成文日期2')]}, one={signer:'市政府',date:'2026年1月1日'};
  assert.deepEqual(blankClosing(both,one).map(s=>s.key),['field_2','field_3','field_4']);
  assert.deepEqual(notes({...one,field_2:'区政府',field_4:'2026年1月2日'},'请落实。',{manifest:both}),['成品里成文日期（乙方）是空的']);
});
test('a signature or date written at the end of the body is noticed, ordinary dates are not',()=>{
  for(const [body,expected] of [
    ['请落实。\n测试市应急管理局\n2027年1月1日','落款和日期'],['请落实。\n测试市应急管理局\n2027.1.1','落款和日期'],
    ['请落实。\n2027年1月1日','日期'],['请落实。\n测试局\n二〇二七年一月一日\n（此件公开发布）','落款和日期'],
    ['会议定于2027年1月1日召开。',''],['2027年1月1日',''],['一、时间\n2027年1月1日上午9点',''],
    ['第一段。\n2027年1月1日\n第三段。\n第四段。\n第五段。',''],['请落实。','']
  ]) assert.equal(closingInBody(body),expected,body);
});
test('notes state facts for formal documents and stay quiet for other forms',()=>{
  const full={signer:'市政府',date:'2026年1月1日'};
  assert.deepEqual(notes(full),[]);
  assert.deepEqual(notes({date:'2026年1月1日'}),['成品里落款机关是空的']);
  assert.match(notes(full,'请落实。\n某局\n2027年1月1日')[0],/疑似由助手写了落款和日期/);
  assert.deepEqual(notes(full,'请落实。\n某局\n2027年1月1日',{bodyLocked:true}),[]);
  const bare={...manifest,fields:manifest.fields.slice(0,1)};
  assert.match(notes({}, '请落实。',{manifest:bare})[0],/没有落款机关、成文日期的填写位置/);
  for(const docType of ['会议纪要','审批表','公文','',undefined]) assert.deepEqual(notes({}, '请落实。',{manifest:bare,docType}),[]);
});
test('正文开头又写了一遍标题或主送时提醒',()=>{
  const full={title:'关于开展冬季安全检查的通知',addressee:'各镇人民政府：',signer:'市政府',date:'2026年1月1日'};
  assert.match(notes(full,'# 关于开展冬季安全检查的通知\n各镇人民政府:\n请落实。')[0],/^正文开头重复了标题和主送机关/);
  assert.match(notes(full,'各镇人民政府：\n请落实。')[0],/^正文开头重复了主送机关/);
  // 正文里提到标题、本人手填的正文都不提醒。
  assert.deepEqual(notes(full,'现将《关于开展冬季安全检查的通知》印发给你们。\n各镇人民政府要抓好落实。'),[]);
  assert.deepEqual(notes(full,'各镇人民政府：\n请落实。',{bodyLocked:true}),[]);
});
test('正文写法不合要求时，说清是第几段、该怎么改',()=>{
  const why=(body,max=2)=>{try{bodyLines(body,max);}catch(e){assert.equal(e.code,'BAD_BODY');return e.message;}};
  assert.match(why('缘由。\n\n- 第一项'),/^正文第 2 段.*列表.*「1\.」/);
  assert.match(why('缘由。\n| 表头 |'),/^正文第 2 段.*表格/);
  assert.match(why('# 一级\n### 三级'),/^正文第 2 段.*最多用到 ##/);
  assert.match(why('#### 四级',3),/^正文第 1 段.*最多用到 ###/);
  assert.equal(why('# 一级\n1.第一项\n（1）第二项'),undefined);
});
test('paired bold markers are dropped without touching other asterisks',()=>{
  for(const [from,to] of [['**重点**工作','重点工作'],['**一、总体**\n正文**要求**。','一、总体\n正文要求。'],['5**2','5**2'],['带*号','带*号'],['** 空 **','** 空 **'],['***三星***','***三星***'],['**跨\n行**','**跨\n行**']])
    assert.equal(plain(from),to);
  // 脱敏姓名、算式不是加粗；本人填写的正文一个字符都不改。
  for(const text of ['经办人：李**、王**。','李**和王**','5**2+2**3','a**b**c','合计**。']) assert.equal(plain(text),text);
  assert.equal(plain('要**重点**抓、**（一）**部署'),'要重点抓、（一）部署');
  assert.deepEqual(bodyLines('**请**按时办结。',2),[{level:0,value:'**请**按时办结。'}]);
});
test('blank signature and date wait for the person once, then later edits go straight through',async t=>{
  const {call,rpc,server}=await harness(t);
  for(const f of server.detail.manifest.fields) if(f.policy==='user_only') f.required=false;
  const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
  const draft={fields:{title:'**通知**',addressee:'各单位'},bodyMarkdown:'原稿'};
  assert.equal((await call('gwt_render',{jobId,...draft})).status,'WAITING_USER');
  // 模型反复调用也绕不过本人确认。
  assert.equal((await call('gwt_render',{jobId,expectedRevision:2})).status,'WAITING_USER');
  const kept=await rpc.submitSupplementAndRender(jobId,3,{},'','s');
  assert.equal(kept.status,'GENERATED');
  assert.deepEqual(kept.audit.notes,['成品里落款机关、成文日期是空的']);
  assert.match(readZip(await readFile(kept.outputPath)).get('word/document.xml').toString(),/>通知</);
  assert.deepEqual((await rpc.getWritingJob(jobId)).unconfirmed,[]);
  // 加粗过的落款同样要能认出来。
  const later=await call('gwt_render',{jobId,expectedRevision:4,bodyMarkdown:'# **部署**\n改稿。\n**某局**\n**2027年1月1日**'});
  assert.equal(later.status,'GENERATED');
  assert.equal(later.audit.notes.length,2);
  assert.match(readZip(await readFile(later.outputPath)).get('word/document.xml').toString(),/部署<.*改稿。<.*>某局</);
  assert.doesNotMatch(readZip(await readFile(later.outputPath)).get('word/document.xml').toString(),/\*\*/);
  const own=await rpc.submitSupplementAndRender(jobId,5,{bodyMarkdown:'经办人：李**、王**。**原样**'},'','s');
  assert.match(readZip(await readFile(own.outputPath)).get('word/document.xml').toString(),/经办人：李\*\*、王\*\*。\*\*原样\*\*/);
});
test('activity extends the lifetime, idle tasks still expire',async t=>{
  const {call,rpc}=await harness(t,{ttlMs:1000});
  const {jobId}=await call('gwt_prepare',{templateName:'通知模板'});
  // 每次只等期限的四分之一，机器忙的时候也不会拖过头。
  for(let i=0;i<5;i++){await wait(250);assert.equal((await rpc.getWritingJob(jobId)).jobId,jobId);}
  await wait(1100);
  await assert.rejects(rpc.getWritingJob(jobId),{code:'NOT_FOUND'});
});
test('等用户补字段时把正文的问题一并告诉助手，先改好再等，改过或没动正文时不再重复',async t=>{
  const {call,server}=await harness(t), {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const fields={title:'关于开展示例工作的通知',addressee:'各示例单位'};
  const bad='关于开展示例工作的通知\n请认真落实。\n示例办公室\n2026年3月1日';
  const first=await call('gwt_render',{jobId,fields,bodyMarkdown:bad});
  assert.equal(first.status,'WAITING_USER');
  assert.deepEqual(first.contentNotes,['正文开头重复了标题，请核对','正文末尾疑似由助手写了落款和日期，请核对']);
  assert.match(first.hint,/先.*改好正文.*expectedRevision 填 2.*只改一次.*等待用户/);
  // 提醒只用通用说法，不带正文和字段的原话。
  assert.doesNotMatch(JSON.stringify([first.contentNotes,first.hint]),/示例|2026/);
  const fixed=await call('gwt_render',{jobId,expectedRevision:2,bodyMarkdown:'请认真落实。'});
  assert.equal(fixed.status,'WAITING_USER');
  assert.equal(fixed.contentNotes,undefined);
  assert.match(fixed.hint,/停止重复调用/);
  // 这一次没交正文的，不为以前的正文再催。
  const again=await call('gwt_render',{jobId,expectedRevision:3,bodyMarkdown:bad});
  assert.equal(again.contentNotes.length,2);
  assert.equal((await call('gwt_render',{jobId,expectedRevision:4,fields:{addressee:'各单位'}})).contentNotes,undefined);
});
