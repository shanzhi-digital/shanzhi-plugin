import { check, humanOnly, validKey, sha256 } from './common.js';
import { all } from './xml.js';

// 段落归属的公共定义：字段名称、别名，以及把一段设成字段的写法。
export const MAIN = 'word/document.xml';
const labels = { title: '公文标题', date: '成文日期', doc_no: '发文字号', signer: '落款机关', addressee: '主送机关', body: '正文',
  copy_no: '份号', secret_level: '密级和保密期限', urgency: '紧急程度',
  red_head: '发文机关标志', issuer_person: '签发人', note: '附注', cc: '抄送机关', print_info: '印发机关及日期', copies: '共印份数' };
export const aliases = new Map(Object.entries(labels).flatMap(([key, label]) => [[key, key], [label, key]]));
for (const [a, b] of Object.entries({ 标题:'title', 文号:'doc_no', 署名:'signer', 落款:'signer', 落款单位:'signer',
  密级:'secret_level', 密级与保密期限:'secret_level', 保密期限:'secret_level', 缓急:'urgency', 缓急程度:'urgency',
  发文机关:'signer', 发文单位:'signer', 日期:'date', 成文时间:'date', 签发:'issuer_person', 签署人:'issuer_person',
  主送:'addressee', 印发份数:'copies', 正文区:'body', BODY_FLOW:'body' })) aliases.set(a, b);
export const optionalHead = {
  copy_no:/^(?:\d{6}|[X×_]{6})$/,
  secret_level:/^(?:秘密|机密|绝密)\s*[★☆*]\s*(?:\d+[年月日]|长期|[X×_]+[年月]?)?$/,
  urgency:/^(?:特急|加急|特提|平急)$/
};
export const optionalHeadKey = text => Object.keys(optionalHead).find(key=>optionalHead[key].test(text));
export const placeholder = /X{3,}|×{3,}|_{3,}/;
/** 等人填的地方写法很多：俄文的 х、圆圈、方框、连着的点，还有「YYYY年MM月DD日」。统一换成 X 再认，字数不变。 */
export const blanks = text => text.replace(/[хХχΧ✕✖╳⨯◯◻□▢]/g,'X').replace(/[·•.]{2,}|[·•](?=[年月日号])|[YMDNymdn]{1,4}(?=[年月日])/g,m => 'X'.repeat(m.length));
// 去空白、转半角。有人把冒号打成比号「∶」。
export const normal = text => text.normalize('NFKC').replace(/\s/g,'').replace(/∶/g,':');
/** hidden 表示名称来自内容控件，不是作者写的标记：编号里不带控件自己的名字。 */
export function slot(label, start, end, kind = 'single', hidden = false) {
  label = label.normalize('NFKC').trim().replace(/(?<![:：])[:：]+$/, '').trim();
  check(label.length > 0 && label.length <= 64, 'BAD_SLOT', '请检查字段名称，长度应在 1 至 64 字之间。');
  const name = label.replace(/\s+/g,'');
  const key = aliases.get(name) || aliases.get(name.toLowerCase()) || (validKey(label) && !hidden ? label : 'field_' + sha256(label).slice(0, 12));
  return { key, label: labels[key] || label, start, end, kind, required: !Object.hasOwn(optionalHead,key),
    policy: humanOnly(key, label) ? 'user_only' : 'model' };
}
// 整段写成「（某发〔2026〕1号）」「（2026年第3期）」的，外面的一对括号。
const wrapped = /^(\s*[（(]\s*)((?:[^（()）]|[（(][^（()）]*[）)])*[号期次])\s*[）)]\s*$/;
/** 文号要换的是哪几个字。外面的括号每份都有，留着，只换里面的。「（文号）」「【待补：文号】」的括号是占位的记号，整个换掉。 */
function numberSpan(text, start, end) {
  const [,open,own] = wrapped.exec(text.slice(start,end)) || [];
  return own && !/[文字期编]号$/.test(own) ? [start+open.length,start+open.length+own.length] : [start,end];
}
export function fieldBlock(block, label) {
  const s = slot(label, 0, block.text.length, block.cell ? 'cell' : 'single');
  if (s.key === 'doc_no') [s.start,s.end] = numberSpan(block.text,s.start,s.end);
  return { ...block, disposition: 'FIELD', slots: [s] };
}
const copies = /[（(]?\s{0,3}(?:存\s{0,3}档\s{0,3})?共\s{0,3}印\s{0,3}[:：]?([\s\dX×_*＊〇○一二三四五六七八九十百]*)份\s{0,3}[）)]?[。.\s]*$/d;
/** 版记里的「共印30份」「（共印30份）」「存档共印30份」，单独一行或者写在一行的最后。from 是从哪里开始写的，start、end 是份数的位置。 */
export function copiesOf(text) {
  const m = copies.exec(text);
  if (!m) return null;
  const [start,end] = m.indices[1], own = m[1].trim();
  return { from:m.index, start:own ? start+m[1].length-m[1].trimStart().length : start, end:own ? start+m[1].trimEnd().length : end };
}
/** 去掉行尾的「共印30份」，剩下的才是这一行本来写的。 */
export const offCopies = text => { const own = copiesOf(text); return own ? text.slice(0,own.from).trimEnd() : text; };
/** 一段里有几处要填的，一律按先后排好。先认出哪一处、先留空哪一处，都不影响次序；编译按这个次序写标记，起的名称也落在第一处。 */
export const inPlace = list => [...list].sort((x,y) => x.start-y.start || x.end-y.end);
export function bind(b, role, required = true, range) {
  Object.assign(b, fieldBlock(b,role), {role});
  b.slots[0].required = required;
  if (range) [b.slots[0].start,b.slots[0].end] = role === 'doc_no' ? numberSpan(b.text,...range) : range;
}
export function bindPair(b, first, second, ranges, required) {
  b.role = first;
  b.disposition = 'FIELD';
  b.slots = inPlace([first,second].map((key,i) => ({
    ...slot(key,...(key === 'doc_no' ? numberSpan(b.text,...ranges[i]) : ranges[i]),b.cell ? 'cell' : 'single'), required
  })));
}
// 标题、文号、主送排成几行时，写进第一行，后面几行清除。
const following = /^(title|doc_no|addressee)_continuation$/;
/** 这一段是哪一项的后续行，不是时返回 undefined。 */
export const continued = b => following.exec(b.role)?.[1];
/** 正文里只起排版作用的空行。 */
export function flowSpacer(b) {
  return !b.text.trim() && !b.slots.length && b.role === 'body' && b.disposition === 'KEEP' &&
    !['w:drawing','w:pict','w:br','w:txbxContent'].some(key => all(b.node,key).length);
}
export const datePattern = /^(?:20\d{2}([-./])\d{1,2}\1\d{1,2}|[\d〇○零一二三四五六七八九]{4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}日|(?:20\d{2}|20[X×_]{2}|[X×_]{4})年[\dX×_]{1,2}月[\dX×_]{1,2}日)$/;
// 年份括号常被写成方括号或圆括号，数字也常带空格或全角，都按文号识别，保留原写法。
export const headPattern = /^\s*((?:[^\s〔【][^〔【\r\n]{0,40}?)?[〔【[［(（]\s*(?:[2２][0０][\d０-９]{2}|20[X×_]{2}|[X×_]{4})\s*[〕】\]］)）]\s*(?:第\s*)?[\d０-９X×_]+\s*号)(?:\s*签发人[:：]\s*(\S(?:.*\S)?))?\s*$/d;
// 年月的骨架。数字可以是占位符，也可以没填。
export const dateShape = /^[(（]?[^。；，、：:]{0,16}年[^。；，、：:]{0,8}月[^。；，、：:]{0,6}日?[)）]?$/;
// 金额。一长串数字和逗号只从头数一遍，后面跟着「元」才算，不从中间反复去试。
function amounts(text) {
  const found = [];
  for (const m of text.matchAll(/[\d,.]+/g)) {
    const end = m.index+m[0].length, unit = /^(?:万元|亿元|元)/.exec(text.slice(end,end+2))?.[0], from = m[0].search(/\d/);
    if (unit && from >= 0) found.push((text[m.index+from-1] === '¥' ? '¥' : '')+m[0].slice(from)+unit);
  }
  return found;
}
export function fingerprints(text) {
  return [...normal(text).matchAll(/[〔【[(]20\d\d[〕】\])]第?\d+号?|[〔【]20\d\d[〕】]|(?:19|20)\d\d[年./-]\d{1,2}[月./-]\d{1,2}日?|\d{17}[\dXx]|1[3-9]\d{9}|0\d{2,3}-?\d{7,8}/g)].map(m => m[0]).concat(amounts(normal(text)));
}
/** 这一段能不能设成正文区。 */
export function flowEligible(b) {
  return b.part === MAIN && !b.cell && !b.box && !all(b.node,'w:sectPr').length && !all(b.node,'w:txbxContent').length;
}
