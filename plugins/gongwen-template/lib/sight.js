import { el, textOf, txt, walk } from './xml.js';

// 识别看到的文字。段落里的 w:tab、软换行不是字，单看 w:t 是看不见的，「联系人：某某〔制表符〕电话：某某」会粘成一栏。
// 从打开来样起，段落的 text 和各栏的起止都把它们算作一个字；编译要按 w:t 里的字改文件，开头用 onRuns 换回去。只有这两头知道有差别。
const mark = n => ['w:tab','w:ptab'].includes(n.name) ? '\t' : n.name === 'w:cr' || n.name === 'w:br' && !/^(?:page|column)$/.test(n.attrs['w:type']) ? '\n' : '';
/** 一段里按先后排的字和断开。段落属性里的制表位也叫 w:tab，不算；套在里面的文本框另算。 */
function parts(p) {
  const found = [];
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p' || n.name === 'w:pPr') return false;
    if (n.name === 'w:t') found.push({n,text:textOf(n)});
    else if (mark(n)) found.push({n,run:parents.at(-1),text:mark(n),cut:true});
  });
  return found;
}
/** 一段看得见的文字。 */
export const seen = p => parts(p).map(x => x.text).join('');
/** 要跟着一起换位置的：各栏，和先留空给人手写的几栏。两头换算、复制都从这里走，哪一头也不会漏。 */
const placed = b => [...b.slots,...b.spare || []];
/** 复制一段，各栏也各复制一份。换位置是直接改的，不复制就会改到别处还在用的那一份。 */
export const copied = b => ({...b,slots:b.slots.map(s => ({...s})),...(b.spare ? {spare:b.spare.map(s => ({...s}))} : {})});
/** 每处断开前面有几个 w:t 里的字。 */
function cutsIn(list) {
  const cuts = [];
  let at = 0;
  for (const x of list) if (x.cut) cuts.push(at); else at += x.text.length;
  return cuts;
}
/** 空着的内容控件，前面有几个字、几处断开。断开两边各有一个空控件的，前面的字一样多，只有它自己的位置分得开。 */
function hollow(list) {
  const found = new Map();
  let at = 0, cuts = 0;
  for (const x of list) if (x.cut) cuts++; else {
    for (let c = x.n.control; c; c = c.parent) (found.get(c) || found.set(c,{at,cuts}).get(c)).end = at+x.text.length;
    at += x.text.length;
  }
  return [...found.values()].filter(x => x.at === x.end);
}
/** 刚打开的段落：字和各栏的起止，从只数 w:t 里的字，换成看得见的文字。 */
export function sighted(b) {
  const list = parts(b.node), cuts = cutsIn(list);
  if (!cuts.length) return b;
  // 从断开后面的第一个字算起，到断开前面的最后一个字为止。空着的一栏接在断开后面，和写进文件的位置一样；是空控件的，照它自己在哪一边。
  const from = i => i+cuts.filter(c => c <= i).length, to = i => i+cuts.filter(c => c < i).length, blank = s => s.end <= s.start, controls = hollow(list);
  const spot = s => { const own = controls.filter(x => x.at === s.start), same = b.slots.filter(x => blank(x) && x.start === s.start); return own.length === same.length ? s.start+own[same.indexOf(s)].cuts : from(s.start); };
  return {...b,text:list.map(x => x.text).join(''),slots:b.slots.map(s => ({...s,...(blank(s) ? {start:spot(s),end:spot(s)} : {start:from(s.start),end:to(s.end)})}))};
}
/**
 * 编译用：字和各栏的起止换回只数 w:t 里的字，直接改传进来的这一段。from 是定位置时看的那一段，文本框旧画法那一份记的是正本的位置。
 * 两份的字一样，断开的地方不一定一样，所以先换成「第几个字、同一处第几个断开后面」，再到自己这一段里找。
 * 空着的一栏记下填在哪个 w:t 里（holder）；后面紧跟着断开的，在断开前面留一个放字的地方，不然会写到断开后面、和下一栏粘在一起。
 */
export function onRuns(b, from = b.node) {
  const list = parts(b.node), own = cutsIn(list), cuts = cutsIn(parts(from)), held = new Map();
  if (!own.length && !cuts.length) return;
  const before = i => { let n = 0; while (n < cuts.length && cuts[n]+n < i) n++; return n; };
  for (const s of placed(b)) {
    const n = before(s.start), start = s.start-n, end = s.end-before(s.end), blank = s.start === s.end;
    Object.assign(s,{start,end});
    if (!blank) continue;
    // 同一处有几个断开的，照正本排在第几个后面；自己这一份没有那么多的，排在最后一个后面。
    const first = own.filter(c => c < start).length, here = own.filter(c => c === start).length, turn = first+Math.min(n-cuts.filter(c => c < start).length,here);
    let k = 0, at = 0, found, next;
    for (const x of list) {
      if (x.cut) { if (k++ === turn) { next = x; break; } }
      else { if (k === turn && at === start) found ??= x.n; at += x.text.length; }
    }
    if (next && turn < first+here && !held.has(next)) { const t = el('w:t',{},[txt('')]); next.run.children.splice(next.run.children.indexOf(next.n),0,t); held.set(next,t); }
    found ??= next && held.get(next);
    if (found) s.holder = found;
  }
  const gone = new Set(cuts.map((c,i) => c+i));
  b.text = b.text.split('').filter((_,i) => !gone.has(i)).join('');
}
/** 记着的文字和这一段文件里的是不是一回事。只有换成空白的地方可以不一样。对不上的，照位置去改就会改错地方。 */
export function onFile(b) {
  const text = parts(b.node).filter(x => !x.cut).map(x => x.text).join('');
  return text === b.text || text.length === b.text.length && text.split('').every((c,i) => c === b.text[i] || !b.text[i].trim());
}

// 标题、栏目、落款、编号都写在一段的两头。再长的段落只给识别看开头 300 个字和结尾 100 个字，认的规则不管怎么写，都不会被一段几万字的话拖住。
// 有的一行是靠几十个空格把几栏排开的，字数全是空格凑出来的，先把长串的空格、下划线缩到前后各 4 个，缩完还长才只留两头，不然中间那一栏就看不见了。
const LONG = 400, HEAD = 300, EDGE = 4;
/** 太长的一段，识别看得见的是原文里的哪几截。不长的不用裁。 */
function kept(text) {
  if (text.length <= LONG) return;
  const list = [];
  let at = 0;
  for (const m of text.matchAll(/([\s_])\1{8,}/g)) { list.push([at,m.index+EDGE]); at = m.index+m[0].length-EDGE; }
  list.push([at,text.length]);
  const total = list.reduce((n,[a,z]) => n+z-a,0);
  if (total <= LONG) return list;
  // from 到 to 是缩短以后要裁掉的中间一截。
  const from = HEAD, to = total-(LONG-HEAD), out = [];
  let n = 0;
  for (const [a,z] of list) {
    if (n < from) out.push([a,Math.min(z,a+from-n)]);
    if (n+z-a > to) out.push([Math.max(a,a+to-n),z]);
    n += z-a;
  }
  return out;
}
const pick = (text, list) => list ? list.map(([a,z]) => text.slice(a,z)).join('') : text;
/** 原文里的位置在识别看到的文字里是第几个字；落在裁掉的那一截里的，算在断开的地方。 */
const short = (list, i) => { let n = 0; for (const [a,z] of list) { if (i <= z) return n+Math.max(0,i-a); n += z-a; } return n; };
/** 反过来。正好在断开的地方时，一栏的末尾跟着前一截，开头跟着后一截。 */
const long = (list, i, end) => { let n = 0; for (const [a,z] of list) { if (i < n+z-a || end && i === n+z-a) return a+i-n; n += z-a; } return list.at(-1)[1]; };
/** 识别用的一段：太长的只留两头，原来的字记在 full 上。直接改传进来的这几段，认完要用 whole 换回来。 */
export function brief(blocks) {
  for (const b of blocks) if (b.full === undefined && b.text.length > LONG) {
    const list = kept(b.text);
    for (const s of placed(b)) { const own = [s.start,s.end]; Object.assign(s,{start:short(list,s.start),end:short(list,s.end)}); s.whole = [...own,s.start,s.end]; }
    b.full = b.text;
    b.text = pick(b.text,list);
  }
  return blocks;
}
/** 来样这一段原来的字，识别用的那么长。 */
export const written = b => { const text = b.original ?? b.text; return pick(text,kept(text)); };
/** 只看不改的地方用：太长的几段换成识别用的副本，其余照旧。 */
export const briefly = blocks => blocks.map(b => b.text.length > LONG ? brief([copied(b)])[0] : b);
/** 认完以后换回全文。各栏的位置跟着换回去；断开的地方两边都被留空的，裁掉的那一截也换成空白。 */
export function whole(blocks, blank) {
  for (const b of blocks) if (b.full !== undefined) {
    const list = kept(b.full), was = pick(b.full,list);
    for (const s of placed(b)) {
      const [start,end,a,z] = s.whole || [];
      delete s.whole;
      Object.assign(s,s.start === a && s.end === z ? {start,end} : {start:long(list,s.start),end:long(list,s.end,s.end > s.start)});
    }
    if (b.text !== was) {
      let out = '', n = 0;
      for (const [k,[a,z]] of list.entries()) {
        out += b.text.slice(n,n += z-a);
        const next = list[k+1], middle = next && b.full.slice(z,next[0]);
        if (next) out += b.text[n-1] !== was[n-1] || b.text[n] !== was[n] ? blank(middle) : middle;
      }
      b.text = out;
    } else b.text = b.full;
    delete b.full;
  }
  return blocks;
}
/** 太长的一段里，认的时候没看见、又不在哪一栏里的那一截有没有字。有的话不能说「看过了，可以原样留下」。 */
export function unseen(b) {
  if (b.full === undefined) return false;
  const [all] = whole([copied(b)],text => ' '.repeat(text.length)), list = kept(b.full), hidden = all.text.split('');
  for (const s of all.slots) hidden.fill(' ',s.start,s.end);
  return list.some(([,z],i) => list[i+1] && /[^\s_]/.test(hidden.slice(z,list[i+1][0]).join('')));
}
/** 这一段的全文，识别裁短了的也是。能不能原样留下，一律看它。 */
export const fullText = b => b.full ?? b.text;
