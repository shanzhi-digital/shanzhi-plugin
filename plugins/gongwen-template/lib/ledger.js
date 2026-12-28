import { MAIN, continued, fingerprints } from './blocks.js';
import { createFormatter } from './format.js';
import { judge } from './kept.js';
import { personIn } from './person.js';
import { slimLines } from './regions.js';
import { shownParts } from './settings.js';

/** 又细又长的图片、标题以上打出来的一串横线，成品里照样是一条线。返回在哪一段、什么线。 */
export const redrawn = ({ blocks, images, docs }) => slimLines(blocks,new Set(images.filter(i => i.keep && i.supported).map(i => i.id)),createFormatter(docs.get('word/styles.xml')));
const inImprint = b => /^(?:cc|print_info|copies|banji)$/.test(b.role) || b.slots.some(s => /^(?:cc|print_info|copies)/.test(s.key));
/**
 * 来样清单：有字的每一行写在哪里、做什么用、为什么不要。编译、自检、核对卡都从这里问，不各算一遍。
 * place：head 标题以上，title 标题到正文，body 正文，closing 正文以后，imprint 版记，header 页眉，footer 页脚。
 * use：fixed 每份都一样，原样留着；blank 留空，等人手写；field 每次填；body 正文；open 还没定，等用户说；gone 不会出现在新公文里。
 * why：gone 的理由，照识别给的写，没有理由的就是说不清，要列给用户看。来样自己就不显示的页眉页脚是 unseen。
 */
export function ledger(parsed) {
  const { blocks, files, docs } = parsed, shown = shownParts(files,docs.get(MAIN)), rules = redrawn(parsed), main = blocks.filter(b => b.part === MAIN);
  const title = main.findIndex(b => b.slots.some(s => s.key === 'title')), first = main.findIndex(b => b.disposition === 'FLOW' && b.text.trim()), last = main.findLastIndex(b => b.disposition === 'FLOW' && b.text.trim()), at = new Map(main.map((b,i) => [b,i]));
  const placeOf = b => {
    if (b.part !== MAIN) return b.part.includes('header') ? 'header' : 'footer';
    const i = at.get(b);
    // 没认出标题的，正文以前都算标题以上。
    return i < title || title < 0 && i < first ? 'head' : i <= last ? i < first ? 'title' : 'body' : inImprint(b) ? 'imprint' : first < 0 ? 'title' : 'closing';
  };
  // 说是并进了别的项，那一项得真的在。印发机关并进印发那一行，其余的并进同一项的头一行。
  const kin = {banji:['print_info','cc','copies']}, hosted = b => { const key = continued(b); return main.some(x => x.disposition === 'FIELD' && (key ? x.slots.some(s => s.key === key) : (kin[b.role] || [b.role]).includes(x.role))); };
  const useOf = b => b.part !== MAIN && !shown.has(b.part) ? {use:'gone',why:'unseen'} : b.disposition === 'FIELD' ? {use:'field'} : b.disposition === 'FLOW' ? {use:'body'} : b.disposition === 'REVIEW' ? {use:'open'} :
    b.disposition === 'KEEP' ? {use:b.spare || b.wiped || b.role === 'signer' ? 'blank' : 'fixed'} : rules.has(b.node) ? {use:'fixed'} : {use:'gone',...(b.gone && (b.gone !== 'joined' || hosted(b)) ? {why:b.gone} : {})};
  // 同一个文本框常存着新旧两种画法，旧画法里的副本不另算一行。
  return blocks.filter(b => b.text.trim() && !b.twin).map(b => ({ id:b.id, part:b.part, place:placeOf(b), ...useOf(b) }));
}
const wheres = { head:'标题上面', title:'标题下面', body:'正文中间', closing:'正文后面', imprint:'版记', header:'页眉', footer:'页脚' }, unread = /^(?:body|h[1-3]|divider)$/;
/**
 * 不会出现在新公文里、又说不清是什么的那几行，要让用户看得见是哪几行：没有理由就清掉的，还没归类、一点就全清掉的，跟着旧正文的表格一起清掉的（old），用户一次清掉的没归类的几段。
 * keep 是原样留进模板也不带着来样的内容，可以固定保留；locked 是签批栏里的，只能空着。一行最多写 120 字，最多列 200 行，total 是一共几行。文字只在本机的核对卡上显示。
 */
export function unsaid(parsed) {
  const by = new Map(parsed.blocks.map(b => [b.id,b])), rows = ledger(parsed).filter(({id,use,why}) => {
    const b = by.get(id);
    return /[\p{L}\p{N}]/u.test(b.text) && (use === 'open' || use === 'gone' && (!why || why === 'user' && unread.test(b.role) || why === 'body' && !b.cell));
  });
  return { total:rows.length, lines:rows.slice(0,200).map(({id,place,why}) => { const b = by.get(id), text = b.text.replace(/\s+/g,' ').trim(); return { id, where:wheres[place], text:text.length > 120 ? text.slice(0,120)+'…' : text, ...(why === 'body' ? {old:true} : {}), ...(b.readOnly ? {locked:true} : !judge(b.text).problem && !personIn(b.text) && !fingerprints(b.text).length ? {keep:true} : {}) }; }) };
}
