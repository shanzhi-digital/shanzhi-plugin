import { aliases, MAIN } from './blocks.js';
import { knownColumn } from './columns.js';
import { cleanImage, imageKind } from './media.js';
import { relPath, TYPES } from './package.js';
import { isMark, knownElement, knownText, knownValue, ours, spaces } from './vouch.js';
import { all, parseXml, textOf, walk } from './xml.js';
import { readZip } from './zip.js';

// 保存前的最后一道：要上传的每一个字、每一个取值都过一遍，每一个都要说得清是什么。源头上已经清过，这里是兜底，平时一样都不该拦下。
// 只认：格式规定的取值、数字、颜色、我们自己起的编号、认识的样式名和字体名、编号的骨架、用户同意留下的字、栏目名。

const ROOT = '_rels/.rels', office = spaces.r+'/', kinds = 'header|footer|styles|numbering|fontTable|theme|settings|image';
const story = /^word\/(?:document|header\d{0,4}|footer\d{0,4})\.xml$/, own = /^word\/(?:document|header\d{0,4}|footer\d{0,4}|styles|numbering|fontTable|settings|theme\/theme\d{0,3})\.xml$/, picture = /^word\/media\/image\d{1,4}\.(png|jpe?g|gif|bmp)$/;
const types = new RegExp('^application/(?:xml|vnd\\.openxmlformats-package\\.relationships\\+xml|vnd\\.openxmlformats-officedocument\\.(?:theme|wordprocessingml\\.(?:document\\.main|header|footer|styles|numbering|fontTable|settings))\\+xml)$|^image/(?:png|jpeg|gif|bmp)$');
const letters = text => text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'');
const placeholder = /⟦GWT:(\w+)⟧/g;
const keyed = new RegExp('^(?:(?:'+[...new Set(aliases.values())].join('|')+')(?:_\\d{1,3})?|(?:field|note)_[\\da-f]{12}(?:_\\d{1,3})?)$');
const printed = /^[\s_＿年月日时分至到:：—\-~～]*$/;
// 同名的几栏，名称后面写着在第几张表、第几行，或者第几处，也可能是上面一格的栏目名。
const counted = /表 \d{1,3}|第 \d{1,3} [行处]|等 \d{1,3} 处|人员\d{1,3}|——/g;
/** 字段名是不是栏目词。told 是来样里用户自己写的标记、在核对卡上改过的名称；kept 是用户同意留下的字，栏目名多半就写在旁边，要正好是其中的一截。 */
function named(label, told, kept) {
  const fine = text => { const t = letters(text); return !t || told.has(text) || /^待命名栏目\d{1,3}$/.test(text) || knownColumn(text) || kept.has(t); };
  const [,base,where = ''] = /^(.*?)(?:（([^（）]*)）)?$/.exec(label);
  return fine(label) || [base,base.replace(/\d{1,2}$/,''),base.replace(/[前后]的内容\d{0,2}$/,'')].some(fine) && fine(where.replace(counted,' ').trim());
}
/** 用户自己写在来样标记里的、在核对卡上改过的名称。 */
const toldBy = parsed => new Set([...parsed.edits?.values() || []].map(x => x.label).concat(parsed.blocks.flatMap(b => [...(b.original ?? b.text).matchAll(/\{\{([^{}]*)\}\}/g)].map(m => m[1].normalize('NFKC').trim().replace(/[:：]+$/,'').trim()))).filter(Boolean));
/**
 * 我们给同名的几栏起名时，括号里写着是哪一方、上面一格叫什么。写的字保存时认不出的，换成「（第几处）」，不为自己起的名字把模板拦下，来样的字也不带走。
 * 名称本身认不出的不动，照样拦。
 */
export function plainLabels(fields, parsed) {
  const told = toldBy(parsed), { words } = agreed(parsed.blocks), taken = new Set(fields.map(f => f.label));
  for (const f of fields) {
    const [,base,where] = /^(.+)（([^（）]*)）$/.exec(f.label) || [];
    if (!where || named(f.label,told,words) || !named(base,told,words)) continue;
    let n = 2;
    while (taken.has(base+'（第 '+n+' 处）')) n++;
    taken.add(f.label = base+'（第 '+n+' 处）');
  }
}
/** 一段写成一截一截的，字和填写位置隔开：「\n联系人\n⟦signer⟧\n」。两头都有隔开的记号，找的时候只会从一截的开头找到一截的末尾。 */
const cutUp = bits => { const own = bits.filter(Boolean); return own.length ? '\n'+own.join('\n')+'\n' : ''; }, slotOf = key => '⟦'+key+'⟧';
/**
 * 用户同意留下的字：lines 是每个部件里各段应该写成的样子，words 是一截一截的字。只比字母、汉字和数字。
 * whole 是整段，一查就有；一段在母版里可能从填写位置那里断成几行，查不到整段的再到 parted 里找它是哪一段的哪几截。
 */
function agreed(blocks) {
  const lines = new Map(), words = new Set();
  for (const b of blocks) {
    if (!['KEEP','FIELD'].includes(b.disposition)) continue;
    // 说是页码的那一段没有请用户看过，去掉页码和标点以后还有别的字的，不算同意留下。
    if (b.role === 'page' && b.disposition === 'KEEP' && /[^\d第页共ivxlc]/i.test(letters(b.text))) continue;
    const bits = [], slots = b.disposition === 'FIELD' ? [...b.slots].sort((x,y) => x.start-y.start || x.end-y.end) : [];
    let at = 0;
    for (const s of slots) { bits.push(letters(b.text.slice(at,s.start)),slotOf(s.key)); at = Math.max(at,s.end); }
    bits.push(letters(b.text.slice(at)));
    for (const x of bits) if (x && x[0] !== '⟦') words.add(x);
    const own = lines.get(b.part) || lines.set(b.part,{whole:new Set(),parted:new Set()}).get(b.part), line = cutUp(bits);
    own.whole.add(line);
    if (slots.length) own.parted.add(line);
  }
  return { lines, words };
}
const allowed = (line, kept) => !!kept && (kept.whole.has(line) || [...kept.parted].some(x => x.includes(line)));
/** 查一棵标记。odd 收下说不清的是哪一类。 */
function inspect(doc, context, odd, kept) {
  walk(doc,(n,parents) => {
    if (n.name === '#document') return;
    if (n.name === '#pi') { if (n.value !== 'xml version="1.0" encoding="UTF-8" standalone="yes"') odd('文件声明'); return; }
    if (n.name === '#text') {
      const at = parents.at(-1).name;
      // 不在段落里的字，下面一段一段看的时候看不到。
      if (at === 'w:t' ? n.value.trim() && !parents.some(x => x.name === 'w:p') : !knownText(at,n.value)) odd(at === 'w:t' ? '没有经过确认的文字' : '排版说明里的文字',n.value);
      return;
    }
    if (!n.attrs || !knownElement(n.name)) { odd('认不出的标记',n.name); return; }
    for (const [key,value] of Object.entries(n.attrs)) if (!knownValue(n.name,key,value,context)) odd(kindOf(n.name,key),n.name+'@'+key+'='+value);
    if (n.name !== 'w:p') return;
    // 一段一段地看：整段要正好是用户同意留下的某一段，或者那一段从填写位置断开的一截，多一个字、少一个字都不行。文本框里的段落另算。
    let text = '', paged = false;
    walk(n,c => { if (c !== n && c.name === 'w:p') return false; if (c.name === 'w:t') text += textOf(c); paged ||= /^w:(?:instrText|fldSimple)$/.test(c.name); });
    const bits = text.split(placeholder).map((x,i) => i%2 ? slotOf(x) : letters(x)), line = cutUp(bits);
    // 会变的页码，里面写着的数是我们填的样子。
    if (line && line !== cutUp([slotOf('BODY_FLOW')]) && !(paged && /^第?\d{1,3}页?(?:共\d{1,3}页)?$/.test(bits.join(''))) && !allowed(line,kept)) odd('没有经过确认的文字',text);
  });
}
const kindOf = (name, key) => /^w:(?:pStyle|rStyle|tblStyle|basedOn|next|link|style|numStyleLink|styleLink)$/.test(name) && /^w:(?:val|styleId)$/.test(key) ? '样式编号' : name === 'w:name' || name === 'w:lsdException' ? '样式名' :
  key === 'typeface' || /^w:(?:rFonts|font|altName|sym)$/.test(name) ? '字体名' : name === 'w:lvlText' ? '自动编号里的文字' : /^r:|relid$/.test(key) ? '关系编号' : key.startsWith('xmlns') ? '标记的来源' : '取值';
const same = (value, list) => list.every(key => Object.hasOwn(value,key)) && Object.keys(value).length === list.length;

/** 说不清的有哪几类，写成不能保存的理由。一样都没有时返回空。tell 只给开发时查原因用：是哪一类、什么内容。 */
export function strays(parsed, compiled, tell) {
  const found = new Set(), odd = (kind, what) => { found.add(kind); tell?.(kind,what); };
  try { review(parsed,compiled,odd); }
  catch { found.add('读不出来的部分'); }
  return found.size ? [{text:'模板里有说不清来历的内容（'+[...found].join('、')+'），怕是来样里的旧内容，没有保存。请用 Word 打开来样另存一份再导入；还是这样的，请换一份来样'}] : [];
}
function review(parsed, { cleanDocx, manifest, bindings, prototypes }, odd) {
  const files = readZip(cleanDocx), docs = new Map(), kept = agreed(parsed.blocks);
  for (const [part,data] of files) {
    if (picture.test(part)) { const kind = imageKind(data); if (!cleanImage(data,kind)?.equals(data)) odd('图片里的附带信息'); continue; }
    if (part !== TYPES && part !== ROOT && !own.test(part) && !own.test(part.replace(/_rels\/([^/]+)\.rels$/,'$1'))) { odd('文件名'); continue; }
    docs.set(part,parseXml(data));
  }
  const styles = new Set(all(docs.get('word/styles.xml'),'w:style').map(n => n.attrs['w:styleId'])), none = new Set();
  for (const [part,doc] of docs) {
    if (part === TYPES || part.endsWith('.rels')) {
      walk(doc,n => {
        if (n.name === '#document') return;
        const a = n.attrs || {}, there = path => files.has(path);
        const fine = n.name === 'Types' || n.name === 'Relationships' ? same(a,['xmlns']) && knownValue('w:document','xmlns',a.xmlns,{}) : n.name === 'Default' ? same(a,['Extension','ContentType']) && /^(?:rels|xml|png|jpe?g|gif|bmp)$/.test(a.Extension) && types.test(a.ContentType) :
          n.name === 'Override' ? same(a,['PartName','ContentType']) && there(a.PartName.slice(1)) && types.test(a.ContentType) : n.name === 'Relationship' && same(a,['Id','Type','Target']) && (part === ROOT ? a.Id === 'rId1' && a.Type === office+'officeDocument' && a.Target === MAIN :
          ours.link.test(a.Id) && a.Type.startsWith(office) && new RegExp('^(?:'+kinds+')$').test(a.Type.slice(office.length)) && there('word/'+a.Target));
        if (!fine) odd('部件清单');
      });
      continue;
    }
    const rels = docs.get(relPath(part)), links = new Set(all(rels,'Relationship').map(n => n.attrs.Id));
    inspect(doc,{styles,links},odd,story.test(part) && kept.lines.get(part));
  }
  // 填写位置和字段。名称是栏目词，或者是用户自己起的。
  const told = toldBy(parsed), keys = new Set(['BODY_FLOW']);
  for (const f of manifest.fields) {
    keys.add(f.key);
    if (!named(f.label,told,kept.words)) odd('栏目名',f.label);
    // 来样里的标记写成英文的，编号就是标记自己的名字，后来改了栏目名编号也不变。
    if (!keyed.test(f.key) && !told.has(f.key.replace(/_\d{1,3}$/,'')) && !told.has(f.key) || !['user_only','model'].includes(f.policy) || !['single','multi','cell'].includes(f.kind) || typeof f.required !== 'boolean' || !same(f,['key','label','required','policy','kind'])) odd('字段的设置');
  }
  if (!same(manifest,['fields','flow','maxHeadingLevel']) || typeof manifest.flow !== 'boolean' || ![0,2,3].includes(manifest.maxHeadingLevel)) odd('字段的设置');
  const { anchors, blanks = {}, beside = {}, boxes = {}, imprint, ...rest } = bindings, numbers = list => list.every(x => typeof x === 'number');
  if (Object.keys(rest).length || !anchors.every(a => same(a,['key','part']) && keys.has(a.key) && files.has(a.part)) || !Object.entries(blanks).every(([key,list]) => keys.has(key) && list.every(([text,line]) => printed.test(text) && typeof line === 'boolean')) ||
    !Object.keys(beside).every(key => keys.has(key)) || !numbers(Object.values(beside)) || !Object.entries(boxes).every(([part,list]) => files.has(part) && numbers(list)) || imprint !== undefined && !(Number.isInteger(imprint) && all(docs.get('word/document.xml'),'w:tbl')[imprint])) odd('填写位置的登记');
  const shell = xml => parseXml('<w:body '+Object.entries(spaces).map(([prefix,uri]) => 'xmlns:'+prefix+'="'+uri+'"').join(' ')+'>'+xml+'</w:body>');
  for (const [role,s] of Object.entries(JSON.parse(prototypes))) {
    const { xml, numbering, mark = '', auto = '', count = '', blank = [0,0], gap = false, full = true, long, was = {}, closing = true, ...more } = s;
    if (!/^(?:body|h[1-3])$/.test(role) || Object.keys(more).length || !['auto','manual'].includes(numbering) || !/^(?:部分|[篇编章节条])?$/.test(count) || blank.some(x => x !== 0 && x !== 1) || blank.length !== 2 || gap !== false || closing !== true || full !== true || !numbers(Object.values(was)) || !Object.keys(was).every(key => keys.has(key) || keyed.test(key)) || long && !(Object.keys(long).every(key => ['xml','cut','number'].includes(key)) && (long.cut ?? '：') === '：' && (long.number ?? true) === true)) odd('正文样子的登记');
    for (const text of [mark,auto]) if (text && !isMark(text)) odd('自动编号里的文字');
    for (const part of [xml,long?.xml]) if (part) inspect(shell(part),{styles,links:none},odd);
  }
}
