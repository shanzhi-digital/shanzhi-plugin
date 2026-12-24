// 认错了却没有提示的几种写法：能认对的认对，认不准的要提醒。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {hints,openDoubts} from './lib/review.js';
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
  // 没认出落款和日期，后面却有要签字、填日期的位置。
  const plain=parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),body(more),closing);
  assert.deepEqual(told(plain),[]);
  // 落款混进了正文：日期上面一行居中写着单位名称。
  const mixed=parse(title('关于开展示例工作的通知'),blank,para('各示例单位：'),body(long),body(more),blank,para('示例市教育局','center'),para('2026年11月8日','center')), signer=mixed.blocks.find(b=>b.slots.some(s=>s.key==='signer'));
  Object.assign(signer,{disposition:'FLOW',role:'body',slots:[]});
  assert.match(reason(mixed,'signer'),/有日期，没有找到落款/);
});
