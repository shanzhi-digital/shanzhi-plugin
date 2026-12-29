import { all, child } from './xml.js';

const val = n => n?.attrs['w:val'];
const cn = '[一二三四五六七八九十百零〇]{1,5}', n = '(?:'+cn+'|\\d{1,3})';
// 手写的编号。「1.5万元」「2026年」「3.12」这样的数字不是。「第一部分是……」「第一部分，……」是正文里的话，后面空着、跟冒号或顿号的才是编号。
const hand = new RegExp('^\\s*(?:第\\s*'+n+'\\s*(?:部分(?=[\\s：:、]|$)(?:[^\\S\\n]*[：:、])?|[篇编章节条款])|[（(]\\s*'+n+'\\s*[）)]|\\d{1,2}(?:[.．]\\d{1,2})+(?![\\d年月万亿元%])[.．、]?|'+cn+'\\s*[、.．]|\\d{1,2}(?:[、)）]|[.．](?!\\d)|(?=\\s)))[^\\S\\n]*');
const NONE = '无';
/** 编号的写法：数字换成「一」或「1」，别的照抄，后面隔开的空格留着，如「第一章　」「（一）」「1.1 」。没有编号的是「无」。 */
function shapeOf(text) {
  const own = hand.exec(text)?.[0];
  if (!own) return NONE;
  const gap = /\s*$/.exec(own)[0].replace(/\t/g,'\u3000').replace(/[^\u3000]/g,' ').slice(0,4);
  return own.replace(/\s/g,'').replace(new RegExp(cn),'一').replace(/\d+/g,'1')+gap;
}
/** 自动编号画出来是什么写法。字母、圆圈、项目符号这些写不成文字，返回空。 */
function listShape({ lvl, numId, level }, levels) {
  const text = val(child(lvl,'w:lvlText'));
  if (!text) return;
  let odd = false;
  const kind = k => { const f = val(child(levels(numId,String(k-1)),'w:numFmt')) || 'decimal'; odd ||= !/^(?:decimal|decimalFullWidth|(?:chinese|japanese)(?:Counting|LegalSimplified|CountingThousand)|ideographTraditional|taiwaneseCounting\w*)$/.test(f); return /^decimal/.test(f) ? '1' : '一'; };
  const own = text.replace(/%(\d)/g,(_,k) => kind(Number(k))).replace(/\s/g,'');
  if (odd || !hand.test(own+' ')) return;
  return own+(val(child(lvl,'w:suff')) === 'nothing' ? '' : /^第/.test(own) ? '\u3000' : /\d$/.test(own) ? ' ' : '');
}
/** 手写的编号占几个字。 */
export const numberLength = text => hand.exec(text)?.[0].length || 0;
/** 一段标题的编号写法。levels 按列表和级别取编号定义。 */
export const numberShape = (b, level, levels) => level ? listShape(level,levels) : shapeOf(b.text);

const bare = shape => shape?.trimEnd();
/** 两种写法是不是一样，后面空几个字不管。 */
export const alike = (a, b) => bare(a) === bare(b);
// 写法的高低。同一层的几种标点不分。
function rank(shape) {
  const s = bare(shape);
  if (/^第.部分/.test(s)) return 0;
  const at = '篇编章节条款'.indexOf(/^第.([篇编章节条款])/.exec(s)?.[1] ?? '?');
  if (at >= 0) return at;
  return /^一/.test(s) ? 10 : /^[（(]一/.test(s) ? 11 : /^1/.test(s) ? (/^1[)）]/.test(s) ? 13 : 12+(s.match(/[.．]1/g)?.length || 0)/10) : /^[（(]1/.test(s) ? 13 : NaN;
}
/** 几段标题里最多的写法。不编号的要过半才算。 */
function common(list) {
  const count = (items, key) => { const sums = new Map(); for (const x of items) if (key(x)) sums.set(key(x),(sums.get(key(x)) || 0)+1); return [...sums].sort((a,b) => b[1]-a[1]); };
  const [first,second] = count(list,x => bare(x.shape)), best = first?.[0] === NONE && second && first[1]*2 <= list.length ? second : first;
  return best && count(list.filter(x => bare(x.shape) === best[0]),x => x.shape)[0][0];
}
/**
 * 三级标题各用什么写法。识别看样子分级，「一、」和「（一）」样子一样时会放进同一级，这里按写法的高低分到上下级去：
 * 那一级正好也是这种写法，或者空着、放进去先后不乱，才分。分不开的照多数。直接改 levels。
 */
export function relevel(levels) {
  const main = list => rank(common(list)), lead = list => Math.min(...list.map(x => rank(x.shape)).filter(r => r >= 0)), pick = (list, r) => list.filter(x => rank(x.shape) === r);
  const fits = (r, at, few) => levels[at].length ? main(levels[at]) === r : few > 1 && levels.every((list,i) => !list.length || i === at || (i < at ? !(lead(list) >= r) : !(lead(list.filter(x => rank(x.shape) !== r)) <= r)));
  const move = (r, from, to) => { const own = pick(levels[from],r); levels[to].push(...own); levels[from] = levels[from].filter(x => !own.includes(x)); };
  const kinds = at => [...new Set(levels[at].map(x => rank(x.shape)).filter(r => r >= 0))].sort((a,b) => a-b);
  for (const at of [0,1,2]) {
    let [top,...rest] = kinds(at);
    if (rest.length && at > 0 && fits(top,at-1,pick(levels[at],top).length)) { move(top,at,at-1); [top,...rest] = kinds(at); }
    // 要分就全分开，只分一部分还是乱的。落单的一段多半是认错的，分不出去就留在原处。
    const saved = [...levels];
    let to = at+1, split = true;
    for (const r of rest) {
      const own = pick(levels[at],r), next = [1,2].find(k => k >= to && fits(r,k,own.length));
      if (next) { levels[at] = levels[at].filter(x => !own.includes(x)); levels[next] = [...levels[next],...own]; to = next+1; }
      else if (own.length > 1) split = false;
    }
    if (!split) levels.splice(0,3,...saved);
  }
  return levels.map(list => common(list));
}

const usual = ['','一、','（一）','1.'];
/** 记在样板里的写法，和默认一样的不记。半角括号、三级标题的标点沿用以前的记法，旧版本认得。 */
export function markOf(level, shape) {
  const own = bare(shape);
  if (level === 3 && /^1[.．、]$/.test(own)) return (shape[1]+(shape[2] === ' ' ? ' ' : '')).replace(/^\.$/,'');
  return !own || own === usual[level] ? '' : level === 2 && own === '(一)' ? '()' : shape;
}
function chinese(i) {
  const d = '零一二三四五六七八九';
  if (i > 999) return String(i);
  if (i > 99) { const rest = i%100; return d[Math.floor(i/100)]+'百'+(!rest ? '' : rest < 10 ? '零'+d[rest] : (rest < 20 ? '一' : '')+chinese(rest)); }
  return i < 10 ? d[i] : (i < 20 ? '' : d[Math.floor(i/10)]) + '十' + (i%10 ? d[i%10] : '');
}
const known = /^(?:第[一1](?:部分[：:、]?|[篇编章节条款])|[（(][一1][）)]|1(?:[.．]1)+[.．、]?|一[、.．]|1[、.．)）]?)[ \u3000]*$/;
const shaped = (level, mark = '') => mark === '()' ? '(一)' : /^[.．、] ?$/.test(mark) ? '1'+mark : mark === NONE || known.test(mark) ? mark : usual[level];
/** 这一级分的是部分、章、节还是条，别的写法返回空。 */
export const countOf = shape => /^第.(部分|[篇编章节条])/.exec(shape || '')?.[1] || '';
/** 告诉助手分章、分条的模板每一级写什么。只有通用说法。不分章条的不用说。 */
export function levelGuide(styles) {
  const own = [1,2,3].filter(level => styles?.['h'+level]), unit = level => /^(?:部分|[篇编章节条])$/.exec(styles['h'+level].count)?.[0];
  if (!own.some(unit)) return;
  return Object.fromEntries(own.map(level => ['#'.repeat(level),!unit(level) ? '写标题，编号自动加' : (styles['h'+level].full ? '一段写一'+unit(level)+'的全文' : '写这一'+unit(level)+'的名称')+'，编号自动加「第几'+unit(level)+'」']));
}
/** 「第×条」全篇连着数，换了章也不从头。 */
export const runsOn = mark => /^第.条/.test(mark || '');
/** 第几个标题该写什么编号。counters 是各级数到几了。「1.1」前面几段是上级的数。 */
export function numberText(level, mark, counters) {
  const shape = shaped(level,mark);
  if (shape === NONE) return '';
  const depth = shape.match(/[.．]1/g)?.length || 0, up = counters.slice(1,level).filter(Boolean), lead = [...Array(depth).fill(1),...up].slice(-depth || undefined).slice(0,depth);
  let at = 0;
  return shape.replace(/[一1]/g,c => c === '一' ? chinese(counters[level]) : at < depth ? lead[at++] : counters[level]);
}
// 助手自己写了编号的去掉，免得重复。「1.1」后面有空格、或者模板就是这样写的才算。「第三章　……」「第三条　……」在不分章条的模板里是内容，不动。
const written = /^(?:[一二三四五六七八九十百]+、|[（(][一二三四五六七八九十百\d]+[）)]|\d+(?:、|[.．](?!\d)))\s*/, wide = new RegExp('^(?:第\\s*'+n+'\\s*(?:部分\\s*[：:、]?|[篇编章节条款])|\\d{1,2}(?:[.．]\\d{1,2})+[.．、]?)');
export function dropNumber(value, mark) {
  const own = mark !== undefined && wide.exec(value)?.[0];
  const same = /^第/.test(own) ? /^第/.test(mark || '') : /^1[.．]1/.test(mark || '') || /^\s/.test(value.slice(own?.length));
  return own && same ? value.slice(own.length).trimStart() : value.replace(written,'');
}
/** 正文里自己写着「第×章」「第×条」的一段，比它低的标题从头数。 */
const part = new RegExp('^第'+n+'(?:部分|[篇编章节条])(?=\\s)');
export const opensPart = (value, level, mark) => part.test(value) && rank(shapeOf(value)) < rank(shaped(level,mark));
