// 来样清单：有字的每一行都有去处；不会出现在新公文里、又说不清是什么的，要列给用户看。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,run} from './fixtures.js';
import {MAIN,parseDocx} from './lib/ooxml-parser.js';
import {ledger,unsaid} from './lib/ledger.js';
import {change} from './lib/edit.js';
import {overview} from './lib/review.js';
import {readZip,writeZip} from './lib/zip.js';
const odd='示例编号甲乙丙';
const para=(t,align='left',size=16,indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', body=para(long,'left',16,640), blank='<w:p/>';
const title=para('关于开展示例工作的通知','center',22), to=para('各示例单位：'), closing=blank+para('示例市教育局','right')+para('2026年11月8日','right');
const table=rows=>'<w:tbl>'+rows.map(row=>'<w:tr>'+row.map(c=>'<w:tc>'+para(c)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const read=(...rows)=>parseDocx(fixture(rows.join(''))), of=(q,t)=>{const l=ledger(q).find(l=>q.blocks.find(b=>b.id===l.id).text===t);return l&&[l.place,l.use,l.why];}, listed=q=>unsaid(q).lines.map(x=>x.text);

test('every line with words has one place, one use, and a reason when it goes',()=>{
  const red='<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:color w:val="FF0000"/><w:sz w:val="72"/></w:rPr><w:t>示例市教育局文件</w:t></w:r></w:p>',dashes='—'.repeat(30);
  const q=read(red,para('示教字〔2026〕1号','center'),'<w:p><w:r><w:t>'+dashes+'</w:t></w:r></w:p>',title,blank,to,body,table([['旧项目','旧数字'],['示例甲','12']]),body,closing,para('（此页无正文）'),para('抄送：示例市财政局。'),para('示例市教育局办公室　　　　2026年11月9日印发'));
  assert.deepEqual(ledger(q).map(l=>l.id),q.blocks.filter(b=>b.text.trim()).map(b=>b.id));
  assert.deepEqual(of(q,'示例市教育局文件'),['head','fixed',undefined]);
  // 打出来的一串横线，识别记成清掉，成品里照样留着。
  assert.equal(q.blocks.find(b=>b.text===dashes).disposition,'REMOVE'); assert.deepEqual(of(q,dashes),['head','fixed',undefined]);
  assert.deepEqual(of(q,'关于开展示例工作的通知'),['title','field',undefined]);
  assert.deepEqual(of(q,long),['body','body',undefined]);
  assert.deepEqual(of(q,'旧项目'),['closing','gone','body']);
  assert.deepEqual(of(q,'示例市教育局'),['closing','field',undefined]);
  assert.deepEqual(of(q,'（此页无正文）'),['closing','gone','filler']);
  assert.deepEqual(of(q,'抄送：示例市财政局。'),['imprint','field',undefined]);
});
test('headers the sample never shows are gone for that reason, and a second drawing of the same box is not a second line',()=>{
  const rel='<Relationship Id="h2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>',files=readZip(fixture([title,to,body,body,closing].join(''),{'word/header2.xml':'<w:hdr '+ns+'><w:p>'+run('示例页眉甲乙')+'</w:p></w:hdr>'},rel));
  const use=type=>{files.set(MAIN,Buffer.from(files.get(MAIN).toString().replace(/<w:headerReference[^>]*\/>/,'').replace('<w:sectPr>','<w:sectPr><w:headerReference w:type="'+type+'" r:id="h2"/>')));return parseDocx(writeZip(files));};
  // 写给首页的，没有开「首页不同」，来样自己就不显示。
  assert.deepEqual(of(use('first'),'示例页眉甲乙'),['header','gone','unseen']); assert.deepEqual(listed(use('first')),[]);
  assert.equal(of(use('default'),'示例页眉甲乙')[0],'header'); assert.notEqual(of(use('default'),'示例页眉甲乙')[2],'unseen');
  const box=t=>'<w:txbxContent><w:p>'+run(t)+'</w:p></w:txbxContent>',twice='<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>'+box(odd)+'</w:drawing></mc:Choice><mc:Fallback><w:pict>'+box(odd)+'</w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>';
  const boxed=read(twice,title,blank,to,body,body,closing);
  assert.equal(boxed.blocks.filter(b=>b.text===odd).length,2); assert.deepEqual(listed(boxed),[odd]);
});
test('lines nobody can place are written out in full, wherever they were lost',()=>{
  const q=read(para(odd),title,blank,to,body,body,table([['旧项目','旧数字'],['示例甲','12']]),body,closing),{total,lines}=unsaid(q);
  // 还没归类的，跟着旧表格一起清掉的正文，都写全；表格里的旧内容有一句话交代过，不逐行列。
  assert.deepEqual([total,lines.map(({where,text,old})=>[where,text,!!old])],[2,[['标题上面',odd,false],['正文后面',long,true]]]);
  assert.match(overview(q).cleared.map(x=>x.text).join(),/旧正文里的表格/);
  // 用户一次全清掉的，照样列着；定成字段或固定保留的，不再列。
  const {id}=lines[0];
  assert.ok(listed(change(q,[{id,disposition:'REMOVE'}])).includes(odd));
  for(const patch of [{disposition:'FIELD',policy:'user_only',required:false},{disposition:'KEEP'}]) assert.ok(!listed(change(q,[{id,...patch}])).includes(odd));
  // 已经说得清的不列。用户自己不要的落款，他心里有数。
  assert.deepEqual(listed(read(title,blank,to,body,body,closing,para('（此页无正文）'))),[]);
  const field=q.blocks.find(b=>b.slots.some(s=>s.key==='signer')).id; assert.ok(!listed(change(q,[{id:field,disposition:'REMOVE'}])).includes('示例市教育局'));
});
test('a line said to have joined another is only believed while that other one is there',()=>{
  const q=read(para('关于开展示例工作','center',22),para('有关事项的通知','center',22),blank,to,body,body,closing),two=q.blocks.find(b=>b.text==='有关事项的通知');
  assert.deepEqual(of(q,two.text),['title','gone','joined']); assert.deepEqual(listed(q),[]);
  // 用户把标题那一行清掉，第二行没有地方可并，退回来等用户定；标题又填了，再并回去。
  const head=q.blocks.find(b=>b.slots.some(s=>s.key==='title')), lost=change(q,[{id:head.id,disposition:'REMOVE'}]), at=x=>x.blocks.find(b=>b.id===two.id);
  assert.equal(at(lost).disposition,'REVIEW'); assert.deepEqual(listed(lost),['有关事项的通知']);
  assert.equal(at(change(lost,[{id:head.id,disposition:'FIELD'}])).gone,'joined');
});
test('keeping a line as it is, is only offered when it carries nothing of the sample',()=>{
  const q=read(para(odd),title,blank,to,body,body,closing),at=q.blocks.find(b=>b.text===odd),keep=text=>unsaid({...q,blocks:q.blocks.map(b=>b===at?{...b,text}:b)}).lines[0].keep;
  assert.equal(keep(odd),true);
  for(const t of ['联系人：王小明','2026年11月8日','联系电话 0571-12345678']) assert.equal(keep(t),undefined,t);
  // 一行再长也只写前面一截，行数再多也只列二百行，总数照实说。
  const many={...q,blocks:[...Array.from({length:210},(_,i)=>({...at,id:'x'+i,text:i?'示例杂项'+i:'例'.repeat(150)})),...q.blocks]},{total,lines}=unsaid(many);
  assert.deepEqual([total,lines.length,lines[0].text.length,lines[1].text],[211,200,121,'示例杂项1']);
  // 签批栏里清掉的，列出来，但是改不了。
  const signed=read(title,blank,table([['审批意见','示例旧意见']])),row=unsaid(signed).lines.find(x=>x.text==='示例旧意见');
  assert.equal(row.locked,true); assert.equal(row.keep,undefined);
});
