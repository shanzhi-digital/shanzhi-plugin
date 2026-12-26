import { all, child, textOf, walk } from './xml.js';
import { MAIN } from './ooxml-parser.js';
import { border, containers, hasRedLine, strokes } from './graphics.js';
import { sectionWidth, textWidth } from './format.js';
import { bodyOf, edged, hollow, idle, ruled, sectionOf, solid, turns } from './tidy.js';

// 来样分成几个区域，每个区域先说清拥有哪些东西：几行字、几条线、在页面什么位置。来样怎么画的，都在这里认；写成品时只看读出来的结果，不再问来样是怎么画的。
const val = n => n?.attrs['w:val'], keys = /^(?:cc|print_info)$/;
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
const issued = /印\s*[发制]/, dated = /^\s*(?:[\dXx×〇○零一二三四五六七八九]\s*){2,4}[^年]{0,4}年/;

/** 一段大约多高，单位是二十分之一磅。只用来分清线在哪一行的上面、哪一行的下面。 */
function heightOf(p, { paragraph, setting }, section) {
  const f = paragraph(p), space = setting(p,'w:spacing')?.attrs || {}, grid = child(section,'w:docGrid')?.attrs, line = Number(f.line) || 240, rows = Math.max(1,Math.ceil((f.indent+textWidth(f.text.trim(),f.size))/sectionWidth(section)-0.05));
  const around = (Number(space['w:before']) || 0)+(Number(space['w:after']) || 0);
  if (/^(?:exact|atLeast)$/.test(space['w:lineRule'])) return around+rows*line;
  return around+rows*line/240*Math.max(f.size*26,/^lines/.test(grid?.['w:type']) && Number(grid['w:linePitch']) || 0);
}
/** 表格一格某一边的线。格里没写的看这一行、整张表和表格样式。 */
function edgeOf(table, row, cell, side, inner, styles) {
  const layers = [child(child(cell,'w:tcPr'),'w:tcBorders'),child(child(row,'w:tblPrEx'),'w:tblBorders'),child(child(table,'w:tblPr'),'w:tblBorders')], seen = new Set();
  for (let id = val(child(child(table,'w:tblPr'),'w:tblStyle')); id && !seen.has(id); id = val(child(styles.get(id),'w:basedOn'))) { seen.add(id); layers.push(child(child(styles.get(id),'w:tblPr'),'w:tblBorders')); }
  for (const [i,layer] of layers.entries()) { const n = child(layer,i ? inner : side); if (n) return visible(n); }
}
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
  // 前面的空行。画着线的那几段，线归版记以后也是空行。
  const empty = n => !solid(n) || n.name === 'w:p' && !turns(n) && (idle(n,hollow) || marks.has(n) || spare(n) && all(n,'w:r').flatMap(r => r.children).some(c => marks.has(c)));
  let above = from;
  while (above > 0 && empty(list[above-1])) above--;
  while (below > to+1 && !empty(list[below-1])) below--;
  const blanks = list.slice(above,from).filter(solid), before = list[above-1], alone = before?.name === 'w:p' && !!turns(before) && hollow(before);
  // 浮动的、按页面摆线的、靠一长串空行推下去的、自己另起一页的，都是要放在页底。atBottom 是画出来量到的：正文正好写到那里，文件里没有写明。
  const bottom = atBottom || paged || alone || blanks.length > 4 || nodes.some(n => child(child(n,'w:tblPr'),'w:tblpPr') || child(child(n,'w:pPr'),'w:framePr'));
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
  return [{paras:kept(cells[at]),share:1,ends:{p:line,...(byNode.get(line).slots.length === 1 ? endsOf(joined ? names[0] : line,joined ? byNode.get(names[0]).text+'　　　'+text : text,joined,formatter,width) : {})}}];
}
const share = (cell, row, table) => {
  const size = c => { const w = child(child(c,'w:tcPr'),'w:tcW')?.attrs; return w?.['w:type'] !== 'auto' && Number(w?.['w:w']) || Number(val(child(child(c,'w:tcPr'),'w:gridSpan'))) || 1; };
  return size(cell)/cellsOf(row).reduce((n,c) => n+size(c),0);
};
/** 印发机关靠左、日期靠右的一行，两头各空多少。整行居中或靠右、中间用一长串空格隔开的，看上去也是一左一右。不是这样排的返回空。 */
function endsOf(p, text, joined, { paragraph }, width) {
  const f = paragraph(p), spread = ['center','right'].includes(f.align) && !joined && !all(p,'w:br').length && /\S\s{3,}[\dXx×〇○零一二三四五六七八九]{4}\s*年/.test(text);
  if (!issued.test(text) || !joined && f.align !== 'left' && !spread) return {};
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
  seen.forEach((line,i) => put(seen.length === rows.length+1 ? i : mids.filter(m => m < line.y).length,line));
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
