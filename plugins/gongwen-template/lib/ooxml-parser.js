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
  red_head: '发文机关标志', issuer_person: '签发人', note: '附注', cc: '抄送机关', print_info: '印发机关及日期' };
const aliases = new Map(Object.entries(labels).flatMap(([key, label]) => [[key, key], [label, key]]));
for (const [a, b] of Object.entries({ 标题:'title', 文号:'doc_no', 署名:'signer', 落款:'signer', 落款单位:'signer',
  发文机关:'signer', 发文单位:'signer', 日期:'date', 成文时间:'date', 签发:'issuer_person', 签署人:'issuer_person',
  主送:'addressee', 正文区:'body', BODY_FLOW:'body' })) aliases.set(a, b);
function slot(label, start, end, kind = 'single') {
  label = label.normalize('NFKC').trim().replace(/[:：]+$/, '').trim();
  check(label.length > 0 && label.length <= 64, 'BAD_SLOT', '请检查字段名称，长度应在 1 至 64 字之间。');
  const key = aliases.get(label.replace(/\s+/g,'')) || (validKey(label) ? label : 'field_' + sha256(label).slice(0, 12));
  return { key, label: labels[key] || label, start, end, kind, required: true, policy: humanOnly(key, label) ? 'user_only' : 'model' };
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
function sanitize(doc, warnings, isStory, hiddenStyles) {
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
      if (n.name === 'w:fldChar') n.children = [];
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
      if (n.name === 'w:instrText' || n.name === 'w:fldSimple') {
        const instr = n.name === 'w:instrText' ? textOf(n) : n.attrs['w:instr'];
        check(/^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?:\s+\\\*\s+(?:MERGEFORMAT|Arabic))*\s*$/i.test(instr),
          'UNSUPPORTED_FIELD', '仅支持页码域，请在 Word 中将其他域转成普通文字。');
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
  b.role = heading(b.text.trim(), props, inherited, level);

  const run = child(b.node.children.find(n => n.name === 'w:r' && child(n,'w:t')), 'w:rPr');
  const font = key => val(child(run,key)) ?? val(child(child(props,'w:rPr'),key)) ?? val(child(child(style,'w:rPr'),key));
  const align = val(child(props,'w:jc')) || val(child(inherited,'w:jc'));
  const color = font('w:color') || '', size = Number(font('w:sz'));
  const rgb = /^([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color)?.slice(1).map(v => parseInt(v,16));
  const red = /^(?:red|darkRed)$/i.test(color) || (rgb && rgb[0] >= 128 && rgb[0] >= 2 * Math.max(rgb[1],rgb[2]));
  return { align, red, size, titleLine:align === 'center' && size >= 40 && !red };
}
const placeholder = /X{3,}|×{3,}|_{3,}/;
const datePattern = /^(?:[\d〇○零一二三四五六七八九]{4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}日|(?:20\d{2}|20XX|XXXX)年[\dX×_]{1,2}月[\dX×_]{1,2}日)$/;
const headPattern = /^\s*((?:[^\s〔【][^〔【\r\n]{0,40})?[〔【]\s*(?:20\d{2}|20XX|XXXX)\s*[〕】][\dX×]+号)(?:\s*签发人[:：]\s*(\S.*?))?\s*$/d;
function bind(b, role, required = true) {
  Object.assign(b, fieldBlock(b,role), {role});
  b.slots[0].required = required;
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
function classify(blocks, styles) {
  const main = blocks.filter(b => b.part === MAIN && !b.box);
  const lines = main.filter(b => !b.cell && b.text.trim());
  const formats = new Map();
  const opening = lines.slice(0,3);
  const hasPlaceholders = main.some(b => placeholder.test(b.text));
  let redHead = '', afterCc = false;
  for (const b of blocks) {
    if (b.part !== MAIN) {
      if (!b.slots.length && pageNumber(b)) Object.assign(b,{disposition:'KEEP',role:'page'});
      continue;
    }
    const t = b.text.trim();
    if (!t || b.box || b.readOnly || b.role === 'label') continue;
    const format = paragraphFormat(b,styles);
    formats.set(b,format);
    if (b.slots.length || b.disposition === 'FLOW') continue;
    const {align,red,size} = format;
    const masthead = red && size >= 56 && (align === 'center' || align === 'distribute');
    const legacyHead = opening.includes(b) && t.length <= 40 && !format.titleLine &&
      (/文件$/.test(t) || (red && /(?:政府|办公室|委员会|公司|中心|厅|局|院|办|署|部)$/.test(t)));
    if (masthead || legacyHead) {
      redHead = t;
      if (placeholder.test(t)) bind(b,'red_head');
      else Object.assign(b,{disposition:'KEEP',role:'red_head'});
    } else if (/^[（(]\s*联系人[:：]/.test(t)) bind(b,'note',false);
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

  classifySignature(lines,formats);
  const {title,start} = classifyTitle(lines,formats);
  if (start) classifyBody(main,formats,start);
  return inferType(title,lines,redHead);
}
function classifySignature(lines,formats) {
  const date = lines.findLastIndex(b => datePattern.test(b.text.replace(/\s/g,'')));
  if (date >= 0) {
    const b = lines[date], prev = lines[date-1];
    const right = formats.get(prev)?.align === 'right';
    const optional = right || /[X×_]/.test(b.text);
    if (b.disposition === 'REVIEW') bind(b,'date',!optional);
    if (prev?.disposition === 'REVIEW' && (right || (prev.role === 'body' && prev.text.trim().length <= 40 &&
        !/[。；！？：:]$/.test(prev.text.trim()) && !optional))) bind(prev,'signer',!optional);
  }
}
function classifyTitle(lines,formats) {
  for (const [i,b] of lines.entries()) {
    const t = b.text.trim(), format = formats.get(b);
    if (b.slots.some(s => s.key === 'title')) return {title:t,start:b};
    if (b.disposition !== 'REVIEW') continue;
    const number = headPattern.exec(b.text);
    if (number) {
      if (number[2]) bindPair(b,'doc_no','issuer_person',number.indices.slice(1),true);
      else bind(b,'doc_no');
      continue;
    }
    // 纪要的刊头下常有同排的机关和日期，保留两者之间的排版空白。
    const masthead = /^\s*(\S+)\s+(\S+)\s*$/d.exec(b.text);
    if (format.align === 'center' && masthead && datePattern.test(masthead[2])) {
      bindPair(b,'signer','date',masthead.indices.slice(1),false);
      continue;
    }
    if (format.align !== 'center' && !/(?:通知|报告|请示|批复|通报|决定|意见|公告|函|纪要)$/.test(t)) continue;
    bind(b,'title');
    const next = lines[i+1];
    if (format.titleLine && next?.disposition === 'REVIEW' && formats.get(next).titleLine) {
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
function formRows(doc, byNode) {
  for (const row of all(doc, 'w:tr')) {
    const cells = row.children.filter(n => n.name === 'w:tc');
    const groups = cells.map(c => all(c, 'w:p').map(p => byNode.get(p)).filter(Boolean));
    const banji = /抄送|印发|印制|分送/.test(groups.flat().map(b => b.text).join(''));
    // 单格合并的签批栏保留栏目名，清空其余段落。
    if (groups.length === 1 && /^(?:审核意见|领导签字|审批意见|签章|签名)[：:]?/.test(groups[0][0]?.text.replace(/\s/g,''))) {
      const [label,...rest] = groups[0];
      if (/^(审核意见|领导签字|审批意见|签章|签名)[：:]?$/.test(label.text.replace(/\s/g,''))) {
        Object.assign(label,{ disposition:'KEEP',role:'label',readOnly:true });
      } else rest.unshift(label);
      for (const b of rest) Object.assign(b,{ disposition:'REMOVE',readOnly:true,role:'protected',slots:[] });
      continue;
    }
    if (banji) {
      for (const b of groups.flat()) {
        b.role = 'banji';
        if (!b.slots.length) b.disposition = 'REMOVE';
      }
      continue;
    }
    for (let i = 0; i + 1 < groups.length; i += 2) {
      const [label] = groups[i], values = groups[i+1];
      const t = label?.text.replace(/\s/g,'').replace(/[：:]$/, '');
      if (!t || t.length > 16 || label.slots.length || groups[i].length !== 1 || !values.length) continue;
      const locked = /审核意见|领导签字|审批意见|签章|签名/.test(t);
      if (!locked && !/^(?:姓名|部门|单位|申请人|事项|事由|标题|电话|联系方式|日期|金额|地址|编号|备注|内容|项目名称|申请日期|填表人|职务|性别|年龄|工作单位|申请事由|申请内容|联系电话|文号|发文字号|时间|地点)$/.test(t) && !values[0].slots.length) continue;
      Object.assign(label, { disposition: 'KEEP', role: 'label' });
      for (const [index,b] of values.entries()) {
        if (locked) Object.assign(b, { disposition:'REMOVE', readOnly:true, role:'protected', slots:[] });
        else if (!index && !b.slots.length) Object.assign(b, fieldBlock(b,t), { role:'cell' });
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
  const images = [], blocks = [], byNode = new Map();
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
  for (const b of blocks) {
    for (const item of fingerprints(b.text)) historical.add(item);
    const normalized = b.text.replace(/\s/g,'');
    if (datePattern.test(normalized) || headPattern.test(normalized)) historical.add(normalized);
    if (b.role !== 'red_head') {
      let offset = 0;
      for (const span of [...b.slots, {start:b.text.length,end:b.text.length}]) {
        const fixed = b.text.slice(offset,span.start).replace(/\s/g,'');
        for (const sentence of fixed.split(/[。！？；]/)) if (sentence.length >= 12) historical.add(sentence);
        offset = span.end;
      }
    }
  }
  return { files, docs, rels, images, blocks, docType, warnings:[...warnings], historical };
}
