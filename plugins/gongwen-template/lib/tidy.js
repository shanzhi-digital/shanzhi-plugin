import { all, child, textOf, walk } from './xml.js';
import { containers, isPlainLine } from './graphics.js';
import { mergeSection } from './settings.js';

// 清掉旧附件、或可选字段留空以后，原来的分节、分页和空段落没有了用处，留着只会多出空白页。
const visible = new Set([...containers,'w:tbl','w:object','w:fldChar','w:fldSimple','w:instrText','w:sym','m:oMath','m:oMathPara']);
const val = n => n?.attrs?.['w:val'];
const edged = props => (child(props,'w:pBdr')?.children || []).some(n => n.attrs && !['none','nil',undefined].includes(val(n)));
const sectionOf = p => child(child(p,'w:pPr'),'w:sectPr');
const without = (p, section) => { const props = child(p,'w:pPr'); props.children = props.children.filter(n => n !== section); };
const pageBreak = n => n.name === 'w:br' && n.attrs['w:type'] === 'page';
/** 里面没有文字，也没有图形、公式和域。 */
function bare(node) {
  let seen = false;
  walk(node,n => { if (seen) return false; if (n !== node && visible.has(n.name) || n.name === 'w:t' && textOf(n).trim()) seen = true; });
  return !seen;
}
/** 段落里没有任何看得见的东西。带边框的空段落常是红线或版记线，不算空。 */
export function blankTest(stylesDoc) {
  const lined = new Set(all(stylesDoc,'w:style').filter(n => edged(child(n,'w:pPr'))).map(n => n.attrs['w:styleId']));
  return p => p.name === 'w:p' && !edged(child(p,'w:pPr')) && !lined.has(val(child(child(p,'w:pPr'),'w:pStyle'))) && bare(p);
}
const bodyOf = doc => child(child(doc,'w:document'),'w:body');
const solid = n => n.name === 'w:p' || n.name === 'w:tbl';
/** 文末的空段落和空节看不见，却会把成品多撑出一页。表格后面按规定要留一个段落。 */
export function trimTail(doc, blank) {
  const list = bodyOf(doc)?.children;
  if (list?.at(-1)?.name !== 'w:sectPr') return;
  for (;;) {
    const at = list.findLastIndex(solid), p = list[at], section = p && sectionOf(p);
    if (!p) return;
    if (section) {
      // 最后一节是空的，改由前一节收尾。
      without(p,section);
      list[list.length-1] = section;
      continue;
    }
    const previous = list.slice(0,at).findLast(solid);
    if (!blank(p) || !previous || previous.name === 'w:tbl') return;
    list.splice(at,1);
  }
}
/** 清理之前先记下正文后面有哪些内容。old 判断一个节点是不是用户整批清除的旧附件。 */
export function markTail(doc, blank, isFlow, old) {
  const list = bodyOf(doc).children.filter(solid), start = list.findLastIndex(isFlow);
  return start < 0 ? [] : list.slice(start).map(node => ({ node, written:!blank(node), old:old(node) }));
}
/** 旧附件拿掉以后，它前后的分节、分页和空段落一起收走，后面的版记接在落款之后。 */
export function closeGaps(doc, tail, blank) {
  const body = bodyOf(doc), present = new Set(body.children), stays = x => x.written && present.has(x.node) && !blank(x.node), removed = new Set();
  for (let i = 1; i < tail.length; i++) {
    if (stays(tail[i])) continue;
    let end = i;
    while (end < tail.length && !stays(tail[end])) end++;
    const run = tail.slice(i,end), before = tail[i-1].node, next = tail[end];
    i = end;
    const first = run.findIndex(x => x.old && x.written);
    if (first < 0) continue;
    // 旧附件前面的空行保留到第一个分页、分节为止，后面的不要。
    const left = run.filter(x => present.has(x.node)), cut = run.findIndex(x => sectionOf(x.node) || all(x.node,'w:br').some(pageBreak));
    const spaced = run.slice(0,cut < 0 ? first : Math.min(cut,first)).filter(x => present.has(x.node)).map(x => x.node);
    if (!spaced.length && next) spaced.push(...left.filter(x => !sectionOf(x.node)).slice(-1).map(x => x.node));
    // 前一节在哪里结束。它后面的各节都只装着旧附件，整节去掉。
    const breaks = [before,...left.map(x => x.node)].filter(sectionOf), [own] = breaks;
    for (const x of left) if (x.node !== own && !spaced.includes(x.node)) removed.add(x.node);
    for (const p of spaced) walk(p,n => { if (n.children) n.children = n.children.filter(c => !pageBreak(c)); });
    trailingBreak(before);
    body.children = body.children.filter(n => !removed.has(n));
    // 前后版面相同就并成一节，版记不必另起一页。版面不同时保留，由后面的内容自己起一节。
    const section = own && next && sectionOf(own);
    if (!section || !mergeSection(all(doc,'w:sectPr'),section)) continue;
    without(own,section);
    if (own !== before) body.children = body.children.filter(n => n !== own);
  }
}
// 落款或附注自己末尾带的分页符，原本是给附件另起一页用的。
function trailingBreak(p) {
  let text = false;
  const parts = [];
  walk(p,n => { if (n.name === 'w:t' && textOf(n).trim()) { text = true; parts.length = 0; } else if (pageBreak(n)) parts.push(n); });
  if (text && parts.length) walk(p,n => { if (n.children) n.children = n.children.filter(c => !parts.includes(c)); });
}
const own = n => n.name === 'w:tbl' ? all(n,'w:p') : [n];
/**
 * 抄送、印发都没有填时，版记只剩一个空框，整个去掉。填了其中一样就照来样留着。
 * keys 是段落原来的字段，由填写时记下；imprint 判断是不是版记里的字段。
 */
export function dropImprint(doc, imprint) {
  const body = bodyOf(doc), list = body.children, hosts = list.filter(n => solid(n) && own(n).some(p => p.keys?.some(imprint)));
  const hollow = n => bare(n) || n.name === 'w:p' && isPlainLine(n) && !all(n,'w:t').some(t => textOf(t).trim());
  if (!hosts.length || hosts.some(n => !hollow(n) || all(n,'w:sectPr').length || own(n).some(p => p.keys?.some(key => !imprint(key))))) return;
  const gone = new Set(hosts), line = n => n?.name === 'w:p' && !gone.has(n) && !n.keys && edged(child(n,'w:pPr')) && bare(n) && !sectionOf(n);
  // 紧挨着的空边框段是版记的分隔线。
  for (const n of hosts) for (const step of [-1,1]) for (let i = list.indexOf(n)+step; line(list[i]); i += step) gone.add(list[i]);
  body.children = list.filter(n => !gone.has(n));
}
/** 落款和日期不分在两页，也不单独占一页：正文最后一段到日期的上一段，都和下一段排在一起。中间有分页、分节的照来样。 */
export function keepClosing(doc, blank, join) {
  const list = bodyOf(doc).children, last = list.findLastIndex(n => n.filled === 'closing');
  if (last < 0) return;
  const open = n => n.name === 'w:p' && !sectionOf(n) && !all(n,'w:br').some(pageBreak);
  let from = last;
  while (from > 0 && last-from < 20 && open(list[from-1])) {
    from--;
    if (!blank(list[from]) && list[from].filled !== 'closing') break;
  }
  if (last-from < 20) for (const p of list.slice(from,last)) join(p);
}
