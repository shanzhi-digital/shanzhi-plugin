// 栏目名留不留只看它是不是栏目名，和这一行归到哪一类没有关系；只有整块旧附件、封面、正文里的句子和用户亲手清除的不留。
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpu,fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {change} from './lib/edit.js';
import {pick} from './lib/review.js';
import {columnsIn,columnTitle,namesByLayout,namesByLook,onlyLabels,pastePlace,readsAsTitle,sealed,titlesOnly} from './lib/columns.js';
import {lostNames,recheck,titleRow} from './lib/structure.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument,schema} from './lib/ooxml-renderer.js';
import {readZip,writeZip} from './lib/zip.js';
const para=(t,align='left',indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const blank='<w:p/>', long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', body=t=>para(t,'left',640);
const top=[para('关于开展示例工作的通知','center'),blank,para('各示例单位：'),body(long),body(long)], sign=[blank,para('示例市教育局','right'),para('2026年11月8日','right')];
const parse=(...rows)=>parseDocx(fixture([...top,...sign,...rows].join('')));
const at=(q,t)=>q.blocks.find(b=>(b.original??b.text)===t), apply=(q,r)=>{assert.ok(r&&!r.failed);const {changes,...rest}=r;return changes?change(q,changes):{...q,...rest}};
const settle=q=>{const wait=q.blocks.filter(b=>b.disposition==='REVIEW').map(b=>({id:b.id,disposition:'REMOVE'}));return wait.length?change(q,wait):q};
const master=q=>{const c=compileTemplate(settle(q));return {...c,text:readZip(c.cleanDocx).get('word/document.xml').toString().replace(/<\/w:p>/g,'\n').replace(/<[^>]+>|⟦[^⟧]*⟧/g,'')}};
// 没归到哪一类的长句子，前后几段会一起等用户决定。
const say=x=>x+'次活动由各示例单位自行组织实施，活动期间请注意安全，如遇特殊情况请及时与主办单位联系，妥善处理后续事项。';
const cut=(t,own)=>columnsIn(t,own)?.map(x=>[x.label,t.slice(x.start,x.end)])??null;
test('the same line keeps its names whatever it is taken for',()=>{
  const t='联系人：李四　　联系电话：0000-1234567', q=parse(body(t)), id=at(q,t).id;
  for(const item of ['signer','date','doc_no']){
    const {text}=master(apply(q,pick(q,item,[id])));
    for(const x of ['联系人：','联系电话：']) assert.ok(text.includes(x),item+x);
    assert.doesNotMatch(text,/李四|1234567/,item);
  }
  // 用户直接把待定的一行设成字段，也只换后面的内容。
  const wait='联系人：在活动现场等候李四', w=parse(blank,body(say('本')),body(wait),body(say('再')));
  assert.equal(at(w,wait).disposition,'REVIEW');
  for(const label of ['附注',undefined]){
    const {text}=master(change(w,[{id:at(w,wait).id,disposition:'FIELD',label}]));
    assert.ok(text.includes('联系人：'));
    assert.doesNotMatch(text,/李四/);
  }
});
test('several lines made remarks by hand keep a name and a place each',()=>{
  const rows=['承诺单位（盖章）：','报考人员联系电话：','联系方式：0000-1234567'], q=parse(body('此件公开发布。'),...rows.map(body));
  const made=rows.reduce((q,t)=>change(q,[{id:at(q,t).id,disposition:'FIELD',label:'附注',policy:'user_only',required:false}]),q), c=master(made);
  for(const t of ['承诺单位（盖章）：','报考人员联系电话：','联系方式：']) assert.ok(c.text.includes(t),t);
  assert.doesNotMatch(c.text,/1234567/);
  assert.deepEqual(c.dropped,[]);
  assert.equal(new Set(rows.map(t=>at(made,t).slots[0].key)).size,3);
  // 盖章的那一行，名称认不出来的，「（公章）」也还在。
  const seal='系部（公章）', p=parseDocx(fixture([...top,blank,para(seal),para('负责人签字：'),para('　　　　　　　　　　　年  月  日')].join('')));
  assert.equal(at(p,seal).disposition,'KEEP');
  assert.ok(master(change(p,[{id:at(p,seal).id,disposition:'FIELD',label:'附注',policy:'user_only',required:false}])).text.includes('（公章）'));
});
test('a remark left blank in the sample keeps its name when nothing is written',()=>{
  const open='被授权人身份证号码：　　　　　　　', said='备注：请提前十分钟入场', q=parse(body(open),body(said)), c=compileTemplate(q);
  const lines=fields=>parseDocx(renderDocument({...c,fields:Object.fromEntries(schema(c.manifest).map(s=>[s.key,s.required?'示例内容':fields[s.label]||''])),bodyMarkdown:long}).docx).blocks.map(b=>b.text.trim());
  // 来样里空着等人填的，没填也留着；来样里写了话的，没填就整行去掉。
  assert.ok(lines({}).includes('被授权人身份证号码：'));
  assert.ok(!lines({}).some(t=>t.startsWith('备注')));
  assert.ok(lines({备注:'请准时参会'}).some(t=>t.startsWith('备注：请准时参会')));
});
test('lines pushed out of the text or the closing are read again, not cleared',()=>{
  const lines=['报价人：','联系电话：0000-1234567'], q=parse(...lines.map(body));
  // 落款改到前面一行以后，原来的几行还是各有各的栏目名。
  const moved=apply(q,pick(q,'signer',[q.blocks.find(b=>b.text==='示例市教育局').id])), ended=apply(moved,pick(moved,'body_end',[moved.blocks.filter(b=>b.text===long)[0].id]));
  for(const x of [moved,ended]){ const {text}=master(x); assert.ok(text.includes('报价人：')&&text.includes('联系电话：')); assert.doesNotMatch(text,/1234567/); }
});
test('where to sign or seal is told from who signs',()=>{
  assert.deepEqual(cut('示例市某某局（盖章）　　承诺人（签字）：王五'),[['','示例市某某局'],['承诺人(签字)','王五']]);
  assert.deepEqual(cut('证明人：（签字） 联系电话：'),[['证明人',''],['联系电话','']]);
  assert.deepEqual(cut('统一社会信用代码/身份证号：'),[['统一社会信用代码/身份证号','']]);
  assert.deepEqual(cut('1、实习单位地址：示例路2号'),[['实习单位地址','示例路2号']]);
  assert.deepEqual(cut('示例发〔2026〕　　号签发人：王五'),[['','示例发〔2026〕　　号'],['签发人','王五']]);
  // 「（单位对外章）」「（加盖单位人事部门公章）」单独一行时是盖章的位置，每份都一样。
  for(const t of ['（单位对外章）','（加盖单位人事部门公章）','（盖单位公章）']){ const {text}=master(parse(para(t,'right'))); assert.ok(text.includes(t),t); }
  // 用户把单位和盖章的位置两行都选成落款的，只有单位要填；只选了盖章那一行的，单位填在括号前面。
  const seal='（加盖单位人事部门公章）', q=parseDocx(fixture([para('同意报考证明','center'),blank,body(long),body('特此证明。'),para('示例单位','right'),para(seal,'right'),para('2026年××月××日','right')].join(''))), id=t=>at(q,t).id;
  assert.deepEqual(at(apply(q,pick(q,'signer',[id('示例单位'),id(seal)])),seal).slots,[]);
  assert.deepEqual(at(apply(q,pick(q,'signer',[id(seal)])),seal).slots.map(s=>[s.key,s.start,s.end]),[['signer',0,0]]);
  // 括号前面是单位名称的，换成新的单位不算丢了栏目名。
  const unit=parseDocx(fixture([...top,blank,para('　　机构编制委员会办公室（公章）','right'),para('　　年　　月　　日','right')].join('')));
  assert.deepEqual(master(unit).dropped,[]);
  assert.ok(master(unit).text.includes('（公章）'));
  const host=parseDocx(fixture([...top,blank,para('　　主办单位名称（公章）','right'),para('　　年　　月　　日','right')].join('')));
  assert.deepEqual(master(host).dropped,[]);
  // 盖章后面跟着空日期的，不管归到哪一类都存得进模板。
  const dated='示例街道（公章）    年  月  日', r=parse(blank,'<w:tbl><w:tr><w:tc>'+para(dated)+'</w:tc><w:tc>'+para('示例内容')+'</w:tc></w:tr></w:tbl>',blank);
  for(const t of ['_（公章）    年  月  日','经办人签字：　　　　报送时间：    年    月']) assert.ok(onlyLabels(t,[]),t);
  assert.equal(onlyLabels('王五年月',[]),false);
  assert.match(master(r).text,/（公章）/);
  // 正文里提到的不算。
  for(const t of ['请在申请表（盖章）上注明日期。','（单位：万元）','（计量单位：平方米）']) assert.equal(columnsIn(t),null,t);
  assert.equal(columnsIn('兹有　　　（说明：填写姓名），身份证号码：　　　　，是　　　县居民。',['说明']),null);
});
test('names no list has are read from how the line is laid out',()=>{
  const names=(...lines)=>namesByLayout(lines.map(text=>({text})));
  const stock='证券代码：000000　　公告编号：2026-001', t='可转债代码：113037　　可转债简称：示例转债';
  assert.deepEqual(names(stock,t),['可转债代码','可转债简称']);
  // 单独一行时要写着内容才算，前后还有别的栏目的，空着也算。
  assert.deepEqual([names('可转债代码：113037'),names('分工：　　　'),names('姓名：　　　','分工：　　　')],[['可转债代码'],[],['分工']]);
  // 剩下的字散成单字的、是姓氏的，不是说一件事的哪一方面的，都不认。
  for(const line of ['联系人：李四　　王进度：已完成','联系人：李四　　执行车辆：5辆']) assert.deepEqual(names(line),[],line);
  assert.deepEqual(names('项目名称：示例工程','评价年度：2025年'),['评价年度']);
  // 人名、单位名写在冒号前面的不算，后面写着人名的多半也是单位。
  assert.deepEqual(names('联系人：王五','仝伟：13800000000','王小明：13900000000'),[]);
  assert.deepEqual(names('青禾县教育局：张三','联系人：李四','腾飞科技：王五'),[]);
  assert.deepEqual(names('一是：抓好落实','二是：强化督导'),[]);
  // 后面带着「电话」「联系人」的，单位简称停在行业上的，写着金额、日期的，都不能因为和联系人排在一起就留下。
  for(const who of ['梁艳博电话','青禾联系电话','青禾经办人','青禾大学联系电话','腾飞科技','腾飞项目','青禾农商银行','缑红国','缑红']) for(const value of ['65225.78万元','2024年3月28日','示例内容','13800000000']) assert.deepEqual(names('联系人：李四　　'+who+'：'+value),[],who+value);
  assert.deepEqual(names('联系人：李四　　腾飞示例：65225.78万元','联系人：李四　　腾飞示例：示例市某某局'),[]);
  // 全由通用词拼成、说的却是一个单位的，也不算。
  for(const t of ['机构编制委员会办公室','学生工作办公室']) assert.equal(readsAsTitle(t),false,t);
  // 「项」「程」能当姓氏、「行」像银行，但「选项」「工程」「执行」只有一种意思。
  for(const t of ['信息公开选项','工程名称','工程项目名称','执行主编','通知编号','用车人数','出车时间','成立时间','支出合计','邮寄地址']) assert.deepEqual(names('联系人：　　　　联系电话：　　　　'+t+'：'),[t]);
  // 整排空着等人填的，名称里也不能带着人名、单位名，不管夹在哪里、姓氏多少见。
  for(const who of ['填表郑方人','联系路涛浩人','地梅总址','尚英康怡','证明谈丽强秀人','地青禾书店址','证券代腾飞项目码','腾飞科技证券代码','云岭街道办事处证券代码']) assert.deepEqual(names('联系人：　　　　联系电话：　　　　'+who+'：'),[],who);
  for(const line of ['填表郑方人：　　　　填表日期：','证明唐嘉人人：（签字） 联系电话： 单位名称（盖章） 年 月 日','法定代表人签字（加盖单位公易强章）：']) assert.doesNotMatch(master(parse(para(line,'right'))).text,/郑方|唐嘉|易强/,line);
  const q=parseDocx(fixture([para(stock),para(t),blank,...top,...sign].join(''))), {text}=master(q);
  assert.ok(text.includes('可转债代码：')&&text.includes('可转债简称：'));
  assert.doesNotMatch(text,/113037|示例转债/);
  // 一格里写着好几栏的，认不得的那一栏跟着认得的一起留，存得进模板。
  const cells=(...row)=>'<w:tbl><w:tr>'+row.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr></w:tbl>', form='单位：________　学历：________　职务：________　分工：________', c=parse(blank,cells('起草人',form),blank);
  // 整行固定保留过不了核对，只在第一栏留一个可以不填的位置，别的栏空着等人手写。
  assert.deepEqual([at(c,form).disposition,at(c,form).names,at(c,form).slots.map(s=>[s.label,s.required,s.start,s.end])],['FIELD',['分工'],[['单位',false,3,3]]]);
  assert.match(master(c).text,/单位：_*\s+学历：_*\s+职务：_*\s+分工：/);
  const filled='单位：示例单位　学历：本科　分工：执笔', d=parse(blank,cells('起草人',filled),blank);
  assert.deepEqual(at(d,filled).slots.map(s=>[s.label,filled.slice(s.start,s.end)]),[['单位','示例单位'],['学历','本科'],['分工','执笔']]);
});
// 人名、单位写在冒号前面，和别的栏目并排的几种排法。
const clashes=[['示例甲：0000-1234567','王五','13800000000','李四','13900000000'],['某某','王小明','编辑','李四光','校对'],['某某','青禾科技有限公司','示例路1号','云岭市教育局','示例路2号'],['某某','腾飞科技','张三','青禾大学','李四'],
  ['某某','欧阳小明','','上官丽','示例内容'],['某某','迪丽热巴','到会','买买提江','请假'],['某某','晨光集团','5.2万元','云岭县','3.1万元'],['某某','深圳','12人','内蒙古','8人'],['某某','仝伟','13800000000','缑红国','13900000000'],['某某','青禾进度','已完成','鑫源金额','5.2万元'],['某某','腾飞科技进度','已完成','百度项目金额','5.2万元'],['某某','深圳情况','已完成','渝金额','5.2万元'],['某某','工程学院情况','已完成','示例甲说明','无']];
test('people, companies and places in front of a colon never pass for names, in a table or out of it',()=>{
  const cells=(...row)=>'<w:tbl><w:tr>'+row.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr></w:tbl>';
  for(const [,a,x,b,y] of clashes) for(const line of [a+'：'+x+'　　'+b+'：'+y,a+'：'+x+'　　联系电话：'+y,'联系人：　　　　'+a+'：'+x+'　　'+b+'：'+y,'项目名称：示例工程　　'+b+'：'+y]){
    assert.deepEqual(namesByLayout([{text:line}]).filter(n=>n.includes(a)||n.includes(b)),[],line);
    for(const rows of [[body(line)],[blank,cells(line,'示例内容'),blank],[blank,cells('联系方式',line),blank]]){
      const q=parse(...rows);
      for(const bl of q.blocks) assert.ok(!(bl.names||[]).some(n=>n.includes(a)||n.includes(b)),line);
      // 自动识别的、整行设成字段的，要么换掉，要么存不了，母版里都没有。
      for(const made of [q,change(q,[{id:at(q,line).id,disposition:'FIELD',label:'附注'}])]){
        let text=''; try{text=master(made).text}catch(e){assert.ok(e.code,e)}
        assert.ok(!text.includes(a)&&!text.includes(b),line);
      }
      // 用户亲手固定保留的，也是要么存不了，要么列出来请用户核对，不会悄悄留下。
      let c; try{c=master(change(q,[{id:at(q,line).id,disposition:'KEEP'}]))}catch(e){assert.ok(e.code,e)}
      if(c) assert.ok(c.notes.some(n=>n.includes('请核对')&&[a,b].filter(x=>line.includes(x)).every(x=>n.includes(x))),line);
    }
  }
});
test('the names a line may keep are worked out from the sample each time, nothing handed in counts',()=>{
  const lines=['联系人：李四','分工：　　　　'], q=parseDocx(fixture([...lines.map(t=>para(t)),...top,...sign].join(''))), id=at(q,lines[1]).id;
  assert.deepEqual(at(q,lines[1]).names,['分工']);
  // 改名称、改归属时顺带传进来的不收，也不会记进草稿。
  const made=change(q,[{id,disposition:'FIELD',label:'示例市教育局',names:['示例市教育局','王五'],slots:[{label:'王五',names:['王五']}]}]);
  assert.deepEqual(at(made,lines[1]).names,['分工']);
  assert.ok(![...made.manual.values()].some(x=>'names' in x));
  // 草稿里就算写着，重新识别时也不用。
  const bent={...made,manual:new Map([...made.manual].map(([k,v])=>[k,{...v,names:['王五']}]))}, again=apply(bent,pick(bent,'signer',[q.blocks.find(b=>b.text==='示例市教育局').id]));
  assert.deepEqual(at(again,lines[1]).names,['分工']);
  // 旁边的栏目归进了正文，这一行空着又单独一行，就不再放行。
  const alone=change(q,[{id:at(q,lines[0]).id,disposition:'FLOW'}]);
  assert.deepEqual(at(alone,lines[1]).names??[],[]);
  // 退回整行填写，照样存得了，来样的内容也不会留下。
  assert.deepEqual(at(alone,lines[1]).slots.map(s=>[s.start,s.end]),[[0,lines[1].length]]);
});
test('a name let through by its layout is still listed for the user to look at',()=>{
  const t='适用范围：全市　　获奖情况：一等奖', q=parseDocx(fixture([para('证券代码：000000　　公告编号：2026-001'),para(t),blank,...top,...sign].join(''))), asked=JSON.stringify(master(q).notes);
  assert.ok(asked.includes('适用范围')&&asked.includes('获奖情况'),asked);
});
test('what the last check would turn down is not kept as it stands',()=>{
  // 名称太长、固定保留过不了核对的，改成可以不填的字段，名称还在。
  const long='课题主持人所在单位科研管理部门意见：', q=parse(body(long));
  assert.equal(at(q,long).disposition,'FIELD');
  assert.ok(master(q).text.includes(long));
  // 名称本身像人名的，拆开也过不了，照原来的办法处理，存得了模板。
  const odd='承诺及签名：　　　　　　联系电话：0000-1234567', p=parse(body(odd));
  assert.doesNotMatch(master(p).text,/1234567/);
  // 要填的地方太多时，先留空那些固定保留也过得了的，空着等人签字的一行不丢。
  const sign='编制单位（盖章）：　　　　　　编制人：　　　　日期：　　年　　月　　日', many=['联系人','联系电话','传真','电子邮箱','通讯地址','邮政编码','经办人','审核人','填表人','项目负责人','单位负责人','报送人','推荐人','申请人'].map(n=>n+'：示例内容'), m=parse(...many.map(body),body(sign));
  assert.equal(at(m,sign).disposition,'FIELD');
  const {text}=master(m); for(const t of [...many.map(x=>x.split('：')[0]+'：'),'编制单位（盖章）：','编制人：']) assert.ok(text.includes(t),t);
});
test('a company known by an ordinary word is let through only with a warning, never when the sample names it',()=>{
  // 「百度」本身就是一个词，光看这一行分不出是字号，留下来要请用户核对。
  const t='百度金额：5.2万元　　联系人：李四', q=parse(body(t));
  assert.deepEqual(at(q,t).names,['百度金额']);
  assert.ok(master(q).notes.some(n=>n.includes('请核对')&&n.includes('「百度金额')));
  // 来样别处写着这家单位的，就认得出来了。
  const p=parse(body('报价单位：百度贸易有限公司'),body(t));
  assert.ok(!(at(p,t).names||[]).includes('百度金额'));
  assert.ok(!master(p).text.includes('百度'));
  assert.ok(!(at(parse(body('百度金额：百度医院　　联系人：李四')),'百度金额：百度医院　　联系人：李四').names||[]).includes('百度金额'));
  // 复姓加上一个普通词，单看哪个字都不像姓名，也是一个人。
  for(const n of ['上官自然情况','百里未来编号','呼延前进类型','上官人员情况']) assert.deepEqual(namesByLayout([{text:'联系人：李四　　'+n+'：已完成'}]),[],n);
  assert.doesNotMatch(master(parse(body('（上官前进类型：示例内容）'))).text,/上官/);
  // 每个字都是取名常用的字，多半是没写姓的名字或者字号，提醒也不够，直接不认。
  for(const n of ['芳敏情况','志勇进度','浩然说明','晨光金额','新锐期限']) assert.deepEqual(namesByLayout([{text:'联系人：李四　　'+n+'：已完成'}]),[],n);
  // 落实、情况都是公文套话，平时不用核对，靠分词才认出来的照样列出来。
  assert.ok(master(parse(body('项目名称：示例工程　　落实情况：已完成'))).notes.some(n=>n.includes('「落实情况」')));
  // 词里带着姓氏字的，姓氏字打头的，都不认。
  assert.deepEqual(namesByLayout([{text:'联系人：李四　　学术诚信情况：良好'}]),['学术诚信情况']);
  // 冒号前面空着的「年　月　日」是等着填的日期，不是另一栏。
  assert.deepEqual(columnsIn('出车时间：　　年　　月　　日　　：　　至　　：',['出车时间']).map(x=>x.label),['出车时间']);
  for(const n of ['高兴情况','黄昏说明','小明情况','白云说明','平安进度','东方金额','应进度','原说明']) assert.deepEqual(namesByLayout([{text:'联系人：李四　　'+n+'：已完成'}]),[],n);
  // 省市名也是词，不认。
  for(const who of ['深圳','新疆','日照']) assert.deepEqual(namesByLayout([{text:'联系人：李四　　'+who+'金额：5.2万元'}]),[],who);
});
test('a line first set as the date, then as a note, then as the signer still keeps its name',()=>{
  const t='授权委托日期：2026年11月9日', day=x=>at(x,t).id;
  let q=parse(body(t)); q=apply(q,pick(q,'date',[day(q)]));
  q=change(q,[{id:day(q),disposition:'FIELD',label:'附注',policy:'user_only',required:false}]);
  q=apply(q,pick(q,'signer',[day(q)]));
  assert.ok(at(q,t).slots.every(s=>s.start>=t.indexOf('2')));
  const {text}=master(q); assert.ok(text.includes('授权委托日期：')); assert.doesNotMatch(text,/11月9日/);
});
test('titles are read more widely in the sample than they are let through at the end',()=>{
  // 识别时看得出是栏目名的格子和签字行照样留下，编译那一关只放行写在 names 里的。
  for(const t of ['批准单位（盖章）','年　　月','申 请 者：','座机：　　手机：','负责人签字：________　（单位对外章）　____年____月____日']) assert.ok(titlesOnly(t),t);
  assert.ok(!titlesOnly('张三　　年　　月'));
  assert.deepEqual(['批准单位','签字确认','承诺及签名'].map(titleRow),[true,true,false]);
  assert.equal(onlyLabels('负责人签字：_　（单位对外章）',[]),false);
  assert.ok(onlyLabels('负责人签字：_　（单位对外章）',['(单位对外章)']));
  // 几页表格各有一行一模一样的空签字行，共用一个可以不填的字段。
  const hand='申请人名称：　　　　　　（盖单位公章）', q=parse(...Array(4).fill([body('备注：见附表'),para(hand)]).flat());
  const rows=q.blocks.filter(b=>b.text===hand);
  assert.deepEqual([rows.length,new Set(rows.map(b=>b.slots[0]?.key)).size],[4,1]);
  assert.equal(master(q).text.split('申请人名称：').length-1,4);
  // 「应」「总」这样的字开头，后面是职务和签字盖章的，说的可能是一个人。
  for(const t of ['应校长盖章','原主任签字','各校长盖章']) assert.deepEqual(namesByLayout([{text:'法人签字：　　　　'+t+'：'}]),[],t);
  assert.ok(!master(parse(para('应校长盖章：   法人 签字：','right'))).text.includes('应校长'));
  // 岗位、学历这些，前面全是通用词才认，带着别的词的不认。
  assert.deepEqual(namesByLayout([{text:'单位性质：国有企业　　是否企业生产一线岗位：是'}]),['单位性质','是否企业生产一线岗位']);
  assert.deepEqual(namesByLayout([{text:'单位性质：国有企业　　光谱岗位：是'}]),['单位性质']);
});
test('without a word splitter only names made of listed words are read off the layout',async()=>{
  const kept=Intl.Segmenter, t='项目名称：示例工程　　光谱范围：可见光　　经费预算：无';
  assert.deepEqual(namesByLayout([{text:t}]),['光谱范围','经费预算']);
  try{ Intl.Segmenter=undefined; const bare=await import('./lib/columns.js?without'); assert.deepEqual(bare.namesByLayout([{text:t}]),['经费预算']); }finally{ Intl.Segmenter=kept; }
});
test('a cover goes as a whole, the names on it too',()=>{
  const name='2026年度示例市教育局整体支出绩效自评报告', unit='单位名称（盖章）：', rest=[para(name,'center'),blank,body(long),body(long),...sign];
  // 封面和正文之间没有分页，靠空行隔开的，看标题是不是写了两遍。
  const q=parseDocx(fixture([para(name,'center'),blank,para('（参考格式）'),blank,blank,para(unit),para('（此页为封面）'),blank,...rest].join(''))), second=q.blocks.filter(b=>b.text===name)[1];
  const made=apply(q,pick(q,'title',[second.id]));
  assert.ok(!master(made).text.includes('单位名称'));
  assert.deepEqual(master(made).dropped,[]);
  // 只写过一遍标题的，标题上面的栏目照样留。
  const single=parseDocx(fixture([para(unit),blank,...rest].join('')));
  assert.ok(master(single).text.includes('单位名称（盖章）'));
});
test('a stretch of sentences waiting to be sorted is not a row of columns, an empty form in it is',()=>{
  const form='标准名称：　　　　　　承办人：　　　　　　电话：', word='联系人：在活动现场等候', q=parse(blank,body(say('本')),body(say('下')),body(form),body(word),body(say('再')));
  // 整片都没定下来的，交给用户一起决定；夹在里面、几栏并排都空着的一行，是等人填的表。
  assert.deepEqual([say('本'),say('下'),word,say('再')].map(t=>at(q,t).disposition),Array(4).fill('REVIEW'));
  assert.deepEqual(at(q,form).slots.map(s=>s.label),['标准名称','承办人','电话']);
  const {text}=master(q); for(const x of ['标准名称：','承办人：','电话：']) assert.ok(text.includes(x),x);
});
test('a carbon copy written on several lines is one item, ruled lines beside it belong to it',()=>{
  const first='抄送：示例市委各部门，市人大常委会办公室，市法院，', last='市检察院。', rule='————————————————————', print='示例市教育局办公室　　　2026年11月8日印发';
  for(const rows of [[first,last,print],[rule,first,last,rule,print,rule]]){
    const q=parse(...rows.map(t=>para(t)));
    assert.deepEqual([at(q,first).slots.map(s=>s.key),at(q,last).disposition,at(q,print).slots.map(s=>s.key)],[['cc'],'REMOVE',['print_info']]);
    assert.ok(!q.blocks.some(b=>b.disposition==='REVIEW'));
  }
  // 后面单独一行登记号的，也是版记的。
  const coded=parse(para(first+last),para(print),para('示规字〔2026〕1号'));
  assert.deepEqual([at(coded,first+last).slots.map(s=>s.key),at(coded,'示规字〔2026〕1号').disposition],[['cc'],'REMOVE']);
  // 版记画成表格的，「分送：」那一格也一样填。
  const table='<w:tbl><w:tr><w:tc>'+para('分送：示例单位。')+'</w:tc></w:tr><w:tr><w:tc>'+para(print)+'</w:tc></w:tr></w:tbl>', inside=parse(blank,table);
  assert.deepEqual(at(inside,'分送：示例单位。').slots.map(s=>[s.label,'分送：示例单位。'.slice(s.start,s.end)]),[['分送','示例单位']]);
  assert.deepEqual(master(inside).dropped,[]);
  // 只有一行横线、没有抄送和印发的，不当作版记。
  assert.equal(at(parse(para(rule)),rule).role==='banji',false);
});
test('names that did not make it into the copy are listed, the ones cleared by hand are not',()=>{
  const t='联系人：李四　　联系电话：0000-1234567', q=parse(body(t)), c=master(q);
  assert.deepEqual(c.dropped,[]);
  assert.deepEqual(lostNames(q,c.cleanDocx),[]);
  // 拿一份缺了栏目名的母版来查：docx 和解开以后的部件都行。
  const files=readZip(c.cleanDocx), name='word/document.xml';
  files.set(name,Buffer.from(files.get(name).toString().replace('联系电话：','')));
  const want=[{region:'closing',kind:'label',text:'联系电话'}];
  assert.deepEqual(lostNames(q,files),want);
  assert.deepEqual(lostNames(q,writeZip(files)),want);
  // 抄送的抬头是写作时补的，母版里没有不算丢；整项都没了才算。
  const copy='抄送：示例市委各部门，市法院。', print='示例市教育局办公室　　　2026年11月8日印发', cc=parse(para(copy),para(print));
  assert.deepEqual(master(cc).dropped,[]);
  const gone={...cc,blocks:cc.blocks.map(b=>b.text===copy?{...b,disposition:'REMOVE',slots:[]}:b)};
  assert.deepEqual(compileTemplate(gone).dropped,[{region:'closing',kind:'label',text:'抄送'}]);
  const cleared=change(q,[{id:at(q,t).id,disposition:'REMOVE'}]);
  assert.deepEqual(compileTemplate(cleared).dropped,[]);
  // 不是用户清的，不管哪一步弄丢的，编译时都会写出来。
  const broken={...q,blocks:q.blocks.map(b=>b.text===t?{...b,disposition:'REMOVE',slots:[]}:b)};
  assert.deepEqual(compileTemplate(broken).dropped,[{region:'closing',kind:'label',text:'联系人'},{region:'closing',kind:'label',text:'联系电话'}]);
});
test('a line kept only for its names is still pointed out when it stands in front of the text',()=>{
  const t='领取人：　　　　身份证号：', q=parseDocx(fixture([para(t),...top,...sign].join('')));
  assert.deepEqual(at(q,t).slots.map(s=>s.label),['领取人','身份证号']);
  assert.ok(recheck(q).some(d=>d.item==='body_start'&&/还没定下来/.test(d.reason)));
});
test('a blank after the name of the closing date is filled as a whole',()=>{
  const t='承诺日期：　　　　　　　', q=parseDocx(fixture([para('示例承诺书','center'),blank,body(long),body(long),blank,para('承诺人签名：','right'),para(t,'right')].join('')));
  // 只填冒号后面、又把原来的空白留着，靠右的一行会被顶出去。
  assert.deepEqual(at(q,t).slots.map(s=>[s.key,t.slice(0,s.start),s.end]),[['date','承诺日期：',t.length]]);
});
test('a name spread out with spaces is not taken for an empty date',()=>{
  // 「年　　级」的「年」不是空着的日期，去掉以后只剩「级」，整份就存不了。
  for(const t of ['姓    名：                ','年    级：                '])
    assert.ok(master(parse(body(t))).text.replace(/\s/g,'').includes(t.replace(/\s/g,'')),t);
  assert.ok(onlyLabels('姓  名：_　　年  龄：_',['年龄']));
  assert.ok(!onlyLabels('张三年  级：_'));
});
test('a name read off the layout has to be made of ordinary words',()=>{
  // 没有姓氏可查的姓名、复姓、公司字号，看着都像短词。说得清是普通词的才留，留下的也列给用户核对。
  for(const who of ['买买提','热依汗','次仁旺堆','上官涛军','上官自然','司徒前进','皇甫云','鑫源','众诚伟业'])for(const [value,tail] of [['较好',''],['95分','得分'],['',''],['同意办理','意见']]){
    const t='联系人：　　联系电话：　　'+who+tail+'：'+value;
    assert.deepEqual(namesByLayout([{text:t}]),[],t);
    assert.ok(!master(parse(body(t))).text.includes(who),t);
  }
  for(const [t,name] of [['项目名称：示例工程　　光谱范围：可见光','光谱范围'],['姓名：李四　　户口类型：城镇','户口类型'],['项目名称：示例工程　　拟调整情况：无','拟调整情况'],['项目名称：示例工程　　获奖情况：无','获奖情况']])assert.deepEqual(namesByLayout([{text:t}]),[name],t);
  for(const [t,yes] of [['（院长和书记签字）',true],['（盖章和签字）',true],['（签章、和院长签字）',false],['（签章和院长签字）',false]])assert.equal(sealed(t),yes,t);
  const c=master(parse(body('项目名称：示例工程　　光谱范围：可见光')));
  assert.ok(c.text.includes('光谱范围：'));
  assert.ok(c.notes.some(x=>x.includes('「光谱范围」')));
});

const tidy=q=>{for(const b of q.blocks) for(const [i,s] of b.slots.entries()) assert.ok(s.start<=s.end&&(!i||b.slots[i-1].end<=s.start),b.text+JSON.stringify(b.slots.map(x=>[x.label,x.start,x.end])))};
const columns=['单位负责人','联系电话','货物规格','评价年度','供应商名称（盖章）','法定代表人（签字）','项目负责人','地址','邮箱','申请单位','线索来源','验收结论'];
test('a name nobody knows is still reported when the new content covers it',()=>{
  const lost=(...rows)=>{const q=settle(parse(...rows)),c=compileTemplate(q);return [(c.dropped||[]).filter(x=>x.kind==='label').map(x=>x.text),q,readZip(c.cleanDocx).get('word/document.xml').toString()]};
  // 留不下来的照旧留不下来，只是要说一声。
  for(const [line,names] of [['被征收人：　　　　　村代表：　　　　　街道（盖章）：',['被征收人','村代表']],['领取单位：　　　　　工行卡号:',['工行卡号']],['（牵头单位：示例县招商局；责任单位：示例县科工贸局、示例县发改局、示例县自然资源局等相关单位）',['责任单位']]]){
    const [told,q,xml]=lost(body(line)), b=at(q,line);
    assert.equal(b.disposition,'FIELD',line); for(const n of names){ assert.ok(told.includes(n),line+told); assert.ok(!xml.includes(n)); assert.ok(!(b.names||[]).includes(n)); }
  }
  // 已经留下的、整行就该换掉的、一句话里带冒号的，不报。
  for(const line of ['联系人：李四　　联系电话：0000-1234567','附件3：','致：示例市人民医院，对于本项目我方郑重承诺满足以下要求：']) assert.deepEqual(lost(body(line))[0],[],line);
  // 同名的一栏在别处留着的，不报。
  const twice='领取单位：　　　　　工行卡号:', alone='工行卡号：'; let two=parse(body(twice),body('说明事项'),body(alone));
  two=change(two,[{id:at(two,alone).id,disposition:'KEEP'}]);
  assert.deepEqual((compileTemplate(settle(two)).dropped||[]).filter(x=>x.kind==='label'),[]);
  const look=t=>namesByLook(t).map(x=>x.name);
  assert.deepEqual(look('某某学院党总支书记签字：'),['某某学院党总支书记签字']);
  assert.deepEqual(look('服务机构法定代表人）：'),['服务机构法定代表人']);
  assert.deepEqual(look('审查人签名：　　　　招聘单位（章）'),['审查人签名','招聘单位(章)']);
  for(const t of ['附件：','附注：','会议强调：要抓好落实。','2027年会费已交纳：','示例市残疾人福利基金会：','时间定于上午，地点如下：','会期一天，地点：','具体安排如下：','【待补：联系人】']) assert.deepEqual(look(t),[],t);
});
test('several places on one line stay in order whatever was left blank first',()=>{
  const line='单位负责人：李四，法定代表人（签字）：0000-1234567，法定代表人（签字）:张小明', many=['货物规格：甲类','申请单位：示例公司','联系电话：0000-1234567　　光谱范围：可见光','评价年度：2026年　　供应商名称（盖章）：示例公司','地址：示例路1号　　邮箱：a@example.com','项目负责人：王五　　验收结论：合格'];
  let q=parse(...[...many,line].map(t=>body(t))); const b=at(q,line); assert.ok(b.spare?.length>1);
  q=change(q,[{id:b.id,disposition:'FIELD',label:'附注',policy:'user_only',required:false}]);
  tidy(q); assert.equal(at(q,line).slots[0].start,line.indexOf('李四'));
  assert.ok(master(q).text.includes('单位负责人：'));
  // 以前存下来的草稿里次序已经乱了的，重新识别时排好。
  q.manual.get(b.id).slots.reverse(); assert.ok(q.manual.get(b.id).slots.length>1);
  tidy(apply(q,pick(q,'signer',[at(q,'示例市教育局').id])));
});
test('any run of changes leaves the places on every line in order and apart',()=>{
  let seed=20261227; const rnd=n=>{seed=(seed*1103515245+12345)%2147483648;return Math.floor(seed/2147483648*n)}, pickOne=list=>list[rnd(list.length)];
  for(let round=0;round<60;round++){
    const rows=Array.from({length:3+rnd(6)},()=>Array.from({length:1+rnd(3)},()=>pickOne(columns)+'：'+pickOne(['','李四','0000-1234567','2026年3月1日','　　'])).join(pickOne(['　　','，','    '])));
    let q=parse(...rows.map(t=>body(t))); tidy(q);
    for(let step=0;step<5;step++){
      const b=pickOne(q.blocks.filter(x=>x.text.trim()&&!x.readOnly&&x.disposition!=='FLOW')), way=rnd(3);
      if(way<2) q=change(q,[{id:b.id,disposition:way?'REMOVE':'FIELD',...(way?{}:{label:pickOne(['附注','字段3','联系人']),policy:'user_only',required:false})}]);
      else { const r=pick(q,pickOne(['signer','date','doc_no']),[b.id]); if(r&&!r.failed) q=apply(q,r); }
      tidy(q);
    }
  }
});
test('a printed place for a seal is kept, whatever its spacing',()=>{
  const seen=t=>cut(t);
  assert.deepEqual(seen('负责人签名：　　　　公    章（党委）'),[['负责人签名',''],['公章(党委)','']]);
  assert.deepEqual(seen('公　章　　　         负责人（签章）'),[['公章',''],['负责人(签章)','']]);
  assert.deepEqual(seen('　　　科研管理部门公章　　　　　单位公章'),[['科研管理部门公章',''],['单位公章','']]);
  assert.deepEqual(seen('单  位  公  章'),[['单位公章','']]);
  // 填着内容的照旧换掉内容；带着具体名称的不算栏目，整个换掉，由核对单子去报。
  assert.deepEqual(seen('负责人签名：李四　　　　公　章'),[['负责人签名','李四'],['公章','']]);
  for(const t of ['负责人签名：　　　　示例集团公章','负责人签名：　　　　腾飞公司公　章','负责人签名：　　　　李四公章']) assert.ok(!seen(t).some(([name])=>/公章/.test(name)),t);
  for(const t of ['负责人签名：　　　　　　　　公    章（党委）','公　章　　　         负责人（签章）','单  位  公  章']){
    const q=parse(para(t)), b=at(q,t); assert.equal(b.disposition,'KEEP',t); assert.ok(master(q).text.includes(t.trim()),t);
  }
  // 旁边一栏要填的，只填那一栏，「公章」原样留着。
  for(const t of ['党委负责人签字：　　　　　单位党委（党总支）公章','联系人：李四　　　　　单位公　章']){
    const q=parse(body(t)), b=at(q,t); assert.equal(b.disposition,'FIELD',t); assert.equal(b.slots.length,1,t); assert.match(master(q).text,/单位(?:党委（党总支）)?公　?章/);
  }
  assert.deepEqual(master(parse(para('负责人：　　　　　　　　设站单位公章'))).dropped.filter(x=>x.kind==='label').map(x=>x.text),['设站单位公章']);
});
test('the place to paste a copy of a card stays, and goes with what it hangs under',()=>{
  const box=(...rows)=>'<w:p><w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wps:txbx xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:txbxContent>'+rows.join('')+'</w:txbxContent></wps:txbx></wp:anchor></w:drawing></w:r></w:p>';
  const places=['身份证复印件粘贴处','被授权人身份证正面','身份证反面粘贴区','法人身份证复印件','居民身份证复印件（反面）粘贴处','营业执照复印件','近期照片粘贴处'];
  for(const t of places){
    const q=parse(box(para(t))), b=at(q,t); assert.equal(b.disposition,'KEEP',t);
    // 用户也可以照旧清掉；留下的字编译时放行。
    assert.ok(master(q).text.includes(t),t); assert.ok(!master(change(q,[{id:b.id,disposition:'REMOVE'}])).text.includes(t));
  }
  // 断成两行写着哪一面的，一起留，两个框才分得清；前面不是贴证件的地方的，不算。
  const faces=parse(box(para(places[0]),para('（正面）')),box(para(places[0]),para('（反面）'))), shown=master(faces).text; for(const t of ['（正面）','（反面）']) { assert.equal(at(faces,t).disposition,'KEEP',t); assert.ok(shown.includes(t)); }
  assert.notEqual(at(parse(box(para('示例说明文字'),para('（正面）'))),'（正面）').disposition,'KEEP'); assert.notEqual(at(parse(box(para(places[0]),para('示例姓名'))),'示例姓名').disposition,'KEEP');
  // 带着姓名、单位、号码的，写成一句话的，说别的事的，不认，还是由用户定。
  for(const t of ['王小明身份证复印件粘贴处','示例集团营业执照复印件粘贴处','和志强身份证正面','身份证复印件粘贴处110101199001011234','提示：请将授权代表身份证复印件（正反面）粘贴在此处，并加盖公章。','照片与网报照片为同一模板','请携带身份证复印件到示例大厦办理','身份证','照片']) assert.ok(!pastePlace(t,true),t);
  // 认得出、可是核对那一关不放行的，也由用户定，不为它另开口子。
  const longer='被授权人身份证复印件（正反面）', q=parse(box(para(longer))); assert.ok(pastePlace(longer,true)); assert.equal(at(q,longer).disposition,'REVIEW');
  // 写成普通一段的，要写明贴在这里；附件材料的名称不算。
  assert.equal(at(parse(para('委托人身份证复印件粘贴区')),'委托人身份证复印件粘贴区').disposition,'KEEP');
  assert.notEqual(at(parse(body('营业执照复印件')),'营业执照复印件').disposition,'KEEP');
  // 在旧附件里的，跟着旧附件清掉。
  const old=parse('<w:p><w:r><w:br w:type="page"/></w:r></w:p>',para('附件1'),para('示例授权书','center'),body(long),body(long),box(para(places[0])));
  assert.notEqual(at(old,places[0]).disposition,'KEEP');
  // 故意重复很多遍的，也很快认完。
  const from=cpu(); for(let i=0;i<300;i++) assert.ok(!pastePlace('身份证'+'在此处'.repeat(500)+'强',true)); assert.ok(cpu()-from<500);
});
test('a list that breaks after a pause mark goes on in the next line',()=>{
  const people='参加人员：甲某、乙某、丙某、', next='丁某、戊某', q=parse(body(people),body(next),body('会议记录：己某')), b=at(q,people);
  assert.deepEqual([b.disposition,b.slots.length,b.slots[0].kind],['FIELD',1,'multi']); assert.deepEqual([at(q,next).disposition,at(q,next).slots.length],['REMOVE',0]);
  assert.equal(at(q,'会议记录：己某').disposition,'FIELD'); const {text}=master(q); assert.match(text,/参加人员：/); assert.doesNotMatch(text,/某/);
  // 连着断几行的，都并上来；写完了的那一行以后不再并。
  const many=parse(body(people),body('丁某、戊某、'),body('庚某'),body('（此件公开发布）'));
  assert.deepEqual(['丁某、戊某、','庚某'].map(t=>at(many,t).disposition),['REMOVE','REMOVE']); assert.equal(at(many,'（此件公开发布）').role,'note');
  // 行末不是顿号的、下一行自己另有栏目名的，各是各的。
  assert.equal(at(parse(body('参加人员：甲某、乙某'),body('（此件公开发布）')),'（此件公开发布）').disposition,'FIELD');
  for(const t of ['会议记录：己某','备注：己某请假']) assert.equal(at(parse(body(people),body(t)),t).disposition,'FIELD',t);
  // 用户自己定过的那一行不动。
  const again=x=>apply(x,pick(x,'title',[x.blocks.find(b=>b.slots.some(s=>s.key==='title')).id])), up=at(q,people).id, low=at(q,next).id;
  // 给这一栏改了名，重新识别以后续行还是并着的。
  const named=again(change(q,[{id:up,slots:[{key:at(q,people).slots[0].key,label:'到会人员'}]}])); assert.equal(at(named,people).slots[0].label,'到会人员'); assert.equal(at(named,next).disposition,'REMOVE');
  let set=again(change(q,[{id:up,disposition:'REMOVE'}])); assert.equal(at(set,next).role,'note');
  set=change(set,[{id:low,slots:[{key:at(set,next).slots[0].key,label:'续写人员'}]}]);
  set=again(change(set,[{id:up,disposition:'FIELD'}])); assert.equal(at(set,next).disposition,'FIELD'); assert.equal(at(set,next).slots[0].label,'续写人员');
});
test('what is reported as lost is what is really lost',()=>{
  const told=q=>(compileTemplate(settle(q)).dropped||[]).filter(x=>x.kind==='label').map(x=>x.text);
  // 名称后面画着一长串下划线、整行都留着的，不算丢。
  for(const t of ['承诺单位（盖章） _____________________ ','法定代表人或授权代表（签字） __________ ','签名_________']){
    const q=parse(para(t)); assert.deepEqual(told(at(q,t).disposition==='KEEP'?q:change(q,[{id:at(q,t).id,disposition:'KEEP'}])),[],t);
  }
  // 一格里自己写着两栏、按左边一格的名称整格来填的，两栏都会换掉，都要报。
  const cell=(...ts)=>'<w:tbl><w:tr>'+ts.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr></w:tbl>', both='固定：           移动：';
  const q=parse(cell('联系电话',both)), b=at(q,both); assert.ok(b.given&&b.slots.length===1);
  assert.deepEqual(told(q),['固定','移动']); assert.deepEqual(told(parse(cell('联系电话','0000-1234567'))),[]);
  // 来样自己写的标记不算。
  assert.deepEqual(told(parse(cell('联系电话','{{固定：移动：}}'))),[]);
  // 逗号隔开的、字中间空开写的，也看得见。
  assert.deepEqual(told(parse(body('姓名：王小明，性别：男，年龄：35，民族：汉族'))),['年龄','民族']);
  assert.deepEqual(told(parse(body('年　　龄：35　　　性　　别：男'))),['年龄','性别']);
});
