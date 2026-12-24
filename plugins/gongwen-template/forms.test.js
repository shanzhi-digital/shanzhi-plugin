// 表格里同名的几栏各填各的，字段名要让人分得清是谁的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {change} from './lib/edit.js';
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
  // 几百行的名单也很快。
  const t=performance.now(), big=doc(table(...Array.from({length:800},()=>['姓名','','电话','']))); assert.equal(fields(big).length+big.blocks.filter(b=>b.spare).length,1600); assert.ok(performance.now()-t<4000);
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
