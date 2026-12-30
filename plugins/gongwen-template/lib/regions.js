import { all, child, el, textOf, walk } from './xml.js';
import { MAIN } from './ooxml-parser.js';
import { border, containers, hasImage, hasRed, hasRedLine, hasShape, isPicture, sizeOf, strokes } from './graphics.js';
import { setProp } from './adjust.js';
import { isRed, sectionWidth, textWidth } from './format.js';
import { continued } from './blocks.js';
import { across, sectionsOf, turnsPage } from './settings.js';
import { bodyOf, breakAt, counted, edged, hollow, idle, own, ruled, sectionOf, solid, turns } from './tidy.js';

// 来样分成几个区域，每个区域先说清拥有哪些东西：几行字、几条线、在页面什么位置。来样怎么画的，都在这里认；写成品时只看读出来的结果，不再问来样是怎么画的。
const val = n => n?.attrs['w:val'], keys = /^(?:cc|print_info|copies)$/;
export const imprinted = b => keys.test(b.role) || b.disposition === 'FIELD' && b.slots.some(s => keys.test(s.key));
const visible = n => n && !['none','nil',undefined].includes(val(n)) && n;
export const rowsOf = table => table.children.filter(n => n.name === 'w:tr'), cellsOf = row => row.children.filter(n => n.name === 'w:tc');
// 一整行横线字符是打出来的线，不是字。
const typed = text => /^\s*(?:[—–―─━_＿－=-]\s*){8,}$/.test(text);
// 有字的，或者空着等人填的。
const used = b => !!b && (b.disposition === 'FIELD' || !!b.text.trim() && !typed(b.text));
/** 大半行字带着下划线的，下划线就是线。返回这些带下划线的字。 */
function underlined(p) {
  const runs = p.name === 'w:p' ? all(p,'w:r').filter(r => textOf(r)) : [], under = runs.filter(r => visible(child(child(r,'w:rPr'),'w:u'))), long = list => list.reduce((n,r) => n+textOf(r).length,0);
  return long(under) < long(runs)/2 ? [] : under;
}
const dated = /^\s*(?:[\dXx×〇○零一二三四五六七八九]\s*){2,4}[^年]{0,4}年/;

/** 一段大约多高，单位是二十分之一磅。只用来分清线在哪一行的上面、哪一行的下面。 */
function heightOf(p, { paragraph, setting }, section) {
  const f = paragraph(p), space = setting(p,'w:spacing')?.attrs || {}, grid = child(section,'w:docGrid')?.attrs, line = Number(f.line) || 240, rows = Math.max(1,Math.ceil((f.indent+textWidth(f.text.trim(),f.size))/sectionWidth(section)-0.05));
  // 空行的字号写在段落标记上。
  const around = (Number(space['w:before']) || 0)+(Number(space['w:after']) || 0), size = !f.text.trim() && Number(val(child(child(child(p,'w:pPr'),'w:rPr'),'w:sz')))/2 || f.size;
  if (/^(?:exact|atLeast)$/.test(space['w:lineRule'])) return around+rows*line;
  return around+rows*line/240*Math.max(size*26,/^lines/.test(grid?.['w:type']) && Number(grid['w:linePitch']) || 0);
}
/** 表格一格某一边的线。格里没写的看这一行、整张表和表格样式。 */
function edgeOf(table, row, cell, side, inner, styles) {
  const layers = [child(child(cell,'w:tcPr'),'w:tcBorders'),child(child(row,'w:tblPrEx'),'w:tblBorders'),child(child(table,'w:tblPr'),'w:tblBorders')], seen = new Set();
  for (let id = val(child(child(table,'w:tblPr'),'w:tblStyle')); id && !seen.has(id); id = val(child(styles.get(id),'w:basedOn'))) { seen.add(id); layers.push(child(child(styles.get(id),'w:tblPr'),'w:tblBorders')); }
  for (const [i,layer] of layers.entries()) { const n = child(layer,i ? inner : side); if (n) return visible(n); }
}
// 附注的写法：整行括在括号里，或者「公开方式：」这样开头。只看写了什么，归在哪一类都算。
const remark = /^\s*(?:[（(][^（）()]+[）)]\s*$|[^：:，。]{2,12}[：:])/;
/**
 * 版记：抄送、印发机关和日期，连同隔开它们的线。线可以是表格边框、段落边框、画上去的直线、扁图片、带下划线的空格，也可以几条合成一个图形；可以按段落摆，也可以按页面摆。
 * rows 是从上到下的各行，每行几格、每格几段；lines[i] 是第 i 行上面那条线，最后一条在最下面。bottom 表示来样把它放在页底。
 * nodes 和 marks 是归版记所有、写成品时要从原处拿走的段落、表格和图形；lost 是没法归到哪一行的线有几条。认不出来的返回 null。
 */
export function readImprint(main, blocks, formatter, stylesDoc, atBottom) {
  const list = bodyOf(main).children, byNode = new Map(blocks.map(b => [b.node,b])), top = p => list.findIndex(n => n === p || n.name === 'w:tbl' && all(n,'w:p').includes(p));
  const written = n => (n.name === 'w:p' ? [n] : all(n,'w:p')).map(p => byNode.get(p)).filter(used), stays = n => written(n).some(b => b.disposition !== 'REMOVE');
  // 版头里的抄送不算：要在正文后面，没有正文的要在标题后面。两样都没有的分不出前后，只从印发一行认起。
  const flow = blocks.findLastIndex(b => b.disposition === 'FLOW'), start = flow < 0 ? blocks.findLastIndex(b => b.slots.some(s => s.key === 'title')) : flow;
  const at = blocks.slice(start+1).filter(b => b.part === MAIN && !b.box && b.text.trim() && imprinted(b) && (start >= 0 || b.slots.some(s => s.key === 'print_info'))).map(b => top(b.node));
  // 挨着的才是一块：隔着附件的抄报、抄送不和印发一行算在一起。
  const core = at.findLast(i => written(list[i] || {}).some(b => b.slots.some(s => s.key === 'print_info'))) ?? at.at(-1), near = at.filter(i => Math.abs(i-core) <= 12);
  let from = Math.min(...near), to = Math.max(...near);
  const last = top(blocks[start]?.node);
  if (!at.length || from < 0) return null;
  // 上面紧挨着的「抄报」「主题词」、清掉的带下划线的一行，下面紧跟着的「共印几份」、清掉的印发机关，也是版记的一行，线常画在那一段上。
  for (let i = from-1; i > last && list[from].name === 'w:p' && from-i < 8 && list[i]?.name === 'w:p' && written(list[i]).length && !turns(list[i]); i--) if (/^\s*(?:[主抄分报印]?\s*[送报发]|主\s*题\s*词)\s*[:：]/.test(written(list[i])[0].text) || !stays(list[i]) && underlined(list[i]).length) from = i;
  // 「信息公开选项：」这样贴着版记、离上面的落款隔着几行空的，跟着版记走，不留在落款下面。
  const bare = n => n?.name === 'w:p' && !written(n).length && !turns(n) && !all(n,'w:drawing').length && !all(n,'w:pict').length, hug = bare(list[from-1]) ? from-2 : from-1;
  if (hug > last && list[hug].name === 'w:p' && written(list[hug]).length && stays(list[hug]) && !turns(list[hug]) && !written(list[hug]).some(closes) && [1,2,3].every(k => bare(list[hug-k]))) from = hug;
  for (let i = to+1, n; list[to].name === 'w:p' && to-from < 6 && (n = list[i]) && !turns(list[to]); i++) if (written(n).length && n.name === 'w:p' && (!stays(n) || /^\s*[（(]?\s*共\s*印/.test(written(n)[0].text)) && !written(n)[0].drop) to = i; else if (solid(n)) break;
  const nodes = list.slice(from,to+1).filter(solid), section = list.slice(to).map(n => n.name === 'w:sectPr' ? n : n.name === 'w:p' && sectionOf(n)).find(Boolean), width = sectionWidth(section);
  if (nodes.slice(0,-1).some(turns)) return null;
  const rows = nodes.flatMap(n => n.name === 'w:tbl' ? rowsOf(n).map(row => ({row,table:n})) : written(n).length ? [{row:n}] : []);
  // 整张大表格里顺带有一两行版记的，不是版记。
  if (rows.filter(({row,table}) => table && stays(row) && !written(row).some(imprinted)).length > 2) return null;
  const spare = n => n && n.name !== 'w:sectPr' && (!solid(n) || n.name === 'w:p' && !written(n).length && !turns(n));
  let below = to+1;
  while (spare(list[below])) below++;
  const begin = flow < 0 ? list.slice(0,from).findLastIndex(n => written(n).length) : top(blocks[flow].node)+1, { lines, talls, marks, paged, sides, lost } = readLines(list.slice(Math.max(0,begin),below),rows,blocks.filter(b => b.disposition === 'FLOW').map(b => b.node),formatter,section,stylesDoc);
  // 前面的空行。画着线的那几段，线归版记以后也是空行。用户要在那一行填内容的不是。
  const empty = n => !solid(n) || n.name === 'w:p' && !turns(n) && !written(n).some(b => b.disposition === 'FIELD') && (idle(n,hollow) || marks.has(n) || spare(n) && all(n,'w:r').flatMap(r => r.children).some(c => marks.has(c)));
  let above = from;
  while (above > 0 && empty(list[above-1])) above--;
  while (below > to+1 && !empty(list[below-1])) below--;
  const blanks = list.slice(above,from).filter(solid), before = list[above-1], pushed = from => { let i = from; while (i > 0 && empty(list[i-1])) i--; return list.slice(i,from).filter(solid).length; }, alone = before?.name === 'w:p' && !!turns(before) && hollow(before), note = before?.name === 'w:p' && !blanks.length && written(before).some(b => remark.test(b.text));
  // 浮动的、按页面摆线的、靠一长串空行推下去的（中间可以隔着一行附注）、自己另起一页的，都是要放在页底。atBottom 是画出来量到的：正文正好写到那里，文件里没有写明。
  const bottom = atBottom || paged || alone || pushed(note ? above-1 : from) > 4 || nodes.some(n => child(child(n,'w:tblPr'),'w:tblpPr') || child(child(n,'w:pPr'),'w:framePr'));
  const own = new Set([...(bottom ? blanks : []),...[...marks].filter(n => n.name === 'w:p' && !written(n).length && !turns(n)),...nodes,...list.slice(to+1,below).filter(solid)]);
  // 一格里写了几段的，一段算一行：抄送没填时才好只去掉那一段。
  const split = [], edges = [];
  for (const [i,{row,table}] of rows.entries()) {
    const cells = readCells(row,table,byNode,formatter,width), [only] = cells, height = heightBetween(row,lines[i],lines[i+1],talls[i]), parts = cells.length === 1 && only.paras.length > 1 ? only.paras.map(p => [{...only,paras:[p],ends:only.ends?.p === p ? only.ends : undefined}]) : [cells];
    edges[split.length] = lines[i];
    for (const part of parts) split.push({ cells:part, stays:stays(row), height:parts.length > 1 ? 0 : height, tight:!table && height < talls[i] });
  }
  edges[split.length] = lines[rows.length];
  // 段落自己的边框外面留着的空白，写成表格以后还留在表格上面。
  const first = rows[0].row, outside = first.name === 'w:p' && marks.has(first) ? Number(formatter.setting(first,'w:spacing')?.attrs['w:before']) || 0 : 0;
  return { rows:split, lines:edges, outside, sides, bottom, width, section, place:from, nodes:own, marks, lost, ending:nodes.at(-1).name === 'w:p' ? sectionOf(nodes.at(-1)) : undefined };
}
/** 一行有多高：表格里写明的照写明的，两条线的间距和字高不一样的照线的间距。和字一样高的不用写。 */
function heightBetween(row, upper, lower, tall) {
  const own = Number(val(child(child(row,'w:trPr'),'w:trHeight'))) || 0, gap = upper && lower && upper.from === lower.from ? Math.round(lower.y-upper.y) : 0;
  return own || (gap < tall*0.9 || gap > tall*1.15 && gap < tall*3 ? gap : 0);
}
/** 一行里有几格，每格留下哪几段、占多宽。印发机关和日期分写在两格里的合成一格：填的时候是一项内容。 */
function readCells(row, table, byNode, formatter, width) {
  const paras = n => n.name === 'w:p' ? [n] : all(n,'w:p'), kept = n => paras(n).filter(p => { const b = byNode.get(p); return used(b) && b.disposition !== 'REMOVE'; });
  const cells = row.name === 'w:p' ? [row] : cellsOf(row), at = cells.findIndex(c => kept(c).some(p => byNode.get(p).slots.some(s => s.key === 'print_info')));
  if (at < 0) return table ? cells.map(c => ({paras:kept(c),share:share(c,row,table)})) : [{paras:kept(row),share:1}];
  const line = kept(cells[at]).find(p => byNode.get(p).slots.some(s => s.key === 'print_info')), text = byNode.get(line).text, names = dated.test(text) && cells[at-1] ? paras(cells[at-1]).filter(p => byNode.get(p)?.text.trim()) : [];
  const joined = names.length > 0 && names.every(p => byNode.get(p).disposition === 'REMOVE');
  if (!joined && cells.filter(c => kept(c).length).length > 1) return cells.map(c => ({paras:kept(c),share:share(c,row,table)}));
  return [{paras:kept(cells[at]),share:1,ends:{p:line,...(byNode.get(line).slots.every(s => keys.test(s.key)) ? endsOf(joined ? names[0] : line,joined ? byNode.get(names[0]).text+'　　　'+text : text,joined,formatter,width) : {})}}];
}
const share = (cell, row, table) => {
  const size = c => { const w = child(child(c,'w:tcPr'),'w:tcW')?.attrs; return w?.['w:type'] !== 'auto' && Number(w?.['w:w']) || Number(val(child(child(c,'w:tcPr'),'w:gridSpan'))) || 1; };
  return size(cell)/cellsOf(row).reduce((n,c) => n+size(c),0);
};
/** 印发机关靠左、日期靠右的一行，两头各空多少。整行居中或靠右、中间用一长串空格隔开的，看上去也是一左一右。不是这样排的返回空。 */
function endsOf(p, text, joined, { paragraph }, width) {
  const f = paragraph(p), spread = ['center','right'].includes(f.align) && !joined && !all(p,'w:br').length && /\S\s{3,}[^\s年]{2,4}\s*年/.test(text);
  if (!/年.*月/.test(text) || !joined && f.align !== 'left' && !spread) return {};
  // 开头的空格留在原处，不另算缩进：后面要按字数找填写的位置，删掉会错开。
  const own = Math.max(0,f.left+f.first), lead = own+textWidth(/^\s*/.exec(text)[0],f.size), side = spread ? Math.max(0,Math.round((width-textWidth(text.trim(),f.size))/(f.align === 'center' ? 2 : 1))) : 0;
  return spread ? { left:side, right:f.align === 'right' ? 0 : side } : { left:own, right:lead > 0 ? f.size*20 : 0 };
}
function readLines(nodes, rows, old, formatter, section, stylesDoc) {
  const found = [], paged = [], mids = [], talls = [], marks = new Set(), sides = {}, page = child(section,'w:pgSz')?.attrs, margin = child(section,'w:pgMar')?.attrs, styles = new Map(all(stylesDoc,'w:style').map(n => [n.attrs['w:styleId'],n]));
  // 从上往下估算各行和各条线的高度。按页面摆的线没法和行比高低，另放。
  const look = (p, start) => walk(p,n => {
    if (!containers.includes(n.name)) return;
    const lines = hasRedLine(n) ? [] : strokes(n);
    if (lines.length) marks.add(n);
    for (const line of lines) if (line.from) paged.push({...line,y:line.y+(line.from === 'margin' ? Number(margin?.['w:top']) || 0 : 0)}); else found.push({...line,y:line.y+start});
    return false;
  });
  const order = rows.map(x => x.row);
  let y = 0, last;
  for (const node of nodes) for (const part of node.name === 'w:tbl' ? rowsOf(node) : solid(node) ? [node] : []) {
    const start = y, row = order.includes(part), cells = part.name === 'w:p' ? [] : cellsOf(part), columns = cells.length ? cells.map(c => all(c,'w:p')) : [[part]];
    y += Math.max(0,...columns.map(c => c.reduce((sum,p) => sum+heightOf(p,formatter,section),0)));
    if (row) { mids.push((start+y)/2); talls.push(y-start); }
    for (const p of columns.flat()) look(p,start);
    if (cells.length && row) {
      const i = rowsOf(node).indexOf(part), end = i === rowsOf(node).length-1, edge = (side, inner = side) => edgeOf(node,part,cells[side === 'w:right' ? cells.length-1 : 0],side,inner,styles);
      const upper = edge('w:top',i ? 'w:insideH' : 'w:top'), lower = edge('w:bottom',end ? 'w:bottom' : 'w:insideH');
      if (upper) found.push({y:start,attrs:upper.attrs});
      if (lower) found.push({y,attrs:lower.attrs});
      for (const side of ['w:left','w:right']) sides[side] ||= edge(side)?.attrs;
    }
    const borders = part.name === 'w:p' && (row || hollow(part)) && formatter.setting(part,'w:pBdr'), drawn = borders && edged({children:[borders]}) && JSON.stringify(borders);
    if (drawn) {
      // 上下两段边框一样时合成一个框，中间只在写明时才有线。
      const joined = drawn === last?.drawn, upper = visible(child(borders,joined ? 'w:between' : 'w:top')), lower = visible(child(borders,'w:bottom'));
      if (joined && last.line) found.splice(found.indexOf(last.line),1);
      if (upper) found.push({y:start,attrs:upper.attrs});
      last = {drawn,line:lower && {y,attrs:lower.attrs}};
      if (lower) found.push(last.line);
      marks.add(part);
      continue;
    }
    last = undefined;
    // 一串带下划线的空格、一串横线字符也是线。
    if (part.name === 'w:p' && (hollow(part) && ruled(part) || typed(all(part,'w:t').map(textOf).join('')))) { found.push({y,attrs:border()}); marks.add(part); }
  }
  // 有的来样把线挂在旧正文上，按页面摆到页底。
  if (!found.length && !paged.length) for (const p of old) if (all(p,'wp:positionV').some(n => n.attrs.relativeFrom === 'page')) look(p,0);
  const lines = [], put = (i, line) => { if (!lines[i] || Number(line.attrs['w:sz']) > Number(lines[i].attrs['w:sz'])) lines[i] = line; };
  // 画到页面外面去的看不见，不算。各行上下正好都有一条的，按先后对上就行，不用估得很准。
  const seen = found.filter(line => line.y < y+1500).sort((a,b) => a.y-b.y).filter((line,i,list) => !i || line.y-list[i-1].y > 60);
  // 行高是估的，两条线落在同一处时，前一条是上面那一行的：上面空着就往上让一格。
  const spots = seen.map((line,i) => seen.length === rows.length+1 ? i : mids.filter(m => m < line.y).length);
  for (let i = spots.length-2; i >= 0; i--) if (spots[i] === spots[i+1] && spots[i] > 0 && spots[i-1] !== spots[i]-1) spots[i]--;
  seen.forEach((line,i) => put(spots[i],line));
  // 按页面摆的从上到下均匀分给各处；只有一条的，挨着页底的在最下面。
  const low = Number(page?.['w:h'])-(Number(margin?.['w:bottom']) || 0)-300;
  paged.sort((a,b) => a.y-b.y).forEach((line,i) => put(paged.length > 1 ? Math.round(i*rows.length/(paged.length-1)) : line.y > low ? rows.length : 0,line));
  for (const [i,p] of order.entries()) {
    const under = underlined(p);
    if (!under.length) continue;
    for (const r of under) marks.add(child(child(r,'w:rPr'),'w:u'));
    lines[i+1] ||= {attrs:border()};
  }
  return { lines, talls, marks, sides, paged:paged.length > 0, lost:Math.max(0,seen.length+paged.length-lines.filter(Boolean).length) };
}

// 以下读版记以外的部分：哪些东西有主。写母版时从空的开始，只搬这里列出来的，没人认领的不进去。
const mm = 36000, closes = b => /^(?:signer|date)$/.test(b.role) || b.slots.some(s => /^(?:signer|date)$/.test(s.key));
const stays = b => b.disposition === 'FIELD' || b.disposition === 'KEEP' && !!b.text.trim();
// 跟着落款走、不另起一页的：落款、日期、附注、版记。
const tailing = b => closes(b) || /^(?:note|cc|print_info|copies|page)$/.test(b.role) || b.slots.length > 0 && b.slots.every(s => /^(?:signer|date|note|cc|print_info|copies)(?:_|$)/.test(s.key));
/** 只有图片、又都不保留的图形。图片里和线条、文本框组合在一起的不算。 */
export function unwanted(n, approved) {
  const refs = [];
  walk(n,c => { if (c.imageId) refs.push(c.imageId); });
  return (refs.length > 0 && !hasShape(n) || isPicture(n)) && !refs.some(id => approved.has(id)) && !all(n,'w:txbxContent').length;
}
const holdsImage = (c, approved) => { let kept = false; walk(c,n => { if (n.imageId && approved.has(n.imageId)) kept = true; }); return kept; };
const piece = /^(?:wps:wsp|v:(?:line|shape|rect|roundrect|oval))$/;
/**
 * 说不出用途的图形，写母版时去掉：流程图、示意图、打勾的方框、随手画的线、字已经清掉的批注框、没勾选的图片。
 * 有用途的只有这几样：红头里的线和红色的图形；挨着要留的字的长横线；函件第一页页底的红线；里面写着要留的字的框；勾选的图片。
 */
function strays(main, blocks, approved, look) {
  const list = blocks.filter(b => b.part === MAIN && !b.box), byNode = new Map(blocks.map(b => [b.node,b])), written = new Set(blocks.filter(b => b.box && stays(b)).map(b => b.node)), gone = new Set();
  const flow = list.findIndex(b => b.disposition === 'FLOW'), titled = list.findIndex(b => b.slots.some(s => s.key === 'title')), head = titled < 0 ? flow : titled, height = Number(child(sectionsOf(main)[0],'w:pgSz')?.attrs['w:h']) || 16838;
  const spoken = b => b.disposition === 'FIELD' || !!b.text.trim(), near = (i, step) => { let k = i+step; while (list[k] && !spoken(list[k])) k += step; return !!list[k] && stays(list[k]); };
  // 框里的字已经清掉的。
  const cleared = box => {
    const inside = all(box,'w:txbxContent').flatMap(n => all(n,'w:p')).map(p => byNode.get(p)).filter(b => b?.text.trim());
    return inside.length > 0 && !holdsImage(box,approved) && inside.every(b => b.disposition === 'REMOVE' && !b.readOnly);
  };
  const useful = (c, b, i) => {
    if (flow < 0 || holdsImage(c,approved) || all(c,'w:p').some(p => written.has(p))) return true;
    const [wide,tall] = sizeOf(c), long = wide > 60*mm && tall < 12*mm, lines = strokes(c);
    // 红头里红色的图形（红线中间的五角星）每一份都该有。艺术字和框里的字另有去留，不在这里。
    if (i <= head && hasRed(c) && !hasImage(c) && !['v:textpath','w:txbxContent'].some(name => all(c,name).length)) return true;
    if (i < head) return hasRedLine(c) || b.disposition === 'KEEP' && !!b.text.trim() || long && (near(i,-1) || near(i,1));
    if (b.cell && b.disposition === 'KEEP') return true;
    // 标题下面的字清掉了，画在那一段上的横线也去掉，红线除外。正文首段上的横线，画在这一段上面或者上半页的才是版头线；再往后的，只有画在页底的红线有用。
    if (i <= flow) return long && !(i > head && b.disposition === 'REMOVE' && b.text.trim() && !hasRedLine(c)) && (i < flow || !lines.length || lines.some(l => l.from ? l.y > 500 && l.y < height*0.45 : l.y < 200));
    // 附注、落款这些还要写的段落，自带的分隔线跟着那一段走。单独占一段的，上面紧挨着的和下面都有还要写的内容才留。
    if (long && (stays(b) || !b.cell && b.disposition === 'KEEP' && near(i,-1) && list.slice(i+1).some(stays))) return true;
    return !b.drop && hasRedLine(c) && lines.some(l => l.y > (l.from ? height*0.7 : 2000));
  };
  // 标题以后连着的几段没有字的，图形多半是一张图。框里的字留着的，整张图都不动。
  const groups = [], bare = (b, i) => i > head && !b.cell && b.disposition !== 'FLOW' && (b.disposition === 'REMOVE' || !b.text.trim());
  list.forEach((b,i) => { if (!bare(b,i)) return; if (!i || !bare(list[i-1],i-1)) groups.push([]); groups.at(-1).push(b); });
  const whole = new Set(groups.filter(own => own.some(b => all(b.node,'w:p').some(p => written.has(p)))).flat());
  for (const [i,b] of list.entries()) walk(b.node,n => {
    if (!containers.includes(n.name)) return;
    // WPS 自己记事用的标记也写成这种样子，里面没有图，看不见。
    const shown = ['w:drawing','w:pict'].some(name => n.name === name || all(n,name).length);
    if (!shown || unwanted(n,approved) || cleared(n) && !hasRedLine(n) || !whole.has(b) && (hasShape(n) || all(n,'w:txbxContent').length) && !useful(n,b,i)) gone.add(n);
    // 和红线组合在一起的，只去掉文本框那一个形状。
    else walk(n,c => { if (piece.test(c.name) && cleared(c)) { gone.add(c); return false; } });
    return false;
  });
  return gone;
}
const slim = n => { const [wide,tall] = sizeOf(n); return wide > 60*mm && tall < 3*mm && wide > tall*30; };
/**
 * 又细又长的图片、标题以上打出来的一串横线，其实是一条线：图和字不带走，线照画，返回画在哪一段下面。
 * 颜色照字的颜色：标题以上的，上面有红字、或者有整张红头图片的是红线；别处的照同一部分里挨着的字。上下的字都清掉了的不画；标题以后隔开两样东西的，要两样都还在。
 */
export function slimLines(blocks, approved, look) {
  const rules = new Map(), color = b => val(child(child(look.paragraph(b.node).run,'w:rPr'),'w:color'));
  for (const part of new Set(blocks.map(b => b.part))) {
    const list = blocks.filter(b => b.part === part && !b.box), title = part === MAIN ? list.findIndex(b => b.slots.some(s => s.key === 'title')) : -1, said = b => stays(b) && b.text.trim();
    list.forEach((b,i) => {
      const dashes = i < title && b.disposition === 'REMOVE' && typed(b.text);
      if (dashes && list.slice(0,i).some(said)) rules.set(b.node,border(6,color(b)));
      if (b.disposition === 'REMOVE' || b.disposition === 'FLOW') return;
      let line;
      walk(b.node,n => { if (!containers.includes(n.name)) return; if (unwanted(n,approved) && slim(n)) line ??= n; return false; });
      if (!line) return;
      const above = list.slice(0,i+1), around = [above.findLast(b => b.text.trim()),list.slice(i+1).find(b => b.text.trim())], near = around.find(b => b && said(b));
      if (!near || part === MAIN && i > title && !around.every(b => b && said(b))) return;
      const red = i < title && above.some(x => said(x) && look.paragraph(x.node).red || x !== b && all(x.node,'w:drawing').concat(all(x.node,'w:pict')).some(n => unwanted(n,approved) && !slim(n)));
      rules.set(b.node,border(sizeOf(line)[1]/12700*8,red ? 'FF0000' : i < title ? '' : color(near)));
    });
  }
  return rules;
}
/**
 * 清点红头：搬动以前叫一次，搬完再叫返回的函数，少了的列出来。看标题以上的大号红字、没有认成字段的文号、几条红线；一个红字都没有、只有一张大图的，那张图就是红头。
 */
export function countHead(main, blocks, approved, look) {
  const list = blocks.filter(b => b.part === MAIN), titled = list.findIndex(b => b.slots.some(s => s.key === 'title')), end = titled < 0 ? list.findIndex(b => b.disposition === 'FLOW') : titled;
  if (end <= 0) return () => [];
  const top = list.slice(0,end), stop = list[end].node, said = top.filter(b => b.text.trim()), numbered = blocks.some(b => b.slots.some(s => s.key === 'doc_no'));
  const words = said.filter(b => { const f = look.paragraph(b.node); return f.red && f.size > 20 || !numbered && /〔\s*\d{4}\s*〕.{0,8}号\s*$/.test(b.text); }).map(b => ({b,text:b.text.trim()}));
  const pictured = !said.some(b => look.paragraph(b.node).red) && top.some(b => ['w:drawing','w:pict'].some(name => all(b.node,name).some(n => { let image = false; walk(n,c => { image ||= !!c.imageId; }); const [wide,tall] = sizeOf(n); return image && !holdsImage(n,approved) && wide > 60*mm && tall > 3*mm; })));
  // 一段、一行表格上画的，一个图形里画的，各算各的；留下来的一串红横线也是一条。
  const dashes = new Set(top.filter(b => b.disposition === 'KEEP' && typed(b.text) && look.paragraph(b.node).red).map(b => b.node));
  const red = n => n.attrs && /^w:(?:top|bottom|between|insideH)$/.test(n.name) && !/^(?:nil|none)$/.test(val(n)) && isRed(n.attrs['w:color']);
  const lines = () => {
    let sum = 0, over = false;
    walk(main,n => {
      if (over || n === stop) { over = true; return false; }
      if (dashes.has(n)) sum++;
      if (containers.includes(n.name)) { sum += strokes(n).filter(s => isRed(s.attrs['w:color'])).length; return false; }
      if (n.name === 'w:pBdr' && n.children.some(red) || n.name === 'w:tr' && all(n,'w:tcBorders').some(c => c.children.some(red))) sum++;
    });
    return sum;
  };
  const before = lines();
  return () => {
    const now = new Set(all(main,'w:p')), lost = new Set(words.filter(({b}) => b.disposition === 'REMOVE' || !now.has(b.node)).map(x => x.text));
    return [...[...lost].map(text => ({region:'head',kind:'text',text})),...Array.from({length:Math.max(0,before-lines())},() => ({region:'head',kind:'line'})),...(pictured ? [{region:'head',kind:'image'}] : [])];
  };
}
/** 表格里要留的几行，每格要留的几段。格里画的线不算主，跟着这一行走；owned 判断有没有勾选的图片、写着字的框这些。整行的字都清掉的不留，原来就空着、等人手写的跟着上面一行。没有一行要留的返回空。 */
function readTable(table, byNode, owned, keep) {
  const of = n => all(n,'w:p').map(p => byNode.get(p)).filter(Boolean), rows = rowsOf(table), every = of(table);
  // 签批栏里清掉了旧意见的，当作空着等人签，跟着自己的栏目名走。跟着旧附件一起清掉的，连同签批栏整张去掉。
  const old = b => b.readOnly && b.old, batch = every.some(b => b.drop && b.disposition === 'REMOVE' && b.text.trim());
  const says = n => { const list = of(n).filter(b => b.disposition === 'FIELD' || b.text.trim() && (stays(b) || !b.readOnly || batch)); return owned(n) || list.some(b => stays(b) && !(batch && old(b))) ? 'stay' : list.length ? 'gone' : ''; };
  const said = rows.map(row => says(row)), first = said.find(Boolean);
  if (!said.includes('stay') && !keep) return null;
  let above = first;
  const left = rows.filter((row,i) => (above = said[i] || above) === 'stay' || keep), cells = new Map(), inner = new Map();
  for (const cell of left.flatMap(cellsOf)) {
    const list = cell.children.filter(solid), what = list.map(says);
    // 格子里套着的表格也这样留。
    list.forEach((n,i) => { if (n.name === 'w:tbl' && what[i] === 'stay') inner.set(n,readTable(n,byNode,owned,keep)); });
    if (!what.includes('gone')) continue;
    // 去掉的那几段前后的空行只留一处。
    let gap = [], best = [], out = [];
    list.forEach((n,i) => {
      if (what[i] === 'gone') { best = gap.length > best.length ? gap : best; gap = []; }
      else if (what[i] === 'stay') { out.push(...gap.length > best.length ? gap : best,n); gap = best = []; }
      else gap.push(n);
    });
    out.push(...gap.length > best.length ? gap : best);
    cells.set(cell,out.length ? out : list.slice(0,1));
  }
  return { rows:left, cells, inner };
}
/** 一样东西里真正要搬的几块：表格只算留下的行和段。 */
export const keptIn = ({ node, table }) => table ? table.rows.flatMap(cellsOf).flatMap(cell => table.cells.get(cell) || cell.children).flatMap(n => keptIn({node:n,table:table.inner.get(n)})) : [node];
// 一段算一行；表格一行一行，每格几段。
const rowsIn = n => n.name === 'w:tbl' ? rowsOf(n).map(row => cellsOf(row).map(cell => all(cell,'w:p'))) : [[[n]]];
/**
 * 正文部分从上到下有主的东西。每样写明归哪一块（head 红头，title 标题区，body 新正文的位置，closing 落款附注，imprint 版记，other 保留的附件和别的栏目）、
 * 在来样的哪一节、是不是另起一页、前面隔几行，rule 是要在这一段下面画的线。stray 是要去掉的图形，emptied 是正文前面内容全部清掉的大表格有几张。
 * leads 判断一段是不是自己就另起一页，rebuilt 认重新写成的版记，pinned 表示红线画在页眉里、位置是固定的，look 量段落的样子。
 */
export function readParts(main, blocks, { approved, blank, leads, pinned, rebuilt, look }) {
  const list = bodyOf(main).children.filter(n => solid(n) || n.name === 'w:sectPr'), byNode = new Map(blocks.map(b => [b.node,b])), stray = strays(main,blocks,approved,look), rules = slimLines(blocks,approved,look), sections = sectionsOf(main);
  // 细图嵌在行里的，原处换成一条一样长、一样粗的线，位置才和来样一样。浮动的还画在那一段下面。
  for (const [n,rule] of rules) walk(n,c => {
    const at = c.children?.findIndex(x => (x.name === 'w:drawing' ? child(x,'wp:inline') : x.name === 'w:pict' && !x.children.some(s => /position:\s*absolute/.test(s.attrs?.style))) && unwanted(x,approved) && slim(x));
    if (!(at >= 0)) return;
    const [wide,tall] = sizeOf(c.children[at]).map(x => Math.round(x/127)/100), color = rule['w:color'];
    // 左右不写 0 的话，预览会照默认的往右让出 3 毫米。
    c.children[at] = el('w:pict',{'xmlns:v':'urn:schemas-microsoft-com:vml'},[el('v:rect',{style:'width:'+wide+'pt;height:'+tall+'pt;mso-wrap-distance-left:0;mso-wrap-distance-right:0',fillcolor:'#'+(color === 'auto' ? '000000' : color),stroked:'f'})]);
    rules.delete(n);
    return false;
  });
  // 表格里的、页眉页脚里的不搬动，当场画上。
  for (const [n,rule] of rules) if (byNode.get(n).cell || byNode.get(n).part !== MAIN) setProp(n,el('w:pBdr',{},[el('w:bottom',rule)]));
  const of = n => own(n).map(p => byNode.get(p)).filter(Boolean), where = new Map(list.flatMap((n,i) => solid(n) ? own(n).map(p => [p,i]) : [])), at = b => b ? where.get(b.node) ?? -1 : -1;
  const drawn = n => { let hit = rules.has(n); walk(n,c => { if (hit || stray.has(c)) return false; if (containers.includes(c.name)) hit = true; }); return hit; };
  const owned = (n, i) => { let hit = false; walk(n,c => { if (hit || stray.has(c)) return false; if (containers.includes(c.name)) hit = holdsImage(c,approved) || i < titled && hasRed(c) || all(c,'w:p').some(p => byNode.get(p) && stays(byNode.get(p))); }); return hit; };
  const mine = blocks.filter(b => b.part === MAIN && !b.box), flow = at(mine.find(b => b.disposition === 'FLOW')), last = Math.max(flow,at(mine.findLast(b => b.disposition === 'FLOW' && b.text.trim()))), titled = at(mine.find(b => b.slots.some(s => s.key === 'title'))), front = flow < 0 ? list.length : flow;
  const imprint = n => n.name === 'w:tbl' && rebuilt(n);
  // 每样东西原来有没有字，字还留不留。
  const said = list.map((n,i) => {
    const words = solid(n) ? of(n).filter(b => !b.box && (b.toc || b.disposition === 'FIELD' || b.text.trim())) : [];
    return words.some(stays) || i >= flow && i <= last && words.some(b => b.disposition === 'FLOW') ? 'stay' : words.length ? 'gone' : '';
  });
  const nearest = (i, step) => { let k = i+step; while (k >= 0 && k < list.length && !said[k]) k += step; return k; }, up = i => nearest(i,-1), down = i => nearest(i,1), stay = i => said[i] === 'stay';
  const red = n => all(n,'w:pBdr').concat(all(n,'w:tblBorders'),all(n,'w:tcBorders')).some(b => b.children.some(c => c.attrs && visible(c) && isRed(c.attrs['w:color'])));
  // 没有字、又看得见的一段：边框、下划线画的横线，等人手写的带编号的空段。红头里红色的一定留；别处挨着要留的字才留。
  const boxed = n => ['w:left','w:right'].some(side => visible(child(child(child(n,'w:pPr'),'w:pBdr'),side)));
  const line = (n, i) => {
    if (n.name !== 'w:p' || (said[i] ? !edged(child(n,'w:pPr')) : blank(n,stray) && !ruled(n) && !(i > last && counted(n)))) return false;
    if (flow < 0) return !said[i];
    if (i < flow) return !(said[i] && i > titled) && !boxed(n) && (red(n) || stay(up(i)) || stay(down(i)));
    // 紧接着旧正文的下划线空白是正文里让人填写的地方，跟着正文走。后面什么都没有的线照来样；后面的内容清掉了的，线也没有了用处。
    if (up(i) <= last && !edged(child(n,'w:pPr')) && ruled(n)) return false;
    return !said[i] && stay(up(i)) && (stay(down(i)) || down(i) >= list.length && !counted(n) || of(list[up(i)]).some(b => stays(b) && !tailing(b)) && up(i) > last);
  };
  const tables = new Map(list.map((n,i) => [n,n.name !== 'w:tbl' ? null : imprint(n) ? { rows:rowsOf(n), cells:new Map(), inner:new Map() } : readTable(n,byNode,x => owned(x,i),!said[i] ? flow < 0 || i < Math.max(titled,0) && red(n) || i > last && stay(up(i)) && up(i) > last && !of(list[up(i)]).every(tailing) : i < Math.max(titled,0) && red(n))]));
  const claimed = (n, i) => n.name === 'w:tbl' ? !!tables.get(n) : of(n).some(b => b.node === n && stays(b)) || i === flow || drawn(n) || !(i > flow && i <= last) && line(n,i);
  const contents = b => b?.toc || /^\s*目\s*[录次]\s*$/.test(b?.text);
  // 从上往下走一遍。between 是上一样有主的东西以后遇到的：空行、清掉的东西、换页。
  const parts = [], spans = new Set();
  // tall 是上一样有主的东西、或者最近一次换页以后，到这里为止有多高；empty 是这一页上的空行一共有多高，标题、日期隔开的也算在一起；half 是半页。
  let between = [], place = 0, tall = 0, empty = 0;
  const half = (Number(child(sections[0],'w:pgSz')?.attrs['w:h']) || 16838)*0.5;
  const turn = () => { between.push('turn'); tall = empty = 0; };
  // 红头是浮动的文本框时，它下面的字清掉以后，文号上移会被它盖住，也算位置固定。
  let fixed = pinned;
  list.forEach((n,i) => {
    if (!solid(n)) { place++; turn(); return; }
    const b = byNode.get(n), section = n.name === 'w:p' && sectionOf(n), breaks = n.name === 'w:p' ? breakAt(n) : {};
    if (leads(n) || breaks.before) turn();
    if (b?.disposition === 'FLOW' && b.text.trim()) spans.add(sections[place]);
    if (claimed(n,i)) {
      const region = i < titled ? 'head' : i < front ? 'title' : i <= last ? 'body' : imprint(n) ? 'imprint' : of(n).filter(stays).every(tailing) ? 'closing' : 'other';
      parts.push({ node:n, region, table:tables.get(n), section:sections[place], between, closes:region === 'closing' && of(n).some(b => stays(b) && closes(b)), host:i === flow, titled:i === titled, spans, rule:rules.get(n), tall });
      // 「目录」两个字被认成副标题的，下面清掉的还是目录。
      between = contents(b) ? ['toc'] : [];
      tall = 0;
      if (i >= front) empty = 0;
      if (i < titled && all(n,'w:txbxContent').some(x => all(x,'w:p').some(p => byNode.get(p) && stays(byNode.get(p)))) && (all(n,'wp:anchor').length || all(n,'v:rect').concat(all(n,'v:shape')).some(x => /position:absolute/.test(x.attrs.style || '')))) fixed = true;
    // 标题的续行和标题在同一页上。隔着分页的是后面一页的小标题，换页要留着。
    } else if (continued(b || {role:''}) && parts.length && i > titled && !between.includes('turn')) between = [];
    else if (flow >= 0 && i > flow && i <= last) between = [];
    else if (b?.disposition === 'FLOW' && !b.text.trim() && !breaks.only) ;
    else if (contents(b)) {
      // 前面隔着大半页空白的，目录其实在下一页上。
      if (empty > half) turn();
      between.push('toc');
    // 红头那里的图形和框去掉以后，原来的位置留着给人补。
    } else if (i > titled && titled >= 0 && i < front && said[i] === 'gone' && of(n).some(b => b.text.trim().length > 60)) between.push('prose');
    else if (said[i] === 'gone' || n.name === 'w:tbl') between.push(i < titled && n.name === 'w:p' && (fixed || containers.some(name => all(n,name).length)) ? n : 'gone');
    else if (!breaks.only && !(section && turnsPage(section,sections[place+1]))) between.push(!drawn(n) && all(n,'w:r').some(r => r.children.some(c => stray.has(c) && i >= titled && !(i < front && unwanted(c,approved)))) ? 'gone' : n);
    if (i < front && !claimed(n,i)) {
      const high = rowsIn(n).reduce((sum,cells) => sum+Math.max(0,...cells.map(list => list.reduce((x,p) => x+heightOf(p,look,sections[place]),0))),0);
      tall += high;
      if (!textOf(n).trim()) empty += high;
    }
    if (breaks.after || breaks.only) turn();
    const count = section ? 1 : n.name === 'w:tbl' ? all(n,'w:sectPr').length : 0;
    if (count && turnsPage(sections[place+count-1],sections[place+count])) turn();
    place += count;
  });
  // 正文后面，落款、附注、版记接着正文排，不另起一页，纸张照正文；和落款在同一页上的别的栏目也跟着。保留的附件照来样另起一页，附件后面的落款不挪。
  const host = parts.find(x => x.host);
  let open = true;
  parts.forEach((part,i) => {
    // 目录排在标题和主送、正文之间的，和标题在同一页上：后面的换页是目录带来的，跟着目录去掉，标题不单独占一页。
    // 标题下面写着整段文字、清掉以后才换页的，那一页也不是封面。
    const early = part.between.slice(0,part.between.indexOf('turn'));
    part.turn = part.between.includes('turn') && !((part.host || of(part.node).some(b => b.slots.some(s => s.key === 'addressee'))) && (early.includes('toc') || early.includes('prose')));
    // 另起一页的固定文字、和附件在同一页上的附注，跟着后面的附件，不跟落款。
    const after = parts[i+1];
    if (part.turn && part.region === 'closing' && (of(part.node).filter(stays).every(b => b.disposition === 'KEEP') || !part.closes && after?.region === 'other' && !after.between.includes('turn'))) part.region = 'other';
    if (flow < 0 && part.region !== 'imprint' || ['head','title'].includes(part.region) || part.host) return;
    const next = parts.findIndex((x,k) => k >= i && x.closes), along = next >= 0 && !parts.slice(i+1,next+1).some(x => x.between.includes('turn'));
    if (part.region === 'imprint' || open && (part.region !== 'other' || along)) part.turn = false;
    else if (part.turn) open = false;
    // 跟着横放的旧附件排的，附件清掉以后回到正文那样的纸上。版记自己单独在竖放的纸上的不动。
    if (host && (open || part.region === 'imprint') && part.region !== 'other' && across(part.section) !== across(host.section) && (part.region !== 'imprint' || across(part.section))) part.section = host.section;
  });
  for (const [i,part] of parts.entries()) {
    // 换页以后的空行留在新的一页上，换页以前的看不见。整页上下居中的，空行也占位置。
    const fresh = part.turn || !i, cut = fresh ? part.between.lastIndexOf('turn')+1 : 0, between = part.between.slice(cut), align = val(child(parts[i-1]?.section,'w:vAlign')), lines = between.filter(x => typeof x !== 'string');
    part.foot = part.turn && align && align !== 'top' ? part.between.slice(0,part.between.indexOf('turn')).filter(x => typeof x !== 'string') : [];
    const stops = between.map((x,k) => typeof x === 'string' ? k : -1).filter(k => k >= 0), above = between.slice(0,stops[0]), below = between.slice(stops.at(-1)+1), long = below.length > above.length ? below : above;
    // 一页上最前面清掉的占了大半页以上的，是封面、前言这些，后面垫着的空行也不要。红头和标题上面清掉一行文号、单位的，空行都留着：位置是照着版头摆的。
    // 别处中间清掉了东西的，上下两处空行只留一处，太多的是在把后面的内容往下推；原来隔着分页的，照前面那一处。贴着页底的版记前面不用空。
    const upper = part.region === 'head' || part.titled, few = [above,below].filter(list => list.length < 5), sunk = part.region === 'imprint' && child(child(part.node,'w:tblPr'),'w:tblpPr');
    // 附注前面靠五行以上的空行推到页底的，正文长短一变就会掉到下一页，只留两行。
    const cover = fresh && stops.length && part.tall > half, low = part.region === 'closing' && !part.closes && !fresh && lines.length > 4;
    part.gap = cover ? [] : sunk ? lines.slice(-1) : low ? lines.slice(-2) : upper || !stops.length ? lines : part.region === 'title' ? long : between.includes('turn') ? few[0] || [] : few.sort((a,b) => b.length-a.length)[0] || [];
    if (!part.gap.length && !fresh && !['head','title'].includes(part.region)) part.gap = lines.slice(-1);
  }
  const emptied = list.filter((n,i) => n.name === 'w:tbl' && i < flow && said[i] === 'gone' && !tables.get(n) && rowsOf(n).length > 2).length;
  return { parts, stray, emptied };
}
