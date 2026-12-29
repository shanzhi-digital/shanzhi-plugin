import { all, child, el, textOf, walk } from './xml.js';
import { runs } from './ooxml-parser.js';
import { containers } from './graphics.js';
import { lineHeight, pitchOf, setIndent, setProp } from './adjust.js';
import { bodyOf, flatten, own, solid, turns } from './tidy.js';
import { cellsOf, rowsOf } from './regions.js';

// 版记写成一张和版心同宽的表格：一行就是一行，线都是行的边框，字到哪里线就到哪里。来样怎么画的由 regions.js 读，这里只管写。
const val = n => n?.attrs['w:val'], none = {'w:w':'0','w:type':'dxa'};
/** 是不是这里写出来的表格。写的时候记下，存模板时记着是文件里的第几张。 */
export const rebuilt = table => table.imprint === true;
const only = (n, names) => names.test((n?.children || []).map(c => c.name).join(' '));
/** 认出版记：模板里记着第几张的照记的，没记的（拿成品当来样）逐张看。都要看骨架，属性要和这里写的一样不多一样不少，长得像的普通表格不算。 */
export function claimImprint(doc, at) {
  const tables = all(doc,'w:tbl'), whole = t => only(child(t,'w:tblPr'),/^(?:w:tblpPr )?(?:w:tblOverlap )?w:tblW w:tblInd w:tblLayout w:tblCellMar$/) && Number(child(child(t,'w:tblPr'),'w:tblW').attrs['w:w']) > 0 &&
    rowsOf(t).every(row => only(child(row,'w:trPr'),/^w:cantSplit(?: w:trHeight)?$/) && cellsOf(row).every(c => only(child(c,'w:tcPr'),/^w:tcW (?:w:gridSpan )?w:tcBorders w:vAlign$/)));
  for (const table of at === undefined ? tables : [tables[at]]) if (table && whole(table)) table.imprint = true;
}
/** 段落在这种表格里、又独占一行的，和正文里的段落一样处理。 */
export const freed = parents => { const at = parents.findLastIndex(n => n.name === 'w:tbl'); return at >= 0 && rebuilt(parents[at]) && cellsOf(parents[at+1]).length === 1; };
// 版记里的一段只带这几样排版属性。图文框、边框、分页、分节都归版记自己管。
const kept = /^w:(?:pStyle|snapToGrid|wordWrap|autoSpaceDE|autoSpaceDN|spacing|ind|jc|tabs|rPr)$/;
/** 段前、段后的空白由行高和表格外面的空白代替，留在格子里会把线和字推开。行距里比字高多出来的，软件都放在字的上面，字就压着下面的线，改成上下平分；来样为这个把字提升几磅的，不用再提升。tall 是一行最高多高。 */
function plain(p, formatter, pitch, most) {
  const props = child(p,'w:pPr'), size = formatter.paragraph(p).size*20, tall = Math.round(Math.min(lineHeight(p,formatter,pitch),most || Infinity));
  if (props) props.children = props.children.filter(n => kept.test(n.name));
  const line = Math.max(Math.round(size*1.2),Math.min(tall,Math.round(size*1.4))), pad = String(Math.max(0,Math.round((tall-line)/2)));
  setProp(p,el('w:spacing',{'w:line':String(line),'w:lineRule':'exact','w:before':pad,'w:after':pad}));
  setProp(p,el('w:snapToGrid',{'w:val':'0'}));
  if (formatter.setting(p,'w:pBdr')) setProp(p,el('w:pBdr',{},['top','left','bottom','right'].map(side => el('w:'+side,{'w:val':'nil'}))));
  for (const r of all(p,'w:r')) { r.children = r.children.filter(n => !containers.includes(n.name) && n.name !== 'w:br'); const own = child(r,'w:rPr'); if (own) own.children = own.children.filter(n => n.name !== 'w:position'); }
  return p;
}
/** 机关靠左、日期靠右：换了机关名称日期也还在右边。 */
function spread({ p, left, right }, width) {
  if (left === undefined) return;
  setProp(p,el('w:jc',{'w:val':'left'}));
  setIndent(p,{left:0,right:0,first:left});
  setProp(p,el('w:tabs',{},[el('w:tab',{'w:val':'right','w:pos':String(Math.round(width-right))})]));
  // 日期后面剩下的空格会把日期往左顶。
  for (const t of runs(p).reverse()) {
    const own = textOf(t);
    if (t.children[0]) t.children[0].value = own.trimEnd();
    if (own.trim()) break;
  }
}
/** 去掉空出来的行。最上面、最下面用外侧那条线，中间只留一条。lines[i] 是第 i 行上面的线，比行数多一条。 */
function fold(rows, lines, stays) {
  const left = [], edges = [];
  let line = lines[0];
  rows.forEach((row,i) => {
    if (stays(row)) { left.push(row); edges.push(line); line = lines[i+1]; }
    else line = left.length ? lines[i+1] || line : line || lines[i+1];
  });
  return { rows:left, lines:[...edges,line] };
}
const sides = ['w:top','w:left','w:bottom','w:right'];
/** 各行上下的线写成格子的边框。 */
function drawLines(rows, lines) {
  rows.forEach((row,i) => { for (const borders of cellsOf(row).map(c => child(child(c,'w:tcPr'),'w:tcBorders'))) {
    const now = {'w:top':lines[i],'w:left':child(borders,'w:left')?.attrs,'w:bottom':i === rows.length-1 && lines[i+1],'w:right':child(borders,'w:right')?.attrs};
    borders.children = sides.filter(side => now[side]).map(side => el(side,{...now[side]}));
  } });
}
/** 把读出来的版记写回去，原处的段落、表格和线都拿走。 */
export function writeImprint(main, region, formatter) {
  const body = bodyOf(main), { width, place, nodes, marks, bottom, ending } = region, { rows, lines } = fold(region.rows,region.lines.length ? Array.from({length:region.rows.length+1},(_,i) => region.lines[i]?.attrs) : [],row => row.stays);
  walk(body,n => { if (n.children) n.children = n.children.filter(c => c.name === 'w:p' || !marks.has(c)); });
  const made = [], pitch = pitchOf(region.section);
  if (rows.length) {
    // 各行的格子可能不一样宽，先排出全部的列。
    const ends = cells => { let sum = 0; return cells.map((c,i) => i === cells.length-1 ? width : Math.round((sum += c.share)*width)); };
    const edges = [...new Set(rows.flatMap(({cells}) => ends(cells)))].sort((a,b) => a-b), table = rows.map(({cells,height,tight}) => {
      const at = ends(cells);
      return el('w:tr',{},[el('w:trPr',{},[el('w:cantSplit'),...(height ? [el('w:trHeight',{'w:val':String(height)})] : [])]),...cells.map((c,k) => {
        const from = at[k-1] || 0, across = edges.filter(x => x > from && x <= at[k]).length, side = (name, on) => on && region.sides[name] ? [el(name,{...region.sides[name]})] : [];
        for (const p of c.paras) plain(p,formatter,pitch,tight && height);
        if (c.ends) spread(c.ends,width);
        return el('w:tc',{},[el('w:tcPr',{},[el('w:tcW',{'w:w':String(at[k]-from),'w:type':'dxa'}),...(across > 1 ? [el('w:gridSpan',{'w:val':String(across)})] : []),
          el('w:tcBorders',{},[...side('w:left',!k),...side('w:right',k === cells.length-1)]),el('w:vAlign',{'w:val':'center'})]),...(c.paras.length ? c.paras : [el('w:p')])]);
      })]);
    });
    drawLines(table,lines);
    // 贴页底的跟着后面那一小段走：那一段在哪一页，版记就在哪一页的页底。普通表格后面也要有一段，否则文件不合规范。
    const place = {'w:leftFromText':'0','w:rightFromText':'0','w:vertAnchor':'margin','w:horzAnchor':'margin','w:tblpXSpec':'left','w:tblpYSpec':'bottom'}, after = el('w:p',{},ending ? [el('w:pPr',{},[ending])] : []);
    flatten(after);
    if (region.outside && !bottom) made.push(gapOf(region.outside));
    made.push(Object.assign(el('w:tbl',{},[el('w:tblPr',{},[...(bottom ? [el('w:tblpPr',place),el('w:tblOverlap',{'w:val':'never'})] : []),el('w:tblW',{'w:w':String(width),'w:type':'dxa'}),el('w:tblInd',none),el('w:tblLayout',{'w:type':'fixed'}),el('w:tblCellMar',{},[el('w:left',none),el('w:right',none)])]),
      el('w:tblGrid',{},edges.map((x,i) => el('w:gridCol',{'w:w':String(x-(edges[i-1] || 0))}))),...table]),{imprint:true}),after);
  }
  body.children = body.children.flatMap((n,i) => [...(i === place ? made : []),...(nodes.has(n) ? [] : [n])]);
}
/** 只占高度的一段。 */
function gapOf(tall) {
  const p = el('w:p');
  flatten(p);
  child(child(p,'w:pPr'),'w:spacing').attrs['w:line'] = String(tall);
  return p;
}
/** 分节合并以后版心可能变宽变窄，版记跟着最后所在的那一节。 */
export function fitImprint(main, widthOf) {
  for (const table of bodyOf(main).children.filter(n => n.name === 'w:tbl' && rebuilt(n))) {
    const size = child(child(table,'w:tblPr'),'w:tblW').attrs, was = Number(size['w:w']), now = widthOf(all(table,'w:p')[0]);
    if (was === now) continue;
    for (const n of [...all(table,'w:tblW'),...all(table,'w:gridCol'),...all(table,'w:tcW')]) n.attrs['w:w'] = String(Math.round(Number(n.attrs['w:w'])*now/was));
    for (const n of all(table,'w:tab')) if (val(n) === 'right') n.attrs['w:pos'] = String(Number(n.attrs['w:pos'])+now-was);
  }
}
/** 填好以后收拾版记：空着的行去掉，一行都没有填的整个去掉。正文最后一段、落款、附注和版记排在同一页，不让版记单独占一页。flow 是新写的正文段落，count 数一段排成几行。 */
export function settleImprint(doc, flow, join, count) {
  const body = bodyOf(doc), list = body.children, at = list.findLastIndex(n => n.name === 'w:tbl' && rebuilt(n));
  if (at < 0) return false;
  const table = list[at], every = rowsOf(table), edge = (row, side) => child(all(row,'w:tcBorders')[0],side)?.attrs;
  const { rows, lines } = fold(every,[...every.map(row => edge(row,'w:top')),edge(every.at(-1),'w:bottom')],row => all(row,'w:p').some(p => textOf(p).trim()));
  if (!rows.length) { body.children = list.filter(n => n !== table); return true; }
  // 只剩下贴着版记、写在线上面的那一行，下面什么都没有，线也不要。
  if (every.length > 1 && rows.length === 1 && rows[0] === every[0] && !lines[0]) lines.fill(undefined);
  drawLines(rows,lines);
  // 折成几行的，行与行照来样的行距，上面多出来的空白在下面补上一些。
  for (const p of rows.flatMap(row => all(row,'w:p'))) {
    const space = child(child(p,'w:pPr'),'w:spacing')?.attrs, pad = Number(space?.['w:before']) || 0;
    if (pad && count(p) > 1) Object.assign(space,{'w:line':String(Number(space['w:line'])+pad*2),'w:before':'0'});
  }
  table.children = [...table.children.filter(n => n.name !== 'w:tr'),...rows];
  for (const row of rows.slice(0,-1)) for (const p of all(row,'w:p')) join(p);
  const from = Math.max(list.findLastIndex(n => flow.has(n)),list.findLastIndex(n => n.filled === 'closing')), above = list.slice(from,at);
  // 中间另起一页的照来样；隔得太远的连不起来。
  if (from >= 0 && above.length < 20 && !above.some(turns)) for (const n of above) if (solid(n)) for (const p of own(n)) join(p);
  return true;
}
