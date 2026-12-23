import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {harness} from './test-support.js';
import {readZip} from './lib/zip.js';
import {all,parseXml,textOf} from './lib/xml.js';

// 0.1.7 编译的三份虚构模板和它自己写出的成品文字。用户的模板库里存的就是这种内容，不要用新代码重新生成。
const saved=JSON.parse(await readFile(new URL('./fixtures-0.1.7.json',import.meta.url),'utf8'));
const texts=bytes=>[...readZip(bytes)].filter(([part])=>/^word\/(document|header\d*|footer\d*)\.xml$/.test(part))
  .flatMap(([,data])=>all(parseXml(data),'w:p').map(p=>all(p,'w:t').map(textOf).join('')));
// 末尾空行的多少属于版式优化，新版可以不同，文字和先后必须一样。
const written=lines=>lines.filter(line=>line.trim());
for(const [name,{cleanDocx,fields,bodyMarkdown,product,...detail}] of Object.entries(saved)) test('0.1.7 存的模板照常预览和写作：'+name,async t=>{
  const {call,rpc,server}=await harness(t);
  Object.assign(server.detail,detail);
  Object.assign(server.item,{cleanHash:detail.cleanHash,slotCount:detail.manifest.fields.length});
  server.cleanDocx=Buffer.from(cleanDocx,'base64');
  for(const mode of ['annotated','clean']) assert.ok((await rpc.previewTemplate(server.item.id,1,mode)).previewPath);
  const job=await call('gwt_prepare',{templateId:server.item.id}), own=job.bodyGuide.modelFields;
  assert.deepEqual(job.fields.map(f=>f.key),detail.manifest.fields.map(f=>f.key));
  const pick=keep=>Object.fromEntries(Object.entries(fields).filter(([key])=>own.includes(key)===keep));
  const first=await call('gwt_render',{jobId:job.jobId,expectedRevision:1,fields:pick(true),...(job.bodyGuide.hasBody ? {bodyMarkdown} : {})});
  assert.notEqual(first.status,'ERROR',first.message);
  const {outputPath}=await rpc.submitSupplementAndRender(job.jobId,first.jobRevision,pick(false),'','s');
  assert.deepEqual(written(texts(await readFile(outputPath))),written(product));
});
