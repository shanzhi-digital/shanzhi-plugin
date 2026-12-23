import { sha256 } from './common.js';
import { MAIN, normal } from './blocks.js';
import { recognize, recheck } from './structure.js';

// 核对卡第一屏的六项，以及需要用户点一下的疑问。
const labels = { title:'标题', doc_no:'文号', addressee:'主送', body:'正文', signer:'落款', date:'日期' };
const roleNames = { title:'是标题', subtitle:'只是标题下的说明', doc_no:'是文号或期号', addressee:'是主送机关', body:'属于正文', signer:'是落款',
  date:'是成文日期', aux:'是联系人等信息', note:'是附注', appendix:'开始是附件', imprint:'是版记', pre:'是标题前的标注', red_head:'是红头', issuer_person:'是签发人' };
const order = ['kind','title','doc_no','addressee','body_start','body_end','appendix','signer','date','body_text','appendix_text','other_text'];
const kinds = { multiple:'这份文件里好像有不止一份公文，目前只识别了第一份。如果确实是几份，请拆开后再导入', other:'这份文件看起来不像一份公文，暂时没有识别', unsure:'不确定这份文件是不是一份完整的公文' };
const clip = (text,size = 24) => { const t = text.replace(/\s+/g,' ').trim(); return t.length > size ? t.slice(0,size)+'…' : t; };

// 一种改法可能牵动好几段，只说与这处疑问直接有关的那一段。
function describe({item,lines}, pins, byId) {
  const about = item.startsWith('body_') ? 'body' : item, ids = Object.keys(pins).filter(id => roleNames[pins[id]]);
  const role = ids.some(id => pins[id] === about) ? about : pins[ids.find(id => lines.includes(id)) ?? ids[0]];
  if (!role) return '';
  const own = ids.filter(id => pins[id] === role), text = clip(byId.get(own[0]).text);
  return '「'+text+'」'+(own.length > 1 ? '等 '+own.length+' 段' : '')+roleNames[role];
}
// 附件和没有归入正文的大段文字，整批问一次要不要。
function leftovers(blocks) {
  const rest = blocks.filter(b => b.part === MAIN && !b.box && !b.readOnly && b.disposition === 'REVIEW');
  const body = rest.filter(b => b.old === 'body'), appendix = rest.filter(b => b.old === 'appendix'), other = rest.filter(b => !b.old && !b.cell);
  const ask = (item,list,reason,text) => ({ item, lines:list.map(b => b.id), reason, clear:list.map(b => b.id), text });
  const size = list => { const text = list.filter(b => !b.cell && b.text.trim()).length; return [text && text+' 段文字',list.some(b => b.cell) && '表格'].filter(Boolean).join('和'); };
  return [
    ...(body.length ? [ask('body_text',body,'旧正文里有表格，表格和后面的内容（共 '+size(body)+'）要不要一起清除？新公文的正文会整篇重写','一起清除')] : []),
    ...(appendix.length ? [ask('appendix_text',appendix,'后面还有附件（'+size(appendix)+'），从「'+clip(appendix.find(b => b.text.trim())?.text || '')+'」开始，要不要清除？模板通常不需要旧附件','清除旧附件')] : []),
    ...(other.filter(b => normal(b.text).length >= 40).length ? [ask('other_text',other,'还有 '+other.length+' 段文字没有归入正文，从「'+clip(other[0].text)+'」开始，要不要清除？','清除这些文字')] : [])
  ];
}
// 整批清除只问一次，选了逐段处理以后不再问。其他疑问记下涉及哪些段落、当时怎么处理，换了段落或改过归属就要重新问。
const answered = (d,byId) => d.item.endsWith('_text') ? d.item :
  [d.item,...new Set([...d.lines,...d.alternatives.flatMap(a => Object.keys(a.pins))])].map(id => { const b = byId.get(id); return b ? id+':'+b.disposition+':'+(b.slots[0]?.key || '') : id; }).sort().join('|');
/** 尚未处理的疑问。识别核心与独立检查各报各的，同一处只问一次。 */
export function openDoubts(parsed) {
  const { blocks, structure, accepted = new Set(), touched = new Set() } = parsed, byId = new Map(blocks.map(b => [b.id,b]));
  // 用户亲手改过归属的段落，不再拿最初的识别去问他。
  const first = structure.doubts.filter(d => ![...d.lines,...d.alternatives.flatMap(a => Object.keys(a.pins))].some(id => touched.has(id)));
  const merged = new Map();
  // 已经点过、又没能改变结果的选项不再摆出来。整处都点过的不再问，段落仍在待确认里。
  const tried = pins => Object.entries(pins).every(([id,role]) => parsed.pins?.[id] === role);
  for (const d of [...recheck(parsed),...first]) {
    const key = answered(d,byId);
    if (accepted.has(key)) continue;
    const options = d.item === 'kind' ? [{whole:true,text:'就是一份公文，按整份识别'}] : d.alternatives.filter(a => !tried(a.pins)).map(({pins}) => ({pins,text:describe(d,pins,byId)})).filter(o => o.text), found = merged.get(d.item);
    if (d.alternatives.length && d.alternatives.every(a => tried(a.pins))) continue;
    // 识别和检查对同一项各有说法时，回答一次就都算答过。
    if (found) found.keys.push(key);
    if (!found) merged.set(d.item,{ item:d.item, keys:[key], reason:d.item === 'kind' ? kinds[structure.kind] || d.reason : d.reason, options });
    else for (const o of options) if (found.options.length < 3 && !found.options.some(x => x.text === o.text)) found.options.push(o);
  }
  for (const {item,lines,reason,clear,text} of leftovers(blocks)) {
    if (!accepted.has(item)) merged.set(item,{ item, keys:[item], reason, options:[{clear,text}] });
  }
  // 同一段落常同时牵涉两项，比如既像落款也像正文末行，问法和选项都一样时只问一次。
  const asked = new Map();
  for (const {keys,...d} of [...merged.values()].sort((a,b) => order.indexOf(a.item)-order.indexOf(b.item))) {
    const same = d.reason+'|'+d.options.map(o => o.text).join('|'), found = asked.get(same);
    if (found) { found.items.push(d.item); found.keys.push(...keys); }
    else asked.set(same,{ id:sha256(keys.join()+JSON.stringify(d.options)).slice(0,12), ...d, items:[d.item], keys });
  }
  return [...asked.values()];
}
/** 已经放进提问里、等用户一次决定的段落，核对卡不再逐段列出。 */
export const awaiting = parsed => new Set(openDoubts(parsed).flatMap(d => d.options.flatMap(o => o.clear || [])));
/** 给核对卡看的摘要。文字只在本机界面显示，不进入模型能看到的结果。 */
export function overview(parsed) {
  const { blocks, structure } = parsed, main = blocks.filter(b => b.part === MAIN), doubts = openDoubts(parsed);
  const asked = new Set(doubts.flatMap(d => d.items).map(item => item.startsWith('body_') ? 'body' : item));
  const titled = blocks.some(b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title'));
  const items = Object.entries(labels).map(([item,label]) => {
    let text = '', count = 0, kept = false;
    if (item === 'body') {
      const flow = main.filter(b => b.disposition === 'FLOW' && b.text.trim());
      count = flow.length;
      if (count) text = clip(flow[0].text,18)+(count > 1 ? ' …… '+clip(flow.at(-1).text,18) : '');
    } else {
      const own = blocks.filter(b => b.disposition === 'FIELD' && b.slots.some(s => s.key === item) || item === 'title' && titled && b.role === 'title_continuation' ||
        item === 'signer' && b.role === 'signer' && b.disposition === 'KEEP');
      count = own.length;
      // 签名栏只有栏目名和空白，留在模板里由人手写。
      kept = count > 0 && own.every(b => b.disposition === 'KEEP');
      text = clip(own.map(b => { const s = b.slots.find(x => x.key === item); return s ? b.text.slice(s.start,s.end) : b.text; }).join(''),40);
    }
    return { item, label, text, count, status:asked.has(item) ? 'ask' : kept ? 'kept' : count ? 'found' : 'missing' };
  });
  return { kind:structure.kind, items, doubts:doubts.map(({id,item,reason,options}) => ({ id, item, reason, options:options.map(o => o.text) })) };
}
/** 用户回答一处疑问。choice 是选项序号，null 表示现在的识别没有错。返回新的归属，或要清除的段落。chosen 是这一次点选的段落。 */
export function answer(parsed, id, choice) {
  const doubt = openDoubts(parsed).find(d => d.id === id);
  if (!doubt) return null;
  if (choice === null) {
    const accepted = new Set([...(parsed.accepted || []),...doubt.keys]);
    // 选择逐段处理时，原来就写明的字段和栏目放回去，剩下的才需要逐段决定。
    const back = b => b.disposition === 'REVIEW' && b.was && doubt.items.includes(b.old+'_text') ? {...b,disposition:b.was} : b;
    return { accepted, ...(doubt.items.some(item => item.endsWith('_text')) ? {blocks:parsed.blocks.map(back)} : {}) };
  }
  const option = doubt.options[choice];
  if (!option) return null;
  if (option.clear) return { changes:option.clear.map(block => ({id:block,disposition:'REMOVE',drop:true})) };
  const pins = { ...parsed.pins, ...option.pins }, whole = option.whole || parsed.whole;
  return { pins, whole, chosen:option.pins || {}, ...recognize(parsed.base,parsed.docs,{pins,whole,itemised:parsed.accepted}) };
}
/** 可以放心成批清除的待确认段落：不含大段文字、附件，也不含表格里像栏目名的短词。 */
export function clearable(b) {
  const t = normal(b.text);
  return !b.old && t.length < 40 && !(b.cell && t.length <= 12 && !/\d/.test(t));
}
