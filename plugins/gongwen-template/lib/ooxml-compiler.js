import { posix } from 'node:path';
import { check, sha256, MASTER_LIMIT, humanOnly, validKey } from './common.js';
import { el, txt, child, all, textOf, walk, serializeXml, parseXml } from './xml.js';
import { MAIN, TYPES, relPath, runs, logical, story, token, unsafeMarkup, supported, fingerprints, flowSpacer } from './ooxml-parser.js';
import { writeZip, readZip } from './zip.js';

const word = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const content = 'application/vnd.openxmlformats-officedocument.';
const types = { document:'wordprocessingml.document.main', header:'wordprocessingml.header', footer:'wordprocessingml.footer',
  styles:'wordprocessingml.styles', numbering:'wordprocessingml.numbering', fontTable:'wordprocessingml.fontTable', theme:'theme' };
const typeOf = part => posix.basename(part).replace(/\d*\.xml$/,'');
function relationships(links) {
  return serializeXml(el('Relationships', { xmlns:'http://schemas.openxmlformats.org/package/2006/relationships' },
    links.map(([Id, type, Target]) => el('Relationship', { Id, Type:word+type, Target }))));
}
export function setText(n, value) {
  n.children = [txt(value)];
  if (/^\s|\s$/.test(value)) n.attrs['xml:space'] = 'preserve';
}
// 逆序写入，未命中的 run 和书签不移动，跨 run 标记继承首字符格式。
function replaceSpans(p, spans) {
  let nodes = runs(p);
  if (!nodes.length) {
    const t = el('w:t');
    p.children.push(el('w:r', {}, [t]));
    nodes = [t];
  }
  for (const s of [...spans].reverse()) {
    let offset = 0, inserted = false;
    for (const n of nodes) {
      const value = textOf(n), end = offset + value.length;
      if ((offset < s.end && end > s.start) || (!inserted && s.start === s.end && offset === s.start)) {
        setText(n, value.slice(0, Math.max(0,s.start-offset)) + (inserted ? '' : token(s.key)) + value.slice(Math.max(0,s.end-offset)));
        inserted = true;
      }
      offset = end;
    }
    check(inserted, 'BAD_SLOT', '字段定位失败，请重新检查段落。');
  }
}
function firstTextFormat(p) {
  const textRuns = all(p,'w:r').filter(r => child(r,'w:t'));
  return child(textRuns.find(r => textOf(r).trim()) || textRuns[0], 'w:rPr');
}
function prototype(p, numbering) {
  const props = child(p,'w:pPr');
  const fmt = firstTextFormat(p);
  const clean = el('w:p', {}, [...(props ? [structuredClone(props)] : []), el('w:r',{},fmt ? [structuredClone(fmt)] : [])]);
  walk(clean,n => {
    if (n.children) n.children = n.children.filter(c => !/^(?:w:(?:sectPr|drawing|pict|bookmark.*|t|object)|mc:AlternateContent)$/.test(c.name));
  });
  return { xml:serializeXml(clean), numbering };
}
function cleanPart(doc, approved, links, output, files, part) {
  const used = new Map();
  function prune(n) {
    if (n.imageId && !approved.has(n.imageId)) return false;
    if (['w:drawing','w:pict','mc:AlternateContent','v:shape','pic:pic'].includes(n.name)) {
      const refs = [];
      walk(n, c => { if (c.imageId) refs.push(c.imageId); });
      if (refs.length && !refs.some(id => approved.has(id)) && !all(n,'w:txbxContent').length && !all(n,'v:line').length) return false;
    }
    if (['a:blip','v:imagedata','asvg:svgBlip'].includes(n.name) && !n.imageId) return false;
    if (n.children) n.children = n.children.filter(prune);
    for (const attr of Object.keys(n.attrs || {})) {
      if (!/^r:|^o:relid$/.test(attr)) continue;
      const rid = n.attrs[attr], link = links.get(rid);
      if (link?.type === 'image' && approved.has(n.imageId)) {
        output.set(link.path, files.get(link.path));
        used.set(rid, link);
      } else if (link && supported.test(link.path) && typeOf(link.path) === link.type) used.set(rid, link);
      else {
        if (['w:headerReference','w:footerReference'].includes(n.name)) return false;
        delete n.attrs[attr];
      }
    }
    return true;
  }
  prune(doc);
  for (const [id, link] of links) {
    if (supported.test(link.path) && typeOf(link.path) === link.type) used.set(id,link);
  }
  if (used.size) output.set(relPath(part), relationships([...used].map(([id, link]) =>
    [id,link.type,posix.relative(posix.dirname(part),link.path)])));
}
function pack(parsed, docs) {
  const out = new Map();
  const approved = new Set(parsed.images.filter(i => i.keep === true && i.supported).map(i => i.id));
  const overrides = [];
  for (const [part,doc] of docs) {
    cleanPart(doc, approved, parsed.rels.get(part), out, parsed.files, part);
    overrides.push(el('Override',{ PartName:'/'+part, ContentType:content+types[typeOf(part)]+'+xml' }));
    out.set(part, serializeXml(doc));
  }
  const defaults = { rels:'application/vnd.openxmlformats-package.relationships+xml', xml:'application/xml' };
  for (const part of out.keys()) {
    if (!part.startsWith('word/media/')) continue;
    const ext = posix.extname(part).slice(1).toLowerCase();
    defaults[ext] = 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
  }
  out.set('_rels/.rels',relationships([['rId1','officeDocument',MAIN]]));
  out.set(TYPES,serializeXml(el('Types',{ xmlns:'http://schemas.openxmlformats.org/package/2006/content-types' },
    [...Object.entries(defaults).map(([Extension,ContentType]) => el('Default',{ Extension,ContentType })), ...overrides])));
  return writeZip(out);
}
// 仅提取文字属性。编号、坐标、颜色、字体指纹等格式数据不参与历史内容匹配。
function descriptiveAttribute(name,key,value) {
  if (name === 'w:bookmarkStart' && key === 'w:name' && /^GwtMark\d*$/.test(value)) return false;
  if (key.startsWith('xmlns') || key.startsWith('r:')) return false;
  if (key === 'w:val') return /^w:(?:name|alias|tag|tblCaption|tblDescription|description|caption|title|text|helpText|statusText)$/.test(name);
  return /^(?:\w+:)?(?:alt|descr|description|title|name|caption|tooltip|text|string|author|initials|docLocation)$/i.test(key);
}
function auditAttribute(value) {
  check(!fingerprints(value).length, 'RESIDUE', '文档属性中仍有历史日期、文号、联系方式或金额，请清理后重试。');
}
export function auditPackage(bytes, compiling = false) {
  const files = readZip(bytes);
  check([MAIN,TYPES,'_rels/.rels'].every(k => files.has(k)), 'INTEGRITY', '文档必要部件缺失。');
  const texts = [], anchors = new Map();
  for (const [part, data] of files) {
    if (/^word\/media\/[^/]+\.(png|jpe?g|gif|bmp)$/i.test(part)) continue;
    check(supported.test(part) || part === TYPES || /^(?:word\/)?_rels\/[^/]*\.rels$/.test(part), 'INTEGRITY', '文档含未许可部件。');
    const doc = parseXml(data);
    if (part === MAIN) check(child(child(doc,'w:document'),'w:body'), 'INTEGRITY','缺少正文结构。');
    if (part === TYPES) check(all(doc,'Override').some(n => n.attrs.PartName === '/'+MAIN), 'INTEGRITY','主文档内容类型缺失。');
    if (part === '_rels/.rels') check(all(doc,'Relationship').some(n => n.attrs.Target === MAIN && n.attrs.Type === word+'officeDocument'),'INTEGRITY','主文档关系缺失。');
    const isStory = story.test(part);
    const links = isStory && files.get(relPath(part));
    const ids = new Set(links ? all(parseXml(links),'Relationship').map(n=>n.attrs.Id) : []);
    walk(doc, (n, parents) => {
      check(!unsafeMarkup(n.name) && n.name !== '#comment', 'INTEGRITY', '仍有批注、修订或隐藏内容。');
      if (isStory && n.attrs) {
        for (const [key,id] of Object.entries(n.attrs)) {
          if (compiling && descriptiveAttribute(n.name,key,id)) {
            auditAttribute(id);
            texts.push(id);
          }
          if (/^r:|^o:relid$/.test(key)) check(ids.has(id), 'INTEGRITY','文档关系未解析。');
        }
      }
      if (n.name === 'w:t') check(story.test(part) && parents.some(a => a.name === 'w:p'), 'INTEGRITY','存在段落外文本。');
      if (n.name === 'Relationship') {
        const target = posix.normalize(posix.join(posix.dirname(posix.dirname(part)),n.attrs.Target));
        check(!n.attrs.TargetMode && files.has(target), 'INTEGRITY','存在失效或外部引用。');
      }
      if (n.name === 'w:p') {
        const value = logical(n);
        texts.push(value);
        for (const m of value.matchAll(/⟦GWT:(\w+)⟧/g)) {
          const k = part + ':' + m[1];
          anchors.set(k, (anchors.get(k) || 0) + 1);
        }
      }
    });
    const text = textOf(doc);
    const raw = data.toString('utf8') + '\n' + text;
    check(!/\{\{[^{}]*\}\}/.test(raw) && (compiling || !raw.includes('⟦GWT:')), 'UNRESOLVED', '仍有未填标记，请检查核对卡。');
    if (isStory) texts.push(text);
  }
  return { texts, anchors };
}
export function verifyBindings(anchors, bindings) {
  const expected = new Map();
  for (const { part, key } of bindings.anchors) {
    const id = part + ':' + key;
    expected.set(id, (expected.get(id) || 0)+1);
  }
  check(anchors.size === expected.size && [...expected].every(([k,v]) => anchors.get(k) === v), 'BAD_BINDINGS','槽位与母版不一致。');
}
function checkFlow(body, blocks) {
  check(body,'INVALID_DOCX','缺少正文结构。');
  const top = new Set(body.children);
  for (const b of blocks) if (b.disposition === 'FLOW') {
    check(top.has(b.node),'BAD_FLOW','正文区仅支持主文档内无分节符的普通段落。');
  }
  const byNode = new Map(blocks.map(b => [b.node,b]));
  let started = false, ended = false;
  for (const node of body.children) {
    const b = byNode.get(node);
    if (b?.disposition === 'FLOW') {
      check(!ended,'BAD_FLOW','正文区段落须连续排列，不能跨越表格或固定段落，请调整分段归属。');
      started = true;
    } else if (started && !ended) {
      if (b && (b.disposition === 'REMOVE' || flowSpacer(b))) continue;
      if (b || node.name === 'w:tbl' || all(node,'w:p').length) ended = true;
    }
  }
}
export function compileTemplate(parsed) {
  const { docs, blocks } = structuredClone({ docs:parsed.docs, blocks:parsed.blocks });
  checkFlow(child(child(docs.get(MAIN),'w:document'),'w:body'),blocks);
  // 样式显示名可由用户填写，沿用独立的敏感信息检查。
  for (const style of all(docs.get('word/styles.xml'),'w:style')) {
    const name = child(style,'w:name')?.attrs['w:val'];
    if (name) auditAttribute(name);
  }
  const fields = new Map(), anchors = [], styles = {}, deleted = new Set();
  let flow = false;
  for (const b of blocks) {
    const p = b.node;
    if (b.disposition === 'KEEP' || b.disposition === 'FLOW') {
      check(!b.text.includes('⟦GWT:'), 'BAD_BINDINGS','来样含内部标记，请先清理来样。');
    }
    check(['FIELD','KEEP','REMOVE','FLOW'].includes(b.disposition), 'REVIEW','请先处理所有待确认段落。');
    check(!b.readOnly || b.disposition === (b.role === 'label' ? 'KEEP' : 'REMOVE'), 'READ_ONLY','签字审核栏必须留空。');
    if (b.disposition === 'KEEP') continue;
    if (b.disposition === 'FIELD') {
      check(b.slots.length);
      for (const s of b.slots) {
        check(validKey(s.key));
        const previous = fields.get(s.key);
        const policy = humanOnly(s.key,s.label) || s.policy === 'user_only' || previous?.policy === 'user_only' ? 'user_only' : 'model';
        const kind = b.cell && previous ? previous.kind : s.kind;
        fields.set(s.key, { key:s.key, label:s.label, required:s.required || !!previous?.required, policy, kind });
        anchors.push({ key:s.key, part:b.part });
      }
      replaceSpans(p,b.slots);
      continue;
    }
    const hasContainer = all(p,'w:sectPr').length || all(p,'w:txbxContent').length || all(p,'w:drawing').length || all(p,'w:pict').length;
    if (b.disposition === 'FLOW') {
      // 正文中间的空分节段只保留版式，不充当正文原型或第二个锚点。
      const section = child(child(p,'w:pPr'),'w:sectPr');
      if (flow && section && !b.text.trim() && b.part === MAIN && !b.cell && !b.box && !all(p,'w:txbxContent').length) continue;
      check(b.part === MAIN && !b.cell && !b.box && !all(p,'w:sectPr').length && !all(p,'w:txbxContent').length,
        'BAD_FLOW','正文区仅支持主文档内无分节符的普通段落。');
      const role = /^h[1-3]$/.test(b.role) ? b.role : 'body';
      styles[role] ??= prototype(p, b.numbering);
      if (!flow) {
        flow = true;
        if (hasContainer) {
          check(!parsed.images.some(i=>i.keep && i.blockId===b.id), 'BAD_FLOW','正文首段含保留图片，请单独放置图片。');
        }
        anchors.push({ part:MAIN,key:'BODY_FLOW' });
        const fmt = firstTextFormat(p);
        const anchor = el('w:r',{},[...(fmt ? [fmt] : []),el('w:t',{},[txt(token('BODY_FLOW'))])]);
        p.children = [...p.children.filter(n => n.name === 'w:pPr'),anchor];
        continue;
      }
    }
    if (b.cell || hasContainer || b.box) {
      for (const t of runs(p)) setText(t,'');
      if (b.readOnly) p.children = p.children.filter(n => n.name === 'w:pPr');
    } else deleted.add(p);
  }
  for (const doc of docs.values()) walk(doc,n => {
    if (n.children) n.children = n.children.filter(c => !deleted.has(c));
  });
  check(anchors.length && fields.size <= 12, 'SLOT_COUNT','请设置至少一个槽位，可填字段最多 12 项。');
  check(docs.has('word/numbering.xml') || !Object.values(styles).some(s => s.numbering === 'auto'),
    'BAD_NUMBERING','自动编号定义缺失，请用 Word 重新保存来样。');
  if (flow) styles.body ??= prototype(el('w:p'), 'manual');
  const manifest = { fields:[...fields.values()], flow, maxHeadingLevel:flow ? (styles.h3 ? 3 : 2) : 0 };
  const bindings = { anchors }, prototypes = JSON.stringify(styles);
  const cleanDocx = pack(parsed,docs);
  check(cleanDocx.length <= MASTER_LIMIT, 'LIMIT','母版超过 5 MiB，请减少图片。');
  const { texts, anchors:found } = auditPackage(cleanDocx,true);
  verifyBindings(found,bindings);
  const contents = (texts.join('\n') + JSON.stringify(manifest)).replace(/\s/g,'');
  for (const fingerprint of parsed.historical) {
    check(!contents.includes(fingerprint), 'RESIDUE','检测到历史日期、文号、联系方式、金额或原句，请检查固定保留内容。');
  }
  return { cleanDocx, cleanHash:sha256(cleanDocx), manifest, bindings, prototypes,
    compileAudit:{ historicalResidue:0, unresolvedReviews:0, slotCount:anchors.length, sizeBytes:cleanDocx.length } };
}
