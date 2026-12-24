// 认错了却没有提示的几种写法：能认对的认对，认不准的要提醒。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {slot} from './lib/blocks.js';
import {answer,hints,openDoubts} from './lib/review.js';
const para=(t,align='left',size=16,indent=0)=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr><w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,640), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实际成效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')], parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const flow=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text), field=(q,k)=>q.blocks.filter(b=>b.slots.some(s=>s.key===k)).map(b=>b.text);
const told=q=>[...openDoubts(q).flatMap(d=>d.items),...hints(q).map(h=>h.item)];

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
