import { all, child, el, walk } from './xml.js';
import { setProp } from './adjust.js';
import { sectionWidth } from './format.js';
import { across, columnsOf, edgesOf, evenOut, joinPages, lendPages, paged, readPages, sectionsOf, shownIn, writeSection } from './settings.js';
import { bodyOf, breakAt, flatten } from './tidy.js';

// 正文部分从空的开始写：按 regions.js 读出来的顺序，把有主的东西一样一样放进去，每样前面隔几行、是不是另起一页都是定好的。来样里没人认领的不会进来。
const without = (root, test) => walk(root,n => { if (n.children) n.children = n.children.filter(c => !test(c)); });
/** 分节、分页都由这里统一安排，段落自己带的去掉。字中间的分页照来样。 */
function plain(p, leads) {
  const props = child(p,'w:pPr'), { edges } = breakAt(p);
  if (props) props.children = props.children.filter(n => n.name !== 'w:sectPr' && n.name !== 'w:pageBreakBefore');
  without(p,n => edges?.has(n));
  if (leads(p)) setProp(p,el('w:pageBreakBefore',{'w:val':'0'}));
  return p;
}
/** 只当空行用的段落：字、图形都不要。 */
function blankLine(p, leads) {
  without(p,n => n.name === 'w:r' || n.name === 'w:hyperlink' || n.name === 'mc:AlternateContent');
  if (Number(child(child(child(p,'w:pPr'),'w:numPr'),'w:numId')?.attrs['w:val']) > 0) setProp(p,el('w:numPr',{},[el('w:ilvl',{'w:val':'0'}),el('w:numId',{'w:val':'0'})]));
  return plain(p,leads);
}
const thin = () => { const p = el('w:p'); flatten(p); return p; };
/** 表格只留有主的几行和几段。竖着合并的格子，第一格去掉了的由下一格起头。 */
function fillTable(table, { rows, cells, inner }) {
  const merges = new Map(), open = new Map(), at = row => { let x = Number(child(child(row,'w:trPr'),'w:gridBefore')?.attrs['w:val']) || 0; return row.children.filter(n => n.name === 'w:tc').map(cell => { const props = child(cell,'w:tcPr'), from = x; x += Number(child(props,'w:gridSpan')?.attrs['w:val']) || 1; return [from,child(props,'w:vMerge')]; }); };
  for (const row of table.children.filter(n => n.name === 'w:tr')) for (const [x,merge] of at(row)) {
    if (merge && merge.attrs['w:val'] !== 'restart' && open.has(x)) merges.set(merge,open.get(x));
    else if (merge) { open.set(x,merge); merges.set(merge,merge); } else open.delete(x);
  }
  table.children = table.children.filter(n => n.name !== 'w:tr' || rows.includes(n));
  const begun = new Set();
  for (const row of rows) for (const [,merge] of at(row)) if (merge && !begun.has(merges.get(merge))) { merge.attrs['w:val'] = 'restart'; begun.add(merges.get(merge)); }
  for (const [cell,list] of cells) {
    cell.children = [...cell.children.filter(n => n.name === 'w:tcPr'),...list];
    if (list.at(-1)?.name !== 'w:p') cell.children.push(el('w:p'));
  }
  for (const [nested,part] of inner) fillTable(nested,part);
}
const gridWidth = table => all(child(table,'w:tblGrid'),'w:gridCol').reduce((sum,n) => sum+(Number(n.attrs['w:w']) || 0),0);
const unpin = props => { if (props) props.children = props.children.filter(n => n.name !== 'w:tblpPr' || n.attrs['w:vertAnchor'] === 'text'); };
/**
 * 正文只有一节，版面照新正文所在的那一节。前面单独一页的封面、后面保留下来的附件，照来样各自成节；纸张方向不同的不并，分栏不同的接着排。
 * pages 里 numbered 判断页眉页脚有没有页码，matter 返回里面不能丢的内容（第二个参数为真时只要字段），even 表示奇偶页不同，cleared 表示标题前面清掉过内容。
 * typed 表示来样第一页的页码是打在正文里的：第一节没有页脚，看上去第一页也有页码，借来的页脚第一页照样显示。
 * 返回前后两节的页眉页脚各有内容、只好丢下的有几处。
 */
export function assemble(main, parts, leads, { numbered, matter, even, cleared, typed }) {
  const body = bodyOf(main), sections = sectionsOf(main), pages = readPages(sections), index = part => sections.indexOf(part.section);
  const groups = [];
  for (const part of parts) {
    const last = groups.at(-1)?.at(-1), turned = last && (across(part.section) !== across(last.section) || part.turn && part.section !== last.section);
    // 正文分栏的，落款照来样不分栏；落款那一节分栏的，照正文。
    const [now,was] = last ? [part,last].map(x => columnsOf(x.section)) : [];
    if (last && !turned && (now === was || now > was && groups.some(g => g.some(x => x.host)))) groups.at(-1).push(part);
    else groups.push(Object.assign([part],{type:turned ? 'nextPage' : last && 'continuous'}));
  }
  const hosted = groups.findIndex(g => g.some(x => x.host)), lost = new Set();
  // 字段要在第一页就看得到：正文写得短，后面几页不一定有。
  const says = x => new Set([...shownIn(x,even).map(id => matter(id)),...shownIn(x,even,true).map(id => matter(id,true))].filter(Boolean));
  let done = -1;
  groups.forEach((g,i) => {
    const from = index(g[0]), to = index(g.at(-1)), base = (g.find(x => x.host) || g[0]).section, front = !i || g.some(x => x.titled);
    let now = {...pages[from]};
    // 前面空出来的一节去掉了：从它写的那一页数起。从 0 数起的是不显示页码的封面，去掉以后从 1 数。
    const before = pages.slice(done+1,from).findLast(x => x.num['w:start'] !== undefined);
    if (before && now.num['w:start'] === undefined && paged(before,numbered) && paged(now,numbered)) now.num = {...now.num,'w:start':String(Math.max(1,Number(before.num['w:start']) || 0))};
    const join = (k, spare) => {
      const next = pages[k], joined = joinPages(now,next,numbered,{spare,front}), ways = [...joined ? [joined,evenOut(joined)] : [],lendPages(now,next,numbered,spare)], kept = way => [...says(now),...spare ? [] : says(next)].every(text => says(way).has(text));
      const best = ways.find(kept) || ways[0];
      for (const text of [...says(now),...spare ? [] : says(next)]) if (!says(best).has(text)) lost.add(text);
      now = best;
    };
    for (let k = from+1; k <= to; k++) if (across(sections[k]) === across(base) && g.some(x => x.section === sections[k] || x.host && x.spans.has(sections[k]))) join(k,false);
    // 只有清掉的附件那一节写了页码时，页码留给正文用。横排的页码是按横排的宽度摆的，不借。
    if (i === groups.length-1) for (let k = to+1; k < sections.length && !paged(now,numbered); k++) if (across(sections[k]) === across(base) && numbered(pages[k].refs.get('w:footerReference default'))) join(k,true);
    if (typed && !from && now.titled && !pages[0].titled) now = evenOut(now);
    done = to;
    // 前面接着排、现在另起一页的，要写明。
    if (g.type === 'continuous') now.type = 'continuous';
    else if ((i || from) && now.type === 'continuous' || cleared && i <= hosted && /^(?:odd|even)Page$/.test(now.type)) Object.assign(now,{type:'nextPage',stated:true});
    Object.assign(g,{pages:now,base});
  });
  // 后一节只放版记、只有它带页码的，正文写长以后第二页也要有页码。后一节是保留下来的附件时，正文没有页码是来样的意思。
  const after = groups[hosted+1];
  if (hosted >= 0 && after && !after.some(x => x.region === 'other')) groups[hosted].pages = lendPages(groups[hosted].pages,after.pages,numbered);
  // 页码从头连续数。来样后面几节常写着从第几页起，前面的内容换掉以后就对不上了。前面还有封面的，正文第一页写着 0 就改成 1。
  const opening = paged(pages[0],numbered) ? pages[0].num['w:start'] : undefined;
  groups.forEach((g,i) => {
    const { num, titled } = g.pages, start = Number(num['w:start']);
    if (i === hosted && i > 0 && start === 0 && !titled) g.pages.num = {...num,'w:start':'1'};
    else if (i > Math.max(hosted,0) || start > 1) { const {'w:start':_,...rest} = num; g.pages.num = !i && index(g[0]) === 0 && opening !== undefined ? {...rest,'w:start':opening} : rest; }
  });
  const out = [], edges = edgesOf(sections);
  groups.forEach((g,i) => {
    g.forEach((part,k) => {
      const { node, table } = part, gap = part.gap.map(p => blankLine(p,leads));
      if (table) { fillTable(node,table); for (const p of all(node,'w:p')) plain(p,leads); } else plain(node,leads);
      // 按页面定位的整幅表格，上面的字长短一变就会压上去，改成跟着文字排。
      if (table && !['head','imprint'].includes(part.region) && gridWidth(node) > sectionWidth(part.section)*0.7) unpin(child(node,'w:tblPr'));
      if (part.rule) setProp(node,el('w:pBdr',{},[el('w:bottom',part.rule)]));
      // 表格不能自己另起一页，两张表格挨着会连成一张，都要隔一个段落。
      if (node.name === 'w:tbl' && !gap.length && (part.turn && k || out.at(-1)?.name === 'w:tbl')) gap.push(thin());
      if (part.turn && k) setProp(gap[0] || node,el('w:pageBreakBefore'));
      if (k) out.push(...part.foot.map(p => blankLine(p,leads)));
      // 浮动的表格跟着它后面一段走，后面一段另起一页的，要先隔一个段落。
      if (part.turn && k && child(child(out.at(-1),'w:tblPr'),'w:tblpPr')) out.push(thin());
      out.push(...gap,node);
    });
    out.push(...(groups[i+1]?.[0].foot || []).map(p => blankLine(p,leads)));
    const section = writeSection(g.base,g.pages,groups[i-1]?.pages,pages[sections.indexOf(g.base)],edges);
    if (i < groups.length-1) { const p = thin(); child(p,'w:pPr').children.push(section); out.push(p); }
    else { if (out.at(-1)?.name === 'w:tbl') out.push(thin()); out.push(section); }
  });
  body.children = out;
  return lost.size;
}
