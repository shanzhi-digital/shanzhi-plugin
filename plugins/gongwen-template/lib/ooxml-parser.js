import { posix } from 'node:path';
import { check, humanOnly } from './common.js';
import { readZip } from './zip.js';
import { parseXml, child, all, walk, textOf, el, txt, lift } from './xml.js';
import { layoutSettings } from './settings.js';
import { MAIN, aliases, fieldBlock, fingerprints, normal, optionalHead, slot } from './blocks.js';
import { pageNumber, recognize } from './structure.js';
import { containers, graphics, isFreehand, isSignature, lostGraphics, missingPosition, positionValue } from './graphics.js';

export { MAIN, fieldBlock, normal };
export { datePattern, fingerprints, flowSpacer } from './blocks.js';
export { pageNumber };

export const LEGACY_MESSAGE = '该文件为旧版 .doc/.wps 格式，暂不支持直接导入，请先用 Word 或 WPS 另存为 .docx 后重试。';
const ole2 = Buffer.from('d0cf11e0a1b11ae1', 'hex');
// 设了打开密码的 .docx 和旧版 .doc 用同一种外壳，靠里面的条目名区分。
const encrypted = Buffer.from('EncryptedPackage', 'utf16le');
export const TYPES = '[Content_Types].xml';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
export const story = /^word\/(?:document|header\d*|footer\d*)\.xml$/;
export const supported = /^word\/(?:document|header\d*|footer\d*|styles|numbering|fontTable|theme\/theme\d+)\.xml$/;
export const relPath = part => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
export const token = key => '⟦GWT:' + key + '⟧';
const val = n => n?.attrs?.['w:val'];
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
const drop = /^(?:w:(?:del|delText|delInstrText|moveFrom|move(?:From|To)Range\w+|comment\w+|annotationRef|footnoteReference|endnoteReference|object|control|altChunk|customXml\w*Range\w+|proofErr|rsids?|docVars|sdtPr|sdtEndPr|subDoc|attachedTemplate|people|embed\w*|.*PrChange|numberingChange|cellIns|cellDel|cellMerge|tblGridChange)|o:(?:OLEObject|ink|signatureline)|v:signatureline|w14:(?:conflictDel|contentPart))$/;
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
const hidden = n => ['w:vanish','w:webHidden','w:specVanish'].includes(n.name) && !['0','false','off'].includes(val(n));
function hiddenRun(n, hiddenStyles) {
  const props = n.name === 'w:r' && child(n,'w:rPr');
  return !!props && (props.children.some(hidden) || hiddenStyles.has(val(child(props,'w:rStyle'))));
}
// 控件的标签名和标题都可能是其他软件写入的机器编号（如 xs:slot:…），不能当成字段名。
function controlLabel(props) {
  // 「经办人：张三」只取栏目名，字段名会随模板上传。
  const names = ['w:tag','w:alias'].map(key => (val(child(props,key)) || '').normalize('NFKC').trim()).filter(name => name && !/^xs:/i.test(name))
    .map(name => /^[^:]*[\u4e00-\u9fa5][^:]*:/.test(name) ? name.split(':')[0].trim() : name).filter(name => name && !fingerprints(name).length);
  return names.find(name => aliases.has(name.replace(/\s+/g,''))) || names[0];
}
// 超链接域只保留看得见的文字，网址随指令一起去掉。含其他域的嵌套写法仍按原规则拒绝。
function linkFields(doc) {
  const removed = new Set(), stack = [];
  walk(doc,n => {
    if (n.name === 'w:instrText' && stack.length) stack.at(-1).nodes.push(n);
    if (n.name !== 'w:fldChar') return;
    const type = n.attrs['w:fldCharType'];
    if (type === 'begin') stack.push({nodes:[n]});
    else if (stack.length) stack.at(-1).nodes.push(n);
    if (type !== 'end' || !stack.length) return;
    const {nodes} = stack.pop();
    const instruction = nodes.filter(x => x.name === 'w:instrText').map(textOf).join('');
    if (hyperlink.test(instruction)) for (const x of nodes) removed.add(x);
  });
  return removed;
}
const hyperlink = /^\s*HYPERLINK(?=[\s"\\]|$)/i;
// 图形的编号和属性常带作者起的名字，改成统一编号。含中文或邮箱的属性只保留字体名，直接写在属性里的图片一律去掉。
function scrubShape(n, index) {
  if (n.name.startsWith('v:') && n.name !== 'v:shapetype' && n.attrs.id) n.attrs.id = 'GwtShape'+index;
  for (const key of Object.keys(n.attrs)) if (/^(?:o:)?(?:spid|src|althref)$/.test(key)) delete n.attrs[key];
  for (const [key,value] of Object.entries(n.attrs)) {
    if (key === 'typeface' || !/[\u3400-\u9fff@]/.test(value)) continue;
    const kept = key === 'style' && value.split(';').filter(item => /^\s*(?:mso-[\w-]*font[\w-]*|font[\w-]*)\s*:/.test(item) || !/[\u3400-\u9fff@]/.test(item)).join(';');
    if (kept) n.attrs[key] = kept;
    else delete n.attrs[key];
  }
}
function sanitize(doc, warnings, isStory, hiddenStyles) {
  const fields = [], links = linkFields(doc);
  let shapeCount = 0;
  function validateField(instr) {
    check(/^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?:\s+\\\*\s+(?:MERGEFORMAT|Arabic))*\s*$/i.test(instr),
      'UNSUPPORTED_FIELD', unsupportedFieldMessage(instr));
  }
  function visit(parent, control, hiddenParagraph = false) {
    if (parent.name === 'w:p') {
      const props = child(parent,'w:pPr');
      hiddenParagraph = hiddenStyles.has(val(child(props,'w:pStyle')));
    }
    parent.children = parent.children.flatMap(n => {
      if (n.name === '#comment' || n.name === '#pi') return [];
      if (n.name === '#text') {
        if (['w:t','w:instrText'].includes(parent.name)) return isStory ? [n] : [];
        // 正文以外的文字会被去掉。留下记录，避免公式等内容无声消失。
        if (isStory && n.value.trim()) warnings.add('来样中的公式或特殊图形含有无法保留的内容，请在预览中核对。');
        return [];
      }
      if (links.has(n)) return [];
      if (isSignature(n)) {
        warnings.add('已移除来样中的手写墨迹或签名栏。');
        return [];
      }
      if (isStory && isFreehand(n)) warnings.add('来样中有自由绘制的图形，会保留在模板里，请确认不是签名或印章。');
      if (drop.test(n.name) || ['w:vanish','w:webHidden','w:specVanish','w:tblDescription','w:tblCaption'].includes(n.name)) return [];
      if (n.name === 'w:r' && (hiddenParagraph || hiddenRun(n,hiddenStyles))) return [];
      // 图形位置是写在文字节点里的版式数据，校验后保留，否则红线和页码会移位。
      const place = positionValue(parent,n);
      if (place !== undefined) {
        n.attrs = Object.fromEntries(Object.entries(n.attrs).filter(([key]) => key.startsWith('xmlns')));
        n.children = place ? [txt(place)] : [];
        return [n];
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
        const label = controlLabel(props);
        if (!content) return [];
        // 星数公文导出的控件标明了标题的位置，标题还没拟时靠它定位。
        if (/^xs:TITLE\|/.test(val(child(props,'w:alias')))) for (const p of parent.name === 'w:p' ? [parent] : all(content,'w:p')) p.titlePlace = true;
        if (label && !all(content, 'w:t').length) {
          (child(content, 'w:p') || content).children.push(el('w:r', {}, [el('w:t', {}, [txt('')])]));
        }
        visit(content, label ? { label, parent:control } : control, hiddenParagraph);
        return lift(n,lift(content));
      }
      if (control && n.name === 'w:t') n.control = control;
      if (n.name === 'w:fldSimple') {
        if (hyperlink.test(n.attrs['w:instr'])) {
          visit(n,control,hiddenParagraph);
          return lift(n);
        }
        validateField(n.attrs['w:instr']);
      }
      if (n.name === 'w:instrText') {
        // Word 可在指令中间换 run，拼接时不能自行插入空格。
        const parts = fields.at(-1)?.parts;
        if (parts) parts.push(textOf(n));
        else validateField(textOf(n));
      }
      for (const key of Object.keys(n.attrs)) {
        if (/^(?:w:rsid\w*|w:author|w:date|w:initials|w:tblDescription|w:tblCaption|alt|w:tooltip|w:anchor|w:history|w:docLocation)$/.test(key)
          || /(?:^|:)(?:descr|title|href|tooltip|gfxdata)$/.test(key)) delete n.attrs[key];
        if (/:(?:cNvPr|docPr)$/.test(n.name) && key === 'name') n.attrs[key] = 'Picture';
      }
      if (/^(?:v|o|wp|wps|wpg|wpc|pic):/.test(n.name) || isStory && n.name.startsWith('a:')) scrubShape(n,++shapeCount);
      // 主题名可由作者自取，对排版没有作用。
      if (/^a:(?:theme|clrScheme|fontScheme|fmtScheme)$/.test(n.name)) n.attrs.name = 'Office';
      visit(n, control, hiddenParagraph);
      if (['w:ins','w:moveTo','w:hyperlink','w:customXml','w:smartTag','w14:conflictIns'].includes(n.name)) return lift(n);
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
    // 没有冒号时文字全部保留，只清除签名图形。
    if (!end) walk(b.node,n => { if (n.children) n.children = n.children.filter(c => !containers.includes(c.name)); });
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
export function parseDocx(bytes) {
  const legacy = ole2.every((byte, i) => bytes[i] === byte);
  check(!legacy || !Buffer.from(bytes).includes(encrypted), 'BAD_FILE', '这个文件设了打开密码，读不出来。请在 Word 或 WPS 里取消密码，另存后再导入。');
  check(!legacy, 'BAD_FILE', LEGACY_MESSAGE);
  const files = readZip(bytes), docs = new Map(), rels = new Map(), warnings = new Set();
  check(files.has(MAIN) && files.has(TYPES), 'INVALID_DOCX', '这不是 Word 文档，或者内容不完整。请确认选对了文件，或用 Word、WPS 打开后另存为 .docx 再导入。');
  parseXml(files.get(TYPES));
  const images = [], blocks = [], lost = [], byNode = new Map(), tables = new Map(), originalTexts = [];
  let misplaced = false;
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
    check(!/(?:^_xmlsignatures\/|EncryptedPackage|EncryptionInfo|vbaProject|signature\.xml)/i.test(part), 'UNSUPPORTED', '暂不支持带宏、数字签名或加密的文件。请在 Word 或 WPS 里另存为普通的 .docx 后再导入。');
    if (/^word\/(?:embeddings|activeX|charts|diagrams|footnotes|endnotes)/i.test(part)) warnings.add('将剥离嵌入对象、图表、脚注与尾注，请核对预览。');
    if (!supported.test(part)) continue;
    const doc = parseXml(data);
    if (story.test(part)) walk(doc,n => {
      for (const [key,value] of Object.entries(n.attrs || {})) check(!key.startsWith('xmlns') || key === 'xmlns:wp' || value !== WP,
        'UNSUPPORTED','来样的图形使用了不常见的写法，红线位置可能丢失，请用 Word 或 WPS 另存为 .docx 后重试。');
    });
    // 清理前后各列一次图形清单，差额就是清理时误删的线条或位置，编译时据此拒绝保存。
    const before = story.test(part) ? graphics(doc, n => hiddenRun(n,hiddenStyles) ||
      n.name === 'w:p' && hiddenStyles.has(val(child(child(n,'w:pPr'),'w:pStyle')))) : [];
    sanitize(doc, warnings, story.test(part), hiddenStyles);
    if (before.length) {
      lost.push(...lostGraphics(before,graphics(doc)));
      misplaced ||= before.some(missingPosition);
    }
    if (story.test(part)) {
      const root = part === MAIN ? 'w:document' : part.includes('header') ? 'w:hdr' : 'w:ftr';
      check(child(doc,root), 'UNSUPPORTED','这个文件的内部写法不常见，读不出来。请用 Word 或 WPS 打开，另存为新的 .docx 后再导入。');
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
      if (n.name === 'w:tbl') check(!parents.some(a => a.name === 'w:tbl'), 'NESTED_TABLE', '文档里有表格套着表格，暂时处理不了。请在 Word 或 WPS 里把里层的表格改成文字或挪到外面，再重新导入。');
      if (n.name === 'w:p') {
        const cell = parents.some(a => a.name === 'w:tc'), box = parents.some(a => a.name === 'w:txbxContent');
        const text = logical(n), slots = explicit(n, text, cell, warnings);
        const flow = slots.length === 1 && slots[0].key === 'body' && slots[0].policy === 'model' && !cell && part === MAIN && !box &&
          !text.slice(0,slots[0].start).trim() && !text.slice(slots[0].end).trim();
        const divider = all(n,'w:pBdr').length || all(n,'v:line').length;
        const disposition = flow ? 'FLOW' : slots.length ? 'FIELD' : text.trim() ? 'REVIEW' : 'KEEP';
        const table = cell ? parents.find(a => a.name === 'w:tbl') : null;
        if (table && !tables.has(table)) tables.set(table,tables.size+1);
        const block = { id:'b' + (blocks.length+1), part, cell, box, ...(table ? {table:tables.get(table)} : {}), text, node:n, slots: flow ? [] : slots,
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
  check(all(docs.get(MAIN), 'w:body').length === 1 && blocks.length, 'INVALID_DOCX', '文档里没有可以识别的内容。请确认选对了文件。');
  check(blocks.length <= 10000, 'INVALID_DOCX', '文档超过一万段，太长了。请只留下一份公文，另存后再导入。');
  // 识别要反复比较每段文字，几千万字的异常文件会让整个软件停住。再长的公文也到不了一百万字。
  check(originalTexts.reduce((sum,text) => sum+text.length,0) <= 1e6, 'INVALID_DOCX', '文档超过一百万字，太长了。请只留下一份公文，另存后再导入。');
  // 表格栏目等确定的归属到此为止，留一份底稿，用户点选后据此整篇重新识别。
  const base = blocks.map((b,i) => ({...b,original:originalTexts[i]}));
  const found = recognize(base,docs);
  if (misplaced) warnings.add('来样中有线条或文本框缺少位置信息，可能是旧版插件生成的文件，建议改用单位原始模板。');
  let settings = '';
  // 设置不规范时只是少了排版开关，不影响导入。
  try { if (files.has('word/settings.xml')) settings = layoutSettings(parseXml(files.get('word/settings.xml'))); }
  catch { warnings.add('来样的排版设置无法读取，表格位置可能有细微偏移，请在预览中核对。'); }
  return { files, docs, rels, images, base, ...found, settings, lostGraphics:lost, warnings:[...warnings] };
}
