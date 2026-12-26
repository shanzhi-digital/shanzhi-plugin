// 认错了却没有提示的几种写法：能认对的认对，认不准的要提醒。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {slot} from './lib/blocks.js';
import {answer,hints,openDoubts,overview} from './lib/review.js';
import {recheck} from './lib/structure.js';
import {judge} from './lib/kept.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {renderDocument} from './lib/ooxml-renderer.js';
import {readZip} from './lib/zip.js';
const para=(t,align='left',size=16,indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,640), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')], parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const flow=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text), field=(q,k)=>q.blocks.filter(b=>b.slots.some(s=>s.key===k)).map(b=>b.text);
const told=q=>[...openDoubts(q).flatMap(d=>d.items),...hints(q).map(h=>h.item)];

const clue=(q,item)=>recheck(q).filter(d=>d.item===item).map(d=>d.reason);
test('an indented heading with a colon is not the addressee, a salutation without a unit is',()=>{
  // 主送机关顶格写。缩进两格、末尾又不是单位或人的，是正文的小标题。
  for(const head of ['总体目标任务：','活动原则：','基本情况：']){
    const q=parse(title('示例市教育局2026年工作要点'),body(head),body(long),body(more));
    assert.deepEqual([field(q,'addressee'),flow(q)[0]],[[],head]);
  }
  for(const to of ['各班级：','示例市教育局：','全体学生党员、入党积极分子：']) assert.deepEqual(field(parse(title('关于开展示例工作的通知'),body(to),body(long),body(more),closing),'addressee'),[to]);
  assert.deepEqual(field(parse(title('关于开展示例工作的函'),para('王小明：'),body(long),body(more),closing),'addressee'),['王小明：']);
  for(const to of ['尊敬的　　　，您好！','尊敬的王小明老师，您好：','尊敬的来宾：您好！']){
    const q=parse(title('示例学术大会'),title('邀请函'),para(to),body(long),body(more),closing);
    assert.deepEqual([field(q,'addressee'),flow(q)[0]],[[to],long],to);
  }
  // 单独的问候语仍是正文。
  assert.equal(flow(parse(title('邀请函'),para('尊敬的王小明老师：'),body('您好！'),body(long),body(more),closing))[0],'您好！');
});
test('two brackets in a row under the title are a remark, not its second line',()=>{
  const q=parse(title('示例县中药材种植发展规划'),title('（2026—2028年）（公开征求意见稿）'),blank,body(long),body(more));
  assert.deepEqual(field(q,'title'),['示例县中药材种植发展规划']);
  assert.ok(!q.blocks.some(b=>b.role==='title_continuation'));
});
test('attachment marks with two numbers start the attachment',()=>{
  for(const mark of ['附件1-1','附件1—1','附件2.1','附件：1-1']){
    const q=parse(title('关于开展示例工作的通知'),blank,body(long),body(more),body('附件：1-1.示例作品征集信息表'),body('1-2.示例作品征集汇总表'),para(mark),title('示例作品征集信息表'),body('作者信息'),body(more));
    assert.equal(flow(q).at(-1),'1-2.示例作品征集汇总表',mark);
  }
});
test('contact lines before the attachment note belong to the body',()=>{
  const q=parse(title('示例县关于给予创业基地房租补贴的公示'),blank,body(long),body('联系电话：0000000'),body('地址：示例县示例路2号'),body('附：2026年示例基地房租补贴名单'),closing);
  assert.equal(flow(q).at(-1),'附：2026年示例基地房租补贴名单');
  assert.deepEqual(field(q,'signer'),['示例市教育局']);
  const centred=parse(title('示例县关于给予创业基地房租补贴的公示'),blank,body(long),body('联系电话：0000000'),body('地址：示例县示例路2号'),para('附：2026年示例基地房租补贴名单','center'),closing);
  assert.equal(flow(centred).at(-1),'附：2026年示例基地房租补贴名单');
  // 后面没有附件说明的，联系方式仍然单独列出。
  assert.equal(flow(parse(title('示例县关于给予创业基地房租补贴的公示'),blank,body(long),body(more),body('联系电话：0000000'),body('地址：示例县示例路2号'),closing)).at(-1),more);
});
test('the list of figures behind the table of contents is not the body',()=>{
  const entry=(t,n)=>para(t+'<w:tab/>'+n).replace('<w:tab/>','</w:t><w:tab/><w:t>');
  const chapters=['总　则','第一章　现状与形势','第二章　总体要求'], figures=['附图：','附图1　示例县矿产资源分布图','附图2　示例县开采规划图'];
  const typed=parse(title('示例县矿产资源规划'),title('目　录'),chapters.map((t,i)=>entry(t,'- '+(i+1)+' -')),figures.map(t=>para(t)),chapters.flatMap(t=>[title(t,18),body(long),body(more)]));
  assert.equal(flow(typed)[0],chapters[0]);
  // 自动目录在打开时已经去掉，后面的附图清单同样不是正文。
  const mark=t=>'<w:r><w:fldChar w:fldCharType="'+t+'"/></w:r>', field1='<w:p>'+mark('begin')+'<w:r><w:instrText> TOC \\o </w:instrText></w:r>'+mark('separate')+'<w:r><w:t>一、基础和形势</w:t><w:tab/><w:t>1</w:t></w:r></w:p><w:p><w:r><w:t>二、总体要求</w:t><w:tab/><w:t>2</w:t></w:r></w:p><w:p>'+mark('end')+'</w:p>';
  const auto=parse(title('示例县林业发展规划'),title('目　录'),field1,figures.map(t=>para(t)),body('一、基础和形势'),body(long),body('二、总体要求'),body(more));
  assert.deepEqual([field(auto,'addressee'),flow(auto)[0]],[[],'一、基础和形势']);
  assert.ok(auto.blocks.filter(b=>/^附图/.test(b.text)).every(b=>b.disposition==='REMOVE'&&b.old==='contents'));
});
test('a line that tells who receives copies is the imprint',()=>{
  const q=parse(title('示例市教育局工作简报'),blank,body(long),body(more),para('报送：示例市人民政府办公室　　编发：示例市教育局办公室'));
  assert.equal(flow(q).at(-1),more);
});
test('an addressee written into the first paragraph of the body is explained, one unit or many',()=>{
  const why=q=>hints(q).find(h=>h.item==='addressee')?.reason||'';
  for(const to of ['示例市教育局：','各县市区示例工作主管部门，各县市区金融机构：','市教育局、市民政局、各示例单位：']) assert.match(why(parse(title('关于开展示例工作的通知'),blank,para(to+long),body(more),closing)),/主送机关和正文写在了一起.*Word.*分成两段/,to);
  // 栏目名、普通的冒号句子不算。
  for(const t of ['建设单位：'+long,'会议强调，各单位要做到以下几点：'+long]) assert.doesNotMatch(why(parse(title('示例工作情况说明'),blank,body(t),body(more),closing)),/写在了一起/,t);
});
test('layout alone is enough to point at a wrong first or last line',()=>{
  const reason=(q,k)=>hints(q).filter(h=>h.item===k).map(h=>h.reason).join();
  // 标题几行字号不一样。
  assert.match(reason(parse(title('示例市某某单位文件（便签文头纸）',18),title('示例市教育局关于某某同志'),title('出访情况的报告'),blank,para('示例市人民政府：'),body(long),body(more),closing),'title'),/字号不一样/);
  // 正文最后几行里有签字的位置、备注。
  assert.match(reason(parse(title('示例安全承诺书'),blank,body(long),body(more),body('监护人签字：'),body(more)),'body_end'),/签字的位置/);
  assert.doesNotMatch(reason(parse(title('示例安全承诺书'),blank,body(long),body(more),body(more),body('请家长阅读后在回执上签字，由学生本人交给班主任老师。')),'body_end'),/签字的位置/);
  assert.match(reason(parse(title('示例会议室使用规定'),blank,body(long),body(more),body('本规定自公布之日起实施。'),body('备注：'),body('会议室最多可容纳示例人数，请提前预约。'),body(more)),'body_end'),/备注/);
  // 正文不会停在一个空着的栏目上。
  for(const last of ['身份证号：','家长姓名：']) assert.match(reason(parse(title('示例诚信承诺书'),blank,body(long),body(more),body(more),body(last)),'body_end'),/空着的栏目/,last);
  // 没认出落款和日期，后面却有要签字、填日期的位置。
  const plain=parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),body(more),closing);
  assert.deepEqual(told(plain),[]);
  // 落款混进了正文：日期上面一行居中写着单位名称。
  const mixed=parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),blank,para('示例市教育局','center'),para('2026年11月8日','center')), signer=mixed.blocks.find(b=>b.slots.some(s=>s.key==='signer'));
  Object.assign(signer,{disposition:'FLOW',role:'body',slots:[]});
  assert.match(reason(mixed,'signer'),/有日期，没有找到落款/);
});
// 下面几组是新规则容易误伤的常见写法。
const page='<w:p><w:r><w:br w:type="page"/></w:r></w:p>', opened=[title('关于开展示例工作的通知'),blank,para('各科室：'),body(long),body(more)], why=(q,k)=>hints(q).filter(h=>!k||h.item===k).map(h=>h.reason).join();
test('an indented addressee is still the addressee when it names a unit or a person',()=>{
  for(const to of ['示例市政协：','市人大：','市妇联：','市残联：','市工商联：','市科协：','市文联：','示例法庭：','示例监狱：','示例基地：','市气象台：','王小明：','张主任：','王总：','市长：','市委、市人大、市政府、市政协：']){
    const q=parse(title('关于示例工作情况的报告'),blank,body(to),body(long),body(more),closing);
    assert.deepEqual([field(q,'addressee'),flow(q)[0]],[[to],long],to);
    assert.doesNotMatch(why(parse(title('关于示例工作情况的报告'),blank,para(to),body(long),body(more),closing),'addressee'),/不太像/,to);
  }
  // 认不准的要提醒，不管标题写的是什么文种。
  assert.match(why(parse(title('关于示例工作情况的报告'),blank,body('示例兴趣圈：'),body(long),body(more),closing)),/示例兴趣圈/);
  // 正文第一句问候写成一整句的，不是称呼。
  assert.equal(flow(parse(title('致客户的一封信'),blank,body('尊敬的客户，感谢您一直以来的支持，祝您好！'),body(long),body(more),closing))[0],'尊敬的客户，感谢您一直以来的支持，祝您好！');
});
test('a sentence about reporting stays in the body, only a line of recipients is the imprint',()=>{
  const rows=[long,'报送：每月5日前报送示例市教育局办公室。','本办法自公布之日起施行。'];
  assert.deepEqual(flow(parse(title('关于示例事项的公告'),blank,rows.map(t=>body(t)))),rows);
});
test('an attachment note under the signature leaves the signature alone',()=>{
  const deal=parse(title('示例合作协议'),blank,body(long),body(more),blank,body('甲方（盖章）：'),body('乙方（盖章）：'),body('2026年11月8日'),body('附：示例名单'));
  assert.equal(flow(deal).at(-1),more);
  const seal=parse(opened,blank,para('示例有限公司（盖章）'),para('附：示例名单'));
  assert.deepEqual([flow(seal).at(-1),field(seal,'signer')],[more,['示例有限公司（盖章）']]);
  const both=parse(opened,body('联系人：王小明'),body('联系电话：0000000'),blank,para('示例市教育局'),para('2026年11月8日'),para('附：示例名单'));
  assert.deepEqual([flow(both).at(-1),field(both,'signer'),field(both,'date')],[more,['示例市教育局'],['2026年11月8日']]);
  // 落款后面写一行「附：」，再另起一页放附件，不必问。
  // 标题下「（征求意见稿）（2026年1月）」不是成文日期。
  assert.deepEqual(field(parse(title('示例县发展规划'),title('（征求意见稿）（2026年1月）'),blank,body(long),body(more)),'date'),[]);
  assert.deepEqual(openDoubts(parse(opened,closing,para('附：示例名单'),page,para('附件1'),title('示例名单'),body(more))),[]);
});
test('units left at the end of the body are pointed out',()=>{
  for(const units of [['示例市教育局'],['示例市教育局','示例市民政局']]) assert.match(why(parse(opened,blank,units.map(t=>para(t)))),/示例市(?:教育|民政)局/,units.join());
});
test('common endings and headings are not reported',()=>{
  const minutes=[title('示例办公会议纪要'),blank,body(long),body(more)];
  assert.equal(why(parse(minutes,para('示例市人民政府办公室　　2026年11月9日印发'))),'');
  assert.equal(why(parse(minutes,para('抄送：示例市教育局。'),para('示例市人民政府办公室　　2026年11月9日印发'))),'');
  for(const t of ['（此件公开发布）','（以下无正文）']) assert.equal(why(parse(minutes,body(t))),'',t);
  for(const t of ['3.加盖公章的营业执照复印件','（三）现场签字确认','三、签字盖章要求']) assert.doesNotMatch(why(parse(opened,body(t),closing)),/签字的位置/,t);
  assert.doesNotMatch(why(parse(opened,body('说明：本表由办公室负责解释。'),body('一、总体要求'),body(more),body(more),closing)),/说明/);
  assert.doesNotMatch(why(parse(title('示例工作简报'),blank,body('（示例市11月8日讯）'+long),body(more),closing)),/写在括号里/);
  assert.doesNotMatch(why(parse(title('示例市教育局',26),title('关于开展示例工作的通知'),blank,para('各科室：'),body(long),body(more),closing)),/字号不一样/);
  assert.doesNotMatch(why(parse(title('示例工作情况说明'),blank,body('承办单位、协办单位：示例市教育局、示例市民政局联合承办本次活动。'),body(long),body(more),closing)),/写在了一起/);
  assert.match(why(parse(title('关于规范物业管理的公开信'),blank,para('尊敬的各位业主：'+long),body(more),closing),'addressee'),/分成两段/);
});
test('text after an automatic table of contents is only dropped when it belongs to the table',()=>{
  const mark=t=>'<w:r><w:fldChar w:fldCharType="'+t+'"/></w:r>', toc='<w:p>'+mark('begin')+'<w:r><w:instrText> TOC \\o </w:instrText></w:r>'+mark('separate')+'<w:r><w:t>一、总则</w:t><w:tab/><w:t>1</w:t></w:r></w:p><w:p>'+mark('end')+'</w:p>';
  for(const [t,rest] of [['附件材料由各单位自行准备。',[]],['附录A 术语',[]],['附件1',[title('示例名单')]]]){
    const q=parse(title('示例管理办法'),title('目　录'),toc,page,para(t),rest,body('一、总则'),body(long),body(more)), row=q.blocks.find(b=>b.text===t);
    assert.ok(q.blocks.some(b=>b.toc)&&row.old!=='contents',t+row.disposition);
  }
});
test('a standard or a set of review criteria is not taken for an official document without asking',()=>{
  const kind=q=>openDoubts(q).filter(d=>d.items.includes('kind')).map(d=>d.reason).join();
  const cover=[para('ICS 65.020.20'),para('CCS B 64'),title('团体标准',42),right('T/ABC 001—2026'),title('示例林地转型技术规程'),para('2026-10-21发布　　2026-10-31实施'),title('示例学会　发布',14)];
  const text=[title('前　言',16),body('本文件按照GB/T 1.1—2020《标准化工作导则　第1部分：标准化文件的结构和起草规则》的规定起草。'),body('本文件由示例学会提出并归口。'),para('1 范围'),body(long),para('2 规范性引用文件'),body(more),para('3 术语和定义'),body(long)];
  const q=parse(cover,text);
  assert.match(kind(q),/标准.*不是公文.*另存/);
  // 封面几种写法不同的标准一样认得出。
  for(const top of [[para('ICS 65.020.20　　CCS B 64'),title('示例市地方标准',42),right('DB0000/T 001—2026')],[title('示例公司企业标准',42),right('Q/ABC 001—2026')]]) assert.match(kind(parse(top,title('示例林地转型技术规程'),text)),/不是公文/);
  // 标题分两行的发布公告、带括号的编制说明不是标准本身。
  assert.doesNotMatch(kind(parse(title('关于批准发布示例市地方标准'),title('的公告'),blank,body(long),body(more),closing,para('附件'),cover,text)),/不是公文/);
  assert.doesNotMatch(kind(parse(title('示例市地方标准'),right('DB11/T 001—2023'),title('《示例规范》'),title('编制说明（征求意见稿）'),blank,text)),/不是公文/);
  // 用户说就是公文的，照样按整份识别。
  assert.equal(answer(q,openDoubts(q).find(d=>d.items.includes('kind')).id,0).structure.kind,'single');
  const row=(...cells)=>'<w:tr>'+cells.map(t=>'<w:tc>'+para(t)+'</w:tc>').join('')+'</w:tr>', scores='<w:tbl>'+Array.from({length:60},(_,i)=>row('1.'+i,'依据功能任务制定发展规划','查阅资料','符合要求')).join('')+'</w:tbl>';
  assert.match(kind(parse(title('示例医院评审标准实施细则（2026年版）'),blank,body(long),body(more),scores)),/评审标准.*不是.*公文/);
  // 正常的办法、细则、方案，还有提到标准的通知和编制说明，都不问。
  for(const [t,rest] of [['示例奖学金评审实施细则',[]],['示例学校考核办法',[scores]],['示例工程验收方案',[]],['关于印发示例地方标准的通知',[]]]) assert.equal(kind(parse(title(t),blank,body('第一条　'+long),body('第二条　'+more),rest,closing)),'',t);
  // 公告后面附着标准全文的，前面仍是公文。编制说明写到标准的几个部分，也不是标准本身。
  const notice=parse(title('关于发布《示例林地转型技术规程》团体标准的公告'),blank,body(long),body(more),closing,para('附件'),cover,text);
  assert.doesNotMatch(kind(notice),/不是公文/); assert.ok(field(notice,'title').length&&flow(notice).length);
  for(const t of [[title('《示例处置技术要求》团体标准编制说明')],[title('团体标准'),title('《示例处置技术要求》'),title('编制说明')]])
    assert.doesNotMatch(kind(parse(t,blank,body('一、工作简况'),body(long),body('本文件按照GB/T 1.1—2020的规定起草。'),body('本文件由示例学会提出并归口。'),para('规范性引用文件'),body(long),para('术语和定义'),body(more))),/不是公文/);
  assert.equal(kind(parse(title('《示例处置技术要求》团体标准编制说明'),blank,body('一、任务来源'),body(long),body('本文件按照GB/T 1.1—2020的规定起草。'),body(more))),'');
});
test('large red text drawn in the page header is the masthead',()=>{
  const drawn=(t,size,color)=>'<w:p><w:r><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:pPr><w:jc w:val="distribute"/></w:pPr><w:r><w:rPr><w:color w:val="'+color+'"/><w:sz w:val="'+size*2+'"/></w:rPr><w:t>'+t+'</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
  const open=(t,size=48,color='FF0000')=>parseDocx(fixture([title('关于提请审议示例事项的请示'),blank,para('校长办公会：'),body(long),body(more),closing].flat().join(''),{'word/header1.xml':'<w:hdr '+ns+'>'+drawn(t,size,color)+'</w:hdr>'},'<Relationship Id="hd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>')), at=(t,...look)=>open(t,...look).blocks.find(b=>b.text===t);
  // 旧单位名称留在模板里，要告诉用户一声。
  assert.match(open('示例学院校长办公会会议材料').warnings.join(),/页眉.*红头.*核对/); assert.doesNotMatch(open('2026全球示例教育国际会议').warnings.join(),/红头/);
  assert.deepEqual([at('示例学院校长办公会会议材料').disposition,at('示例学院校长办公会会议材料').role],['KEEP','red_head']);
  // 写着这一次的年份、届次、事项的，不是每份都有的红头，仍由用户决定。小字和黑字也一样。
  for(const [t,...look] of [['2026全球示例教育国际会议'],['示例学院第三次党委会材料'],['关于示例工作的材料'],['王小明先进事迹报告会'],['示例市首届运动会'],['示例学院内部资料',12],['示例学院校长办公会会议材料',48,'000000']]) assert.equal(at(t,...look).disposition,'REVIEW',t);
});
test('the list of attachments cleared together with them, or a signature turned into a note above the text, is pointed out',()=>{
  const redo=(q,change)=>({...q,blocks:q.blocks.map(b=>({...b,...change(b)}))}), items=q=>[...openDoubts(q).flatMap(d=>d.items),...hints(q).map(h=>h.item)];
  const gone={disposition:'REMOVE',drop:true,old:'appendix',role:'appendix',slots:[]};
  const q=parse(title('关于开展示例工作的通知'),blank,para('各有关单位：'),body(long),body(more),body('附件：1.示例工作安排表'),body('2.示例工作联系表'),closing), before=items(q);
  assert.deepEqual(before,[]);
  assert.ok(items(redo(q,b=>/^附件：|^2\./.test(b.text)?gone:{})).includes('body_end'));
  // 清单下面直接就是附件本身的，也一样。
  const r=parse(title('关于开展示例工作的方案'),blank,body(long),body(more),body('附件：1.示例工作安排表'),body('2.示例工作联系表'),para('附件1'),title('示例工作安排表'),body(long));
  assert.deepEqual(items(r),[]);
  assert.ok(items(redo(r,b=>/^附件：|^2\./.test(b.text)?gone:{})).includes('body_end'));
  // 写在落款后面的「附件1：某某方案」是附件本身，用户指定从这里开始清除时不提醒。
  const own=parse(title('关于开展示例工作的通知'),blank,para('各有关单位：'),body(long),body(more),closing,para('附件1：示例工作实施方案'),body(long)), at=own.blocks.find(b=>b.text.startsWith('附件1')).index;
  assert.ok(!hints(redo(own,b=>b.index>=at||b.text.startsWith('附件1')?gone:{})).some(h=>/附件清单/.test(h.text||h.reason||JSON.stringify(h))));
  // 讲话稿的署名写在标题下面，当成附注时要指出来。
  const t=parse(title('在示例工作会议上的讲话'),title('示例市市长　王小明',16),blank,body('同志们：'),body(long),body(more)), by=t.blocks.find(b=>/王小明/.test(b.text));
  assert.ok(by); const u=redo(t,b=>b.id===by.id?{disposition:'FIELD',role:'note',slots:[slot('附注',0,b.text.length)]}:{});
  assert.ok(items(u).includes('signer')); assert.ok(!items(t).includes('signer'));
});

// 下面几组来自第四张考卷和没标过答案的来样，写法都换成了示例。
const keys=(q,t)=>q.blocks.find(b=>b.text===t)?.slots.map(s=>s.key) || [], state=(q,t)=>{const b=q.blocks.find(b=>b.text===t);return b.disposition+' '+b.role;}, reason=(q,item)=>hints(q).find(h=>h.item===item)?.reason || '';
const table=rows=>'<w:tbl><w:tblPr/>'+rows.map(r=>'<w:tr>'+r.map(t=>'<w:tc><w:tcPr/>'+para(t)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const notice=[title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more)];
test('a date still to be filled in is a date however the gaps are written',()=>{
  for(const day of ['хххх年хх月хх日','····年··月··日','○○○○年○○月○○日','□□□□年□□月□□日','YYYY年MM月DD日','________年____月____日','日期：________年____月____日','20XX.XX.XX','XXXX/XX/XX','……年……月……日','日期','（日期）','成文日期']){
    const q=parse(...notice,blank,right('示例单位（公章）'),right(day));
    assert.deepEqual([field(q,'date'),field(q,'signer'),told(q)],[[day],['示例单位（公章）'],[]],day);
  }
  // 带编号的一条、说的是一段时间的，不是成文日期。
  for(const day of ['1.2026年5月1日','2026年1月1日至2026年5月1日']) assert.deepEqual(field(parse(...notice,para(day),body(more),closing),'date'),['2026年11月8日'],day);
  // 表格里的「日期」是栏目名。
  assert.deepEqual(field(parse(...notice,table([['日期','内容'],['','']]),closing),'date'),['2026年11月8日']);
});
test('two parties signing side by side leave two dates on the line below',()=>{
  for(const day of ['年　月　日　　　　　　年　月　日','日期：　年　月　日　　　　日期：　年　月　日','2026年　月　日　　　　2026年　月　日']){
    const q=parse(title('示例承诺书'),blank,body(long),body(more),blank,para('示例单位（印章）　　　　　　承诺人（签字）'),para(day)), b=q.blocks.find(b=>b.text===day);
    // 同一天签的，两处填一样的内容，中间的空格和栏目名留在原处。
    assert.deepEqual(b.slots.map(s=>[s.key,s.required,/年.*月.*日/.test(day.slice(s.start,s.end)),day.slice(s.start,s.end).includes('日期')]),[['date',false,true,false],['date',false,true,false]],day);
    const c=compileTemplate(q), made=parseDocx(renderDocument({...c,fields:Object.fromEntries(c.manifest.fields.map(f=>[f.key,f.key==='date'?'2027年3月4日':'新内容'])),bodyMarkdown:'新的正文。'}).docx);
    assert.equal(made.blocks.filter(b=>b.text.split('2027年3月4日').length===3).length,1,day);
  }
  // 两边日期不一样的不合并。
  const q=parse(title('示例承诺书'),blank,body(long),body(more),blank,para('示例单位（印章）　　　　　　承诺人（签字）'),para('2026年3月2日　　　　2026年3月5日'));
  assert.equal(new Set(keys(q,'2026年3月2日　　　　2026年3月5日')).size,2);
});
test('a number in brackets marked as an example is still the document number',()=>{
  assert.deepEqual(field(parse(title('示例行为书面警告函'),para('（编号：20260311-001 号（示例））'),para('读者你好：'),body(long),body(more),closing),'doc_no'),['（编号：20260311-001 号（示例））']);
  assert.deepEqual(field(parse(title('示例学会',30),right('[2026]示会字8号'),...notice,closing),'doc_no'),['[2026]示会字8号']);
});
test('the name above the document number is the masthead, the title is below it',()=>{
  for(const [mast,number,...name] of [['示例市教育局（函）','示教函〔2026〕3号','关于示例提案协办意见答复的函'],['示例县财政局会议纪要','〔2026〕9 号','专题会议纪要']]){
    const q=parse(title(mast),right(number),...name.map(t=>title(t)),blank,para('示例单位：'),body(long),body(more),closing);
    assert.deepEqual([field(q,'title'),state(q,mast),told(q).includes('title')],[name,'KEEP red_head',false],mast);
  }
  // 标题分成两行、文号写在下面的照旧。
  assert.deepEqual(field(parse(title('示例县人民政府'),title('关于开展示例工作的通知'),title('示政发〔2026〕3号',16),...notice.slice(2),closing),'title'),['示例县人民政府']);
  // 隔着一页的封面说不准，留在原处并提醒。
  const cover=parse(title('示例工作方案'),'<w:p><w:r><w:br w:type="page"/></w:r></w:p>',title('示政发〔2026〕3号',16),...notice,closing);
  assert.ok(told(cover).includes('title'));
});
test('an explanation page followed by the sample itself is pointed out',()=>{
  const again=parse(title('示例公示'),body('示例公示由支部张贴，时间不少于五个工作日。'),body(more),title('示例公示'),body(long),body(more),closing);
  assert.match(reason(again,'title'),/又单独写了一次/);
  const other=parse(title('延长示例期的情况报告'),body('情况报告落款为该支部委员会。'),title('关于延长示例同志示例期的情况报告（样式）',16),body(long),body(more),closing);
  assert.match(reason(other,'title'),/像另一个标题/);
  // 目录、落款里出现同样的话不算，正文中间的表名也不算。
  assert.deepEqual(told(parse(...notice,title('示例指标表',16),table([['甲','乙']]),closing)).includes('title'),false);
});
test('attachments named in the list or starting with a form title are not body',()=>{
  const form=table([['编号','姓名'],['','']]);
  for(const list of ['附件：《示例津贴发放审批表》。','附件：示例津贴发放审批表']) assert.deepEqual(flow(parse(...notice,body(list),title('示例津贴发放审批表',20),form)).at(-1),list);
  const figure=parse(...notice,title('示例区域图'));
  assert.deepEqual([flow(figure).at(-1),field(figure,'signer')],[more,[]]);
  // 「附件1：某某表」下面紧接着表格，说不准是清单还是附件本身，要提醒。
  assert.match(reason(parse(...notice,blank,body('附件1：示例储备情况'),form),'body_end'),/看看是不是附件/);
});
test('the parties at the head of an agreement belong to its text, front matter of a letter does not',()=>{
  const q=parse(title('示例土地使用协议'),blank,para('甲方：（经营者）'),para('法定代表人或委托代理人：'),para('联系电话：'),para('乙方：（示例组织）'),para('联系电话：'),body(long),body(more),body('一、'+long),body('二、'+more),body('三、'+long));
  assert.deepEqual([flow(q)[0],told(q)],['甲方：（经营者）',[]]);
  assert.equal(flow(parse(title('示例承租承诺书'),blank,para('承租方：'),para('法定代表人：'),para('联系电话：'),para('联系地址：'),blank,body(long),body(more),closing))[0],long);
});
test('blank columns beside a signature and names after the body are not signers or body',()=>{
  const q=parse(title('示例承诺书'),blank,body(long),body(more),blank,right('承诺人：'),right('考生编号：'),right('复试专业：'),right('联系电话（办公、手机）：'),right('年　月　日'));
  assert.deepEqual(['考生编号：','复试专业：','联系电话（办公、手机）：'].map(t=>state(q,t)),Array(3).fill('KEEP aux'));
  const reply=parse(title('关于示例提案答复的函'),blank,para('示例单位：'),body(long),body(more),body('主要领导：王小明'),body('分管领导：李小红'),body('经办人员：张小军'),closing);
  assert.equal(flow(reply).at(-1),more);
  // 「此致」下面一行是收信的单位，不是落款。
  const letter=parse(title('示例仲裁申请书'),blank,body(long),body(more),body('此致'),para('示例仲裁委员会'),right('申请人：示例有限公司（公章）'),right('年　月　日'));
  assert.deepEqual([flow(letter).at(-1),field(letter,'signer')],['示例仲裁委员会',['申请人：示例有限公司（公章）']]);
});
test('several units run together before the date still sign the document',()=>{
  const line='示例市人力资源社会保障局示例市发展改革委示例市教育局示例市科技局示例市财政局示例市总工会2026年1月30日';
  const q=parse(...notice,right(line)), b=q.blocks.find(b=>b.text===line);
  assert.deepEqual(b.slots.map(s=>s.key),['signer','date']);
});
test('a colon after a subject is a heading, not the addressee',()=>{
  for(const head of ['项目概况：','单位简介：']) assert.deepEqual([field(parse(title('示例采购项目磋商公告'),para(head),body(long),body(more)),'addressee')],[[]],head);
});
test('a title that only appears after a few words of explanation still opens the document',()=>{
  const q=parse(body('以下格式供参考，请根据实际情况填写。'),title('邀请函'),para('示例单位（示例专家）：'),body(long),body(more),closing);
  assert.deepEqual([field(q,'title'),field(q,'addressee'),flow(q)[0]],[['邀请函'],['示例单位（示例专家）：'],long]);
});
test('a schedule with times and a letter of authority are documents, not forms',()=>{
  const day=[title('示例调研接待方案'),blank,...['09:00　前往示例学院。','10:15　调研示例情况。','12:15　前往示例基地。','14:30　返回示例市。'].map(t=>body(t))];
  assert.equal(parse(day).structure.kind,'single');
  assert.equal(parse(title('法定代表人授权委托书'),para('示例市第二人民医院：'),para('我公司法定代表人　　　授权委托　　　为我公司代理人，办理示例事宜。'),para('特此委托！'),para('法定代表人签名：'),para('被授权人签名：　　　联系电话：'),para('被授权人身份证号码：'),para('委托公司名称（鲜章）：　　签署时间：　年　月　日')).structure.kind,'single');
});
test('centred cells of a table below the body are never the title',()=>{
  const rows='<w:tbl><w:tblPr/>'+[...'甲乙丙'].map(by=>'<w:tr>'+['示例'+by+'食品有限公司','30,000.00','定向捐赠给示例市示例县疾病预防控制中心','800支示例疫苗，已根据捐赠意向拨付'].map(t=>'<w:tc><w:tcPr/>'+para(t,'center',11)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
  const q=parse(title('示例市红十字会接收社会捐赠公示',18),para('2026年1月1日0时至3月31日24时，示例市红十字会接收社会捐款9笔，117,000.11元，物资7笔，（价值）2,200,000.00元。现将明细公示如下：','left',12),rows,para('备注：1.最终价值以捐赠方提供的材料为准，以接收捐赠时间为序；2.信息如有误，请及时联系我会，联系电话0000-0000000；3.捐赠款物的使用情况将在示例市红十字会网站上按季度公布，欢迎社会各界监督。','left',9));
  assert.deepEqual(q.blocks.filter(b=>b.cell && (b.role==='title_continuation' || b.slots.some(s=>['title','doc_no'].includes(s.key)))).map(b=>b.text),[]);
  assert.equal(field(q,'title')[0],'示例市红十字会接收社会捐赠公示');
});
test('reminders stay quiet when the usual signs of a mistake have a plain explanation',()=>{
  // 落款顶格写，但写着签字盖章、本来就是单位名称的。
  for(const by of ['申请单位（盖章）：','示例市教育局','示例市教育局　　示例市财政局']) assert.equal(reason(parse(...notice,blank,para(by),right('2026年11月8日')),'signer'),'',by);
  assert.match(reason(parse(...notice,blank,para('示例图形说明'),right('2026年11月8日')),'signer'),/靠左排/);
  // 联系方式写在说完的一句话下面。
  assert.equal(reason(parse(...notice,body('联系人：王小明，联系电话：010-00000000'),closing),'body_end'),'');
  // 印发的那份文件靠左排，名称在标题里写着。
  assert.deepEqual(told(parse(title('关于印发《示例垃圾收集运输管理规定》的通知'),blank,para('各示例单位：'),body(long),closing,blank,para('示例垃圾收集运输管理规定','left',18),body('第一条 '+long),body('第二条 '+more))).includes('body_end'),false);
  // 工作报告开头就写「请予审议」；最后一句写「施行」，没有句号。
  const many=Array.from({length:12},(_,i)=>body(i%2?long:more));
  assert.equal(reason(parse(title('示例区政府工作报告'),blank,para('各位代表：'),body('现在向大会报告工作，请予审议。'),...many),'body_end'),'');
  assert.equal(reason(parse(title('关于示例规定的起草说明'),blank,...many,body('本规定自公布之日起施行')),'signer'),'');
  // 「名单如下：」下面就是表格。
  assert.equal(reason(parse(title('关于示例名单的公示'),blank,body(long),body('现将名单如下：'),table([['序号','名称'],['1','甲']]),closing),'body_end'),'');
  // 主送只写着「（实习单位）」，或者一长串单位。
  for(const to of ['（实习单位）：','示例区管委会，各镇人民政府、街道办事处，示例区政府各部门，示例区有关方面：']) assert.equal(reason(parse(title('关于开展示例工作的函'),blank,para(to),body(long),body(more),closing),'addressee'),'',to);
});
test('results that cannot be right are pointed out',()=>{
  const q=parse(...notice,closing), as=(text,values)=>({...q,blocks:q.blocks.map(b=>b.text===text?{...b,slots:[],...values}:b)});
  // 正文只剩一小截，别的文字却很多。
  const cut=parse(title('示例工作方案'),blank,...Array.from({length:9},(_,i)=>body('各示例单位要在第'+(i+1)+'周结束前报送进展情况和下一步安排。')),body('以上安排请遵照执行。'));
  const short={...cut,blocks:cut.blocks.map(b=>b.disposition==='FLOW'&&b.text.trim()&&b.text!=='以上安排请遵照执行。'?{...b,disposition:'REMOVE',role:'body'}:b)};
  assert.match(hints(short).map(h=>h.reason).join(),/只认到/);
  // 审批意见栏、清单里的一条当成了落款。
  for(const [t,r] of [['教学院长意见（盖章）：',/审批意见/],['2.示例登记表',/清单里的一条/]]){
    const p=parse(...notice,para(t)), n={...p,blocks:p.blocks.map(b=>b.text===t?{...b,disposition:'FIELD',role:'signer',slots:[{...slot('signer',0,t.length)}]}:b)};
    assert.match(hints(n).map(h=>h.reason).join(),r,t);
  }
});
test('a unit and date written on one line after the date may be the issuing note',()=>{
  const q=parse(...notice,blank,right('2026年2月9日'),para('是否宜公开选项：经申请宜公开'),para('示例县人民政府办公室　　　　2026年2月9日'));
  assert.match(reason(q,'signer'),/印发的机关和日期/);
});
test('the word 文件 in its own cell beside several units stays in the masthead',()=>{
  const red=(t,align,size)=>para(t,align,size).replace('<w:rPr>','<w:rPr><w:color w:val="FF0000"/>'), head='<w:tbl><w:tblPr/><w:tr><w:tc><w:tcPr/>'+red('示例市教育局','distribute',44)+red('示例市财政局','distribute',44)+'</w:tc><w:tc><w:tcPr/>'+red('文件','left',48)+'</w:tc></w:tr></w:tbl>';
  const q=parse(head,title('示教〔2026〕5号',16),...notice,closing);
  assert.deepEqual(['示例市教育局','示例市财政局','文件'].map(t=>state(q,t)),Array(3).fill('KEEP red_head'));
  // 正文后面的表格里写着「文件」的不是。
  assert.notEqual(state(parse(...notice,table([['文件','份数'],['','']]),closing),'文件'),'KEEP red_head');
});
test('common spellings around the signature, the head and the imprint are all recognised',()=>{
  assert.deepEqual(field(parse(para('机密★'),title('关于示例工作的通知'),...notice.slice(1),closing),'secret_level'),['机密★']);
  // 日期写在单位后面、写「日期 ____年」不带冒号的，都是要填的日期。
  for(const t of ['示例市教育局　ＸХ年Х月Х日','日期 ______年____月____日']) assert.equal(field(parse(title('示例承诺书'),blank,body(long),body(more),right(t)),'date').length,1,t);
  // 签名栏写「鲜章」，后面跟着「签署时间」。
  for(const t of ['示例单位（鲜章）：','委托单位（公章）：　　　　签署时间：　　年　　月　　日']) assert.equal(flow(parse(title('示例承诺书'),blank,body(long),body(more),para(t))).at(-1),more,t);
  // 联系人前面写着是哪一项工作的。
  assert.equal(flow(parse(...notice,para('示例报名工作联系人：王小明　0000-0000000'),closing)).at(-1),more);
  // 版记写「某日印」。
  assert.equal(flow(parse(...notice,para('示例市教育局办公室　　2026年11月8日印'))).at(-1),more);
  // 「报考指南」是办事用的正常公文。
  assert.equal(parse(title('示例学校报考指南'),blank,...[long,more,long+more].map(body)).structure.kind,'single');
  // 正文是分章写的，章名排在右边也还是正文。
  assert.equal(reason(parse(title('示例管理办法'),blank,right('第一章　总则'),body('第一条 '+long),body('第二条 '+more)),'body_start'),'');
  // 委托书先写双方，不问是不是主送，也不提醒没有空两格。
  const party=parse(title('示例委托书'),blank,para('委托人：'),para('受委托人：'),para('身份证号：'),body(long),body(more),closing);
  assert.deepEqual([flow(party)[0],told(party).filter(k=>['addressee','body_start'].includes(k)),clue(party,'body_start')],['委托人：',[],[]]);
  // 联系人和电话写在说完的一句话下面，排得和正文一样也不奇怪。
  assert.deepEqual(clue(parse(...notice,body('联系人：王小明'),body('联系电话：0000-0000000'),closing),'body_end').filter(r=>/排得一样/.test(r)),[]);
  // 占位的日期只换日期，「日期：」留下；不带冒号的「日期」不是单位名称。
  const due=parse(title('示例承诺书'),blank,body(long),body(more),right('日期：ХХХХ年ХХ月ХХ日')).blocks.at(-1);
  assert.equal(due.text.slice(due.slots[0].start,due.slots[0].end),'ХХХХ年ХХ月ХХ日');
  assert.deepEqual(field(parse(title('示例承诺书'),blank,body(long),body(more),para('日期 ______年____月____日','center')),'signer'),[]);
  // 附件说明下面接着写联系人，不是附件，也不是正文。
  const listed=parse(...notice,body('附件：1.示例名单'),body('2.示例回执'),body('联系人：王小明'),body('联系电话：0000-0000000'),closing);
  assert.ok(!flow(listed).some(t=>t.startsWith('联系')));
  const crew=parse(...notice,body('示例大会提案工作组联系人：王小明'),body('电话：0000-0000000'),body('邮箱：example@example.com'),closing);
  assert.equal(flow(crew).at(-1),more);
  // 会议通知后面的回执，抬头又写了一遍会议名称，仍是附件。
  const meeting=parse(title('关于举办示例争端预防和解决高端论坛的通知'),para('各示例单位：'),...[long,more,long+more].map(body),closing,blank,title('示例争端预防和解决高端论坛'),table([['姓名','单位'],['','']]));
  assert.deepEqual([meeting.structure.kind,state(meeting,'示例争端预防和解决高端论坛')],['single','REMOVE appendix']);
  // 「活动时间」下一行才写日期，是栏目名，不是落款。
  const event=parse(title('示例学院工会活动经费申请报告',18),...['活动主题','XXXXXX','活动内容','XXXXXX','活动时间','20XX年XX月XX日','活动地点','XXXXXX','活动人数','XXXXXX'].map(t=>para(t,'left',14)),right('学院（部门）公章：　　　日期：'));
  assert.ok(!field(event,'signer').includes('活动时间'));
  // 签名栏里写着签署时间，就是写了日期的正常委托书。
  const warrant=parse(para('附件1'),title('法定代表人授权委托书'),para('示例市示例医院：'),para('我公司法定代表人　　　授权委托　　　为我公司代理人，全权办理示例项目的有关事宜。'),para('特此委托！'),...['法定代表人签名：','被授权人签名：　　　　联系电话：','被授权人身份证号码：','委托公司名称（鲜章）：　　　　签署时间：　　年　　月　　日'].map(t=>para(t)));
  assert.deepEqual([warrant.structure.kind,told(warrant).includes('kind')],['single',false]);
  // 并排两个日期用「Х」占位的，也是两处。
  assert.equal(parse(title('示例协议书'),blank,body(long),body(more),para('日期：ХХ年Х月Х日　　　　　　日期：ХХ年Х月Х日')).blocks.at(-1).slots.length,2);
});
test('a signature and its signing date left blank on one line keep their labels',()=>{
  // 都空着等人手写的，整行留着，栏目名不丢。
  for(const t of ['委托公司名称（鲜章）：　　　　签署时间：　　年　　月　　日','项目（课题）负责人签字：　　　　日期：','校工会主席签字：　　　日期：','被授权人签名：　　　联系电话：','主要研究者签名：________　日期：________']){
    const q=parse(title('示例委托书'),blank,body(long),body(more),para(t));
    assert.equal(state(q,t),'KEEP signer',t);
    assert.ok(readZip(compileTemplate(q).cleanDocx).get('word/document.xml').toString().includes(t),t);
  }
  // 写着具体单位、具体姓名的不能留在母版里。
  for(const t of ['示例市示例医院签字：　　　　日期：','王小明签名：　　　　签署时间：　　年　　月　　日']) assert.notEqual(state(parse(title('示例委托书'),blank,body(long),body(more),para(t)),t),'KEEP signer',t);
});
test('a masthead written on several lines is kept whole and its stand-in names are filled in',()=>{
  const red=(t,size=48,align='center')=>para(t,align,size).replace('<w:rPr>','<w:rPr><w:color w:val="FF0000"/>'), rest=[title('示委发〔2026〕5号',16),...notice,closing];
  // 单位名称太长折成两行，上面一行字小一些。刊名下面另起一行写着「会议纪要」。
  for(const [t,...rows] of [['示例山东麓葡萄酒产业',red('示例山东麓葡萄酒产业',24),red('园区管理委员会文件')],['会 议 纪 要',red('示 例 大 学',32),red('会 议 纪 要',26)]]) assert.equal(state(parse(rows,rest),t),'KEEP red_head',t);
  // 不挨着的、不是红字的、写着期数和人名的不跟着留下。
  for(const [t,...rows] of [['示例说明文字',red('示例市教育局文件'),title('示委发〔2026〕5号',16),red('示例说明文字',24)],['示例说明文字',title('示例说明文字',24),red('示例市教育局文件')],['第（1）期',red('示例简报'),red('第（1）期',18)],['王小明',red('示例市教育局文件'),red('王小明',24)]]) assert.notEqual(state(parse(rows,...notice,closing),t),'KEEP red_head',t);
  // 等着换成单位名称的字不能印进成品。几家联合发文的，各填各的。
  for(const t of ['XX单位办公室文件','××政务信息','【此处填写发文机关名称】文件']) assert.equal(state(parse(red(t),rest),t),'FIELD red_head',t);
  const joint=parse(red('XXXX人民政府'),red('发文机关二'),red('发文机关三'),rest), heads=joint.blocks.filter(b=>b.role==='red_head');
  assert.deepEqual([heads.map(b=>b.disposition),new Set(heads.map(b=>b.slots[0].key)).size,heads.map(b=>b.slots[0].required)],[Array(3).fill('FIELD'),3,[true,false,false]]);
  const master=compileTemplate(joint), made=renderDocument({...master,fields:Object.fromEntries(master.manifest.fields.map(f=>[f.key,f.key==='date'?'2027年1月15日':f.required?'示例内容':''])),bodyMarkdown:'示例正文。'});
  assert.doesNotMatch(readZip(made.docx).get('word/document.xml').toString(),/发文机关[二三]|XXXX/);
});
test('a block of explanations at the end is cleared with the old attachments, a line or two stays a note',()=>{
  const item=i=>body(i+'.“示例工程”：围绕示例目标开展的专项行动，由各示例单位按年度计划组织实施。'), tail=[1,2,3,4,5,6].map(item);
  const dropped=q=>q.blocks.filter(b=>b.old==='appendix'&&b.drop&&b.text.trim()).length, report=[title('示例区政府工作报告'),blank,body(long),body(more),body(long)];
  const q=parse(report,blank,para('注释：'),...tail);
  assert.deepEqual([field(q,'note'),dropped(q),flow(q).at(-1),reason(q,'body_end')],[[],7,long,'']);
  assert.ok(overview(q).cleared.some(x=>/已清除旧附件.*从「注释：」开始/.test(x.text)));
  // 改为逐段处理以后留给用户自己定。
  const own={...q,...answer(q,'appendix_text',null)};
  assert.deepEqual([state(own,'注释：').split(' ')[0],dropped(own)],['REVIEW',0]);
  // 开头不是单独一行「注释：」的，提醒看一眼是不是正文。
  assert.match(reason(parse(report,blank,para('注：如需要各示例单位的地址请联系相关负责人'),...tail),'body_end'),/当作附件清除了/);
  // 夹在正文和落款中间的，落款不跟着清掉。
  const signed=parse(report,blank,para('注：'),...tail,blank,right('示例市教育局'),right('2026年11月8日'));
  assert.deepEqual([field(signed,'signer'),field(signed,'date')],[['示例市教育局'],['2026年11月8日']]);
  // 一两行的、整段写在括号里的仍是附注。
  for(const t of ['（此件公开发布）','（联系人：王小明，电话：0000-0000000）','（示例市有关部门接收举报的电话'+'、来信、来访地址以及网上受理的渠道见示例市政府网站'.repeat(6)+'）']) assert.deepEqual(field(parse(...notice,closing,para(t)),'note'),[t]);
});
test('steps of an approval form are column names, not people',()=>{
  for(const step of ['初审','复审','终审','复核','审定','核稿','核准','拟稿','签批','验收','监制','填报']) for(const mark of ['（签名）','（签字）']) assert.deepEqual(judge(step+mark),{ask:[]},step);
  for(const name of ['王小明','初雪']) assert.match(judge(name+'（签名）').problem,/像是姓名/);
});
test('small things found while checking real files that raised no reminder',()=>{
  // 讲话稿标题下写着在哪里讲的，不是落款机关。
  const speech=parse(title('凝心聚力谱写示例新篇章'),title('——2026年1月20日在示例市第十届人民代表大会',14),title('第二次会议上',14),para('各位代表：'),body(long),body(more),body(long));
  assert.deepEqual([field(speech,'signer'),speech.blocks.find(b=>b.text.startsWith('——')).role,state(speech,'第二次会议上')],[[],'subtitle','REMOVE subtitle']);
  assert.deepEqual(field(parse(title('示例交流发言'),title('——示例县农业农村局',14),para('各位领导：'),body(long),body(more)),'signer'),['——示例县农业农村局']);
  // 签名和日期空在一行，整行留着手写。写了日期的照旧换日期。
  assert.equal(state(parse(title('示例承诺书'),blank,body(long),body(more),para('承诺人（签名）：　　　　年　月　日')),'承诺人（签名）：　　　　年　月　日'),'KEEP signer');
  // 冒号打成了比号。
  assert.deepEqual(field(parse(title('示例同志述职报告'),blank,para('示例学院委员会∶'),body(long),body(more),closing),'addressee'),['示例学院委员会∶']);
  const signed=parse(title('示例工作总结'),blank,para('领导签字：'),body(long),body(more),closing);
  assert.deepEqual([field(signed,'addressee'),reason(signed,'addressee')],[[],'']);
  // 简报末尾的报、发。
  const brief=parse(...notice,para('报：示例县委办公室、示例县政府办公室'),para('发：各示例乡镇'));
  assert.deepEqual([flow(brief).at(-1),brief.blocks.slice(-2).map(b=>b.slots.map(s=>s.label+'='+b.text.slice(s.start,s.end)).join())],[more,['抄报=示例县委办公室、示例县政府办公室','发送=各示例乡镇']]);
  assert.doesNotThrow(()=>compileTemplate(brief));
});
test('a reply names the proposal number in its title, only the first number is the document number',()=>{
  const reply=n=>parse(right('示民函〔2026〕75号'),blank,title('对市五届人大三次会议第285号'),title('建议的答复函'),blank,para('王小明代表：'),body(long),body(more),closing);
  const q=reply();
  assert.deepEqual([field(q,'doc_no'),field(q,'title'),state(q,'建议的答复函'),told(q)],[['示民函〔2026〕75号'],['对市五届人大三次会议第285号'],'REMOVE title_continuation',[]]);
  // 整行只有机关代字、年份和数字的，漏写了「号」也是文号。
  assert.deepEqual(field(parse(para('示政字〔2026〕46','center'),title('关于开展示例工作的通知'),blank,para('各有关单位：'),body(long),body(more),closing),'doc_no'),['示政字〔2026〕46']);
});
test('the line of codes above a listed company notice is its number, not the body',()=>{
  const code='证券代码：600000　　　证券简称：示例银行　　　公告编号：2026-037', q=parse(para(code,'left',12),title('示例农村商业银行股份有限公司'),title('关于董事长变动的公告'),blank,body(long),body(more),body('特此公告。'),blank,right('示例农村商业银行股份有限公司董事会'),right('2026年8月21日'));
  assert.deepEqual([q.structure.kind,field(q,'doc_no'),field(q,'title'),flow(q)[0],flow(q).at(-1),field(q,'date')],['single',[code],['示例农村商业银行股份有限公司'],long,'特此公告。',['2026年8月21日']]);
});
test('a file saved from a website starts at the title below the description table',()=>{
  const dots='.'.repeat(46), cell=t=>'<w:tc>'+para(t,'left',12)+'</w:tc>', row=(a,b)=>'<w:tr>'+cell(a)+cell(b)+'</w:tr>';
  const card='<w:tbl>'+row('索 引 号：','000000000/2026-00648')+row('发文单位：','示例部')+row('发文日期：','2026-07-25')+row('实施日期：','2026-09-01')+'</w:tbl>';
  const to='各省、自治区示例建设厅，直辖市示例建设委，示例兵团示例建设局，示例银行上海总部，各省、自治区、直辖市及计划单列市分行，各有关单位示例中心，各示例金融机构：';
  const q=parse(para(dots,'left',12),card,para(dots,'left',12),title('示例部　示例银行关于印发'),title('《示例从业机构工作管理办法》'),title('的通知'),para(to,'left',12),para(long+more,'left',12),right('示例部示例银行　2026年7月25日'));
  assert.deepEqual([q.structure.kind,field(q,'title'),field(q,'addressee'),flow(q),field(q,'date').length],['single',['示例部　示例银行关于印发'],[to],[long+more],1]);
  assert.ok(!told(q).includes('other_text'));
});
test('minutes: the unit and signer line below the number and the roll at the end are not the body',()=>{
  const people=['列　席：王小明　示例县发展和改革局局长','赵一　示例县公安局政委','钱二　示例县法院副院长','孙三　示例县司法局局长','李四　示例县财政局局长','周五　示例县科技局局长'];
  const q=parse(title('专题会议纪要'),para('（2026第98次）','center'),para('示例自治区财政厅办公室　　　　签发人：王小明'),body(long),body(more),body('会议还研究了其他事项。'),people.map(t=>para(t)));
  assert.deepEqual([flow(q)[0],flow(q).at(-1)],[long,'会议还研究了其他事项。']);
  const head=q.blocks.find(b=>b.text.includes('签发人'));
  assert.deepEqual(head.slots.map(s=>s.label+'='+head.text.slice(s.start,s.end)),['编印单位=示例自治区财政厅办公室','签发人=王小明']);
  // 「列席」这一栏留着填，下面的旧名单清除。只写着「参会人员：」的整块清除。
  assert.deepEqual([state(q,people[0]),q.blocks.find(b=>b.text===people[0]).slots.map(s=>s.label)],['FIELD aux',['列席']]);
  for(const t of people.slice(1)) assert.match(state(q,t),/^REMOVE/,t);
  const bare=parse(title('示例会议方案'),blank,body(long),body(more),para('参会人员：'),people.slice(1).map(t=>para(t)));
  assert.deepEqual([flow(bare).at(-1),state(bare,'参会人员：').split(' ')[0]],[more,'REMOVE']);
  // 开头写的参加人员后面还有正文，不算名单。
  const early=parse(title('示例会议方案'),blank,body(long),body('参加人员：各科室负责人'),body('示例科　王小明'),body('示例室　赵一'),body('示例办　钱二'),body('示例队　孙三'),body('示例站　李四'),body(more),closing);
  assert.equal(flow(early).at(-1),more);
});
test('a list of figures and a signing table under a contact line end the body',()=>{
  const drawn=parse(title('关于示例规划方案的公示'),blank,body(long),body(more),para('附图：'),para('图1　示例规划分区图（调整前）','center',12),para('图2　示例规划分区图（调整后）','center',12));
  assert.equal(flow(drawn).at(-1),more);
  const cell=t=>'<w:tc>'+para(t,'center')+'</w:tc>', q=parse(title('关于申请示例经费的请示'),blank,body(long),body(more),body('联系人：王小明，示例科干部，00000000'),'<w:tbl><w:tr>'+cell('示例市教育局')+'</w:tr><w:tr>'+cell('2026年10月16日')+'</w:tr></w:tbl>');
  assert.deepEqual([field(q,'signer'),field(q,'date')],[['示例市教育局'],['2026年10月16日']]);
});
test('when the runner-up placement is nearly as good, the reminder says what it would be',()=>{
  // 识别的第二种选择只差几分，单凭这一条就提醒，并且写出来。
  const q=parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),closing), near=(item,gap,at,rows=q)=>({...rows,structure:{...rows.structure,margins:{...rows.structure.margins,[item]:gap},doubts:[{item,lines:[],soft:true,reason:'旧说法',alternatives:[{pins:{},at}]}]}});
  const id=t=>q.blocks.find(b=>b.text===t).id, hint=(...a)=>hints(near(...a)).map(h=>h.item+' '+h.reason);
  assert.deepEqual(hints(q),[]);
  assert.deepEqual(hint('body_end',9,[id(long)]),['body_end 这里认得不太有把握。正文也可能到「'+long.slice(0,24)+'…」为止']);
  assert.deepEqual(hint('body_start',15,[id(more)]),['body_start 这里认得不太有把握。正文也可能从「'+more.slice(0,24)+'…」开始']);
  assert.deepEqual(hint('date',30,[]),['date 这里认得不太有把握。来样里也可能没有日期']);
  assert.deepEqual(hint('body_end',11,[id(long)]),[]);
  // 第二种选择本身就说不通的不提醒：一句话当不了落款。
  assert.deepEqual([hint('signer',5,[id(more)]),hint('signer',5,[id('各示例单位：'),id('示例市教育局')])],[[],['signer 这里认得不太有把握。落款也可能是「各示例单位：」＋「示例市教育局」']]);
});
test('lines that could belong to either side of a boundary are pointed out',()=>{
  const plan=title('示例市林业发展规划');
  assert.match(reason(parse(plan,title('（2026—2035年）'),blank,body(long),body(more)),'title'),/「\(2026—2035年\)」算作了标题的最后一行，也可能只是标题下的说明/);
  assert.equal(reason(parse(plan,title('实施方案'),blank,body(long),body(more)),'title'),'');
  // 单位名称旁边还有等人签字的空栏，落款可能只是单位名称。几栏都等着签字盖章的是一起签的。
  assert.match(reason(parse(title('示例证明'),blank,body(long),body(more),blank,para('负责人签字：'),right('示例大学智能学院'),right('2026年11月8日')),'signer'),/「负责人签字:」也算进了落款，落款可能只是「示例大学智能学院」这一行/);
  assert.equal(reason(parse(title('示例承诺书'),blank,body(long),body(more),blank,right('承诺单位（盖章）：'),right('法定代表人（签字）：'),right('2026年11月8日')),'signer'),'');
  assert.ok(clue(parse(title('关于示例工作的公示'),blank,body(long),body('一、联系方式'),body('联系电话：0000-0000000')),'body_end').some(t=>/是联系方式，看看要不要算进正文/.test(t)));
  assert.ok(clue(parse(title('关于示例工作的通知'),blank,body(long),body(more),body('联系人：王小明'),closing),'body_end').some(t=>/正文下面的「联系人:王小明」没有算进正文/.test(t)));
});
test('the first screen shows the line just outside the body, and a title of several lines line by line',()=>{
  const item=(q,name)=>overview(q).items.find(x=>x.item===name);
  const q=parse(right('示民函〔2026〕75号'),blank,title('对市五届人大三次会议第285号'),title('建议的答复函'),blank,para('王小明代表：'),body(long),body(more),body('联系人：王小明'),closing);
  assert.deepEqual([item(q,'title').text,item(q,'doc_no').text],['对市五届人大三次会议第285号\n建议的答复函','示民函〔2026〕75号']);
  assert.equal(item(q,'body').note,'正文下面的「联系人：王小明」算作联系人一类的信息，没有归入正文');
  const note=parse(title('示例体检工作意见'),para('患有下列疾病不宜就读的专业','center',16),blank,body('1、'+long),body('2、'+more));
  assert.equal(item(note,'body').note,'正文上面的「患有下列疾病不宜就读的专业」算作标题下的说明，没有归入正文');
  // 紧挨着的就是主送、落款的，第一屏已经写着。括号里的说明一看便知。
  for(const above of [para('各示例单位：'),title('（2026年1月8日示例会议通过）',16)]) assert.ok(!('note' in item(parse(title('关于开展示例工作的通知'),above,body(long),body(more),closing),'body')));
  // 正文没有认到时没有两边可写，落款很多时只列前几行。
  const many=parse(title('示例协议'),blank,body(long),body(more),blank,['甲方','乙方','丙方','丁方','监督方','见证方'].map(t=>right(t+'示例局')),right('2026年11月8日'));
  assert.match(item(many,'signer').text,/^甲方示例局\n乙方示例局\n丙方示例局\n丁方示例局\n等 6 行$/);
});
