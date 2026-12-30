import { posix } from 'node:path';
import { check, sha256, MASTER_LIMIT, humanOnly, validKey } from './common.js';
import { el, txt, child, all, textOf, walk, serializeXml, parseXml } from './xml.js';
import { MAIN, TYPES, relPath, runs, logical, story, token, unsafeMarkup, supported, fingerprints, flowSpacer, normal } from './ooxml-parser.js';
import { writeZip, readZip } from './zip.js';
import { personIn } from './person.js';
import { continued } from './blocks.js';
import { judge, plainHead, unsure } from './kept.js';
import { plainLabels } from './gate.js';
import { dropMarks, grantImages, keptMedia, linked, personal, plainFonts, plainNames, plainNumbering, plainSettings } from './carry.js';
import { dateIn, guessed, lostNames, onlyLabels, pageOnly } from './structure.js';
import { onFile, onRuns } from './sight.js';
import { layoutSettings, oddEven, sectionsOf, shownParts, shownRefs } from './settings.js';
import { alike, countOf, markOf, numberLength, numberShape, relevel } from './numbers.js';
import { isMark } from './vouch.js';
import { createFormatter, levelOf, sectionWidth, textWidth } from './format.js';
import { textBoxes } from './boxes.js';
import { containers, graphicItems, graphics, hasRedLine, isPlainLine, isPosition, length, lineRuns, lostGraphics, styleOf, typeShapes } from './graphics.js';
import { countHead, keptIn, readImprint, readParts, slimLines, unwanted } from './regions.js';
import { fitImprint, rebuilt, writeImprint } from './imprint.js';
import { assemble } from './assemble.js';
import { besideOf, readClosing, unwrapClosing, writeClosing } from './closing.js';
import { blankTest, bodyOf, dropHollow, leadTest } from './tidy.js';
import { areaWidths, centerTitle, closeTitle, dropBreaks, fieldSpans, foldIndent, inPoints, leadIn, livePageNumber, numberingOf, openFields, partsOf, pitchOf, printedBlank, removeTint, restart, setIndent, setProp, sortProps } from './adjust.js';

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
    // 空着的一栏旁边有制表符、换行的，换位置时已经找好填在哪里。
    const hits = [], own = nodes.includes(s.holder) && s.holder;
    for (const n of nodes) {
      const value = textOf(n), end = offset + value.length;
      if ((offset < s.end && end > s.start) || s.start === s.end && (own ? n === own : !hits.length && offset === s.start)) {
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
      const size = h => child(child(owner.get(h.n),'w:rPr'),'w:sz')?.attrs['w:val'], sums = new Map();
      for (const h of hits) sums.set(size(h),(sums.get(size(h)) || 0)+h.length);
      const [most] = [...sums].reduce((a,b) => b[1] > a[1] ? b : a);
      list = hits.filter(h => size(h) === most);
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
/** 样板里的一截：只要格式，提示用的底色、偶尔出现的下划线这些去掉。 */
function plainRun(props, odd) {
  props.children = props.children.filter(n => !odd.includes(n.name) && !Object.keys(n.attrs || {}).some(key => key.startsWith('r:')));
  const own = el('w:r',{},[props]);
  removeTint(own);
  return serializeXml(own);
}
function prototype(p, numbering, run, { level, lead = 0, format, turned, unlink, upright, look, odd = [] } = {}) {
  const props = structuredClone(child(p,'w:pPr'));
  if (props && !turned) props.children = props.children.filter(n => n.name !== 'w:pageBreakBefore' || /^(?:0|false|off)$/.test(n.attrs['w:val']));
  const fmt = run ? child(run,'w:rPr') : firstTextFormat(p);
  const clean = el('w:p', {}, [...(props ? [props] : []), el('w:r',{},fmt ? [structuredClone(fmt)] : [])]);
  for (const n of all(clean,'w:rPr')) n.children = n.children.filter(c => !odd.includes(c.name));
  if (level) {
    setProp(clean,el('w:numPr',{},[el('w:ilvl',{'w:val':'0'}),el('w:numId',{'w:val':'0'})]));
    foldIndent(clean,level);
  }
  // 首行空几个字，按样板自己的字号换成磅值。来样那一段开头夹着小字号的，不能照它换。
  if (look) inPoints(look,clean);
  // 正文区只有居中的一两行、或「时间：」这样第一行顶在外面的栏目可照时，整篇正文不能跟着，改成首行空两个字。
  if (upright && format.align === 'center') setProp(clean,el('w:jc',{'w:val':'both'}));
  if (upright && format.first < 0) setIndent(clean,{left:0});
  if (lead || upright) setIndent(clean,{first:upright ? format.size*40 : Math.max(0,look.paragraph(clean).first+lead*format.size*20)});
  if (props) sortProps(child(clean,'w:pPr'));
  // 样式里写着「和下一段排在一起」的，整篇正文会连成一块，挪到下一页去。
  if (unlink) setProp(clean,el('w:keepNext',{'w:val':'0'}));
  removeTint(clean);
  removeTint(child(clean,'w:r'));
  walk(clean,n => {
    if (n.children) n.children = n.children.filter(c => !/^(?:w:(?:sectPr|drawing|pict|bookmark.*|t|object)|mc:AlternateContent)$/.test(c.name));
    // 样板里没有图、没有页眉页脚，用不到关系编号。
    for (const key of Object.keys(n.attrs || {})) if (key.startsWith('r:')) delete n.attrs[key];
  });
  return { xml:serializeXml(clean), numbering };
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
      const rid = n.attrs[attr], link = links.get(rid), own = kind => { if (!named.has(rid)) named.set(rid,'Gwt'+kind+(named.size+1)); return named.get(rid); };
      if (link?.type === 'image' && approved.has(n.imageId)) {
        const file = media.get(link.path);
        output.set(file.path,file.bytes);
        // 关系编号有时就是原来的文件名、人名，一律换成我们自己起的。
        n.attrs[attr] = own('Image');
        used.set(own('Image'),{...link,path:file.path});
      } else if (link && docs.has(link.path) && typeOf(link.path) === link.type) {
        n.attrs[attr] = own('Part');
        used.set(own('Part'),link);
      }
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
    if (docs.has(link.path) && typeOf(link.path) === link.type && !named.has(id)) { named.set(id,'GwtPart'+(named.size+1)); used.set(named.get(id),link); }
  }
  const list = [...used].map(([id, link]) => [id,link.type,posix.relative(posix.dirname(part),link.path)]);
  if (part === MAIN && settings) {
    list.push(['GwtSettings','settings',posix.basename(SETTINGS)]);
  }
  if (list.length) output.set(relPath(part), relationships(list));
}
function pack(parsed, docs, media, approved) {
  const out = new Map();
  const overrides = [];
  const settings = parsed.settings && layoutSettings(plainSettings(parseXml(parsed.settings)));
  for (const [part,doc] of docs) {
    cleanPart(doc, approved, parsed.rels.get(part), out, media, docs, part, settings);
    overrides.push(el('Override',{ PartName:'/'+part, ContentType:content+types[typeOf(part)]+'+xml' }));
    out.set(part, serializeXml(doc));
  }
  if (settings) {
    out.set(SETTINGS,settings);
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
  const ends = n => n.attrs.from && n.attrs.to;
  // 离所在段落多远。离得不到 1 厘米的是跟着那段文字的线，短线和方框也不是。
  const dropOf = line => {
    let found;
    walk(line,n => {
      if (found !== undefined || n.name === 'mc:Fallback') return false;
      const at = n.name === 'wp:anchor' && child(n,'wp:positionV'), size = at && child(n,'wp:extent')?.attrs, style = n.name === 'v:line' && styleOf(n);
      const [y,wide] = at && ['paragraph','line'].includes(at.attrs.relativeFrom) && Number(size?.cy) < 2*mm ? [Number(textOf(child(at,'wp:posOffset'))),Number(size.cx)]
        : style && /^(?:text|line)?$/.test(style['mso-position-vertical-relative'] || '') ? ends(n) ? [length(n.attrs.from.split(',')[1]),length(n.attrs.to.split(',')[0])-length(n.attrs.from.split(',')[0])] : [length(style['margin-top'] ?? style.top),length(style.width)] : [];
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
/** 清掉一段文字。跟着文字的勾选框有的是用符号字体写的，一起清；本来就只有勾选框的格子不动。 */
function clear(p, b) {
  for (const t of runs(p)) setText(t,'');
  if (b.text.trim()) walk(p,n => { if (n.name === 'w:txbxContent') return false; if (n.name === 'w:r') n.children = n.children.filter(c => c.name !== 'w:sym'); });
}
/** 标题所在的几段：第一段填新标题，其余是它的后续行。 */
function titleLines(blocks) {
  const own = blocks.filter(b => b.part === MAIN && !b.cell && !b.box && b.text.trim()), at = own.findIndex(b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title')), rest = own.slice(at+1);
  const end = rest.findIndex(b => continued(b) !== 'title');
  return at < 0 ? [] : [own[at],...rest.slice(0,end < 0 ? rest.length : end)];
}
/** 栏目名留着、内容留空的：识别时已经把旧内容换成了空白，文件里的字照着改。 */
function blankOut({ node, text }) {
  let at = 0;
  for (const t of runs(node)) { const end = at+textOf(t).length; setText(t,text.slice(at,end)); at = end; }
}
/** 样板那一截带着下划线、斜体、字距、颜色，同级的文字多数却没有的，是填空或强调，不能让整篇都带上。返回要去掉的几项。 */
function oddMarks(run, blocks, runs = blocks.flatMap(b => all(b.node,'w:r'))) {
  const own = r => child(r,'w:rPr'), texts = runs.map(r => ({r,n:textOf(r).replace(/\s/g,'').length})), total = texts.reduce((n,x) => n+x.n,0);
  return ['w:u','w:i','w:iCs','w:strike','w:caps','w:w','w:spacing','w:color'].filter(name => {
    const mark = child(own(run),name), alike = r => { const n = child(own(r),name); return n && n.attrs['w:val'] === mark.attrs['w:val']; };
    return mark && texts.reduce((n,x) => n+(alike(x.r) ? x.n : 0),0) < total*0.6;
  });
}
const looks = (f,lead) => [f.align,f.size,f.bold,f.red,f.font,f.line,Math.round(f.left/20),Math.round(f.first/20+lead*f.size)].join('|');
// 段首的空格和制表符当作缩进。只差半个字的是手误，空得太多的是在摆位置，自动编号后面的只是和编号隔开，都不算。
const leading = (b,f) => { const n = leadIn(b,f); return f.align === 'left' && b.numbering !== 'auto' && n >= 1 && n < 6.5 ? Math.round(n) : 0; };
/**
 * 「（一）加强领导。各单位要……」「第一条　为了……」：标题和正文写在一段里，编号、开头一句、后面的正文常是几种样子。list 是同一级里带着正文的段落。
 * head 是标题的字多数照哪里写。long 是几截各照哪里写：一半以上的段落开头一截和后面不一样的分开记，否则整段一个样。条只分编号和后面的全文。
 */
function runIn(list, pieces) {
  const key = x => JSON.stringify(x.format), kinds = new Map();
  let total = 0, parted = 0;
  for (const {b,shape} of list.slice(0,200)) {
    let at = 0;
    const cells = pieces(b.node).map(x => ({...x,at:(at += x.text.length)-x.text.length})), text = cells.map(x => x.text).join(''), from = b.numbering === 'auto' ? 0 : numberLength(text);
    const shown = cells.filter(x => x.text.trim()), begin = from+Math.max(0,text.slice(from).search(/\S/)), holds = i => shown.find(x => x.at <= i && i < x.at+x.text.length), first = holds(begin);
    if (!first) continue;
    total++;
    const usual = from => {
      const sums = new Map();
      for (const x of shown) if (x.at+x.text.length > from) sums.set(key(x),{x,n:(sums.get(key(x))?.n || 0)+x.text.trim().length});
      return [...sums.values()].sort((a,b) => b.n-a.n)[0]?.x;
    };
    const item = countOf(shape) === '条', turn = !item && shown.find(x => x.at > begin && key(x) !== key(first)), rest = turn && usual(turn.at), number = from && holds(text.search(/\S/));
    // 分界不在标点上的，是正文里几个字的强调，不是标题：整段照字数最多的那种。
    const stop = turn && (/([。.：:])\s*$/.exec(text.slice(0,turn.at)) || /^\s*([。.：:])/.exec(text.slice(turn.at)))?.[1], split = !!stop && key(rest) !== key(first), head = split ? first : usual(begin);
    const own = { from:b.node, head:head.run, ...(split && { rest:rest.run }), ...(number && key(number) !== key(item ? head : first) && { number:number.run }) }, id = [key(head),split && key(rest),own.number && key(number)].join('|'), kind = kinds.get(id) || {...own,n:0,colons:0};
    if (own.rest || own.number) parted++;
    kinds.set(id,kind);
    kind.n++;
    if (split && /[：:]/.test(stop)) kind.colons++;
  }
  const most = [...kinds.values()].sort((a,b) => b.n-a.n);
  return { head:most[0]?.head, long:most.find(x => !(x.rest || x.number) === parted*2 < total) };
}
/**
 * 正文和各级标题各选一段作样板。附件条目、开头结尾成组的栏目各有各的排法，不参加。一段一票：先定多数是什么字体、字号、对齐，再从中挑缩进、行距最常见的一段。
 * 附件条目以外什么都没有的，不返回正文样板，用文档普通段落的样子。
 */
export function flowSamples(blocks, stylesDoc, numberingDoc) {
  const { paragraph, pieces } = createFormatter(stylesDoc,numberingDoc), samples = {}, brief = x => x.length <= 40, sentence = /[。；;：:！!？?…][”’"）)》」』]?$/;
  const all = blocks.filter(b => b.disposition === 'FLOW' && b.text.trim() && !b.listed).map(b => { const format = paragraph(b.node), text = b.text.trim(); return { block:b, format, run:format.run, lead:leading(b,format), length:text.length, ended:sentence.test(text) }; }), inset = x => x.format.left+x.format.first+x.lead*x.format.size*20;
  // 栏目自己空了两个字，下面又缩进去一层（多出一个字以上）的几行，是这一栏的内容，不是正文。
  all.forEach((x,i) => { const above = all[i-1], host = above && (above.block.column ? above : above.under); if (host && !x.block.column && inset(host) > 0 && inset(x) >= inset(host)+x.format.size*20) x.under = host; });
  const rows = all.filter(({block:b}) => b.column !== 'head' && b.column !== 'tail');
  const levels = [1,2,3].map(n => rows.filter(x => x.block.role === 'h'+n).map(x => ({ x, b:x.block, shape:numberShape(x.block,x.block.numbering === 'auto' && numberingOf(x.block.node,stylesDoc,numberingDoc),(...at) => levelOf(numberingDoc,...at)[0]) }))).map(list => { const own = list.filter(({x,shape}) => brief(x) || shape !== '无'); return own.length ? own : list; }), shapes = relevel(levels), titled = x => /^h[1-3]$/.test(x.block.role);
  const most = (list, key) => { const groups = new Map(); for (const x of list) { const k = key(x); if (groups.has(k)) groups.get(k).push(x); else groups.set(k,[x]); } return [...groups.values()].sort((a,b) => b.length-a.length); };
  const vote = (list, body) => {
    const kinds = most(list,({format:f}) => [/[黑楷仿宋]/.exec(f.font)?.[0],f.align,f.size,f.bold].join('|')), [top] = kinds;
    // 加粗的和不加粗的正文差不多一样多时，加粗的是强调。
    const won = body && top?.[0].format.bold && kinds.find(k => !k[0].format.bold && k.length*2 > top.length) || top;
    if (!won) return;
    // 正文只有两三段的，常常票数一样，取在前的全凭运气：字体、字号照字数多的；取在前的首行没有空，才换成空两个字的。
    const tied = (groups, own) => body ? groups.filter(g => g.length === own.length) : [own], count = g => g.reduce((n,x) => n+x.length,0), kind = tied(kinds,won).filter(g => ['align','bold'].every(k => g[0].format[k] === won[0].format[k])).reduce((a,g) => count(g) > count(a) ? g : a);
    const step = ({format:f,lead}) => Math.round(f.first/f.size/20+lead), insets = most(kind,x => Math.round(x.format.left/x.format.size/20)+'|'+step(x));
    return most(step(insets[0][0]) <= 0 && tied(insets,insets[0]).find(g => step(g[0]) === 2) || insets[0],x => looks(x.format,x.lead)+'|'+x.block.numbering)[0][0];
  };
  // 像样的正文：写成话的一整段，没有居中，没有推到右边对着别处排，开头没有留着一长截空等人填。一句话拆成几行写的，后面几行顶格，不算。
  const plain = rows.filter((x,i) => { const above = rows[i-1]; x.goes = !!above && !titled(above) && above.length >= 20 && !above.ended && x.format.first <= 0 && !x.lead; return !titled(x); });
  const steady = plain.filter(({format:f,lead,under}) => !under && f.align !== 'center' && f.align !== 'right' && f.first+lead*f.size*20 <= f.size*90 && f.left <= f.size*120), whole = steady.filter(x => !x.goes && leadIn(x.block,x.format) < 6.5 && (x.length >= 25 || x.length >= 12 && /[。！!？?]/.test(x.block.text)));
  // 一段也没有的，依次看：标题和正文写在一段里的、别的几行、栏目、标题。
  const [first,...rest] = [whole,rows.filter(x => titled(x) && !brief(x)),steady,plain,all.filter(x => !titled(x)),all].map(list => vote(list,true));
  // 整段的只有加粗的，别的行多数不加粗：加粗的是强调。
  samples.body = !first ? rest.find(Boolean) : first.format.bold && rest[1]?.format.bold === false ? rest[1] : first;
  for (const [i,list] of levels.entries()) {
    // 样板从编号写法、对齐都和多数一样的几段里挑：个别居中的一行，常是表名图名。
    const fits = x => !shapes[i] || alike(x.shape,shapes[i]), same = list.filter(fits), [group] = most(same.length ? same : list,({x}) => x.format.align), able = group?.map(({x}) => x);
    if (!able) continue;
    const short = vote(able.filter(brief)), sample = short || vote(able), item = countOf(shapes[i]) === '条', { head, long } = runIn(group.filter(({x}) => item || !brief(x)),pieces);
    // 没有单独成行的，标题照各段里标题那一截的样子。
    samples['h'+(i+1)] = { ...sample, ...(!short && head && { run:head }), long:long && {...long,apart:!!long.number && (!short || item)}, shape:shapes[i], fits:!!same.length, peers:list.map(({b}) => b) };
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
/** 文末没写分节属性的补上一节，照前面一节的纸张，前面也没有的用 A4。后面都按「最后一节写在文末」来算。 */
function closeSections(main) {
  const body = bodyOf(main), given = body?.children.findLast(n => n.name === 'w:sectPr');
  if (!body) return;
  // 写坏的文件把它夹在中间，后面的段落就不属于哪一节了，挪回最后。
  if (given) { body.children = [...body.children.filter(n => n !== given),given]; return; }
  const last = sectionsOf(main).at(-1), own = name => child(last,name);
  body.children.push(el('w:sectPr',{},[
    structuredClone(own('w:pgSz')) || el('w:pgSz',{'w:w':'11906','w:h':'16838'}),
    structuredClone(own('w:pgMar')) || el('w:pgMar',{'w:top':'1440','w:right':'1800','w:bottom':'1440','w:left':'1800','w:header':'851','w:footer':'992','w:gutter':'0'})
  ]));
}
/** imprintAtBottom 是把来样画出来才知道的：版记在页底。没量成就不传，照文件里写的走。 */
export function compileTemplate(parsed, { imprintAtBottom } = {}) {
  const { docs, blocks } = structuredClone({ docs:parsed.docs, blocks:parsed.blocks });
  // 识别时制表符、软换行也算一个字，下面照 w:t 里的字改文件，先换回来。
  const byId = new Map(blocks.map(b => [b.id,b]));
  for (const b of blocks) {
    // 识别时说是页码、整段原样留下的，这里照全文再认一遍。
    check(b.role !== 'page' || b.disposition !== 'KEEP' || pageOnly(b),'RESIDUE','页眉页脚里有一段不只是页码。请把这一段清除，或者在来样里改好再导入。');
    onRuns(b,byId.get(b.twin)?.node);
    // 清掉的、归进正文区的不按位置改，不用对。
    if (onFile(b) || !['KEEP','FIELD'].includes(b.disposition) && !b.wiped) continue;
    // 文本框旧画法那一份对不上正本的，整段不要，不照正本的位置去改。
    check(b.twin,'BAD_SLOT','字段定位失败，请重新检查段落。');
    Object.assign(b,{disposition:'REMOVE',slots:[],wiped:false});
  }
  for (const doc of docs.values()) dropMarks(doc);
  closeSections(docs.get(MAIN));
  const media = keptMedia(parsed), wanted = parsed.images.filter(i => i.keep === true && i.supported), approved = new Set(wanted.filter(i => media.has(i.path)).map(i => i.id));
  grantImages(docs,parsed,approved);
  // 先把名字、编号、取值清好，再取样板：样板里记的编号写法、样式和字体都从清过的来。
  const unread = plainNames(docs);
  for (const b of blocks) if (b.wiped) blankOut(b);
  const look = createFormatter(docs.get('word/styles.xml'),docs.get('word/numbering.xml'));
  // 标题以上打出来的一串横线就是版头的线，字符原样留下，位置、粗细都和来样一样。
  const typed = slimLines(blocks,approved,look);
  for (const b of blocks) if (b.disposition === 'REMOVE' && typed.has(b.node)) b.disposition = 'KEEP';
  const imprint = readImprint(docs.get(MAIN),blocks,look,docs.get('word/styles.xml'),imprintAtBottom);
  // 没有放进母版、用户又未必知道的东西，留给保存前的自检和提示用。只在本机用。
  const dropped = Array.from({length:imprint?.lost || 0},() => ({region:'imprint',kind:'line'}));
  const headLost = countHead(docs.get(MAIN),blocks,approved,look);
  if (imprint) writeImprint(docs.get(MAIN),imprint,look);
  unwrapClosing(docs.get(MAIN),blocks,look);
  const closing = readClosing(docs.get(MAIN),blocks,look);
  checkFlow(child(child(docs.get(MAIN),'w:document'),'w:body'),blocks);
  const fields = new Map(), given = [], anchors = [], styles = {}, was = {}, blanks = {};
  // 要在清空段落之前取样。正文没有普通段落时借用长标题段，编号按手写处理。
  const stylesDoc = docs.get('word/styles.xml'), numberingDoc = docs.get('word/numbering.xml'), samples = flowSamples(blocks,stylesDoc,numberingDoc);
  const { setting } = createFormatter(stylesDoc);
  let above = null;
  const order = blocks.filter(b => b.part === MAIN && !b.box), at = new Map(order.map((b,i) => [b,i])), empty = b => !!b && !b.cell && !b.text.trim() && !['w:drawing','w:pict','w:object','w:br'].some(name => all(b.node,name).length);
  // 光有标题、下面空着，紧接着又是同级或上一级的标题，或者正文就到头了的，空行是留着填内容的，不是版式。
  const rankOf = b => b?.disposition === 'FLOW' ? Number(/^h([1-3])$/.exec(b.role)?.[1]) || 9 : 0, spaced = i => {
    let from = i, to = i;
    while (empty(order[from])) from--;
    while (empty(order[to])) to++;
    const above = order[from], bare = rankOf(above) % 9 > 0 && above.text.trim().length <= 40 && !/[。；;：:]\s*$/.test(above.text);
    return from < i && to > i && !(bare && rankOf(above) >= rankOf(order[to]));
  };
  for (const [role,sample] of Object.entries(samples)) if (sample) {
    const { block, run, lead, format, shape, fits, peers, long } = sample, level = block.numbering === 'auto' && numberingOf(block.node,stylesDoc,numberingDoc);
    // 下级标题要跟着上级重新从一数起，只有同一个多级列表才做得到。
    const follows = level && fits && (!level.lvl || !above || above.level?.numId === level.numId && above.level.level < level.level);
    if (follows) restart(level);
    // 段前分页写在段落上的，只有多数同级标题都这样写才算样子。
    const turned = !!peers && peers.filter(b => child(child(b.node,'w:pPr'),'w:pageBreakBefore')).length*2 > peers.length;
    styles[role] = prototype(block.node,follows ? 'auto' : 'manual',run,{ look, level:!follows && level, lead, format, turned, unlink:role === 'body' && !!setting(block.node,'w:keepNext'), upright:role === 'body' && (format.align === 'center' || format.first <= -20*format.size && block.numbering !== 'auto' && block.text.trim().length <= 40), odd:run ? oddMarks(run,peers || blocks.filter(b => b.disposition === 'FLOW' && !/^h[1-3]$/.test(b.role))) : [] });
    if (long) {
      // 小标题一截的颜色只和各段的小标题比，不和后面的正文比。
      const parts = peers.flatMap(b => look.pieces(b.node)), key = x => JSON.stringify(x?.format), like = r => { const own = key(parts.find(x => x.run === r)); return parts.filter(x => key(x) === own).map(x => x.run); };
      const cells = [long.number || long.head,long.head,long.rest || long.head].map(r => plainRun(look.carried(r,long.from,block.node),['w:u',...oddMarks(r,peers,like(r))]));
      styles[role].long = { xml:'<w:p>'+cells.join('')+'</w:p>', ...(long.apart && { number:true }), ...(long.colons*2 > long.n && { cut:'：' }) };
    }
    const mark = peers && !follows && markOf(Number(role[1]),shape);
    if (mark && isMark(mark)) styles[role].mark = mark;
    // 自动编号画出来是什么写法，写作时认助手手写的编号是不是重复。
    if (peers && follows && shape && isMark(shape)) styles[role].auto = shape;
    // full：这一级多数写着全文，不只是名称，如「第一条　为了……」。
    if (countOf(shape)) Object.assign(styles[role],{ count:countOf(shape), ...(peers.filter(b => b.text.trim().length > 40).length*2 >= peers.length && { full:true }) });
    // 来样章名一类的标题前后多数都空一行的，记下来，成品也空：[前面, 后面]。
    const blank = [-1,1].map(d => peers?.length > 1 && peers.filter(b => spaced(at.get(b)+d)).length*2 > peers.length ? 1 : 0);
    if (blank.some(Boolean)) styles[role].blank = blank;
    if (role !== 'body') above = { level:follows && level };
  }
  // 样板取好以后，整份母版的缩进统一写成磅值，页码统一写成分段的域。
  for (const [part,doc] of docs) if (story.test(part)) { inPoints(look,doc); openFields(doc); }
  // 文本框里要填的，记下来样的字排下来有多高，写作时填长了才知道框要长高多少。
  const asked = new Set(blocks.filter(b => b.disposition === 'FIELD').map(b => b.node)), told = [...docs].filter(([part]) => story.test(part)), tall = new Map(told.flatMap(([,doc]) => textBoxes(doc,look,p => asked.has(p)).map(b => [b.node,b.tall])));
  // 来样的附件说明前面没有空行时，成品也不空。
  const listing = blocks.findIndex(b => b.disposition === 'FLOW' && b.listed);
  if (styles.body && listing > 0 && blocks[listing-1].text.trim()) styles.body.gap = false;
  // 签批栏里的图形按规定清空，正文首段只保留排版线条，其余图形都要在母版里原样找到。
  const exempt = new Set(blocks.filter(b => b.readOnly).map(b => b.node)), expected = [], notes = [];
  if (unread.length) notes.push('来样里有'+unread.join('、')+'的写法认不出来，没有带进模板。请核对预览里的版面，不对的话用 Word 打开来样另存一份再导入');
  if (wanted.length > approved.size) notes.push('有 '+(wanted.length-approved.size)+' 张图片的内容读不出来，没法去掉里面的附带信息，所以没有保留。需要时请在 Word 里另存成 PNG 再插入');
  const byNode = new Map(blocks.map(b => [b.node,b])), main = docs.get(MAIN), blank = blankTest(stylesDoc), leads = leadTest(stylesDoc);
  const beside = [], agreed = [], settled = new Set([...parsed.manual?.keys() || [],...Object.values(parsed.picks || {}).flat()]), live = new Set([...docs].filter(([,doc]) => ['w:fldSimple','w:instrText'].some(name => all(doc,name).length)).map(([part]) => part));
  check(sectionsOf(main).length <= 1000,'LIMIT','来样里有 '+sectionsOf(main).length+' 处分节，超过上限 1000 处。请在 Word 中删掉不需要的分节符，另存后再导入。');
  for (const doc of docs.values()) typeShapes(doc);
  anchorFooterLine(main,blocks);
  // 红线画在页眉里时位置是固定的，标题上面的旧文字清掉后要留着空行，否则标题上移会压到线上。
  const pinned = [...docs].some(([part,doc]) => part !== MAIN && /header/.test(part) && hasRedLine(doc));
  const { parts, stray, emptied } = readParts(main,blocks,{approved,blank,leads,rebuilt,pinned,look});
  if (emptied) notes.push('正文前面有 '+emptied+' 张表格的内容全部清除了，空表格没有放进模板。需要这张表格时，请把里面的栏目名设为固定保留');
  const { paragraph } = createFormatter(stylesDoc,numberingDoc);
  // 标题的样子要在清空以前量好，几行标题一起看。
  const titles = titleLines(blocks);
  const titleParts = titles.length ? partsOf(titles[0].node) : [];
  // 标题拆成几行、只有头一行画着下划线或压了字距的，新标题不照着来。
  const opener = titles.length > 1 && all(titles[0].node,'w:r').find(r => textOf(r).trim()), odd = opener ? oddMarks(opener,titles) : [];
  if (odd.length) for (const own of all(titles[0].node,'w:rPr')) own.children = own.children.filter(n => !odd.includes(n.name));
  // 有主的几样里，说不出用途的图形先去掉，剩下的都要在母版里原样找到。
  const taken = new Set(parts.flatMap(x => all(x.node,'w:p'))), items = (part, root) => graphicItems(root).map(x => ({...x,part})), placed = [];
  for (const {node} of parts) walk(node,n => { if (n.children) n.children = n.children.filter(c => !stray.has(c)); });
  for (const [part,doc] of docs) if (story.test(part)) for (const root of part === MAIN ? parts.flatMap(keptIn) : [doc]) for (const x of items(part,root)) placed.push(x);
  const deleted = new Set();
  let flow = false, inside = 0;
  for (const b of blocks) {
    const p = b.node;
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
      // 签批栏已经清空，页码、红头和表名在识别时逐一核对过。红头看不出是单位名的、表名说不清的，仍然列给用户。
      if (!b.readOnly && b.role !== 'page' && !(b.role === 'red_head' && b.text.trim().length <= 40 && !/[。；;！!？?]/.test(b.text))) {
        const {problem,ask} = judge(b.text,['label','form_name'].includes(b.role));
        check(!problem,'RESIDUE','固定保留的文字不能留在模板里：'+problem+'。请改为字段或清除。固定保留只适合红头、栏目名和单位名称。');
        beside.push(...ask);
      } else if (b.role === 'red_head' && !plainHead(b.text)) beside.push(b.text.trim().replace(/\s+/g,' '));
      // 固定保留的段查到这里都放行了，下面也不再当成来样的旧原句。
      agreed.push(normal(b.text));
      continue;
    }
    if (b.disposition === 'FIELD') {
      check(b.slots.length);
      const spans = fieldSpans(b);
      // 字段以外的文字也会留在母版里。
      const rest = [...spans].reverse().reduce((text,s) => text.slice(0,s.start)+'_'+text.slice(s.end),b.text), column = personIn(rest);
      check(!column,'RESIDUE','「'+column+'」后面还有具体姓名，会留在模板里。请在来样中把姓名换成 {{'+column+'}} 后重新导入，或清除这一段。');
      // 自动认出的字段，旁边只能留下栏目名。来样里自己写的标记，旁边的文字由用户核对。
      check(b.given || onlyLabels(rest,b.names),'RESIDUE','有一处字段旁边留着来样的原文，请把这一段整段设为字段或清除。');
      const {problem,ask} = judge(rest,true);
      check(!problem,'RESIDUE','字段旁边的文字会留在模板里：'+problem+'。请在来样中改好后重新导入，或清除这一段。');
      beside.push(...ask);
      // 旁边的字说得清的，或者这一段用户亲手定过、同意留下的，下面不再当成来样的旧原句。
      if (settled.has(b.twin || b.id) || !unsure(rest,b.names).length) agreed.push(normal(rest));
      for (const s of b.slots) {
        check(!personIn(s.label) && !judge(s.label,true).problem,'RESIDUE','字段名里有具体姓名，请改成栏目名称。');
        check(validKey(s.key));
        anchors.push({ key:s.key, part:b.part });
        given.push({ s, part:b.part, cell:b.cell });
      }
      if (b.part === MAIN && !b.box) for (const s of spans) was[s.key] = Math.max(was[s.key] || 0,textWidth(b.text.slice(s.start,s.end),1)/20);
      for (const s of spans) { const printed = printedBlank(b,s); if (printed) blanks[s.key] ??= printed; }
      replaceSpans(p,spans);
      const lines = spans[0].key === 'title' && b.part === MAIN && !b.box && !b.cell ? titles : [];
      if (lines[0] === b) {
        const width = areaWidths(main)(p);
        closeTitle(lines,titleParts,look,width,pitchOf(parts.find(x => x.titled)?.section));
        centerTitle(lines,look,width);
      }
      continue;
    }
    if (b.disposition === 'FLOW') {
      const boxes = all(p,'w:txbxContent').flatMap(n => all(n,'w:p'));
      check(b.part === MAIN && !b.cell && !b.box, 'BAD_FLOW','正文区仅支持主文档内的普通段落。');
      check(!boxes.some(n => byNode.get(n)?.text.trim() && byNode.get(n).disposition !== 'REMOVE'), 'BAD_FLOW','正文段落上有文本框，请清除框里的文字，或在 Word 中把文本框移到单独的空段落。');
      if (flow && taken.has(p)) inside++;
      if (!flow) {
        flow = true;
        const own = new Set([b.id,...boxes.map(n => byNode.get(n)?.id)]);
        check(!parsed.images.some(i => i.keep && own.has(i.blockId)), 'BAD_FLOW','正文首段含保留图片，请单独放置图片。');
        anchors.push({ part:MAIN,key:'BODY_FLOW' });
        const fmt = firstTextFormat(p);
        const anchor = el('w:r',{},[...(fmt ? [fmt] : []),el('w:t',{},[txt(token('BODY_FLOW'))])]);
        removeTint(anchor);
        // 锚在正文首段的红线随占位段落保留，成稿时移到新正文的第一段。
        const lines = lineRuns(p);
        p.children = [...p.children.filter(n => n.name === 'w:pPr'),...lines,anchor];
        exempt.add(p);
        expected.push(...lines.flatMap(r => graphics(r)).map(item => b.part+'|'+item));
        continue;
      }
    }
    if (b.part === MAIN && !taken.has(p)) continue;
    // 文字清掉、段落留着的，自动编号不跟着留下。
    if (b.text.trim() && Number(child(setting(p,'w:numPr'),'w:numId')?.attrs['w:val']) > 0) setProp(p,el('w:numPr',{},[el('w:ilvl',{'w:val':'0'}),el('w:numId',{'w:val':'0'})]));
    if (b.part === MAIN || b.cell || b.box || ['w:txbxContent','w:drawing','w:pict'].some(name => all(p,name).length)) {
      clear(p,b);
      if (b.readOnly) p.children = p.children.filter(n => n.name === 'w:pPr');
    } else deleted.add(p);
  }
  if (!flow && parsed.structure?.kind !== 'form' && blocks.filter(b => b.part === MAIN && !b.cell && b.text.trim().length >= 25).length > 1) {
    notes.push('模板里没有正文区，写作时不会生成正文。需要正文时，请在「逐段查看和修改」里把原来的正文设为正文区');
  }
  // 全部列出来，不能只列前几处：漏掉的可能正好是姓名。
  // 靠分词才认出来的栏目名，也请用户看一眼。
  for (const b of blocks) if (['KEEP','FIELD'].includes(b.disposition)) beside.push(...(b.names || []).filter(guessed));
  if (beside.length) notes.push('这些文字会原样留在模板里，请核对有没有具体的姓名、单位、编号或金额：'+[...new Set(beside)].map(t => '「'+t+'」').join(''));
  if (inside) notes.push('正文中间有 '+inside+' 处图片，成稿时会排在正文后面。需要固定位置时请在 Word 中移到正文以外的段落');
  for (const [part,doc] of docs) if (part !== MAIN) walk(doc,n => {
    if (n.children) n.children = n.children.filter(c => !deleted.has(c));
    // 页眉页脚里一段都不剩时，软件会自己补一段页眉样式的，样式里带的横线就露出来了。
    if (/^w:(?:hdr|ftr)$/.test(n.name) && !n.children.some(c => c.attrs)) n.children.push(el('w:p'));
  });
  const even = oddEven(parsed.settings), partOf = id => parsed.rels.get(MAIN)?.get(id)?.path, known = new Map(), once = (key, look) => { if (!known.has(key)) known.set(key,look()); return known.get(key); };
  // 页脚里有会变的页码，或者像页码的数字。几百处分节常共用一个页眉，看过的先记着。
  const numbered = id => once('页码 '+id,() => {
    const doc = docs.get(partOf(id));
    return !!doc && (['w:fldSimple','w:instrText'].some(name => all(doc,name).some(n => /\bPAGE\b/.test(n.attrs['w:instr'] || textOf(n)))) || all(doc,'w:p').some(p => /^[\s—–―-]*\d+[\s—–―-]*$/.test(logical(p))));
  });
  // 页眉页脚里不能丢的内容：字段、保留的文字和勾选的图片。只有页码的，或者空着的，返回空串。
  const matter = (id, fielded) => once(!!fielded+' '+id,() => {
    if (fielded) return blocks.some(b => b.part === partOf(id) && b.disposition === 'FIELD') ? '首页 '+matter(id) : '';
    const doc = docs.get(partOf(id)), here = blocks.filter(b => b.part === partOf(id)), images = [];
    if (doc) walk(doc,n => { if (approved.has(n.imageId)) for (const id of Object.values(n.imageIds)) images.push(parsed.images.find(i => i.id === id).path); });
    return images.length || here.some(b => b.disposition === 'FIELD' || b.disposition === 'KEEP' && b.role !== 'page' && b.text.trim()) ? here.filter(b => b.role !== 'page').map(b => logical(b.node).trim()).concat(images).join('\n') : '';
  });
  const upto = blocks.findIndex(b => b.disposition === 'FLOW');
  const unshown = assemble(main,parts,leads,{numbered,matter,even,typed:blocks.some(b => b.part === MAIN && /^[-—–－]\s*1\s*[-—–－]$/.test(b.text.trim())),cleared:blocks.slice(0,Math.max(0,upto)).some(b => b.part === MAIN && (b.toc || b.drop || b.disposition === 'REMOVE' && b.text.trim()))});
  dropped.push(...headLost(),...Array.from({length:unshown},() => ({region:'other',kind:'text'})));
  writeClosing(main,closing);
  for (const doc of docs.values()) for (const n of all(doc,'w:pPr')) sortProps(n);
  fitImprint(main,areaWidths(main));
  // 哪一节都显示不出来的页眉页脚，用户在预览里看不到，填了也没有用，不带走。
  const visible = new Set([...shownRefs(sectionsOf(main),even).values()].flat().map(partOf)), hidden = [...docs.keys()].filter(part => /^word\/(?:header|footer)\d*\.xml$/.test(part) && !visible.has(part));
  const unseen = wanted.filter(i => approved.has(i.id) && hidden.includes(i.part)).length;
  if (unseen) notes.push('有 '+unseen+' 张图片只在不会显示的页眉页脚里，没有放进模板');
  for (const part of hidden) docs.delete(part);
  anchors.splice(0,anchors.length,...anchors.filter(a => !hidden.includes(a.part)));
  // 同一个字段写在几处时合在一起看，去掉的页眉页脚不算。
  for (const {s,part,cell} of given) if (!hidden.includes(part)) {
    const previous = fields.get(s.key), policy = s.policyLocked || humanOnly(s.key,s.label) || s.policy === 'user_only' || previous?.policy === 'user_only' ? 'user_only' : 'model';
    fields.set(s.key,{ key:s.key, label:s.label, required:s.required || !!previous?.required, policy, kind:cell && previous ? previous.kind : s.kind });
  }
  const gone = new Map(given.filter(({s}) => !fields.has(s.key)).map(({s}) => [s.key,s.label]));
  if (gone.size) notes.push('这些栏目只写在不会显示的页眉页脚里，没有放进模板：'+[...gone.values()].map(label => '「'+label+'」').join(''));
  check(anchors.length,'SLOT_COUNT','没有识别到需要填写的位置。请把标题、正文等段落设为字段或正文区后再保存。');
  check(fields.size <= 12,'SLOT_COUNT','可填字段有 '+fields.size+' 项，最多 12 项，请将多余项改为固定保留或清除。');
  check(docs.has('word/numbering.xml') || !Object.values(styles).some(s => s.numbering === 'auto'),
    'BAD_NUMBERING','自动编号定义缺失，请用 Word 重新保存来样。');
  if (flow) Object.assign(styles.body ??= prototype(el('w:p'), 'manual'),{was,closing:true});
  plainLabels([...fields.values()],parsed);
  const manifest = { fields:[...fields.values()], flow, maxHeadingLevel:flow ? (styles.h3 ? 3 : 2) : 0 };
  const boxes = told.map(([part,doc]) => [part,docs.has(part) ? textBoxes(doc,look,p => logical(p).includes('⟦GWT:')).map(b => tall.get(b.node) ?? b.tall) : []]).filter(([,list]) => list.length);
  const rowed = besideOf(closing), signed = all(docs.get(MAIN),'w:tbl').findIndex(rebuilt), bindings = { anchors, ...(Object.keys(blanks).length && { blanks }), ...(Object.keys(rowed).length && { beside:rowed }), ...(boxes.length && { boxes:Object.fromEntries(boxes) }), ...(signed >= 0 && { imprint:signed }) }, prototypes = JSON.stringify(styles);
  const protos = Object.values(styles).map(s => s.xml+(s.long?.xml || '')).join(''), counted = plainNumbering(docs,protos);
  if (counted.length) notes.push('自动编号里夹着的文字没有带进模板：'+counted.map(t => '「'+t+'」').join('')+'。需要时请在成品里补上');
  plainFonts(docs,protos);
  const cleanDocx = pack(parsed,docs,media,approved);
  check(cleanDocx.length <= MASTER_LIMIT, 'LIMIT','母版超过 5 MiB，请减少图片。');
  for (const {part,item,owners} of placed) if (!hidden.includes(part) && !owners.some(p => exempt.has(p))) expected.push(part+'|'+item);
  const lost = [...parsed.lostGraphics,...lostGraphics(expected,packageGraphics(cleanDocx))];
  check(!lost.length,'LAYOUT','有 '+lost.length+' 处线条或文本框在整理后丢失或移位，模板未保存。请在 Word 中把它移到单独的空段落后重新导入。');
  const { texts, anchors:found } = auditPackage(cleanDocx,true,{media,anchors});
  verifyBindings(found,bindings);
  const contents = normal(texts.join('\n') + JSON.stringify(manifest));
  for (const old of parsed.historical) if (contents.includes(old)) {
    // 日期、文号、号码、金额每份都不一样，同意留下的那几截里也不能有。
    const exact = !!fingerprints(old).length || dateIn.test(old), told = '「'+(old.length > 24 ? old.slice(0,24)+'…' : old)+'」';
    check(!exact && agreed.some(t => t.includes(old)),'RESIDUE',exact ? '来样的'+told+'还留在模板里，里面有日期、文号、号码或者金额。请在「逐段查看和修改」里把这一段清除，或者在来样里换成要填的标记再导入。' : '来样的'+told+'还留在模板里。每份都要有这句话的，请在「逐段查看和修改」里找到它，点「每次填写」；不要的就清除。');
  }
  dropped.push(...lostNames(parsed,docs));
  return { cleanDocx, cleanHash:sha256(cleanDocx), manifest, bindings, prototypes, notes, dropped,
    compileAudit:{ historicalResidue:0, unresolvedReviews:0, slotCount:anchors.length, sizeBytes:cleanDocx.length } };
}
