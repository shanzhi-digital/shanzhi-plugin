// 正文分了部分、章、节、条，或者「1.」下面分「1.1」的，各占第几级标题。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {ordinal} from './lib/levels.js';
const para=(t,align='left',indent=640,num='')=>'<w:p><w:pPr>'+num+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const blank='<w:p/>', title=para('示例工作管理办法','center',0), closing=blank+para('示例市教育局','right',0)+para('2026年11月8日','right',0), rest='为进一步规范示例工作，提高办理质量，各单位应当结合实际认真抓好落实。';
const read=(rows,files={},links='')=>parseDocx(fixture([title,blank,...rows.map(r=>r.startsWith('<')?r:para(r,/^第\S+章/.test(r)?'center':'left')),closing].join(''),files,links));
const levels=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.role);
test('chapters, sections and articles take the heading levels in that order',()=>{
  const chapter=t=>['第一章　总则','第一条　'+rest,'（一）'+rest,'1. '+rest,'第二条　'+rest,'第二章　附则','第三条　本办法自印发之日起施行。'].map(x=>x.replace('　',t));
  for(const gap of ['　','','  ']) assert.deepEqual(levels(read(chapter(gap))),['h1','h2','body','body','h2','h1','h2'],JSON.stringify(gap));
  // 只分条的，条占第一级；三种都有的，各占一级。编号中间空开的、写成数字的也认。
  assert.deepEqual(levels(read(['第 一 条 '+rest,'一、'+rest,'第 二 条 '+rest])),['h1','body','h1']);
  assert.deepEqual(levels(read(['第1章 总则','第1节 目的','第1条 '+rest,'第2条 '+rest,'第2节 范围','第3条 '+rest,'第2章 附则','第4条 '+rest])),['h1','h2','h3','h3','h2','h3','h1','h3']);
  assert.deepEqual(levels(read(['第一编 总论','第一章 概述',rest,'第二章 分类','第二编 分论'])),['h1','h2','body','h2','h1']);
  // 分章不分条的，章下面有哪几种就接着往下排，排不下的算正文。
  assert.deepEqual(levels(read(['第一章 总体要求',rest,'（一）指导思想','1.'+rest,'第二章 主要任务',rest])),['h1','body','h2','h3','h1','body']);
  assert.deepEqual(levels(read(['第一部分 基本情况','一、机构设置','（一）主要职责','1.'+rest,'第二部分 收支情况','一、收入情况'])),['h1','h2','h3','body','h1','h2']);
});
test('an article mentioned in a sentence is not numbering',()=>{
  for(const lines of [['第五条规定的情形，由示例单位负责处理。','第六条规定的情形，由示例单位报请批准。'],['第三条第二款的内容不再执行。','第四条第一项的内容照旧执行。'],['第一条明确了制定办法的目的。','第二条明确了适用的范围。'],['第七条和第八条是关于经费的要求。','第八条、第九条是关于人员的要求。']])
    assert.deepEqual(levels(read([rest,...lines,rest])),['body','body','body','body'],lines[0]);
  // 只写着一处、几处编号接不上的，是引用别的文件。
  assert.deepEqual(levels(read([rest,'第九条 '+rest,'第二十八条 '+rest])),['body','body','body']);
  assert.deepEqual(levels(read([rest,'第一章 总则',rest])),['body','body','body']);
  // 解读里逐章介绍的，章在「一、」下面，不是这一篇的标题。
  assert.deepEqual(levels(read(['一、起草背景',rest,'二、主要内容','第一章 总则，明确了目的。','第二章 职责，明确了分工。','三、有关说明'])),['h1','body','h1','body','body','h1']);
  assert.deepEqual(levels(read([para('前言','center',0,'<w:outlineLvl w:val="0"/>'),rest,'第一章 总体要求',rest,'第二章 主要任务',rest])),['h1','body','h1','body','h1','body']);
  assert.deepEqual(levels(read([rest,'第一部分是基本情况。','第二部分是主要任务。'])),['body','body','body']);
  // 数字打头的日期、天数不是编号。
  assert.deepEqual(levels(read(['第一章 工作安排','3.12植树节当天开展示例活动。','10 个工作日内完成办理，逾期不再受理。','第二章 其他事项'])),['h1','body','body','h1']);
  // 编号后面紧跟着的字碰巧一样，仍是编号。
  assert.deepEqual(levels(read(['第一条 中心负责示例工作。','第二条项目单位负责示例工作。','第三条 第三方机构参与示例工作。'])),['h1','h1','h1']);
});
test('chapters numbered by Word take the same levels',()=>{
  const lvl=(i,t)=>'<w:lvl w:ilvl="'+i+'"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="'+t+'"/></w:lvl>', num=i=>'<w:numPr><w:ilvl w:val="'+i+'"/><w:numId w:val="1"/></w:numPr>';
  const files={'word/numbering.xml':'<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0">'+lvl(0,'第%1章 ')+lvl(1,'第%2条')+'</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'}, link='<Relationship Id="nu" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>';
  const q=read([para('总则','center',0,num(0)),para(rest,'left',0,num(1)),para('（一）'+rest),para(rest,'left',0,num(1)),para('附则','center',0,num(0)),'第三条 '+rest],files,link);
  assert.deepEqual(levels(q),['h1','h2','body','h2','h1','h2']);
});
test('（一） and 1. numbered by Word take the same level as typed ones',()=>{
  const list=(id,t)=>'<w:abstractNum w:abstractNumId="'+id+'"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="'+(/1/.test(t)?'decimal':'chineseCounting')+'"/><w:lvlText w:val="'+t.replace(/[一1]/,'%1')+'"/></w:lvl></w:abstractNum>', num=i=>'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="'+i+'"/></w:numPr>';
  const files={'word/numbering.xml':'<w:numbering '+ns+'>'+['一、','（一）','1.','●'].map((t,i)=>list(i,t)).join('')+[0,1,2,3].map(i=>'<w:num w:numId="'+(i+1)+'"><w:abstractNumId w:val="'+i+'"/></w:num>').join('')+'</w:numbering>'}, link='<Relationship Id="nu" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>';
  const auto=(t,i)=>para(t,'left',0,num(i));
  assert.deepEqual(levels(read(['一、基本情况',auto('工作进展',2),'（二）存在问题',auto(rest,3),'2.'+rest,auto('下一步打算',1),auto('加强领导',2)],files,link)),['h1','h2','h2','h3','h3','h1','h2']);
  // 不是编号的项目符号照旧看层号。
  assert.deepEqual(levels(read(['一、基本情况',auto(rest,4),'二、其他情况'],files,link)),['h1','h1','h1']);
});
test('1.1 goes one level below 1.',()=>{
  assert.deepEqual(levels(read(['1.项目概况','1.1项目名称','1.2项目地点','2.响应要求','2.1 资格','2.1.1 '+rest,'2.1.2 '+rest,'（1）'+rest])),['h1','h2','h2','h1','h2','h3','h3','body']);
  assert.deepEqual(levels(read(['1 范围',rest,'2 要求','2.1 场地','2.2 设备'])),['h1','body','h1','h2','h2']);
  assert.deepEqual(levels(read(['一、项目情况','1.项目概况','1.1项目名称','1.2项目地点','二、其他事项'])),['h1','h2','h3','h3','h1']);
  // 上面三级已经排满的，1.1 算正文。
  assert.deepEqual(levels(read(['一、项目情况','（一）基本情况','1.项目概况','1.1项目名称','1.2项目地点'])),['h1','h2','h3','body','body']);
  // 前一半对不上的、小数、只有「一、（一）1.」的，照旧。
  assert.deepEqual(levels(read(['0.1访问方式','2、登录过程','3、重新打开','0.2浏览器','0.3显示器'])),['h3','h3','h3','h3','h3']);
  assert.deepEqual(levels(read(['1.投资情况','1.5万元用于示例工作。','2.6万元用于其他工作。'])),['h3','h3','h3']);
  assert.deepEqual(levels(read(['一、项目情况','（一）基本情况','1.'+rest,'二、其他事项'])),['h1','h2','h3','h1']);
});
test('numbers written in Chinese are read right',()=>{
  assert.deepEqual(['一','十','十二','二十','三十五','一百零三','一百一十二','12'].map(ordinal),[1,10,12,20,35,103,112,12]);
});
test('numbers that do not run on leave the whole piece undivided',()=>{
  const act=ns=>ns.map(n=>n+'　'+rest), flat=q=>levels(q).every(r=>r==='body');
  // 「第三条的……」这一行说不清是不是编号：后面的都会差一号，所以一条也不分。
  assert.ok(flat(read(act(['第一条','第二条','第三条的范围','第四条','第五条']))));
  // 章是连着的，条连不上，也不只分章。
  assert.ok(flat(read(['第一章 总则',...act(['第一条','第二条的范围','第三条']),'第二章 附则',...act(['第四条'])])));
  // 摘录别的文件里的几条，不从头数起；又从第一条数起，前面没有新的一章。
  assert.ok(flat(read(act(['第七十七条','第七十八条','第七十九条']))));
  for(const again of [['第一条','第二条'],['第一条']]) assert.ok(flat(read(act(['第一条','第二条','第三条',...again]))));
  assert.ok(flat(read(act(['第三条','第四条','第五条']))));
  // 来样给这几行设了大纲级别的，也一样。
  const outlined=t=>para(t,'center',0,'<w:outlineLvl w:val="0"/>');
  assert.ok(flat(read([outlined('第四章 示例职责'),rest,outlined('第五章 示例管理'),rest])));
  assert.ok(flat(read(act(['第一条','第二条','第八条','第九条']))));
});
test('a slip in the numbers of the sample itself does not undo the levels',()=>{
  const all=ns=>levels(read(ns.map(n=>n+'　'+rest)));
  for(const ns of [['第一条','第二条','第二条','第三条'],['第一条','第二条','第四条','第五条'],['第一条','第二条','第五条','第六条'],['第一条','第二条','第十三条','第四条'],['第一条','第二条','第三条','第四条','第二条'],['第二条','第三条','第四条']]) assert.ok(all(ns).every(r=>r==='h1'),ns.join());
  // 缺的那一条挤在上一段里，没有另起一段。
  const squeezed='<w:p><w:r><w:t>第二条　'+rest+'</w:t><w:br/><w:t>第三条　'+rest+'</w:t><w:br/><w:t>第四条　'+rest+'</w:t><w:br/><w:t>第五条　'+rest+'</w:t><w:br/><w:t>第六条　'+rest+'</w:t></w:r></w:p>';
  assert.deepEqual(levels(read(['第一条　'+rest,squeezed,'第七条　'+rest])),['h1','h1','h1']);
  // 每一章的条、每一章的节都可以从头数，也可以接着数。
  assert.deepEqual(levels(read(['第一章 总则','第一条 '+rest,'第二条 '+rest,'第二章 职责','第一条 '+rest,'第二条 '+rest])),['h1','h2','h2','h1','h2','h2']);
});
test('a list of chapters before the first chapter is a table of contents',()=>{
  const list=['第一章 总则','第二章 职责分工','第三章 附则'], text=list.flatMap(t=>[t.replace(' ','　')+'的规定',rest]);
  for(const head of [[],['目　录']]) {
    const q=read([...head,...list,...text]);
    assert.deepEqual(levels(q),['h1','body','h1','body','h1','body'],head.join());
    assert.deepEqual(q.blocks.filter(b=>b.gone==='contents').map(b=>b.text),[...head,...list]);
  }
  // 后面没有再从头写起的，就是正文。
  assert.deepEqual(levels(read([...list,rest])),['h1','h1','h1','body']);
});
test('chapters after a table count as well',()=>{
  const table='<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>'+[['指标','目标'],['产值','一百'],['增速','十']].map(r=>'<w:tr>'+r.map(t=>'<w:tc><w:tcPr/>'+para(t,'center',0)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
  const q=read(['第一章 发展目标','第一节 指导思想',rest,'第二节 基本原则',rest,table,'第二章 主要任务','第一节 重点工作',rest,'第二节 其他工作',rest]);
  assert.deepEqual(levels(q),['h1','h2','body','h2','body']);
});
test('a sentence about 第一部分 numbered by Word is not a heading',()=>{
  const files={'word/numbering.xml':'<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="第%1部分，"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'}, link='<Relationship Id="nu" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>', num='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  assert.deepEqual(levels(read(['一、起草背景',rest,'二、主要内容',para('是总体要求。'+rest,'left',0,num),para('是主要任务。'+rest,'left',0,num),'第三部分，是保障措施。'+rest],files,link)),['h1','body','h1','body','body','body']);
});
test('a sentence that introduces a part is no heading, whatever outline level the sample gave it',()=>{
  const outlined=t=>para(t,'left',640,'<w:outlineLvl w:val="0"/>');
  assert.deepEqual(levels(read(['一、起草背景',rest,'二、主要内容',outlined('第一部分为总体要求。'+rest),'第二部分为重点任务。'+rest,'第三部分为保障措施。'+rest])),['h1','body','h1','body','body','body']);
});
test('a few sentences that go through the articles of another document leave the levels of this one alone',()=>{
  const own=['一、起草背景','（一）政策依据','1.立项情况',rest,'二、主要内容','（一）逐条说明'], after=['三、工作建议',rest], plain=levels(read([...own,...after]));
  assert.deepEqual(plain,['h1','h2','h3','body','h1','h2','h1','body']);
  for(const say of ['是对实施范围的界定。','主要明确了实施范围。','原文为各单位应当认真落实。','解释了机构的职责。']) assert.deepEqual(levels(read([...own,'第一条'+say,'第二条'+say,...after])),[...plain.slice(0,6),'body','body',...plain.slice(6)],say);
  // 条贯穿几个「一、」的，附在后面自成一份的，照旧按条分。
  assert.deepEqual(levels(read(['一、总体约定','第一条　'+rest,'第二条　'+rest,'二、双方职责','第三条　'+rest,'三、其他事项','第四条　'+rest])),['body','h1','h1','body','h1','body','h1']);
  assert.deepEqual(levels(read(['一、工作要求',rest,'二、有关附件',rest,'第一条　'+rest,'第二条　'+rest])).slice(-2),['h1','h1']);
});
