import { check } from './common.js';

const named = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const invalidChar = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]/u, invalidChars = new RegExp(invalidChar.source,'gu');
// 网页导出和旧软件会把看不见的控制字符写进正文，去掉后不影响内容。
const strip = text => invalidChar.test(text) ? text.replace(invalidChars,'') : text;
const qname = /[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/uy;
function valid(ok) { check(ok, 'INVALID_XML', '文档 XML 结构无效或包含不支持的声明。'); }
function decode(text) {
  if (!text.includes('&')) return text;
  return strip(text.replace(/&(?:#x[\da-fA-F]{1,8};|#\d{1,10};|(?:lt|gt|amp|quot|apos);)?/g, m => {
    valid(m !== '&');
    const key = m.slice(1, -1);
    if (Object.hasOwn(named, key)) return named[key];
    const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    // 有的软件把表情符号拆成两个编号来写，拼回一起后再查。
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }));
}
function escape(value) {
  valid(typeof value === 'string' && !invalidChar.test(value));
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll('\r', '&#13;');
}
export const el = (name, attrs = {}, children = []) => ({ name, attrs, children });
export const txt = value => ({ name: '#text', value });
export const child = (node, name) => node?.children?.find(n => n.name === name);
export function all(node, name) {
  const result = [];
  walk(node, n => { if (n.name === name) result.push(n); });
  return result;
}
export function walk(node, visit, parents = []) {
  if (!node || visit(node, parents) === false || !node.children) return;
  parents.push(node);
  for (const item of node.children) walk(item, visit, parents);
  parents.pop();
}
/** 去掉外层节点时，把它声明的命名空间交给留下的子节点，避免前缀失效。 */
export function lift(wrapper, children = wrapper.children) {
  const spaces = Object.entries(wrapper.attrs || {}).filter(([key]) => key.startsWith('xmlns'));
  if (spaces.length) for (const n of children) if (n.attrs) n.attrs = {...Object.fromEntries(spaces),...n.attrs};
  return children;
}
// 各家软件给同一套标记起的前缀不同，还有「严格」格式用另一套网址。读进来时统一成 Word 的写法，后面只认这一种。
const OFFICE = 'http://schemas.openxmlformats.org/', MS = 'http://schemas.microsoft.com/office/';
const prefixes = new Map(Object.entries({
  w:OFFICE+'wordprocessingml/2006/main', r:OFFICE+'officeDocument/2006/relationships', m:OFFICE+'officeDocument/2006/math',
  wp:OFFICE+'drawingml/2006/wordprocessingDrawing', a:OFFICE+'drawingml/2006/main', pic:OFFICE+'drawingml/2006/picture',
  mc:OFFICE+'markup-compatibility/2006', v:'urn:schemas-microsoft-com:vml', o:'urn:schemas-microsoft-com:office:office', w10:'urn:schemas-microsoft-com:office:word',
  wps:MS+'word/2010/wordprocessingShape', wpg:MS+'word/2010/wordprocessingGroup', wpc:MS+'word/2010/wordprocessingCanvas',
  w14:MS+'word/2010/wordml', wp14:MS+'word/2010/wordprocessingDrawing', asvg:MS+'drawing/2016/SVG/main'
}).map(([prefix,uri]) => [uri,prefix]));
// 关系表和类型表按规定不带前缀。
for (const name of ['relationships','content-types']) prefixes.set(OFFICE+'package/2006/'+name,'');
export const usual = uri => uri.replace(/^http:\/\/purl\.oclc\.org\/ooxml\/(\w+)\//,(_,area) => OFFICE+area+'/2006/');
const listed = /^(?:mc:(?:Ignorable|MustUnderstand|ProcessContent)|Requires)$/;
function readText(bytes) {
  const [a,b] = bytes, wide = a === 0xff && b === 0xfe || a === 0x3c && !b ? 'utf-16le' : a === 0xfe && b === 0xff || !a && b === 0x3c ? 'utf-16be' : '';
  if (wide) return new TextDecoder(wide).decode(bytes);
  try { return new TextDecoder('utf-8',{ fatal:true }).decode(bytes); }
  catch (e) {
    // 声明是国标编码的才按国标读，其余当作损坏。
    if (!/^[^>]{0,80}encoding\s*=\s*["'](?:gb|x-gbk|cp936)/i.test(Buffer.from(bytes.subarray(0,120)).toString('latin1'))) valid(false);
    return new TextDecoder('gb18030').decode(bytes);
  }
}
export const textOf = node => all(node, '#text').map(n => n.value).join('');
/** 先看全文有没有标记要改用常用前缀。绝大多数文件没有，返回空，不必逐个改名。 */
function renaming(s) {
  const wanted = new Set();
  for (const [,prefix = '',a,b] of s.matchAll(/\sxmlns(?::([^\s=]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const name = prefixes.get(usual(a ?? b));
    if (name !== undefined && name !== prefix) wanted.add(name);
  }
  if (!wanted.size) return undefined;
  // 要用的前缀被别的标记占着时，前面加 x 让开。本来就叫这个名字的再加一个 x。
  const names = [...wanted].filter(Boolean), taken = names.length && new RegExp('^x*(?:'+names.join('|')+')$');
  return (uri, prefix) => prefixes.get(uri) ?? (taken && taken.test(prefix) ? 'x'+prefix : prefix);
}
/** 按命名空间把元素和属性改成统一的前缀。认不出的命名空间保持原样。 */
function rename(node, ns, target) {
  const prefixOf = prefix => target(ns[prefix],prefix);
  const own = name => {
    const at = name.indexOf(':'), prefix = prefixOf(at < 0 ? '' : name.slice(0,at));
    return prefix ? prefix+':'+name.slice(at+1) : name.slice(at+1);
  };
  const attrs = Object.create(null);
  for (const [key,value] of Object.entries(node.attrs)) {
    if (key === 'xmlns' || key.startsWith('xmlns:')) {
      const prefix = target(value,key.slice(6));
      attrs[prefix ? 'xmlns:'+prefix : 'xmlns'] = value;
      continue;
    }
    // 不带前缀的属性不属于任何命名空间。
    const name = key.includes(':') ? own(key) : key;
    attrs[name] = listed.test(name) ? value.split(/\s+/).filter(Boolean).map(prefixOf).join(' ') : value;
  }
  node.name = own(node.name);
  node.attrs = attrs;
}
export function parseXml(input) {
  const s = strip(typeof input === 'string' ? input : readText(input)).replace(/^\ufeff/, '');
  const doc = el('#document');
  const stack = [doc], names = [''], namespaces = [{ xml: 'http://www.w3.org/XML/1998/namespace' }];
  const target = renaming(s);
  let i = 0, count = 0, roots = 0;
  function take(re) {
    re.lastIndex = i;
    const m = re.exec(s);
    valid(m);
    i = re.lastIndex;
    return m[0];
  }
  function ws() { return take(/[ \n\t\r]*/y); }
  function until(stop, skip) {
    const end = s.indexOf(stop, i + skip);
    valid(end >= 0);
    const value = s.slice(i + skip, end);
    i = end + stop.length;
    return value;
  }
  while (i < s.length) {
    const parent = stack.at(-1);
    check(++count <= 1000000 && stack.length <= 512,'INVALID_DOCX','文档内容太多，或者层层嵌套得太深。请只留下一份公文，另存后再导入。');
    if (s[i] !== '<') {
      const raw = take(/[^<]+/y);
      valid(parent !== doc || !raw.trim());
      parent.children.push(txt(decode(raw)));
    } else if (s.startsWith('<?', i)) {
      const value = until('?>', 2);
      valid(/^[\w:.-]+(?:\s|$)/.test(value));
      parent.children.push({ name: '#pi', value });
    } else if (s.startsWith('<!--', i)) {
      parent.children.push({ name: '#comment', value: until('-->', 4) });
    } else if (s.startsWith('<![CDATA[', i)) {
      valid(parent !== doc);
      parent.children.push(txt(until(']]>', 9)));
    } else if (s.startsWith('</', i)) {
      i += 2;
      valid(stack.length > 1 && take(qname) === names.pop());
      stack.pop();
      namespaces.pop();
      ws();
      valid(s[i++] === '>');
    } else {
      i++;
      const node = el(take(qname), Object.create(null));
      const ns = Object.create(namespaces.at(-1));
      if (parent === doc) valid(++roots === 1);
      let attrs = 0;
      for (;;) {
        const gap = ws();
        if (s[i] === '/' || s[i] === '>') break;
        valid(gap && ++attrs <= 256);
        const key = take(qname);
        valid(!Object.hasOwn(node.attrs, key));
        ws();
        valid(s[i++] === '=');
        ws();
        const quote = s[i++];
        valid(quote === '"' || quote === "'");
        const raw = until(quote, 0);
        valid(!raw.includes('<'));
        node.attrs[key] = decode(raw);
        if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
        const uri = node.attrs[key] = usual(node.attrs[key]), prefix = key.slice(6);
        if (uri !== raw && raw.startsWith('http://purl.')) doc.strict = true;
        Object.defineProperty(ns, prefix, { value: uri });
      }
      for (const key of [node.name, ...Object.keys(node.attrs)]) {
        const prefix = key.split(':')[0];
        if (key.includes(':') && prefix !== 'xmlns') valid(typeof ns[prefix] === 'string' && ns[prefix]);
      }
      // 「可忽略」名单里有没声明的前缀时，Word 会说文件损坏。有的脚本改写文件后就是这样。
      const ignorable = Object.keys(node.attrs).find(key => key.endsWith(':Ignorable'));
      if (ignorable) node.attrs[ignorable] = node.attrs[ignorable].split(/\s+/).filter(prefix => prefix && ns[prefix]).join(' ');
      names.push(node.name);
      if (target) rename(node, ns, target);
      parent.children.push(node);
      if (s[i] === '/') {
        i++;
        names.pop();
      } else {
        stack.push(node);
        namespaces.push(ns);
      }
      valid(s[i++] === '>');
    }
  }
  valid(roots === 1 && stack.length === 1);
  return doc;
}
export function serializeXml(n) {
  if (n.name === '#text') return escape(n.value);
  if (n.name === '#pi') return '<?' + n.value + '?>';
  if (n.name === '#comment') return '<!--' + n.value + '-->';
  // 根节点以外只会有空白。Word 在声明后面写的换行转成 &#13; 就不合法了，直接省去。
  if (n.name === '#document') return n.children.filter(c => c.name !== '#text').map(serializeXml).join('');
  const inner = n.children.map(serializeXml).join('');
  const attrs = Object.entries(n.attrs).map(([key, value]) => ' ' + key + '="' + escape(value) + '"').join('');
  return '<' + n.name + attrs + (inner ? '>' + inner + '</' + n.name + '>' : '/>');
}
