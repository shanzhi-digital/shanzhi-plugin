import { posix } from 'node:path';
import { check, sha256, MASTER_LIMIT, humanOnly, validKey } from './common.js';
import { el, txt, child, all, textOf, walk, serializeXml, parseXml } from './xml.js';
import { MAIN, TYPES, relPath, runs, logical, story, token, unsafeMarkup, supported, fingerprints, flowSpacer, normal } from './ooxml-parser.js';
import { writeZip, readZip } from './zip.js';
import { personIn } from './person.js';
import { continued } from './blocks.js';
import { judge } from './kept.js';
import { dropMarks, grantImages, keptMedia, linked, personal, plainFonts, plainNumbering, plainStyles, plainTheme, quoter } from './carry.js';
import { onlyLabels, openLabels } from './structure.js';
import { carryRefs, continuePages, footOf, handOver, layoutSettings, lendPages, mergeSection, oddEven, refsOf, sectionsOf, settleRefs, shownParts, shownRefs, takeClosing, takeOver, turnPage, turnsPage } from './settings.js';
import { createFormatter, sectionWidth, textWidth } from './format.js';
import { containers, graphicItems, graphics, hasRedLine, hasShape, isPicture, isPlainLine, isPosition, lineRuns, lostGraphics, typeShapes } from './graphics.js';
import { blankTest, dropHollow, closeGaps, closeUp, dropBlankPages, edged, markTail, separator, trimTail } from './tidy.js';
import { aimOf, alignImprint, areaWidths, blankLead, centerTitle, dropBreaks, fieldSpans, foldIndent, livePageNumber, markOf, numberingOf, removeTint, restart, setFirstLine, setProp, sortProps } from './adjust.js';

const word = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const content = 'application/vnd.openxmlformats-officedocument.';
const types = { document:'wordprocessingml.document.main', header:'wordprocessingml.header', footer:'wordprocessingml.footer',
  styles:'wordprocessingml.styles', numbering:'wordprocessingml.numbering', fontTable:'wordprocessingml.fontTable', theme:'theme' };
const SETTINGS = 'word/settings.xml';
const typeOf = part => posix.basename(part).replace(/\d*\.xml$/,'');
function relationships(links) {
  return serializeXml(el('Relationships', { xmlns:'http://schemas.openxmlformats.org/package/2006/relationships' },
    links.map(([Id, type, Target]) => el('Relationship', { Id, Type:word+type, Target }))));
}
export function setText(n, value) {
  n.children = [txt(value)];
  if (value !== value.trim()) n.attrs['xml:space'] = 'preserve';
}
// 逆序写入，未命中的 run 和书签不移动。跨 run 的标记继承首字符格式，开头只是一小截空格或零星几个字时，改用后面的主体文字。
function replaceSpans(p, spans) {
  // 行尾的不换行空格后面再跟普通空格时，预览会把落款的最后一个字挤到下一行。
  if (spans.some(s => /^(?:signer|date)/.test(s.key))) for (const t of runs(p).reverse()) {
    const text = textOf(t);
    setText(t,text.replace(/\s+$/,x => x.replace(/\u00a0/g,' ')));
    if (text.trim()) break;
  }
  // 落款和日期写在一段里、中间什么都没有的，来样靠名称正好占满一行才分成两行。名称长短一变就乱，明写换行。「单位名称：　　签署时间：　」是一行两栏，不算。
  const at = spans.find(s => /^signer/.test(s.key)), date = at && /^[^\s：:]+$/.test(logical(p).slice(at.start,at.end)) && spans.find(s => /^date/.test(s.key) && s.start === at.end);
  dropBreaks(p,spans);
  removeTint(p);
  let nodes = runs(p);
  if (!nodes.length) {
    const t = el('w:t');
    p.children.push(el('w:r', {}, [t]));
    nodes = [t];
  }
  for (const s of [...spans].reverse()) {
    let offset = 0;
    const hits = [];
    for (const n of nodes) {
      const value = textOf(n), end = offset + value.length;
      if ((offset < s.end && end > s.start) || (!hits.length && s.start === s.end && offset === s.start)) {
        const before = value.slice(0,Math.max(0,s.start-offset)), after = value.slice(Math.max(0,s.end-offset));
        const own = value.slice(before.length,value.length-after.length).trim();
        hits.push({n,before,after,length:own.length,han:own.match(/\p{Script=Han}/gu)?.length || 0});
      }
      offset = end;
    }
    // 「日期：」后面什么都没有时，字段接在最后一段文字的末尾。
    if (!hits.length && s.start === s.end && s.start === offset && nodes.length) hits.push({n:nodes.at(-1),before:textOf(nodes.at(-1)),after:'',length:0,han:0});
    check(hits.length, 'BAD_SLOT', '字段定位失败，请重新检查段落。');
    // 夹在中间的年份常用另一种字体，汉字够多时按汉字挑，别让几个数字定了整个标题的样子。
    // 版记里机关和日期的字号有时不一样，照字数多的那种。
    let list = hits;
    const owner = new Map(all(p,'w:r').flatMap(r => r.children.map(t => [t,r])));
    if (s.key === 'print_info') {
      const size = h => child(child(owner.get(h.n),'w:rPr'),'w:sz')?.attrs['w:val'], total = h => hits.filter(x => size(x) === size(h)).reduce((n,x) => n+x.length,0);
      const most = hits.reduce((a,b) => total(b) > total(a) ? b : a);
      list = hits.filter(h => size(h) === size(most));
    }
    const count = list.some(h => h.han > 3) ? 'han' : 'length', longest = Math.max(...list.map(h => h[count])), main = list.find(h => h[count]*3 >= longest);
    for (const h of hits) setText(h.n,h.before+(h === main ? token(s.key) : '')+h.after);
    // 挑中的只有数字时，它的汉字字体没有用过，常是西文字体，新填的「年月日」会显示不出来。照旁边汉字的来。
    const written = !main.han && hits.find(h => h.han), fonts = h => child(child(owner.get(h.n),'w:rPr'),'w:rFonts')?.attrs;
    if (written && fonts(main) && fonts(written)?.['w:eastAsia']) { delete fonts(main)['w:eastAsiaTheme']; fonts(main)['w:eastAsia'] = fonts(written)['w:eastAsia']; }
  }
  if (date) walk(p,r => {
    if (r.name === 'w:r') r.children = r.children.flatMap(t => {
      const i = t.name === 'w:t' ? textOf(t).indexOf(token(date.key)) : -1;
      return i < 0 ? [t] : [...(i ? [el('w:t',{},[txt(textOf(t).slice(0,i))])] : []),el('w:br'),el('w:t',{},[txt(textOf(t).slice(i))])];
    });
  });
  dropHollow(p);
  // 和固定文字混在一起的不动，那是版式的一部分。整段的底色铺在提示语下面，已经去掉。
  const written = new Set(nodes);
  for (const r of all(p,'w:r')) if (r.children.some(n => written.has(n)) && !textOf(r).replace(/⟦GWT:\w+⟧/g,'').trim()) removeTint(r);
}
function firstTextFormat(p) {
  const textRuns = all(p,'w:r').filter(r => child(r,'w:t'));
  return child(textRuns.find(r => textOf(r).trim()) || textRuns[0], 'w:rPr');
}
/**
 * 正文和标题的样板。level 是要去掉的自动编号：正文不编号，否则每段都会冒出「第几条」；下级标题的编号不能随上级重新开始时改为手写。
 * lead 是来样段首打的空格，换算成首行缩进。
 */
function prototype(p, numbering, run, { level, lead = 0, format, turned, unlink, upright, odd = [] } = {}) {
  const props = structuredClone(child(p,'w:pPr'));
  if (props && !turned) props.children = props.children.filter(n => n.name !== 'w:pageBreakBefore' || /^(?:0|false|off)$/.test(n.attrs['w:val']));
  const fmt = run ? child(run,'w:rPr') : firstTextFormat(p);
  const clean = el('w:p', {}, [...(props ? [props] : []), el('w:r',{},fmt ? [structuredClone(fmt)] : [])]);
  for (const n of all(clean,'w:rPr')) n.children = n.children.filter(c => !odd.includes(c.name));
  if (level) {
    setProp(clean,el('w:numPr',{},[el('w:ilvl',{'w:val':'0'}),el('w:numId',{'w:val':'0'})]));
    foldIndent(clean,level,format.size);
  }
  // 正文区只有居中的一两行、或「时间：」这样第一行顶在外面的栏目可照时，整篇正文不能跟着，改成首行空两个字。
  if (upright && format.align === 'center') setProp(clean,el('w:jc',{'w:val':'both'}));
  if (upright && format.first < 0) setProp(clean,el('w:ind',{'w:left':'0','w:leftChars':'0'}));
  if (lead || upright) setFirstLine(clean,upright ? format.size*40 : format.first+lead*format.size*20,format.size);
  if (props) sortProps(child(clean,'w:pPr'));
  // 样式里写着「和下一段排在一起」的，整篇正文会连成一块，挪到下一页去。
  if (unlink) setProp(clean,el('w:keepNext',{'w:val':'0'}));
  removeTint(clean);
  removeTint(child(clean,'w:r'));
  walk(clean,n => {
    if (n.children) n.children = n.children.filter(c => !/^(?:w:(?:sectPr|drawing|pict|bookmark.*|t|object)|mc:AlternateContent)$/.test(c.name));
  });
  return { xml:serializeXml(clean), numbering };
}
/** 只有图片、又都不保留的图形。图片里和线条、文本框组合在一起的不算。 */
function unwanted(n, approved) {
  const refs = [];
  walk(n,c => { if (c.imageId) refs.push(c.imageId); });
  return (refs.length > 0 && !hasShape(n) || isPicture(n)) && !refs.some(id => approved.has(id)) && !all(n,'w:txbxContent').length;
}
function cleanPart(doc, approved, links, output, media, docs, part, settings) {
  const used = new Map(), named = new Map();
  function prune(n) {
    if (n.imageId && !approved.has(n.imageId)) return false;
    if (['w:drawing','w:pict','mc:AlternateContent','v:shape','pic:pic'].includes(n.name)) {
      // 图片与线条组合在一起时只去掉图片，不连带删掉线条。
      if (unwanted(n,approved)) return false;
    }
    if (['a:blip','v:imagedata','asvg:svgBlip'].includes(n.name) && !n.imageId) return false;
    if (n.children) n.children = n.children.filter(prune);
    if (linked.test(n.name) && !Object.keys(n.attrs).some(key => key.startsWith('r:'))) return false;
    for (const attr of Object.keys(n.attrs || {})) {
      if (!/^r:|^o:relid$/.test(attr)) continue;
      const rid = n.attrs[attr], link = links.get(rid);
      if (link?.type === 'image' && approved.has(n.imageId)) {
        const file = media.get(link.path);
        output.set(file.path,file.bytes);
        // 关系编号有时就是原来的文件名，换成没有含义的。
        for (let i = named.size+1; !named.has(rid); i++) if (!links.has('GwtImage'+i)) named.set(rid,'GwtImage'+i);
        n.attrs[attr] = named.get(rid);
        used.set(named.get(rid),{...link,path:file.path});
      } else if (link && docs.has(link.path) && typeOf(link.path) === link.type) used.set(rid, link);
      else {
        if (linked.test(n.name)) return false;
        delete n.attrs[attr];
      }
    }
    return true;
  }
  prune(doc);
  // 图片做的项目符号，图去掉以后定义只剩空壳，不合规范。改用这一级自己写的符号。
  const bullets = child(doc,'w:numbering');
  if (bullets) {
    const hollow = bullets.children.filter(n => n.name === 'w:numPicBullet' && !child(n,'w:pict') && !child(n,'w:drawing')), ids = new Set(hollow.map(n => n.attrs['w:numPicBulletId']));
    bullets.children = bullets.children.filter(n => !hollow.includes(n));
    for (const level of all(bullets,'w:lvl')) level.children = level.children.filter(n => n.name !== 'w:lvlPicBulletId' || !ids.has(n.attrs['w:val']));
  }
  for (const [id, link] of links) {
    if (docs.has(link.path) && typeOf(link.path) === link.type) used.set(id,link);
  }
  const list = [...used].map(([id, link]) => [id,link.type,posix.relative(posix.dirname(part),link.path)]);
  if (part === MAIN && settings) {
    let id = 'GwtSettings';
    while (used.has(id)) id += '_';
    list.push([id,'settings',posix.basename(SETTINGS)]);
  }
  if (list.length) output.set(relPath(part), relationships(list));
}
function pack(parsed, docs, media, approved) {
  const out = new Map();
  const overrides = [];
  for (const [part,doc] of docs) {
    cleanPart(doc, approved, parsed.rels.get(part), out, media, docs, part, parsed.settings);
    overrides.push(el('Override',{ PartName:'/'+part, ContentType:content+types[typeOf(part)]+'+xml' }));
    out.set(part, serializeXml(doc));
  }
  if (parsed.settings) {
    out.set(SETTINGS,parsed.settings);
    overrides.push(el('Override',{ PartName:'/'+SETTINGS, ContentType:content+'wordprocessingml.settings+xml' }));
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
// 图形位置是数字，不参与历史文字比对。
function proseOf(doc) {
  let text = '';
  walk(doc,(n,parents) => {
    if (isPosition(parents.at(-1),n)) return false;
    if (n.name === '#text') text += n.value;
  });
  return text;
}
/** 列出整个文档包里各部件的浮动图形。 */
export function packageGraphics(bytes) {
  const found = [];
  for (const [part,data] of readZip(bytes)) {
    if (story.test(part)) found.push(...graphics(parseXml(data)).map(item => part+'|'+item));
  }
  return found;
}
function auditAttribute(value) {
  check(!fingerprints(value).length, 'RESIDUE', '文档属性中仍有历史日期、文号、联系方式或金额，请清理后重试。');
}
/**
 * carried 只在保存模板时给：media 是可以带走的图片，anchors 是各字段的位置。
 * 多查三样：图片只有勾选的那几张；没有留下编辑者，也没有丢了关系编号的空壳；每个字段都显示得出来。
 */
export function auditPackage(bytes, compiling = false, carried) {
  const files = readZip(bytes);
  check([MAIN,TYPES,'_rels/.rels'].every(k => files.has(k)), 'INTEGRITY', '文档必要部件缺失。');
  const texts = [], anchors = new Map(), allowed = new Map([...carried?.media.values() || []].map(file => [file.path,file.bytes]));
  for (const [part, data] of files) {
    if (/^word\/media\/[^/]+\.(png|jpe?g|gif|bmp)$/i.test(part)) {
      check(!carried || allowed.get(part)?.equals(data),'INTEGRITY','文档里有没勾选的图片。');
      continue;
    }
    if (part === SETTINGS) {
      check(layoutSettings(parseXml(data)) === data.toString('utf8'),'INTEGRITY','文档设置含未许可内容。');
      continue;
    }
    check(supported.test(part) || part === TYPES || /^(?:word\/)?_rels\/[^/]*\.rels$/.test(part), 'INTEGRITY', '文档含未许可部件。');
    const doc = parseXml(data);
    if (part === MAIN) {
      check(child(child(doc,'w:document'),'w:body'), 'INTEGRITY','缺少正文结构。');
      const shown = carried && shownParts(files,doc);
      check(!carried || carried.anchors.every(a => a.part === MAIN || shown.has(a.part)),'BAD_BINDINGS','有字段写在不会显示的页眉页脚里。');
    }
    if (part === TYPES) check(all(doc,'Override').some(n => n.attrs.PartName === '/'+MAIN), 'INTEGRITY','主文档内容类型缺失。');
    if (part === '_rels/.rels') check(all(doc,'Relationship').some(n => n.attrs.Target === MAIN && n.attrs.Type === word+'officeDocument'),'INTEGRITY','主文档关系缺失。');
    const isStory = story.test(part), described = isStory || part === 'word/numbering.xml';
    const targets = part.endsWith('.rels') ? all(doc,'Relationship').map(n => n.attrs.Id) : [];
    check(new Set(targets).size === targets.length,'INTEGRITY','文档关系编号重复。');
    const links = isStory && files.get(relPath(part));
    const ids = new Set(links ? all(parseXml(links),'Relationship').map(n=>n.attrs.Id) : []);
    walk(doc, (n, parents) => {
      check(!unsafeMarkup(n.name) && n.name !== '#comment', 'INTEGRITY', '仍有批注、修订或隐藏内容。');
      if (carried && isStory && n.attrs) check(!personal(n) && (!linked.test(n.name) || Object.keys(n.attrs).some(key => key.startsWith('r:'))),'INTEGRITY','文档里还留着编辑者信息，或者有失效的引用。');
      if (described && n.attrs) {
        for (const [key,id] of Object.entries(n.attrs)) {
          check(!/^\s*data:/i.test(id),'INTEGRITY','文档图形中仍有内嵌数据。');
          if (compiling && descriptiveAttribute(n.name,key,id)) {
            auditAttribute(id);
            texts.push(id);
          }
          if (isStory && /^r:|^o:relid$/.test(key)) check(ids.has(id), 'INTEGRITY','文档关系未解析。');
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
    const text = proseOf(doc);
    const raw = data.toString('utf8') + '\n' + text;
    check(!/\{\{[^{}]*\}\}/.test(raw) && (compiling || !raw.includes('⟦GWT:')), 'UNRESOLVED', '仍有未填标记，请检查核对卡。');
    if (isStory) texts.push(text);
  }
  return { texts, anchors };
}
/** 分节符常挂在正文最后一段上。先挪到紧跟着的空段落，正文就能照常替换。 */
function splitSections(docs, blocks) {
  const body = child(child(docs.get(MAIN),'w:document'),'w:body');
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i], props = child(b.node,'w:pPr'), section = child(props,'w:sectPr'), at = body.children.indexOf(b.node);
    if (b.disposition !== 'FLOW' || !section || !b.text.trim() || at < 0) continue;
    props.children = props.children.filter(n => n !== section);
    const node = el('w:p',{},[el('w:pPr',{},[section])]);
    body.children.splice(at+1,0,node);
    blocks.splice(i+1,0,{ id:b.id+'-section', node, part:MAIN, text:'', disposition:'FLOW', slots:[], role:'body' });
  }
}
/** 内容全部清除以后只剩空框的表格，当作旧附件一起拿掉。签批栏和画着版记线的不动。正文前面的只看三行以上的，一两行的多半是版头。返回正文前面拿掉几张。 */
function dropEmptied(docs, blocks) {
  const byNode = new Map(blocks.map(b => [b.node,b])), list = child(child(docs.get(MAIN),'w:document'),'w:body').children, after = list.findLastIndex(n => byNode.get(n)?.disposition === 'FLOW');
  let count = 0;
  for (const [i,table] of list.entries()) if (table.name === 'w:tbl' && (i > after || all(table,'w:tr').length > 2)) {
    const own = all(table,'w:p').map(p => byNode.get(p)).filter(b => b?.text.trim());
    if (!own.length || !own.every(b => b.disposition === 'REMOVE' && !b.readOnly) || all(table,'w:p').some(isPlainLine)) continue;
    for (const b of own) b.drop = true;
    // 里面还有空着等填的格子时，表格会留下，不提示。
    if (i < after && !all(table,'w:p').some(p => byNode.get(p)?.disposition === 'FIELD')) count++;
  }
  return count;
}
/** 版记排成表格的，「分送」「公开属性」这样整行清掉的不留空行。隔开它和下一行的线、它上面的线，交给下一行画。 */
function dropImprintRows(main, blocks) {
  const byNode = new Map(blocks.map(b => [b.node,b])), written = row => all(row,'w:p').map(p => byNode.get(p)).filter(b => b && (b.text.trim() || b.disposition === 'FIELD'));
  const drawn = (borders, name) => { const n = child(borders,name); return n && !['none','nil'].includes(n.attrs['w:val']) && n; }, cells = row => row.children.filter(n => n.name === 'w:tc');
  for (const table of all(main,'w:tbl')) if (all(table,'w:p').some(p => byNode.has(p) && byNode.get(p).disposition === 'FIELD' && imprinted(byNode.get(p)))) {
    const rows = table.children.filter(n => n.name === 'w:tr'), sides = child(child(table,'w:tblPr'),'w:tblBorders');
    for (const [i,row] of rows.entries()) {
      const next = rows[i+1], own = written(row);
      if (!next || !own.length || own.some(b => b.disposition !== 'REMOVE' || b.readOnly) || all(row,'w:vMerge').length) continue;
      const lost = child(child(cells(row)[0],'w:tcPr'),'w:tcBorders'), top = !i && drawn(sides,'w:top'), line = drawn(lost,'w:top') || top || drawn(lost,'w:bottom') || drawn(sides,'w:insideH');
      if (line) for (const cell of cells(next)) {
        let props = child(cell,'w:tcPr'), borders = child(props,'w:tcBorders');
        if (!props) cell.children.unshift(props = el('w:tcPr'));
        if (!borders) {
          const at = props.children.findIndex(n => ['w:shd','w:noWrap','w:tcMar','w:textDirection','w:tcFitText','w:vAlign','w:hideMark'].includes(n.name));
          props.children.splice(at < 0 ? props.children.length : at,0,borders = el('w:tcBorders'));
        }
        if (!drawn(borders,'w:top')) borders.children = [el('w:top',{...line.attrs}),...borders.children.filter(n => n.name !== 'w:top')];
      }
      table.children = table.children.filter(n => n !== row);
    }
  }
}
/** 用户整批清除的旧正文和旧附件，连同所在的表格从文档里拿掉。分节、保留的图片和签批栏留在原处。 */
function dropOld(docs, parsed, blocks) {
  const kept = new Set(parsed.images.filter(i => i.keep).map(i => i.blockId)), byNode = new Map(blocks.map(b => [b.node,b]));
  // 旧附件末尾的空段落常画着版记的上边线，或者带着边框，它属于后面留下的版记，不跟着附件走。
  let below = null;
  for (const b of [...blocks].reverse()) if (b.part === MAIN && !b.box) {
    if (b.text.trim()) below = b;
    else if (b.drop && below && below.disposition !== 'REMOVE' && (edged(child(b.node,'w:pPr')) || containers.some(key => all(b.node,key).length) && isPlainLine(b.node))) Object.assign(b,{disposition:'KEEP',drop:false});
  }
  const free = p => !kept.has(byNode.get(p).id) && !all(p,'w:sectPr').length;
  const old = p => { const b = byNode.get(p); return b.drop && b.disposition === 'REMOVE' && free(p); }, written = p => old(p) && byNode.get(p).text.trim();
  const body = child(child(docs.get(MAIN),'w:document'),'w:body');
  body.children = body.children.filter(n => {
    if (n.name !== 'w:p' && n.name !== 'w:tbl') return true;
    const own = all(n,'w:p').filter(p => byNode.has(p));
    // 表格里的空单元格和签字栏跟着整张表走。只清除了空白单元格的表格不算旧内容。
    return !(own.some(n.name === 'w:tbl' ? written : old) && own.every(p => old(p) || free(p) && byNode.get(p).disposition !== 'FIELD' && (!byNode.get(p).text.trim() || byNode.get(p).old && byNode.get(p).readOnly)));
  });
}
const shape = /^(?:wps:wsp|v:(?:line|shape|rect|roundrect|oval))$/;
const mm = 36000, twip = 635;
/**
 * 函的第一页页底有一条红线，来样里挂在第一页的某段正文上。换了正文以后它会跟着跑到后面，压在落款上。
 * 改挂到标题上面那条红线所在的段落，按国标离纸边 20 毫米定位。
 */
function anchorFooterLine(main, blocks) {
  const present = new Set(child(child(main,'w:document'),'w:body').children), own = blocks.filter(b => b.part === MAIN && !b.cell && !b.box && present.has(b.node));
  const paper = sectionsOf(main)[0], titled = own.findIndex(b => b.slots.some(s => s.key === 'title')), width = sectionWidth(paper)*twip, height = Number(child(paper,'w:pgSz')?.attrs['w:h'])*twip;
  const red = c => containers.includes(c.name) && isPlainLine(c) && hasRedLine(c), lines = b => b.node.children.filter(r => r.name === 'w:r').flatMap(run => run.children.filter(red).map(line => ({run,line})));
  const head = own.slice(0,Math.max(0,titled)).findLast(b => lines(b).length);
  if (!head || !height) return;
  const point = text => { const m = /^(-?[\d.]+)(pt|mm|cm|in)?$/.exec(text || ''); return m ? Number(m[1])*{pt:1,mm:72/25.4,cm:720/25.4,in:72}[m[2] || 'pt']*12700 : NaN; };
  // 老式画法的位置写在 from、to 里，WPS 存的写在 style 里。
  const styleOf = n => Object.fromEntries((n.attrs.style || '').split(';').filter(x => x.includes(':')).map(x => [x.slice(0,x.indexOf(':')).trim(),x.slice(x.indexOf(':')+1).trim()]));
  const ends = n => n.attrs.from && n.attrs.to;
  // 离所在段落多远。离得不到 1 厘米的是跟着那段文字的线，短线和方框也不是。
  const dropOf = line => {
    let found;
    walk(line,n => {
      if (found !== undefined || n.name === 'mc:Fallback') return false;
      const at = n.name === 'wp:anchor' && child(n,'wp:positionV'), size = at && child(n,'wp:extent')?.attrs, style = n.name === 'v:line' && styleOf(n);
      const [y,wide] = at && ['paragraph','line'].includes(at.attrs.relativeFrom) && Number(size?.cy) < 2*mm ? [Number(textOf(child(at,'wp:posOffset'))),Number(size.cx)]
        : style && /^(?:text|line)?$/.test(style['mso-position-vertical-relative'] || '') ? ends(n) ? [point(n.attrs.from.split(',')[1]),point(n.attrs.to.split(',')[0])-point(n.attrs.from.split(',')[0])] : [point(style['margin-top'] ?? style.top),point(style.width)] : [];
      if (y >= 10*mm && y < height && wide > width*0.8) found = y;
    });
    return found;
  };
  for (const b of own.slice(titled+1)) {
    const low = lines(b).map(x => ({...x,drop:dropOf(x.line)})).filter(x => x.drop !== undefined);
    for (const {run,line,drop} of low) {
      // 上下两条线的，保持原来的间距。
      const spot = Math.round(height-20*mm+drop-low[0].drop), points = String(Math.round(spot/1270)/10)+'pt';
      walk(line,n => {
        if (n.name === 'wp:positionV') Object.assign(n,{attrs:{...n.attrs,relativeFrom:'page'},children:[el('wp:posOffset',{},[txt(String(spot))])]});
        if (n.name !== 'v:line') return;
        const style = {...styleOf(n),'mso-position-vertical-relative':'page'};
        if (ends(n)) for (const key of ['from','to']) n.attrs[key] = n.attrs[key].replace(/,.*/,','+points);
        else style['margin-top'] = points;
        n.attrs.style = Object.entries(style).map(x => x.join(':')).join(';');
      });
      // 只搬线，同一处的文字留在原来的段落。
      run.children = run.children.filter(c => c !== line);
      const look = child(run,'w:rPr');
      head.node.children.push(el('w:r',{},[...(look ? [structuredClone(look)] : []),line]));
    }
    // 只看第一页：到第一处分页、分节为止。
    if (all(b.node,'w:sectPr').length || all(b.node,'w:br').some(n => n.attrs['w:type'] === 'page')) return;
  }
}
/**
 * 流程图框里的字清掉以后只剩箭头和空框，会堆在新正文后面，或者单独占一页。有箭头的才算，红线和用户勾选保留的图片不动。返回有没有去掉。
 * 正文以外的，只看连着的一段里从第一个到最后一个箭头、空框为止，后面的版记线不算在内。
 */
function dropCharts(main, blocks, approved) {
  const own = blocks.filter(b => b.part === MAIN && !b.cell && !b.box), written = new Set(blocks.filter(b => b.box && b.text.trim() && b.disposition !== 'REMOVE').map(b => b.node));
  const itemsOf = b => { const found = []; walk(b.node,n => { if (!containers.includes(n.name)) return; found.push(n); return false; }); return found.filter(c => hasShape(c) && !hasRedLine(c) && !all(c,'w:p').some(p => written.has(p))); };
  const pointed = c => ['a:headEnd','a:tailEnd'].some(name => all(c,name).some(n => !['none',undefined].includes(n.attrs.type))) || all(c,'v:stroke').some(n => ['startarrow','endarrow'].some(key => !['none',undefined].includes(n.attrs[key]))) || all(c,'a:prstGeom').some(n => /(?:Connector[2-5]|Arrow)$/.test(n.attrs.prst)) || all(c,'v:shape').some(n => /_t(?:13|6[6-9]|70)$/.test(n.attrs.type || ''));
  const groups = [own.filter(b => b.disposition === 'FLOW').map(itemsOf)];
  let open = null;
  for (const b of own) {
    if (b.disposition === 'FLOW' || b.disposition !== 'REMOVE' && b.text.trim()) { open = null; continue; }
    if (!open) groups.push(open = []);
    open.push(Object.assign(itemsOf(b),{host:b,used:all(b.node,'w:p').some(p => written.has(p))}));
  }
  const spare = new Set();
  const chart = new Set(groups.flatMap((list,i) => {
    const part = items => items.some(c => pointed(c) || all(c,'w:p').some(p => textOf(p).trim())), range = i ? list.slice(Math.max(0,list.findIndex(part)),list.findLastIndex(part)+1) : list, items = range.flat();
    // 框里的字留着的，整张图都不动。
    if (!items.some(pointed) || i && list.some(x => x.used)) return [];
    // 图占的空行一起收走，否则正文前面空出一大片。
    if (i) for (const x of range) spare.add(x.host);
    return items.filter(c => !holdsImage(c,approved));
  }));
  for (const b of own) walk(b.node,n => { if (n.children) n.children = n.children.filter(c => !chart.has(c)); });
  const body = child(child(main,'w:document'),'w:body'), gone = new Set([...spare].filter(b => !b.text.trim() && !all(b.node,'w:sectPr').length && !all(b.node,'w:br').length && !containers.some(name => all(b.node,name).length)).map(b => b.node));
  body.children = body.children.filter(n => !gone.has(n));
  return chart.size > 0;
}
// 里面有用户勾选保留的图片。
const holdsImage = (c, approved) => { let kept = false; walk(c,n => { if (n.imageId && approved.has(n.imageId)) kept = true; }); return kept; };
/** 正文里让人打勾的小方框，常是画上去的空文本框。旧正文换掉以后没有了用处，留着会堆在新正文后面。 */
function dropTicks(blocks) {
  const size = text => { const m = /^([\d.]+)(pt|mm|cm|in)?$/.exec(text || ''); return m ? Number(m[1])*{pt:1,mm:72/25.4,cm:720/25.4,in:72}[m[2] || 'pt'] : NaN; };
  const tick = c => {
    const sizes = [];
    walk(c,n => {
      if (n.name === 'wp:extent') sizes.push(Number(n.attrs.cx)/12700,Number(n.attrs.cy)/12700);
      else if (shape.test(n.name) && n.name !== 'wps:wsp') for (const key of ['width','height']) sizes.push(size(new RegExp('(?:^|;)\\s*'+key+':([^;]+)').exec(n.attrs.style || '')?.[1].trim()));
    });
    return sizes.length > 0 && sizes.every(v => v > 0 && v <= 24) && !textOf(c).trim() && !isPlainLine(c) && hasShape(c);
  };
  for (const b of blocks) if (b.disposition === 'FLOW' && !b.cell && !b.box && b.text.trim()) walk(b.node,n => { if (n.children) n.children = n.children.filter(c => !containers.includes(c.name) || !tick(c)); });
}
/** 清掉一段文字。跟着文字的勾选框有的是用符号字体写的，一起清；本来就只有勾选框的格子不动。 */
function clear(p, b) {
  for (const t of runs(p)) setText(t,'');
  if (b.text.trim()) walk(p,n => { if (n.name === 'w:txbxContent') return false; if (n.name === 'w:r') n.children = n.children.filter(c => c.name !== 'w:sym'); });
}
const imprinted = b => b.disposition === 'FIELD' ? b.slots.some(s => /^(?:cc|print_info)$/.test(s.key)) : /^(?:cc|print_info)$/.test(b.role);
/** 版记、回执这些收尾内容的文字全部清除、后面也没有别的内容时，画的线没有了用处，留着会单独占一页。版记还在的，紧跟着它的那条线是版记的下边线，留着。 */
function dropBareLines(main, blocks) {
  const own = blocks.filter(b => b.part === MAIN && !b.box), last = own.findLastIndex(b => b.text.trim() && b.disposition !== 'REMOVE');
  if (!own.some(b => b.disposition === 'FLOW')) return;
  const body = child(child(main,'w:document'),'w:body');
  const rest = own.slice(last+1), end = rest.findLastIndex(b => b.text.trim()), gone = new Set();
  const under = last >= 0 && imprinted(own[last]) && rest.slice(0,rest[0]?.text.trim() ? 1 : 2).find(b => isPlainLine(b.node) || separator(b.node));
  for (const b of rest.slice(0,end+1)) if (b !== under && !b.cell && !b.readOnly) {
    if (isPlainLine(b.node)) walk(b.node,n => { if (n.children) n.children = n.children.filter(c => !containers.includes(c.name) || hasRedLine(c)); });
    else if (separator(b.node)) gone.add(b.node);
  }
  body.children = body.children.filter(n => !gone.has(n));
}
/** 批注框里的文字已由用户清除、也没有要保留的图片时，连框拿掉，免得空框盖在标题和正文上。同一段里的其他图形和签批栏不动。 */
function dropCleared(parsed, blocks) {
  const kept = new Set(parsed.images.filter(i => i.keep).map(i => i.id)), byNode = new Map(blocks.map(b => [b.node,b]));
  const cleared = box => {
    const inside = all(box,'w:txbxContent').flatMap(n => all(n,'w:p')), written = inside.filter(p => byNode.get(p)?.text.trim());
    let picture = false;
    walk(box,n => { picture ||= kept.has(n.imageId); });
    return !picture && written.length > 0 && written.every(p => byNode.get(p).disposition === 'REMOVE' && !byNode.get(p).readOnly);
  };
  // 和红线组合在一起的，只拿掉文本框那一个形状。批注的引线、流程图的箭头跟着框一起拿掉。
  for (const b of blocks) if (b.part === MAIN && !b.box) walk(b.node,n => {
    if (n.children) n.children = n.children.filter(c => !(containers.includes(c.name) && !hasRedLine(c) || shape.test(c.name)) || !cleared(c));
  });
}
/** 标题所在的几段：第一段填新标题，其余是它的后续行。 */
function titleLines(blocks) {
  const own = blocks.filter(b => b.part === MAIN && !b.cell && !b.box && b.text.trim()), at = own.findIndex(b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title')), rest = own.slice(at+1);
  const end = rest.findIndex(b => continued(b) !== 'title');
  return at < 0 ? [] : [own[at],...rest.slice(0,end < 0 ? rest.length : end)];
}
/** 附注认成好几段时只留一处填写，否则同一句话会在成品里重复出现。用户自己写的标记不动。 */
function singleNote(blocks) {
  const own = blocks.filter(b => b.part === MAIN && !b.cell && !b.given && b.disposition === 'FIELD' && b.slots.length === 1 && b.slots[0].key === 'note');
  const best = own.find(b => /公开/.test(b.text)) || own[0];
  for (const b of own) if (b !== best) Object.assign(b,{disposition:'REMOVE',slots:[]});
}
/** 样板那一截带着下划线、斜体、字距、颜色，同级的文字多数却没有的，是填空或强调，不能让整篇都带上。返回要去掉的几项。 */
function oddMarks(run, blocks) {
  const own = r => child(r,'w:rPr'), texts = blocks.flatMap(b => all(b.node,'w:r')).map(r => ({r,n:textOf(r).replace(/\s/g,'').length})), total = texts.reduce((n,x) => n+x.n,0);
  return ['w:u','w:i','w:iCs','w:strike','w:caps','w:w','w:spacing','w:color'].filter(name => {
    const mark = child(own(run),name), alike = r => { const n = child(own(r),name); return n && n.attrs['w:val'] === mark.attrs['w:val']; };
    return mark && texts.reduce((n,x) => n+(alike(x.r) ? x.n : 0),0) < total*0.6;
  });
}
const looks = (f,lead) => [f.align,f.size,f.bold,f.red,f.font,f.line,Math.round(f.indent/20+lead*f.size)].join('|');
// 段首的空格和制表符当作缩进。只差半个字的是手误，空得太多的是在摆位置，自动编号后面的只是和编号隔开，都不算。
const leading = (b,f) => { const n = blankLead(b)+f.tabs*21/f.size; return f.align === 'left' && b.numbering !== 'auto' && n >= 1 && n < 6.5 ? Math.round(n) : 0; };
/**
 * 正文和各级标题各选一段作样板。取多数段落的样子，不取第一段：
 * 正文区开头常夹着居中的单位、日期或开头加粗的一句，照抄会让整篇跟着变样。
 */
export function flowSamples(blocks, stylesDoc) {
  const { paragraph } = createFormatter(stylesDoc), groups = {}, flow = blocks.filter(b => b.disposition === 'FLOW' && b.text.trim());
  // 附件说明的各项按「附件：」后面对齐，不是标题的样子。
  const listing = flow.findIndex(b => /^\s*附\s*件\s*[：:]/.test(b.text)), after = listing < 0 ? -1 : flow.findIndex((b,i) => i > listing && !/^\s*\d{1,2}\s*[.．、]/.test(b.text));
  for (const b of flow.filter((_,i) => listing < 1 || i < listing || after > 0 && i >= after)) {
    const role = /^h[1-3]$/.test(b.role) ? b.role : 'body', format = paragraph(b.node), length = b.text.trim().length;
    // 「（一）加强领导。各单位要……」一类的段落，标题只是开头一截，后面是正文的样子。
    const heading = role !== 'body' && length <= 40;
    const lead = leading(b,format), sample = { block:b, format, run:format.run, lead };
    const add = (key,weight) => {
      const group = (groups[key] ??= new Map()), id = looks(format,lead)+'|'+b.numbering, found = group.get(id);
      if (found) found.weight += weight;
      else group.set(id,{...sample,weight,plain:[format.align,format.size,format.bold].join('|')});
    };
    if (role === 'body') add('body',Math.min(length,200));
    else if (heading) add(role,1);
    else { add('long_'+role,1); add('spare',Math.min(length,200)); }
  }
  // 先按对齐、字号、加粗定出多数，再从中挑字体、行距、缩进也最常见的一种。
  const top = key => {
    if (!groups[key]) return;
    const list = [...groups[key].values()].sort((a,b) => b.weight-a.weight), sums = new Map(), total = x => sums.get(x.plain);
    for (const x of list) sums.set(x.plain,(sums.get(x.plain) || 0)+x.weight);
    let best = list.reduce((a,b) => total(b) > total(a) ? b : a);
    // 加粗的和不加粗的正文差不多一样多时，加粗的是强调。居中的是封面和小标题，整篇正文不能跟着居中。
    const plain = key === 'body' && (best.format.align === 'center' ? list.find(x => x.format.align !== 'center') : best.format.bold && list.find(x => !x.format.bold && x.format.align === best.format.align && total(x)*2 > total(best)));
    if (plain) best = plain;
    return {...best,total:total(best)};
  };
  // 正文多数带编号时，剩下的普通段落往往是居中的章名或提示语，不能当样板。
  const body = top('body'), spare = top('spare');
  const samples = { body:!body || spare?.total > body.total*2 ? spare : body };
  // 让人填写的来样里，一段话常被拆成几行，后面的续行没有缩进、字数却更多。正文第一段空了两个字的，照第一段。
  // 带编号的长段落有时整篇顶格，也照第一段。
  const inset = x => x.format.first > 0 || x.lead > 0, picked = samples.body, opening = flow.find(b => !/^h[1-3]$/.test(b.role) && paragraph(b.node).align === 'left');
  if (picked && opening && !inset(picked) && picked.format.left <= 0 && [picked.block,opening].every(b => b.numbering !== 'auto')) {
    const format = paragraph(opening.node), own = groups.body?.get(looks(format,leading(opening,format))+'|'+opening.numbering);
    // 顶格的多出太多时，是第一段例外，不是续行。
    if (own && inset(own) && own.plain === picked.plain && (samples.body === spare || picked.weight <= own.weight*6)) samples.body = {...own,total:picked.total};
  }
  // 正文只有几个短条目时，借附件说明或条目的样子，总好过没有字号和缩进。
  if (!samples.body) {
    const block = flow[listing] || flow.find(b => paragraph(b.node).align !== 'center'), format = block && paragraph(block.node);
    if (block) samples.body = { block, format, run:format.run, lead:leading(block,format) };
  }
  for (const role of ['h1','h2','h3']) {
    // 多数标题后面接着正文、个别居中的一行，常是表名图名。
    const long = top('long_'+role), short = top(role);
    samples[role] = short && !(short.format.align === 'center' && long?.format.align !== 'center' && long?.total > short.total*2) ? short : long && {...long,run:null};
  }
  return samples;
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
  for (const doc of docs.values()) dropMarks(doc);
  const media = keptMedia(parsed), wanted = parsed.images.filter(i => i.keep === true && i.supported), approved = new Set(wanted.filter(i => media.has(i.path)).map(i => i.id));
  grantImages(docs,parsed,approved);
  const quoted = quoter((parsed.base || []).map(b => b.original ?? b.text).join('\n'));
  plainStyles(docs,quoted);
  plainTheme(docs);
  singleNote(blocks);
  const emptied = blocks.some(b => b.disposition === 'FLOW') && dropEmptied(docs,blocks);
  splitSections(docs,blocks);
  checkFlow(child(child(docs.get(MAIN),'w:document'),'w:body'),blocks);
  const fields = new Map(), given = [], anchors = [], styles = {}, was = {}, deleted = new Set();
  // 要在清空段落之前取样。正文没有普通段落时借用长标题段，编号按手写处理。
  const stylesDoc = docs.get('word/styles.xml'), numberingDoc = docs.get('word/numbering.xml'), samples = flowSamples(blocks,stylesDoc);
  const { setting } = createFormatter(stylesDoc);
  let above = null;
  for (const [role,sample] of Object.entries(samples)) if (sample) {
    const { block, run, lead, format } = sample, level = block.numbering === 'auto' && numberingOf(block.node,stylesDoc,numberingDoc);
    // 下级标题要跟着上级重新从一数起，只有同一个多级列表才做得到。
    const follows = level && role !== 'body' && (!level.lvl || !above || above.level?.numId === level.numId && above.level.level < level.level);
    if (follows) restart(level);
    // 段前分页写在段落上的，只有多数同级标题都这样写才算样子。
    const alike = blocks.filter(b => b.disposition === 'FLOW' && b.text.trim() && b.role === role), turned = role !== 'body' && alike.filter(b => child(child(b.node,'w:pPr'),'w:pageBreakBefore')).length*2 > alike.length;
    styles[role] = prototype(block.node,follows ? 'auto' : 'manual',run,{ level:!follows && level, lead, format, turned, unlink:role === 'body' && !!setting(block.node,'w:keepNext'), upright:role === 'body' && (format.align === 'center' || format.first <= -20*format.size && block.numbering !== 'auto' && block.text.trim().length <= 40), odd:run ? oddMarks(run,blocks.filter(b => b.disposition === 'FLOW' && (role === 'body' ? !/^h[1-3]$/.test(b.role) : b.role === role))) : [] });
    const mark = !level && markOf(role,block.text);
    if (mark) styles[role].mark = mark;
    if (role !== 'body') above = { level:follows && level };
  }
  // 来样的附件说明前面没有空行时，成品也不空。
  const listing = blocks.findIndex(b => b.disposition === 'FLOW' && /^\s*附\s*件\s*[：:]/.test(b.text));
  if (styles.body && listing > 0 && blocks[listing-1].text.trim()) styles.body.gap = false;
  // 签批栏里的图形按规定清空，正文首段只保留排版线条，其余图形都要在母版里原样找到。
  const exempt = new Set(blocks.filter(b => b.readOnly).map(b => b.node)), expected = [], notes = [];
  if (wanted.length > approved.size) notes.push('有 '+(wanted.length-approved.size)+' 张图片的内容读不出来，没法去掉里面的附带信息，所以没有保留。需要时请在 Word 里另存成 PNG 再插入');
  if (emptied) notes.push('正文前面有 '+emptied+' 张表格的内容全部清除了，空表格没有放进模板。需要这张表格时，请把里面的栏目名设为固定保留');
  const byNode = new Map(blocks.map(b => [b.node,b]));
  let flow = false, inside = 0;
  const beside = [], unmerged = [];
  // 红线画在页眉里时位置是固定的，标题上面的旧文字清掉后要留着空行，否则标题上移会压到线上。
  const pinned = [...docs].some(([part,doc]) => part !== MAIN && story.test(part) && /header/.test(part) && hasRedLine(doc));
  const titled = Math.max(0,blocks.findIndex(b => b.slots.some(s => s.key === 'title')));
  // 红头是浮动文本框的也一样，它下面的旧文字清掉后文号上移，会被文本框盖住。
  const floats = blocks.slice(0,titled).findIndex(b => b.part === MAIN && !b.cell && !b.box && b.disposition !== 'REMOVE' && all(b.node,'w:txbxContent').some(n => textOf(n).trim()) && (all(b.node,'wp:anchor').length || all(b.node,'v:rect').concat(all(b.node,'v:shape')).some(n => /position:absolute/.test(n.attrs.style || ''))) && blocks.some(x => x.box && x.disposition !== 'REMOVE' && x.text.trim() && all(b.node,'w:p').includes(x.node)));
  const upper = new Set(pinned ? blocks.slice(0,titled) : floats >= 0 ? blocks.slice(floats+1,titled) : []);
  const live = new Set([...docs].filter(([,doc]) => ['w:fldSimple','w:instrText'].some(name => all(doc,name).length)).map(([part]) => part));
  const main = docs.get(MAIN), blank = blankTest(docs.get('word/styles.xml')), own = n => n.name === 'w:tbl' ? all(n,'w:p') : [n];
  carryRefs(sectionsOf(main));
  // 哪几节原来有字。旧目录的字在读取时就去掉了。
  const worded = new Set();
  let words = false;
  walk(main,n => {
    const b = byNode.get(n);
    if (b && !b.box && (b.toc || b.text.trim())) words = true;
    if (n.name === 'w:sectPr') { if (words) worded.add(n); words = false; }
  });
  // 几百处分节常共用一个页眉，看过的先记着，页眉页脚的内容变了再重看。
  const known = new Map(), once = (key, look) => { if (!known.has(key)) known.set(key,look()); return known.get(key); };
  // 页脚里有会变的页码，或者像页码的数字。
  const numbered = id => once('页码 '+id,() => {
    const doc = docs.get(parsed.rels.get(MAIN)?.get(id)?.path);
    return !!doc && (['w:fldSimple','w:instrText'].some(name => all(doc,name).some(n => /\bPAGE\b/.test(n.attrs['w:instr'] || textOf(n)))) || all(doc,'w:p').some(p => /^[\s—–―-]*\d+[\s—–―-]*$/.test(logical(p))));
  });
  // 标题是不是就在这一节里。封面另有一节时，正文第一页照常显示页码。
  let titleHost;
  const heading = section => {
    const list = child(child(main,'w:document'),'w:body').children, title = titles[0]?.node;
    titleHost ??= list.find(n => n === title || all(n,'w:p').includes(title));
    const end = list.findIndex(n => n === section || child(child(n,'w:pPr'),'w:sectPr') === section), start = list.findLastIndex((n,i) => i < end && child(child(n,'w:pPr'),'w:sectPr'));
    return start < 0 || list.slice(start+1,end+1).includes(titleHost);
  };
  const even = oddEven(parsed.settings), partOf = id => parsed.rels.get(MAIN)?.get(id)?.path;
  // 页眉页脚里不能丢的内容：字段、保留的文字和勾选的图片。只有页码的，或者空着的，返回空串。
  const matter = id => once('内容 '+id,() => {
    const doc = docs.get(partOf(id)), here = blocks.filter(b => b.part === partOf(id)), images = [];
    if (doc) walk(doc,n => { if (approved.has(n.imageId)) for (const id of Object.values(n.imageIds)) images.push(parsed.images.find(i => i.id === id).path); });
    return images.length || here.some(b => b.disposition === 'FIELD' || b.disposition === 'KEEP' && b.role !== 'page' && b.text.trim()) ? here.filter(b => b.role !== 'page').map(b => logical(b.node).trim()).concat(images).join('\n') : '';
  });
  /** 整理完以后，各节的页眉页脚里会显示哪些不能丢的内容。有字段的另记一条「第一页就看得到」：正文写得短，后面几页不一定有。 */
  const showing = sections => {
    const copies = sections.map(s => ({...s})), fielded = id => blocks.some(b => b.part === partOf(id) && b.disposition === 'FIELD');
    settleRefs(copies,numbered);
    const shown = shownRefs(copies,even), opening = shownRefs(copies,even,true);
    return copies.map(s => [...shown.get(s).map(matter),...opening.get(s).map(id => once('首页 '+id,() => fielded(id) ? '首页 '+matter(id) : ''))].filter(Boolean));
  };
  /** 还有内容的几节。 */
  const lively = () => {
    const found = new Set();
    let full = false;
    for (const n of child(child(main,'w:document'),'w:body').children) {
      const section = n.name === 'w:sectPr' ? n : child(child(n,'w:pPr'),'w:sectPr');
      if (n.name === 'w:tbl' || n.name === 'w:p' && !blank(n)) full = true;
      if (!section) continue;
      if (full) found.add(section);
      full = false;
    }
    return found;
  };
  /** 去掉 section 这处分节。页眉页脚里不能丢的内容会跟着丢时，退回原样，返回 false。 */
  const safely = (section, act) => {
    const sections = sectionsOf(main);
    if (refsOf(section) === refsOf(sections[sections.indexOf(section)+1])) return act(sections);
    const was = sections.map(s => [s,s.children,s.at]), before = showing(sections);
    if (!act(sections)) return false;
    const after = new Set(showing(sections.filter(s => s !== section)).flat()), gone = before.map(list => list.some(x => !after.has(x)));
    if (!gone.includes(true)) return true;
    const alive = lively();
    if (!sections.some((s,i) => gone[i] && alive.has(s))) return true;
    for (const [s,children,at] of was) Object.assign(s,{children,at});
    return false;
  };
  const merge = (section, borrow) => safely(section,sections => mergeSection(sections,section,numbered,borrow,heading(section)));
  // 第一页本来就不显示页码的，起始页码多半是给后面附件写的。
  check(sectionsOf(main).length <= 1000,'LIMIT','来样里有 '+sectionsOf(main).length+' 处分节，超过上限 1000 处。请在 Word 中删掉不需要的分节符，另存后再导入。');
  const lead = sectionsOf(main)[0], opening = numbered(footOf(lead)) ? child(lead,'w:pgNumType')?.attrs['w:start'] : undefined;
  const tail = markTail(main,blank,n => byNode.get(n)?.disposition === 'FLOW',n => own(n).some(p => byNode.get(p)?.drop),n => own(n).some(p => byNode.get(p)?.disposition === 'FIELD'));
  const { paragraph } = createFormatter(stylesDoc);
  // 标题的样子要在清空以前量好，几行标题一起看。
  const titles = titleLines(blocks), placedAt = key => blocks.find(b => b.part === MAIN && !b.cell && !b.box && b.disposition === 'FIELD' && b.slots.length === 1 && b.slots[0].key === key);
  // 标题拆成几行、只有头一行画着下划线或压了字距的，新标题不照着来。
  const opener = titles.length > 1 && all(titles[0].node,'w:r').find(r => textOf(r).trim()), odd = opener ? oddMarks(opener,titles) : [];
  if (odd.length) for (const own of all(titles[0].node,'w:rPr')) own.children = own.children.filter(n => !odd.includes(n.name));
  const aim = aimOf(placedAt('signer'),placedAt('date'),createFormatter(stylesDoc),placedAt('signer') ? areaWidths(main)(placedAt('signer').node) : 0);
  // 目录在下一步就会拿掉，先记下标题和正文之间原来有哪些段落。
  const area = child(child(main,'w:document'),'w:body'), before = [...area.children];
  dropOld(docs,parsed,blocks);
  dropImprintRows(main,blocks);
  for (const doc of docs.values()) typeShapes(doc);
  dropTicks(blocks);
  if (dropCharts(main,blocks,approved)) notes.push('来样里的流程图没有保留，需要时请在成品里重新插入');
  dropCleared(parsed,blocks);
  anchorFooterLine(main,blocks);
  dropBareLines(main,blocks);
  const placed = new Map([...docs].filter(([part]) => story.test(part)).map(([part,doc]) => [part,graphicItems(doc)]));
  let touched = false;
  for (const b of blocks) {
    const p = b.node;
    if (touched) known.clear();
    touched = b.part !== MAIN;
    if (b.disposition === 'KEEP' || b.disposition === 'FLOW') {
      check(!b.text.includes('⟦GWT:'), 'BAD_BINDINGS','来样含内部标记，请先清理来样。');
    }
    check(['FIELD','KEEP','REMOVE','FLOW'].includes(b.disposition), 'REVIEW','请先处理所有待确认段落。');
    check(!b.readOnly || b.disposition === (b.role === 'label' ? 'KEEP' : 'REMOVE'), 'READ_ONLY','签字审核栏必须留空。');
    if (b.disposition === 'KEEP') {
      // 页脚里已经有会变的页码时，旁边写死的数字不是页码，不动。
      if (b.role === 'page' && !live.has(b.part)) livePageNumber(p);
      const column = personIn(b.text);
      check(!column,'RESIDUE','固定保留的「'+column+'」后面还有具体姓名，请改为字段或清除。');
      // 签批栏已经清空，页码和红头在识别时逐一核对过。
      if (!b.readOnly && b.role !== 'page' && !(b.role === 'red_head' && b.text.trim().length <= 40 && !/[。；;！!？?]/.test(b.text))) {
        const {problem,ask} = judge(b.text,b.role === 'label');
        check(!problem,'RESIDUE','固定保留的文字不能留在模板里：'+problem+'。请改为字段或清除。固定保留只适合红头、栏目名和单位名称。');
        beside.push(...ask);
      }
      continue;
    }
    if (b.disposition === 'FIELD') {
      check(b.slots.length);
      const spans = fieldSpans(b);
      // 字段以外的文字也会留在母版里。
      const rest = [...spans].reverse().reduce((text,s) => text.slice(0,s.start)+'_'+text.slice(s.end),b.text), column = personIn(rest);
      check(!column,'RESIDUE','「'+column+'」后面还有具体姓名，会留在模板里。请在来样中把姓名换成 {{'+column+'}} 后重新导入，或清除这一段。');
      // 自动认出的字段，旁边只能留下栏目名。来样里自己写的标记，旁边的文字由用户核对。
      check(b.given || onlyLabels(rest) || openLabels(rest),'RESIDUE','有一处字段旁边留着来样的原文，请把这一段整段设为字段或清除。');
      const {problem,ask} = judge(rest,true);
      check(!problem,'RESIDUE','字段旁边的文字会留在模板里：'+problem+'。请在来样中改好后重新导入，或清除这一段。');
      beside.push(...ask);
      for (const s of b.slots) {
        check(!personIn(s.label) && !judge(s.label,true).problem,'RESIDUE','字段名里有具体姓名，请改成栏目名称。');
        check(validKey(s.key));
        anchors.push({ key:s.key, part:b.part });
        given.push({ s, part:b.part, cell:b.cell });
      }
      if (b.part === MAIN && !b.box) for (const s of spans) was[s.key] = Math.max(was[s.key] || 0,textWidth(b.text.slice(s.start,s.end),1)/20);
      const imprint = b.part === MAIN && !b.box && spans.length === 1 && spans[0].key === 'print_info' && !rest.replace('_','').trim();
      const host = imprint ? alignImprint(b,paragraph,main,n => byNode.get(n)?.disposition === 'REMOVE' && byNode.get(n).text.trim()) : p;
      if (host === p) replaceSpans(p,spans);
      else replaceSpans(host,[{key:'print_info',start:0,end:logical(host).length}]);
      const lines = spans[0].key === 'title' && b.part === MAIN && !b.box && !b.cell ? titles : [];
      if (lines[0] === b) centerTitle(lines,paragraph,areaWidths(main)(p));
      continue;
    }
    let hasContainer = all(p,'w:sectPr').length || all(p,'w:txbxContent').length || all(p,'w:drawing').length || all(p,'w:pict').length;
    // 正文里不保留的图片，连所在的段落一起去掉，否则每张图都会在正文后面留一个空行。标题以上的留着位置，方便补红头。
    if (flow && hasContainer && !b.cell && !b.box && !all(p,'w:sectPr').length && !all(p,'w:object').length && !all(p,'w:br').some(n => n.attrs['w:type'] === 'page')) {
      let kept = false;
      walk(p,n => { if (!containers.includes(n.name)) return; kept ||= !unwanted(n,approved); return false; });
      if (!kept) hasContainer = false;
    }
    if (b.disposition === 'FLOW') {
      // 正文中间的空分节段不充当正文原型或第二个锚点。能并入下一节就并入，否则落款总会另起一页。
      const props = child(p,'w:pPr'), section = child(props,'w:sectPr');
      if (flow && section && !b.text.trim() && b.part === MAIN && !b.cell && !b.box && !all(p,'w:txbxContent').length) {
        if (merge(section)) {
          props.children = props.children.filter(n => n !== section);
          if (!all(p,'w:drawing').length && !all(p,'w:pict').length) deleted.add(p);
        } else unmerged.push(p);
        continue;
      }
      const boxes = all(p,'w:txbxContent').flatMap(n => all(n,'w:p'));
      check(b.part === MAIN && !b.cell && !b.box && !all(p,'w:sectPr').length, 'BAD_FLOW','正文区仅支持主文档内无分节符的普通段落。');
      check(!boxes.some(n => textOf(n).trim()), 'BAD_FLOW','正文段落上有文本框，请清除框里的文字，或在 Word 中把文本框移到单独的空段落。');
      if (flow && hasContainer && (all(p,'wp:anchor').length || all(p,'v:line').length)) inside++;
      if (!flow) {
        flow = true;
        if (hasContainer) {
          const inside = new Set([b.id,...boxes.map(n => byNode.get(n)?.id)]);
          check(!parsed.images.some(i=>i.keep && inside.has(i.blockId)), 'BAD_FLOW','正文首段含保留图片，请单独放置图片。');
        }
        anchors.push({ part:MAIN,key:'BODY_FLOW' });
        const fmt = firstTextFormat(p);
        const anchor = el('w:r',{},[...(fmt ? [fmt] : []),el('w:t',{},[txt(token('BODY_FLOW'))])]);
        removeTint(anchor);
        // 锚在正文首段的红线随占位段落保留，成稿时移到新正文的第一段。
        const lines = lineRuns(p);
        if (lines.dropped) notes.push('正文首段有 '+lines.dropped+' 个组合图形或非线条图形没有保留，需要时请在 Word 中移到单独的空段落');
        p.children = [...p.children.filter(n => n.name === 'w:pPr'),...lines.runs,anchor];
        exempt.add(p);
        expected.push(...lines.runs.flatMap(r => graphics(r)).map(item => b.part+'|'+item));
        continue;
      }
    }
    // 文字清掉、段落留着的，自动编号不跟着留下。
    if (b.text.trim() && (b.cell || hasContainer || b.box || upper.has(b)) && Number(child(setting(p,'w:numPr'),'w:numId')?.attrs['w:val']) > 0) setProp(p,el('w:numPr',{},[el('w:ilvl',{'w:val':'0'}),el('w:numId',{'w:val':'0'})]));
    if (b.cell || hasContainer || b.box) {
      clear(p,b);
      if (b.readOnly) p.children = p.children.filter(n => n.name === 'w:pPr');
    // 简报的版头红线常画在编印单位那一行下面，清掉文字以后线还要留着。
    } else if (b.part === MAIN && !b.drop && (upper.has(b) || blocks.indexOf(b) < titled && edged(child(p,'w:pPr')))) {
      clear(p,b);
    } else deleted.add(p);
  }
  if (!flow && parsed.structure?.kind !== 'form' && blocks.filter(b => b.part === MAIN && !b.cell && b.text.trim().length >= 25).length > 1) {
    notes.push('模板里没有正文区，写作时不会生成正文。需要正文时，请在「逐段查看和修改」里把原来的正文设为正文区');
  }
  // 全部列出来，不能只列前几处：漏掉的可能正好是姓名。
  if (beside.length) notes.push('这些文字会原样留在模板里，请核对有没有具体的姓名、单位、编号或金额：'+[...new Set(beside)].map(t => '「'+t+'」').join(''));
  if (inside) notes.push('正文中间有 '+inside+' 处图形，成稿时会排在正文后面。需要固定位置时请在 Word 中移到正文以外的段落');
  // 标题分成几段的，中间的空行跟着旧标题一起去掉。
  const heads = titles.map(b => area.children.indexOf(b.node));
  if (heads.length > 1 && heads.every(i => i >= 0)) area.children = area.children.filter((n,i) => i <= heads[0] || i >= heads.at(-1) || !blank(n) || all(n,'w:sectPr').length || all(n,'w:br').length);
  const head = list => list.slice(list.findIndex(n => titles[0]?.node === n)+1,Math.max(0,list.findIndex(n => byNode.get(n)?.disposition === 'FLOW'))), opened = head(area.children);
  // 标题下面的旧单位、旧日期、旧目录清掉以后，前后的空行只留一处。
  if (titles.length && opened.length) {
    const present = new Set(opened), was = head(before), left = new Set(closeUp(was,new Set(was.filter(n => !present.has(n) || deleted.has(n) && byNode.get(n)?.text.trim())),blank));
    area.children = area.children.filter(n => !present.has(n) || left.has(n) || !was.includes(n));
  }
  for (const doc of docs.values()) walk(doc,n => {
    if (n.children) n.children = n.children.filter(c => !deleted.has(c));
    if (n.name === 'w:pPr') sortProps(n);
    // 整篇旧正文放在一格里的，清空以后只留几行，否则光空行就占好几页。
    if (n.name === 'w:tc') {
      const idle = n.children.filter(c => byNode.get(c)?.disposition === 'REMOVE' && byNode.get(c).text.trim() && blank(c));
      if (idle.length > 8) n.children = n.children.filter(c => !idle.slice(8).includes(c));
    }
  });
  // 保留下来的另一个附件照样另起一页，版记和落款接着排。
  known.clear();
  closeGaps(main,tail,blank,n => own(n).some(p => { const b = byNode.get(p); return b?.disposition === 'KEEP' && b.text.trim() && !/^(?:cc|print_info|signer|date|note|page)$/.test(b.role); }),(section,node) => {
    if (merge(section)) return true;
    // 版面不同，但后面一直到这一节末尾只剩版记的，照正文那一节排。
    const rest = area.children.slice(area.children.indexOf(node)), end = rest.findIndex(n => all(n,'w:sectPr').length || n.name === 'w:sectPr'), held = (end < 0 ? rest : rest.slice(0,end+1)).flatMap(own).map(p => byNode.get(p)).filter(b => b?.text.trim() && !deleted.has(b.node));
    if (!held.length || !held.every(b => b.disposition === 'FIELD' && b.slots.every(s => /^(?:cc|print_info)$/.test(s.key)) || b.disposition === 'REMOVE' || b.role === 'cc' || b.role === 'print_info')) return false;
    return safely(section,sections => takeOver(sections,section,numbered));
  });
  // 段前分页可以写在段落上，也可以来自样式。
  const looks = new Map(all(stylesDoc,'w:style').map(n => [n.attrs['w:styleId'],n]));
  const leads = p => {
    const seen = new Set();
    for (let n = p; n && !seen.has(n) && seen.size < 50; n = looks.get(child(p === n ? child(n,'w:pPr') : n,p === n ? 'w:pStyle' : 'w:basedOn')?.attrs['w:val'])) {
      seen.add(n);
      const own = child(child(n,'w:pPr'),'w:pageBreakBefore');
      if (own) return !/^(?:0|false|off)$/.test(own.attrs['w:val']);
    }
    return false;
  };
  dropBlankPages(main,blank,section => handOver(sectionsOf(main),section,numbered),leads,section => worded.has(section));
  // 正文原来靠第一章自带的段前分页另起一页的，记在正文的位置上：新正文不一定从标题写起。
  const host = flow && all(main,'w:p').find(p => logical(p).includes(token('BODY_FLOW')));
  if (host && leads(host)) setProp(host,el('w:pageBreakBefore'));
  // 夹在正文中间的横排一节去掉以后，前后两节往往就能合上。
  for (const p of unmerged) {
    const section = all(main,'w:p').includes(p) && child(child(p,'w:pPr'),'w:sectPr');
    if (!section || !merge(section)) continue;
    child(p,'w:pPr').children = child(p,'w:pPr').children.filter(n => n !== section);
    if (blank(p)) walk(main,n => { if (n.children) n.children = n.children.filter(c => c !== p); });
  }
  // 正文后面的一节，清理以后只剩落款、日期这些收尾内容的，接着正文排。
  const held = n => own(n).map(p => byNode.get(p)).filter(b => b && b.text.trim() && b.disposition !== 'REMOVE'), closes = b => /^(?:signer|date)$/.test(b.role) || b.slots.some(s => /^(?:signer|date)$/.test(s.key));
  const ending = nodes => nodes.flatMap(held).some(closes) && nodes.every(n => {
    if (containers.some(name => all(n,name).some(c => !isPlainLine(c)))) return false;
    const inside = held(n), imprint = inside.length > 0 && inside.every(b => /^(?:cc|print_info)$/.test(b.role) || b.slots.length > 0 && b.slots.every(s => /^(?:cc|print_info)$/.test(s.key)));
    return imprint || n.name !== 'w:tbl' && inside.every(b => closes(b) || /^(?:note|cc|print_info|page)$/.test(b.role));
  });
  // 从正文往后找到落款为止，返回会换页的那处分节。
  const turning = () => {
    const sections = sectionsOf(main), list = area.children;
    for (let i = host ? list.findIndex(n => all(n,'w:p').includes(host)) : list.length; i < list.length; i++) {
      const section = child(child(list[i],'w:pPr'),'w:sectPr');
      if (held(list[i]).some(closes)) return null;
      if (section && turnsPage(section,sections[sections.indexOf(section)+1])) return { at:i, section };
    }
    return null;
  };
  for (let found; found = turning();) {
    const list = area.children, { at, section } = found, end = list.findIndex((n,i) => i > at && (n.name === 'w:sectPr' || all(n,'w:sectPr').length)), p = list[at];
    // 版面一样的，后面另有保留的内容也能合，只要紧挨着正文的是落款。
    const nodes = list.slice(at+1,end+1), ready = ending(nodes), next = nodes.flatMap(held)[0];
    if (!ready && !(next && closes(next)) || !merge(section) && !(ready && safely(section,sections => takeClosing(sections,section,numbered)))) break;
    child(p,'w:pPr').children = child(p,'w:pPr').children.filter(n => n !== section);
    if (blank(p)) list.splice(at,1);
  }
  // 只有附件那一节写了页码时，页码留给正文用。
  trimTail(main,blank,section => {
    const sections = sectionsOf(main), last = sections[sections.indexOf(section)+1];
    if (!numbered(footOf(last)) || numbered(footOf(section))) return false;
    if (merge(section,true)) return true;
    // 页边距不同并不进来的，只借页码。横排的页码是按横排的宽度摆的，不借。
    if (Math.abs(child(last,'w:pgSz')?.attrs['w:w']-child(section,'w:pgSz')?.attrs['w:w']) < 50) lendPages(section,last,numbered,true);
    return false;
  });
  settleRefs(sectionsOf(main),numbered);
  if (flow) {
    const sections = sectionsOf(main);
    let at = 0;
    walk(main,n => { if (n === host) at = -at-1; if (n.name === 'w:sectPr' && at >= 0) at++; });
    const body = at < 0 ? -at-1 : 0;
    // 后一节是保留下来的附件时，正文没有页码是来样的意思，不改。
    let place = 0;
    const later = [];
    walk(main,n => { if (n.name === 'w:p' && place === body+1) later.push(n); if (n.name === 'w:sectPr') place++; });
    if (later.length && !later.some(p => { const b = byNode.get(p); return b?.disposition === 'KEEP' && b.text.trim(); })) lendPages(sections[body],sections[body+1],numbered);
    const upto = blocks.findIndex(b => b.disposition === 'FLOW');
    if (blocks.slice(0,upto).some(b => b.part === MAIN && (b.toc || b.drop || b.disposition === 'REMOVE' && b.text.trim()))) for (const s of sections.slice(0,body+1)) turnPage(s);
    continuePages(sections,body,sections[0] === lead ? opening : undefined);
  }
  // 哪一节都显示不出来的页眉页脚，用户在预览里看不到，填了也没有用，不带走。
  const visible = new Set([...shownRefs(sectionsOf(main),even).values()].flat().map(partOf)), hidden = [...docs.keys()].filter(part => /^word\/(?:header|footer)\d*\.xml$/.test(part) && !visible.has(part));
  const unseen = wanted.filter(i => approved.has(i.id) && hidden.includes(i.part)).length;
  if (unseen) notes.push('有 '+unseen+' 张图片只在不会显示的页眉页脚里，没有放进模板');
  for (const part of hidden) { docs.delete(part); placed.delete(part); }
  anchors.splice(0,anchors.length,...anchors.filter(a => !hidden.includes(a.part)));
  // 同一个字段写在几处时合在一起看，去掉的页眉页脚不算。
  for (const {s,part,cell} of given) if (!hidden.includes(part)) {
    const previous = fields.get(s.key), policy = s.policyLocked || humanOnly(s.key,s.label) || s.policy === 'user_only' || previous?.policy === 'user_only' ? 'user_only' : 'model';
    fields.set(s.key,{ key:s.key, label:s.label, required:s.required || !!previous?.required, policy, kind:cell && previous ? previous.kind : s.kind });
  }
  const gone = new Map(given.filter(({s}) => !fields.has(s.key)).map(({s}) => [s.key,s.label]));
  if (gone.size) notes.push('这些栏目只写在不会显示的页眉页脚里，没有放进模板：'+[...gone.values()].map(label => '「'+label+'」').join(''));
  const apart = turning();
  if (apart && area.children.slice(apart.at+1).flatMap(held).some(closes)) notes.push('正文中间有分节，且前后版面或页眉页脚不同，落款会另起一页。不需要时请在 Word 中删掉正文里的分节符后重新导入');
  check(anchors.length,'SLOT_COUNT','没有识别到需要填写的位置。请把标题、正文等段落设为字段或正文区后再保存。');
  check(fields.size <= 12,'SLOT_COUNT','可填字段有 '+fields.size+' 项，最多 12 项，请将多余项改为固定保留或清除。');
  check(docs.has('word/numbering.xml') || !Object.values(styles).some(s => s.numbering === 'auto'),
    'BAD_NUMBERING','自动编号定义缺失，请用 Word 重新保存来样。');
  if (flow) Object.assign(styles.body ??= prototype(el('w:p'), 'manual'),{was,...(aim ? {aim} : {})});
  const manifest = { fields:[...fields.values()], flow, maxHeadingLevel:flow ? (styles.h3 ? 3 : 2) : 0 };
  const bindings = { anchors }, prototypes = JSON.stringify(styles);
  const protos = Object.values(styles).map(s => s.xml).join(''), counted = plainNumbering(docs,protos,quoted);
  if (counted.length) notes.push('自动编号里夹着的文字没有带进模板：'+counted.map(t => '「'+t+'」').join('')+'。需要时请在成品里补上');
  plainFonts(docs,protos);
  const cleanDocx = pack(parsed,docs,media,approved);
  check(cleanDocx.length <= MASTER_LIMIT, 'LIMIT','母版超过 5 MiB，请减少图片。');
  for (const [part,items] of placed) {
    for (const {item,owners} of items) if (!owners.some(p => exempt.has(p))) expected.push(part+'|'+item);
  }
  const lost = [...parsed.lostGraphics,...lostGraphics(expected,packageGraphics(cleanDocx))];
  check(!lost.length,'LAYOUT','有 '+lost.length+' 处线条或文本框在整理后丢失或移位，模板未保存。请在 Word 中把它移到单独的空段落后重新导入。');
  const { texts, anchors:found } = auditPackage(cleanDocx,true,{media,anchors});
  verifyBindings(found,bindings);
  const contents = normal(texts.join('\n') + JSON.stringify(manifest));
  for (const fingerprint of parsed.historical) {
    check(!contents.includes(fingerprint), 'RESIDUE','检测到历史日期、文号、联系方式、金额或原句，请检查固定保留内容。');
  }
  return { cleanDocx, cleanHash:sha256(cleanDocx), manifest, bindings, prototypes, notes,
    compileAudit:{ historicalResidue:0, unresolvedReviews:0, slotCount:anchors.length, sizeBytes:cleanDocx.length } };
}
