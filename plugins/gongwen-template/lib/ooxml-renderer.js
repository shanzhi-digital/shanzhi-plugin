import { isSurname } from './person.js';
import { check, sha256, humanOnly, validKey } from './common.js';
import { el, txt, all, child, parseXml, serializeXml, textOf, walk } from './xml.js';
import { story, token, logical, runs } from './ooxml-parser.js';
import { auditPackage, verifyBindings, setText } from './ooxml-compiler.js';
import { readZip, writeZip } from './zip.js';
import { blankTest, dropHollow, dropImprint, dropUnfilled, keepClosing, keepImprint, trimCover, trimRuns, trimTail } from './tidy.js';
import { claimImprint, freed, settleImprint } from './imprint.js';
import { areaWidths, extraLines, fitLine, keepCenter, setIndent, setProp } from './adjust.js';
import { createFormatter, textWidth } from './format.js';
import { containers } from './graphics.js';
import { textBoxes } from './boxes.js';
import { fitClosing, inColumns, linesOf, place } from './closing.js';
import { dropMarks } from './carry.js';
import { shownParts } from './settings.js';
import { linksOf } from './package.js';
import { countedLevels, dropNumber, numberText, opensPart, runsOn } from './numbers.js';

export function schema(manifest) {
  check(Array.isArray(manifest?.fields) && manifest.fields.length <= 12, 'BAD_SCHEMA','模板字段清单无效。');
  const keys = new Set();
  return manifest.fields.map(({key,label,required,policy,kind}) => {
    check(validKey(key) && !keys.has(key) && typeof label === 'string' && label.length <= 64);
    keys.add(key);
    return { key, label, required:required === true, kind:['cell','multi'].includes(kind) ? kind : 'single',
      policy:humanOnly(key,label) || policy === 'user_only' ? 'user_only' : 'model' };
  });
}
export function missingFields(manifest, fields, body) {
  // 只写了「抄送：」、后面没有机关名称的，不算填过。
  const missing = schema(manifest).filter(s => s.required && !(copyName(s) ? copied(fields[s.key] || '') : fields[s.key]?.trim()));
  if (manifest.flow && !body.trim()) missing.push({ key:'bodyMarkdown',label:'正文',required:true,policy:'model' });
  return missing;
}
// 模型常给重点词加 Markdown 加粗。公文版式由模板决定，只去掉成对的标记，文字不变。
// 「李**、王**」一类的脱敏姓名和算式不是加粗。本人填写的内容不经过这里。
export const plain = text => text.replace(/(?<![\w*])\*\*(?=[^\s*])([^*\r\n]*[^\s*])\*\*(?![\w*])/g,(all,words,at) => {
  const before = text[at-1] || '';
  if (/\p{L}/u.test(before) && /^[\p{Po}\p{Pe}\p{Pf}\p{Pd}]/u.test(words)) return all;
  return isSurname(before) && isSurname(words.at(-1)) ? all : words;
});
export function bodyLines(markdown, maxHeadingLevel) {
  check(typeof markdown === 'string' && markdown.length <= 60000 && !/⟦GWT:|\{\{/.test(markdown), 'BAD_BODY','正文上限 60000 字，不能包含模板标记。');
  const lines = markdown.split(/\r?\n/).map(t => t.trim()).filter(Boolean);
  check(lines.length <= 2000,'BAD_BODY','正文段落数超过上限 2000 段，请合并精简后重试。');
  // 说清是第几段、该怎么改，助手一次就能改对。
  const deepest = maxHeadingLevel ? '这个模板最多用到 '+'#'.repeat(maxHeadingLevel)+' 标题，请改成高一级的标题或普通段落。' : '这个模板的正文不用标题，请改成普通段落。';
  return lines.map((line,i) => {
    const match = /^(#{1,3})\s+(.+)/.exec(line), level = match?.[1].length || 0, where = '正文第 '+(i+1)+' 段';
    check(level <= maxHeadingLevel && (match || !line.startsWith('#')),'BAD_BODY',where+'的标题写法不对。标题用 # 加空格开头，'+deepest);
    check(!/^(?:>|[*+-]\s|\x60{3}|\|)/.test(line),'BAD_BODY',where+'用了列表、引用或表格符号。正文只能是普通段落和 # 标题，条目请直接用「1.」「（1）」开头。');
    return { level, value:match ? match[2] : line };
  });
}
// 「附件：1.……」是正文末尾的附件说明。写成「附件：」单独一行、下面逐项列出的，把第一项接上去。
const attached = /^附\s*件\s*[：:]\s*/, listed = /^(\d{1,2})([.．、])\s*/;
function attachmentLines(lines) {
  const at = lines.findLastIndex(line => !line.level && attached.test(line.value));
  if (at < 0) return lines;
  const list = lines.map(line => ({...line})), first = list[at], next = list[at+1];
  if (!first.value.replace(attached,'') && next && !next.level && listed.test(next.value)) first.value += list.splice(at+1,1)[0].value;
  // 序号占几个字宽。没有序号时折行和附件名称对齐。
  const width = text => { const m = listed.exec(text); return m ? m[1].length/2+(m[2] === '.' ? 0.5 : 1) : 0; };
  first.hang = [0,3+width(first.value.replace(attached,''))];
  first.gap = at > 0;
  for (let i = at+1; list[i] && !list[i].level && listed.test(list[i].value) && first.hang[1] > 3; i++) list[i].hang = [3,3+width(list[i].value)];
  return list;
}
/** 标题和正文写在一行里的，标题到第几个字为止：第一个句号；来样断在冒号的只认冒号。没有、或者就在最后的是单独一行的标题，返回 0。 */
function headEnd(value, cut) {
  const at = (cut ? /[：:][”’）)」』]?/ : /。[”’）)」』]?/).exec(value), end = at ? at.index+at[0].length : 0;
  return value.slice(end).trim() ? end : 0;
}
function flowParagraphs(doc, prototypes, lines, stylesDoc) {
  const root = child(doc, 'w:document');
  const ns = Object.fromEntries(Object.entries(root.attrs).filter(([key]) => key.startsWith('xmlns')));
  const formats = new Map(), counters = [0,0,0,0];
  const styles = typeof prototypes === 'string' ? JSON.parse(prototypes) : prototypes;
  // 助手常把正文的一级标题写成 ##，照排就会从「（一）」开始。最高一级对齐到模板自己的第一级，
  // 比它还高时从「一、」开始，其余跟着上移。
  const highest = Math.min(...lines.filter(line => line.level).map(line => line.level));
  // 分章分条的模板，每一级写什么是说好了的，不挪级别。
  const heads = [1,2,3].filter(level => styles['h'+level]), own = heads[0] ?? 1, shift = heads.some(level => styles['h'+level].count) ? 0 : highest-(highest < own ? 1 : own);
  const formatter = createFormatter(stylesDoc), space = () => { const n = structuredClone(format(styles.body)); n.children = n.children.filter(x => x.name === 'w:pPr'); return n; };
  // 0.1.7 存的模板没有这个记号，编号、分页照它原来的写。
  const fresh = !!styles.body?.closing;
  let size = 0, look, spaced = true;
  const format = style => {
    if (!formats.has(style)) {
      const p = child(child(parseXml(serializeXml(el('root',ns)).slice(0,-2)+'>'+style.xml+'</root>'),'root'),'w:p');
      check(p && child(p,'w:r') && !all(p,'w:t').length && !all(p,'w:sectPr').length && !all(p,'w:drawing').length);
      formats.set(style,p);
    }
    return formats.get(style);
  };
  const over = low => [1,2,3].forEach(k => { const mark = styles['h'+k]?.mark; if (low(k,mark) && !runsOn(mark)) counters[k] = 0; });
  const counted = countedLevels(lines);
  return attachmentLines(lines).flatMap(({ level:given, value, hang, gap }, i, list) => {
    const level = given && given-shift;
    const style = styles['h'+level] || styles.body;
    check(style && typeof style.xml === 'string' && (size += style.xml.length+(style.long?.xml?.length || 0)) < 8000000);
    const p = structuredClone(format(style)), put = (r, text) => r.children.push(el('w:t',{'xml:space':'preserve'},[txt(text)]));
    let number = '', cells, whole;
    if (level) {
      over(k => k > level);
      counters[level]++;
      value = dropNumber(value,fresh ? style.auto || style.mark || '' : undefined,{level,counters,counted:counted.get(given)});
      check(value);
      if (style.numbering !== 'auto') number = numberText(level,style.mark,counters);
      // 「加强领导。各单位要……」：到第一个句号（来样断在冒号的是第一个冒号）是标题的样子，后面是正文的样子，来样这一级自己有带正文的段落就照它的。条只有编号是编号的样子。
      const { long } = style, at = style.count === '条' ? 0 : headEnd(value,long?.cut);
      whole = at || value.length > 40 || style.full;
      if (fresh && (at || long && whole) || long?.number) {
        const body = format(styles.body), runs = long ? all(format(long),'w:r') : [child(p,'w:r'),child(p,'w:r'),el('w:r',{},[formatter.carried(child(body,'w:r'),body,p)])], [first,main,rest] = runs;
        check(runs.length === 3);
        cells = [[first,number],[main,value.slice(0,at || undefined)],[rest,at ? value.slice(at) : '']].filter(([,text]) => text).map(([r,text]) => { const own = structuredClone(r); put(own,text); return own; });
      }
    } else if (fresh) over((k,mark) => opensPart(value,k,mark));
    if (cells) p.children = [...p.children.filter(n => n.name !== 'w:r'),...cells];
    else put(child(p,'w:r'),number+value);
    // 小标题和下面一段排在同一页，不留在页底。下面还是同级标题的不用，一长串连在一起会整串挪到下一页；自己就带着正文的也不用。
    if (level) setProp(p,el('w:keepNext',fresh && (whole || list[i+1]?.level === given) ? {'w:val':'0'} : {}));
    if (!hang) {
      // 来样标题前后空一行的照着空，两行标题挨着的只空一行。开头、末尾不空。
      const [up,down] = level && styles.body && style.blank || [], made = [...(up && !spaced ? [space()] : []),p];
      spaced = !!down && i < list.length-1;
      if (spaced) { made.push(space()); setProp(made.at(-1),el('w:keepNext')); }
      return made;
    }
    look ??= formatter.paragraph(p);
    const [from,to] = hang, u = look.size*20;
    setIndent(p,{left:look.left+look.first+to*u,first:(from-to)*u});
    if (!gap || style.gap === false) return [p];
    return [space(),p];
  });
}
const samples = {
  copy_no:'000001', secret_level:'秘密★1年', urgency:'特急',
  doc_no:'示例政发〔2026〕12号', issuer_person:'张明', title:'关于开展重点工作专项督查的通知',
  addressee:'各县（区）人民政府，市政府各部门：', signer:'示例市人民政府办公室',
  date:'2026年5月18日', note:'（此件公开发布）', cc:'抄送：市委各部门，市人大常委会办公室。',
  print_info:'示例市人民政府办公室　2026年5月18日印发', copies:'30', red_head:'示例市人民政府文件'
};
const labelSamples = [
  [/份号/,samples.copy_no], [/共印/,samples.copies], [/密级|保密期限/,samples.secret_level], [/紧急程度|缓急/,samples.urgency],
  [/发文字号|文号/,samples.doc_no], [/标题/,samples.title], [/主送/,samples.addressee],
  [/抄送/,samples.cc], [/抄报/,'市委办公室，市人大常委会办公室'], [/印发/,samples.print_info], [/红头|发文机关标志/,samples.red_head],
  [/电话|手机|联系方式/,'010-12345678'], [/日期|时间/,samples.date], [/姓名|签发人|签署人|联系人|申请人|填表人/,'张明'],
  [/部门|处室|科室/,'综合协调处'], [/金额|预算|经费/,'12,800.00 元'], [/单位|机关|落款|署名/,samples.signer],
  [/附注/,samples.note], [/事项|事由|项目名称/,'重点工作专项督查']
];
export function sampleValueForSlot({key,label}) {
  const name = label?.normalize('NFKC').replace(/\s+/g,'');
  return labelSamples.find(([pattern]) => pattern.test(name))?.[1] ?? (Object.hasOwn(samples,key) ? samples[key] : '示例·'+label);
}
const sampleBodyMarkdown = `为掌握全市重点工作进展，及时协调解决项目推进中的困难和问题，市政府决定于五月下旬组织开展重点工作专项督查。现将有关事项通知如下。
# 督查重点内容
## 重点任务推进情况
### 项目进度与资金使用
请各单位对照年度重点任务清单，逐项核实工作进度、资金使用和阶段性目标完成情况。对进度滞后的项目，要说明原因，明确整改措施、责任人和完成时限。涉及多个部门的事项，由牵头单位汇总办理情况，于五月二十二日前报市政府办公室。
督查组将采取实地走访、查阅资料等方式，重点了解群众反映集中的问题。各单位应如实提供情况，已有工作台账可直接使用，无需另行编制材料。
特此通知。`;
const badges = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫';
/** 下划线按来样那一截的写。属性有规定的先后，删掉旧的，放回字号后面。 */
function underline(run, on) {
  if (!child(run,'w:rPr')) run.children.unshift(el('w:rPr'));
  const props = child(run,'w:rPr'), after = /^w:(?:effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath|rPrChange)$/;
  props.children = props.children.filter(c => c.name !== 'w:u');
  const at = props.children.findIndex(c => after.test(c.name));
  props.children.splice(at < 0 ? props.children.length : at,0,el('w:u',{'w:val':on ? 'single' : 'none'}));
}
function shade(run, fill) {
  if (!child(run,'w:rPr')) run.children.unshift(el('w:rPr'));
  const props = child(run,'w:rPr');
  props.children = props.children.filter(c => c.name !== 'w:highlight' && c.name !== 'w:shd');
  const color = child(props,'w:color'), rgb = color?.attrs['w:val'];
  if (/^[a-f\d]{6}$/i.test(rgb)) {
    const [r,g,b] = rgb.match(/../g).map(v => parseInt(v,16));
    if (0.299*r + 0.587*g + 0.114*b > 210) color.attrs = {'w:val':'1F2937'};
  }
  props.children.push(el('w:shd',{'w:val':'clear','w:color':'auto','w:fill':fill}));
}
// 抄送、抄报、分送、报送的写法相同，只是抬头不一样。返回这一栏的抬头，别的字段返回空串。「报送单位」一类是填表的单位，不算。
const copyName = slot => /^(抄送|抄报|分送|报送)(?:机关)?$/.exec(slot?.label?.replace(/[\s:：]/g,'') ?? '')?.[1] ?? (slot?.key === 'cc' ? '抄送' : '');
// 版记里常在字间加空格，也有写全「抄送机关」的。填写的内容和模板里的文字都按这一套认。
const ccPrefix = /^\s*(抄\s*送|抄\s*报|分\s*送|报\s*送|送)(\s*机\s*关)?\s*[:：]\s*/;
const ccHead = text => /^[（(]?(?:(?:抄送|抄报|分送|报送|送)(?:机关)?[:：])?$/.test(text), ccEnd = text => /(?:抄送|抄报|分送|报送|送)(?:机关)?[:：]$/.test(text);
/** 去掉抬头和句号以后剩下的机关名称。 */
const copied = value => value.replace(ccPrefix,'').replace(/(?<![。.\s])[。.\s]+$/,'').trim();
function dedicatedCc(before, after) {
  return ccHead(before.replace(/\s+/g,'')) && /^[。.]?[）)]?$/.test(after.replace(/\s+/g,''));
}
const offNumber = value => value.trim().replace(/^[（(]?\s*(?:存\s*档\s*)?(?:共\s*印\s*[:：]?)?\s*/,'').replace(/\s*份?\s*[）)]?[。.]?$/,'');
function inContext(value, before, after, slot, inCell) {
  const ccBefore = ccEnd(before.replace(/\s+/g,''));
  // 「共印」和「份」已经写在两边，只填份数。
  if (slot?.key === 'copies' && /共\s*印\s*[:：]?\s*$/.test(before)) value = offNumber(value);
  const colonAfter = /^[:：]/.test(after), periodAfter = /^[。.]/.test(after);
  if (ccBefore) value = value.replace(ccPrefix,'');
  if (ccBefore && /^\s*[）)]/.test(after)) value = value.replace(/(?<![。.])[。.]+$/,'');
  if (/签发人[:：]\s*$/.test(before)) value = value.replace(/^签发人[:：]\s*/,'');
  if (/[（(]\s*$/.test(before) && /^\s*[）)]/.test(after)) {
    value = value.replace(/^(?:（(.*)）|\((.*)\))$/s,'$1$2');
  }
  if (colonAfter) value = value.replace(/(?<![:：])[:：]+$/,'');
  if (periodAfter) value = value.replace(/(?<![。.])[。.]+$/,'');
  if (slot?.key === 'addressee' && !inCell && value.trim() &&
      !before.trim() && !after.trim() && !/[:：]\s*$/.test(value)) {
    value = value.trimEnd() + '：';
  }
  const name = copyName(slot);
  if (name) {
    const trimmed = value.trim(), head = ccPrefix.exec(trimmed), written = head?.[1].replace(/\s/g,'');
    if (!copied(trimmed)) return '';
    if (!before.trim() && !after.trim()) {
      // 抬头照模板的栏目。通用的「抄送」栏里另写了抬头的，照填写的来。
      if (!written || head[2] || name !== '抄送' && written !== name) value = (name === '抄送' && written || name) + '：' + trimmed.replace(ccPrefix,'');
      if (!/[。.]$/.test(value.trimEnd())) value = value.trimEnd() + '。';
    }
  }
  return value;
}
// 印发机关和日期分列两端：段落设有右对齐制表位时，日期前面换成制表符。
const imprint = /^(.*[^\s\d〇○零一二三四五六七八九])\s*((?:\d{4}|[〇○零一二三四五六七八九]{4})\s*年.*)$/s;
const splitEnds = (p, value) => all(child(p,'w:pPr'),'w:tab').some(n => n.attrs['w:val'] === 'right') ? value.replace(imprint,'$1\t$2') : value;
/** 填写的内容里换行、制表符都要写成单独的元素。 */
function pieces(value, attrs) {
  return value.split(/(\r?\n|\t)/).flatMap(part => {
    if (/^\r?\n$/.test(part)) return [el('w:br')];
    if (part === '\t') return [el('w:tab')];
    const node = el('w:t',{...attrs});
    setText(node,part);
    return [node];
  });
}
const isTurn = n => n.name === 'w:br' && n.attrs['w:type'] === 'page';
/**
 * 联合落款、几个主送分行写时，每行单独成段，和第一行一样的缩进和前导空格。用换行符的话第二行会掉到最左边。
 * 前面写着「单位名称：」一类栏目名的，后面几行对着栏目名后面排。后面跟着「（盖章）」一类说明的，说明留在最后一行。标题居中，仍用换行。段落里另有固定文字的也不拆。
 */
function splitLines(p, values, { paragraph }) {
  const text = logical(p), tokens = [...text.matchAll(/⟦GWT:(\w+)⟧/g)], slot = tokens.length === 1 && values.get(tokens[0][1]);
  if (!slot || slot.kind === 'cell' && !/^(?:cc|print_info)$/.test(slot.key) || slot.key === 'title') return [p];
  const label = text.slice(0,tokens[0].index), named = !!label.trim(), tail = text.slice(label.length+tokens[0][0].length).trim();
  if (tail && !/^(?:[（(][^（）()]+[）)]\s*)+[：:]?$/.test(tail) || named && (paragraph(p).align !== 'left' || !/[：:]\s*$/.test(label) || all(p,'w:tab').some(n => !n.attrs['w:val']))) return [p];
  // 先去掉和模板重复的栏目名，再数有几行。
  const whole = inContext(slot.value,label,'',slot,false), lines = whole.trim().split(/\r?\n/), count = lines.length;
  if (count < 2) return [p];
  dropHollow(p);
  const after = new Set();
  let passed = false;
  walk(p,n => { if (n.name === 'w:t' && textOf(n).includes(tokens[0][0])) passed = true; else if (passed && isTurn(n)) after.add(n); });
  // 字段后面的分页跟着最后一行，前面的留在第一行。
  const turns = all(p,'w:br').filter(isTurn).map(n => after.has(n)), shared = { whole, lines, most:Math.max(...lines.map(t => textWidth(t,1)/20)) };
  return Array.from({length:count},(_,i) => {
    const copy = structuredClone(p), last = i === count-1;
    copy.line = i;
    copy.shared = shared;
    if (i) copy.attrs = {};
    if (tail) {
      copy.under = true;
      copy.tail = last ? 0 : textWidth(tail,1)/20;
      let seen = false;
      if (!last) for (const t of runs(copy)) {
        const text = textOf(t), at = text.indexOf(tokens[0][0]);
        if (seen || at >= 0) setText(t,seen ? '' : text.slice(0,at+tokens[0][0].length));
        seen ||= at >= 0;
      }
    }
    // 栏目名换成一样宽的空格，不另算缩进：有的软件按字数、有的按宽度算，两种写法混着就对不齐。
    if (i && named) {
      copy.under = true;
      for (const t of runs(copy)) {
        const text = textOf(t), at = text.indexOf(tokens[0][0]);
        setText(t,text.slice(0,at < 0 ? text.length : at).replace(/\S/gu,ch => ch.codePointAt(0) > 255 ? '\u3000' : ' ')+(at < 0 ? '' : text.slice(at)));
        if (at >= 0) break;
      }
    }
    // 段前、段后的空只留在头尾两行外侧。
    const gap = child(child(copy,'w:pPr'),'w:spacing')?.attrs || {};
    for (const key of Object.keys(gap)) if (i && key.startsWith('w:before') || !last && key.startsWith('w:after')) gap[key] = '0';
    const extra = new Set(all(copy,'w:br').filter(isTurn).filter((_,k) => turns[k] ? !last : i));
    walk(copy,n => {
      if (n.children) n.children = n.children.filter(c => !extra.has(c) && !(i && (containers.includes(c.name) || /^w:(?:bookmark\w+|pageBreakBefore)$/.test(c.name))) && (last || c.name !== 'w:sectPr'));
    });
    return copy;
  });
}
/** 没填份数时，「（共印　份）」连同前面隔开的空格一起去掉。 */
function dropCopies(nodes, values) {
  const text = nodes.map(textOf).join(''), own = /[（(]?\s{0,3}(?:存\s{0,3}档\s{0,3})?共\s{0,3}印\s{0,3}[:：]?\s*⟦GWT:(copies)⟧\s*份\s*[）)]?[。.]?/.exec(text), slot = own && values.get(own[1]);
  if (!slot || offNumber(slot.value)) return;
  let at = 0;
  const from = text.slice(0,own.index).trimEnd().length;
  for (const t of nodes) { const raw = textOf(t), cut = x => Math.max(0,Math.min(raw.length,x-at)); setText(t,raw.slice(0,cut(from))+raw.slice(cut(own.index+own[0].length))); at += raw.length; }
}
// 以原段落的逻辑文字判断相邻标点，避免跨 run、重复字段或预览编号影响判定。
function resolveSlots(p, values, replacements, inCell, annotated) {
  const nodes = runs(p);
  if (!annotated) dropCopies(nodes,values);
  const text = nodes.map(textOf).join('');
  if (!text.includes('⟦GWT:')) return;
  p.keys = [...text.matchAll(/⟦GWT:(\w+)⟧/g)].map(m => m[1]);
  // 前后没有「日期：」一类的栏目名。
  p.alone = !p.under && !text.replace(/⟦GWT:\w+⟧/g,'').trim();
  // 附注里分几栏填的，一栏都没填时连栏目名一起去掉。来样本来就空着等人手填的留下。
  if (!annotated && p.keys.every(key => /^note(?:_|$)/.test(key) && values.get(key) && !values.get(key).value.trim() && !values.get(key).blank)) {
    for (const t of nodes) setText(t,'');
    return;
  }
  let offset = 0;
  for (const node of nodes) {
    const raw = textOf(node), parts = [];
    let start = 0;
    for (const m of raw.matchAll(/⟦GWT:(\w+)⟧/g)) {
      const slot = values.get(m[1]);
      check(slot,'BAD_BINDINGS','槽位与字段不一致。');
      if (start < m.index) parts.push({value:raw.slice(start,m.index)});
      start = m.index + m[0].length;
      const before = text.slice(0,offset+m.index), after = text.slice(offset+start);
      // 分成几行的，拆的时候已经算好了。
      const { whole, lines, most } = p.shared || {whole:inContext(slot.value,before,after,slot,inCell)}, line = p.line === undefined ? whole : lines[p.line], filled = slot.key === 'print_info' ? splitEnds(p,line) : line;
      if (!annotated && copyName(slot) && !filled && dedicatedCc(before,after)) {
        for (const t of nodes) setText(t,'');
        return;
      }
      // 没填的：来样印着横线、「年　月　日」的，原样写回去给人手填。一行里写几栏的，后面隔着空格还有字时，空出来样那么宽，后面的不往左跑。
      const printed = !annotated && !filled && slot.blank, value = printed ? printed.map(([t]) => t).join('') : !annotated && !filled && /^[ \u3000]{2,}\S/.test(after.replace(/⟦GWT:(\w+)⟧/g,(_,key) => values.get(key)?.value || '')) ? '\u3000'.repeat(Math.round(slot.was || 0)) : filled;
      parts.push(...printed ? printed.map(([value,under]) => ({value,under})) : [{value:slot.badge+value,fill:slot.fill}]);
      // 分成几行的按最长的一行算，各行挪动一样多，才对得齐。
      const widest = p.line === undefined ? textWidth(value,1)/20 : most;
      p.grown = (p.grown || 0)+widest-(slot.was ?? Infinity);
      // 空着没垫的栏目只让这一行短一截，中间该收多少空格不因此少算。
      p.gone = (p.gone || 0)+(value ? 0 : slot.was || 0);
      p.slack = widest-textWidth(line.trim(),1)/20+(p.tail || 0);
    }
    if (parts.length) {
      p.filled = p.keys.every(key => /^(?:signer|date)(?:_\d+)?$/i.test(key) || /^(?:落款|成文日期)/.test(values.get(key)?.label)) ? 'closing' : 'line';
      if (start < raw.length) parts.push({value:raw.slice(start)});
      replacements.set(node,parts);
    }
    offset += raw.length;
  }
}
// 同一 run 可能混排多个槽位和固定文字。标注预览按槽位拆分，写回手填的空白时按有没有下划线拆分。
function splitRuns(run, replacements, annotated) {
  const props = child(run,'w:rPr');
  const result = [];
  function append(node, fill, under) {
    const r = el('w:r',{...run.attrs},props ? [structuredClone(props),node] : [node]);
    if (fill) shade(r,fill);
    if (under !== undefined) underline(r,under);
    result.push(r);
  }
  for (const t of run.children) {
    if (t === props) continue;
    if (!replacements.has(t)) { append(t); continue; }
    for (const {value,fill,under} of replacements.get(t)) {
      for (const node of pieces(value,t.attrs)) append(node,annotated && fill,under);
    }
  }
  return result;
}
function fill(doc, values, body, annotated, formatter) {
  const replacements = new WeakMap();
  walk(doc, (n,parents) => {
    if (!n.children) return;
    if (n.name === 'w:p') resolveSlots(n,values,replacements,parents.some(a=>a.name==='w:tc'),annotated);
    if (n.name === 'w:r') {
      n.children = n.children.flatMap(t => {
        if (!replacements.has(t)) return [t];
        return pieces(replacements.get(t).map(part=>part.value).join(''),t.attrs);
      });
      return;
    }
    const inCell = [...parents,n].some(a => a.name === 'w:tc') && !freed([...parents,n]);
    n.children = n.children.flatMap(c => {
      if (!annotated && !inCell && c.name === 'w:p' && c.line === undefined && logical(c).includes('⟦GWT:') && !(body && logical(c) === token('BODY_FLOW'))) return splitLines(c,values,formatter);
      if (body && c.name === 'w:p' && logical(c) === token('BODY_FLOW')) {
        const fixed = c.children.filter(r => r.name === 'w:r' && !child(r,'w:t'));
        // 来样正文另起一页的，新正文的第一段也另起一页。
        const turn = child(child(c,'w:pPr'),'w:pageBreakBefore');
        if (turn && !/^(?:0|false|off)$/.test(turn.attrs['w:val'])) setProp(body[0],el('w:pageBreakBefore'));
        if (fixed.length) body[0].children.splice(body[0].children.findIndex(x => x.name === 'w:pPr')+1,0,...fixed);
        return body;
      }
      if (c.name === 'w:r' && c.children.some(t => replacements.has(t) && (annotated || replacements.get(t).some(part => part.under !== undefined)))) {
        return splitRuns(c,replacements,annotated);
      }
      return [c];
    });
  });
}
const styled = part => story.test(part) || ['word/styles.xml','word/numbering.xml'].includes(part);
/** 成品的预览副本，只去掉指定的字体。本机没有公文字体时，右侧预览里的汉字会是空白。 */
export function previewCopy(docx) {
  const files = readZip(docx);
  for (const [part,data] of files) if (styled(part)) {
    const doc = parseXml(data);
    preparePreview(doc);
    files.set(part,serializeXml(doc));
  }
  return writeZip(files);
}
// 只处理预览副本。正文原型在母版之外保存，克隆后也要单独清理。
function preparePreview(doc) {
  walk(doc,n => {
    if (n.children) n.children = n.children.filter(c => c.name !== 'w:rFonts');
  });
}
/** 一个字段最多 500 行。收进任务之前和生成时用同一把尺子。 */
export function checkLines(label, value) {
  const count = value.trim().split(/\r?\n/).length;
  check(count <= 500,'BAD_VALUE','字段「'+label+'」有 '+count+' 行，超过上限 500 行，请合并精简后重试。');
}
export function renderDocument({ cleanDocx, cleanHash, manifest, bindings, prototypes, fields = {}, bodyMarkdown = '' }, preview = false, mode = 'annotated') {
  check(sha256(cleanDocx) === cleanHash,'HASH_MISMATCH','母版哈希校验失败。');
  const { anchors } = auditPackage(cleanDocx,true);
  verifyBindings(anchors, bindings);
  const slots = schema(manifest);
  check(preview || !missingFields(manifest,fields,bodyMarkdown).length,'MISSING','请先补齐必填字段。');
  const keys = new Set(bindings.anchors.map(x => x.key));
  check(slots.every(s => keys.has(s.key)) && keys.has('BODY_FLOW') === !!manifest.flow, 'BAD_BINDINGS','槽位清单不完整。');
  const annotated = preview && mode !== 'clean';
  // 来样里各字段原来有几个字宽。以前保存的模板没有记，就不调整空格。
  const { was = {}, closing:placed = false } = manifest.flow && (typeof prototypes === 'string' ? JSON.parse(prototypes) : prototypes)?.body || {};
  const { blanks = {} } = bindings, values = new Map(slots.map((s,i) => [s.key,{
    key:s.key, label:s.label, kind:s.kind, blank:Object.hasOwn(blanks,s.key) && blanks[s.key], was:Object.hasOwn(was,s.key) ? was[s.key] : undefined,
    value:preview ? sampleValueForSlot(s) : (fields[s.key] ?? ''), badge:annotated ? badges[i]+' ' : '',
    fill:s.policy === 'user_only' ? 'FEF3C7' : 'E8F1FE'
  }]));
  for (const {label,value} of values.values()) checkLines(label,value);
  const files = readZip(cleanDocx), [stylesDoc,numberingDoc] = ['word/styles.xml','word/numbering.xml'].map(name => files.has(name) ? parseXml(files.get(name)) : null), formatter = createFormatter(stylesDoc,numberingDoc);
  // 一个页眉或页脚会显示的内容，字段按填写的来。空着的、只有页码的返回空串；填进去的编号只有数字，也是内容。
  const master = new Map(files), speaks = part => {
    if (!master.has(part)) return '';
    const doc = parseXml(master.get(part)), links = linksOf(master,part), found = [];
    let said = false;
    walk(doc,n => {
      if (n.name === 'w:p') found.push(logical(n).replace(/⟦GWT:(\w+)⟧/g,(_,key) => { const own = values.get(key)?.value.trim() || ''; said ||= !!own; return own; }));
      for (const key of Object.keys(n.attrs || {})) if (links.get(n.attrs[key])?.type === 'image') found.push(links.get(n.attrs[key]).path);
    });
    return said || found.some(text => text.replace(/[\s—–―\-\d/第页共]/g,'')) ? found.join('\n') : '';
  };
  for (const [part, data] of files) {
    if (!(preview ? styled(part) : story.test(part))) continue;
    const doc = parseXml(data);
    // 以前保存的模板里可能还带着。
    dropMarks(doc);
    if (part === 'word/document.xml') claimImprint(doc,bindings.imprint);
    if (preview) preparePreview(doc);
    let body = null;
    if (part === 'word/document.xml' && manifest.flow) {
      const markdown = preview ? (annotated ? '【正文示例】' : '')+sampleBodyMarkdown.split('\n')
        .filter(line => /^#*/.exec(line)[0].length <= manifest.maxHeadingLevel).join('\n') : bodyMarkdown;
      body = flowParagraphs(doc,prototypes,bodyLines(markdown,manifest.maxHeadingLevel),stylesDoc);
      if (preview) for (const p of body) {
        preparePreview(p);
        if (annotated) for (const run of all(p,'w:r')) shade(run,'E8F1FE');
      }
    }
    if (story.test(part)) fill(doc,values,body,annotated,formatter);
    // 文本框里填的比来样多占几行的，框长高几行，不然末尾的字被挡住。以前保存的模板没有记，不动。
    if (!annotated && bindings.boxes?.[part]) textBoxes(doc,formatter,p => p.keys).forEach((b,i) => { const more = b.tall-bindings.boxes[part][i]; if (more > 0) b.grow(more); });
    if (part === 'word/document.xml') {
      const width = areaWidths(doc), free = (n,parents) => n.filled && !parents.some(a => a.name === 'w:txbxContent') && (!parents.some(a => a.name === 'w:tc') || freed(parents));
      const closing = [];
      for (const p of all(doc,'w:p')) if (p.filled === 'closing' && p.alone && textOf(p).trim()) {
        // 填的和来样一样并排写在一行里的，还从来样的地方写起。
        const from = bindings.beside?.[p.keys[0]];
        if (from !== undefined && inColumns(textOf(p))) place(p,'left',from,0);
        else closing.push(p);
      }
      walk(doc,(n,parents) => { if (free(n,parents)) { if (placed && closing.includes(n) && n.keys.length === 1) return; if (n.filled === 'closing' && n.alone) keepCenter(n,formatter,width(n),n.grown); fitLine(n,formatter,width(n),n.filled === 'closing',n.grown+(n.gone || 0),n.line === undefined ? 0 : n.slack); } });
      if (placed) fitClosing(closing.filter(p => p.keys.length === 1),formatter,width);
      const blank = blankTest(stylesDoc), flow = new Set(body);
      const join = (p,name = 'w:keepNext') => setProp(p,el(name));
      const inImprint = key => { const slot = values.get(key); return copyName(slot) || /^(?:print_info|copies)$/.test(slot?.key); };
      const count = p => linesOf(p,formatter,width(p)).length, settled = settleImprint(doc,flow,join,count);
      if (!settled && !annotated) dropImprint(doc,inImprint,flow);
      if (!annotated && body) dropUnfilled(doc,blank,flow);
      if (body) {
        trimCover(doc,blank,flow,p => extraLines(p,formatter,width(p)));
        trimRuns(doc,blank,flow);
      }
      keepClosing(doc,blank,flow,join,count);
      if (!settled) keepImprint(doc,inImprint,flow,join);
      // 可选字段留空后，文末可能只剩空段落。
      // 空出来的最后一节，页眉页脚里有别处没有的文字、图片或填好的字段时留下。
      trimTail(doc,blank,section => {
        const rest = new Set([...shownParts(files,doc,section)].map(speaks));
        return [...shownParts(files,doc)].map(speaks).some(x => x && !rest.has(x));
      });
    }
    files.set(part, serializeXml(doc));
  }
  const docx = writeZip(files);
  auditPackage(docx);
  return { docx, audit:{ xmlValid:true, unresolvedAnchors:0, comments:0, revisions:0, visualPagination:'pending_preview' } };
}
export const previewDocument = (compiled,mode = 'annotated') => renderDocument(compiled,true,mode).docx;
