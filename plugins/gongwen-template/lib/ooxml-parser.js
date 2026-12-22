import { posix } from 'node:path';
import { check, humanOnly, validKey, sha256 } from './common.js';
import { readZip } from './zip.js';
import { parseXml, child, all, walk, textOf, el, txt } from './xml.js';

export const LEGACY_MESSAGE = '该文件为旧版 .doc/.wps 格式，暂不支持直接导入，请先用 Word 或 WPS 另存为 .docx 后重试。';
const ole2 = Buffer.from('d0cf11e0a1b11ae1', 'hex');
export const MAIN = 'word/document.xml';
export const TYPES = '[Content_Types].xml';
export const story = /^word\/(?:document|header\d*|footer\d*)\.xml$/;
export const supported = /^word\/(?:document|header\d*|footer\d*|styles|numbering|fontTable|theme\/theme\d+)\.xml$/;
export const relPath = part => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
export const token = key => '⟦GWT:' + key + '⟧';
const val = n => n?.attrs?.['w:val'];
const labels = { title: '公文标题', date: '成文日期', doc_no: '发文字号', signer: '落款机关', addressee: '主送机关', body: '正文',
  copy_no: '份号', secret_level: '密级和保密期限', urgency: '紧急程度',
  red_head: '发文机关标志', issuer_person: '签发人', note: '附注', cc: '抄送机关', print_info: '印发机关及日期' };
const aliases = new Map(Object.entries(labels).flatMap(([key, label]) => [[key, key], [label, key]]));
for (const [a, b] of Object.entries({ 标题:'title', 文号:'doc_no', 署名:'signer', 落款:'signer', 落款单位:'signer',
  密级:'secret_level', 密级与保密期限:'secret_level', 保密期限:'secret_level', 缓急:'urgency', 缓急程度:'urgency',
  发文机关:'signer', 发文单位:'signer', 日期:'date', 成文时间:'date', 签发:'issuer_person', 签署人:'issuer_person',
  主送:'addressee', 正文区:'body', BODY_FLOW:'body' })) aliases.set(a, b);
const optionalHead = {
  copy_no:/^(?:\d{6}|[X×_]{6})$/,
  secret_level:/^(?:秘密|机密|绝密)\s*[★☆*]\s*(?:\d+[年月日]|长期|[X×_]+[年月]?)$/,
  urgency:/^(?:特急|加急|特提|平急)$/
};
const optionalHeadKey = text => Object.keys(optionalHead).find(key=>optionalHead[key].test(text));
function slot(label, start, end, kind = 'single') {
  label = label.normalize('NFKC').trim().replace(/[:：]+$/, '').trim();
  check(label.length > 0 && label.length <= 64, 'BAD_SLOT', '请检查字段名称，长度应在 1 至 64 字之间。');
  const key = aliases.get(label.replace(/\s+/g,'')) || (validKey(label) ? label : 'field_' + sha256(label).slice(0, 12));
  return { key, label: labels[key] || label, start, end, kind, required: !Object.hasOwn(optionalHead,key),
    policy: humanOnly(key, label) ? 'user_only' : 'model' };
}
export function fieldBlock(block, label) {
  return { ...block, disposition: 'FIELD', slots: [slot(label, 0, block.text.length, block.cell ? 'cell' : 'single')] };
}
export function runs(p) {
  const nodes = [];
  walk(p, (n, parents) => {
    if (n !== p && n.name === 'w:p') return false;
    if (n.name === 'w:t') {
      // 独立文本框段落分别处理。同段内互斥的文字不能共用一组偏移。
      check(!parents.some(a => a.name === 'mc:AlternateContent'), 'UNSUPPORTED',
        '暂不支持同一段落内的文字兼容分支，请在 Word 中转为普通文字。');
      nodes.push(n);
    }
  });
  return nodes;
}
export const logical = p => runs(p).map(textOf).join('');

// 先剥离不可复用容器，再确定文本偏移。保留页码域，拒绝带外部数据的域。
const drop = /^(?:w:(?:del|delText|delInstrText|moveFrom|move(?:From|To)Range\w+|comment\w+|annotationRef|footnoteReference|endnoteReference|object|control|altChunk|customXml\w*Range\w+|proofErr|rsids?|docVars|sdtPr|sdtEndPr|subDoc|attachedTemplate|people|embed\w*|.*PrChange|numberingChange|cellIns|cellDel|cellMerge|tblGridChange)|o:OLEObject|v:signatureline|w14:conflictDel)$/;
export const unsafeMarkup = name => drop.test(name) || ['w:ins','w:moveTo','w:vanish','w:webHidden','w:dataBinding','w:sdt'].includes(name);
const namedFields = new Set([
  'TOC','PAGEREF','DATE','TIME','CREATEDATE','SAVEDATE','HYPERLINK','REF','SEQ','MERGEFIELD','DOCPROPERTY',
  'DOCVARIABLE','INCLUDETEXT','INCLUDEPICTURE','AUTHOR','FILENAME','TITLE','IF','STYLEREF','QUOTE','ASK','FILLIN','SET'
]);
function unsupportedFieldMessage(instr) {
  const key = /^\s*([A-Z]{2,20})(?=\s|$|\\)/i.exec(instr || '')?.[1].toUpperCase();
  if (!namedFields.has(key)) return '仅支持页码域，请在 Word 中将其他域转成普通文字。';
  const type = ['TOC','PAGEREF'].includes(key) ? '目录域（TOC/PAGEREF）' :
    ['DATE','TIME','CREATEDATE','SAVEDATE'].includes(key) ? '自动日期域（DATE）' : '不受支持的域（'+key+'）';
  return '检测到'+type+'，目前仅支持页码域，请在 Word 中将其他域转成普通文字后重试。';
}
function sanitize(doc, warnings, isStory, hiddenStyles) {
  const fields = [];
  function validateField(instr) {
    check(/^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?:\s+\\\*\s+(?:MERGEFORMAT|Arabic))*\s*$/i.test(instr),
      'UNSUPPORTED_FIELD', unsupportedFieldMessage(instr));
  }
  const hidden = n => ['w:vanish','w:webHidden','w:specVanish'].includes(n.name) && !['0','false','off'].includes(val(n));
  function visit(parent, control, hiddenParagraph = false) {
    if (parent.name === 'w:p') {
      const props = child(parent,'w:pPr');
      hiddenParagraph = hiddenStyles.has(val(child(props,'w:pStyle')));
    }
    parent.children = parent.children.flatMap(n => {
      if (n.name === '#comment' || n.name === '#pi') return [];
      if (n.name === '#text') {
        if (['w:t','w:instrText'].includes(parent.name)) return isStory ? [n] : [];
        return [];
      }
      if (drop.test(n.name) || ['w:vanish','w:webHidden','w:specVanish','w:tblDescription','w:tblCaption'].includes(n.name)) return [];
      if (n.name === 'w:r') {
        const props = child(n,'w:rPr');
        if (hiddenParagraph || props?.children.some(hidden) || hiddenStyles.has(val(child(props,'w:rStyle')))) return [];
      }
      if (['v:textpath','w:background','a:extLst','w:docPartObj','w:smartTagPr','w:customXmlPr'].includes(n.name)) return [];
      if (n.name === 'w:fldChar') {
        n.children = [];
        const type = n.attrs['w:fldCharType'];
        if (type === 'begin') fields.push({parts:[]});
        else if (type === 'separate' || type === 'end') {
          const field = fields.at(-1);
          if (field?.parts) {
            validateField(field.parts.join(''));
            field.parts = null;
          }
          if (type === 'end') fields.pop();
        }
      }
      if (n.name === 'w:bookmarkStart') n.attrs['w:name'] = 'GwtMark' + String(n.attrs['w:id'] || '0').replace(/\D/g,'');
      if (n.name === 'w:dataBinding') return [];
      if (n.name === 'w:sdt') {
        const props = child(n, 'w:sdtPr'), content = child(n, 'w:sdtContent');
        const label = val(child(props, 'w:tag')) || val(child(props, 'w:alias'));
        if (!content) return [];
        if (label && !all(content, 'w:t').length) {
          (child(content, 'w:p') || content).children.push(el('w:r', {}, [el('w:t', {}, [txt('')])]));
        }
        visit(content, label ? { label, parent:control } : control, hiddenParagraph);
        return content.children;
      }
      if (control && n.name === 'w:t') n.control = control;
      if (n.name === 'w:fldSimple') validateField(n.attrs['w:instr']);
      if (n.name === 'w:instrText') {
        // Word 可在指令中间换 run，拼接时不能自行插入空格。
        const parts = fields.at(-1)?.parts;
        if (parts) parts.push(textOf(n));
        else validateField(textOf(n));
      }
      for (const key of Object.keys(n.attrs)) {
        if (/^(?:w:rsid\w*|w:author|w:date|w:initials|w:tblDescription|w:tblCaption|alt|w:tooltip|w:anchor|w:history|w:docLocation)$/.test(key)
          || /(?:^|:)(?:descr|title)$/.test(key)) delete n.attrs[key];
        if (['pic:cNvPr','wp:docPr'].includes(n.name) && key === 'name') n.attrs[key] = 'Picture';
      }
      visit(n, control, hiddenParagraph);
      if (['w:ins','w:moveTo','w:hyperlink','w:customXml','w:smartTag','w14:conflictIns'].includes(n.name)) return n.children;
      return [n];
    });
  }
  if (all(doc, 'w:dataBinding').length) warnings.add('已移除数据绑定，请核对内容控件。');
  if (all(doc, 'w:object').length || all(doc,'w:altChunk').length) warnings.add('已移除不支持的嵌入对象。');
  visit(doc, null);
  for (const field of fields) if (field.parts) validateField(field.parts.join(''));
  check(!fields.length,'UNSUPPORTED_FIELD',unsupportedFieldMessage(''));
}
function explicit(p, text, cell, warnings) {
  const type = cell ? 'cell' : 'single';
  const result = [...text.matchAll(/\{\{\s*([^{}\r\n]{1,64}?)\s*\}\}/g)].map(m => slot(m[1], m.index, m.index + m[0].length, type));
  const controls = new Map();
  let offset = 0;
  for (const n of runs(p)) {
    const next = offset + textOf(n).length;
    for (let control = n.control; control; control = control.parent) {
      if (!controls.has(control)) controls.set(control, slot(control.label, offset, next, type));
      controls.get(control).end = next;
    }
    offset = next;
  }
  for (const s of controls.values()) {
    const overlaps = result.filter(t => t.start < s.end && t.end > s.start);
    if (!overlaps.length) result.push(s);
    for (const t of overlaps) {
      if (s.policy === 'user_only' || t.policy === 'user_only') {
        t.policy = 'user_only';
        t.policyLocked = true;
      }
      if (t.key !== s.key || t.label !== s.label) {
        warnings.add('内容控件「'+s.label+'」与字段「'+t.label+'」名称不一致，请人工核对字段含义。');
      }
    }
  }
  return result.sort((a,b) => a.start - b.start);
}
function heading(text, props, inherited, level) {
  if (/^[一二三四五六七八九十百]+、/.test(text)) return 'h1';
  if (/^[（(][一二三四五六七八九十百]+[）)]/.test(text)) return 'h2';
  if (/^\d+[.．、]/.test(text)) return 'h3';
  level = val(child(props,'w:outlineLvl')) ?? val(child(inherited,'w:outlineLvl')) ?? level;
  if (/^[012]$/.test(level)) return 'h' + (Number(level) + 1);
  const style = /(?:heading|标题)\s*([123])/i.exec(val(child(props,'w:pStyle')));
  return style ? 'h' + style[1] : 'body';
}
function paragraphFormat(b, styles) {
  const props = child(b.node, 'w:pPr');
  const style = styles.get(val(child(props, 'w:pStyle')));
  const inherited = child(style,'w:pPr');
  const num = child(props,'w:numPr'), base = child(inherited,'w:numPr');
  // 段落的 0 显式取消样式编号，残留的 ilvl 也不表示标题。
  const id = val(child(num,'w:numId')) ?? val(child(base,'w:numId'));
  const auto = /^0*[1-9]\d*$/.test(id);
  const level = auto ? val(child(num,'w:ilvl')) ?? val(child(base,'w:ilvl')) : null;
  b.numbering = auto ? 'auto' : 'manual';
  if (!b.cell) b.role = heading(b.text.trim(), props, inherited, level);

  const run = child(b.node.children.find(n => n.name === 'w:r' && child(n,'w:t')), 'w:rPr');
  const font = key => val(child(run,key)) ?? val(child(child(props,'w:rPr'),key)) ?? val(child(child(style,'w:rPr'),key));
  const align = val(child(props,'w:jc')) || val(child(inherited,'w:jc'));
  const color = font('w:color') || '', size = Number(font('w:sz'));
  const rgb = /^([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color)?.slice(1).map(v => parseInt(v,16));
  const red = /^(?:red|darkRed)$/i.test(color) || (rgb && rgb[0] >= 128 && rgb[0] >= 2 * Math.max(rgb[1],rgb[2]));
  return { align, red, size, titleLine:align === 'center' && size >= 40 && !red };
}
const placeholder = /X{3,}|×{3,}|_{3,}/;
const datePattern = /^(?:[\d〇○零一二三四五六七八九]{4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}日|(?:20\d{2}|20[X×_]{2}|[X×_]{4})年[\dX×_]{1,2}月[\dX×_]{1,2}日)$/;
const headPattern = /^\s*((?:[^\s〔【][^〔【\r\n]{0,40})?[〔【]\s*(?:20\d{2}|20[X×_]{2}|[X×_]{4})\s*[〕】][\dX×_]+号)(?:\s*签发人[:：]\s*(\S.*?))?\s*$/d;
function bind(b, role, required = true, range) {
  Object.assign(b, fieldBlock(b,role), {role});
  b.slots[0].required = required;
  if (range) [b.slots[0].start,b.slots[0].end] = range;
}
function bindPair(b, first, second, ranges, required) {
  b.role = first;
  b.disposition = 'FIELD';
  b.slots = [first,second].map((key,i) => ({
    ...slot(key,...ranges[i],b.cell ? 'cell' : 'single'), required
  }));
}
function pageNumber(b) {
  if (b.slots.length) return false;
  // sanitize 已限定域类型。只忽略完整页码域的结果，独立文本框另行判定。
  let found = false, depth = 0, outside = '';
  walk(b.node,n => {
    if (n !== b.node && n.name === 'w:p') return false;
    if (n.name === 'w:fldSimple') { found = true; return false; }
    if (n.name === 'w:instrText') found = true;
    if (n.name === 'w:fldChar') {
      const type = n.attrs['w:fldCharType'];
      if (type === 'begin') depth++;
      if (type === 'end' && depth) depth--;
    }
    if (!depth && n.name === 'w:t') outside += textOf(n);
  });
  if (found) return !depth && /^[—\-–－\s第页共/\d·.]*$/.test(outside);
  return /^[—\-–－\s]*\d+[—\-–－\s]*$/.test(b.text) || /^第?\d+页(?:共\d+页)?$/.test(b.text.replace(/\s+/g,''));
}
function inferType(title, lines, redHead) {
  const type = text => /(请示|报告|批复|通知|函|纪要)$/.exec(text.replace(/\s/g,''))?.[1];
  const fromTitle = type(title);
  if (fromTitle) return fromTitle;
  for (const b of lines.slice().reverse()) {
    const t = b.text.replace(/\s/g,'');
    if (/^(?:妥否|以上请示).*请批(?:示|复)/.test(t)) return '请示';
    const closing = /^(?:特此|专此|此)(请示|报告|批复|通知|函)[。！]?$/.exec(t);
    if (closing) return closing[1];
  }
  return type(redHead) || (redHead ? '红头文件' : '公文');
}
function classifyMasthead(b,{align,red,size,titleLine},opening) {
  const t = b.box ? b.text.replace(/\s/g,'') : b.text.trim();
  if (b.box && (!(red && (size >= 36 || align === 'center' || align === 'distribute')) ||
      /[，,。；;！？!?:：]|^(?:请|各|根据|关于|为|经)/.test(t))) return false;
  const masthead = red && size >= 56 && (align === 'center' || align === 'distribute');
  const short = opening && t.length <= (b.box ? 30 : 40) && !titleLine &&
    (/文件$/.test(t) || (red && /(?:政府|办公室|委员会|学院|大学|公司|中心|厅|局|院|办|署|部)$/.test(t)));
  if (!masthead && !short) return false;
  if (placeholder.test(t) || (b.box && /[X×_]/.test(t))) bind(b,'red_head');
  else Object.assign(b,{disposition:'KEEP',role:'red_head'});
  return true;
}
function classify(blocks, styles) {
  const main = blocks.filter(b => b.part === MAIN && !b.box);
  const content = blocks.filter(b => b.part === MAIN && b.text.trim());
  const lines = content.filter(b => !b.cell && !b.box);
  const formats = new Map();
  const hasPlaceholders = main.some(b => placeholder.test(b.text));
  let afterCc = false;
  for (const b of blocks) {
    const t = b.text.trim();
    if (b.part !== MAIN) {
      if (b.readOnly || b.role === 'label') continue;
      const optional = b.disposition === 'REVIEW' && b.part.startsWith('word/header') && optionalHeadKey(t);
      if (optional) bind(b,optional,false);
      else if (!b.slots.length && pageNumber(b)) Object.assign(b,{disposition:'KEEP',role:'page'});
      continue;
    }
    if (!t || b.readOnly || b.role === 'label') continue;
    const format = paragraphFormat(b,styles);
    formats.set(b,format);
    if (b.box || b.slots.length || b.disposition === 'FLOW') continue;
    const issuer = /^\s*签发人[:：]\s*(\S.*?)\s*$/d.exec(b.text);
    if (issuer && b.disposition === 'REVIEW') bind(b,'issuer_person',true,issuer.indices[1]);
    else if (/^[（(]\s*联系人[:：]/.test(t)) bind(b,'note',false);
    else if (/^(?:抄送|送)[:：]/.test(t)) {
      bind(b,'cc',false);
      afterCc = true;
      continue;
    } else if (afterCc && /^[X×_、，,。\s]+$/.test(t)) {
      b.disposition = 'REMOVE';
      continue;
    } else if (/印发$/.test(t)) {
      // 旧范文表格里仅有机关名的印记仍按原规则清除。
      if (!b.cell || afterCc || hasPlaceholders || /日\s*印发$/.test(t)) bind(b,'print_info',false);
    } else if (/^[（(]共印[\dX×_]+份[）)]$/.test(t)) b.disposition = 'REMOVE';
    afterCc = false;
  }

  const {title,start} = classifyTitle(content,formats);
  classifySignature(lines,formats);
  if (start) {
    classifyBody(main,formats,start);
    classifyAttachmentSamples(main);
  }
  return inferType(title,lines,content.findLast(b=>b.role==='red_head')?.text || '');
}
function classifySignature(lines,formats) {
  const date = lines.findLastIndex(b => datePattern.test(b.text.replace(/\s/g,'')));
  if (date >= 0) {
    const b = lines[date], prev = lines[date-1];
    const indent = line => /^[\s\u3000]{6,}/.exec(line?.text)?.[0].length || 0;
    const right = formats.get(prev)?.align === 'right' || indent(prev) > 0;
    const optional = right || /[X×_]/.test(b.text);
    if (b.disposition === 'REVIEW') bind(b,'date',!optional,[indent(b),b.text.length]);
    if (prev?.disposition === 'REVIEW' && (right || (prev.role === 'body' && prev.text.trim().length <= 40 &&
        !/[。；！？：:]$/.test(prev.text.trim()) && !optional))) bind(prev,'signer',!optional,[indent(prev),prev.text.length]);
  }
}
const formTitle = /(?:发文稿纸|发文审批单|审批单|签发单|请示报告卡片|审批表|登记表|处理单|呈批表|会签单)$/;
function classifyTitle(lines,formats) {
  let inHead = true, opening = 0;
  for (const [i,b] of lines.entries()) {
    const t = b.text.trim(), format = formats.get(b);
    if (b.disposition === 'FLOW') break;
    if (b.slots.some(s => s.key === 'title')) {
      if (!b.cell && !b.box) return {title:t,start:b};
      inHead = false;
    }
    if (b.disposition !== 'REVIEW') continue;
    // 有的稿纸把固定表头放在表格之后，标题值格不能遮住它。
    if (!b.box && (format.align === 'center' || (b.cell && format.align === 'distribute')) &&
        formTitle.test(t.replace(/\s/g,'')) && !/[X×_]/.test(t)) {
      Object.assign(b,{disposition:'KEEP',role:'red_head'});
      continue;
    }
    if (!inHead || ((b.cell || b.box) && i >= 12)) continue;
    if (b.box) {
      classifyMasthead(b,format,true);
      continue;
    }
    const optional = optionalHeadKey(t);
    if (optional) { bind(b,optional,false); continue; }
    const number = headPattern.exec(b.text);
    if (number) {
      if (number[2]) bindPair(b,'doc_no','issuer_person',number.indices.slice(1),true);
      else bind(b,'doc_no');
      continue;
    }
    if (classifyMasthead(b,format,!b.cell && ++opening <= 3)) continue;
    if (b.cell) continue;
    if (datePattern.test(t.replace(/\s/g,''))) continue;
    // 纪要的刊头下常有同排的机关和日期，保留两者之间的排版空白。
    const masthead = /^\s*(\S+)\s+(\S+)\s*$/d.exec(b.text);
    if (format.align === 'center' && masthead && datePattern.test(masthead[2])) {
      bindPair(b,'signer','date',masthead.indices.slice(1),false);
      continue;
    }
    if (format.align !== 'center' && !/(?:通知|报告|请示|批复|通报|决定|意见|公告|函|纪要)$/.test(t)) continue;
    bind(b,'title');
    const next = lines[i+1];
    if (format.titleLine && next?.disposition === 'REVIEW' && !next.cell && !next.box && formats.get(next).titleLine) {
      Object.assign(next,{disposition:'REMOVE',role:'title_continuation'});
      return {title:t+next.text.trim(),start:next};
    }
    return {title:t,start:b};
  }
  return {title:''};
}
export function flowSpacer(b) {
  return !b.text.trim() && !b.slots.length && b.role === 'body' && b.disposition === 'KEEP' &&
    !['w:drawing','w:pict','w:br','w:txbxContent'].some(key => all(b.node,key).length);
}
function classifyBody(main,formats,start) {
  const region = [];
  for (const b of main.slice(main.indexOf(start)+1)) {
    if (b.cell || b.readOnly || (b.disposition !== 'REVIEW' && !flowSpacer(b))) break;
    region.push(b);
  }
  const next = region.find(b => b.disposition === 'REVIEW');
  if (next && formats.get(next).align !== 'center' &&
      /^.{1,60}[:：]$/.test(next.text.trim()) && !/如下[:：]$/.test(next.text.trim())) {
    bind(next,'addressee');
  }
  if (main.some(b => b.disposition === 'FLOW')) return;
  const candidate = b => b.disposition === 'REVIEW';
  const first = region.findIndex(candidate);
  if (first < 0) return;
  for (const b of region.slice(first,region.findLastIndex(candidate)+1)) b.disposition = 'FLOW';
}
// 识别落款后的编号附件样例。正文须有占位附件说明，整组只有编号、占位符和排版提示才可清除。
function classifyAttachmentSamples(main) {
  const date = main.findLastIndex(b=>b.role==='date' && /[X×_]/.test(b.text));
  if (date < 1 || !main.some(b=>b.disposition==='FLOW' && /^\s*附件[:：]/.test(b.text) && placeholder.test(b.text))) return;
  const examples = [];
  let lines = 0;
  for (const b of main.slice(date+1)) {
    if (['cc','print_info','banji'].includes(b.role)) break;
    if (!examples.length && b.role === 'note') continue;
    if (b.cell || b.slots.length) return;
    if (flowSpacer(b)) continue;
    if (b.disposition !== 'REVIEW' || ['w:txbxContent','w:pict','w:drawing','w:sectPr'].some(k=>all(b.node,k).length)) return;
    const t = b.text.replace(/\s/g,'');
    if (/^附件\d+$/.test(t)) {
      if (examples.length && lines < 2) return;
      lines = 0;
    } else {
      const sample = t.replace(/^(?:关于|[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|\d+[.．])/,'')
        .replace(/[一二三]级标题|[23]号小标宋|(?:黑体|楷体|仿宋)3号/g,'');
      if (!examples.length || !placeholder.test(sample) || !/^[X×_()（） 。]+$/.test(sample)) return;
      lines++;
    }
    examples.push(b);
  }
  if (lines >= 2) for (const b of examples) b.disposition = 'REMOVE';
}
const formFields = new Set([
  '姓名','部门','单位','申请人','事项','事由','标题','电话','联系方式','日期','金额','地址','编号','备注','内容','项目名称',
  '申请日期','填表人','职务','性别','年龄','工作单位','申请事由','申请内容','联系电话','文号','发文字号','时间','地点',
  '主送','主送机关','抄送','抄送机关','附件','文件名称','文件标题','文件编号','拟稿部门','拟稿单位','拟稿人','拟稿部门拟稿人',
  '填报部门','填报单位','填报人','填报时间','编印时间','印发时间','校对','份数','印数','用印部门','用印时间','用印内容',
  '处理情况','报告内容','请示事项','份号','密级','密级和保密期限','密级与保密期限','保密期限','缓急','缓急程度','紧急程度'
]);
const approvalLabels = new Set([
  '审核意见','领导签字','审批意见','签章','签名','签发','会签','核稿','复核','领导批示','批示意见','院长意见','书记意见',
  '校领导意见','负责人意见','分管领导意见','主要领导意见','会签意见','核稿意见','部门意见','签字','负责人',
  '负责人审查意见','分管院领导意见','分管院领导审签意见','主要领导意见及签字','分管领导意见及签字',
  '经办人签字','负责人签字','拟稿人（签字）','校对签字','收文签字'
]);
function isApprovalLabel(name) {
  // 只允许已知栏目和机构前缀，不能把「某人签字」当成应保留的栏目名。
  return approvalLabels.has(name) || approvalLabels.has(name.replace(/^(?:办公室|党政办|党委|学院|拟稿部门|拟稿单位|移交部门|接收部门|部门(?:（系部）)?)/,''));
}
function clearApproval(b) {
  Object.assign(b,{disposition:'REMOVE',readOnly:true,role:'protected',slots:[]});
}
function formLabel(group) {
  if (!group.length || group.length > 2 || group.some(b=>b.slots.length || b.box)) return '';
  const name = group.map(b=>b.text).join('').replace(/\s/g,'').replace(/[：:]$/,'');
  return name.length <= (group.length === 2 ? 12 : 16) && !/[：:]/.test(name) ? name : '';
}
function approvalLines(group) {
  const [first,second] = group;
  if (!first || first.box) return 0;
  const prefix = first.text.split(/[：:]/,1)[0];
  const name = prefix.replace(/\s/g,'');
  if (second && !second.box && !first.slots.length && prefix === first.text) {
    const tail = second.text.split(/[：:]/,1)[0];
    const combined = name + tail.replace(/\s/g,'');
    if (name && tail.trim() && combined.length <= 16 && isApprovalLabel(combined) &&
        !second.slots.some(s=>s.start<tail.length)) return 2;
  }
  if (name.length <= 16 && isApprovalLabel(name) && !first.slots.some(s=>s.start<prefix.length)) return 1;
  return 0;
}
function protectApproval(group, count, merged) {
  for (const [i,b] of group.entries()) {
    if (i >= count) {
      clearApproval(b);
      continue;
    }
    Object.assign(b,{disposition:'KEEP',role:'label',slots:[]});
    if (merged) b.readOnly = true;
    // 同段签批只保留冒号及其之前的文字，沿用原有各 run 的格式。
    const end = b.text.search(/[：:]/) + 1;
    if (end) {
      // 即使冒号已经是最后一个字符，也要去除后面的勾选符号和图形签名。
      let remaining = end;
      b.node.children = b.node.children.filter(run=>{
        if (run.name === 'w:pPr') return true;
        if (!remaining || run.name !== 'w:r') return false;
        run.children = run.children.filter(node=>{
          if (node.name === 'w:rPr') return true;
          if (!remaining || node.name !== 'w:t') return false;
          const prefix = textOf(node).slice(0,remaining);
          node.children = [txt(prefix)];
          remaining -= prefix.length;
          return true;
        });
        return !!child(run,'w:t');
      });
      b.text = b.text.slice(0,end);
    }
  }
}
// 并排的独立栏目只在纯标签以冒号结尾时绑定，不能把右边的另一个栏目当作值覆盖。
function bindStandaloneCell(group,name) {
  if (!formFields.has(name)) return;
  const last = group.at(-1);
  if (group.length === 2 && !last.text.trim() && /[:：]\s*$/.test(group[0].text)) {
    Object.assign(group[0],{disposition:'KEEP',role:'label'});
    Object.assign(last,fieldBlock(last,name),{role:'cell'});
  } else if (/[:：]\s*$/.test(last.text)) {
    if (group.length === 2) Object.assign(group[0],{disposition:'KEEP',role:'label'});
    // 在标签原有 run 的末尾留一个空文本节点，供编译器定位零长度槽位。
    const run = last.node.children.findLast(n=>n.name==='w:r' && child(n,'w:t'));
    if (run) run.children.push(el('w:t'));
    else last.node.children.push(el('w:r',{},[el('w:t')]));
    const end = last.text.length;
    Object.assign(last,{disposition:'FIELD',role:'cell',slots:[slot(name,end,end,'cell')]});
  }
}
function formRows(doc, byNode) {
  for (const row of all(doc, 'w:tr')) {
    const cells = row.children.filter(n => n.name === 'w:tc');
    const groups = cells.map(c => all(c, 'w:p').map(p => byNode.get(p)).filter(Boolean));
    const names = groups.map(formLabel);
    const approvals = groups.map((group,i)=>{
      // 原有双列签批词还允许部门前缀或「确认」等后缀，只对标签列沿用宽匹配。
      if (i%2 === 0 && groups[i+1] && group.length === 1 && /审核意见|领导签字|审批意见|签章|签名/.test(names[i])) return 1;
      return approvalLines(group);
    });
    const rowText = groups.flat().map(b=>b.text).join('').replace(/\s/g,'');
    const paired = names.some((name,i)=>i%2 === 0 && groups[i+1] && formFields.has(name));
    const banji = !approvals.some(Boolean) &&
      (/^(?:抄送|分送|送)[:：]/.test(rowText) || (!paired && /印发|印制/.test(rowText)));
    if (banji) {
      for (const b of groups.flat()) {
        b.role = 'banji';
        if (!b.slots.length) b.disposition = 'REMOVE';
      }
      continue;
    }
    for (let i = 0; i < groups.length; i += 2) {
      const t = names[i], group = groups[i], values = groups[i+1];
      const adjacent = approvals[i+1] && (!approvals[i] || /[：:]/.test(group[0].text) || group.length > 1) &&
        (/[：:]/.test(values[0].text) || values.length > 1);
      if (approvals[i]) {
        // 并排的「签发：」「会签：」各自带有意见区。
        protectApproval(group,approvals[i],!values || adjacent || group.length > approvals[i]);
        if (adjacent) protectApproval(values,approvals[i+1],true);
        else values?.forEach(clearApproval);
        continue;
      }
      if (!values && /^(?:审核意见|领导签字|审批意见|签章|签名)/.test(group[0]?.text.replace(/\s/g,''))) {
        group.forEach(clearApproval);
        continue;
      }
      if (!values?.length || adjacent || /^[^：:]{1,16}[：:]\s*$/.test(values[0].text)) {
        bindStandaloneCell(group,t);
        if (adjacent) protectApproval(values,approvals[i+1],true);
        else if (values) bindStandaloneCell(values,names[i+1]);
        continue;
      }
      if (!t || (!formFields.has(t) && (group.length > 1 || !values[0].slots.length))) continue;
      for (const label of group) Object.assign(label, { disposition: 'KEEP', role: 'label' });
      if (!values[0].slots.length) Object.assign(values[0],fieldBlock(values[0],t),{role:'cell'});
      // 表单标签与值格的显式字段名冲突时，沿用更严格的填写权限。
      const key = aliases.get(t);
      if (humanOnly(key,t)) for (const b of values) for (const s of b.slots) {
        if (s.key !== key) {
          s.policy = 'user_only';
          s.policyLocked = true;
          if (Object.hasOwn(optionalHead,key)) s.required = false;
        }
      }
    }
  }
}
export function fingerprints(text) {
  const clean = text.replace(/\s/g,'');
  return [...clean.matchAll(/(?:〔|【)20\d\d(?:〕|】)\d*号?|(?:19|20)\d\d[年./-]\d{1,2}[月./-]\d{1,2}日?|1[3-9]\d{9}|0\d{2,3}-?\d{7,8}|(?:￥|¥)?\d[\d,.]*(?:万元|亿元|元)/g)].map(m => m[0]);
}
export function parseDocx(bytes) {
  check(!ole2.every((byte, i) => bytes[i] === byte), 'BAD_FILE', LEGACY_MESSAGE);
  const files = readZip(bytes), docs = new Map(), rels = new Map(), warnings = new Set();
  check(files.has(MAIN) && files.has(TYPES), 'INVALID_DOCX', '请使用未加密的标准 .docx 文件。');
  parseXml(files.get(TYPES));
  const images = [], blocks = [], byNode = new Map(), originalTexts = [];
  const hiddenStyles = new Set(), thumbnails = new Map();
  if (files.has('word/styles.xml')) {
    const styles = all(parseXml(files.get('word/styles.xml')),'w:style');
    const byId = new Map(styles.map(n=>[n.attrs['w:styleId'],n]));
    for (const style of styles) {
      let current = style;
      const seen = new Set();
      while (current && !seen.has(current)) {
        seen.add(current);
        check(seen.size < 128,'BAD_STYLE','样式继承层级过深。');
        const props = child(current,'w:rPr');
        if (props?.children.some(c => ['w:vanish','w:webHidden','w:specVanish'].includes(c.name) && !['0','false','off'].includes(val(c)))) {
          hiddenStyles.add(style.attrs['w:styleId']);
          break;
        }
        current = byId.get(val(child(current,'w:basedOn')));
      }
    }
  }
  for (const [part, data] of files) {
    check(!/(?:^_xmlsignatures\/|EncryptedPackage|EncryptionInfo|vbaProject|signature\.xml)/i.test(part), 'UNSUPPORTED', '不支持数字签名、加密或宏文档。');
    if (/^word\/(?:embeddings|activeX|charts|diagrams|footnotes|endnotes)/i.test(part)) warnings.add('将剥离嵌入对象、图表、脚注与尾注，请核对预览。');
    if (!supported.test(part)) continue;
    const doc = parseXml(data);
    sanitize(doc, warnings, story.test(part), hiddenStyles);
    if (story.test(part)) {
      const root = part === MAIN ? 'w:document' : part.includes('header') ? 'w:hdr' : 'w:ftr';
      check(child(doc,root), 'UNSUPPORTED','仅支持常规 WordprocessingML 文档、页眉和页脚。');
    }
    docs.set(part, doc);
    const links = new Map(), raw = files.get(relPath(part));
    if (raw) for (const n of all(parseXml(raw),'Relationship')) {
      const { Id, Type, Target, TargetMode } = n.attrs;
      if (TargetMode === 'External' || !Target || /[\\:#?]/.test(Target)) continue;
      const path = posix.normalize(Target.startsWith('/') ? Target.slice(1) : posix.join(posix.dirname(part),Target));
      check(!links.has(Id));
      if (files.has(path)) links.set(Id, { path, type: Type?.split('/').at(-1) });
    }
    rels.set(part, links);
    if (!story.test(part)) continue;
    const placement = part === MAIN ? 'body' : part.includes('header') ? 'header' : 'footer';
    walk(doc, (n, parents) => {
      if (n.name === 'w:tbl') check(!parents.some(a => a.name === 'w:tbl'), 'NESTED_TABLE', '请将嵌套表格改为简单表格。');
      if (n.name === 'w:p') {
        const cell = parents.some(a => a.name === 'w:tc'), box = parents.some(a => a.name === 'w:txbxContent');
        const text = logical(n), slots = explicit(n, text, cell, warnings);
        const flow = slots.length === 1 && slots[0].key === 'body' && slots[0].policy === 'model' && !cell && part === MAIN && !box &&
          !text.slice(0,slots[0].start).trim() && !text.slice(slots[0].end).trim();
        const divider = all(n,'w:pBdr').length || all(n,'v:line').length;
        const disposition = flow ? 'FLOW' : slots.length ? 'FIELD' : text.trim() ? 'REVIEW' : 'KEEP';
        const block = { id:'b' + (blocks.length+1), part, cell, box, text, node:n, slots: flow ? [] : slots,
          disposition, role: divider ? 'divider' : 'body', numbering:'manual' };
        if (box && text.trim() && parents.some(a => a.name === 'mc:AlternateContent') && !pageNumber(block)) {
          warnings.add('检测到文本框含兼容排版分支，请预览确认文字无重复显示。');
        }
        blocks.push(block);
        originalTexts.push(text);
        byNode.set(n, block);
      }
      for (const attr of ['r:embed','r:id','o:relid']) {
        const rid = n.attrs?.[attr], link = links.get(rid);
        if (!rid || link?.type !== 'image') continue;
        const buffer = files.get(link.path);
        const ext = posix.extname(link.path).slice(1).toLowerCase();
        check(images.length < 500, 'LIMIT','图片数量过多，请精简来样。');
        const mime = /^word\/media\/[^/]+$/.test(link.path) && ({ png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',bmp:'image/bmp' })[ext];
        const image = { id:'img'+(images.length+1), part, placement, rid, path:link.path, size:buffer.length,
          format:ext, keep:false, supported:!!mime, blockId:byNode.get(parents.findLast(p => p.name === 'w:p'))?.id || null };
        if (mime && buffer.length <= 5*1024*1024) {
          if (!thumbnails.has(link.path)) {
            image.thumbnail = 'data:' + mime + ';base64,' + buffer.toString('base64');
            thumbnails.set(link.path,image.id);
          } else image.thumbnailId = thumbnails.get(link.path);
        } else {
          image.supported = false;
          warnings.add('有图片无法预览，默认剥离。');
        }
        n.imageId = image.id;
        images.push(image);
      }
    });
    formRows(doc, byNode);
  }
  check(all(docs.get(MAIN), 'w:body').length === 1 && blocks.length && blocks.length <= 10000, 'INVALID_DOCX', '不支持此文档结构或段落数量。');
  const styles = new Map(all(docs.get('word/styles.xml'),'w:style').map(n => [n.attrs['w:styleId'], n]));
  const docType = classify(blocks, styles);
  const historical = new Set();
  // 保留同段签批清理前的历史指纹。
  for (const [i,b] of blocks.entries()) {
    const text = originalTexts[i];
    for (const item of fingerprints(text)) historical.add(item);
    const normalized = text.replace(/\s/g,'');
    if (datePattern.test(normalized) || headPattern.test(normalized)) historical.add(normalized);
    if (b.role !== 'red_head') {
      let offset = 0;
      for (const span of [...b.slots, {start:text.length,end:text.length}]) {
        const fixed = text.slice(offset,span.start).replace(/\s/g,'');
        for (const sentence of fixed.split(/[。！？；]/)) if (sentence.length >= 12) historical.add(sentence);
        offset = span.end;
      }
    }
  }
  return { files, docs, rels, images, blocks, docType, warnings:[...warnings], historical };
}
