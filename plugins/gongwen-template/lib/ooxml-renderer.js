import { isSurname } from './person.js';
import { check, sha256, humanOnly, validKey } from './common.js';
import { el, txt, all, child, parseXml, serializeXml, textOf, walk } from './xml.js';
import { story, token, logical, runs } from './ooxml-parser.js';
import { auditPackage, verifyBindings, setText } from './ooxml-compiler.js';
import { readZip, writeZip } from './zip.js';
import { blankTest, trimTail } from './tidy.js';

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
  const missing = schema(manifest).filter(s => s.required && !fields[s.key]?.trim());
  if (manifest.flow && !body.trim()) missing.push({ key:'bodyMarkdown',label:'正文',required:true,policy:'model' });
  return missing;
}
function chinese(i) {
  const n = '零一二三四五六七八九';
  if (i > 99) return String(i);
  return i < 10 ? n[i] : (i < 20 ? '' : n[Math.floor(i/10)]) + '十' + (i%10 ? n[i%10] : '');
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
  return lines.map(line => {
    const match = /^(#{1,3})\s+(.+)/.exec(line);
    const level = match?.[1].length || 0;
    check(level <= maxHeadingLevel && (match || !/^(?:#|>|[*+-]\s|\x60{3}|\|)/.test(line)), 'BAD_BODY','正文仅支持普通段落和允许层级的 # 标题。');
    return { level, value:match ? match[2] : line };
  });
}
function flowParagraphs(doc, prototypes, lines) {
  const root = child(doc, 'w:document');
  const ns = Object.fromEntries(Object.entries(root.attrs).filter(([key]) => key.startsWith('xmlns')));
  const formats = new Map(), counters = [0,0,0,0];
  const styles = typeof prototypes === 'string' ? JSON.parse(prototypes) : prototypes;
  // 助手常把正文的一级标题写成 ##，照排就会从「（一）」开始。最高一级对齐到模板自己的第一级，
  // 比它还高时从「一、」开始，其余跟着上移。
  const highest = Math.min(...lines.filter(line => line.level).map(line => line.level));
  const own = [1,2,3].find(level => styles['h'+level]) ?? 1, shift = highest-(highest < own ? 1 : own);
  let size = 0;
  return lines.map(({ level:given, value }) => {
    const level = given && given-shift;
    const style = styles['h'+level] || styles.body;
    check(style && typeof style.xml === 'string' && (size += style.xml.length) < 8000000);
    if (!formats.has(style)) {
      const wrapper = serializeXml(el('root',ns)).slice(0,-2) + '>' + style.xml + '</root>';
      const p = child(child(parseXml(wrapper),'root'),'w:p');
      check(p && child(p,'w:r') && !all(p,'w:t').length && !all(p,'w:sectPr').length && !all(p,'w:drawing').length);
      formats.set(style,p);
    }
    const p = structuredClone(formats.get(style));
    if (level) {
      counters.fill(0, level+1);
      const index = ++counters[level];
      const prefix = ['', chinese(index)+'、', '（'+chinese(index)+'）', index+'.'][level];
      value = value.replace(/^(?:[一二三四五六七八九十百]+、|[（(][一二三四五六七八九十百\d]+[）)]|\d+(?:、|[.．](?!\d)))\s*/, '');
      check(value);
      if (style.numbering !== 'auto') value = prefix + value;
    }
    child(p,'w:r').children.push(el('w:t',{'xml:space':'preserve'},[txt(value)]));
    return p;
  });
}
const samples = {
  copy_no:'000001', secret_level:'秘密★1年', urgency:'特急',
  doc_no:'示例政发〔2026〕12号', issuer_person:'张明', title:'关于开展重点工作专项督查的通知',
  addressee:'各县（区）人民政府，市政府各部门：', signer:'示例市人民政府办公室',
  date:'2026年5月18日', note:'（此件公开发布）', cc:'抄送：市委各部门，市人大常委会办公室。',
  print_info:'示例市人民政府办公室　2026年5月18日印发', red_head:'示例市人民政府文件'
};
const labelSamples = [
  [/份号/,samples.copy_no], [/密级|保密期限/,samples.secret_level], [/紧急程度|缓急/,samples.urgency],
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
// 抄送和抄报的写法相同，只是抬头不一样。
const isCopy = slot => slot?.key === 'cc' || slot?.label === '抄报';
function dedicatedCc(before, after) {
  return /^\s*[（(]?\s*(?:(?:抄送|抄报|送|分送)[:：]\s*)?$/.test(before) && /^\s*[。.]?\s*[）)]?\s*$/.test(after);
}
function inContext(value, before, after, slot, inCell) {
  const ccBefore = /(?:抄送|抄报|送|分送)[:：]\s*$/.test(before);
  const ccPrefix = /^(?:抄送|抄报|送|分送)[:：]\s*/;
  const colonAfter = /^[:：]/.test(after), periodAfter = /^[。.]/.test(after);
  if (ccBefore) value = value.replace(ccPrefix,'');
  if (ccBefore && /^\s*[）)]/.test(after)) value = value.replace(/[。.]+$/,'');
  if (/签发人[:：]\s*$/.test(before)) value = value.replace(/^签发人[:：]\s*/,'');
  if (/[（(]\s*$/.test(before) && /^\s*[）)]/.test(after)) {
    value = value.replace(/^(?:（(.*)）|\((.*)\))$/s,'$1$2');
  }
  if (colonAfter) value = value.replace(/[:：]+$/,'');
  if (periodAfter) value = value.replace(/[。.]+$/,'');
  if (slot?.key === 'addressee' && !inCell && value.trim() &&
      !before.trim() && !after.trim() && !/[:：]\s*$/.test(value)) {
    value = value.trimEnd() + '：';
  }
  if (isCopy(slot)) {
    const trimmed = value.trim();
    if (!trimmed.replace(ccPrefix,'').replace(/[。.]+$/,'').trim()) return '';
    if (!before.trim() && !after.trim()) {
      if (!ccPrefix.test(trimmed)) value = '抄送：' + trimmed;
      if (!/[。.]$/.test(value.trimEnd())) value = value.trimEnd() + '。';
    }
  }
  return value;
}
// 以原段落的逻辑文字判断相邻标点，避免跨 run、重复字段或预览编号影响判定。
function resolveSlots(p, values, replacements, inCell, annotated) {
  const nodes = runs(p), text = nodes.map(textOf).join('');
  if (!text.includes('⟦GWT:')) return;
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
      const value = inContext(slot.value,before,after,slot,inCell);
      if (!annotated && isCopy(slot) && !value && dedicatedCc(before,after)) {
        for (const t of nodes) setText(t,'');
        return;
      }
      parts.push({value:slot.badge+value,fill:slot.fill});
    }
    if (parts.length) {
      if (start < raw.length) parts.push({value:raw.slice(start)});
      replacements.set(node,parts);
    }
    offset += raw.length;
  }
}
// 同一 run 可能混排多个槽位和固定文字，只在标注预览中按槽位拆分。
function annotatedRuns(run, replacements) {
  const props = child(run,'w:rPr');
  const result = [];
  function append(node, fill) {
    const r = el('w:r',{...run.attrs},props ? [structuredClone(props),node] : [node]);
    if (fill) shade(r,fill);
    result.push(r);
  }
  for (const t of run.children) {
    if (t === props) continue;
    if (!replacements.has(t)) { append(t); continue; }
    for (const {value,fill} of replacements.get(t)) {
      const node = el('w:t',{...t.attrs});
      setText(node,value);
      append(node,fill);
    }
  }
  return result;
}
function fill(doc, values, body, annotated) {
  const replacements = new WeakMap();
  walk(doc, (n,parents) => {
    if (!n.children) return;
    if (n.name === 'w:p') resolveSlots(n,values,replacements,parents.some(a=>a.name==='w:tc'),annotated);
    if (n.name === 'w:r') {
      n.children = n.children.flatMap(t => {
        if (!replacements.has(t)) return [t];
        const value = replacements.get(t).map(part=>part.value).join('');
        return value.split(/\r?\n/).flatMap((line,i) => {
          const node = el('w:t',{...t.attrs});
          setText(node,line);
          return i ? [el('w:br'), node] : [node];
        });
      });
      return;
    }
    if (!body && !annotated) return;
    n.children = n.children.flatMap(c => {
      if (body && c.name === 'w:p' && logical(c) === token('BODY_FLOW')) {
        const fixed = c.children.filter(r => r.name === 'w:r' && !child(r,'w:t'));
        if (fixed.length) body[0].children.splice(body[0].children.findIndex(x => x.name === 'w:pPr')+1,0,...fixed);
        return body;
      }
      if (annotated && c.name === 'w:r' && c.children.some(t=>replacements.has(t))) {
        return annotatedRuns(c,replacements);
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
export function renderDocument({ cleanDocx, cleanHash, manifest, bindings, prototypes, fields = {}, bodyMarkdown = '' }, preview = false, mode = 'annotated') {
  check(sha256(cleanDocx) === cleanHash,'HASH_MISMATCH','母版哈希校验失败。');
  const { anchors } = auditPackage(cleanDocx,true);
  verifyBindings(anchors, bindings);
  const slots = schema(manifest);
  check(preview || !missingFields(manifest,fields,bodyMarkdown).length,'MISSING','请先补齐必填字段。');
  const keys = new Set(bindings.anchors.map(x => x.key));
  check(slots.every(s => keys.has(s.key)) && keys.has('BODY_FLOW') === !!manifest.flow, 'BAD_BINDINGS','槽位清单不完整。');
  const annotated = preview && mode !== 'clean';
  const values = new Map(slots.map((s,i) => [s.key,{
    key:s.key, label:s.label, kind:s.kind,
    value:preview ? sampleValueForSlot(s) : (fields[s.key] ?? ''), badge:annotated ? badges[i]+' ' : '',
    fill:s.policy === 'user_only' ? 'FEF3C7' : 'E8F1FE'
  }]));
  const files = readZip(cleanDocx);
  for (const [part, data] of files) {
    if (!(preview ? styled(part) : story.test(part))) continue;
    const doc = parseXml(data);
    if (preview) preparePreview(doc);
    let body = null;
    if (part === 'word/document.xml' && manifest.flow) {
      const markdown = preview ? (annotated ? '【正文示例】' : '')+sampleBodyMarkdown.split('\n')
        .filter(line => /^#*/.exec(line)[0].length <= manifest.maxHeadingLevel).join('\n') : bodyMarkdown;
      body = flowParagraphs(doc,prototypes,bodyLines(markdown,manifest.maxHeadingLevel));
      if (preview) for (const p of body) {
        preparePreview(p);
        if (annotated) for (const run of all(p,'w:r')) shade(run,'E8F1FE');
      }
    }
    if (story.test(part)) fill(doc,values,body,annotated);
    // 可选字段留空后，文末可能只剩空段落。
    if (part === 'word/document.xml') trimTail(doc,blankTest(files.has('word/styles.xml') ? parseXml(files.get('word/styles.xml')) : null));
    files.set(part, serializeXml(doc));
  }
  const docx = writeZip(files);
  auditPackage(docx);
  return { docx, audit:{ xmlValid:true, requiredSlotsCovered:true, unresolvedAnchors:0, comments:0, revisions:0, visualPagination:'pending_preview' } };
}
export const previewDocument = (compiled,mode = 'annotated') => renderDocument(compiled,true,mode).docx;
