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
/** 各处断开的前面有几个 w:t 里的字。 */
function cutsOf(list) {
  const cuts = [];
  let at = 0;
  for (const x of list) if (x.cut) cuts.push(at); else at += x.text.length;
  return cuts;
}
/** 各栏的起止，从只数 w:t 里的字，换成看得见的文字。从断开后面的第一个字算起，到断开前面的最后一个字为止。空着的一栏接在断开后面，和写进文件的位置一样。 */
function placed(slots, cuts) {
  const from = i => i+cuts.filter(c => c <= i).length, to = i => i+cuts.filter(c => c < i).length;
  return slots.map(s => ({...s,start:from(s.start),end:s.end > s.start ? to(s.end) : from(s.end)}));
}
/** 刚打开的段落：字和各栏的起止，从只数 w:t 里的字，换成看得见的文字。 */
export function sighted(b) {
  const list = parts(b.node), cuts = cutsOf(list);
  return cuts.length ? {...b,text:list.map(x => x.text).join(''),slots:placed(b.slots,cuts)} : b;
}
/**
 * 文本框存了新旧两份写法，node 是另一份里的同一段。字照 b 现在的（留空的已经换成空白），断开照 node 自己的，各栏的位置跟着重算：两份里制表符、换行的个数可以不一样。
 * 两份的字对不上时返回 null，不能照着位置改。
 */
export function twinned(b, node) {
  const from = parts(b.node), to = parts(node), skip = new Set(cutsOf(from).map((c,i) => c+i)), plain = b.text.split('').filter((_,i) => !skip.has(i)).join(''), own = to.filter(x => !x.cut).map(x => x.text).join('');
  if (!sameWords(own,plain,b.wiped)) return null;
  const old = cutsOf(from), cuts = cutsOf(to), back = i => i-old.filter((c,k) => c+k < i).length, list = slots => placed(slots.map(s => ({...s,start:back(s.start),end:back(s.end)})),cuts);
  let at = 0;
  return {text:to.map(x => x.cut ? x.text : plain.slice(at,at += x.text.length)).join(''),slots:list(b.slots),...(b.spare && {spare:list(b.spare)})};
}
/** 记着的字和文件里这一段的字是不是一样。wiped 是有几栏留空了，那几个字记成空白，字数不变。 */
export const sameWords = (own, text, wiped) => own === text || !!wiped && own.length === text.length && own.split('').every((c,i) => c === text[i] || !text[i].trim());
/** 编译用：字和各栏的起止换回只数 w:t 里的字，直接改传进来的这一段。空着的一栏后面紧跟着断开的，在断开前面留一个放字的地方，不然会写到断开后面、和下一栏粘在一起。 */
export function onRuns(b) {
  const list = parts(b.node), cuts = [];
  let at = 0;
  for (const x of list) { if (x.cut) cuts.push({...x,at}); at += x.text.length; }
  if (!cuts.length) return;
  const back = i => i-cuts.filter(c => c.at < i).length;
  for (const s of [...b.slots,...b.spare || []]) {
    const start = back(s.start), end = back(s.end), next = start === end && cuts.find(c => c.at === s.start);
    if (next && !next.held) { next.run.children.splice(next.run.children.indexOf(next.n),0,el('w:t',{},[txt('')])); next.held = true; }
    Object.assign(s,{start,end});
  }
  const own = new Set(cuts.map(c => c.at));
  b.text = b.text.split('').filter((_,i) => !own.has(i)).join('');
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
    for (const s of b.slots) { const own = [s.start,s.end]; Object.assign(s,{start:short(list,s.start),end:short(list,s.end)}); s.whole = [...own,s.start,s.end]; }
    b.full = b.text;
    b.text = pick(b.text,list);
  }
  return blocks;
}
/** 来样这一段原来的字，识别用的那么长。 */
export const written = b => { const text = b.original ?? b.text; return pick(text,kept(text)); };
/** 只看不改的地方用：太长的几段换成识别用的副本，其余照旧。 */
export const briefly = blocks => blocks.map(b => b.text.length > LONG ? brief([{...b,slots:b.slots.map(s => ({...s}))}])[0] : b);
/** 认完以后换回全文。各栏的位置跟着换回去；断开的地方两边都被留空的，裁掉的那一截也换成空白。 */
export function whole(blocks, blank) {
  for (const b of blocks) if (b.full !== undefined) {
    const list = kept(b.full), was = pick(b.full,list);
    for (const s of [...b.slots,...b.spare || []]) {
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
