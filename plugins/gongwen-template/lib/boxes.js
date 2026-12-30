import { lineHeight, pitchOf } from './adjust.js';
import { linesOf } from './closing.js';
import { length, styleOf } from './graphics.js';
import { all, child, walk } from './xml.js';

const holder = /^(?:wps:wsp|v:(?:shape|rect|roundrect))$/, inset = 91440;
const add = (attrs, key, more) => { attrs[key] = String(Math.round(Number(attrs[key])+more)); };
/**
 * 一个文本框里能写字的宽度，和让它长高的办法，单位都是 EMU。新旧两种画法各写各的大小。
 * 套在组合图形里的，外框跟着长，比例不变。竖着写字的、套了几层的、读不出大小的不管，返回空。
 */
function frame(host, parents) {
  const groups = parents.filter(n => /^(?:wpg:(?:wgp|grpSp)|v:group)$/.test(n.name)), group = groups[0];
  if (groups.length > 1) return;
  if (host.name === 'wps:wsp') {
    const size = (n, props, name) => child(child(child(n,props),'a:xfrm'),name)?.attrs, own = size(host,'wps:spPr','a:ext'), outer = size(group,'wpg:grpSpPr','a:ext'), inner = size(group,'wpg:grpSpPr','a:chExt');
    const text = child(host,'wps:bodyPr')?.attrs || {}, ratio = key => group ? outer?.[key]/inner?.[key] : 1, whole = child(parents.findLast(n => /^wp:(?:anchor|inline)$/.test(n.name)),'wp:extent')?.attrs;
    if (!own || !whole || !(ratio('cy') > 0) || (text.vert || 'horz') !== 'horz') return;
    return { width:own.cx*ratio('cx')-(text.lIns ?? inset)-(text.rIns ?? inset), grow(more) {
      const scaled = more/ratio('cy');
      add(own,'cy',scaled);
      add(whole,'cy',more);
      if (group) { add(inner,'cy',scaled); add(outer,'cy',more); }
    } };
  }
  const style = styleOf(host), outer = group && styleOf(group), space = (group?.attrs.coordsize || '').split(',').map(Number), text = child(host,'v:textbox')?.attrs || {};
  const ratio = (key, i) => group ? length(outer[key])/space[i] : 1, size = (key, i) => (group ? Number(style[key]) : length(style[key]))*ratio(key,i), [left,,right] = (text.inset || '').split(',').map(t => t.trim() ? length(t) : inset);
  if (!(size('height',1) > 0) || /layout-flow:\s*vertical/.test(text.style)) return;
  const put = (n, height) => { n.attrs.style = n.attrs.style.replace(/(^|;)(\s*)height:[^;]*/,'$1$2height:'+Math.round(height*100)/100+(n === host && group ? '' : 'pt')); };
  return { width:size('width',0)-(left ?? inset)-(right ?? inset), grow(more) {
    const scaled = more/ratio('height',1);
    put(host,group ? Number(style.height)+scaled : (length(style.height)+more)/12700);
    if (group) { put(group,(length(outer.height)+more)/12700); group.attrs.coordsize = [space[0],Math.round(space[1]+scaled)].join(','); }
  } };
}
/** 写着要填内容的文本框，按出现的先后：里面的字排下来有多高（二十分之一磅），和让框长高的办法。holds 判断一段是不是要填的。 */
export function textBoxes(doc, formatter, holds) {
  const found = [], pitch = pitchOf(all(doc,'w:sectPr').at(-1));
  walk(doc,(n,parents) => {
    if (n.name !== 'w:txbxContent') return;
    const list = all(n,'w:p'), host = list.some(holds) && parents.findLast(p => holder.test(p.name)), at = host && frame(host,parents);
    if (at?.width > 0) found.push({ node:n, grow:more => at.grow(more*635), tall:Math.round(list.reduce((sum,p) => sum+Math.max(1,linesOf(p,formatter,at.width/635).length)*lineHeight(p,formatter,pitch),0)) });
  });
  return found;
}
