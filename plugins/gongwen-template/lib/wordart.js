import { all, el, txt, walk } from './xml.js';
import { textWidth } from './format.js';

// 旧版艺术字的文字只写在图形的属性里，别处读不到，直接去掉会让红头无声消失。改成同样位置、同样大小的文本框，后面按普通文字处理。
const units = { pt:1, in:72, cm:28.35, mm:2.835, pc:12, px:0.75, emu:1/12700 };
const names = { red:'FF0000', maroon:'800000', black:'000000', blue:'0000FF', navy:'000080', green:'008000', yellow:'FFFF00', gray:'808080' };
const off = value => /^(?:f|false|0)$/i.test(value || '');
const styleOf = n => new Map((n.attrs.style || '').split(';').map(item => item.split(/:(.*)/s).slice(0,2).map(x => (x || '').trim())));
/** 图形的宽、高、左、上，单位为磅。组合里面的按组合自己的刻度换算。 */
function boxOf(shape, groups) {
  const group = groups.at(-1), outer = group && boxOf(group,groups.slice(0,-1)), pair = (text,other) => (text || other).split(',').map(Number), style = styleOf(shape);
  const grid = pair(group?.attrs.coordsize,'1000,1000'), origin = pair(group?.attrs.coordorigin,'0,0');
  const read = (key,i) => {
    const [,number,unit] = /^(-?[\d.]+)\s*([a-z]*)$/i.exec(style.get(key) || '') || [];
    return Number(number)*(units[unit] ?? (group ? outer[i]/grid[i] : units.px)) || 0;
  };
  const [width,height] = ['width','height'].map(read);
  return [width,height,...['left','top'].map((key,i) => read(key,i)+read('margin-'+key,i)+(group ? outer[i+2]-origin[i]*outer[i]/grid[i] : 0))];
}
/** 填充颜色，没有填充或填的是白色时取描边的颜色。 */
function colourOf(shape) {
  const read = value => {
    const text = (value || '').trim().split(/\s/)[0].toLowerCase(), hex = /^#([\da-f]{6}|[\da-f]{3})$/.exec(text)?.[1];
    return names[text] || (hex?.length === 3 ? hex.replace(/./g,'$&$&') : hex || '').toUpperCase();
  };
  return [off(shape.attrs.filled) ? '' : shape.attrs.fillcolor,off(shape.attrs.stroked) ? '' : shape.attrs.strokecolor].map(read).find(c => c && c !== 'FFFFFF');
}
function textBox(shape, lines, [width,height], font) {
  // 艺术字会撑满整个图形。按行高定字号，再按宽度压扁或拉宽。西文字母宽窄不一，按宽的算，免得折行后看不见。
  const line = height/lines.length, ems = Math.max(...lines.map(text => textWidth(text.replace(/[!-~]/g,'一').replace(/ /g,'a'),1)/20));
  const scale = Math.min(600,Math.floor(97*width/(ems*line*0.92))), size = line*0.92*Math.min(1,scale/33);
  const family = (font.get('font-family') || '').split(',')[0].replace(/["']/g,'').trim(), color = colourOf(shape), whole = n => String(Math.max(1,Math.floor(n)));
  const run = text => el('w:r',{},[el('w:rPr',{},[
    ...(family ? [el('w:rFonts',{'w:ascii':family,'w:hAnsi':family,'w:eastAsia':family})] : []),
    ...(/^(?:bold|[6-9]00)$/.test(font.get('font-weight') || '') ? [el('w:b')] : []),
    ...(color ? [el('w:color',{'w:val':color})] : []),
    el('w:w',{'w:val':whole(Math.max(33,scale))}),el('w:sz',{'w:val':whole(Math.min(1638,size)*2)})
  ]),el('w:t',{'xml:space':'preserve'},[txt(text)])]);
  return el('v:textbox',{inset:'0,0,0,0'},[el('w:txbxContent',{},lines.map(text => el('w:p',{},[
    el('w:pPr',{},[el('w:snapToGrid',{'w:val':'0'}),el('w:spacing',{'w:before':'0','w:after':'0','w:line':whole(Math.min(1584,line)*20),'w:lineRule':'exact'}),
      el('w:ind',{'w:left':'0','w:right':'0','w:firstLine':'0'}),el('w:jc',{'w:val':'center'})]),run(text)
  ])))]);
}
/** 把旧版艺术字改成文本框。返回有没有改过、有没有去掉的艺术字和水印。 */
export function convertWordArt(doc) {
  const found = [], swap = new Map(), moved = new Map(), done = {};
  walk(doc,(n,parents) => {
    if (n.name === 'v:shapetype') return false;
    if (n.name === 'v:textpath' && !off(n.attrs.on)) found.push([n,parents.at(-1),parents.slice()]);
  });
  for (const [path,shape,parents] of found) {
    const lines = (path.attrs.string || '').split(/[\r\n\v]+/).map(text => text.trim()).filter(Boolean), style = styleOf(shape);
    const groups = parents.filter(n => n.name === 'v:group'), size = boxOf(shape,groups), type = /_t(\d+)$/.exec(shape.attrs.type || '')?.[1] || shape.attrs['o:spt'] || '136';
    const watermark = /watermark|水印/i.test((shape.attrs.id || '')+(shape.attrs['o:spid'] || '')) || Math.abs(parseFloat(style.get('rotation')) || 0) > 0;
    // 备用画法里的和正式画法是同一个图形，以正式画法为准。
    if (parents.some(n => n.name === 'mc:Fallback') || !lines.length || watermark || type !== '136' || !(size[0] && size[1])) {
      if (lines.length && !parents.some(n => n.name === 'mc:Fallback')) done[watermark ? 'watermark' : 'dropped'] = true;
      // 只去掉文字会露出图形本来的上下两条线。
      swap.set(shape,[]);
      continue;
    }
    const box = textBox(shape,lines,size,styleOf(path));
    for (const key of Object.keys(shape.attrs)) if (/^(?:adj|path|alt|title|fillcolor|strokecolor|opacity|o:spt)$/.test(key)) delete shape.attrs[key];
    Object.assign(shape.attrs,{type:'#_x0000_t202',coordsize:'21600,21600',filled:'f',stroked:'f'});
    shape.children = [box,...shape.children.filter(n => n.name?.startsWith('w10:'))];
    const made = [el('v:shapetype',{id:'_x0000_t202',coordsize:'21600,21600',path:'m,l,21600r21600,l21600,xe'},[el('v:stroke',{joinstyle:'miter'}),el('v:path',{gradientshapeok:'t'})]),shape];
    // 组合里的文本框，小智办公的预览不认字号，几厘米高的红头会变成小字。挪到组合外面，位置和大小照旧。跟着文字走的组合没有固定位置，不动。
    const place = groups[0] && styleOf(groups[0]), pict = place?.get('position') === 'absolute' && parents.findLast(n => n.name === 'w:pict');
    if (pict) {
      for (const key of ['left','top','']) place.delete(key);
      ['width','height','margin-left','margin-top'].forEach((key,i) => place.set(key,Math.round(size[i]*100)/100+'pt'));
      shape.attrs.style = [...place].map(x => x.join(':')).join(';');
      moved.set(pict,[...moved.get(pict) || [],el('w:pict',{},made)]);
    }
    swap.set(shape,pict ? [] : made);
    done.converted = true;
  }
  if (!found.length) return done;
  walk(doc,n => {
    if (swap.has(n)) return false;
    if (n.children) n.children = n.children.flatMap(c => c.name === 'v:shapetype' && all(c,'v:textpath').length ? [] : swap.get(c) || [c]);
  });
  // 组合里只有艺术字的，挪走以后剩下空壳。
  const hollow = c => c.name === 'v:group' ? !c.children.some(x => /^v:/.test(x.name) && !hollow(x)) : c.name === 'w:pict' && !c.children.some(x => x.attrs && !hollow(x));
  walk(doc,n => { if (n.children) n.children = n.children.flatMap(c => [...moved.get(c) || [],...(hollow(c) ? [] : [c])]); });
  return done;
}
