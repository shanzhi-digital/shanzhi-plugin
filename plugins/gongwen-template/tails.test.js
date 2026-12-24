// 正文里写的时间、正文后面另列的联系栏、落款前的括号行，各归各的；用户指定的位置要生效。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {answer,hints,openDoubts,pick} from './lib/review.js';
const para=(t,align='left',size=16,indent=0,extra='')=>'<w:p><w:pPr>'+(indent?'<w:ind w:firstLine="'+indent+'"/>':'')+'<w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+extra+'<w:sz w:val="'+size*2+'"/></w:rPr><w:t xml:space="preserve">'+t+'</w:t></w:r></w:p>';
const title=(t,size=22)=>para(t,'center',size), body=t=>para(t,'left',16,640), right=t=>para(t,'right'), blank='<w:p/>';
const long='为进一步规范示例工作，提高办理质量，经研究，现就有关事项安排如下，请各单位结合实际认真抓好落实。', more='坚持问题导向，明确责任分工，按月报送进展情况，确保各项任务按期完成并取得实效。';
const closing=[blank,right('示例市教育局'),right('2026年11月8日')], parse=(...rows)=>parseDocx(fixture(rows.flat().join('')));
const at=(q,t)=>q.blocks.find(b=>b.text===t), key=(q,t)=>at(q,t).slots[0]?.key, field=(q,k)=>q.blocks.filter(b=>b.slots.some(s=>s.key===k)).map(b=>b.text), flow=q=>q.blocks.filter(b=>b.disposition==='FLOW'&&b.text.trim()).map(b=>b.text);
const told=q=>[...openDoubts(q).flatMap(d=>d.items),...hints(q).map(h=>h.item)];
const blankDay='　　年　　月　　日';

test('where the person points is where it ends, whatever was confirmed before',()=>{
  const q=parse(title('示例市委员会'),title('2026年单位预算公开'),body('目录'),body('第一部分：单位概况'),body('第二部分：预算情况说明'),body('第一部分：示例市委员会概况'),body('一、主要职能'),body(long),body('二、机构设置'),body(more),body('第二部分：示例市委员会预算情况说明'),body(long),body('第三部分：预算报表'),body('（此部分附表格，详见附件）'),closing);
  const on=(p,item,...ts)=>{const r=pick(p,item,ts.map(t=>p.blocks.findLast(b=>b.text===t).id)); assert.ok(r&&!r.failed,item+ts); return {...p,...r};};
  let p=on(q,'body_start','第一部分：示例市委员会概况'); p=on(p,'doc_no');
  // 正文开头指定以后，它前面不会再有附件。
  const first=p.blocks.findIndex(b=>b.text==='第一部分：示例市委员会概况'); assert.ok(!p.blocks.slice(0,first).some(b=>b.old==='appendix'));
  for(let i=0,d;i<5&&(d=openDoubts(p)[0]);i++) p={...p,...answer(p,d.id,null)};
  p=on(p,'appendix','第二部分：示例市委员会预算情况说明'); p=on(p,'body_end','（此部分附表格，详见附件）');
  const end=p.blocks.findLastIndex(b=>b.disposition==='FLOW'||b.old==='body'); assert.equal(p.blocks[end].text,'（此部分附表格，详见附件）');
});
