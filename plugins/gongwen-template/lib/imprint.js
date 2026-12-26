import { all, child, el, textOf, walk } from './xml.js';
import { MAIN } from './ooxml-parser.js';
import { border, containers, hasRedLine, strokes } from './graphics.js';
import { setProp } from './adjust.js';
import { sectionWidth, textWidth } from './format.js';
import { bodyOf, edged, flatten, hollow, idle, own, ruled, sectionOf, separator, solid, turns } from './tidy.js';

// 版记：抄送、印发机关和日期，连同隔开它们的线。来样画线的办法很多，有段落边框、表格边框，有画上去的直线，直线又有按段落摆的、按页面摆的。
// 换了内容以后字会挪、线不会，就叠在一起或者掉到别的页上。这里统一成一张和版心同宽的表格，一段一行，线都是行的边框，字到哪里线就到哪里。
const keys = /^(?:cc|print_info)$/, val = n => n?.attrs['w:val'];
export const imprinted = b => keys.test(b.role) || b.disposition === 'FIELD' && b.slots.some(s => keys.test(s.key));
const cellsOf = row => row.children.filter(n => n.name === 'w:tc'), rowsOf = table => table.children.filter(n => n.name === 'w:tr');
const drawn = (borders, name) => { const n = child(borders,name); return n && !['none','nil'].includes(val(n)) && n; };
/** 给一行的上边或下边画线，已经有线的不动。 */
function rule(row, side, line) {
  for (const cell of cellsOf(row)) {
    let props = child(cell,'w:tcPr'), borders = child(props,'w:tcBorders');
    if (!props) cell.children.unshift(props = el('w:tcPr'));
    if (!borders) {
      const at = props.children.findIndex(n => ['w:shd','w:noWrap','w:tcMar','w:textDirection','w:tcFitText','w:vAlign','w:hideMark'].includes(n.name));
      props.children.splice(at < 0 ? props.children.length : at,0,borders = el('w:tcBorders'));
    }
    if (drawn(borders,side)) continue;
    const rest = borders.children.filter(n => n.name !== side), top = side === 'w:top' ? 0 : rest.findLastIndex(n => /^w:(?:top|left|start)$/.test(n.name))+1;
    borders.children = [...rest.slice(0,top),el(side,{...line.attrs}),...rest.slice(top)];
  }
}
/** 去掉表格里空出来的行。它上下的线交给挨着的一行画，不会少一条，也不会多一条。 */
function dropRows(table, empty) {
  const sides = child(child(table,'w:tblPr'),'w:tblBorders');
  for (const row of rowsOf(table)) {
    const rows = rowsOf(table), i = rows.indexOf(row), next = rows[i+1], other = next || rows[i-1];
    if (!other || !empty(row) || all(row,'w:vMerge').length) continue;
    const lines = child(child(cellsOf(row)[0],'w:tcPr'),'w:tcBorders'), above = drawn(lines,'w:top') || drawn(sides,i ? 'w:insideH' : 'w:top'), below = drawn(lines,'w:bottom') || drawn(sides,next ? 'w:insideH' : 'w:bottom');
    const line = next ? above || below : below || above;
    if (line) rule(other,next ? 'w:top' : 'w:bottom',line);
    table.children = table.children.filter(n => n !== row);
  }
}
/** 一段大约多高，单位是二十分之一磅。只用来分清线在哪一行的上面、哪一行的下面。 */
function heightOf(p, { paragraph, setting }, section) {
  const f = paragraph(p), space = setting(p,'w:spacing')?.attrs || {}, grid = child(section,'w:docGrid')?.attrs, line = Number(f.line) || 240, rows = Math.max(1,Math.ceil((f.indent+textWidth(f.text.trim(),f.size))/sectionWidth(section)-0.05));
  const around = (Number(space['w:before']) || 0)+(Number(space['w:after']) || 0);
  if (/^(?:exact|atLeast)$/.test(space['w:lineRule'])) return around+rows*line;
  return around+rows*line/240*Math.max(f.size*26,/^lines/.test(grid?.['w:type']) && Number(grid['w:linePitch']) || 0);
}
/** 是不是这里画出来的版记表格：一列、和版心同宽、格里不留边。里面的段落和正文一样处理，不当成表格里的格子。 */
export const rebuilt = table => {
  const props = child(table,'w:tblPr'), sides = child(props,'w:tblCellMar')?.children || [];
  return child(props,'w:tblInd')?.attrs['w:w'] === '0' && sides.length === 2 && sides.every(n => n.attrs?.['w:w'] === '0') && child(table,'w:tblGrid')?.children.length === 1;
};
/** 读出版记的线。行和行之间、最上面、最下面各算一处，gaps[i] 是第 i 行上面那条。marks 是画着线的图形和段落。 */
function readLines(nodes, rows, old, formatter, section) {
  const found = [], paged = [], mids = [], marks = new Set(), page = child(section,'w:pgSz')?.attrs, margin = child(section,'w:pgMar')?.attrs;
  // 从上往下估算各行和各条线的高度。按页面摆的线没法和行比高低，另放。
  const look = (p, start) => walk(p,n => {
    if (!containers.includes(n.name)) return;
    const lines = hasRedLine(n) ? [] : strokes(n);
    if (lines.length) marks.add(n);
    for (const line of lines) if (line.from) paged.push({...line,y:line.y+(line.from === 'margin' ? Number(margin?.['w:top']) || 0 : 0)}); else found.push({...line,y:line.y+start});
    return false;
  });
  let y = 0, last;
  for (const node of nodes) for (const part of node.name === 'w:tbl' ? all(node,'w:tr') : solid(node) ? [node] : []) {
    const start = y, row = rows.includes(part), columns = part.name === 'w:p' ? [[part]] : cellsOf(part).map(c => all(c,'w:p'));
    y += Math.max(0,...columns.map(c => c.reduce((sum,p) => sum+heightOf(p,formatter,section),0)));
    if (row) mids.push((start+y)/2);
    for (const p of columns.flat()) look(p,start);
    const borders = part.name === 'w:p' && (row || hollow(part)) && formatter.setting(part,'w:pBdr'), written = borders && edged({children:[borders]}) && JSON.stringify(borders);
    if (written) {
      // 上下两段边框一样时合成一个框，中间只在写明时才有线。
      const joined = written === last?.written, upper = drawn(borders,joined ? 'w:between' : 'w:top'), lower = drawn(borders,'w:bottom');
      if (joined && last.line) found.splice(found.indexOf(last.line),1);
      if (upper) found.push({y:start,attrs:upper.attrs});
      last = {written,line:lower && {y,attrs:lower.attrs}};
      if (lower) found.push(last.line);
      marks.add(part);
      continue;
    }
    last = undefined;
    // 一串带下划线的空格也是线。
    if (part.name === 'w:p' && hollow(part) && ruled(part)) { found.push({y,attrs:border()}); marks.add(part); }
  }
  // 有的来样把线挂在旧正文上，按页面摆到页底。
  if (!found.length && !paged.length) for (const p of old) if (all(p,'wp:positionV').some(n => n.attrs.relativeFrom === 'page')) look(p,0);
  const gaps = [], put = (i, line) => { if (!gaps[i] || Number(line.attrs['w:sz']) > Number(gaps[i].attrs['w:sz'])) gaps[i] = line; };
  // 画到页面外面去的看不见，不算。各行上下正好都有一条的，按先后对上就行，不用估得很准。
  const seen = found.filter(line => line.y < y+1500).sort((a,b) => a.y-b.y).filter((line,i,list) => !i || line.y-list[i-1].y > 60);
  seen.forEach((line,i) => put(seen.length === rows.length+1 ? i : mids.filter(m => m < line.y).length,line));
  // 按页面摆的从上到下均匀分给各处；只有一条的，挨着页底的在最下面。
  const low = Number(page?.['w:h'])-(Number(margin?.['w:bottom']) || 0)-300;
  paged.sort((a,b) => a.y-b.y).forEach((line,i) => put(paged.length > 1 ? Math.round(i*rows.length/(paged.length-1)) : line.y > low ? rows.length : 0,line));
  // 整行字带着下划线的，下划线就是线。
  for (const [i,p] of rows.entries()) {
    const runs = p.name === 'w:p' ? all(p,'w:r').filter(r => textOf(r)) : [], under = runs.filter(r => !['none',undefined].includes(val(child(child(r,'w:rPr'),'w:u')))), long = list => list.reduce((n,r) => n+textOf(r).length,0);
    if (!under.length || long(under) < long(runs)*0.8) continue;
    for (const r of under) child(r,'w:rPr').children = child(r,'w:rPr').children.filter(n => n.name !== 'w:u');
    gaps[i+1] ||= {attrs:border()};
  }
  return { gaps, marks, paged:paged.length > 0 };
}
/** 贴着页底放。左右位置照来样的，没有就和版心对齐。 */
function sink(table) {
  const props = child(table,'w:tblPr'), {'w:tblpY':_,...was} = child(props,'w:tblpPr')?.attrs || {'w:horzAnchor':'margin','w:tblpXSpec':'center'};
  if (was['w:tblpYSpec'] === 'bottom') return;
  props.children = props.children.filter(n => n.name !== 'w:tblpPr');
  props.children.splice(child(props,'w:tblStyle') ? 1 : 0,0,el('w:tblpPr',{...was,'w:vertAnchor':'margin','w:tblpYSpec':'bottom'}));
}
/** 收走版记的线，重新画成表格的边框。来样是浮动的、按页面摆的，或者靠一长串空行推下去的，贴着页底放；其余接在正文后面。 */
export function rebuildImprint(main, blocks, formatter) {
  const body = bodyOf(main), list = body.children, byNode = new Map(blocks.map(b => [b.node,b])), top = p => list.findIndex(n => n === p || n.name === 'w:tbl' && all(n,'w:p').includes(p));
  const flow = blocks.findLastIndex(b => b.disposition === 'FLOW'), written = n => (n.name === 'w:p' ? [n] : all(n,'w:p')).map(p => byNode.get(p)).filter(b => b?.text.trim()), stays = n => written(n).some(b => b.disposition !== 'REMOVE');
  const at = blocks.slice(flow+1).filter(b => b.part === MAIN && !b.box && b.text.trim() && imprinted(b)).map(b => top(b.node));
  let from = Math.min(...at), to = Math.max(...at);
  if (flow < 0 || !at.length || from < 0 || to-from > 12) return;
  // 上面紧挨着的「抄报」「主题词」，下面紧跟着的「共印几份」、清掉的印发机关，也是版记的一行，线常画在那一段上。
  for (let i = from-1; list[from].name === 'w:p' && from-i < 8 && list[i]?.name === 'w:p' && written(list[i]).length && !turns(list[i]); i--) if (/^\s*(?:[主抄分报印]?\s*[送报发]|主\s*题\s*词)\s*[:：]/.test(written(list[i])[0].text)) from = i;
  for (let i = to+1, n; list[to].name === 'w:p' && to-from < 6 && (n = list[i]) && !turns(list[to]); i++) if (written(n).length && n.name === 'w:p' && (!stays(n) || /^\s*[（(]?\s*共\s*印/.test(written(n)[0].text)) && !written(n)[0].drop) to = i; else if (solid(n)) break;
  const nodes = list.slice(from,to+1), section = list.slice(to).map(n => n.name === 'w:sectPr' ? n : n.name === 'w:p' && sectionOf(n)).find(Boolean);
  let table = nodes.find(n => n.name === 'w:tbl');
  if (table && nodes.filter(solid).length > 1 || nodes.slice(0,-1).some(turns)) return;
  const rows = table ? rowsOf(table) : nodes.filter(n => written(n).length);
  // 整张大表格里顺带有一两行版记的，不是版记。
  if (table && rows.filter(row => stays(row) && !written(row).some(imprinted)).length > 2) return;
  const spare = n => n && n.name !== 'w:sectPr' && (!solid(n) || n.name === 'w:p' && !written(n).length && !turns(n));
  let above = from, below = to+1;
  while (spare(list[below])) below++;
  const { gaps, marks, paged } = readLines(list.slice(top(blocks[flow].node)+1,below),rows,blocks.filter(b => b.disposition === 'FLOW').map(b => b.node),formatter,section);
  walk(body,n => { if (n.children) n.children = n.children.filter(c => c.name === 'w:p' || !marks.has(c)); });
  while (spare(list[above-1]) && (!solid(list[above-1]) || idle(list[above-1],hollow))) above--;
  while (below > to+1 && solid(list[below-1]) && !idle(list[below-1],hollow)) below--;
  const alone = above > 0 && !!list[above-1] && list[above-1].name === 'w:p' && turns(list[above-1]) && hollow(list[above-1]);
  const bottom = paged || alone || !!child(child(table,'w:tblPr'),'w:tblpPr') || rows.some(n => child(child(n,'w:pPr'),'w:framePr')) || list.slice(above,from).filter(solid).length > 4;
  if (!table && !gaps.length && !bottom) return;
  // 版记里外的空行：贴页底的前面都不要，接着排的只去掉画线的那几段。
  const gone = new Set([...list.slice(above,from).filter(n => bottom),...[...marks].filter(n => n.name === 'w:p' && hollow(n) && !turns(n)),...list.slice(to+1,below),...nodes].filter(solid)), ending = !table && sectionOf(nodes.at(-1));
  if (!table) {
    const wide = {'w:w':String(sectionWidth(section)),'w:type':'dxa'}, none = {'w:w':'0','w:type':'dxa'};
    for (const p of rows) {
      const props = child(p,'w:pPr');
      if (props) props.children = props.children.filter(n => !/^w:(?:framePr|pageBreakBefore|sectPr|pBdr)$/.test(n.name));
      if (formatter.setting(p,'w:pBdr')) setProp(p,el('w:pBdr',{},['top','left','bottom','right'].map(side => el('w:'+side,{'w:val':'nil'}))));
    }
    table = el('w:tbl',{},[el('w:tblPr',{},[el('w:tblW',wide),el('w:tblInd',none),el('w:tblLayout',{'w:type':'fixed'}),el('w:tblCellMar',{},[el('w:left',none),el('w:right',none)])]),
      el('w:tblGrid',{},[el('w:gridCol',{'w:w':wide['w:w']})]),...rows.map(p => el('w:tr',{},[el('w:trPr',{},[el('w:cantSplit')]),el('w:tc',{},[el('w:tcPr',{},[el('w:tcW',wide)]),p])]))]);
  }
  const lined = rowsOf(table);
  gaps.forEach((line,i) => rule(lined[Math.min(i,lined.length-1)],i < lined.length ? 'w:top' : 'w:bottom',line));
  dropRows(table,row => written(row).length > 0 && !stays(row) && !written(row).some(b => b.readOnly));
  if (bottom) sink(table);
  // 表格后面要有一个段落。贴页底的表格跟着这一段走，段落在哪一页，表格就在哪一页的页底。
  const after = el('w:p',{},ending ? [el('w:pPr',{},[ending])] : []), next = list.slice(below).find(solid);
  flatten(after);
  body.children = list.flatMap((n,i) => i === from ? rows.length && lined.some(stays) ? [table,...(bottom || ending || next?.name !== 'w:p' ? [after] : [])] : [] : gone.has(n) ? [] : [n]);
}
/**
 * 填好以后收拾版记。抄送、印发都没有填时整个去掉，只填了一样的去掉空着的那一行和它的线。剩下的不分在两页。
 * keys 是段落原来的字段，由填写时记下；imprint 判断是不是版记里的字段，flow 是新写的正文段落。
 */
export function settleImprint(doc, imprint, flow, join) {
  const body = bodyOf(doc), list = body.children, from = list.findLastIndex(n => flow.has(n) || n.filled === 'closing'), mine = n => solid(n) && own(n).some(p => p.keys?.some(imprint));
  if (from < 0) return;
  const hosts = list.slice(from+1).filter(mine), empty = n => { const ps = n.name === 'w:tr' ? all(n,'w:p') : own(n); return ps.some(p => p.keys) && ps.every(p => hollow(p) && !p.keys?.some(key => !imprint(key))) && !all(n,'w:sectPr').length; };
  if (hosts.length && hosts.every(empty)) {
    const gone = new Set(hosts), line = n => !gone.has(n) && separator(n);
    // 紧挨着的是版记的分隔线。
    for (const n of hosts) for (const step of [-1,1]) for (let i = list.indexOf(n)+step; line(list[i]); i += step) gone.add(list[i]);
    body.children = list.filter(n => !gone.has(n));
    return;
  }
  for (const n of hosts) if (n.name === 'w:tbl') dropRows(n,empty);
  // 第一条线到最后一条线，各段都和下一段排在一起，排成表格的各行也是。
  let first = list.indexOf(hosts[0]), last = list.indexOf(hosts.at(-1));
  while (first-1 > from && separator(list[first-1])) first--;
  while (separator(list[last+1])) last++;
  if (hosts.length && last-first < 10) for (let i = first; i <= last; i++) {
    if (list[i].name === 'w:p') { if (i < last && !sectionOf(list[i])) join(list[i]); }
    else if (list[i].name === 'w:tbl') for (const row of rowsOf(list[i]).slice(0,i < last ? undefined : -1)) for (const p of all(row,'w:p')) join(p);
  }
}
