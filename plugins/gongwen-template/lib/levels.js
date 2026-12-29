import { child } from './xml.js';
import { numberingOf } from './adjust.js';

// 正文里分层次的几种编号，从大到小。编号怎么写由成品那边从原文里读，这里只定它是第几级标题。
const zh = '[一二三四五六七八九十百零〇○\\d]{1,7}', cn = '[一二三四五六七八九十百]{1,5}', order = ['部分','章','节','条','一、','（一）','1.','1.1','1.1.1'];
// 「第五条规定的情形」「第三条第二款」「第七条和第八条明确了」「第一部分是总则」是一句话里提到，不是编号。都是紧挨着写的，编号后面空开了的不算。
const mention = new RegExp('^(?:所?规定|所[列称述]|的|修改为|改为|增加|删[除去]|明确|中(?:规定|的|所)|[、,和与及至到]第|第'+zh+'[款项]|[款项](?!目))');
const parts = new RegExp('^第\\s{0,4}('+zh+')\\s{0,4}(部分|[编篇章节条])(.{0,12})','s');
// 「1.5万元」「3.12」一类的数字不是编号，由前后连不连得上来分。
const big = ['部分','章','节','条'], within = new RegExp('第\\s{0,4}('+zh+')\\s{0,4}(部分|[编篇章节条])','g'), kindOf = unit => /^[编篇]$/.test(unit) ? '部分' : unit;
const plain = [['一、',new RegExp('^('+cn+')\\s?[、.]')],['（一）',new RegExp('^\\(\\s?('+cn+')\\s?\\)')],['1.1.1',/^\d{1,2}\.\d{1,2}\.(\d{1,2})(?![\d.])/],['1.1',/^\d{1,2}\.(\d{1,2})(?![\d.]|\s?(?:%|[万亿]?元|万|亿|年|米|分))/],['1.',/^(\d{1,2})[、.](?!\d)/]], bare = /^(\d{1,2})\s/;
const usual = {'一、':'h1','（一）':'h2','1.':'h3'}, digits = '零一二三四五六七八九';
/** 「十二」「二十」「一百零三」「12」是几。 */
export function ordinal(text) {
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0, unit = 0;
  for (const c of text.replace(/[〇○]/g,'零')) {
    if (c === '百' || c === '十') { total += (unit || 1)*(c === '百' ? 100 : 10); unit = 0; }
    else unit = digits.indexOf(c);
  }
  return total+unit;
}
/** 一段开头写的编号是哪一种，是第几。没有就返回空。一句话里提到第几条、第几部分的，记成「提到」，不当标题。 */
export function typed(text) {
  const t = text.trimStart().slice(0,40).normalize('NFKC'), m = parts.exec(t);
  if (m) {
    const kind = kindOf(m[2]);
    return mention.test(m[3]) || /^(?:部分|章)$/.test(kind) && /^[是为]/.test(m[3]) ? {kind:'提到'} : {kind,at:ordinal(m[1])};
  }
  for (const [kind,form] of plain) { const n = form.exec(t); if (n) return {kind,at:ordinal(n[1]),under:kind === '1.1' ? parseInt(t) : undefined}; }
  // 「1　范围」只写数字的，短短一行才是标题。
  const n = t.length < 40 && !/[。;,]/.test(t) && bare.exec(t);
  return n ? {kind:'1.',at:Number(n[1])} : null;
}
/** 每一段的编号是哪一种，手打的和自动的都看。 */
function marksOf(flow, docs) {
  const styles = docs.get('word/styles.xml'), numbering = docs.get('word/numbering.xml'), lists = new Map(), val = n => n?.attrs['w:val'];
  // 自动编号的看那一级写成什么样。同一种样式、同一个列表的只查一次。
  const listed = b => {
    const props = child(b.node,'w:pPr'), num = child(props,'w:numPr'), key = [child(props,'w:pStyle'),child(num,'w:numId'),child(num,'w:ilvl')].map(val).join('|');
    if (!lists.has(key)) {
      const lvl = numberingOf(b.node,styles,numbering).lvl, one = /hinese|apan|deograph/.test(val(child(lvl,'w:numFmt')) || '') ? '一' : '1';
      lists.set(key,typed((val(child(lvl,'w:lvlText')) || '').replace(/%\d/g,one))?.kind);
    }
    return lists.get(key);
  };
  return new Map(flow.map(b => { const kind = b.numbering === 'auto' && numbering && listed(b); return [b,kind ? /^(?:部分|章)$/.test(kind) && /^\s*[是为]/.test(b.text) ? {kind:'提到'} : {kind,auto:true} : typed(b.text)]; }));
}
/**
 * 部分、章、节、条的号码要一个接一个。漏认一行，后面的编号就全差一号，所以连不上的整份不分，不认一半。
 * 说得清是来样自己写法的除外：同一个号写了两遍；跳过三个号以内，哪一段开头也没写着它；缺的号挤在上一段中间，没有另起一段；
 * 只有这一行的号写错了，下一个又接得上，或者它就是最后一个。
 * 自动编号的算接着数。章在每一部分里、节在每一章里、条在每一章里都可以从头数。
 */
function linked(main, flow, marks) {
  const seen = {}, last = {}, fresh = {}, place = new Map(main.map((b,i) => [b,i])), told = new Map();
  const list = flow.map(b => ({b,m:marks.get(b)})).filter(x => big.includes(x.m?.kind));
  // 一段里写到的「第几章」「第几条」，全文都看，只看一遍。front 是写在这一段最前面的。
  const mentions = x => {
    if (!told.has(x)) { const t = (x.full ?? x.text).normalize('NFKC'), first = t.search(/\S/); told.set(x,[...t.matchAll(within)].map(y => ({kind:kindOf(y[2]),at:ordinal(y[1]),front:y.index <= first}))); }
    return told.get(x);
  };
  // 同一种编号的下一个是谁。
  for (let i = list.length-1, after = {}; i >= 0; i--) { list[i].next = after[list[i].m.kind]; after[list[i].m.kind] = list[i].m; }
  for (const {b,m,next} of list) {
    const rank = big.indexOf(m.kind), was = seen[m.kind] || 0;
    let at = m.auto ? was+1 : m.at;
    if (at !== was+1 && !(at === 1 && fresh[m.kind])) {
      if (at > 1 && was && (next ? next.at === was+2 : at < was)) at = was+1;
      else if (at < was) return false;
      const lost = Math.min(at-was-1,99), inside = new Set();
      for (const x of lost > 0 ? main.slice(last[m.kind] ?? 0,place.get(b)) : []) if (x.role !== 'contents' && !x.cell) for (const y of mentions(x)) if (y.kind === m.kind && y.at > was && y.at <= was+lost) {
        if (y.front) return false;
        inside.add(y.at);
      }
      if (lost-inside.size > (was ? 3 : 1)) return false;
    }
    Object.assign(fresh,{[m.kind]:false},...big.slice(rank+1).map(k => ({[k]:true})));
    seen[m.kind] = at; last[m.kind] = place.get(b);
  }
  return true;
}
/**
 * 正文分了部分、章、节、条，或者「1.」下面还分「1.1」的，有哪几种编号就按从大到小当一级、二级、三级标题，再往下的算正文。
 * 这几种要连着编号、出现两次以上才算。分到条为止，条下面的「（一）」「1.」是这一条里的项，按正文算。
 * 只有「一、」「（一）」「1.」的，手打的在前面已经分好级。main 是全文有字的段落，正文被表格隔开、后半截已经清掉的，也一起看。
 */
export function numberLevels(main, docs) {
  const flow = main.filter(b => b.disposition === 'FLOW' || b.gone === 'body' && !b.cell), marks = marksOf(flow,docs), all = [...marks.values()], own = kind => all.filter(m => m?.kind === kind);
  const steady = kind => { const list = own(kind); return list.length >= 2 && list.some((m,i) => m.auto || i && m.at === list[i-1].at+1); };
  const whole = linked(main,flow,marks), parted = whole ? big.filter(steady) : [], articles = parted.includes('条');
  // 「一、」「二、」下面才写着「第一章……。第二章……。」的，是逐章介绍另一份文件，不是这一篇在分章。
  // 写条的要看得再准一些，附在后面的办法也是这个样子：条都写在同一个「二、」下面，写完又接着编「三、」的，才是逐条介绍。
  const seat = m => m && parted.includes(m.kind), top = all.findIndex(seat), end = all.findLastIndex(seat), item = m => m?.kind === '一、';
  const upper = all.slice(0,Math.max(top,0)).findLast(item), next = all.slice(end+1).find(item);
  const told = !!upper && (!articles || !!next && !all.slice(top,end).some(item) && (next.auto || next.at === upper.at+1));
  // 「3.1」上面要有「3.」。
  let last;
  const split = steady('1.1') && all.some(m => { if (m?.kind === '1.') last = m; return m?.kind === '1.1' && last && (last.auto || last.at === m.under); });
  if ((!parted.length || told) && !split) {
    // Word 自动编号的「（一）」「1.」和手打的一样分级，不看它在列表里是第几层。
    for (const [b,m] of marks) if (m?.auto && usual[m.kind]) b.role = usual[m.kind]; else if (m?.kind === '提到' || !whole && big.includes(m?.kind)) b.role = 'body';
    return;
  }
  const kinds = order.filter(kind => big.includes(kind) ? parted.includes(kind) && !told : !articles && own(kind).length && (kind !== '1.1' || split)).slice(0,3);
  for (const [b,m] of marks) {
    if (m && kinds.includes(m.kind)) b.role = 'h'+(kinds.indexOf(m.kind)+1);
    else if (m || articles) b.role = 'body';
  }
}
