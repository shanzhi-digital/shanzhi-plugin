import { posix } from 'node:path';
import { check, humanOnly } from './common.js';
import { expandFields, formValue } from './fields.js';
import { convertWordArt } from './wordart.js';
import { linksOf, loosen, openPackage, TYPES } from './package.js';
import { parseXml, child, all, walk, textOf, el, txt, lift } from './xml.js';
import { layoutSettings } from './settings.js';
import { MAIN, aliases, fieldBlock, fingerprints, inPlace, normal, optionalHead, slot } from './blocks.js';
import { noteSpare, pageNumber, recognize, titleRow } from './structure.js';
import { startsWithSurname } from './person.js';
import { plainName } from './kept.js';
import { spelled } from './carry.js';
import { seen, sighted } from './sight.js';
import { containers, graphics, isFreehand, isSignature, lostGraphics, missingPosition, positionValue } from './graphics.js';

export { MAIN, fieldBlock, normal };
export { datePattern, fingerprints, flowSpacer } from './blocks.js';
export { pageNumber };
export { relPath, TYPES } from './package.js';

export const LEGACY_MESSAGE = '该文件为旧版 .doc/.wps 格式，暂不支持直接导入，请先用 Word 或 WPS 另存为 .docx 后重试。';
const ole2 = Buffer.from('d0cf11e0a1b11ae1', 'hex');
// 设了打开密码的 .docx 和旧版 .doc 用同一种外壳，靠里面的条目名区分。
const encrypted = Buffer.from('EncryptedPackage', 'utf16le');
export const story = /^word\/(?:document|header\d*|footer\d*)\.xml$/;
export const supported = /^word\/(?:document|header\d*|footer\d*|styles|numbering|fontTable|theme\/theme\d+)\.xml$/;
export const token = key => '⟦GWT:' + key + '⟧';
const val = n => n?.attrs?.['w:val'];
export function runs(p) {
  const nodes = [];
  walk(p, n => {
    // 独立文本框段落分别处理。
    if (n !== p && n.name === 'w:p') return false;
    if (n.name === 'w:t') nodes.push(n);
  });
  return nodes;
}
export const logical = p => runs(p).map(textOf).join('');

// 先剥离不可复用容器，再确定文本偏移。
const drop = /^(?:w:(?:del|delText|delInstrText|moveFrom|move(?:From|To)Range\w+|comment\w+|annotationRef|footnoteReference|endnoteReference|object|control|altChunk|customXml\w*Range\w+|proofErr|rsids?|docVars|sdtPr|sdtEndPr|subDoc|attachedTemplate|people|embed\w*|.*PrChange|numberingChange|cellIns|cellDel|cellMerge|tblGridChange)|o:(?:OLEObject|ink|signatureline)|v:signatureline|w14:(?:conflictDel|contentPart))$/;
export const unsafeMarkup = name => drop.test(name) || ['w:ins','w:moveTo','w:vanish','w:webHidden','w:dataBinding','w:sdt'].includes(name);
// webHidden 只在网页视图里不显示，打印时照样有，自动目录的页码就是这样写的。
const hidden = n => ['w:vanish','w:specVanish'].includes(n.name) && !['0','false','off'].includes(val(n));
function hiddenRun(n, hiddenStyles) {
  const props = n.name === 'w:r' && child(n,'w:rPr');
  return !!props && (props.children.some(hidden) || hiddenStyles.has(val(child(props,'w:rStyle'))));
}
// 控件的标签名和标题都可能是其他软件写入的机器编号（如 xs:slot:…），不能当成字段名。「经办人：张三」只取栏目名。
const namesOn = props => ['w:tag','w:alias'].map(key => (val(child(props,key)) || '').normalize('NFKC').trim()).filter(name => name && !/^xs:/i.test(name))
  .map(name => { const [first,...rest] = name.split(':'); return rest.length && /[\u4e00-\u9fa5]/.test(first) ? first.trim() : name; }).filter(name => /[^\s:]/.test(name) && name.length <= 64 && !fingerprints(name).length);
// 字段名会随模板上传，也会告诉助手，所以只有整个由认识的栏目词拼成的才用，别的一律先叫「待命名栏目」，请用户起名。
function controlLabel(names, inside, unnamed, paged) {
  // 控件里写着页码的，名称是机器编的。正文里的数字是金额、年份，仍是字段。
  if (!names.length || paged && /^[—–\-\s]*\d{1,4}[—–\-\s]*$/.test(inside) && !/[\u4e00-\u9fa5]/.test(names.join(''))) return undefined;
  const known = names.find(name => aliases.has(name.replace(/\s+/g,'')) || aliases.has(name.replace(/\s+/g,'').toLowerCase()));
  return known || names.find(name => formFields.has(name) || plainName(name)) || '待命名栏目'+(++unnamed.count);
}
/** 这一支里有没有直接写着的文字。文本框里的不算。 */
function written(branch) {
  let found = false;
  walk(branch,n => {
    if (found || n.name === 'w:txbxContent') return false;
    found = n.name === 'w:t';
  });
  return found;
}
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
const pageField = /(?<![A-Z])(?:PAGE|NUMPAGES|SECTIONPAGES)(?![A-Z])/i;
const countsPages = content => all(content,'w:instrText').some(n => pageField.test(textOf(n))) || all(content,'w:fldSimple').some(n => pageField.test(n.attrs['w:instr'] || ''));
const gone = n => n.name === 'w:del' || n.name === 'w:moveFrom';
/** 除了修订里删掉的，这里面还有没有别的内容。 */
function remains(n) {
  if (n.name === '#text') return !!n.value.trim();
  if (gone(n) || ['w:pPr','w:rPr','w:lastRenderedPageBreak'].includes(n.name)) return false;
  // 图形、换页、域这些直接写在 w:r 里，没有文字也算内容。
  return !!n.children?.some(remains) || inRun.has(n.name);
}
const inRun = new Set(['w:tab','w:br','w:cr','w:ptab','w:sym','w:drawing','w:pict','w:object','mc:AlternateContent','w:fldChar','w:instrText','w:fldSimple','w:pgNum','w:noBreakHyphen','w:footnoteReference','w:endnoteReference','w:ruby']);
/** 整段、整行删除的，和接受修订一样连段落、表格行一起去掉，否则留下的空段会把标题顶到后面，还带着自动编号。段落标记删了但还有别的字的不处理。 */
function dropDeleted(n) {
  if (!n.children) return;
  n.children.forEach(dropDeleted);
  const erased = c => c.name === 'w:p' ? !!child(child(c,'w:pPr'),'w:rPr')?.children.some(gone) && !remains(c)
    : c.name === 'w:tr' ? !!child(c,'w:trPr')?.children.some(gone) && !remains(c) : c.emptied;
  if (!n.children.some(erased)) return;
  const blocks = n.children.filter(c => ['w:p','w:tbl','w:sdt'].includes(c.name)), out = new Set(), lost = blocks.map(erased), below = [], heirs = [];
  // 每一段下面第一段没删的、第一处分节，从后往前先记好，删了几千段也只走一遍。
  for (let i = blocks.length-1, next, heir = child(n,'w:sectPr'); i >= 0; i--) {
    below[i] = next; heirs[i] = heir;
    if (!lost[i]) next = blocks[i];
    heir = child(child(blocks[i],'w:pPr'),'w:sectPr') || heir;
  }
  let last, filled = false;
  for (const [i,c] of blocks.entries()) {
    if (!lost[i]) { last = c; filled = !child(child(c,'w:pPr'),'w:sectPr'); continue; }
    const props = child(c,'w:pPr'), section = child(props,'w:sectPr'), next = below[i];
    if (c.name === 'w:p' && (section ? filled : next ? last?.name === 'w:tbl' && next.name === 'w:tbl' : last?.name !== 'w:p')) {
      // 单元格和文本框里至少要有一段，两张表格之间也要隔一段。这一节还有内容的，分节也要留。
      props.children = props.children.filter(x => x.name !== 'w:numPr');
      last = c; filled = !section;
      continue;
    }
    // 整节都删掉的，分节跟着去掉。下一节没有自己的页眉页脚时用的是这一节的，交给它。
    if (section) {
      const heir = heirs[i], key = x => x.name+x.attrs['w:type'];
      if (heir) heir.children.unshift(...section.children.filter(x => /^w:(?:header|footer)Reference$/.test(x.name) && !heir.children.some(y => key(y) === key(x))));
    }
    out.add(c);
  }
  n.children = n.children.filter(c => !out.has(c) && !(c.name === 'w:tr' && erased(c)));
  if (n.name === 'w:tbl' && !child(n,'w:tr')) n.emptied = true;
}
function sanitize(doc, warnings, isStory, hiddenStyles, unnamed, edge) {
  let shapeCount = 0;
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
      // 表单域的名称和选项写在里面，只记下选中的那一项。
      if (n.name === 'w:fldChar') {
        n.shown = formValue(n);
        n.children = [];
      }
      // 同一段内容写了新旧两种写法时只取一种，两种都留会重复。只有图形的仍按原样保留。
      if (n.name === 'mc:AlternateContent' && n.children.some(written)) {
        const kept = n.children.find(c => written(c) || containers.some(name => all(c,name).length));
        visit(kept,control,hiddenParagraph);
        return lift(n,lift(kept));
      }
      if (n.name === 'w:bookmarkStart') n.attrs['w:name'] = 'GwtMark' + String(n.attrs['w:id'] || '0').replace(/\D/g,'');
      if (n.name === 'w:dataBinding') return [];
      if (n.name === 'w:sdt') {
        const props = child(n, 'w:sdtPr'), content = child(n, 'w:sdtContent');
        if (!content) return [];
        const names = namesOn(props), label = controlLabel(names,all(content,'w:t').map(textOf).join('').replace(/\{\{[^{}]*\}\}/g,''),unnamed,edge || countsPages(content));
        // 星数公文导出的控件标明了标题的位置，标题还没拟时靠它定位。
        if (/^xs:TITLE\|/.test(val(child(props,'w:alias')))) for (const p of parent.name === 'w:p' ? [parent] : all(content,'w:p')) p.titlePlace = true;
        // Word 和 WPS 自动生成的目录外面套着一层控件。
        if (/^Table of Contents$/i.test(val(child(child(props,'w:docPartObj'),'w:docPartGallery')))) for (const p of all(content,'w:p')) p.contents = true;
        if (label && !all(content, 'w:t').length) {
          (child(content, 'w:p') || content).children.push(el('w:r', {}, [el('w:t', {}, [txt('')])]));
        }
        visit(content, label ? { label, names, parent:control } : control, hiddenParagraph);
        return lift(n,lift(content));
      }
      if (control && n.name === 'w:t') n.control = control;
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
  if (all(doc,'w:del').length || all(doc,'w:moveFrom').length) dropDeleted(doc);
  visit(doc, null);
}
function explicit(p, text, cell, warnings) {
  const type = cell ? 'cell' : 'single';
  // 先找成对的花括号，再去掉里面的空白，没有闭合的一长串不反复去试。
  const result = [...text.matchAll(/\{\{([^{}]*)\}\}/g)].map(m => ({m,name:m[1].trim()})).filter(({name}) => name.length <= 64 && !/[\r\n]/.test(name) && /[^\s:：]/.test(name)).map(({m,name}) => slot(name, m.index, m.index + m[0].length, type));
  const controls = new Map();
  let offset = 0;
  for (const n of runs(p)) {
    const next = offset + textOf(n).length;
    for (let control = n.control; control; control = control.parent) {
      if (!controls.has(control)) controls.set(control, {...slot(control.label, offset, next, type, true),control:true,names:control.names});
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
      if (t.label !== s.label && !s.names.includes(t.label)) {
        warnings.add('内容控件「'+s.label+'」与字段「'+t.label+'」名称不一致，请人工核对字段含义。');
      }
    }
  }
  return inPlace(result);
}
/** 控件和来样里的标记同名的是同一个字段，用标记的名称和编号：标记是写来样的人自己起的。自动起的名称让开已有的标记。 */
function matchControls(blocks) {
  const slots = blocks.flatMap(b => b.slots), marks = new Map(slots.filter(s => !s.control).map(s => [s.label,s.key])), renamed = new Map();
  let n = 0;
  for (const s of slots) if (s.control) {
    const same = (/^待命名栏目\d+$/.test(s.label) ? s.names : [s.label,...s.names]).find(name => marks.has(name));
    delete s.control; delete s.names;
    if (same) Object.assign(s,{label:same,key:marks.get(same)});
    else if (/^待命名栏目\d+$/.test(s.label)) {
      if (!renamed.has(s.label)) { do n++; while (marks.has('待命名栏目'+n)); renamed.set(s.label,'待命名栏目'+n); }
      Object.assign(s,(({key,label}) => ({key,label}))(slot(renamed.get(s.label),0,0)));
    }
  }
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
const approvalCore = /审核意见|领导签字|审批意见|签章|签名/;
const approvalExtra = new Set('业务|自然人|非自然人|法人|法定|代表|代表人|本人|代理|代理人|申请|承诺|经营者|保管|起草|填报|填表|制表|经办|承办|联络员|登记|监护|家长|学生|教师|老师|导师|职工|员工|干部|领导|负责|主要|主管|分管|直接|上级|入户|人|人员|受让|出让|转让|受让方|出让方|转让方|甲方|乙方|丙方|丁方|单位|部门|项目|实施|主办|承接|推荐|申报|接收|移交|用人|所在|学校|院系|学院|大学|公司|企业|机构|机关|中心|集体|社区|街道|乡镇|村|村委|县|县级|市|市级|省|省级|区|区级|校|校级|院|院级|系|部|处|科|室|所|局|厅|司|组|小组|组长|合议|执委会|理事会|董事会|监事会|委员会|党委|党组|党支部|党总支|支部|工会|团委|纪委|人事|财务|后勤|保卫|科研|教务|资产|审计|法务|办公室|专家|评审|初审|复审|终审|名称|意见|日期|时间|盖章|公章|手印|确认|签收|及|和|与|或|、|/|(|)'.split('|'));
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
/**
 * 签批栏里写在末尾、没有数字的「年　月　日」是印好的，等人手写，返回从第几个字到第几个字。一句话中间的不算。中文数字连着两个才算年份，「张三」不算。
 * 从末尾往前一个字一个字认，前面隔着多长的空白都只走一遍。
 */
function blankDay(text) {
  let at = text.length;
  const skip = () => { while (at && /[\s_＿]/.test(text[at-1])) at--; }, ends = [];
  for (const ch of '日月年') { skip(); if (text[at-1] !== ch) return null; ends.push(at--); }
  const year = at;
  skip();
  if (at && at === year && !/[:：)）]/.test(text[at-1]) || /(?:\d|[〇○零一二三四五六七八九十]{2})$/.test(text.slice(Math.max(0,at-2),at))) return null;
  return [at,ends[0]];
}
/** 清空签批栏的一段，只清填过的内容：栏目名（前 end 个字）和空白的日期留下，手写签名、勾选符号一律去掉。整段都没填过的原样留着。 */
function clearFilled(b, end = 0) {
  const { text } = b, day = blankDay(text.slice(end)), [from,to] = titleRow(text) ? [0,text.length] : day ? day.map(i => end+i) : [0,end];
  if (!to || !text.trim()) return clearApproval(b);
  let at = 0;
  const kept = i => i < end || i >= from && i < to;
  b.node.children = b.node.children.filter(run => {
    if (run.name === 'w:pPr') return true;
    if (run.name !== 'w:r') { at += logical(run).length; return false; }
    run.children = run.children.filter(n => {
      if (n.name !== 'w:t') return n.name === 'w:rPr' || ['w:tab','w:br'].includes(n.name) && at < to;
      const start = at, all = textOf(n), rest = all.split('').filter((_,k) => kept(start+k)).join('');
      at += all.length;
      n.children = [txt(rest)];
      return !!rest;
    });
    return run.children.some(n => n.name !== 'w:rPr');
  });
  Object.assign(b,{text:logical(b.node),disposition:'KEEP',readOnly:true,role:'label',slots:[]});
}
function protectApproval(group, count, merged) {
  for (const [i,b] of group.entries()) {
    // 没有冒号的整段都是栏目名。
    clearFilled(b,i < count ? b.text.search(/[：:]/)+1 || b.text.length : 0);
    if (i < count && !merged) delete b.readOnly;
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
// 单元格自己的段落。里面再套的表格另成一组，按它自己的行列去认。
function cellBlocks(cell, byNode) {
  const own = [], inner = [];
  // 从单元格往里走，上层节点里不会有外面的表格。
  walk(cell,(n,parents) => {
    const b = n.name === 'w:p' && byNode.get(n);
    if (b) (parents.some(a => a.name === 'w:tbl') ? inner : own).push(b);
  });
  return { own, inner };
}
// 名册的表头「姓名｜单位｜职务」每一格都是栏目名，不是「栏目｜内容」成对的。
const headWord = /(?:姓名|称谓|名称|名单|单位|机构|主体|部门|职务|职称|岗位|电话|手机号?码?|邮箱|年龄|性别|民族|籍贯|学历|学位|专业|特长|关系|面貌|日期|年月|时间|地点|地址|内容|备注|说明|数量|规模|金额|经费|资金|单价|价格?|指导价|规格|型号|编号|序号|号码|类别|类型|情况|依据|方式|任务|要求|标准|小计|合计|期限|比例|来源|用途|进度|成果|成员|任职)$/;
const plainHead = '(?:姓名|称谓|性别|年龄|民族|籍贯|出生年月日?|出生日期|政治面貌|学历|学位|职务|职称|职级|岗位|专业|(?:工作|所在|所属)?(?:单位|部门)|单位名称|学院|学号|工号|班级|年级|手机号?码?|联系方式|联系电话|办公电话|电话|(?:电子)?邮箱|(?:联系)?地址|地点|时间|日期|(?:工作|详细)?内容|备注|说明|小计|合计|金额|单价|报价|数量|规格|型号|负责人|联系人|主持人|签名|编号|序号|与本人关系|关系)';
const plainHeads = new RegExp('^'+plainHead+'(?:[/、及和]?'+plainHead+')*$');
function columnHeads(groups) {
  const texts = groups.map(g => normal(g.map(b => b.text).join('')).replace(/(.)[(][^()]*[)]$/,'$1'));
  if (texts.length < 2 || groups.flat().some(b => b.slots.length || b.box) || texts.every(t => !t) || texts.some(t => /[:：。]|^(?:请|填|输入)/.test(t))) return false;
  const like = t => formFields.has(t) || plainHeads.test(t) || headWord.test(t);
  if (texts[0] === '序号' && texts.every(t => t && t.length <= 24) && texts.filter(like).length >= texts.length/2) return true;
  // 「姓名」右边写着「年龄」，填的不会是这两个字。同一行别的栏目右边写着人名、号码或一长串话时，是填好的一行。「职务｜负责人」也是填好的。
  const written = t => !like(t) && (/\d{3}|[X×_]/.test(t) || t.length > 12 || t.length <= 4 && startsWithSurname(t) && !/^(?:任教|任课|余额)/.test(t));
  const pairs = texts.flatMap((t,i) => i+1 < texts.length && formFields.has(t) && texts[i+1] ? [[t,texts[i+1],i]] : []), duty = ([a,b]) => /^(?:职务|职称)$/.test(a) && /人$/.test(b);
  return pairs.some(p => plainHeads.test(p[1]) && !duty(p)) && !pairs.some(p => p[2]%2 === 0 && written(p[1]));
}
/** 记下每个表格字段在第几行、左边写着什么、上面最近的小标题是什么，同名的几栏靠这些起不同的名字。 */
function placeCells(doc, byNode) {
  for (const table of all(doc,'w:tbl')) {
    const merged = new Map();
    let above = '', row = 0;
    for (const tr of table.children.filter(n => n.name === 'w:tr')) {
      const cells = tr.children.filter(n => n.name === 'w:tc'), left = [];
      let column = 0, text = '', before = '';
      row++;
      for (const cell of cells) {
        const {own} = cellBlocks(cell,byNode), props = child(cell,'w:tcPr'), merge = child(props,'w:vMerge');
        // 上一次填写的内容不能拿来命名，只取栏目名。
        const filled = own.findIndex(b => b.role === 'cell' && b.slots.length);
        text = (filled < 0 ? own.map(b => b.text) : [...own.slice(0,filled).map(b => b.text),own[filled].text.slice(0,own[filled].slots[0].start)]).join('').trim();
        // 上下合并的格子，文字写在最上面一格。
        if (!merge) merged.delete(column);
        else if (merge.attrs?.['w:val'] === 'restart') merged.set(column,text);
        else text ||= merged.get(column) || '';
        // 起名字只看最近的几栏，不把整行都抄一遍。
        for (const b of own) if (b.role === 'cell' && b.slots.length) b.spot = {row,left:left.slice(0,12),above};
        // 「职级」右边的「副主任」是填的内容，不是栏目名。
        const beside = normal(before).replace(/:$/,''), value = /(?:职务|职称|职级|岗位)$/.test(beside) || plainHeads.test(beside) && !plainHeads.test(normal(text));
        if (text && !value) { left.unshift(text); left.length = Math.min(left.length,12); }
        before = text;
        column += Number(child(props,'w:gridSpan')?.attrs['w:val']) || 1;
      }
      if (cells.length === 1 && text) above = text;
    }
  }
}
function formRows(doc, byNode) {
  for (const [at,row] of all(doc, 'w:tr').entries()) {
    const cells = row.children.filter(n => n.name === 'w:tc').map(c => cellBlocks(c,byNode));
    const groups = cells.map(c => c.own);
    for (const b of groups.flat()) b.row = at+1;
    // 外层是签批栏的，里面的表格已经跟着清空。
    if (groups.flat().some(b => b.readOnly)) continue;
    const seal = i => cells[i]?.inner.forEach(clearApproval);
    const names = groups.map(formLabel);
    const approvals = groups.map((group,i)=>{
      // 双列签批词还允许「学校审批意见」「签名与日期」这样的前后缀，只对标签列放宽。
      if (i%2 === 0 && groups[i+1] && group.length === 1 && approvalCore.test(names[i])) return 1;
      return approvalLines(group);
    });
    const rowText = groups.flat().map(b=>b.text).join('').replace(/\s/g,'');
    // 写明「抄送：」的是版记。印发机关和日期那一行要看它在全文的什么位置，由 printRows 认。
    if (!approvals.some(Boolean) && /^(?:抄送|分送|送)[:：]/.test(rowText)) {
      const own = groups.flat(), host = own.find(b => b.text.trim());
      for (const b of own) {
        b.role = 'banji';
        // 抄送的机关写在旁边几格、下面几段的，跟着那一栏一起换。
        if (!b.slots.length) Object.assign(b,{disposition:'REMOVE',gone:'joined',into:host.id});
      }
      continue;
    }
    // 只管本来会配错的行。有签批栏的一行要格外小心，每一格都是栏目名才算表头。
    if (names.some((t,i) => i%2 === 0 && groups[i+1] && formFields.has(t)) && columnHeads(groups) && (!approvals.some(Boolean) || groups.every(g => { const t = normal(g.map(b => b.text).join('')); return headWord.test(t) || plainHeads.test(t) || isApprovalLabel(t); }))) {
      for (const b of groups.flat()) if (titleRow(b.text) || plainHeads.test(normal(b.text))) Object.assign(b,{disposition:'KEEP',role:'label'});
      continue;
    }
    for (let i = 0; i < groups.length; i += 2) {
      const t = names[i], group = groups[i], values = groups[i+1];
      const adjacent = approvals[i+1] && (!approvals[i] || /[：:]/.test(group[0].text) || group.length > 1) &&
        (/[：:]/.test(values[0].text) || values.length > 1);
      if (approvals[i]) {
        // 并排的「签发：」「会签：」各自带有意见区。意见区里再套的表格一并清空。
        seal(i);
        seal(i+1);
        protectApproval(group,approvals[i],!values || adjacent || group.length > approvals[i]);
        // 前后缀不是通用的词，可能写着人名，由用户决定去留。
        if (values && approvalCore.test(t) && !approvalLines(group) && !spelled(normal(t).replace(approvalCore,''),approvalExtra)) Object.assign(group[0],{disposition:'REVIEW',role:'body',readOnly:false});
        if (adjacent) protectApproval(values,approvals[i+1],true);
        else values?.forEach(v => clearFilled(v));
        continue;
      }
      if (!values && /^(?:审核意见|领导签字|审批意见|签章|签名)/.test(group[0]?.text.replace(/\s/g,''))) {
        group.forEach(v => clearFilled(v));
        seal(i);
        continue;
      }
      if (!values?.length || adjacent || /^[^：:]{1,16}[：:]\s*$/.test(values[0].text)) {
        bindStandaloneCell(group,t);
        if (adjacent) {
          protectApproval(values,approvals[i+1],true);
          seal(i+1);
        } else if (values) bindStandaloneCell(values,names[i+1]);
        continue;
      }
      if (!t || (!formFields.has(t) && (group.length > 1 || !values[0].slots.length))) continue;
      // 右边是写好的标记、控件时，左边这一格也要认得才留。「某某电话」带着人名、单位，留给用户决定。
      if (formFields.has(t) || plainName(t)) for (const label of group) Object.assign(label, { disposition: 'KEEP', role: 'label' });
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
  const files = openPackage(bytes), docs = new Map(), rels = new Map(), warnings = new Set();
  check(files.has(MAIN) && files.has(TYPES), 'INVALID_DOCX', '这不是 Word 文档，或者内容不完整。请确认选对了文件，或用 Word、WPS 打开后另存为 .docx 再导入。');
  parseXml(files.get(TYPES));
  const images = [], blocks = [], lost = [], byNode = new Map(), tables = new Map(), drawnTwice = new Map(), originalTexts = [];
  const unnamed = {count:0};
  let misplaced = false, chunked = false, size = 0;
  const hiddenStyles = new Set(), thumbnails = new Map();
  const styleDoc = files.has('word/styles.xml') ? parseXml(files.get('word/styles.xml')) : el('w:styles');
  {
    const styles = all(styleDoc,'w:style');
    const byId = new Map(styles.map(n=>[n.attrs['w:styleId'],n]));
    // 样式可能一层套一层，看过的记下结果，每个样式只看一遍。
    const known = new Map();
    for (const style of styles) {
      const seen = new Set();
      let current = style;
      while (current && !known.has(current) && !seen.has(current)) {
        seen.add(current);
        if (child(current,'w:rPr')?.children.some(hidden)) { known.set(current,true); break; }
        current = byId.get(val(child(current,'w:basedOn')));
      }
      const result = !!known.get(current);
      // 从隐藏的那一层往下都隐藏。
      for (const x of seen) {
        known.set(x,result);
        if (result) hiddenStyles.add(x.attrs['w:styleId']);
      }
      if (result) hiddenStyles.add(style.attrs['w:styleId']);
    }
  }
  for (const [part, data] of files) {
    check(!/(?:^_xmlsignatures\/|EncryptedPackage|EncryptionInfo|vbaProject|signature\.xml)/i.test(part), 'UNSUPPORTED', '暂不支持带宏、数字签名或加密的文件。请在 Word 或 WPS 里另存为普通的 .docx 后再导入。');
    if (/^word\/(?:embeddings|activeX|charts|diagrams|footnotes|endnotes)/i.test(part)) warnings.add('将剥离嵌入对象、图表、脚注与尾注，请核对预览。');
    if (!supported.test(part)) continue;
    const doc = parseXml(data);
    if (doc.strict) loosen(doc);
    const art = story.test(part) ? convertWordArt(doc) : {};
    if (art.converted) warnings.add('来样里的艺术字已改成普通文字，请在预览中核对字体、大小和位置。');
    if (art.dropped) warnings.add('来样里有艺术字，已去掉，需要时请在成品里补上。');
    if (art.watermark) warnings.add('来样里有水印，已去掉，需要时请在成品里补上。');
    // 清理前后各列一次图形清单，差额就是清理时误删的线条或位置，编译时据此拒绝保存。
    const before = story.test(part) ? graphics(doc, n => hiddenRun(n,hiddenStyles) ||
      n.name === 'w:p' && hiddenStyles.has(val(child(child(n,'w:pPr'),'w:pStyle')))) : [];
    chunked ||= all(doc,'w:altChunk').length > 0;
    sanitize(doc, warnings, story.test(part), hiddenStyles, unnamed, story.test(part) && part !== MAIN);
    const expanded = story.test(part) ? expandFields(doc,styleDoc) : {};
    if (expanded.contents) warnings.add('已去掉旧目录，需要时请在成品里重新插入。');
    if (expanded.fixed) warnings.add('来样里有用公式算出来的页码，没法照搬，可能变成固定的数字。请核对成品里的页码，不对就重新插入。');
    if (before.length) {
      lost.push(...lostGraphics(before,graphics(doc)));
      misplaced ||= before.some(missingPosition);
    }
    if (story.test(part)) {
      const root = part === MAIN ? 'w:document' : part.includes('header') ? 'w:hdr' : 'w:ftr';
      // 有的软件页眉页脚共用一种外壳，内容照样能读。
      const swapped = part !== MAIN && (child(doc,'w:hdr') || child(doc,'w:ftr'));
      if (swapped) swapped.name = root;
      check(child(doc,root), 'UNSUPPORTED','这个文件的内部写法不常见，读不出来。请用 Word 或 WPS 打开，另存为新的 .docx 后再导入。');
    }
    docs.set(part, doc);
    const links = linksOf(files,part);
    rels.set(part, links);
    if (!story.test(part)) continue;
    const placement = part === MAIN ? 'body' : part.includes('header') ? 'header' : 'footer';
    walk(doc, (n, parents) => {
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
          disposition, role: divider ? 'divider' : 'body', numbering:'manual',
          // 旧目录的文字已经去掉，连同段落一起清除。画着图形的段落留下。
          ...(n.toc && part === MAIN ? { toc:true, disposition:'REMOVE', gone:'contents', drop:!containers.some(name => all(n,name).length) } : {}) };
        if (box && text.trim() && parents.some(a => a.name === 'mc:AlternateContent') && !pageNumber(block)) {
          warnings.add('检测到文本框含兼容排版分支，请预览确认文字无重复显示。');
        }
        // 同一个文本框常存着新旧两种画法，字是一样的。旧画法里的一段记下它是哪一段的副本，归属照着正本走。
        const branch = box && text.trim() ? parents.findLast(a => /^mc:(?:Choice|Fallback)$/.test(a.name)) : null, pair = branch && parents[parents.indexOf(branch)-1];
        if (branch?.name === 'mc:Choice') (drawnTwice.get(pair) || drawnTwice.set(pair,[]).get(pair)).push(block);
        else if (branch) {
          const list = drawnTwice.get(pair) || [], at = list.findIndex(b => b.text === text);
          if (at >= 0) block.twin = list.splice(at,1)[0].id;
        }
        blocks.push(block);
        originalTexts.push(seen(n));
        size += text.length;
        // 识别要反复比较每段文字，几千万字的异常文件会让整个软件停住。再长的公文也到不了一万段、一百万字，一超过就不再往下读。
        check(blocks.length <= 10000, 'INVALID_DOCX', '文档超过一万段，太长了。请只留下一份公文，另存后再导入。');
        check(size <= 1e6, 'INVALID_DOCX', '文档超过一百万字，太长了。请只留下一份公文，另存后再导入。');
        byNode.set(n, block);
      }
      for (const attr of ['r:embed','r:id','o:relid']) {
        const rid = n.attrs?.[attr], link = links.get(rid);
        if (!rid || link?.type !== 'image') continue;
        // 没有编号的图片在编译时一律去掉。
        if (images.length >= 500) { warnings.add('来样里的图片太多，只列出前 500 张，其余的不会保留。'); continue; }
        const buffer = files.get(link.path);
        const ext = posix.extname(link.path).slice(1).toLowerCase();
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
        (n.imageIds ??= {})[attr] = image.id;
        images.push(image);
      }
    });
    formRows(doc, byNode);
    placeCells(doc, byNode);
  }
  // 有的网页导出工具只放一份网页，等 Word 打开时才转换，这里读不到文字。
  check(!chunked || originalTexts.some(text => text.trim()), 'UNSUPPORTED', '这个文件是网页导出的，里面还不是 Word 的内容。请用 Word 打开，另存为 .docx 后再导入。');
  check(all(docs.get(MAIN),'w:body').length === 1 && child(child(docs.get(MAIN),'w:document'),'w:body') && blocks.length, 'INVALID_DOCX', '文档里没有可以识别的内容。请确认选对了文件。');
  matchControls(blocks);
  // 表格栏目等确定的归属到此为止，留一份底稿，用户点选后据此整篇重新识别。
  const base = blocks.map((b,i) => ({...sighted(b),original:originalTexts[i]}));
  const found = recognize(base,docs);
  if (found.blocks.some(b => b.headed && b.disposition === 'KEEP')) warnings.add('页眉里的大红字当作红头留在了模板里，请在预览中核对单位名称，不需要的请改为清除。');
  if (misplaced) warnings.add('来样中有线条或文本框缺少位置信息，可能是旧版插件生成的文件，建议改用单位原始模板。');
  let settings = '';
  // 设置不规范时只是少了排版开关，不影响导入。
  try { if (files.has('word/settings.xml')) settings = layoutSettings(parseXml(files.get('word/settings.xml'))); }
  catch { warnings.add('来样的排版设置无法读取，表格位置可能有细微偏移，请在预览中核对。'); }
  return { files, docs, rels, images, base, ...found, settings, lostGraphics:lost, warnings:noteSpare([...warnings],found.blocks) };
}
