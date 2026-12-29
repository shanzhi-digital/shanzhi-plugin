import { all, child, el, textOf, walk } from './xml.js';
import { MAIN, runs } from './ooxml-parser.js';
import { areaWidths, isBreak, setIndent, setProp } from './adjust.js';
import { columnsOf } from './settings.js';
import { containers } from './graphics.js';

// 落款：有几行、每行是谁、对着哪条竖线。来样靠空格、缩进、换行还是小表格摆出来的，都在这里读成一条竖线，再用真正的对齐写回去，名称和日期多长都不会散。

const val = n => n?.attrs['w:val'], turned = p => { const n = child(child(p,'w:pPr'),'w:bidi'); return n && !['0','false','off'].includes(val(n)); };
// 「××××年××月××日」里的叉用的是中文字体，占一个字宽。
const han = ch => ch.codePointAt(0) > 255 || ch === '×';
/** 从第 from 个字起，一行排到第几个字之前。数字、字母连着的不从中间断开；一个字也放不下的照样放一个。 */
function cutAt(list, from, limit) {
  let over = from+1;
  while (over < list.length && list[over].x+list[over].wide <= limit) over++;
  const joined = i => i > from && i < list.length && /[\dA-Za-z]/.test(list[i].ch) && /[\dA-Za-z]/.test(list[i-1].ch) && list[i].at === list[i-1].at+1;
  let i = over;
  while (joined(i)) i--;
  return i > from ? i : over;
}
/**
 * 一段字实际排成几行、每行从哪到哪，单位是二十分之一磅，从版心左边量起。字号、字距、空格各按自己那一截算。
 * 写满一行自己折下去的也算一行。返回的每行是 { from, to, text, chars }，chars 是每个字在整段文字里的次序和左右位置。slip 是照算放不下、往左收了多少。wide 是半角空格按几个字宽算，不写的照字体。hang 是靠右的一行不算行尾空格。
 */
export function linesOf(p, { paragraph, styleSize, spaceWidth, setting }, width, wide, hang) {
  const f = paragraph(p), usual = styleSize(p) || f.size, stops = (setting(p,'w:tabs')?.children || []).filter(n => n.attrs && !/^(?:clear|bar)$/.test(val(n))).map(n => ({x:Number(n.attrs['w:pos']) || 0,kind:val(n)})).sort((a,b) => a.x-b.x);
  const lines = [], marks = [];
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p') return false;
    const run = parents.at(-1);
    if (run?.name !== 'w:r') return;
    if (n.name === 'w:tab') marks.push({tab:true});
    else if (isBreak(n)) marks.push({cut:true});
    else if (n.name === 'w:t') {
      const props = child(run,'w:rPr'), size = (Number(val(child(props,'w:sz')))/2 || usual)*20, gap = Number(val(child(props,'w:spacing'))) || 0, scale = (Number(val(child(props,'w:w'))) || 100)/100, narrow = spaceWidth(run,p);
      for (const ch of textOf(n)) marks.push({ch,wide:(ch === ' ' ? wide || narrow : ch === '\u00a0' ? narrow : han(ch) && ch !== '\u2002' ? 1 : 0.5)*size*scale+gap,size});
    }
  });
  // 汉字和数字、字母挨着的地方，软件自动空出四分之一个字。
  const between = (a, b) => a && han(a.ch) !== han(b.ch) && /[\p{L}\p{N}]/u.test(a.ch) && /[\p{L}\p{N}]/u.test(b.ch) ? b.size/4 : 0;
  // 先不管折行，把每一截排在一条直线上。
  const rows = [[]];
  // 从后往前记下每一处后面最近的制表符或换行，几万个制表符也只走一遍。
  const upto = [];
  for (let i = marks.length, near = i; i-- > 0;) { upto[i] = near; if (marks[i].tab || marks[i].cut) near = i; }
  let at = 0, x = Math.max(0,f.left+f.first), before, nth = 0;
  for (const [i,m] of marks.entries()) {
    if (m.cut) { rows.push([]); x = Math.max(0,f.left); before = undefined; nth = 0; continue; }
    if (m.tab) {
      while (stops[nth]?.x <= x+1) nth++;
      const next = stops[nth], rest = marks.slice(i+1,upto[i]), wide = rest.reduce((sum,n,k) => sum+n.wide+between(rest[k-1],n),0);
      // 右对齐、居中的制表位，后面那几个字往左让。
      x = !next ? (Math.floor(x/420)+1)*420 : Math.max(x,next.x-({right:wide,center:wide/2}[next.kind] || 0));
      before = undefined;
      continue;
    }
    x += between(before,m);
    rows.at(-1).push({...m,at,x});
    x += m.wide;
    at += m.ch.length;
    before = m;
  }
  const limit = width-f.right, first = Math.max(0,f.left+f.first);
  rows.forEach((row,i) => {
    const rest = row.filter(c => c.ch.trim());
    // 排到第几个字，这一行的字往左挪了多少。字的位置不改，几万字的一段才不用一遍遍复制。
    let origin = i ? Math.max(0,f.left) : first, head = 0, back = 0;
    // 靠右的一行，Word 把行尾的空格也算进宽度，字被往左顶；空格多宽是估的，超出两个字以内当顶满一行，再多就说不准，不算。居中的只有不间断空格这一类确定要算。
    const ends = [rest.at(-1),row.findLast(c => f.align === 'right' && !hang || !/[ \u3000]/.test(c.ch))].map(c => c ? c.x+c.wide : 0), after = ends[1]-ends[0];
    while (head < rest.length) {
      const last = rest.at(-1), over = last.x-back+last.wide-limit, lead = rest[head].x-back-origin;
      // 空格实际多宽要看用户的字体，估不准。前面空着、字也不多的一行，来样原来放得下，正好顶到右边。
      const slip = over > 0 && lead > 0 && last.x+last.wide-rest[head].x < limit*0.8 ? over : 0, stop = over > slip+last.size*0.3 ? cutAt(rest,head,limit+back) : rest.length, part = rest.slice(head,stop), end = part.at(-1), by = back+slip;
      const from = part[0].x-by, to = end.x+end.wide-by, spare = limit-to, room = spare-(stop < rest.length || after > spare+last.size*2 ? 0 : Math.min(after,Math.max(0,spare))), shift = f.align === 'right' ? room : f.align === 'center' ? room/2 : 0;
      lines.push({slip,from:from+shift,to:to+shift,text:part.map(c => c.ch).join(''),chars:part.map(c => ({at:c.at,from:c.x-by+shift,to:c.x+c.wide-by+shift}))});
      head = stop;
      if (head < rest.length) back = rest[head].x-(origin = Math.max(0,f.left));
    }
  });
  // 写着从右往左排的，左右是反的。
  return turned(p) ? lines.map(l => { const by = width-l.to-l.from; return {...l,from:l.from+by,to:l.to+by,chars:l.chars.map(c => ({...c,from:c.from+by,to:c.to+by}))}; }) : lines;
}

/**
 * 一段排成几行，算行尾空格的和不算的各量一遍，不算的只有靠右、行尾真有空格的才量。
 * 半角空格有的软件按半个字宽排，有的窄一半。落款是往右推的，单位、日期各自不折行就按宽的算；一段里有一行放得下就行，放不下的那行跟着它。split 数要紧的字占了几行。
 */
export function rowsOf(p, formatter, area, split = list => list.length) {
  const f = formatter.paragraph(p), u = f.size*20, ways = [0.5,undefined,0.25].map(wide => linesOf(p,formatter,area,wide)), lines = ways.find(list => split(list) === split(ways[2]) && list.some(l => l.slip <= u*2.5)) || ways[2];
  return { f, u, align:f.align, lines, hung:f.align === 'right' && /[ \u3000]$/.test(f.text) && linesOf(p,formatter,area,0.5,true) };
}
const sides = { left:l => l.from, mid:l => (l.from+l.to)/2, right:l => l.to };
/** 行尾的空格也有软件不算。算上以后挨着的几行是散的，就不算；几行摆法不一样的，不算才对得齐也不算。靠右的「年　月　日」年份空着，前面留着两个字的地方，敲了几个空格都从那里算起。 */
export function skipsTails(rows) {
  const u = Math.max(...rows.map(r => r.u)), apart = key => { const list = rows.flatMap(r => (r[key] || r.lines).map(l => r.align === 'right' && /^年/.test(l.text) ? {...l,from:l.from-u*2} : l)); return Math.min(...Object.values(sides).map(side => Math.max(...list.map(side))-Math.min(...list.map(side)))); };
  return rows.some(r => r.hung) && (rows.every(r => r.align === 'right' && r.lines.length) ? apart('lines') >= u*2.5 : apart('hung') < apart('lines')-u/2);
}

const isDate = s => /^date/.test(s.key) || /^成文日期/.test(s.label), signs = s => /^signer(?:_|$)/.test(s.key) || /^落款/.test(s.label) || isDate(s);
const wideOf = (p, formatter) => { const [line] = linesOf(p,formatter,1e6); return line ? line.to-line.from : 0; };
/** 一段里除了要填的落款、日期，没有别的字，也没有画给人填写的横线。 */
const simple = b => {
  if (b.disposition !== 'FIELD' || !b.slots.length || !b.slots.every(signs) || b.slots.reduceRight((t,s) => t.slice(0,s.start)+t.slice(s.end),b.text).trim()) return false;
  return !all(b.node,'w:r').some(r => !textOf(r).trim() && all(r,'w:t').length && !['none',undefined].includes(val(child(child(r,'w:rPr'),'w:u'))));
};
/** 只用来摆落款的小表格：没有线，每行至多一格有字，都是落款、日期。换成一段一行，格子离版心左右多远写成缩进。浮动的说不准在哪儿，不动。 */
export function unwrapClosing(main, blocks, { paragraph }) {
  const body = child(child(main,'w:document'),'w:body'), width = areaWidths(main), byNode = new Map(blocks.map(b => [b.node,b])), drawn = n => (n?.children || []).some(c => c.attrs && !['none','nil',undefined].includes(val(c)) && !/^ffffff$/i.test(c.attrs['w:color'] || ''));
  body.children = body.children.flatMap(table => {
    const props = child(table,'w:tblPr'), side = val(child(props,'w:jc'));
    if (table.name !== 'w:tbl' || child(props,'w:tblpPr') || all(table,'w:tblBorders').concat(all(table,'w:tcBorders')).some(drawn) || !child(props,'w:tblBorders') && child(props,'w:tblStyle')) return [table];
    const written = all(table,'w:tr').map(row => row.children.filter(n => n.name === 'w:tc').map(cell => all(cell,'w:p').map(p => byNode.get(p)).filter(b => b?.text.trim())).filter(list => list.length));
    if (!written.flat(2).length || !written.flat(2).every(simple) || written.some(cells => cells.length > 1)) return [table];
    const list = written.flat(2), area = width(list[0].node), grid = all(child(table,'w:tblGrid'),'w:gridCol').map(n => Number(n.attrs['w:w']) || 0), sum = (from, to) => grid.slice(from,to).reduce((a,b) => a+b,0);
    const start = side === 'center' ? (area-sum(0))/2 : /^(?:right|end)$/.test(side) ? area-sum(0) : Number(child(props,'w:tblInd')?.attrs['w:w']) || 0;
    if (sum(0)) for (const row of all(table,'w:tr')) {
      let at = 0;
      for (const cell of row.children.filter(n => n.name === 'w:tc')) {
        const from = start+sum(0,at), to = start+sum(0,at += Number(val(child(child(cell,'w:tcPr'),'w:gridSpan'))) || 1);
        for (const p of all(cell,'w:p')) { const f = paragraph(p); setIndent(p,{left:f.left+Math.max(0,from),right:f.right+Math.max(0,area-to)}); }
      }
    }
    for (const b of list) b.cell = false;
    return list.map(b => b.node);
  });
}
/**
 * 每行落款、日期对着哪条竖线。side 是 left、mid、right：左边齐、以它为中线、右边齐；from 是这条线离版心哪一边多远，中线在版心正中的不写。
 * 挨着的几行看哪一边对得最齐，差得都远的各看各的。一行里并排写两栏的不动。返回的每项是一段，rows 是它要拆成的几行。
 */
export function readClosing(main, blocks, formatter) {
  const width = areaWidths(main), found = [], groups = [], columned = new Set();
  let waiting = [];
  // 分成两栏排的，各在哪一栏看不出来。
  walk(main,n => { if (n.name === 'w:p') waiting.push(n); if (n.name === 'w:sectPr') { if (columnsOf(n) > 1) for (const p of waiting) columned.add(p); waiting = []; } });
  let open = null;
  for (const b of blocks) {
    if (b.part !== MAIN || b.box) continue;
    if (!b.text.trim()) continue;
    const plain = !b.cell && simple(b), dated = !b.cell && b.disposition === 'FIELD' && b.slots.find(isDate);
    if (!plain && !dated) { open = null; continue; }
    const area = width(b.node), { f, u, lines, hung } = rowsOf(b.node,formatter,area,list => b.slots.reduce((n,s) => n+list.filter(l => l.chars.some(c => c.at >= s.start && c.at < s.end)).length,0));
    const spots = (s, lines) => lines.map(l => ({ l, list:l.chars.filter(c => c.at >= s.start && c.at < s.end) })).filter(({list}) => list.length).map(({l,list}) => ({from:list[0].from,to:list.at(-1).to,text:l.text})), on = s => lines.findIndex(l => l.chars.some(c => c.at >= s.start && c.at < s.end)), gap = (a, c) => b.text.slice(a.end,c.start).length, breaks = all(b.node,'w:br').some(isBreak);
    // 单位和日期写在一段里的，拆成两行；日期开头还挤在单位那一行上的，看不出准位置，跟着单位。中间空得多、又排得进一行的，是并排的两栏。
    if (b.slots.length > 1 && (!b.slots.some(isDate) || b.slots.every(isDate) || b.slots.some((s,i) => i && !breaks && gap(b.slots[i-1],s) >= 4 && on(s) === on(b.slots[i-1])))) { open = null; continue; }
    // 前面写着别的栏目的日期，自己不动，给没有准位置的单位作参照。
    const rows = (plain ? b.slots : [dated]).map((s,i) => ({ s, lines:spots(s,lines), hung:hung && spots(s,hung), area, u, align:f.align, beside:!isDate(s) && inColumns(b.text.slice(s.start,s.end)), loose:i > 0 && on(s) === on(b.slots[i-1]) || columned.has(b.node), still:!plain, tight:f.align !== 'right' && lines.some(l => l.slip > u && l.chars.some(c => c.at >= s.start && c.at < s.end)) }));
    // 双方各写一家单位、一个日期的，各算一组。
    if (!open || open[0].area !== area || open.some(r => !isDate(r.s)) && isDate(open.at(-1).s) && !isDate(rows[0].s)) groups.push(open = []);
    open.push(...rows);
    if (plain) found.push({ b, rows });
  }
  for (const group of groups) {
    // 几家单位并排写成一行、两行的，新写的一家一行，都对着日期；没有日期可对的，还从原来的地方写起。
    if (group.some(r => r.beside) && group.some(r => isDate(r.s))) for (const r of group) if (!isDate(r.s)) r.loose = true;
    // 照算放不下、往左收了一截的，位置不准，跟着量得准的。右对齐的不管空多少都顶到右边，不算。
    if (group.some(r => !r.tight && !r.still)) for (const r of group) if (r.tight) r.loose = true;
    const { area } = group[0], u = Math.max(...group.map(r => r.u)), flush = group.every(r => r.align === 'right' && r.lines.length);
    if (skipsTails(group)) for (const r of group) r.lines = r.hung || r.lines;
    const sure = group.filter(r => !r.loose && r.lines.length), firm = sure.some(r => !r.still) ? sure.filter(r => !r.still) : sure, lines = firm.flatMap(r => r.lines), last = (firm.findLast(r => isDate(r.s)) || firm.at(-1) || group[0]).lines.at(-1);
    // 都看不出来的，照常见的写法：日期右边空四个字，单位对着日期。
    if (!firm.length) { for (const row of group) Object.assign(row,{side:'mid',from:u*8}); continue; }
    const spread = side => { const at = lines.map(sides[side]); return (Math.max(...at)-Math.min(...at))/u; }, centered = !flush && lines.every(l => Math.abs(sides.mid(l)-area/2) < area*0.06), put = (row, side, at) => { row.side = side; row.from = side === 'left' ? at : side === 'mid' && Math.abs(at-area/2) < area*0.06 ? undefined : area-at; };
    const one = lines.length === 1, tight = one || spread('right') < 0.8 && spread('mid') < 0.8;
    // 都写明靠右的，左边对得齐是碰巧。
    const best = flush && group.some(r => r.loose) ? 'right' : centered || group.some(r => r.loose) ? 'mid' : spread('left') < 2.5 && lines.every(l => l.from < u*2.5) ? 'left' : tight ? (one ? group[0].align === 'right' || area-last.to < u*(isDate(group[0].s) ? 1.5 : 3) : area-last.to < u*3) ? 'right' : 'mid' : Object.keys(sides).filter(side => side !== 'left' || !flush).sort((a,b) => spread(a)-spread(b))[0];
    const shared = centered || spread(best) < 2.5;
    for (const row of group) {
      const side = shared ? best : 'mid', at = side === 'right' ? Math.max(...lines.map(l => l.to)) : side === 'left' ? Math.min(...lines.map(l => l.from)) : sides.mid(last), own = !row.loose && side !== 'mid' && row.lines.length && (side === 'right' ? Math.max(...row.lines.map(l => l.to)) : Math.min(...row.lines.map(l => l.from)));
      // 错开一个字以上的是有意的：国标里日期比单位往右移两个字，或者单位右空两字、日期右空四字。
      if (shared || row.loose) { put(row,side,own !== false && Math.abs(own-at) > u*1.2 ? own : at); continue; }
      const line = row.lines.reduce((a,b) => b.to-b.from > a.to-a.from ? b : a), mine = row.align === 'center' ? 'mid' : row.align !== 'right' && line.from < Math.max(u*2.5,area-line.to) ? 'left' : 'right';
      put(row,mine,sides[mine](line));
    }
  }
  return found;
}
/** 几家单位并排写在一行里。 */
export const inColumns = text => /\S\s{3,}\S/.test(text.trim());
/** 来样并排写的那一行从哪里写起：填的也是并排写的，还从那里写。 */
export const besideOf = closing => Object.fromEntries(closing.flatMap(({rows}) => rows).filter(r => r.beside && r.lines.length && r.side !== 'left').map(r => [r.s.key,Math.round(Math.max(0,r.lines[0].from))]));
/** 对着竖线写。中线两边留得一样宽，字才会居中在它上面。 */
export function place(p, side, left, right) {
  if (turned(p)) setProp(p,el('w:bidi',{'w:val':'0'}));
  setIndent(p,{left,right,first:0});
  setProp(p,el('w:jc',{'w:val':{left:'left',mid:'center',right:'right'}[side]}));
}
const none = name => ({[name]:'0',[name+'Lines']:'0',[name+'Autospacing']:'0'});
/** 文字已经换成填写的位置以后，把读出来的几行写回去。 */
export function writeClosing(main, closing) {
  const width = areaWidths(main), body = child(child(main,'w:document'),'w:body'), made = new Map();
  for (const { b, rows } of closing) {
    const copies = rows.map((row,i) => i ? structuredClone(b.node) : b.node);
    // 段前、段后的空只留在头尾两行外侧，样式里带来的也一样。
    if (rows.length > 1) copies.forEach((p,i) => setProp(p,el('w:spacing',{...child(child(p,'w:pPr'),'w:spacing')?.attrs,...i && none('w:before'),...i < rows.length-1 && none('w:after')})));
    copies.forEach((p,i) => {
      const { side, from } = rows[i], area = width(b.node), slot = '⟦GWT:'+rows[i].s.key+'⟧';
      for (const t of runs(p)) if (t.children[0]) t.children[0].value = textOf(t).includes(slot) ? slot : '';
      walk(p,n => { if (n !== p && n.name === 'w:p') return false; if (n.children) n.children = n.children.filter(c => !(n.name === 'w:r' && (c.name === 'w:tab' || c.attrs && isBreak(c)) || i && (containers.includes(c.name) || /^w:bookmark/.test(c.name)))); });
      const axis = side === 'mid' && from !== undefined ? area-2*from : 0;
      place(p,side,side === 'left' ? from : Math.max(0,axis),side === 'right' ? from : Math.max(0,-axis));
    });
    if (copies.length > 1) made.set(b.node,copies);
  }
  if (made.size) body.children = body.children.flatMap(n => made.get(n) || [n]);
}
/** 填好以后，名称太长、在这条竖线上放不下的，整组一起往左让，对得齐才好看。list 是填好的落款和日期。 */
export function fitClosing(list, formatter, widthOf) {
  const groups = new Map();
  for (const p of list) { const f = formatter.paragraph(p), id = [f.align,JSON.stringify(child(child(p,'w:pPr'),'w:ind')?.attrs),widthOf(p)].join(); groups.set(id,[...groups.get(id) || [],{p,...f}]); }
  for (const group of groups.values()) {
    const [{ p, align, size, left, right }] = group, area = widthOf(p), wide = Math.max(...group.map(x => wideOf(x.p,formatter)))+size*2;
    if (left+right+wide <= area) continue;
    const spare = Math.max(0,area-wide), side = {center:'mid',right:'right',left:'left'}[align];
    for (const x of group) if (side) place(x.p,side,side === 'right' ? 0 : left ? spare : 0,side === 'left' ? 0 : right ? spare : 0);
  }
}
