import { all, child, el, walk } from './xml.js';
import { cleanImage, imageKind } from './media.js';
import { knownElement, knownFont, knownStyle, knownText, knownValue, ours, skeletonOf, spaces, trimmed } from './vouch.js';

export { spelled } from './vouch.js';

// 正文以外也会带出旧内容：图片的附带信息、编辑权限里的邮箱、样式、字体和编号的名字，还有各处的编号。这些地方用户在核对卡上看不到，编译时一并清干净。
// 编号一律换成我们自己起的，名字只留认识的，别的值说不清是什么就去掉。什么算说得清，只看 vouch.js。

const val = n => n?.attrs?.['w:val'];
const drop = (doc, gone) => walk(doc,n => { if (n.children) n.children = n.children.filter(c => !gone(c)); });

const permission = /^w:perm(?:Start|End)$/, person = /^w:(?:author|initials|ed|edGrp)$/;
// 离开关系编号就没有意义的元素。所指的部件不带走时整个去掉，留着空壳不合规范。
export const linked = /^(?:w:(?:printerSettings|altChunk|subDoc|control|movie|embed(?:Regular|Bold|Italic|BoldItalic)|(?:header|footer)Reference)|a:hlink\w+|c:chart|dgm:relIds|o:OLEObject|w14:contentPart)$/;
/** 编辑权限记着谁能改哪一段，修订编号能看出改过几次，都和版式无关。打印机设置、图片的修图记录所指的部件不带走，元素也去掉。 */
export function dropMarks(doc) {
  walk(doc,n => {
    if (n.children) n.children = n.children.filter(c => !permission.test(c.name) && c.name !== 'w:printerSettings' && c.name !== 'a14:imgProps');
    for (const key of Object.keys(n.attrs || {})) if (/^w:rsid|^w14:(?:paraId|textId)$/.test(key) || person.test(key) || n.name.startsWith('v:') && /^(?:class|target)$/.test(key)) delete n.attrs[key];
  });
}
export const personal = n => permission.test(n.name) || Object.keys(n.attrs || {}).some(key => person.test(key));

/** 勾选保留的图片：去掉附带信息，换成没有含义的文件名。读不通的不在其中。返回原路径到新文件的对照。 */
export function keptMedia(parsed) {
  const media = new Map();
  for (const {keep,supported,path,format} of parsed.images) {
    if (keep !== true || !supported || media.has(path)) continue;
    // 扩展名和实际格式对不上的，照实际的来。
    const kind = imageKind(parsed.files.get(path)), bytes = cleanImage(parsed.files.get(path),kind);
    if (bytes) media.set(path,{ path:'word/media/image'+(media.size+1)+'.'+(kind === 'jpeg' && format === 'jpg' ? format : kind), bytes });
  }
  return media;
}
/** 一处图形可以同时引用好几张图，核对卡上各列一张。逐个引用核对，没勾选、没列出来的去掉，编号改记留下的那张。 */
export function grantImages(docs, parsed, approved) {
  for (const [part,doc] of docs) {
    const links = parsed.rels.get(part), image = value => links?.get(value)?.type === 'image';
    if (links) walk(doc,n => {
      const refs = Object.keys(n.attrs || {}).filter(key => /^r:|^o:relid$/.test(key) && image(n.attrs[key]));
      if (!refs.length) return;
      const kept = Object.entries(n.imageIds || {}).filter(([,id]) => approved.has(id));
      if (!kept.length) return;
      n.imageIds = Object.fromEntries(kept);
      n.imageId = kept.at(-1)[1];
      for (const key of refs) if (!n.imageIds[key]) delete n.attrs[key];
    });
  }
}

const styleRef = /^w:(?:pStyle|rStyle|tblStyle|basedOn|next|link|numStyleLink|styleLink)$/;
/** 样式编号全部换成我们自己起的，引用它的地方一起改，没有定义的引用去掉。名字只留认识的，别的换成通用的。别名、没用到的自带样式里对不上名字的，去掉。 */
function plainStyles(docs) {
  const styles = docs.get('word/styles.xml'), list = all(styles,'w:style'), ids = new Map(), names = new Set();
  let count = 0;
  if (styles) drop(styles,n => n.name === 'w:aliases');
  for (const n of list) {
    const id = n.attrs['w:styleId'], name = child(n,'w:name');
    if (!ids.has(id)) ids.set(id,'GwtStyle'+(ids.size+1));
    n.attrs['w:styleId'] = ids.get(id);
    if (name && knownStyle(val(name) || '')) names.add(val(name));
  }
  for (const n of list) for (const name of n.children.filter(c => c.name === 'w:name')) if (!names.has(val(name))) {
    do name.attrs['w:val'] = '模板样式 '+(++count); while (names.has(val(name)));
  }
  for (const doc of docs.values()) drop(doc,n => {
    if (!styleRef.test(n.name)) return false;
    // 按来样里有没有定义来定：没定义的引用碰巧也叫 GwtStyle1 的，留着就指到别的样式上去了。
    if (!ids.has(val(n))) return true;
    n.attrs['w:val'] = ids.get(val(n));
    return false;
  });
  return new Set(ids.values());
}
/** 列表编号、编号定义从 1 数起，引用一起改；没有定义的引用也换个数，照样没有定义。0 就是不编号，不动。编号里夹着的字只留骨架，原来写了什么记在 was 里。 */
function plainNumbers(docs) {
  const root = child(docs.get('word/numbering.xml'),'w:numbering'), kinds = new Map(), nums = new Map();
  if (root) {
    for (const n of root.children) if (n.name === 'w:abstractNum') {
      const id = n.attrs['w:abstractNumId'];
      if (!kinds.has(id)) kinds.set(id,String(kinds.size+1));
      n.attrs['w:abstractNumId'] = kinds.get(id);
      n.children = n.children.filter(c => !/^w:(?:name|nsid|tmpl)$/.test(c.name));
    }
    for (const n of root.children) if (n.name === 'w:num') {
      const id = n.attrs['w:numId'], kind = child(n,'w:abstractNumId');
      if (!nums.has(id)) nums.set(id,String(nums.size+1));
      n.attrs['w:numId'] = nums.get(id);
      if (kind) kind.attrs['w:val'] = kinds.get(val(kind)) ?? '0';
    }
    for (const n of all(root,'w:lvlText')) {
      const text = val(n) || '', kept = skeletonOf(text);
      if (kept !== text) Object.assign(n.attrs,{'w:val':kept}), n.was = text;
    }
  }
  for (const doc of docs.values()) walk(doc,n => {
    if (n.name !== 'w:numId' || val(n) === '0') return;
    if (!nums.has(val(n))) nums.set(val(n),String(nums.size+1));
    n.attrs['w:val'] = nums.get(val(n));
  });
}
/** 书签、图形的编号从 1 数起。图形自己起的种类名换掉，指着它的一起改。 */
function plainIds(doc) {
  const marks = new Map(), shapes = new Map(), kinds = new Map(), fits = new Map(), once = (map, id) => { if (!map.has(id)) map.set(id,String(map.size+1)); return map.get(id); };
  let guides;
  walk(doc,n => {
    if (!n.attrs) return;
    if (/^w:bookmark(?:Start|End)$/.test(n.name)) { const id = once(marks,n.attrs['w:id']); n.attrs['w:id'] = id; if (n.name.endsWith('Start')) n.attrs['w:name'] = 'GwtMark'+id; }
    else if (/:(?:docPr|cNvPr)$/.test(n.name)) n.attrs.id = once(shapes,n.attrs.id);
    // 几截字合起来撑满一个宽度的、双行合一的，编号相同才算一组。
    else if (/^w:(?:fitText|eastAsianLayout)$/.test(n.name) && n.attrs['w:id']) n.attrs['w:id'] = once(fits,n.attrs['w:id']);
    else if (n.name === 'v:shapetype' && n.attrs.id && !/^_x0000_t\d{1,3}$/.test(n.attrs.id)) n.attrs.id = kinds.set(n.attrs.id,'GwtShape'+(900000+kinds.size)).get(n.attrs.id);
    else if (n.name === 'a:custGeom') {
      // 自己画的图形里，算式的名字也是随便起的。
      guides = new Map();
      for (const g of all(n,'a:gd')) if (/^gwt/.test(g.attrs.name) || !knownValue('a:gd','name',g.attrs.name ?? '')) guides.set(g.attrs.name,'gwt'+(guides.size+1));
      if (guides.size) walk(n,c => { for (const [key,value] of Object.entries(c.attrs || {})) if (/^a:(?:gd|pt|pos|arcTo|rect|cxn|ahXY|ahPolar)$/.test(c.name)) c.attrs[key] = value.split(' ').map(x => guides.get(x) ?? x).join(' '); });
    }
  });
  walk(doc,n => {
    if (/^a:(?:st|end)Cxn$/.test(n.name)) n.attrs.id = shapes.get(n.attrs.id) ?? '0';
    if (n.name.startsWith('v:') && kinds.has(n.attrs.type?.slice(1))) n.attrs.type = '#'+kinds.get(n.attrs.type.slice(1));
  });
}
const lasting = /^w:(?:p|tbl|r)$/;
/** 认不出的外壳去掉，里面的段落、表格、文字留下。 */
const unwrap = (n, parent) => (n.children || []).flatMap(c => lasting.test(c.name) && (c.name === 'w:r') === (parent.name === 'w:p') ? [c] : c.attrs ? unwrap(c,parent) : []);
// 少了就会变样的几样尺寸。正常都换算得出来，这里只是兜底：真去掉了要告诉用户。
const vital = {'w:pgSz':'纸张大小','w:pgMar':'页边距','w:sz':'字号'};
const declared = 'xml version="1.0" encoding="UTF-8" standalone="yes"';
/** 字体名不认得、来样的字体表里写着用哪种字体代替的，换成那一种：来样打开时显示的就是它。删掉的话，数字会变成主题里的字体。 */
const standIns = docs => new Map(all(docs.get('word/fontTable.xml') || {children:[]},'w:font').map(n => [n.attrs['w:name']?.trim().toLowerCase(),knownFont(val(child(n,'w:altName')) || '')]).filter(([name,other]) => name && other));
const fontOf = (name, {standIn}) => knownFont(name) || standIn?.get(name.trim().toLowerCase()) || '';
/** 一个元素一个元素、一个值一个值地看，说不清是什么的去掉。只有一个取值、里面没有别的东西的元素，取值去掉了，整个也去掉。 */
function settle(node, context) {
  const kept = [];
  for (const n of node.children) {
    if (n.name === '#text') { if (node.name !== 'w:t') n.value = trimmed(n.value); if (node.name === 'w:t' || knownText(node.name,n.value)) kept.push(n); continue; }
    if (n.name === '#pi') { if (node.name === '#document' && /^xml\s/.test(n.value)) kept.push({name:'#pi',value:declared}); continue; }
    if (!n.attrs) continue;
    if (!knownElement(n.name)) { const inner = unwrap(n,node); if (inner.length) kept.push(...settle({name:node.name,children:inner},context).children); continue; }
    let whole = true;
    for (const [key,own] of Object.entries(n.attrs)) {
      const value = n.attrs[key] = trimmed(own);
      if (knownValue(n.name,key,value,context)) continue;
      if (key === 'style') n.attrs[key] = value.split(';').filter(item => knownValue(n.name,key,item,context)).join(';');
      else if (key === 'mc:Ignorable') n.attrs[key] = value.split(/\s+/).filter(prefix => knownValue(n.name,key,prefix,context)).join(' ');
      else if (key === 'typeface') n.attrs[key] = fontOf(value,context);
      // 元素名认得，声明的网址对不上的，照规定的写。
      else if (Object.hasOwn(spaces,key.slice(6)) && key.startsWith('xmlns:')) n.attrs[key] = spaces[key.slice(6)];
      else if (/^w:(?:rFonts|sym)$/.test(n.name) && fontOf(value,context)) n.attrs[key] = fontOf(value,context);
      else { delete n.attrs[key]; if (value.trim() && vital[n.name]) context.lost?.add(vital[n.name]); if (key === 'w:val' && !n.children.length && n.name !== 'w:lvlText' || key === 'Requires') whole = false; }
    }
    if (!whole) continue;
    // 新写法认不出时，用旧写法那一份。
    if (n.name === 'mc:AlternateContent') { settle(n,context); if (!child(n,'mc:Choice')) kept.push(...child(n,'mc:Fallback')?.children || []); else kept.push(n); continue; }
    if (n.children.length) settle(n,context);
    // 里面是图表一类不带走的东西，去掉以后只剩空框，整个不要。
    if (n.name === 'w:drawing' && all(n,'a:graphicData').some(c => !c.children.some(x => x.attrs))) continue;
    kept.push(n);
  }
  node.children = kept;
  return node;
}
/** 各部件里的名字、编号、取值一次清好。以后取样板、量样子都照清过的来。返回去掉了哪几样要紧的尺寸。 */
export function plainNames(docs) {
  const styles = plainStyles(docs), standIn = standIns(docs), lost = new Set();
  plainNumbers(docs);
  for (const doc of docs.values()) { plainIds(doc); settle(doc,{styles,standIn,lost}); }
  return [...lost];
}
/** 文档设置只有排版开关，也照同一套看一遍。 */
export const plainSettings = doc => settle(doc,{styles:new Set()});

/** 只留用得到的编号定义。返回编号里去掉了哪些文字。protos 是正文样板，里面也会用到编号。 */
export function plainNumbering(docs, protos) {
  const root = child(docs.get('word/numbering.xml'),'w:numbering');
  if (!root) return [];
  const used = new Set([...docs.values()].flatMap(doc => all(doc,'w:numPr')).map(n => val(child(n,'w:numId'))).concat([...protos.matchAll(/<w:numId\b[^>]* w:val="(\d+)"/g)].map(m => m[1])));
  const nums = root.children.filter(n => n.name === 'w:num' && used.has(n.attrs['w:numId'])), kinds = new Set(nums.map(n => val(child(n,'w:abstractNumId'))));
  root.children = root.children.filter(n => n.name === 'w:num' ? nums.includes(n) : n.name === 'w:abstractNum' ? kinds.has(n.attrs['w:abstractNumId']) : true);
  const dots = new Set(all(root,'w:lvlPicBulletId').map(val));
  root.children = root.children.filter(n => n.name !== 'w:numPicBullet' || dots.has(n.attrs['w:numPicBulletId']));
  return [...new Set(all(root,'w:lvlText').filter(n => n.was).map(n => n.was.replace(/%\d/g,'').trim().slice(0,30)))];
}
/** 字体表只留用得到的字体，别名只留认识的。 */
export function plainFonts(docs, protos) {
  const root = child(docs.get('word/fontTable.xml'),'w:fonts'), used = new Set();
  if (!root) return;
  for (const doc of docs.values()) walk(doc,n => {
    if (n.name === 'w:sym') used.add(n.attrs['w:font']);
    if (n.name === 'w:rFonts') for (const value of Object.values(n.attrs)) used.add(value);
    if (n.attrs?.typeface) used.add(n.attrs.typeface);
  });
  for (const m of protos.matchAll(/<w:rFonts ([^>]*)>/g)) for (const [,value] of m[1].matchAll(/="([^"]*)"/g)) used.add(value);
  root.children = root.children.filter(n => n.name !== 'w:font' || used.has(n.attrs['w:name']));
}
