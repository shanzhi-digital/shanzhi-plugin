import { check, sha256, humanOnly, validKey } from './common.js';
import { el, txt, all, child, parseXml, serializeXml, textOf, walk } from './xml.js';
import { story, token, logical } from './ooxml-parser.js';
import { auditPackage, verifyBindings, setText } from './ooxml-compiler.js';
import { readZip, writeZip } from './zip.js';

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
export function bodyLines(markdown, maxHeadingLevel) {
  check(typeof markdown === 'string' && markdown.length <= 60000 && !/⟦GWT:|\{\{/.test(markdown), 'BAD_BODY','正文上限 60000 字，不能包含模板标记。');
  const lines = markdown.split(/\r?\n/).map(t => t.trim()).filter(Boolean);
  check(lines.length <= 2000);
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
  let size = 0;
  return lines.map(({ level, value }) => {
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
function fill(doc, values, body, preview) {
  walk(doc, n => {
    if (!n.children) return;
    if (n.name === 'w:r') {
      let touched = false;
      n.children = n.children.flatMap(t => {
        if (t.name !== 'w:t' || !textOf(t).includes('⟦GWT:')) return [t];
        touched = true;
        const value = textOf(t).replace(/⟦GWT:(\w+)⟧/g, (_,key) => {
          check(values.has(key),'BAD_BINDINGS','槽位与字段不一致。');
          return values.get(key);
        });
        return value.split(/\r?\n/).flatMap((line,i) => {
          const node = el('w:t',{...t.attrs});
          setText(node,line);
          return i ? [el('w:br'), node] : [node];
        });
      });
      if (preview && touched) {
        if (!child(n,'w:rPr')) n.children.unshift(el('w:rPr'));
        const props = child(n,'w:rPr');
        props.children = props.children.filter(c => c.name !== 'w:highlight');
        props.children.push(el('w:highlight',{'w:val':'yellow'}));
      }
      return;
    }
    if (!preview && body) n.children = n.children.flatMap(c =>
      c.name === 'w:p' && logical(c) === token('BODY_FLOW') ? body : [c]);
  });
}
export function renderDocument({ cleanDocx, cleanHash, manifest, bindings, prototypes, fields = {}, bodyMarkdown = '' }, preview = false) {
  check(sha256(cleanDocx) === cleanHash,'HASH_MISMATCH','母版哈希校验失败。');
  const { anchors } = auditPackage(cleanDocx,true);
  verifyBindings(anchors, bindings);
  const slots = schema(manifest);
  check(preview || !missingFields(manifest,fields,bodyMarkdown).length,'MISSING','请先补齐必填字段。');
  const keys = new Set(bindings.anchors.map(x => x.key));
  check(slots.every(s => keys.has(s.key)) && keys.has('BODY_FLOW') === !!manifest.flow, 'BAD_BINDINGS','槽位清单不完整。');
  const values = new Map(slots.map(s => [s.key, preview ? '[待填：'+s.label+']' : (fields[s.key] ?? '')]));
  if (preview) values.set('BODY_FLOW','[正文生成区]');
  const files = readZip(cleanDocx);
  for (const [part, data] of files) {
    if (!story.test(part)) continue;
    const doc = parseXml(data);
    const body = !preview && part === 'word/document.xml' && manifest.flow
      ? flowParagraphs(doc,prototypes,bodyLines(bodyMarkdown,manifest.maxHeadingLevel)) : null;
    fill(doc,values,body,preview);
    files.set(part, serializeXml(doc));
  }
  const docx = writeZip(files);
  auditPackage(docx);
  return { docx, audit:{ xmlValid:true, requiredSlotsCovered:true, unresolvedAnchors:0, comments:0, revisions:0, visualPagination:'pending_preview' } };
}
export const previewDocument = compiled => renderDocument(compiled,true).docx;
