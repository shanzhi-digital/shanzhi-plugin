import { all, child, textOf, walk } from './xml.js';
import { isRed } from './format.js';

// 浮动图形的位置写在元素文字里，如 <wp:posOffset>375920</wp:posOffset>，属于版式数据，不是正文。
// 只放行整数和枚举值，其他内容一律视为无效。
const integer = text => /^[+-]?\d{1,10}$/.test(text) && Math.abs(Number(text)) <= 0x7fffffff ? String(Number(text)) : '';
const oneOf = (...values) => text => values.includes(text) ? text : '';
const rules = {
  'wp:positionH':{ 'wp:posOffset':integer, 'wp:align':oneOf('left','right','center','inside','outside'), 'wp14:pctPosHOffset':integer },
  'wp:positionV':{ 'wp:posOffset':integer, 'wp:align':oneOf('top','bottom','center','inside','outside'), 'wp14:pctPosVOffset':integer },
  'wp14:sizeRelH':{ 'wp14:pctWidth':integer },
  'wp14:sizeRelV':{ 'wp14:pctHeight':integer }
};
export const isPosition = (parent, n) => rules[parent?.name]?.[n.name] !== undefined;
/** 位置元素返回规范化后的值，无效时为空串。其他元素返回 undefined。 */
export function positionValue(parent, n) {
  return rules[parent.name]?.[n.name]?.(textOf(n).trim());
}
const position = n => {
  const item = n?.children.find(c => positionValue(n,c) !== undefined);
  return [n?.attrs.relativeFrom,item?.name,item && positionValue(n,item) || '?'].join(':');
};
export const containers = ['w:drawing','w:pict','mc:AlternateContent'];
const shapes = /^v:(?:line|rect|roundrect|oval|polyline|curve|arc|shape|group)$/;
const drawn = /^(?:wps:wsp|v:(?:line|rect|roundrect|oval|polyline|curve|arc|shape))$/;
// 样式里的中文和邮箱会在清理时去掉（字体名除外），不参与比对。
const readable = /[\u3400-\u9fff@]/;
export const plainStyle = style => style.split(';').filter(item => !readable.test(item)).join(';');
const discarded = /^(?:w:(?:del|moveFrom|object|control)|w14:conflictDel)$/;
const some = (root, test) => {
  let found = false;
  walk(root,n => { if (found) return false; if (test(n)) found = true; });
  return found;
};
// 图片可以是独立图片，也可以是形状的图片填充。超链接同样带关系编号，不算图片。
export const hasImage = root => some(root,n => !!n.attrs && !/hlink/i.test(n.name) &&
  Object.keys(n.attrs).some(key => /^(?:r:(?:embed|link|id|pict)|o:relid)$/.test(key)));
/** 图片之外还有没有线条、文本框等图形。备用画法与新画法是同一图形，以新画法为准。 */
export function hasShape(root) {
  const choice = root.name === 'mc:AlternateContent' && child(root,'mc:Choice');
  return some(choice || root,n => drawn.test(n.name) && !hasImage(n));
}
/** 单纯的图片。网页里粘来的图片常丢了图源，只剩一个空的图片框，也算。 */
export const isPicture = root => !hasShape(root) && (hasImage(root) || some(root,n => n.name === 'pic:pic' || n.name === 'v:imagedata'));
/**
 * 列出线条、文本框等浮动图形及其位置，供来样、母版和成品逐项比对。
 * 纯图片由用户在核对卡单独取舍，不列入。skip 用于跳过隐藏文字等本就要清除的节点。
 * owners 是图形所在的各层段落，用来判断它是否随段落一起被清除。
 */
export function graphicItems(root, skip = () => false) {
  const found = [], add = (parts,parents) => found.push({item:parts.join('|'),owners:parents.filter(p => p.name === 'w:p')});
  walk(root,(n,parents) => {
    if (discarded.test(n.name) || skip(n) || isSignature(n)) return false;
    const picture = () => isPicture(n);
    if (n.name === 'wp:anchor') {
      if (!picture()) {
        const {cx,cy} = child(n,'wp:extent')?.attrs || {};
        add(['anchor',position(child(n,'wp:positionH')),position(child(n,'wp:positionV')),cx,cy],parents);
      }
      return;
    }
    // 兼容分支里的 VML 是同一图形的备用画法，不重复计数。
    if (shapes.test(n.name) && !parents.some(p => p.name === 'mc:AlternateContent')) {
      if (!picture()) add([n.name,plainStyle(n.attrs.style || ''),n.attrs.from,n.attrs.to],parents);
      return false;
    }
  });
  return found;
}
export const graphics = (root, skip) => graphicItems(root,skip).map(({item}) => item);
/** 返回 expected 中有而 actual 中没有的图形，同样的图形按数量计算。 */
export function lostGraphics(expected, actual) {
  const rest = [...actual];
  return expected.filter(item => {
    const i = rest.indexOf(item);
    if (i >= 0) rest.splice(i,1);
    return i < 0;
  });
}
/** 图形类型没写明是第几种时，小智办公自带的转换器整份打不开。编号就在类型的名字里，照着补上。 */
export function typeShapes(doc) {
  let found = false;
  walk(doc,n => {
    const spt = n.name === 'v:shapetype' && !n.attrs['o:spt'] && /^_x0000_t(\d+)$/.exec(n.attrs.id || '')?.[1];
    if (spt) found = !!(n.attrs['o:spt'] = spt);
  });
  const root = found && doc.children.find(n => n.attrs);
  if (root) root.attrs['xmlns:o'] ||= 'urn:schemas-microsoft-com:office:office';
}
export const missingPosition = item => /(?:^|\|)anchor\|.*:\?(?:\||$)/.test(item);

// 排版线条只有直线、直连接符和矩形三种画法。手绘签名、文本框、艺术字和图片都不算。
const plainShape = n => n.name === 'a:prstGeom' ? /^(?:line|straightConnector1|rect)$/.test(n.attrs.prst) :
  n.name === 'v:shape' ? /^#_x0000_t(?:20|32)$/.test(n.attrs.type) : /^v:(?:line|rect)$/.test(n.name);
const notPlain = /^(?:a:custGeom|wps:txbx|w:txbxContent|v:(?:textbox|textpath|group|roundrect|oval|polyline|curve|arc)|pic:pic|wpg:\w+|wpc:\w+|w14:contentPart|o:(?:ink|signatureline))$/;
export function isPlainLine(root) {
  let lines = 0, other = hasImage(root);
  walk(root,n => {
    if (plainShape(n)) lines++;
    else if (notPlain.test(n.name) || n.name === 'a:prstGeom' || n.name === 'v:shape') other = true;
  });
  return lines > 0 && !other;
}
const lineShape = /^(?:wps:wsp|v:(?:line|shape|rect|roundrect|oval))$/, colour = text => (text || '').replace(/^#/,'').replace(/\s.*$/s,'').replace(/^([\da-f])([\da-f])([\da-f])$/i,'$1$1$2$2$3$3');
/** 图形里有没有红色的直线，多半是红头下面或函的页底的红线。 */
export const hasRedLine = root => some(root,n => lineShape.test(n.name) && isPlainLine(n) && [n.attrs.strokecolor,n.attrs.fillcolor,...all(n,'a:srgbClr').map(c => c.attrs.val)].some(v => isRed(colour(v))));
// 手写墨迹和签名栏一律不进模板。整个图形只有它们时连同外框一起去掉，避免留下空壳。
const signing = /^(?:o:(?:ink|signatureline)|v:signatureline|w14:contentPart)$/;
// 与其他图形组合在一起时，只去掉直接带有墨迹或签名标记的那个形状。
export const isSignature = n => containers.includes(n.name) ? some(n,c => signing.test(c.name)) && !some(n,plainShape) :
  drawn.test(n.name) && n.children.some(c => signing.test(c.name));
/** 自由绘制的图形，可能是手绘签名，无法自动判断。 */
export const isFreehand = n => n.name === 'a:custGeom' || /^v:(?:polyline|curve)$/.test(n.name) ||
  n.name === 'v:shape' && !!n.attrs.path;
/**
 * 取出段落里的排版线条，连同所在 run 的格式和局部命名空间声明，供移到新的段落。
 * 返回 runs 和被放弃的其他图形数量。
 */
export function lineRuns(p) {
  const runs = [];
  let dropped = 0;
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p') return false;
    if (!containers.includes(n.name)) return;
    const run = parents.findLast(a => a.name === 'w:r');
    // 正文首段不保留图片，先去掉图片再看剩下的是不是单纯的线条。
    const kept = withoutPictures(n);
    if (!isPlainLine(kept)) { if (!hasImage(n) || hasShape(n)) dropped++; return false; }
    const spaces = Object.fromEntries(parents.slice(parents.indexOf(p)).flatMap(a =>
      Object.entries(a.attrs || {}).filter(([key]) => key.startsWith('xmlns'))));
    const props = child(run,'w:rPr');
    runs.push({ name:'w:r',attrs:spaces,children:[...(props ? [structuredClone(props)] : []),kept] });
    return false;
  });
  return { runs,dropped };
}
function withoutPictures(n) {
  const copy = structuredClone(n);
  walk(copy,c => { if (c.children) c.children = c.children.filter(x => !(x.attrs && x.name !== 'mc:Fallback' && hasImage(x) && !hasShape(x))); });
  return copy;
}
/** 段落里除图形以外的内容。 */
export function withoutGraphics(p) {
  const copy = structuredClone(p);
  walk(copy,n => { if (n.children) n.children = n.children.filter(c => !containers.includes(c.name)); });
  return copy;
}
