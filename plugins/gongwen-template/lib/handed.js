import { child, el, parseXml, serializeXml } from './xml.js';
import { layoutProps } from './adjust.js';
import { runProps } from './format.js';
import { isMark } from './vouch.js';

// 模板跟着母版一起下载的几样数据：样板和绑定。母版有哈希管着，这几样没有，用之前先过一遍：
// 只收编译写得出来的，不合格的当作没有，不报错。这样旧内容、域代码、算不出来的尺寸都进不了成品。

const inner = ['w:ilvl','w:numId','w:tab','w:top','w:left','w:bottom','w:right','w:between','w:bar'], allowed = new Set([...layoutProps,'w:rStyle',...runProps,...inner]);
// 尺寸、字号、编号这几样只收位数合理的数字，别的不带。1e500 这样的算出来是无穷大，软件会说文件损坏。
const sizes = /^w:(?:sz|space|pos|w|h|x|y|[hv]Space|lines?|before|after|(?:before|after)Lines|left|right|start|end|firstLine|hanging|\w+Chars)$/, sized = /^w:(?:sz|szCs|kern|position|w|spacing|fitText|outlineLvl|ilvl|numId)$/, sane = /^[-+]?\d{1,7}(?:\.\d{0,16})?(?:pt|in|cm|mm|pc|pi|%)?$/;
const between = (n, low, high) => typeof n === 'number' && n >= low && n <= high;
const own = (list, good) => Object.fromEntries(Object.entries(list && typeof list === 'object' ? list : {}).filter(([,x]) => good(x)));
/** 只留排版属性。 */
function bare(props) {
  const good = ([k,v]) => !(sizes.test(k) || k === 'w:val' && sized.test(props.name)) || sane.test(v);
  return el(props.name,Object.fromEntries(Object.entries(props.attrs).filter(good)),props.children.filter(n => allowed.has(n.name) || /^w14:/.test(n.name)).map(bare));
}
/** 一段样板：段落属性和几截文字的格式，别的都去掉。读不出来的返回空。 */
function shell(xml, ns) {
  let p;
  try { p = typeof xml === 'string' && child(child(parseXml(serializeXml(el('root',ns)).slice(0,-2)+'>'+xml+'</root>'),'root'),'w:p'); } catch { return; }
  if (!p) return;
  const props = child(p,'w:pPr');
  return el('w:p',{},[...(props ? [bare(props)] : []),...p.children.filter(n => n.name === 'w:r').map(r => { const format = child(r,'w:rPr'); return el('w:r',{},format ? [bare(format)] : []); })]);
}
/** 各级的样板。每一级是 { p, numbering, mark, auto, count, full, blank, gap, long }，long 是 { runs, number, cut }；body 另有 was、closing。 */
export function readStyles(prototypes, ns) {
  let given = prototypes;
  const styles = {};
  try { if (typeof given === 'string') given = JSON.parse(given); } catch { return styles; }
  for (const role of ['body','h1','h2','h3']) {
    const s = given?.[role], p = shell(s?.xml,ns);
    if (!p?.children.some(n => n.name === 'w:r')) continue;
    const runs = s.long && shell(s.long.xml,ns)?.children.filter(n => n.name === 'w:r');
    styles[role] = { p, size:s.xml.length+(runs ? s.long.xml.length : 0), numbering:s.numbering, gap:s.gap, full:s.full === true, ...own({mark:s.mark,auto:s.auto},isMark), ...(/^(?:部分|[篇编章节条])$/.test(s.count) && { count:s.count }),
      ...(Array.isArray(s.blank) && s.blank.length === 2 && s.blank.every(x => x === 0 || x === 1) && { blank:s.blank }),
      ...(runs?.length === 3 && { long:{ runs, number:s.long.number === true, cut:s.long.cut === '：' } }),
      ...(role === 'body' && { closing:s.closing === true, was:own(s.was,n => between(n,0,100000)) }) };
  }
  return styles;
}
/** 没填时照来样写回去的空白：横线、「年　月　日」、空格。 */
const hollow = x => Array.isArray(x) && x.length <= 100 && x.every(part => Array.isArray(part) && typeof part[0] === 'string' && part[0].length <= 500 && /^[\s_＿年月日时分至到:：—\-~～]*$/.test(part[0]) && [true,false].includes(part[1]));
/** 绑定里除了位置以外的几样。 */
export const readBindings = ({ blanks, beside, boxes, imprint }) => ({
  blanks:own(blanks,hollow), beside:own(beside,n => between(n,0,32000)), boxes:own(boxes,list => Array.isArray(list) && list.every(n => between(n,0,200000))), imprint:Number.isInteger(imprint) ? imprint : undefined });
