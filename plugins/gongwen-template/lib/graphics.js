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
/** 画线要的四样：线型、粗细（八分之一磅）、间距、颜色。 */
export const border = (sz = 6, color = '') => ({'w:val':'single','w:sz':String(Math.min(24,Math.max(2,Math.round(sz)))),'w:space':'0','w:color':/^[\da-f]{6}$/i.test(color) ? color : 'auto'});
const mm = 36000, twip = 635;
/** 带单位的长度换成 EMU，没写单位的按磅算。 */
export const length = text => { const m = /^(-?[\d.]+)(pt|mm|cm|in)?$/.exec((text || '').trim()); return m ? Number(m[1])*{pt:1,mm:72/25.4,cm:720/25.4,in:72}[m[2] || 'pt']*12700 : NaN; };
/** 老式画法写在 style 里的位置和大小。 */
export const styleOf = n => Object.fromEntries((n.attrs.style || '').split(';').filter(x => x.includes(':')).map(x => [x.slice(0,x.indexOf(':')).trim(),x.slice(x.indexOf(':')+1).trim()]));
/** 老式画法的宽度。Word 自带的水平线宽度写 0 的是通栏，占几成写在 hrpct 里（千分之几）；版心按 A4 的 156 毫米算。 */
const widthOf = (n, style) => /^(?:t|true|1)$/.test(n?.attrs['o:hr'] || '') && !parseFloat(style.width) ? 156*(Number(n.attrs['o:hrpct']) || 1000)/1000+'mm' : style?.width;
/** 图形多宽、多高，单位是 EMU。读不出来的算 0。 */
export function sizeOf(c) {
  const size = all(child(c,'mc:Choice') || c,'wp:extent')[0]?.attrs;
  if (size) return [Number(size.cx) || 0,Number(size.cy) || 0];
  const found = all(c,'v:group').concat(['v:line','v:shape','v:rect','v:roundrect','v:oval'].flatMap(name => all(c,name)))[0], style = found && styleOf(found), at = [found?.attrs.from,found?.attrs.to].map(p => (p || '').split(',').map(length));
  return [widthOf(found,style),style?.height].map((text,i) => length(text) || Math.abs(at[1][i]-at[0][i]) || 0);
}
/**
 * 图形里的横线，每条给出高度 y（二十分之一磅）和画成边框要的 attrs。扁的矩形、扁的图片也是线。几条线组合在一起的逐条给出；还画着别的东西的不算，返回空。
 * from 为空的，y 从所在段落算起；是 page 或 margin 的，从页面顶端或版心顶端算起。
 */
export function strokes(c) {
  const root = child(c,'mc:Choice') || c, at = all(root,'wp:anchor')[0] || all(root,'wp:inline')[0], found = [];
  let other = false;
  // 画得有点斜的线，高差不是粗细；扁的矩形和图片，高度就是粗细。
  const add = (y, wide, tall, thick, color) => { if (tall < 2*mm && wide > 60*mm) found.push({y:y/twip,attrs:border((thick || 9525)/12700*8,colour(color))}); else if (tall >= 2*mm) other = true; };
  if (at) {
    const place = child(at,'wp:positionV'), size = child(at,'wp:extent')?.attrs, group = child(all(at,'wpg:grpSpPr')[0],'a:xfrm'), box = name => child(group,name)?.attrs, scale = Number(box('a:ext')?.cy)/Number(box('a:chExt')?.cy) || 1, across = Number(box('a:ext')?.cx)/Number(box('a:chExt')?.cx) || 1;
    for (const n of all(at,'wps:wsp')) {
      const own = child(child(n,'wps:spPr'),'a:xfrm'), {cx,cy} = child(own,'a:ext')?.attrs || {}, ln = all(n,'a:ln')[0], color = all(ln,'a:srgbClr')[0] || all(n,'a:srgbClr')[0], thick = all(n,'a:prstGeom')[0]?.attrs.prst === 'rect' ? Number(cy ?? size?.cy) : Number(ln?.attrs.w);
      if (!isPlainLine(n)) other = true;
      else if (group) add((Number(child(own,'a:off')?.attrs.y)-Number(box('a:chOff')?.y || 0))*scale,cx*across,cy*scale,thick,color?.attrs.val);
      else add(0,Number(size?.cx),Number(size?.cy),thick,color?.attrs.val);
    }
    if (isPicture(c)) add(0,Number(size?.cx),Number(size?.cy),Number(size?.cy),'');
    const rel = place?.attrs.relativeFrom, from = !place || /^(?:paragraph|line)$/.test(rel) ? '' : /page|bottomMargin/.test(rel) ? 'page' : 'margin', y = Number(textOf(child(place,'wp:posOffset')))/twip || 0;
    return other ? [] : found.map(line => ({...line,from,y:line.y+(child(place,'wp:align') || rel === 'bottomMargin' ? 1e5 : y)}));
  }
  const group = all(root,'v:group')[0], outer = group && styleOf(group), space = (group?.attrs.coordsize || '').split(',').map(Number), origin = (group?.attrs.coordorigin || '').split(',').map(Number);
  const ratio = i => length(outer[i ? 'height' : 'width'])/space[i] || 1;
  let rel = '';
  walk(root,n => {
    if (n === group || !shapes.test(n.name)) return;
    const style = styleOf(n), ends = n.attrs.from && n.attrs.to ? [n.attrs.from,n.attrs.to].map(p => p.split(',')) : null, num = (text, i) => group ? Number(text)*ratio(i) : length(text), shift = group ? (Number(origin[1]) || 0)*ratio(1) : 0;
    if (!isPlainLine(n)) { other = true; return false; }
    const y = ends ? num(ends[0][1],1) : num(group ? style.top : style['margin-top'] ?? style.top ?? '0',1), wide = ends ? num(ends[1][0],0)-num(ends[0][0],0) : num(widthOf(n,style),0), tall = ends ? Math.abs(num(ends[1][1],1)-num(ends[0][1],1)) : num(style.height || '0',1);
    add((y || 0)-shift+(group ? length(outer['margin-top'] ?? outer.top ?? '0') || 0 : 0),Math.abs(wide),tall || 0,n.name === 'v:rect' ? tall : length(n.attrs.strokeweight || child(n,'v:stroke')?.attrs.weight),n.attrs.strokecolor || child(n,'v:stroke')?.attrs.color);
    rel = (outer || style)['mso-position-vertical-relative'] || '';
    return false;
  });
  return other ? [] : found.map(line => ({...line,from:/^(?:text|line)?$/.test(rel) ? '' : /page/.test(rel) ? 'page' : 'margin'}));
}
export const hasRed = root => some(root,n => [n.attrs?.strokecolor,n.attrs?.fillcolor,n.name === 'v:stroke' && n.attrs.color,n.name === 'a:srgbClr' && n.attrs.val].some(v => v && isRed(colour(v))));
/** 图形里有没有红色的直线，多半是红头下面或函的页底的红线。 */
export const hasRedLine = root => some(root,n => lineShape.test(n.name) && isPlainLine(n) && hasRed(n));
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
 */
export function lineRuns(p) {
  const runs = [];
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p') return false;
    if (!containers.includes(n.name)) return;
    const run = parents.findLast(a => a.name === 'w:r');
    // 正文首段不保留图片，先去掉图片再看剩下的是不是单纯的线条。
    const kept = withoutPictures(n);
    if (!isPlainLine(kept)) return false;
    const spaces = Object.fromEntries(parents.slice(parents.indexOf(p)).flatMap(a =>
      Object.entries(a.attrs || {}).filter(([key]) => key.startsWith('xmlns'))));
    const props = child(run,'w:rPr');
    runs.push({ name:'w:r',attrs:spaces,children:[...(props ? [structuredClone(props)] : []),kept] });
    return false;
  });
  return runs;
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
