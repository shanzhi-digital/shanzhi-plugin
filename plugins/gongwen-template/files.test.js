import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {access,mkdir,readdir,readFile,rename,symlink,truncate,utimes,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {harness} from './test-support.js';
import {fixture,p,run,trackB} from './fixtures.js';
import {readZip,writeZip} from './lib/zip.js';
import {safeError,TemplateError} from './lib/common.js';

const values={title:'标题',date:'日期',signer:'落款',doc_no:'文号',addressee:'部门',bodyMarkdown:'正文'};
const wide=text=>Buffer.from(text,'utf16le');
const ole=Buffer.concat([Buffer.from('d0cf11e0a1b11ae1','hex'),Buffer.alloc(2000)]);
const changed=edit=>{const files=readZip(trackB());edit(files);return writeZip(files);};
const main=edit=>changed(files=>files.set('word/document.xml',edit(files.get('word/document.xml').toString())));
const letter=body=>fixture(p('市办〔2023〕17号')+p('关于工作的通知')+p('各单位：')+body+p('某办公室')+p('2023年12月3日'));
const scan='<w:p><w:r><w:pict><v:shape id="a" style="width:500pt;height:700pt"/></w:pict></w:r></w:p>';
const flip=(offset,change)=>{const b=Buffer.from(trackB()),at=b.indexOf('PK\x01\x02')+offset;b.writeUInt16LE(change(b.readUInt16LE(at)),at);return b;};

test('读不了的文件都不崩，并说清该怎么办',async t=>{
  const {call,dir}=await harness(t), good=trackB();
  const cases={
    截断一半:[good.subarray(0,good.length>>1),/损坏.*没有下载完整/], 少一字节:[good.subarray(0,-1),/损坏.*没有下载完整/], 空文件:[Buffer.alloc(0),/空的.*重新获取/],
    网页改名:[Buffer.from('<html>请登录</html>'.repeat(9)),/不是真正的 \.docx.*另存为/], 旧版doc改名:[ole,/旧版 \.doc.*另存为/],
    设了打开密码:[Buffer.concat([ole,wide('EncryptedPackage')]),/打开密码.*取消密码/], 压缩包加密:[flip(8,v=>v|1),/加了密.*取消密码/],
    表格文件改名:[writeZip({'[Content_Types].xml':'<Types/>','xl/workbook.xml':'<a/>'}),/不是 Word 文档/],
    带宏:[changed(f=>f.set('word/vbaProject.bin','x')),/带宏.*另存为普通/], 数字签名:[changed(f=>f.set('_xmlsignatures/sig1.xml','<a/>')),/数字签名.*另存为普通/],
    标签不闭合:[main(()=>'<w:document><w:body>'),/内部格式不规范.*另存为/], 实体声明:[main(x=>'<!DOCTYPE a [<!ENTITY b "c">]>'+x),/内部格式不规范.*另存为/],
    编码不明:[main(x=>Buffer.concat([Buffer.from(x.slice(0,-20)),Buffer.from([0xff,0xc0]),Buffer.from(x.slice(-20))])),/内部格式不规范.*另存为/],
    套了上千层:[letter('<w:sdt><w:sdtContent>'.repeat(500)+p('x')+'</w:sdtContent></w:sdt>'.repeat(500)),/嵌套得太深.*再导入/],
    网页导出:[fixture('<w:altChunk r:id="c"/>',{'word/afchunk.mht':'x'},'<Relationship Id="c" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="afchunk.mht"/>'),/网页导出的.*用 Word 打开.*另存为/],
    没有内容:[fixture(''),/没有可以识别的内容/], 全是空段:[fixture(p('').repeat(9)),/没有文字.*扫描件/],
    只有图片:[fixture(scan),/没有文字.*扫描件/],
    一万多段:[letter(p('内容。').repeat(10001)),/超过一万段/], 一百多万字:[letter(p('字'.repeat(1000001))),/超过一百万字/]
  };
  for(const [name,[bytes,message]] of Object.entries(cases)){
    const filePath=join(dir,name+'.docx');
    await writeFile(filePath,bytes);
    const result=await call('gwt_import',{filePath});
    assert.equal(result.status,'ERROR',name);
    assert.match(result.message,message,name);
    assert.doesNotMatch(result.message,/XML|压缩包|WordprocessingML|undefined/,name);
  }
});
test('标签只写在页眉里的空白信纸照常导入',async t=>{
  const {call,filePath}=await harness(t);
  await writeFile(filePath,main(x=>x.replace(/<w:body>.*<\/w:body>/s,'<w:body>'+p('')+/<w:sectPr>.*<\/w:sectPr>/s.exec(x)[0]+'</w:body>')));
  assert.ok((await call('gwt_import',{filePath})).draftId);
});
test('解开后过大的文件在解压前就拦下，不占内存',async t=>{
  const {call,filePath}=await harness(t);
  const bomb=Buffer.from(changed(f=>{for(let i=0;i<9;i++) f.set('word/media/a'+i+'.png',Buffer.alloc(100));}));
  // 目录里声明的大小合计超过上限，正文仍是小块数据。
  for(let at=bomb.indexOf('PK\x01\x02');at>=0;at=bomb.indexOf('PK\x01\x02',at+4)) if(bomb.toString('latin1',at+46,at+57)==='word/media/') bomb.writeUInt32LE(9e6,at+24);
  await writeFile(filePath,bomb);
  assert.match((await call('gwt_import',{filePath})).message,/损坏|解开后超过/);
});
test('路径带空格、中文、括号和引号都能导入，找不到或选错时说清楚',async t=>{
  const {call,dir,filePath}=await harness(t), folder=join(dir,'带 空格（中文）的文件夹');
  await mkdir(folder);
  const target=join(folder,'来 样（定稿）.docx');
  await writeFile(target,await readFile(filePath));
  await symlink(target,join(dir,'链接.docx'));
  await symlink(join(dir,'没有.docx'),join(dir,'断链.docx'));
  await mkdir(join(dir,'文件夹.docx'));
  for(const path of [target,' '+target+' ','"'+target+'"','“'+target+'”']) assert.ok((await call('gwt_import',{filePath:path})).draftId,path);
  assert.match((await call('gwt_import',{filePath:join(dir,'链接.docx')})).message ?? '',/^$/);
  assert.match((await call('gwt_import',{filePath:target})).message,/已经有 5 份导入/);
  const again=await harness(t);
  for(const name of ['断链.docx','没有.docx']) assert.match((await again.call('gwt_import',{filePath:join(dir,name)})).message,/找不到.*确认位置/);
  assert.match((await again.call('gwt_import',{filePath:join(dir,'文件夹.docx')})).message,/请选择本机上的 \.docx 文件/);
});
test('同时导入很多份，最多留五份草稿',async t=>{
  const {call,filePath}=await harness(t);
  const results=await Promise.all(Array.from({length:8},()=>call('gwt_import',{filePath})));
  assert.equal(results.filter(r=>r.draftId).length,5);
  assert.ok(results.every(r=>r.draftId || r.code==='LIMIT'));
});
test('系统的文件错误换成大白话，不带路径',()=>{
  const cases={ENOENT:/找不到/,EACCES:/没有权限/,EPERM:/没有权限/,EBUSY:/被其他程序占用/,ENOSPC:/磁盘空间不够/,ENAMETOOLONG:/路径太长/,EIO:/读写出错/,UNKNOWN:/读写出错/,EROFS:/没有权限/,EEXIST:/同名的文件/};
  for(const [code,message] of Object.entries(cases)){
    const error=safeError(Object.assign(Error(code+": operation, open 'C:\\私密\\文件.docx'"),{code}));
    assert.ok(error instanceof TemplateError);
    assert.equal(error.code,'FILE_'+code);
    assert.match(error.message,message);
    assert.match(error.message,/请/);
    assert.doesNotMatch(error.message,/私密|operation/);
  }
  assert.equal(safeError(TypeError('private')).code,'FAILED');
  assert.doesNotMatch(safeError(TypeError('private')).message,/private/);
});
function swap(t,target,name,replace){
  const original=target[name], mock=t.mock.method(target,name,(...args)=>replace(original,...args));
  syncBuiltinESMExports();
  return ()=>{mock.mock.restore();syncBuiltinESMExports();};
}
const temps=async dir=>(await readdir(dir)).filter(name=>name.startsWith('gwt-'));
test('预览正在 Word 里开着、删不掉时，修改、预览、取消和保存照常，关掉后自动删除',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {call,rpc,filePath,dir}=await harness(t);
  const restore=swap(t,fs,'unlinkSync',()=>{throw Object.assign(Error('locked'),{code:'EBUSY'});});
  try {
    const {draftId}=await call('gwt_import',{filePath});
    await rpc.previewImportDraft(draftId,1);
    await rpc.updateImportDraft(draftId,1,{summary:'改过'});
    await rpc.previewImportDraft(draftId,2);
    const {cleanHash}=await rpc.previewImportDraft(draftId,2,'clean');
    assert.equal((await rpc.confirmImportDraft(draftId,2,cleanHash,'s')).status,'SAVED');
    const other=await call('gwt_import',{filePath});
    await rpc.previewImportDraft(other.draftId,1);
    assert.equal((await rpc.cancelImportDraft(other.draftId)).status,'CANCELLED');
    assert.equal((await temps(dir)).length,4);
  } finally { restore(); }
  t.mock.timers.tick(30000);
  assert.deepEqual(await temps(dir),[]);
});
test('上次强制退出留下的旧预览会被清掉，新的和别的文件不动',async t=>{
  const first=await harness(t), {dir}=first, old=new Date(Date.now()-25*60*60*1000);
  const name=kind=>'gwt-'+kind+'-'+randomUUID()+'.docx';
  const gone=[name('preview'),name('output-preview'),name('tpl-preview')], stay=[name('preview'),'gwt-preview-我的.docx','公文-'+randomUUID()+'.docx'];
  for(const file of [...gone,...stay]) await writeFile(join(dir,file),'x');
  for(const file of [...gone,...stay.slice(1)]) await utimes(join(dir,file),old,old);
  await harness(t,{tempDir:dir});
  for(let i=0;i<100 && (await readdir(dir)).some(file=>gone.includes(file));i++) await new Promise(r=>setTimeout(r,20));
  const left=await readdir(dir);
  assert.ok(gone.every(file=>!left.includes(file)));
  assert.ok(stay.every(file=>left.includes(file)));
});
test('进程退出时删掉还在的预览',async t=>{
  const before=process.listeners('exit'), {call,rpc,filePath,dir}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath});
  await rpc.previewImportDraft(draftId,1);
  assert.equal((await temps(dir)).length,1);
  process.listeners('exit').find(fn=>!before.includes(fn))();
  assert.deepEqual(await temps(dir),[]);
});
test('做成品预览的途中切换账号，不留下副本',async t=>{
  const {call,rpc,server,account,dir}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const {outputPath}=await rpc.submitSupplementAndRender(jobId,1,values,'','s');
  const restore=swap(t,fs.promises,'open',async(open,path,...rest)=>{if(String(path).includes('output-preview')) account.switch();return open(path,...rest);});
  try { await assert.rejects(rpc.previewOutput(outputPath),{code:'NOT_FOUND'}); } finally { restore(); }
  assert.deepEqual(await temps(dir),[]);
  await access(outputPath);
});
test('读成品的途中切换账号或卸载，不再建预览，也不返回副本',async t=>{
  for(const [name,end] of Object.entries({切换账号:h=>h.account.switch(),卸载:h=>h.dispose()})){
    const before=process.listeners('exit').length, h=await harness(t), {call,rpc,server,dir}=h;
    const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
    const {outputPath}=await rpc.submitSupplementAndRender(jobId,1,values,'','s');
    const restore=swap(t,fs.promises,'open',async(open,path,...rest)=>{if(String(path).endsWith(outputPath.split('/').at(-1))) end(h);return open(path,...rest);});
    try { await assert.rejects(rpc.previewOutput(outputPath),{code:'NOT_FOUND'},name); } finally { restore(); }
    assert.deepEqual(await temps(dir),[],name);
    if(name==='卸载') assert.equal(process.listeners('exit').length,before);
    // 换账号以后重新点，是新的一次预览；卸载以后不再受理。
    else await access((await rpc.previewOutput(outputPath)).previewPath);
  }
});
test('核对已有副本的途中切换账号，不返回刚清掉的那一份',async t=>{
  const {call,rpc,server,account,dir}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const {outputPath}=await rpc.submitSupplementAndRender(jobId,1,values,'','s'), {previewPath}=await rpc.previewOutput(outputPath);
  const restore=swap(t,fs.promises,'lstat',async(lstat,path,...rest)=>{const stat=await lstat(path,...rest);if(path===previewPath) account.switch();return stat;});
  try { await assert.rejects(rpc.previewOutput(outputPath),{code:'NOT_FOUND'}); } finally { restore(); }
  assert.deepEqual(await temps(dir),[]);
});
test('写作任务过期时，它的成品预览一起清掉，成品还在',async t=>{
  t.mock.timers.enable({apis:['setInterval','Date']});
  const {call,rpc,server,dir}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const one=await rpc.submitSupplementAndRender(jobId,1,values,'','s'), two=await rpc.submitSupplementAndRender(jobId,2,{title:'改过'},'','s');
  const {previewPath}=await rpc.previewOutput(one.outputPath);
  await rpc.previewOutput(two.outputPath);
  assert.equal((await temps(dir)).length,2);
  t.mock.timers.tick(31*60*1000);
  assert.deepEqual(await temps(dir),[]);
  await assert.rejects(rpc.getWritingJob(jobId),{code:'NOT_FOUND'});
  await access(one.outputPath);
  assert.notEqual((await rpc.previewOutput(one.outputPath)).previewPath,previewPath);
});
test('做成品预览的途中写作任务过期，不留下副本；过期以后再点照常能看',async t=>{
  t.mock.timers.enable({apis:['setInterval','Date']});
  const {call,rpc,server,dir}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const {outputPath}=await rpc.submitSupplementAndRender(jobId,1,values,'','s');
  const restore=swap(t,fs.promises,'open',async(open,path,...rest)=>{const file=await open(path,...rest);if(String(path).includes('output-preview')) t.mock.timers.tick(31*60*1000);return file;});
  try { await assert.rejects(rpc.previewOutput(outputPath),{code:'NOT_FOUND'}); } finally { restore(); }
  assert.deepEqual(await temps(dir),[]);
  await access(outputPath);
  await access((await rpc.previewOutput(outputPath)).previewPath);
});
test('上传、预览、生成途中切换账号：立刻停下，不留临时文件和半截成品',async t=>{
  for(const step of ['保存','预览','生成']){
    const {call,rpc,server,account,dir,filePath}=await harness(t);
    const {draftId}=await call('gwt_import',{filePath}), {jobId}=await call('gwt_prepare',{templateId:server.item.id});
    const {cleanHash}=await rpc.previewImportDraft(draftId,1), run={
      保存:()=>rpc.confirmImportDraft(draftId,1,cleanHash,'s'), 预览:()=>rpc.previewImportDraft(draftId,1,'clean'), 生成:()=>rpc.submitSupplementAndRender(jobId,1,values,'','s')}[step];
    const list=server.fetch;
    let undo=()=>{};
    if(step==='保存') server.uploads.push=()=>{account.switch();return 1;};
    else undo=swap(t,fs.promises,'open',async(open,path,...rest)=>{const file=await open(path,...rest);if(/gwt-preview|公文-/.test(String(path))) account.switch();return file;});
    try { await assert.rejects(run(),{code:'ACCOUNT_CHANGED'},step); } finally { undo(); }
    assert.deepEqual(await temps(dir),[],step);
    assert.ok(!(await readdir(dir)).some(name=>name.startsWith('公文-')),step);
    await assert.rejects(rpc.getImportDraft(draftId,1,10),{code:'NOT_FOUND'});
    assert.equal(server.fetch,list);
  }
});
test('连点两次保存只上传一次；两个窗口改同一份草稿，后改的要先刷新',async t=>{
  const {call,rpc,server,filePath}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath});
  const edits=await Promise.allSettled(['甲','乙'].map(name=>rpc.updateImportDraft(draftId,1,{name})));
  assert.deepEqual(edits.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.ok(['BUSY','REVISION_CONFLICT'].includes(edits.find(r=>r.reason).reason.code));
  await assert.rejects(rpc.updateImportDraft(draftId,1,{name:'丁'}),{code:'REVISION_CONFLICT',message:/请刷新/});
  const {cleanHash}=await rpc.previewImportDraft(draftId,2);
  const saves=await Promise.allSettled([1,2,3].map(()=>rpc.confirmImportDraft(draftId,2,cleanHash,'s')));
  assert.equal(server.uploads.length,1);
  assert.ok(saves.some(r=>r.value?.status==='SAVED'));
  for(const {reason} of saves) if(reason) assert.equal(reason.code,'BUSY');
  await assert.rejects(rpc.updateImportDraft(draftId,2,{name:'丙'}),{code:'SAVED',message:/已经保存好了.*刷新/});
  await assert.rejects(rpc.cancelImportDraft(draftId),{code:'SAVED'});
});
test('保存途中点取消会提示稍等；切到别的对话也照样记成已保存',async t=>{
  const {call,rpc,server,sessions,filePath}=await harness(t);
  const {draftId}=await call('gwt_import',{filePath}), {cleanHash}=await rpc.previewImportDraft(draftId,1);
  const push=server.uploads.push.bind(server.uploads);
  let refused;
  server.uploads.push=item=>{refused=rpc.cancelImportDraft(draftId).catch(e=>e);sessions.activeSessionId='other';return push(item);};
  assert.equal((await rpc.confirmImportDraft(draftId,1,cleanHash,'s')).status,'SAVED');
  assert.equal((await refused).code,'BUSY');
  sessions.activeSessionId='s';
  assert.equal((await rpc.getImportDraft(draftId,1,10)).status,'SAVED');
  assert.equal(server.uploads.length,1);
});
test('保存目录：相对路径在联网前就提示，带引号照收，写不进去时内容还在',async t=>{
  const {call,rpc,server,dir}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  const calls=server.calls.length;
  for(const folder of ['公文','./公文']) await assert.rejects(rpc.submitSupplementAndRender(jobId,1,values,folder,'s'),{code:'BAD_FOLDER',message:/完整的路径/});
  assert.equal(server.calls.length,calls);
  const blocked=join(dir,'占位');
  await writeFile(blocked,'x');
  await assert.rejects(rpc.submitSupplementAndRender(jobId,1,values,blocked,'s'),{code:'FILE_EEXIST',message:/同名的文件.*内容都还在/});
  const held=await rpc.getWritingJob(jobId);
  assert.equal(held.fields.signer,'落款');
  const {outputPath}=await rpc.submitSupplementAndRender(jobId,held.jobRevision,{},' "'+join(dir,'新 文件夹')+'" ','s');
  assert.ok(outputPath.includes('新 文件夹'));
});
test('磁盘给不出真实路径时（网络盘、虚拟盘）照常导入、预览、生成和打开',async t=>{
  const opened=[], {call,rpc,server,filePath}=await harness(t,{openExternal:path=>opened.push(path)});
  const restore=swap(t,fs.promises,'realpath',async()=>{throw Object.assign(Error('illegal operation'),{code:'EISDIR'});});
  try {
    const {draftId}=await call('gwt_import',{filePath});
    const {previewPath}=await rpc.previewImportDraft(draftId,1);
    await access(previewPath);
    await rpc.openDocument('preview',draftId,1,'s');
    const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
    const {outputPath,jobRevision}=await rpc.submitSupplementAndRender(jobId,1,values,'','s');
    await access(outputPath);
    await rpc.openDocument('output',jobId,jobRevision,'s');
    const saved=await rpc.previewTemplate(server.item.id,1,'clean',true);
    assert.deepEqual(opened,[previewPath,outputPath,saved.previewPath]);
  } finally { restore(); }
});
test('导入途中文件被改短或删掉，提示重新导入',async t=>{
  for(const [edit,code] of [[path=>truncate(path,100),'BAD_FILE'],[path=>rename(path,path+'.bak'),'FILE_ENOENT']]){
    const {call,filePath}=await harness(t);
    let done=false;
    const restore=swap(t,fs.promises,code==='BAD_FILE' ? 'open' : 'realpath',async(original,path,...rest)=>{
      const value=await original(path,...rest);
      if(!done && String(path).endsWith('source.docx')){
        done=true;
        if(code!=='BAD_FILE'){await edit(path);return value;}
        const stat=value.stat.bind(value);
        value.stat=async()=>{const info=await stat();await edit(path);value.stat=stat;return info;};
      }
      return value;
    });
    try { assert.equal((await call('gwt_import',{filePath})).code,code); } finally { restore(); }
  }
});
test('模板文件本身坏了时提示重新导入，不说内部术语',async t=>{
  const {call,rpc,server}=await harness(t);
  const bindings=server.detail.bindings;
  server.detail.bindings={anchors:[]};
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  await assert.rejects(rpc.submitSupplementAndRender(jobId,1,values,'','s'),{code:'BAD_TEMPLATE',message:/重新导入单位的文件/});
  server.detail.bindings=bindings;
  server.detail.manifest.fields=null;
  assert.match((await call('gwt_prepare',{templateId:server.item.id})).message,/内容不完整.*重新导入/);
  await assert.rejects(rpc.getTemplateDetail(server.item.id,1),{code:'BAD_TEMPLATE'});
});
test('粘贴带进来的控制字符不会让成品打不开，只有编号的标题会指出来',async t=>{
  const {call,rpc,server}=await harness(t);
  const {jobId}=await call('gwt_prepare',{templateId:server.item.id});
  await assert.rejects(rpc.submitSupplementAndRender(jobId,1,{...values,bodyMarkdown:'第一段\n# 一、\n第二段'},'','s'),{code:'BAD_BODY',message:/只有编号/});
  const {outputPath}=await rpc.submitSupplementAndRender(jobId,1,{...values,title:'关于\u0007工作\u000b的通知',bodyMarkdown:'第一行\u000b第二行\u0000\r第三行\ud800'},'','s');
  const xml=readZip(await readFile(outputPath)).get('word/document.xml').toString();
  assert.match(xml,/关于工作的通知/);
  for(const line of ['第一行','第二行','第三行']) assert.ok(xml.includes('>'+line+'</w:t>'),line);
});
