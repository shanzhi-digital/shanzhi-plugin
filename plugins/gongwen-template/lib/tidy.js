import { all, child, el, textOf, walk } from './xml.js';
import { containers, hasRedLine, isPlainLine } from './graphics.js';
import { setProp } from './adjust.js';
import { typeOf } from './settings.js';

// 清掉旧附件、或可选字段留空以后，原来的分节、分页和空段落没有了用处，留着只会多出空白页。
const visible = new Set([...containers,'w:tbl','w:object','w:fldChar','w:fldSimple','w:instrText','w:sym','m:oMath','m:oMathPara']);
const val = n => n?.attrs?.['w:val'];
// 网页转来的来样常带白色边框，看不见，不算。
export const edged = props => (child(props,'w:pBdr')?.children || []).some(n => n.attrs && !['none','nil',undefined].includes(val(n)) && !/^ffffff$/i.test(n.attrs['w:color'] || ''));
export const sectionOf = p => child(child(p,'w:pPr'),'w:sectPr');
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
  const styles = new Map(all(stylesDoc,'w:style').map(n => [n.attrs['w:styleId'],n])), lined = new Set(), checked = new Set();
  // 边框可能写在上级样式里：往上找到第一个写了边框的为止，查过的不再查。
  for (const id of styles.keys()) {
    const passed = [];
    let at = id;
    while (styles.has(at) && !checked.has(at)) {
      checked.add(at);
      passed.push(at);
      const props = child(styles.get(at),'w:pPr');
      if (child(props,'w:pBdr')) { if (edged(props)) lined.add(at); break; }
      at = val(child(styles.get(at),'w:basedOn'));
    }
    if (lined.has(at)) for (const x of passed) lined.add(x);
  }
  // 段落自己写了边框的，以自己的为准：写明不要边框的，样式里有也不画。
  return p => { const props = child(p,'w:pPr'); return p.name === 'w:p' && !(child(props,'w:pBdr') ? edged(props) : lined.has(val(child(props,'w:pStyle')))) && bare(p); };
}
/** 字段写好以后，原来一字一块的文字块大多空了，没有用处，去掉。 */
export function dropHollow(p) {
  const spare = r => r.name === 'w:r' && r.children.every(c => !c.attrs || c.name === 'w:rPr' || c.name === 'w:t' && !textOf(c));
  walk(p,n => {
    if (n !== p && n.name === 'w:p') return false;
    if (n.children && n.name !== 'w:r') n.children = n.children.filter(c => !spare(c));
  });
}
/** 带下划线的空格，是留给人手写的横线。 */
export const ruled = n => all(n,'w:r').some(r => textOf(r) && !['none',undefined].includes(val(child(child(r,'w:rPr'),'w:u'))));
export const bodyOf = doc => child(child(doc,'w:document'),'w:body');
const mark = n => !n.attrs || /^w:(?:bookmark|proofErr|perm|comment)/.test(n.name);
export const solid = n => n.name === 'w:p' || n.name === 'w:tbl';
/** 表格后面按规定要留一个段落。表格正好排满一页时，它会被挤到下一页，多出一张空白页，所以压到最小。 */
export function flatten(p) {
  if (child(child(p,'w:pPr'),'w:numPr')) return;
  setProp(p,el('w:snapToGrid',{'w:val':'0'}));
  setProp(p,el('w:spacing',{'w:before':'0','w:beforeAutospacing':'0','w:after':'0','w:afterAutospacing':'0','w:line':'1','w:lineRule':'exact'}));
  setProp(p,el('w:rPr',{},[el('w:sz',{'w:val':'2'})]));
}
/** 文末的空段落和空节看不见，却会把成品多撑出一页。表格后面按规定要留一个段落。merge 把一节并进后一节，并不了时返回 false。stay 判断最后一节的页眉页脚里有没有别处没有的内容，有就不动。 */
export function trimTail(doc, blank, merge, stay) {
  const list = bodyOf(doc)?.children;
  if (list?.at(-1)?.name !== 'w:sectPr') return;
  for (;;) {
    const at = list.findLastIndex(solid), p = list[at], section = p && sectionOf(p);
    if (!p) return;
    if (section) {
      if (stay?.(list.at(-1))) return;
      // 最后一节是空的，改由前一节收尾。
      const merged = merge?.(section);
      without(p,section);
      if (!merged) list[list.length-1] = section;
      continue;
    }
    const previous = list.slice(0,at).findLast(solid);
    if (!blank(p) || ruled(p) || !previous) return;
    if (previous.name === 'w:tbl') return flatten(p);
    list.splice(at,1);
  }
}
/**
 * 旧封面、旧目录、旧附件拿掉以后，一节里没有任何要留下或要填写的内容，留着就是一张空白页：整节去掉，版面设置由 hand 交给后一节。
 * written 判断一节原来有没有字。
 * 连着的几处分页也只留一处。leads 判断一段是不是自己就另起一页。
 */
export function dropBlankPages(doc, blank, hand, leads, written) {
  const body = bodyOf(doc), sections = all(doc,'w:sectPr'), empty = n => n.name === 'w:p' && idle(sectionOf(n) ? {...n,children:n.children.filter(c => c.name !== 'w:pPr')} : withoutBreaks(n),blank);
  const gone = new Set();
  let at = 0, from = 0;
  body.children.forEach((n,i) => {
    const count = all(n,'w:sectPr').length + (n.name === 'w:sectPr' ? 1 : 0);
    if (!count) return;
    const held = body.children.slice(from,i+1), next = sections[at+count];
    // 来样的第一节原来就没有字、又和后面接着排在同一页上的，空着的位置是留给红头的。
    if (n.name === 'w:p' && sectionOf(n) && next && held.every(x => mark(x) || empty(x)) && (at > 0 || typeOf(next) !== 'continuous' || written(sections[at]))) {
      hand(sections[at]);
      for (const x of held) if (!mark(x)) gone.add(x);
    }
    at += count;
    from = i+1;
  });
  body.children = body.children.filter(n => !gone.has(n));
  // fresh 表示这里已经是一页的开头，waiting 是这一页上到目前为止的空行，turned 是最近一处分页。
  const cut = (p, only) => walk(p,n => { if (n.children) n.children = n.children.filter(c => !only.has(c)); }), extra = new Set(), left = all(doc,'w:sectPr');
  let fresh = true, waiting = [], turned = null, place = 0, spare = [];
  // 换页前面的空行看不见，封面的旧文字清掉、标题变长以后却会溢出，多撑出一页空白。整页垂直居中的，空行也占位置，不动。
  const drain = () => { if (['top',undefined].includes(val(child(left[place],'w:vAlign')))) for (const x of spare) extra.add(x); spare = []; };
  for (const n of body.children) {
    if (mark(n)) continue;
    const breaks = n.name === 'w:p' ? all(n,'w:br').filter(pageBreak) : [], section = n.name === 'w:p' && sectionOf(n), hollow = empty(n);
    if (hollow && breaks.length) {
      if (fresh) {
        for (const x of waiting) extra.add(x);
        if (section) cut(n,new Set(breaks)); else extra.add(n);
      } else {
        cut(n,new Set(breaks.slice(1)));
        drain();
        turned = n;
        fresh = true;
      }
      waiting = [];
    } else if (hollow && !section) {
      (fresh ? waiting : spare).push(n);
    } else if (!hollow) {
      if (!fresh && leads(n)) drain();
      spare = [];
      // 段落自己就另起一页的，前面空着的几行、紧挨着的分页都会多占一页。
      if (fresh && leads(n)) {
        for (const x of waiting) extra.add(x);
        if (turned && empty(turned)) extra.add(turned);
      }
      fresh = breaks.length > 0 && closes(n);
      waiting = [];
      turned = fresh ? n : null;
    }
    const count = all(n,'w:sectPr').length;
    if (section && left[place+count] && typeOf(left[place+count]) !== 'continuous') drain();
    place += count;
    if (!section || !left[place] || typeOf(left[place]) === 'continuous') continue;
    // 分节本来就换页，紧挨着它前面的分页多余了。
    if (fresh && turned) {
      if (empty(turned) && turned !== n) extra.add(turned);
      else cut(turned,new Set(all(turned,'w:br').filter(pageBreak).slice(-1)));
    }
    fresh = true;
    turned = null;
    waiting = [];
  }
  body.children = body.children.filter(n => !extra.has(n));
}
// 分页写在一段文字的末尾。
export const closes = p => {
  let last = null;
  walk(p,n => { if (pageBreak(n) || n.name === 'w:t' && textOf(n).trim() || containers.includes(n.name)) last = n; });
  return !!last && pageBreak(last);
};
const withoutBreaks = p => ({...p,children:p.children.map(function strip(n) { return n.children ? {...n,children:n.children.filter(c => !pageBreak(c)).map(strip)} : n; })});
/** 清理之前先记下正文后面有哪些内容。old 判断一个节点是不是用户整批清除的旧附件，slotted 判断里面有没有要填的字段：空着的控件看上去和空段落一样。 */
export function markTail(doc, blank, isFlow, old, slotted) {
  const list = bodyOf(doc).children.filter(solid), start = list.findLastIndex(isFlow);
  return start < 0 ? [] : list.slice(start).map(node => ({ node, written:!blank(node) || slotted(node), old:old(node) }));
}
/** 旧附件拿掉以后，它前后的分节、分页和空段落一起收走，后面的版记接在落款之后。apart 判断后面的内容是不是要另起一页，如保留下来的另一个附件。merge 把一节并进后一节。 */
export function closeGaps(doc, tail, blank, apart, merge) {
  const body = bodyOf(doc), present = new Set(body.children), stays = x => x.written && present.has(x.node) && !blank(x.node), removed = new Set();
  for (let i = 1; i < tail.length; i++) {
    if (stays(tail[i])) continue;
    let end = i;
    while (end < tail.length && !stays(tail[end])) end++;
    const run = tail.slice(i,end), above = tail[i-1], before = above.node, next = tail[end];
    i = end;
    const first = run.findIndex(x => x.old && x.written);
    if (first < 0) continue;
    // 旧附件前面的空行保留到第一个分页、分节为止，后面的不要。中间没有分页的，以挨着后文的空行为准，太多的是在把后文推到页底。
    const left = run.filter(x => present.has(x.node)), breaks = x => all(x.node,'w:br').some(pageBreak) || all(x.node,'w:pageBreakBefore').length > 0, cut = run.findIndex(x => sectionOf(x.node) || breaks(x));
    const below = run.slice(run.findLastIndex(x => x.old && x.written)+1).filter(x => present.has(x.node)).map(x => x.node);
    const spaced = cut < 0 && next && below.length && below.length < 5 ? below : run.slice(0,cut < 0 ? first : Math.min(cut,first)).filter(x => present.has(x.node)).map(x => x.node);
    const split = next && apart(next.node), turned = split && [above,...run].some(breaks);
    if (!spaced.length && next) spaced.push(...left.filter(x => !sectionOf(x.node)).slice(-1).map(x => x.node));
    // 前一节在哪里结束。它后面的各节都只装着旧附件，整节去掉。
    const own = [before,...left.map(x => x.node)].find(sectionOf);
    for (const x of left) if (x.node !== own && !spaced.includes(x.node)) removed.add(x.node);
    for (const p of spaced) walk(p,n => { if (n.children) n.children = n.children.filter(c => !pageBreak(c)); });
    trailingBreak(before);
    body.children = body.children.filter(n => !removed.has(n));
    // 后面是另一个附件时，留一处分节或分页。
    if (turned && !own) {
      if (next.node.name === 'w:p') setProp(next.node,el('w:pageBreakBefore'));
      else body.children.splice(body.children.indexOf(next.node),0,el('w:p',{},[el('w:r',{},[el('w:br',{'w:type':'page'})])]));
    }
    // 前后版面相同就并成一节，版记不必另起一页。版面不同时保留，由后面的内容自己起一节。
    const section = own && next && !split && sectionOf(own);
    if (!section || !merge(section,next.node)) continue;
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
export const own = n => n.name === 'w:tbl' ? all(n,'w:p') : [n];
/** 空边框段、一串带下划线的空格，是画出来的分隔线。 */
export const separator = n => n?.name === 'w:p' && !n.keys && (edged(child(n,'w:pPr')) || ruled(n)) && bare(n) && !sectionOf(n);
/** 没有字，至多画着排版用的直线。 */
export const hollow = n => bare(n) || n.name === 'w:p' && isPlainLine(n) && !all(n,'w:t').some(t => textOf(t).trim());
// 下面两个只给以前保存的母版用：那里的版记还是来样原来的画法。现在的版记由 imprint.js 收拾。
/**
 * 抄送、印发都没有填时，版记只剩一个空框，整个去掉。填了其中一样就照来样留着。版头里的抄送不算，它下面常是红线。
 * keys 是段落原来的字段，由填写时记下；imprint 判断是不是版记里的字段，flow 是新写的正文段落。
 */
export function dropImprint(doc, imprint, flow) {
  const body = bodyOf(doc), list = body.children, from = list.findLastIndex(n => flow.has(n) || n.filled === 'closing'), hosts = list.slice(from+1).filter(n => from >= 0 && solid(n) && own(n).some(p => p.keys?.some(imprint)));
  if (!hosts.length || hosts.some(n => !hollow(n) || all(n,'w:sectPr').length || own(n).some(p => p.keys?.some(key => !imprint(key))))) return;
  const gone = new Set(hosts), line = n => !gone.has(n) && separator(n);
  // 紧挨着的是版记的分隔线。
  for (const n of hosts) for (const step of [-1,1]) for (let i = list.indexOf(n)+step; line(list[i]); i += step) gone.add(list[i]);
  body.children = list.filter(n => !gone.has(n));
}
/** 版记不分在两页：第一条线到最后一条线，各段都和下一段排在一起，排成表格的各行也是。参数同 dropImprint。 */
export function keepImprint(doc, imprint, flow, join) {
  const list = bodyOf(doc).children, body = list.findLastIndex(n => flow.has(n) || n.filled === 'closing'), mine = (n,i) => i > body && solid(n) && own(n).some(p => p.keys?.some(imprint));
  let from = list.findIndex(mine), to = list.findLastIndex(mine);
  if (body < 0 || from < 0) return;
  while (from-1 > body && separator(list[from-1])) from--;
  while (separator(list[to+1])) to++;
  if (to-from < 10) for (let i = from; i <= to; i++) {
    if (list[i].name === 'w:p') { if (i < to && !sectionOf(list[i])) join(list[i]); }
    else if (list[i].name === 'w:tbl') for (const row of all(list[i],'w:tr').slice(0,i < to ? undefined : -1)) for (const p of all(row,'w:p')) join(p);
  }
}
export const turns = n => sectionOf(n) || all(n,'w:br').some(pageBreak) || all(n,'w:pageBreakBefore').some(b => !['0','false','off'].includes(val(b)));
// 带下划线的空格、带编号的空段是留给人手写的，不算空行。
export const idle = (n, blank) => blank(n) && !turns(n) && !child(child(n,'w:pPr'),'w:numPr') && !ruled(n);
/** 从 list 里去掉 gone。去掉的段落前后都有空行时只留较多的一处，免得叠成一大片空白。 */
export function closeUp(list, gone, blank) {
  const extra = new Set(gone), loose = n => n && !turns(n) && (gone.has(n) || idle(n,blank));
  for (let i = 0; i < list.length; i++) {
    if (!loose(list[i])) continue;
    let end = i;
    while (loose(list[end])) end++;
    const groups = [[]];
    for (const n of list.slice(i,end)) if (gone.has(n)) groups.push([]); else groups.at(-1).push(n);
    const most = groups.reduce((a,b) => b.length > a.length ? b : a);
    if (groups.length > 1) for (const group of groups) if (group !== most) for (const n of group) extra.add(n);
    i = end;
  }
  return list.filter(n => !extra.has(n));
}
/**
 * 标题和正文之间的选填项（副标题等）留空时，单独成段的整段去掉，不留一行空白。没写的附注同样去掉。
 * 文号、日期常在印发时才定，留着空行等人补。
 */
export function dropUnfilled(doc, blank, flow) {
  const body = bodyOf(doc), list = body.children, start = list.findLastIndex(n => n.keys?.includes('title')), end = list.findIndex(n => flow.has(n));
  const last = list.findLastIndex(n => solid(n) && !hollow(n)), note = n => n.keys?.length && n.keys.every(key => /^note(?:_|$)/.test(key));
  // 两张表格之间、表格和文末之间按规定要有一个段落。
  const needed = i => list[i-1]?.name === 'w:tbl' && list[i+1]?.name !== 'w:p';
  const gone = new Set(list.filter((n,i) => n.keys && !turns(n) && !needed(i) && !n.keys.some(key => /^(?:doc_no|date)$/.test(key)) && (start >= 0 && i > start && i < end && blank(n) || note(n) && (blank(n) || i > last && hollow(n) && !hasRedLine(n)))));
  // 文末的附注去掉以后，它上面的分隔线也没有了用处，边框、下划线、图形画的都一样。
  const line = n => separator(n) || n.name === 'w:p' && !n.keys && !bare(n) && hollow(n) && !hasRedLine(n) && !turns(n);
  for (const n of [...gone]) for (let i = list.indexOf(n)-1; i > last && line(list[i]); i--) gone.add(list[i]);
  if (gone.size) body.children = closeUp(list,gone,blank);
}
/** 来样靠一长串空行把版记推到页底，换了正文以后常被推到下一页。正文到版记之间连着的空行太多时只留几行。分页以后、最后一处填写内容以后的不动。 */
export function trimRuns(doc, blank, flow) {
  const body = bodyOf(doc), list = body.children, gone = new Set(), from = list.findLastIndex(n => flow.has(n))+1, turn = list.findIndex((n,i) => i >= from && solid(n) && turns(n));
  const until = list.slice(0,turn < 0 ? list.length : turn).findLastIndex(n => solid(n) && own(n).some(p => p.keys));
  for (let i = from; from > 0 && i < until; i++) {
    let end = i;
    while (end < until && idle(list[end],blank)) end++;
    if (end-i > 6) for (const n of list.slice(i+3,end)) gone.add(n);
    i = Math.max(i,end);
  }
  body.children = list.filter(n => !gone.has(n));
}
/** 分页前面的空行看不见，封面标题变长以后却会把分页挤到下一页，多出一页空白。上下居中的一节，空行影响位置，不动。 */
export function trimCover(doc, blank, flow, longer) {
  const body = bodyOf(doc), list = body.children, gone = new Set(), start = list.findIndex(n => flow.has(n)), title = list.findIndex(n => n.keys?.includes('title')), closing = list.findIndex((n,i) => i > title && n.filled === 'closing');
  // 封面上标题多占的几行，从标题和落款之间的空行里扣，落款才不会被挤到下一页。
  if (title >= 0 && closing > title && closing < start && list.slice(closing,start).some(n => solid(n) && turns(n))) {
    const spare = list.slice(title+1,closing).filter(n => n.name === 'w:p' && idle(n,blank));
    for (const n of spare.slice(0,Math.max(0,Math.min(longer(list[title]),spare.length-1)))) gone.add(n);
  }
  list.slice(0,Math.max(0,list.findIndex(n => flow.has(n)))).forEach((n,i) => {
    if (!solid(n) || !turns(n) || !blank(n)) return;
    const section = sectionOf(n);
    if (section && (val(child(section,'w:type')) === 'continuous' || child(section,'w:vAlign'))) return;
    for (let k = i-1; k >= 0 && solid(list[k]) && idle(list[k],blank); k--) gone.add(list[k]);
  });
  body.children = list.filter(n => !gone.has(n));
}
/** 落款和日期不分在两页，也不单独占一页：正文最后一段到日期的上一段，都和下一段排在一起。中间有分页、分节的照来样。 */
export function keepClosing(doc, blank, flow, join) {
  const list = bodyOf(doc).children, body = list.findLastIndex(n => flow.has(n));
  let last = list.findLastIndex(n => n.filled === 'closing');
  // 落款排成表格的，只认紧跟在正文后面的那一张。附件里的回执、申请表也有日期栏，不算。
  if (last < 0 && body >= 0) last = list.findIndex((n,i) => i > body && solid(n) && !blank(n));
  // 封面上的日期在正文前面，不和标题排在一起。
  if (last >= 0 && last < list.findIndex(n => flow.has(n))) return;
  if (last < 0 || list[last].filled !== 'closing' && !(list[last].name === 'w:tbl' && all(list[last],'w:p').some(p => p.filled === 'closing'))) return;
  // 各行也不分开。
  if (list[last].name === 'w:tbl') for (const row of all(list[last],'w:tr').slice(0,-1)) for (const p of all(row,'w:p')) join(p);
  // 段落之间的书签、校对标记不占地方，跳过去。
  const open = n => mark(n) || n.name === 'w:p' && !sectionOf(n) && !all(n,'w:br').some(pageBreak);
  const reach = stop => {
    let from = last;
    while (from > 0 && last-from < 20 && open(list[from-1])) if (!mark(list[--from]) && stop(list[from])) break;
    return from;
  };
  // 正文和落款之间可能夹着联系人等栏目，一直连到正文。连不到时至少连上前面有字的一段。
  const near = reach(n => flow.has(n)), from = flow.has(list[near]) ? near : reach(n => !blank(n) && n.filled !== 'closing');
  if (last-from < 20) for (const p of list.slice(from,last)) if (!mark(p)) join(p);
  // 单位和日期写在同一段里、用换行隔开的，这一段也不从中间断开。
  for (const n of list.slice(0,last+1)) if (n.filled === 'closing' && all(n,'w:br').length) join(n,'w:keepLines');
}
