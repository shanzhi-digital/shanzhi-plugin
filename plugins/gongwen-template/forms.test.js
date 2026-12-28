// 表格里同名的几栏各填各的，字段名要让人分得清是谁的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {change} from './lib/edit.js';
import {pick} from './lib/review.js';
import {all,parseXml,textOf} from './lib/xml.js';
import {readZip} from './lib/zip.js';
const p=t=>'<w:p><w:r><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>', heading=t=>'<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="44"/></w:rPr><w:t>'+t+'</w:t></w:r></w:p>';
// 单元格写成字符串，或者 [文字,{span,merge}]。
const cell=x=>{const [t,{span,merge}={}]=[x].flat();return '<w:tc><w:tcPr>'+(span?'<w:gridSpan w:val="'+span+'"/>':'')+(merge?'<w:vMerge'+(merge==='start'?' w:val="restart"':'')+'/>':'')+'</w:tcPr>'+t.split('/').map(p).join('')+'</w:tc>';};
const table=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(cell).join('')+'</w:tr>').join('')+'</w:tbl>';
const doc=(...parts)=>parseDocx(fixture(heading('示例申请表')+parts.join(p(''))));
const fields=q=>q.blocks.filter(b=>b.disposition==='FIELD'&&b.cell).flatMap(b=>b.slots.map(s=>s.label)), keys=q=>q.blocks.filter(b=>b.disposition==='FIELD'&&b.cell).flatMap(b=>b.slots.map(s=>s.key));
const settle=q=>change(q,q.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'})));
const written=(q,value)=>{const c=compileTemplate(settle(q)),out=renderDocument({...c,fields:Object.fromEntries(c.manifest.fields.map((f,i)=>[f.key,value(f,i)])),bodyMarkdown:''});return {fields:c.manifest.fields,text:all(parseXml(readZip(out.docx).get('word/document.xml')),'w:tc').map(textOf)};};

test('people on different rows get fields of their own, named by who they are',()=>{
  const q=doc(table(['项目负责人：','','联系电话：',''],['单位联系人：','','联系电话：','']));
  assert.deepEqual(fields(q),['联系电话（项目负责人）','联系电话（单位联系人）']);
  // 填进去的是各自的内容。
  const out=written(q,(f,i)=>'0000000'+i);
  assert.deepEqual([out.text[3],out.text[7]],['00000000','00000001']);
});
test('a section heading above the rows names the person',()=>{
  const q=doc(table([['校方课程负责人',{span:4}]],['姓名','','职务',''],[['企业方课程负责人（选填）',{span:4}]],['姓名','','职务','']));
  assert.deepEqual(fields(q),['姓名（校方课程负责人）','职务（校方课程负责人）','姓名（企业方课程负责人）','职务（企业方课程负责人）']);
  // 写着「选填」的可以留空。
  assert.deepEqual(q.blocks.filter(b=>b.slots.length&&b.cell).map(b=>b.slots[0].required),[true,true,false,false]);
  const merged=doc(table([['参会交流人',{merge:'start'}],'姓名：'],[['',{merge:'on'}],'联系电话：'],[['班主任',{merge:'start'}],'姓名：'],[['',{merge:'on'}],'联系电话：']));
  assert.deepEqual(fields(merged),['姓名（参会交流人）','联系电话（参会交流人）','姓名（班主任）','联系电话（班主任）']);
});
test('rows with nothing to tell them apart are numbered, only the first must be filled',()=>{
  const q=doc(table(['姓名','','职务',''],['姓名','','职务',''],['姓名','','职务','']));
  assert.deepEqual(fields(q),['姓名（第 1 行）','职务（第 1 行）','姓名（第 2 行）','职务（第 2 行）','姓名（第 3 行）','职务（第 3 行）']);
  assert.deepEqual(q.blocks.filter(b=>b.slots.length&&b.cell).map(b=>b.slots[0].required),[true,true,false,false,false,false]);
  assert.deepEqual(fields(doc(table(['姓名','']),table(['姓名','']))),['姓名（表 1 第 1 行）','姓名（表 2 第 1 行）']);
  assert.deepEqual(fields(doc(table(['姓名','','姓名','']))),['姓名（第 1 行第 1 处）','姓名（第 1 行第 2 处）']);
  assert.equal(new Set(keys(q)).size,6);
});
test('a column named after a person is not described by itself',()=>{
  assert.deepEqual(fields(doc(table(['申请人','','日期',''],['申请人','','部门','']))).filter(f=>/^申请人/.test(f)),['申请人（第 1 行）','申请人（第 2 行）']);
  // 几百行的名单也很快。算处理器时间，机器忙的时候不误报。
  const t=process.cpuUsage(), big=doc(table(...Array.from({length:800},()=>['姓名','','电话','']))); assert.equal(fields(big).length+big.blocks.filter(b=>b.spare).length,1600); const {user,system}=process.cpuUsage(t); assert.ok((user+system)/1000<4000);
});
test('names and units in the sample never end up in a field name',()=>{
  const q=doc(table([['王小明同志基本情况',{span:4}]],['姓名','','职务',''],[['示例县教育局联系人',{span:4}]],['姓名','','职务',''],['李示例联系人','','姓名','']));
  assert.ok(fields(q).length>=4); for(const f of fields(q)) assert.doesNotMatch(f,/王小明|示例县|李示例/,f);
  assert.ok(compileTemplate(settle(q)));
});
test('what belongs to the whole document stays one field',()=>{
  // 几张表都写着同一个项目，或者原文本来就一样。
  assert.deepEqual(fields(doc(table(['项目名称','']),table(['项目名称','']))),['项目名称','项目名称']);
  assert.deepEqual(fields(doc(table(['单位','示例市教育局','姓名','王小明']),table(['单位','示例市教育局','姓名','李小红']))),['单位','姓名（表 1 第 1 行）','单位','姓名（表 2 第 1 行）']);
  // 占位的「XXX」一样，不说明是同一个人。
  assert.equal(new Set(keys(doc(table(['姓名','XXX'],['姓名','XXX'])))).size,2);
  // 来样里自己写了同名标记的，照来样的意思。
  assert.equal(new Set(keys(doc(table(['姓名','{{姓名}}'],['姓名','{{姓名}}'])))).size,1);
  // 只有一处的不加说明。
  assert.deepEqual(fields(doc(table(['联系人','','联系电话','']))),['联系电话']);
});
test('dates in the approval columns are not the date of the document',()=>{
  const q=doc(table(['申请人','','日期',''],['负责人','','日期','']));
  const own=q.blocks.filter(b=>b.cell).flatMap(b=>b.slots.filter(s=>/日期/.test(s.label)));
  assert.deepEqual(own.map(s=>s.label),['日期（申请人）','日期（负责人）']);
  assert.ok(own.every(s=>s.policy==='user_only')); assert.equal(own[0].key,'date');
});
test('settings follow each field through later edits',()=>{
  let q=doc(table(['姓名','','职务',''],['姓名','','职务','']));
  const [first,second]=q.blocks.filter(b=>b.cell&&b.slots.some(s=>s.label.startsWith('姓名')));
  q=change(q,[{id:second.id,disposition:'FIELD',label:'副组长姓名',required:true}]);
  const now=id=>q.blocks.find(b=>b.id===id).slots[0];
  assert.deepEqual([now(first.id).label,now(second.id).label,now(second.id).required],['姓名（第 1 行）','副组长姓名',true]);
  // 清除一处以后，剩下的一处不再编号，改过的名称还在。
  q=change(q,[{id:first.id,disposition:'REMOVE'}]);
  assert.equal(now(second.id).label,'副组长姓名');
  q=change(q,[{id:q.blocks.filter(b=>b.cell&&b.slots.some(s=>s.label.startsWith('职务')))[0].id,disposition:'REMOVE'}]);
  assert.deepEqual(fields(q),['副组长姓名','职务']);
});
test('a row of column heads is kept as it is, not filled in',()=>{
  for(const heads of [['姓名','单位','职务','职称','学历'],['序号','商品名称','单位','指导价','备注'],['姓名','关系','年龄','工作单位及职务','联系电话'],['起止时间','工作单位','职务','工作内容'],['姓名','单位'],['家庭成员','称谓','姓名','年龄','政治面貌','工作单位'],['姓名','单位','职务/职称','签名']]){
    const q=doc(table(heads,heads.map(()=>'')));
    assert.deepEqual(fields(q),[],heads.join());
    // 通用的栏目名直接留下，不用逐格去定。
    assert.ok(q.blocks.filter(b=>['姓名','单位','工作单位','职务','年龄','备注'].includes(b.text)).every(b=>b.disposition==='KEEP'),heads.join());
  }
  // 签批栏里写着的意见照旧清空，不会因为旁边是栏目名就留下。
  assert.ok(!doc(table(['单位','部门','审核意见','同意，王小明'])).blocks.some(b=>/王小明/.test(b.text)&&b.disposition!=='REMOVE'));
  // 填好的一行不是表头。
  assert.deepEqual(fields(doc(table(['姓名','王小明','单位','示例市教育局']))),['姓名','单位']);
  assert.deepEqual(fields(doc(table(['姓名','填写姓名','单位','填写单位']))),['姓名','单位']);
});
test('beyond twelve fields the spare blank rows stay blank and the card says so',()=>{
  const rows=(n,t='')=>table(...Array.from({length:n},()=>['姓名',t])), q=doc(rows(14)), c=compileTemplate(settle(q));
  // 前面几栏照常填，最后几行空着留给人手写，并且说清楚。
  assert.equal(c.manifest.fields.length,12); assert.match(q.warnings.join(),/超过 12 处.*2 处.*手工填写/);
  assert.deepEqual(fields(q).slice(0,2),['姓名（第 1 行）','姓名（第 2 行）']); assert.equal(fields(q).length,12);
  // 改过别处以后名称不变。
  assert.deepEqual(fields(settle(q)),fields(q));
  // 原来写着内容的清掉，不会留在模板里。
  const full=compileTemplate(settle(doc(rows(14,'示例旧内容')))), again=doc(table(...Array.from({length:14},(_,i)=>['姓名','示例旧内容'+'甲乙丙丁戊己庚辛壬癸子丑寅卯'[i]])));
  assert.ok(full.manifest.fields.length<=12); assert.doesNotMatch(all(parseXml(readZip(compileTemplate(settle(again)).cleanDocx).get('word/document.xml')),'w:tc').map(textOf).join(),/旧内容/);
  // 名称都不一样的不能擅自留空，照旧说清楚有几项。
  const must=doc(table(...['姓名','部门','单位','事项','事由','电话','金额','地址','编号','备注','内容','职务','性别','年龄'].map(t=>[t,''])));
  assert.deepEqual(must.warnings,[]); assert.throws(()=>compileTemplate(settle(must)),{code:'SLOT_COUNT',message:/14 项，最多 12 项/});
  assert.deepEqual(doc(rows(12)).warnings,[]);
});
test('two signature columns side by side share one date',()=>{
  const q=doc(table(['甲方（盖章）','乙方（盖章）'],['日期：','日期：'])); assert.deepEqual([...new Set(keys(q))],['date']);
});
test('handlers signing in several places outside a table are separate too',()=>{
  const q=parseDocx(fixture(heading('示例协议')+p('为进一步规范示例工作，经双方协商一致，订立本协议，双方共同遵守，具体事项约定如下。')+p('本协议一式两份，双方各执一份，自签字之日起生效，未尽事宜另行协商。')+p('经办人：王小明')+p('经办人：李小红')));
  const got=q.blocks.flatMap(b=>b.slots).filter(s=>/经办人/.test(s.label));
  if(got.length>1) assert.deepEqual(got.map(s=>s.label),['经办人','经办人2']);
});
const cellOf=(q,text,n=0)=>q.blocks.filter(b=>b.cell&&b.text===text)[n].id, slotOf=(q,id)=>q.blocks.find(b=>b.id===id).slots[0];
const right=t=>'<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>'+t+'</w:t></w:r></w:p>', long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。';
test('fields outside the tables with the same name keep their own place',()=>{
  // 表格里的日期和其中一家落款的日期相同，和另一家的不同。
  const q=parseDocx(fixture([heading('示例合作协议'),table(['联系电话','','日期','2023年12月3日']),p(long),p(long),right('示例市教育局'),right('2023年12月3日'),right('示例市财政局'),right('2023年12月5日')].join('')));
  assert.ok(q.blocks.length);
  let m=doc(table(['姓名','王小明','职务','科员']),table(['说明事项一','王小明','说明事项二','李小红']));
  for(const t of ['王小明','李小红']) m=change(m,[{id:m.blocks.findLast(b=>b.text===t).id,disposition:'FIELD',label:'姓名'}]);
  assert.equal(m.blocks.filter(b=>['王小明','李小红'].includes(b.text)&&b.disposition==='FIELD').length,3);
});
test('a long section heading does not get in the way of saving',()=>{
  const q=doc(table([['申报单位及项目负责人基本情况',{span:4}]],['姓名','','职务',''],[['项目负责人及团队核心成员其他基本情况',{span:4}]],['姓名','','职务','']));
  assert.deepEqual(fields(q),['姓名（申报单位及项目负责人）','职务（申报单位及项目负责人）','姓名（第 4 行）','职务（第 4 行）']);
  assert.ok(compileTemplate(settle(q)));
});
test('leaving spare cells blank keeps the labels, and is only done when it helps',()=>{
  const q=doc(table(...Array.from({length:7},()=>['姓名：','联系电话：']))), texts=all(parseXml(readZip(compileTemplate(settle(q)).cleanDocx).get('word/document.xml')),'w:tc').map(textOf);
  assert.equal(texts.filter(t=>t.startsWith('姓名：')).length,7); assert.equal(texts.filter(t=>t.startsWith('联系电话：')).length,7);
  // 留空的是最后几项，留完正好 12 项。
  const n=doc(table(...Array.from({length:12},(_,i)=>['姓名','示例人'+i,'性别',i%2?'男':'女']))); assert.equal(new Set(keys(n)).size,12);
  assert.ok(compileTemplate(settle(n)));
  // 留空也降不到 12 项的，一处都不动。
  const many=doc(table(...['姓名','部门','单位','事项','事由','电话','金额','地址','编号','备注','内容','职务','性别','年龄'].map(t=>[t,''])),table(['姓名',''],['姓名','']));
  assert.equal(many.blocks.filter(b=>b.spare).length,0); assert.deepEqual(many.warnings,[]);
});
test('values that happen to be equal do not tie two people together',()=>{
  const q=doc(table(['姓名','王小明','职务','科员'],['姓名','李小红','职务','主任科员'],['姓名','赵小刚','职务','科员']));
  assert.deepEqual(fields(q).filter(f=>/职务/.test(f)),['职务（第 1 行）','职务（第 2 行）','职务（第 3 行）']);
  // 两张表写着同一个单位的共用，和第三张不同时说明有几处。
  const u=doc(table(['单位','示例市教育局']),table(['单位','示例市教育局']),table(['单位','示例市财政局']));
  assert.deepEqual(fields(u),['单位（表 1 第 1 行等 2 处）','单位（表 1 第 1 行等 2 处）','单位（表 3 第 1 行）']);
});
test('settings stay with the cell they were made for',()=>{
  // 共用一个字段的，清掉第一处以后设置还在。
  let q=doc(table(['单位','示例市教育局']),table(['单位','示例市教育局']));
  const [a,b]=[0,1].map(n=>cellOf(q,'示例市教育局',n));
  q=change(q,[{id:a,disposition:'FIELD',label:'报送单位',required:false}]); assert.equal(slotOf(q,b).label,'报送单位');
  q=change(q,[{id:a,disposition:'REMOVE'}]); assert.deepEqual([slotOf(q,b).label,slotOf(q,b).required],['报送单位',false]);
  // 两处各有各的设置，清掉一处不会串到另一处。
  let d=doc(table(['文号','','事项',''],['文号','','事项','']));
  const [x,y]=d.blocks.filter(v=>v.slots.some(s=>/文号|字号/.test(s.label))).map(v=>v.id);
  d=change(d,[{id:x,disposition:'FIELD',label:'来文字号',required:false}]); d=change(d,[{id:y,disposition:'FIELD',label:'复文字号',required:true}]);
  d=change(d,[{id:x,disposition:'REMOVE'}]); assert.deepEqual([slotOf(d,y).label,slotOf(d,y).required],['复文字号',true]);
  // 另设一个同名字段，不影响改过名的那一处。
  let m=doc(table(['姓名','王小明']),table(['说明事项','王小明'])); const own=cellOf(m,'王小明',0), other=cellOf(m,'王小明',1);
  m=change(m,[{id:own,disposition:'FIELD',label:'申请人姓名',required:false}]); m=change(m,[{id:other,disposition:'FIELD',label:'姓名'}]);
  assert.deepEqual([slotOf(m,own).label,slotOf(m,own).required,slotOf(m,other).label],['申请人姓名',false,'姓名']);
});
test('the note about spare cells follows what is really left blank',()=>{
  let q=parseDocx(fixture(heading('示例登记表')+table(...Array.from({length:14},()=>['姓名',''])))); assert.match(q.warnings.join(),/后面 2 处/);
  q=change(q,q.blocks.filter(b=>b.cell&&b.slots.length).slice(0,3).map(b=>({id:b.id,disposition:'REMOVE'})));
  const title=q.blocks.find(b=>b.text==='示例登记表').id, again={...q,...pick(q,'title',[title])};
  assert.equal(again.blocks.filter(b=>b.spare).length,0); assert.doesNotMatch(again.warnings.join(),/先留空/);
});
test('what the last person wrote never names a field',()=>{
  const q=doc(table(['姓名','王小明','职务','副主任','联系电话','0000-0000001'],['姓名','李小红','职务','主任','联系电话','0000-0000002']));
  assert.deepEqual(fields(q).filter(f=>/电话/.test(f)),['联系电话（第 1 行）','联系电话（第 2 行）']);
  for(const head of ['值班电话13800001111','证件号320102']) for(const f of fields(doc(table([[head,{span:2}]],['姓名',''],[['联系人',{span:2}]],['姓名',''])))) assert.doesNotMatch(f,/\d{3}/);
});
test('a filled row is not taken for column heads',()=>{
  for(const [row,want] of [[['部门','财务部门','事项','申请专项经费'],['部门','事项']],[['单位','示例市检测机构','部门','示例市办公室综合部门'],['单位','部门']],[['事由','赴示例县调研项目进度','地点','示例县会议地点'],['事由','地点']],[['姓名','王小明','职务','联系人'],['姓名','职务']],[['部门','财务部门','职务','负责人'],['部门','职务']]])
    assert.deepEqual(fields(doc(table(row))),want,row.join());
});
test('two kinds of information kept under one name are told apart by their own labels',()=>{
  assert.deepEqual(fields(doc(table(['密级','','保密期限','']))),['密级和保密期限（密级）','密级和保密期限（保密期限）']);
});
test('fields with names of their own are never left blank to make room',()=>{
  const q=doc(table(...[['标题',''],['文号',''],['密级','秘密'],['缓急',''],['份号',''],['拟稿人',''],['部门',''],['事由',''],['内容',''],['联系电话',''],['地址',''],['备注',''],['金额',''],['主送',''],['抄送','']]));
  assert.equal(q.blocks.filter(b=>b.spare).length,0); assert.deepEqual(q.warnings,[]);
  assert.throws(()=>compileTemplate(settle(q)),{code:'SLOT_COUNT'});
});
test('settings made for one place never move to another',()=>{
  // 另设的同名字段改过名又清掉，原来那一格不受影响。
  let q=doc(table(['姓名','王小明']),table(['说明事项','李小红'])); const a=cellOf(q,'王小明'), b=cellOf(q,'李小红');
  q=change(q,[{id:b,disposition:'FIELD',label:'姓名'}]); q=change(q,[{id:b,disposition:'FIELD',label:'副组长姓名',required:false}]); q=change(q,[{id:b,disposition:'REMOVE'}]);
  assert.deepEqual([slotOf(q,a).label,slotOf(q,a).required],['姓名',true]);
  // 一起改名的几处，清掉另设的那一处以后名称还在。
  let s=doc(table(['姓名','王小明']),table(['说明事项','王小明'])); const [x,y]=[0,1].map(n=>cellOf(s,'王小明',n));
  s=change(s,[{id:y,disposition:'FIELD',label:'姓名'}]); s=change(s,[{id:x,disposition:'FIELD',label:'申请人姓名',required:false}]);
  assert.equal(slotOf(s,y).label,'申请人姓名'); s=change(s,[{id:y,disposition:'REMOVE'}]); assert.deepEqual([slotOf(s,x).label,slotOf(s,x).required],['申请人姓名',false]);
  // 界面把几处修改一起提交时也一样。
  let m=doc(table(['姓名','王小明']),table(['说明事项','王小明'])); const [u,v]=[0,1].map(n=>cellOf(m,'王小明',n));
  m=change(m,[{id:u,disposition:'FIELD',label:'申请人姓名',required:false},{id:v,disposition:'FIELD',label:'姓名'}]);
  assert.deepEqual([slotOf(m,u).label,slotOf(m,v).label],['申请人姓名','姓名']);
});
test('a page header with the same column does not take over the settings of the table',()=>{
  const head='<w:hdr '+ns+'>'+table(['编号',''])+p('')+'</w:hdr>', rel='<Relationship Id="hd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>';
  const open=(...rows)=>parseDocx(fixture(heading('示例申请表')+table(...rows),{'word/header1.xml':head},rel)), own=q=>q.blocks.filter(b=>b.part==='word/document.xml'&&b.cell&&b.slots.length);
  // 正文只有一处时和页眉是同一个编号，一起改。
  let one=open(['编号','','姓名','']); one=change(one,[{id:own(one)[0].id,disposition:'FIELD',label:'申请编号',required:false}]);
  assert.deepEqual(one.blocks.flatMap(b=>b.slots).filter(s=>/编号/.test(s.label)).map(s=>[s.label,s.required]),[['申请编号',false],['申请编号',false]]);
  let two=open(['编号',''],['编号','']); const [first,second]=own(two).map(b=>b.id);
  two=change(two,[{id:second,disposition:'FIELD',label:'子编号'}]); two=change(two,[{id:first,disposition:'REMOVE'}]);
  const left=two.blocks.filter(b=>b.disposition==='FIELD').flatMap(b=>b.slots).filter(s=>/编号/.test(s.label));
  assert.deepEqual(left.map(s=>s.label).sort(),['子编号','编号'].sort()); assert.equal(new Set(left.map(s=>s.key)).size,2);
});
test('a spare cell turned back into a field keeps its label and its name',()=>{
  let q=doc(table(...Array.from({length:7},()=>['姓名：','联系电话：']))); const spare=q.blocks.find(b=>b.spare&&b.text.startsWith('姓名')).id;
  q=change(q,[{id:q.blocks.find(b=>b.cell&&b.slots.length).id,disposition:'REMOVE'},{id:spare,disposition:'FIELD'}]);
  assert.equal(slotOf(q,spare).label,'姓名（第 7 行）');
  assert.match(all(parseXml(readZip(compileTemplate(settle(q)).cleanDocx).get('word/document.xml')),'w:tc').map(textOf)[12],/^姓名：./);
});
test('column heads that are not in the word list are still heads when a neighbour gives them away',()=>{
  for(const heads of [['姓名','身份证号','单位','联系电话'],['单位','参会人员','职务','联系电话'],['部门','参会人','职务','手机'],['姓名','是否党员','单位','职务']]) assert.deepEqual(fields(doc(table(heads,heads.map(()=>'')))),[],heads.join());
});
test('a post or title filled in last time never names a field, wherever it is written',()=>{
  for(const row of [(n,t)=>['姓名',n,'职级',t,'联系电话','0000-000000'+t.length],(n,t)=>['姓名',n,'职务/职称',t,'联系电话','0000-000000'+t.length],(n,t)=>['姓名',n+'/'+t,'联系电话','0000-000000'+t.length]])
    for(const f of fields(doc(table(row('王小明','班主任'),row('李小红','班长'))))) assert.doesNotMatch(f,/班主任|班长/,f);
});
test('only rows that nothing but a number tells apart are left blank',()=>{
  const secret=doc(table(['密级','秘密','保密期限','10年'],...['标题','文号','拟稿人','部门','事由','内容','联系电话','地址','备注','金额','主送','抄送'].map(t=>[t,''])));
  assert.equal(secret.blocks.filter(b=>b.spare).length,0); assert.throws(()=>compileTemplate(settle(secret)),{code:'SLOT_COUNT'});
});
test('the default name the card sends for a spare cell does not replace its own name',()=>{
  let q=doc(table(...Array.from({length:14},()=>['姓名','']))); const at=q.blocks.findIndex(b=>b.spare), id=q.blocks[at].id;
  q=change(q,[{id,disposition:'FIELD',label:'字段'+(at+1),slots:[{key:'x',label:'字段'+(at+1),required:true}],required:true}]);
  assert.deepEqual([slotOf(q,id).label,slotOf(q,id).required],['姓名（第 13 行）',false]);
  q=change(q,[{id,disposition:'FIELD',label:'候补姓名'}]); assert.equal(slotOf(q,id).label,'候补姓名');
});
test('posts of any wording are values, and class rosters are heads',()=>{
  for(const [label,a,b] of [['现任职务','副主任','主任'],['行政职务','副主任','主任'],['岗位','负责人','联系人']])
    for(const f of fields(doc(table(['姓名','王小明',label,a,'联系电话','0000-0000001'],['姓名','李小红',label,b,'联系电话','0000-0000002'])))) assert.doesNotMatch(f,/主任|负责人|联系人/,f);
  for(const heads of [['姓名','任教学科','单位','联系电话'],['姓名','任教年级','单位','联系电话'],['单位','余额','时间','备注'],['姓名','近3年业绩','单位','职务']]) assert.deepEqual(fields(doc(table(heads,heads.map(()=>'')))),[],heads.join());
});

