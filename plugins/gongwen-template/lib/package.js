import { posix } from 'node:path';
import { MAIN } from './blocks.js';
import { all, child, el, parseXml, serializeXml, usual, walk } from './xml.js';
import { readZip } from './zip.js';

// 各家软件给部件起的名字和放的位置不同，按关系表找到它们，统一改成 Word 的常用名称，后面只认这一种。
export const TYPES = '[Content_Types].xml';
const ROOT = '_rels/.rels';
export const relPath = part => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
const kindOf = type => type?.split('/').at(-1);
// 后面的数超过四位的不是序号，照样改名：那里能写下一个电话号码。
const own = { header:/^word\/header\d{0,4}\.xml$/, footer:/^word\/footer\d{0,4}\.xml$/, styles:/^word\/styles\.xml$/, numbering:/^word\/numbering\.xml$/,
  fontTable:/^word\/fontTable\.xml$/, settings:/^word\/settings\.xml$/, theme:/^word\/theme\/theme\d{1,3}\.xml$/, image:/^word\/media\/[^/]+$/ };

/** 找出一条关系指向包里的哪个文件。外部地址和找不到的返回 undefined。 */
function resolve(files, part, {Target, TargetMode}, folded = {}) {
  if (TargetMode === 'External' || !Target || /[:#?]/.test(Target)) return;
  const target = Target.replaceAll('\\','/'), path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part),target));
  if (files.has(path)) return path;
  // 中文和空格可能写成百分号编码，大小写也可能与文件名不同。
  let plain = path;
  try { plain = decodeURIComponent(path); } catch { /* 本来就带百分号 */ }
  if (files.has(plain)) return plain;
  folded.names ??= new Map([...files.keys()].map(name => [name.toLowerCase(),name]));
  return folded.names.get(plain.toLowerCase());
}
/** 一个部件引用的其他部件。编号重复时以先写的为准。 */
export function linksOf(files, part) {
  const links = new Map(), folded = {}, raw = files.get(relPath(part));
  if (raw) for (const n of all(parseXml(raw),'Relationship')) {
    const path = resolve(files,part,n.attrs,folded);
    if (path && !links.has(n.attrs.Id)) links.set(n.attrs.Id,{ path, type:kindOf(n.attrs.Type) });
  }
  return links;
}
function mainPart(files) {
  const linked = files.has(ROOT) ? all(parseXml(files.get(ROOT)),'Relationship').filter(n => kindOf(n.attrs.Type) === 'officeDocument').map(n => resolve(files,'',n.attrs)) : [];
  const found = linked.find(Boolean);
  if (!found || found === MAIN) return MAIN;
  // 表格和演示文稿也有主文件，看过内容再认。
  try { return child(parseXml(files.get(found)),'w:document') ? found : MAIN; } catch { return MAIN; }
}
/** 读出文档包，部件统一成常用名称。绝大多数文件本来就是，原样返回。 */
export function openPackage(bytes) {
  const files = readZip(bytes);
  for (const name of [TYPES,ROOT]) if (!files.has(name)) {
    const same = [...files.keys()].find(key => key.toLowerCase() === name.toLowerCase());
    if (same) { files.set(name,files.get(same)); files.delete(same); }
  }
  const main = mainPart(files), names = new Map(), taken = new Set([...files.keys()].map(name => name.toLowerCase()));
  if (!files.has(main)) return files;
  const move = (path,to) => { names.set(path,to); taken.add(to.toLowerCase()); };
  if (main !== MAIN) move(main,MAIN);
  const free = (kind,path) => {
    if (kind === 'theme') return 'word/theme/theme1.xml';
    if (!['header','footer','image'].includes(kind)) return 'word/'+kind+'.xml';
    let n = 1, name;
    do name = kind === 'image' ? 'word/media/image'+(n++)+posix.extname(path).toLowerCase() : 'word/'+kind+(n++)+'.xml'; while (taken.has(name));
    return name;
  };
  const tidy = part => {
    for (const {path,type} of linksOf(files,part).values()) {
      if (names.has(path) || !Object.hasOwn(own,type) || own[type].test(path)) continue;
      move(path,free(type,path));
      if (type === 'header' || type === 'footer') tidy(path);
    }
  };
  tidy(main);
  for (const part of files.keys()) if (part !== main && (own.header.test(part) || own.footer.test(part))) tidy(part);
  if (!names.size) return files;
  const target = path => names.get(path) ?? path, out = new Map(), moved = new Set(names.values());
  // 同名的旧部件没有被正文引用，让位给正在用的那一个。
  for (const [path,data] of files) if (names.has(path) || !moved.has(path)) out.set(target(path),data);
  const used = [...files.keys()].filter(part => names.has(part) || !moved.has(part)).map(part => [part,linksOf(files,part)]).filter(([,links]) => links.size);
  // 改名后的位置可能正好是别人原来的位置，旧的关系表要先全部拿掉。
  for (const [part] of used) out.delete(relPath(part));
  for (const [part,links] of used) {
    out.set(relPath(target(part)),Buffer.from(serializeXml(el('Relationships',{ xmlns:'http://schemas.openxmlformats.org/package/2006/relationships' },
      [...links].map(([Id,{path,type}]) => el('Relationship',{ Id, Type:'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type, Target:'/'+target(path) }))))));
  }
  return out;
}

// 尺寸可以带单位写，「210mm」「16pt」，换算成常用写法，后面清理时只认数字。「严格」格式还把左右写成首尾，一起换。
const unit = { pt:20, pc:240, pi:240, in:1440, cm:1440/2.54, mm:144/2.54 };
const halves = /^w:(?:sz|szCs|kern|position)$/, sided = /^w:(?:tblBorders|tcBorders|tblCellMar|tcMar)$/, plainSide = { start:'left', end:'right' };
// 名称、编号里的「16pt」是字，不是尺寸。
const wording = /^w:(?:name|aliases|alias|tag|lvlText|font|altName|style|rFonts)$/;
export function loosen(doc) {
  walk(doc,n => {
    if (doc.strict && n.attrs?.uri) n.attrs.uri = usual(n.attrs.uri);
    if (!n.attrs || !n.name.startsWith('w:') || wording.test(n.name)) return;
    for (const [key,value] of Object.entries(n.attrs)) {
      const [,size,name] = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+))(pt|pc|pi|in|cm|mm)$/.exec(value) || [];
      if (size) n.attrs[key] = String(Math.round(size*unit[name]/(halves.test(n.name) ? 10 : 1)));
      // 负数有的软件写成大数：4294961151 就是 -6145。编号不是尺寸，不换。
      if (/^\d{10}$/.test(value) && value >= 2**31 && value < 2**32 && !/id$/i.test(key) && !/Id$/.test(n.name)) n.attrs[key] = String(value-2**32);
      const side = doc.strict && /^(w:)(start|end)(Chars)?$/.exec(key);
      if (n.name === 'w:ind' && side) {
        n.attrs[side[1]+plainSide[side[2]]+(side[3] || '')] = n.attrs[key];
        delete n.attrs[key];
      }
    }
    // 表格样式的开关有的写成八位，前四位没有用处。
    if (n.name === 'w:tblLook' && /^[\da-fA-F]{8}$/.test(n.attrs['w:val'])) n.attrs['w:val'] = n.attrs['w:val'].slice(4);
    if (!doc.strict) return;
    if (n.name === 'w:jc') n.attrs['w:val'] = plainSide[n.attrs['w:val']] || n.attrs['w:val'];
    if (sided.test(n.name)) for (const c of n.children) c.name = c.name.replace(/^w:(start|end)$/,(_,side) => 'w:'+plainSide[side]);
  });
}
