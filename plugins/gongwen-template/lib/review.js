import { all } from './xml.js';
import { sha256 } from './common.js';
import { MAIN, continued, normal } from './blocks.js';
import { noteSpare, recognize, recheck, signedDay, titleRow } from './structure.js';
import { sides, signable } from './checks.js';
import { names } from './outline.js';

// 核对卡第一屏的六项，以及需要用户点一下的疑问。
const labels = { title:'标题', doc_no:'文号', addressee:'主送', body:'正文', signer:'落款', date:'日期' };
const roleNames = { title:'是标题', subtitle:'只是标题下的说明', contents:'是目录', doc_no:'是文号或期号', addressee:'是主送机关', body:'属于正文', signer:'是落款',
  date:'是成文日期', aux:'是联系人等信息', note:'是附注', appendix:'是附件', imprint:'是版记', pre:'是标题前的标注', red_head:'是红头', issuer_person:'是签发人' };
const questions = { title:'标题是哪一段？', doc_no:'文号是哪一段？', addressee:'主送机关是哪一段？', body_start:'正文从哪一段开始？', body_end:'正文到哪一段结束？',
  appendix:'附件从哪一段开始？', signer:'落款是哪一段？', date:'成文日期是哪一段？' };
const order = ['kind','title','doc_no','addressee','body_start','body_end','appendix','signer','date','other_text'];
// 用户能直接指定位置的各项，最多选几段。
const limits = { title:4, doc_no:2, addressee:4, body_start:1, body_end:1, appendix:1, signer:8, date:4 };
const natures = { standard:'这份文件是团体标准、行业标准一类的技术文件，不是公文。它的封面和章条编号有自己的格式，按公文做模板会错位。只想用其中一部分的话，请在 Word 里把那部分另存成一份再导入',
  tender:'这份文件是一整套比选、采购文件，由公告、须知、评审办法和响应文件格式等好几部分合成，不是一份公文。只想用其中一部分（如比选公告）的话，请在 Word 里把那部分另存成一份再导入',
  criteria:'这份文件是一套评审标准，内容大半是逐条打分的表格，不是一份能填写的公文。只想用前面的通知或说明的话，请在 Word 里把那部分另存成一份再导入' };
const kinds = { multiple:'这份文件里好像有不止一份公文，目前只识别了第一份。如果确实是几份，请拆开后再导入', other:'这份文件看起来不像一份公文，暂时没有识别', unsure:'不确定这份文件是不是一份完整的公文' };
const clip = (text,size = 24) => { const t = text.replace(/\s+/g,' ').trim(); return t.length > size ? t.slice(0,size)+'…' : t; };

// 能拿来指定位置的段落。正文只能从表格和文本框以外的段落开始或结束。
const pickable = (b,item) => b.part === MAIN && !!b.text.trim() && !b.readOnly && b.role !== 'label' && !(/^body_|^appendix$/.test(item) && (b.cell || b.box));
const holds = (b,item) => b.disposition === 'FIELD' && b.slots.some(s => s.key === item || item === 'date' && s.family === 'day') || continued(b) === item && b.disposition === 'REMOVE' ||
  item === 'signer' && b.role === 'signer' && ['FIELD','KEEP'].includes(b.disposition);
// 主标题被清除或改成别的以后，它的第二行不再算标题。
const owners = (blocks,item) => { const own = blocks.filter(b => !b.twin && holds(b,item)); return own.some(b => b.disposition !== 'REMOVE') ? own : []; };
/** 这一项现在认在哪几段。 */
function current({ blocks }, item) {
  if (item === 'body_start' || item === 'body_end') {
    // 正文中间隔着表格时，表格后面的旧内容也算正文，由用户决定要不要一起清除。
    const body = blocks.filter(b => b.part === MAIN && !b.cell && !b.box && b.text.trim() && (b.disposition === 'FLOW' || (b.old || b.apart) === 'body'));
    return body.some(b => b.disposition === 'FLOW') ? [body.at(item === 'body_start' ? 0 : -1).id] : [];
  }
  if (item === 'appendix') return blocks.filter(b => b.part === MAIN && b.role === 'appendix' && b.text.trim()).slice(0,1).map(b => b.id);
  return owners(blocks,item).filter(b => b.part === MAIN).map(b => b.id);
}
// 用户亲手设成字段或固定保留的段落，正文不会越过它。
const barrier = (parsed,id) => ['FIELD','KEEP'].includes(parsed.manual?.get(id)?.disposition);
/** 把首尾换到指定的段落，正文新包含进来的段落一起列出。遇到已经定作别的用途的段落为止。 */
function stretch(parsed, picks, item, id) {
  const main = parsed.blocks.filter(b => pickable(b,item)).map(b => b.id), at = main.indexOf(id), [now] = current(parsed,item), old = main.indexOf(now);
  if (old < 0) return [id];
  const others = Object.entries(picks).flatMap(([other,ids]) => other.startsWith('body_') ? [] : ids), taken = x => x !== id && (others.includes(x) || barrier(parsed,x));
  const list = item === 'body_start' ? main.slice(at,Math.max(at+1,old)) : main.slice(Math.min(at,old+1),at+1);
  return item === 'body_start' ? list.slice(0,[...list.map(taken),true].indexOf(true)) : list.slice(list.findLastIndex(taken)+1);
}
/** 用户指定的位置是不是照办了。日期可以落在原样保留的签名栏上。 */
function realised(parsed, item) {
  const ids = parsed.picks[item], now = current(parsed,item);
  if (item === 'body_end') return now[0] === ids.at(-1);
  if (['body_start','appendix'].includes(item)) return now[0] === ids[0];
  return now.every(id => ids.includes(id)) && ids.every(id => now.includes(id) || item === 'date' && onColumn(parsed,id));
}
const onColumn = (parsed,id) => parsed.blocks.some(b => b.id === id && b.disposition === 'KEEP' && titleRow(b.text));
// 某一项重新指定过，或者指定已经作废时，先前对它的确认也不算数了。
const forget = (accepted, items) => new Set([...accepted || []].filter(key => key.endsWith('_text') || !items.includes(key.split('|')[0])));
/** 用户后来亲手改动过指定的段落时，指定跟着现状走。原来指的一段都不剩，就当作没有指定，该问的重新问。 */
export function reconcile(parsed) {
  const picks = {...parsed.picks}, changed = Object.keys(picks).filter(item => !realised(parsed,item));
  for (const item of changed) {
    const now = current(parsed,item), left = [...now,...(item === 'date' ? picks[item].filter(id => !now.includes(id) && onColumn(parsed,id)) : [])];
    if (now.length && !/^body_|^appendix$/.test(item)) picks[item] = left;
    else delete picks[item];
  }
  return { ...parsed, picks, accepted:forget(parsed.accepted,changed), warnings:noteSpare((parsed.warnings || []).filter(w => !w.endsWith(yieldNote)),parsed.blocks) };
}
/** 用户先前亲手定的段落里，哪些要给这一次指定的位置让位。 */
function displaced({ blocks }, manual, wanted) {
  const at = new Map(blocks.map((b,i) => [b.id,i])), edge = item => at.get(item === 'body_end' ? wanted[item].at(-1) : wanted[item][0]);
  return new Set([...manual].filter(([id,saved]) => Object.entries(wanted).some(([item,ids]) => ids.includes(id) ||
    (item.startsWith('body_') ? saved.disposition === 'FLOW' && !(item === 'body_start' ? at.get(id) > edge(item) : at.get(id) < edge(item)) : holds(saved,item)))).map(([id]) => id));
}
/** 识别核心和独立检查给的备选，换成「哪一项落在哪几段」。 */
function picksOf(parsed, { item }, { pins, at, extend }) {
  if (at) return { [item]:at };
  const ids = role => Object.keys(pins).filter(id => pins[id] === role), sorted = list => parsed.blocks.filter(b => list.includes(b.id)).map(b => b.id), picks = {};
  for (const key of ['title','doc_no','addressee','signer','date','appendix']) {
    const own = ids(key), now = current(parsed,key), rest = now.filter(id => !pins[id] || pins[id] === key);
    // 顺带牵动的另一项，只在它现在空着或是往上添一行时才一起改，不替换已经认出的。
    if (own.length && (key === item || extend === key || !now.length)) picks[key] = sorted(extend === key ? [...new Set([...now,...own])] : own);
    else if (rest.length < now.length) picks[key] = rest;
  }
  const body = ids('body');
  if (body.length) picks[item === 'body_end' || item === 'signer' ? 'body_end' : 'body_start'] = item === 'body_end' ? body.slice(-1) : body.slice(0,1);
  // 正文第一行改作别的，正文就从下一段开始。最后一行同理。
  const [edge] = item.startsWith('body_') ? current(parsed,item) : [];
  if (edge && !body.length && pins[edge]) {
    const main = parsed.blocks.filter(b => pickable(b,item)).map(b => b.id), next = main[main.indexOf(edge)+(item === 'body_start' ? 1 : -1)];
    if (next) picks[item] = [next];
  }
  return picks;
}
/** 用户指定过的位置不能被别处的选项改动。选项里顺带的部分与它冲突时只去掉那一部分，问到的这一项冲突时整个选项作废。 */
function respect(picks, item, settled) {
  const taken = (key,ids) => key !== item && settled[key] && ids.join() !== settled[key].join() ||
    ids.some(id => Object.entries(settled).some(([other,list]) => other !== key && !shares(key,other) && list.includes(id)));
  if (!picks[item] || taken(item,picks[item])) return null;
  return Object.fromEntries(Object.entries(picks).filter(([key,ids]) => key === item || !taken(key,ids)));
}
// 落款和日期可以写在同一行，正文的开头和结尾可以是同一段。
const shares = (a,b) => ['signer','date'].includes(a) && ['signer','date'].includes(b) || a.startsWith('body_') && b.startsWith('body_');
const quote = (ids,byId) => ids.length ? ids.slice(0,3).map(id => '「'+clip(byId.get(id).text,ids.length > 2 ? 12 : ids.length > 1 ? 16 : 24)+'」').join('＋')+(ids.length > 3 ? '等 '+ids.length+' 段' : '') : '';
/** 一项落在哪里。 */
function describe(item, ids, byId) {
  const text = quote(ids,byId);
  if (item === 'body_start' || item === 'appendix') return text ? '从'+text+'开始' : item === 'appendix' ? '没有附件' : '没有正文';
  return item === 'body_end' ? text ? '到'+text+'为止' : '没有正文' : text || '来样里没有';
}
const moved = b => /^(?:head|tail)$/.test(b?.column) && b.disposition !== 'FLOW';
/** 识别时排在第二位的那一种，写给用户比一比。没有记下具体位置时返回空，本身就说不通时返回 null。 */
function otherwise(parsed, item) {
  const byId = new Map(parsed.blocks.map(b => [b.id,b])), now = current(parsed,item);
  const at = parsed.structure.doubts.find(d => d.item === item)?.alternatives.find(a => a.at && a.at.join() !== now.join())?.at;
  if (!at) return '';
  // 「地点：」那一行已经当栏目移出去了，正文不会从它开始。
  if (item.startsWith('body_') && at.some(id => moved(byId.get(id)))) return null;
  // 不像单位也不像签字栏的一句话当不了落款，附件里的日期也不是成文日期。
  const added = at.filter(id => !now.includes(id)).map(id => byId.get(id));
  if (added.length && (item === 'signer' && !added.some(b => signable(b.text)) || item === 'date' && added.every(b => b.old === 'appendix'))) return null;
  const name = labels[item] || (item === 'appendix' ? '附件' : '正文');
  return '这里认得不太有把握。'+(at.length ? name+'也可能'+(item.startsWith('body_') || item === 'appendix' ? '' : '是')+describe(item,at,byId) : '来样里也可能没有'+name);
}
/** 一种改法的说明。next 是照这样改以后的结果，其他几项跟着变了的也要写出来，不能让用户不知情。 */
function explain(parsed, next, picks, item, byId) {
  const sides = [];
  for (const key of ['title','doc_no','addressee','signer','date','appendix']) if (key !== item) {
    const now = current(parsed,key), then = current(next,key), added = then.filter(id => !now.includes(id));
    if (added.length) sides.push(quote(added,byId)+(then.length > added.length ? '也' : '')+roleNames[key]);
    else if (now.length && !then.length && !now.every(id => picks[item].includes(id))) sides.push('不再认'+(labels[key] || '附件'));
  }
  for (const key of ['body_start','body_end']) if (key !== item && picks[key]?.length) sides.push(quote(picks[key],byId)+roleNames.body);
  // 问的是这一项，改法却是「它其实是另一项」时，直接说它是什么。
  return [...(picks[item].length || !sides.length ? [describe(item,picks[item],byId)] : []),...sides].join('，');
}
const bulk = list => { const text = list.filter(b => !b.cell && b.text.trim()).length; return [text && text+' 段文字',list.some(b => b.cell) && '表格'].filter(Boolean).join('和'); };
// 短的一行一行列全，用户才看得出里面有没有要留的；大段的旧文字只写开头和有几段。
function listing(list) {
  const short = list.filter(b => normal(b.text).length < 40), long = list.length-short.length, named = short.slice(0,30).map(b => '「'+clip(b.text,40)+'」').join('');
  return (short.length ? '短的有 '+short.length+' 段：'+named+(short.length > 30 ? '等' : '')+'。' : '')+(long ? '长的有 '+long+' 段，从「'+clip(list.find(b => normal(b.text).length >= 40).text)+'」开始。' : '');
}
// 没有归入正文、又说不清是什么的大段文字，识别可能有误，整批问一次要不要。
function leftovers(blocks) {
  const other = blocks.filter(b => b.part === MAIN && !b.box && !b.readOnly && b.disposition === 'REVIEW' && !b.old && !b.apart && !b.cell);
  return other.some(b => normal(b.text).length >= 40) ? [{ item:'other_text', lines:other.map(b => b.id), clear:other.map(b => b.id), text:'清除这些文字',
    reason:'还有 '+other.length+' 段文字没有归入正文，要不要清除？'+listing(other) }] : [];
}
// 旧附件、旧正文里的表格每次都要重写，默认已经清除，只告诉用户一声。选了逐段处理以后还可以改回来。
const olds = { contents_text:['contents','旧目录'], body_text:['body','旧正文里的表格'], appendix_text:['appendix','旧附件'] };
function swept({ blocks, accepted = new Set() }) {
  return Object.entries(olds).flatMap(([id,[old,name]]) => {
    if (accepted.has(id)) return blocks.some(b => b.apart === old && b.text.trim()) ? [{ id, itemised:true, text:name+'改为逐段处理，请在下面逐段决定' }] : [];
    const list = blocks.filter(b => b.old === old && b.drop && b.disposition === 'REMOVE'), size = bulk(list), first = list.find(b => b.text.trim());
    if (!size) return [];
    if (id === 'body_text') return [{ id, itemised:false, text:'已清除'+name+(size === '表格' ? '' : '和后面的内容（'+size+'）')+'。模板只留文字，要用表格请改为逐段处理' }];
    return [{ id, itemised:false, text:'已清除'+name+'（'+size+'）'+(id === 'appendix_text' ? '，从「'+clip(first.text)+'」开始' : '') }];
  });
}
// 整批清除只问一次。其他疑问记下是哪一项、涉及哪些段落、当时怎么处理，换了段落或改过归属就要重新问。项名一定写在最前面，forget 按它找。
const answered = (d,byId) => d.item.endsWith('_text') ? d.item :
  [d.item,...[...new Set([...d.lines,...d.alternatives.flatMap(a => Object.keys(a.pins))])].map(id => { const b = byId.get(id); return b ? id+':'+b.disposition+':'+(b.slots[0]?.key || '') : id; }).sort()].join('|');
/** 用户已经指定过的项，把眼下还剩的疑问都算作答过。以后归属再变，编号跟着变，会重新问。 */
export function settle(parsed) {
  const byId = new Map(parsed.blocks.map(b => [b.id,b])), accepted = new Set(parsed.accepted);
  for (const d of [...recheck(parsed),...parsed.structure.doubts]) if (!d.soft && parsed.picks?.[d.item]) accepted.add(answered(d,byId));
  return accepted;
}
// 核对卡刷新、作答、保存都要用到疑问，每次都把选项重新试做一遍很慢，同一状态只算一次。
// 归属、指定和手动修改都是换新的对象，不在原处改，所以有一样换了就重算。
const computed = new WeakMap(), depends = ['base','docs','structure','picks','whole','accepted','manual','edits'];
/** 尚未处理的疑问。识别核心与独立检查各报各的，同一处只问一次。 */
export function openDoubts(parsed) {
  const last = computed.get(parsed.blocks);
  if (last && depends.every((key,i) => last.on[i] === parsed[key])) return last.doubts;
  const doubts = findDoubts(parsed);
  computed.set(parsed.blocks,{ on:depends.map(key => parsed[key]), doubts });
  return doubts;
}
function findDoubts(parsed) {
  const { blocks, structure, accepted = new Set(), manual:touched = new Map(), picks:settled = {} } = parsed, byId = new Map(blocks.map(b => [b.id,b]));
  // 用户亲手改过归属的段落，不再拿最初的识别去问他。
  const first = structure.doubts.filter(d => !d.soft && ![...d.lines,...d.alternatives.flatMap(a => Object.keys(a.pins))].some(id => touched.has(id)));
  // 用户刚清除或改掉的段落，也不再问要不要算进正文。
  const second = recheck(parsed).filter(d => !d.soft && !(d.item.startsWith('body_') && d.alternatives.length && d.alternatives.every(a => Object.keys(a.pins).some(id => touched.has(id)))));
  const merged = new Map(), tried = new Map();
  // 几处疑问给出同一种改法的，只试做一遍。
  const attemptOnce = picks => { const key = JSON.stringify(picks); if (!tried.has(key)) tried.set(key,attempt(parsed,picks)); return tried.get(key); };
  for (const d of [...second,...first]) {
    const key = answered(d,byId);
    if (accepted.has(key)) continue;
    const now = d.item === 'kind' ? '' : describe(d.item,current(parsed,d.item),byId);
    const options = d.item === 'kind' ? [{whole:true,text:'就是一份公文，按整份识别'}] : d.alternatives.map(a => respect(picksOf(parsed,d,a),d.item,settled)).map(picks => picks && { picks, next:attemptOnce(picks) })
      .filter(o => o?.next).map(({picks,next}) => ({ picks, text:explain(parsed,next,picks,d.item,byId) })).filter(o => o.text && o.text !== now), found = merged.get(d.item);
    // 识别和检查对同一项各有说法时，回答一次就都算答过。
    if (found) found.keys.push(key);
    if (!found) merged.set(d.item,{ item:d.item, keys:[key], question:questions[d.item] || '', reason:d.item === 'kind' ? natures[structure.nature] || kinds[structure.kind] || d.reason : d.reason, now, options });
    else for (const o of options) if (found.options.length < 5 && !found.options.some(x => x.text === o.text)) found.options.push(o);
  }
  for (const {item,lines,reason,clear,text} of leftovers(blocks)) {
    if (!accepted.has(item)) merged.set(item,{ item, keys:[item], reason, options:[{clear,text}] });
  }
  // 同一段落常同时牵涉两项，比如既像落款也像正文末行，只问一次，另一项跟着重新识别。
  const asked = new Map();
  for (const {keys,...d} of [...merged.values()].sort((a,b) => order.indexOf(a.item)-order.indexOf(b.item))) {
    const found = asked.get(d.reason);
    if (found) { found.items.push(d.item); found.keys.push(...keys); }
    else asked.set(d.reason,{ id:sha256(keys.join()+JSON.stringify(d.options)).slice(0,12), ...d, items:[d.item], keys });
  }
  return [...asked.values()];
}
/**
 * 不拦保存的提醒：几条线索合起来够分了，请用户看一眼。每一项最多一条，只说最要紧的。
 * 正在提问的、用户指过或者改过的项不再提醒，也不计分。
 */
export function hints(parsed, doubts = openDoubts(parsed)) {
  const { structure, picks = {}, manual = new Map() } = parsed, found = new Map();
  if (structure.boxedIn) return [{ item:'body_start', reason:'整篇文字装在一个表格框里，正文写不进去。请在 Word 里选中表格，用「布局」里的「转换为文本」拆掉框，再重新导入' }];
  if (['form','other'].includes(structure.kind)) return [];
  const asked = new Set(doubts.flatMap(d => d.items)), over = item => asked.has(item) || picks[item];
  const open = d => d.soft && !over(d.item) && ![...d.lines,...d.alternatives.flatMap(a => Object.keys(a.pins))].some(id => manual.has(id));
  // 来样自己写好标记的段落由来样负责，不提醒。
  const given = new Set(structure.tagged ? parsed.blocks.filter(b => b.given || b.text.includes('{{')).map(b => b.id) : []);
  const signs = recheck(parsed).filter(d => open(d) && !(d.lines.length && d.lines.every(id => given.has(id))));
  for (const {items,enough,margins,unsure} of Object.values(sides)) {
    // 识别核心说得出「像落款，也像正文」的，和检查得来的线索放在一起比。
    const near = items.filter(item => !over(item) && structure.margins?.[item] < Math.max(margins[item]?.within || 0,unsure[item] || 0)).flatMap(item => {
      const gap = structure.margins[item], {most,within} = margins[item] || {most:0,within:1}, other = otherwise(parsed,item);
      return other === null ? [] : { item, points:gap < unsure[item] ? 5 : most*(within-gap)/within, reason:other || structure.doubts.find(d => d.item === item && open(d))?.reason || '这里认得不太有把握，请看一眼' };
    });
    const all = [...signs.filter(d => items.includes(d.item)),...near];
    // 有一条就足够说明问题的，不让「这样写很正常」的负分冲掉。
    if (!all.some(d => d.points >= 5) && all.reduce((sum,d) => sum+d.points,0) < enough) continue;
    const told = all.filter(d => d.reason).sort((a,b) => b.points-a.points);
    for (const d of told) if (d === told[0] || d.points >= 2) {
      const item = d.item === 'appendix' ? 'body_end' : d.item;
      if (!found.has(item)) found.set(item,d.reason);
    }
  }
  // 留在正文里的几栏，写新公文时要写进正文里。
  const kept = parsed.blocks.filter(b => b.column && b.disposition === 'FLOW');
  if (kept.length && !over('body_start') && !over('body_end')) found.set('body_start',(found.has('body_start') ? found.get('body_start')+'；' : '')+'正文里的'+kept.slice(0,3).map(b => '「'+clip(b.text.replace(/[:：][^]*$/,''),12)+'」').join('')+(kept.length > 3 ? '等 '+kept.length+' 行' : '')+'会跟着正文一起重写，写新公文时请把这几栏写进要求里'+(kept[0].column === 'head' ? '。每次都要单独填的，请把正文开头改到它们下面一段' : ''));
  return order.filter(item => found.has(item)).map(item => ({ item, reason:found.get(item) }));
}
/** 已经放进提问里、等用户一次决定的段落，核对卡不再逐段列出。 */
export const awaiting = parsed => new Set(openDoubts(parsed).flatMap(d => d.options.flatMap(o => o.clear || [])));
// 正文开头上面、结尾下面紧挨着的一行，第一屏别处看不到时写出来，认错了一眼就能发现。
const besideNames = { aux:'算作联系人一类的信息，没有归入正文', note:'算作附注，没有归入正文', subtitle:'算作标题下的说明，没有归入正文' };
function besideBody(blocks, flow, told) {
  const main = blocks.filter(b => b.part === MAIN && !b.box && b.text.trim()), said = (b, where) => {
    // 「（2026年1月通过）」「——在某某会上」一看就是标题下的说明。
    const kind = b && !b.cell && !b.old && (b.disposition === 'REVIEW' ? '还没有归入哪一项' : b.role === 'subtitle' && /^\s*[（(—–]/.test(b.text) ? '' : besideNames[b.role]);
    // 提醒里已经说到这一行的不重复。
    return kind && !told.includes(normal(b.text).slice(0,8)) ? ['正文'+where+'的「'+clip(b.text)+'」'+kind] : [];
  };
  return [...said(main[main.indexOf(flow[0])-1],'上面'),...said(main[main.indexOf(flow.at(-1))+1],'下面')].join('；');
}
const counted = ['','一','两','三','四','五','六','七','八','九'];
/** 原样留在模板里的红头，和版记留下哪几行。每样一句，用户看一眼就能发现少了哪一家、哪一行。 */
function keptText(blocks) {
  const made = [], main = blocks.filter(b => b.text.trim() && b.role !== 'label');
  // 文本框的内容在文件里常存两份，写得一样的只算一处。一行里隔开写的几家单位分开数，「大　连　大　学」是一家。
  const pieces = new Set(main.filter(b => b.role === 'red_head' && b.disposition === 'KEEP').flatMap(b => {
    const parts = b.text.trim().split(/\n|\t|\s{2,}/).map(normal).filter(Boolean);
    return parts.length > 1 && parts.every(x => x.length > 3 || x === '文件') ? parts : [normal(b.text)];
  }));
  const wordmark = [...pieces].some(x => /文件$/.test(x)), units = [...new Set([...pieces].map(x => x.replace(/文件$/,'')).filter(Boolean))];
  if (units.length > 2) made.push({ id:'head', text:'红头：留下「'+clip(units[0],16)+'」等 '+units.length+' '+(units.every(x => names.test(x)) ? '家单位' : '行')+(wordmark ? '和「文件」二字' : '') });
  else if (pieces.size) made.push({ id:'head', text:'红头：留下'+[...pieces].map(x => '「'+clip(x,24)+'」').join('') });
  const rows = main.filter(b => b.part === MAIN && ['cc','print_info','copies'].includes(b.role) && ['FIELD','KEEP'].includes(b.disposition)), kinds = [['cc','抄送'],['print_info','印发'],['copies','共印份数']].filter(([role]) => rows.some(b => b.role === role)).map(x => x[1]);
  if (rows.length) made.push({ id:'imprint', text:'版记：'+kinds.join('、')+(rows.length > kinds.length ? '，共' : '')+(counted[rows.length] || ' '+rows.length+' ')+'行' });
  return made;
}
/** 给核对卡看的摘要。文字只在本机界面显示，不进入模型能看到的结果。几行合成一项的分行写，note 是正文两边没有归进来的那一行。 */
export function overview(parsed) {
  const { blocks, structure, picks = {} } = parsed, main = blocks.filter(b => b.part === MAIN), doubts = openDoubts(parsed);
  const asked = new Set(doubts.flatMap(d => d.items).map(item => item.startsWith('body_') ? 'body' : item)), seen = hints(parsed,doubts);
  const items = Object.entries(labels).map(([item,label]) => {
    let text = '', count = 0, kept = false, beside = '';
    if (item === 'body') {
      const flow = main.filter(b => b.disposition === 'FLOW' && b.text.trim());
      count = flow.length;
      if (count) { text = clip(flow[0].text,18)+(count > 1 ? ' …… '+clip(flow.at(-1).text,18) : ''); beside = besideBody(blocks,flow,normal(seen.map(h => h.reason).join())); }
    } else {
      // 指定为日期的那一行整行是签名栏时，跟着签名栏一起留下。
      let own = [...new Set([...owners(blocks,item),...(item === 'date' ? main.filter(b => b.disposition === 'KEEP' && picks.date?.includes(b.id)) : [])])];
      // 签名栏里带着空白日期的，日期也跟着留给人手写。
      if (item === 'date' && !own.length && !picks.date) own = main.filter(b => b.disposition === 'KEEP' && b.role === 'signer' && /^[^年]*年[^月]*月.*日/.test(b.text));
      count = own.length;
      // 签名栏只有栏目名和空白，留在模板里由人手写。
      kept = count > 0 && own.every(b => b.disposition === 'KEEP');
      const rows = own.map(b => { const s = b.slots.find(x => x.key === item || item === 'date' && x.family === 'day'); const own = s ? b.text.slice(s.start,s.end) : ''; return clip(own.trim() ? own : b.text,40); });
      text = [...rows.slice(0,4),...(count > 4 ? ['等 '+count+' 行'] : [])].join('\n');
    }
    // at 是提醒所指的那一头，点「改」时直接打开它。
    const note = seen.filter(h => h.item === item || item === 'body' && h.item.startsWith('body_'));
    return { item, label, text, count, ...(beside ? {note:beside} : {}), ...(note.length ? {hint:note.map(h => h.reason).join('；'),at:note[0].item} : {}), status:asked.has(item) ? 'ask' : kept ? 'kept' : count ? 'found' : (item === 'body' ? picks.body_start : picks[item])?.length === 0 ? 'absent' : 'missing' };
  });
  return { kind:structure.kind, items, kept:keptText(blocks), cleared:swept(parsed), doubts:doubts.map(({id,item,question,reason,now,options}) => ({ id, item, reason, ...(question ? {question,now} : {}), options:options.map(o => o.text) })) };
}
/** 版头里又宽又扁的图片多半是红头下面的横线。图片默认不保留，要告诉用户勾选。 */
export function imageNotes({ blocks, images }) {
  const notes = {}, start = blocks.findIndex(b => b.part === MAIN && (b.disposition === 'FLOW' || b.slots.some(s => s.key === 'title')));
  for (const [i,b] of blocks.entries()) if (images.some(img => img.blockId === b.id) && (b.part.startsWith('word/header') || b.part === MAIN && i < start)) {
    for (const drawn of all(b.node,'w:drawing')) {
      const extent = all(drawn,'wp:extent')[0]?.attrs, wide = Number(extent?.cx), high = Number(extent?.cy);
      if (wide > 1.8e6 && high < 2.6e5 && wide > high*15) for (const img of images) if (all(drawn,'a:blip').some(n => n.imageId === img.id)) notes[img.id] = '像是版头的横线，需要的话请勾选';
    }
  }
  return notes;
}
/** 按现有的指定、手动修改和已答过的疑问，从头识别一遍。 */
function rebuild(parsed) {
  const {base,docs,picks,whole,accepted,manual,edits} = parsed;
  return { ...parsed, ...recognize(base,docs,{picks,whole,itemised:accepted,manual,edits}) };
}
/** 按用户指定的位置试着重新识别整篇，做不到时返回 null。先前亲手改过的归属只在与这一次相冲突时让位。 */
function attempt(parsed, wanted) {
  const picks = {...parsed.picks};
  for (const [item,ids] of Object.entries(wanted)) {
    const list = item.startsWith('body_') && ids.length === 1 ? stretch(parsed,picks,item,ids[0]) : ids;
    // 同一段先前指定过别的，以这一次为准。
    for (const [other,old] of Object.entries(picks)) {
      const clash = other === item ? [] : old.filter(id => list.includes(id) && !(shares(other,item) && (item.startsWith('body_') || signedOn(parsed,id))));
      if (!clash.length) continue;
      const rest = old.filter(id => !clash.includes(id));
      if (rest.length) picks[other] = rest;
      else delete picks[other];
    }
    picks[item] = list;
  }
  // 先前指定的首尾只留下仍在新范围里的段落，开头指到了结尾后面时整个作废。
  const at = new Map(parsed.blocks.map((b,i) => [b.id,i])), trim = (item,inside) => {
    const rest = picks[item]?.filter(id => inside(at.get(id)));
    if (rest?.length) picks[item] = rest;
    else delete picks[item];
  };
  if (wanted.body_start) trim('body_end',i => i >= at.get(picks.body_start[0]));
  else if (wanted.body_end) trim('body_start',i => i <= at.get(picks.body_end.at(-1)));
  const yielding = displaced(parsed,parsed.manual || new Map(),wanted), manual = new Map([...parsed.manual || []].filter(([id]) => !yielding.has(id)));
  const next = rebuild({ ...parsed, picks, manual, accepted:forget(parsed.accepted,Object.keys(wanted)) });
  return Object.keys(wanted).every(item => realised(next,item)) ? next : null;
}
const signedOn = (parsed,id) => signedDay(parsed.blocks.find(b => b.id === id).text);
// 交回重新识别后变了的部分。
function outcome(parsed) {
  const { picks, whole, blocks, docType, historical, structure, manual, warnings } = parsed;
  return { picks, whole, blocks, docType, historical, structure, manual, warnings, accepted:settle(parsed) };
}
/** 先前指定的位置里，和这一次说的先后对不上的。正文在标题、主送后面，在落款、附件前面。 */
function clashing(parsed, wanted) {
  const at = new Map(parsed.blocks.map((b,i) => [b.id,i])), rows = ids => (ids || []).map(id => at.get(id)), later = {...parsed.picks,...wanted};
  const from = Math.min(...rows(later.body_start?.length ? later.body_start : current(parsed,'body_start'))), to = Math.max(...rows(later.body_end)), tail = Math.min(...rows(later.appendix));
  const inside = i => i > from && i <= to, wrong = {
    body_start:() => from >= tail || from > to || ['title','addressee'].some(k => wanted[k] && rows(wanted[k]).some(i => i >= from)),
    body_end:() => to >= tail || from > to || ['signer','date'].some(k => wanted[k] && rows(wanted[k]).some(i => i <= to && i > from)),
    appendix:() => tail <= from || tail <= to,
  };
  return Object.keys(parsed.picks || {}).filter(item => !Object.hasOwn(wanted,item) && (wrong[item] ? wrong[item]() : rows(parsed.picks[item]).some(i => inside(i) || !['signer','date'].includes(item) && i >= from || i >= tail)));
}
const spots = { title:'标题', doc_no:'文号', addressee:'主送', body_start:'正文开头', body_end:'正文结尾', appendix:'附件位置', signer:'落款', date:'日期' };
const yieldNote = '和这一次指定的位置冲突，已经作废并重新认过，请再看一眼。';
function place(parsed, wanted) {
  let next = attempt(parsed,wanted);
  // 和先前指定、确认过的位置冲突时，以这一次为准，只放开真正冲突的那几项，并且告诉用户。
  if (!next) {
    const dropped = clashing(parsed,wanted);
    if (dropped.length) next = attempt({...parsed,picks:Object.fromEntries(Object.entries(parsed.picks).filter(([item]) => !dropped.includes(item))),accepted:forget(parsed.accepted,dropped)},wanted);
  }
  return next ? settled(parsed,next,wanted) : { failed:true };
}
/** 交回结果。先前指定、确认过的位置没有保住的，不管是在哪一步作废的，都告诉用户。 */
function settled(parsed, next, wanted = {}) {
  const made = outcome(reconcile(next)), given = parsed.picks || {};
  const told = order.filter(item => spots[item] && given[item] && !Object.hasOwn(wanted,item) && !realised({...made,picks:given},item)).map(item => spots[item]);
  return told.length ? {...made,warnings:[...made.warnings,'先前指定的'+told.join('、')+yieldNote]} : made;
}
/** 用户回答一处疑问。choice 是选项序号，null 表示现在的识别没有错。返回新的归属，或要清除的段落。
 *  id 也可以是默认清除的那一批旧内容，null 表示改为逐段处理，0 表示仍旧一起清除。 */
export function answer(parsed, id, choice) {
  if (Object.hasOwn(olds,id)) {
    const accepted = new Set(parsed.accepted), next = choice === null;
    if (accepted.has(id) === next || !next && choice !== 0 || !swept(parsed).some(x => x.id === id)) return null;
    // 改为逐段处理时，原来就写明的字段和栏目放回去，剩下的才需要逐段决定。
    accepted[next ? 'add' : 'delete'](id);
    // 改回一起清除时，这一批里逐段改过的也一起清除，不能一边说清除了一边还留着几段。
    const batch = new Set(next ? [] : parsed.blocks.filter(b => b.apart === olds[id][0]).map(b => b.id));
    return settled(parsed,rebuild({...parsed,accepted,manual:new Map([...parsed.manual || []].filter(([x]) => !batch.has(x)))}));
  }
  const doubt = openDoubts(parsed).find(d => d.id === id);
  if (!doubt) return null;
  if (choice === null) {
    const accepted = new Set([...(parsed.accepted || []),...doubt.keys]);
    if (doubt.items.includes('other_text')) return settled(parsed,rebuild({...parsed,accepted}));
    // 确认过的位置记下来，回答别处的疑问时不再变动。只锁问到的那一项，一起问的另一项并没有摆给用户看。
    const {item} = doubt, now = questions[item] ? current(parsed,item) : [], picks = {...parsed.picks};
    if (questions[item] && (now.length || item !== 'body_end')) picks[item] = now;
    return { picks, accepted:settle({...parsed,picks,accepted}) };
  }
  const option = doubt.options[choice];
  if (!option) return null;
  if (option.clear) return { changes:option.clear.map(block => ({id:block,disposition:'REMOVE',drop:true})) };
  if (option.whole) return settled(parsed,rebuild({...parsed,whole:true}));
  return place(parsed,option.picks);
}
/** 用户直接指出某一项在哪几段，空列表表示来样里没有。段落不对时返回 null，识别时做不到则返回 failed。 */
export function pick(parsed, item, ids) {
  const byId = new Map(parsed.blocks.map((b,i) => [b.id,[b,i]]));
  if (!Object.hasOwn(limits,item) || ids.length > limits[item] || !ids.length && item === 'body_end' || new Set(ids).size < ids.length) return null;
  if (!ids.every(id => byId.has(id) && pickable(byId.get(id)[0],item))) return null;
  // 指的是文本框旧画法那一份的，算在正本上。
  ids = [...new Set(ids.map(id => byId.get(id)[0].twin || id))];
  return place(parsed,{[item]:ids.sort((a,b) => byId.get(a)[1]-byId.get(b)[1])});
}
/** 供用户挑选的段落，按来样里的顺序。不指定从哪里开始时，停在这一项最可能出现的位置。 */
export function pickList(parsed, item, { from, query = '', size = 30 } = {}) {
  if (!Object.hasOwn(limits,item)) return null;
  const words = normal(query), all = parsed.blocks.filter(b => pickable(b,item)), ok = new Set(all.map(b => b.id)), on = current(parsed,item).filter(id => ok.has(id));
  const found = words ? all.filter(b => normal(b.text).includes(words)) : all;
  const near = [...on,...current(parsed,['body_end','appendix','signer','date'].includes(item) ? 'body_end' : 'body_start')][0], at = found.findIndex(b => b.id === near);
  const last = Math.max(0,found.length-size), start = Math.min(last,Math.max(0,from ?? (words ? 0 : at-12)));
  return { item, limit:limits[item], total:found.length, from:start, size, selected:on, lines:found.slice(start,start+size).map(b => ({ id:b.id, text:clip(b.text,60), ...(b.cell ? {cell:true} : {}) })) };
}
/** 可以放心成批清除的待确认段落：不含大段文字、附件，也不含表格里像栏目名的短词。 */
export function clearable(b) {
  const t = normal(b.text);
  return !b.old && t.length < 40 && !(b.cell && t.length <= 12 && !/\d/.test(t));
}
