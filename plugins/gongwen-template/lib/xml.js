import { check } from './common.js';

const named = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const invalidChar = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]/u;
const qname = /[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/uy;
function valid(ok) { check(ok, 'INVALID_XML', '文档 XML 结构无效或包含不支持的声明。'); }
function decode(text) {
  return text.replace(/&(?:#x[\da-fA-F]{1,8};|#\d{1,10};|(?:lt|gt|amp|quot|apos);)?/g, m => {
    valid(m !== '&');
    const key = m.slice(1, -1);
    if (Object.hasOwn(named, key)) return named[key];
    const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    valid(code <= 0x10ffff);
    const char = String.fromCodePoint(code);
    valid(!invalidChar.test(char));
    return char;
  });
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
export const textOf = node => all(node, '#text').map(n => n.value).join('');
export function parseXml(input) {
  const s = (typeof input === 'string' ? input : new TextDecoder('utf8', { fatal: true }).decode(input)).replace(/^\ufeff/, '');
  valid(!invalidChar.test(s) && !/<!\s*(?:DOCTYPE|ENTITY)/i.test(s));
  const doc = el('#document');
  const stack = [doc], namespaces = [{ xml: 'http://www.w3.org/XML/1998/namespace' }];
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
    valid(++count <= 350000 && stack.length <= 128);
    if (s[i] !== '<') {
      const raw = take(/[^<]+/y);
      valid(!raw.includes(']]>') && (parent !== doc || !raw.trim()));
      parent.children.push(txt(decode(raw)));
    } else if (s.startsWith('<?', i)) {
      const value = until('?>', 2);
      valid(/^[\w:.-]+(?:\s|$)/.test(value));
      parent.children.push({ name: '#pi', value });
    } else if (s.startsWith('<!--', i)) {
      const value = until('-->', 4);
      valid(!value.includes('--') && !value.endsWith('-'));
      parent.children.push({ name: '#comment', value });
    } else if (s.startsWith('<![CDATA[', i)) {
      valid(parent !== doc);
      parent.children.push(txt(until(']]>', 9)));
    } else if (s.startsWith('</', i)) {
      i += 2;
      valid(stack.length > 1 && take(qname) === stack.pop().name);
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
        if (key.startsWith('xmlns:')) Object.defineProperty(ns, key.slice(6), { value: node.attrs[key] });
      }
      for (const key of [node.name, ...Object.keys(node.attrs)]) {
        const prefix = key.split(':')[0];
        if (key.includes(':') && prefix !== 'xmlns') valid(typeof ns[prefix] === 'string' && ns[prefix]);
      }
      parent.children.push(node);
      if (s[i] === '/') i++;
      else {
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
