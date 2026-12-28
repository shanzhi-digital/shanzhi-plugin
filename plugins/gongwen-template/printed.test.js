// 版记里印发机关和日期那一行按页面上的样子认，不只看有没有「印发」两个字。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument,schema} from './lib/ooxml-renderer.js';
import {pick} from './lib/review.js';
import {printRows} from './lib/outline.js';
const para=(t,align='left',size=16,indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', wide='　　　　　　　　　　　　';
const blank=n=>'<w:p/>'.repeat(n), body=para(long,'left',16,640), rule='<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8"/></w:pBdr></w:pPr></w:p>';
const head=para('关于开展示例工作的通知','center',22)+blank(1)+para('各示例单位：')+body+body, closing=blank(1)+para('示例市教育局','right')+para('2026年11月8日','right');
const keys=(q,t)=>q.blocks.find(b=>b.text===t).slots.map(s=>s.key).join('/'), read=(...rows)=>parseDocx(fixture(rows.join('')));
const unit='示例市教育局办公室', day='2026年11月9日';
test('the row that names who printed it and when is found by its place and look',()=>{
  // 字小、隔着空行、挨着线，凑够两样；末尾的字写错、写成别的都一样。
  for(const [name,row,...before] of [
    ['字小，在成文日期后面',para(unit+wide+day,'left',14)],
    ['一样大，推到了页底',para(unit+wide+day),blank(20)],
    ['一样大，上面画着线',para(unit+wide+day),rule],
    ['只写了「印」',para(unit+wide+day+'印','left',14)],
    ['多打了一个字',para(unit+wide+day+'印发发','left',14)],
    ['写成「印制」，没有别的依据',para(unit+wide+day+'印制')],
    ['字中间有空格',para(unit+wide+day+'  印 发')],
    ['空格很多，超过六十个字',para(unit+' '.repeat(60)+day+'印发')]
  ]){
    const q=read(head,closing,...before,row), t=q.blocks.at(-1).text;
    assert.equal(keys(q,t),'print_info',name);
    assert.equal(keys(q,'示例市教育局'),'signer',name);
    assert.equal(keys(q,'2026年11月8日'),'date',name);
  }
});
test('a print row in front of an attached file ends the letter, not the file',()=>{
  const file=para('示例工作方案','center',22)+body+para('一、工作目标')+body, q=read(head.replace('关于开展示例工作的通知','关于印发《示例工作方案》的通知'),closing,blank(2),para(unit+wide+day,'left',14),'<w:p><w:r><w:br w:type="page"/></w:r></w:p>',file);
  assert.equal(keys(q,unit+wide+day),'print_info');
  assert.equal(q.blocks.find(b=>b.text==='示例工作方案').role,'appendix');
});
test('a closing written on one line and a title that ends with 印发 are not print rows',()=>{
  // 单位和日期写在一行的落款：前面没有成文日期，字和正文一样大。
  for(const gap of [1,2]){
    const q=read(head,blank(gap),para('示例市教育局'+wide+'2026年11月8日'));
    assert.equal(keys(q,'示例市教育局'+wide+'2026年11月8日'),'signer/date');
  }
  // 小字的说明里也会以日期收尾，单位和日期之间没有隔开。
  assert.equal(keys(read(head,closing,para('以上数据统计截至2026年11月9日','left',12)),'以上数据统计截至2026年11月9日')==='print_info',false);
  // 用户说这一行就是落款的，听用户的。
  const q=read(head,closing,blank(20),para(unit+wide+day,'left',14)), own=pick(q,'signer',[q.blocks.at(-1).id]);
  assert.equal(own.blocks.at(-1).slots[0].key,'signer');
  // 标题分两行写，头一行以「印发」收尾；简报刊头的一行也是单位和日期。
  const titled=read(para('示例市委办公室 示例市政府办公室印发','center',22),para('《关于推动示例工作的意见》','center',22),blank(1),body,body);
  assert.equal(keys(titled,'示例市委办公室 示例市政府办公室印发'),'title');
  const line=(text,more={})=>({id:text,text,align:'left',size:16,indent:0,gap:0,rule:false,newPage:false,cell:false,...more}), many=Array.from({length:4},(_,i)=>line(long+i+'。'));
  assert.deepEqual(printRows([line('示例简报'),line(unit+wide+day,{size:14,rule:true}),line('标题'),...many]),[]);
  assert.deepEqual(printRows([...many,line('示例市教育局关于印发',{gap:3}),line('《示例办法》的通知'),...many]),[]);
  assert.deepEqual(printRows([]),[]);
});
test('rows above it that say who gets a copy belong to it, however they are worded',()=>{
  const q=read(head,closing,blank(20),para('分送：示例县人民政府，市政府各部门，','left',14),para('　　　市委各部门，示例军分区。','left',14),para(unit+wide+day+'印发','left',14));
  const row=q.blocks.find(b=>b.text.startsWith('分送'));
  assert.deepEqual([row.role,row.slots[0].label,row.text.slice(0,row.slots[0].start)],['cc','分送','分送：']);
  assert.equal(q.blocks.find(b=>b.text.includes('市委各部门')).disposition,'REMOVE');
  assert.equal(keys(q,'2026年11月8日'),'date');
  // 栏目名留在母版里，能保存，填好以后还在。
  const c=compileTemplate(q), out=parseDocx(renderDocument({...c,fields:Object.fromEntries(schema(c.manifest).map(s=>[s.key,s.key==='date'?'2027年1月15日':'新单位'])),bodyMarkdown:long}).docx);
  assert.ok(out.blocks.some(b=>b.text==='分送：新单位，'||b.text==='分送：新单位'));
});
test('the same row inside a table keeps its place, and a cover of an attached form is not a closing',()=>{
  const cell=t=>'<w:tbl><w:tr><w:tc>'+para('抄送：示例机关。','left',14)+para(t,'left',14)+'</w:tc></w:tr></w:tbl>';
  for(const tail of ['印发','印制','  印 发']){
    const t=unit+wide+day+tail;
    assert.equal(keys(read(head,closing,blank(3),cell(t)),t),'print_info',tail);
  }
  // 后面附着一份空白的会议记录，封面上的单位和名称居中、比正文大。真正的落款居中排、和正文一样大的照认。
  const cover=read(head,blank(2),para('示例大学附属医院','center',26),para('会议记录','center',26),blank(1),para('时间：'));
  assert.notEqual(keys(cover,'示例大学附属医院'),'signer');
  const middle=read(head,blank(1),para('示例市教育局','center'),para('2026年11月8日','center'));
  assert.equal(keys(middle,'示例市教育局'),'signer');
});
const cells=rows=>'<w:tbl>'+rows.map(row=>'<w:tr>'+row.map(c=>'<w:tc>'+[c].flat().map(x=>para(x,'left',14)).join('')+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
test('a print row laid out in a table is found the same way, by its place and look',()=>{
  const of=(q,t)=>{const b=q.blocks.find(b=>b.text===t);return b.slots.map(s=>s.key).join('/')||b.disposition+' '+b.role;};
  const named='示例市教育局办公室印发', wait='示例市教育局办公室【待补：印发日期】印发', due=day+'印发';
  assert.equal(of(read(head,closing,cells([[unit+wide+due]])),unit+wide+due),'print_info');
  assert.equal(of(read(head,closing,cells([[named]])),named),'print_info');
  assert.equal(of(read(head,closing,cells([[wait]])),wait),'print_info');
  // 机关和日期各写一格的，合成一项填；同一格里分两段写的也一样。
  for(const table of [cells([['抄送：示例市财政局。'],[unit,due]]),cells([['抄送：示例市财政局。'],[[unit,due]]]),cells([[unit,due,'印发']])]){
    const q=read(head,closing,table);
    assert.equal(of(q,due),'print_info');
    assert.equal(of(q,unit),'REMOVE banji');
  }
  // 版记后面还有附件的，照样认。
  assert.equal(of(read(head,closing,cells([[unit,due]]),para('附件'),para('示例表','center',22),body,body,body,body),due),'print_info');
});
test('rows that only mention 印发 are not the print row',()=>{
  const at=(q,t)=>{const b=q.blocks.find(b=>b.text===t);return b.role;}, list=[['1','示例市人民政府办公室关于印发示例办法的通知','示政办〔2016〕28号'],['2','示例规划','2017年9月7日印发'],['3','示例方案','2018年3月2日印发']];
  // 旧文件清单不是版记，和别的旧表格一样处理。
  for(const [name,q] of [['正文后面',read(head,cells(list),closing)],['落款后面',read(head,closing,cells(list))]]) for(const row of list) for(const t of row) assert.notEqual(at(q,t),'banji',name+t);
  // 一张表排在正文前面的，只有一行也不是。
  const early=read(cells([['示例市教育局办公室','2016年4月1日印发']]),head,closing);
  assert.ok(early.blocks.filter(b=>b.cell).every(b=>b.role!=='banji'&&!b.slots.some(s=>s.key==='print_info')));
  const state=read(head,closing,cells([['示例措施','示例市商务局','示例方案已印发']]));
  assert.ok(state.blocks.every(b=>b.role!=='banji'&&!b.slots.some(s=>s.key==='print_info')));
  // 文件最前面的检索表里写着文件名称，栏目名和内容都不清掉。
  const index=read(cells([['公文名称：','示例部关于印发《示例办法》的通知'],['索 引 号：','000013338']]),head,closing);
  assert.ok(index.blocks.filter(b=>b.cell).every(b=>b.role!=='banji'));
});
