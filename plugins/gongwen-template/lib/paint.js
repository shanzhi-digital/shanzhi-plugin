import { sha256 } from './common.js';
import { MAIN } from './blocks.js';
import { typeShapes } from './graphics.js';
import { runs, story, token } from './ooxml-parser.js';
import { readZip, writeZip } from './zip.js';
import { all, child, el, parseXml, serializeXml, textOf, walk } from './xml.js';

// 给每样东西涂一种颜色再渲染，量到什么颜色在哪里，就知道那样东西在哪里，不用认画法。
// 字的边缘会变淡，但「离白色的方向」不变，所以只按方向认颜色。黑、灰和红留给原有的线。
const shades = [[0,1,2],[0,0,1],[1,0,2],[1,0,1],[2,0,1],[1,0,0],[2,1,0],[1,1,0],[1,2,0],[0,1,0],[0,2,1],[1,1,2],[2,1,2],[2,1,1],[2,2,1],[1,2,1]];
export const colors = shades.map(s => s.map(v => 255-Math.round(v*255/Math.max(...s))).map(v => v.toString(16).padStart(2,'0')).join('').toUpperCase());
const unit = v => { const size = Math.hypot(...v); return v.map(x => x/size); };
const known = shades.map(unit);
/** 离白色的方向最接近哪种颜色，差得多的返回 -1。a、b、c 是三个通道各离白色多远。 */
export function colorOf(a, b, c) {
  const size = Math.hypot(a,b,c);
  let best = -1, most = 0.992;
  for (let i = 0; i < known.length; i++) {
    const near = (known[i][0]*a+known[i][1]*b+known[i][2]*c)/size;
    if (near > most) { most = near; best = i; }
  }
  return best;
}
const plain = new Set(['w:color','w:shd','w:highlight','w:effect','w14:textFill','w14:textOutline','w14:shadow','w14:glow','w14:reflection','w14:props3d','w14:scene3d']);
function tint(run, color) {
  // 下划线常用来画线。只有空白的不涂，线还是原来的颜色；带字的把线的颜色写明，和字分开量。
  // 域的字是引擎现算的，也要涂。
  if (!all(run,'w:t').map(textOf).join('').trim() && !run.children.some(inField)) return;
  let props = child(run,'w:rPr');
  if (!props) run.children.unshift(props = el('w:rPr'));
  const own = child(props,'w:color')?.attrs['w:val'], line = child(props,'w:u');
  props.children = [...props.children.filter(n => !plain.has(n.name)),el('w:color',{'w:val':colors[color]})];
  if (line) line.attrs['w:color'] ??= /^[\da-f]{6}$/i.test(own) ? own : '000000';
}
const textIn = run => run.children.filter(t => t.name === 'w:t').map(textOf).join('');
const direct = p => { const found = []; walk(p,n => { if (n !== p && n.name === 'w:p') return false; if (n.name === 'w:r') found.push(n); }); return found; };
// 底色会盖住颜色的方向，一起去掉。
const clearShading = doc => walk(doc,n => { if (['w:pPr','w:tcPr','w:tblPr'].includes(n.name)) n.children = n.children.filter(c => c.name !== 'w:shd'); });
// 引擎不理会 fldSimple 里的字是什么颜色，整个域挤在一个 run 里的也一样，算出来的页码会沿用正文最后一段的颜色。都换成意思一样的分段写法。
const inField = n => /^w:(?:fldChar|instrText)$/.test(n.name);
const openFields = doc => walk(doc,n => {
  if (!n.children?.some(c => c.name === 'w:fldSimple' || c.name === 'w:r' && c.children.some(inField))) return;
  n.children = n.children.flatMap(c => {
    if (c.name === 'w:r' && c.children.some(inField)) { const own = child(c,'w:rPr'); return c.children.filter(x => x !== own).map(x => el('w:r',{...c.attrs},own ? [structuredClone(own),x] : [x])); }
    if (c.name !== 'w:fldSimple') return [c];
    const props = child(all(c,'w:r')[0],'w:rPr'), part = node => el('w:r',{},props ? [structuredClone(props),node] : [node]), mark = type => part(el('w:fldChar',{'w:fldCharType':type}));
    return [mark('begin'),part(el('w:instrText',{'xml:space':'preserve'},[{name:'#text',value:c.attrs['w:instr'] || ''}])),mark('separate'),...c.children,mark('end')];
  });
});
// 一个 run 里除了一个占位还有别的字时，逐个断开。固定文字和占位可能分在同一个 run 的两截文字里，中间隔着制表符或换行。
function splitTokens(p) {
  walk(p,n => {
    if (n !== p && n.name === 'w:p') return false;
    if (!n.children?.some(r => r.name === 'w:r' && r.children.some(t => t.name === 'w:t' && textOf(t).includes('⟦GWT:')))) return;
    n.children = n.children.flatMap(r => {
      if (r.name !== 'w:r') return [r];
      const props = child(r,'w:rPr'), made = node => el('w:r',{...r.attrs},props ? [structuredClone(props),node] : [node]);
      if (!/⟦GWT:\w+⟧/.test(textIn(r)) || !textIn(r).replace(/⟦GWT:\w+⟧/,'')) return [r];
      return r.children.filter(t => t !== props).flatMap(t => t.name !== 'w:t' ? [made(t)] :
        textOf(t).split(/(⟦GWT:\w+⟧)/).filter(Boolean).map(value => made(el('w:t',{'xml:space':'preserve'},[{name:'#text',value}]))));
    });
  });
}
/**
 * 给母版涂色，字段各一种，正文一种，固定文字按在正文前、正文后、页眉页脚分三种。字段最多 12 个，正好每样一种颜色。涂好的母版走正式写作的同一条路径，出来的稿子除颜色外和真的一样。
 * colorIds 是「名称 → 颜色序号」。
 */
export const PLACES = ['front','tail','edge'];
export function paintTemplate(template) {
  const files = readZip(template.cleanDocx), ids = new Map([...PLACES,'BODY_FLOW',...template.manifest.fields.map(f => f.key)].map((name,i) => [name,i]));
  // 两样东西同一种颜色就分不清谁丢了，宁可说没查成。
  if (ids.size > colors.length) throw Error('要涂的东西比颜色多');
  for (const [part,data] of files) {
    if (!story.test(part)) continue;
    const doc = parseXml(data);
    clearShading(doc);
    let place = part === MAIN ? 'front' : 'edge';
    for (const p of all(doc,'w:p')) {
      if (part === MAIN && runs(p).map(textOf).join('').includes(token('BODY_FLOW'))) { place = 'tail'; continue; }
      splitTokens(p);
      for (const r of direct(p)) tint(r,ids.get(/⟦GWT:(\w+)⟧/.exec(textIn(r))?.[1]) ?? ids.get(place));
    }
    openFields(doc);
    files.set(part,serializeXml(doc));
  }
  const styles = JSON.parse(typeof template.prototypes === 'string' ? template.prototypes : JSON.stringify(template.prototypes ?? {}));
  const color = '<w:color w:val="'+colors[ids.get('BODY_FLOW')]+'"/>';
  for (const style of Object.values(styles)) if (typeof style?.xml === 'string') {
    const at = style.xml.indexOf('<w:r>') < 0 ? style.xml.indexOf('<w:r/>') : style.xml.indexOf('<w:r>'), tail = style.xml.slice(at)
      .replace(/<w:(?:color|shd|highlight)\b[^>]*\/>/g,'').replace(/(<w:u\b[^>]*?)(?: w:color="\w+")?\/>/g,'$1 w:color="000000"/>').replace(/^<w:r\/>/,'<w:r><w:rPr/></w:r>').replace(/^<w:r><\/w:r>/,'<w:r><w:rPr/></w:r>').replace(/<w:rPr\/>/,'<w:rPr></w:rPr>');
    style.xml = style.xml.slice(0,at).replace(/<w:shd\b[^>]*\/>/g,'')+(tail.includes('<w:rPr>') ? tail.replace('</w:rPr>',color+'</w:rPr>') : tail.replace('<w:r>','<w:r><w:rPr>'+color+'</w:rPr>'));
  }
  const cleanDocx = writeZip(files);
  return { template:{...template,cleanDocx,cleanHash:sha256(cleanDocx),prototypes:JSON.stringify(styles)}, ids };
}
/** 每隔这么多段重复用一次颜色，离得远，不会认混。页眉页脚另用一种。 */
export const CYCLE = 12, EDGE = 12;
/** 给来样涂色。正文区有字的段落按先后轮流用色，返回每一段的编号，量完以后再按编号对应。 */
export function paintSample({ files:source, docs, blocks }) {
  const files = new Map(source), order = [], shade = new Map();
  for (const b of blocks) if (b.node && b.text.trim()) {
    if (!shade.has(b.part)) shade.set(b.part,[]);
    shade.get(b.part).push([b.node,b.part === MAIN ? order.length%CYCLE : EDGE]);
    if (b.part === MAIN) order.push(b.id);
  }
  for (const [part,doc] of docs) if (story.test(part)) {
    // 段落很多、页眉页脚也很多的来样，每个部件只带自己的段落。
    const copy = structuredClone({doc,shade:shade.get(part) || []});
    const marks = new Map(copy.shade);
    clearShading(copy.doc);
    typeShapes(copy.doc);
    for (const p of all(copy.doc,'w:p')) if (marks.has(p)) for (const r of direct(p)) tint(r,marks.get(p));
    openFields(copy.doc);
    files.set(part,serializeXml(copy.doc));
  }
  // 来样可能把字体嵌在文件里，成品不带。去掉以后两边用同一种替代字体来画，字的大小、一行几个字才能比。
  const table = 'word/fontTable.xml', links = 'word/_rels/fontTable.xml.rels';
  if (files.has(table) && files.delete(links)) {
    const fonts = parseXml(files.get(table));
    for (const f of all(fonts,'w:font')) f.children = f.children.filter(n => !/^w:embed/.test(n.name));
    files.set(table,serializeXml(fonts));
  }
  return { docx:writeZip(files), order };
}
// 每个通道取高 5 位查表，一页上百万个点也只要几毫秒。0 是空白，1 是没涂过色的，其余减 2 是颜色序号。
const table = new Uint8Array(32768).map((_,i) => {
  const [a,b,c] = [i >> 10,(i >> 5)&31,i&31].map(v => 255-v*255/31);
  return Math.max(a,b,c) < 60 ? 0 : colorOf(a,b,c)+2;
});
const DPI = 120, MM = 25.4/DPI, tenth = v => Math.round(v*MM*10)/10;
/**
 * 量一页：texts 是每种颜色每一行字的上下左右，lines 是没涂过色的横线，other 是其余没涂色的点数（图片、外框）。单位毫米。
 * 线两侧同一列都有笔画的算压在字上，记在 crossed 里。
 */
export function lookAt({ width, height, rgb }) {
  const map = new Uint8Array(width*height);
  for (let i = 0, at = 0; i < map.length; i++, at += 3) map[i] = table[(rgb[at] >> 3) << 10 | (rgb[at+1] >> 3) << 5 | rgb[at+2] >> 3];
  const open = new Map(), texts = [], lines = [], least = 15/MM;
  let other = 0;
  for (let y = 0; y < height; y++) {
    const row = new Map();
    let start = -1, last = -1, left = 0, right = -1;
    for (let x = 0, i = y*width; x < width; x++, i++) {
      const v = map[i];
      if (!v) continue;
      if (v > 1) {
        const seen = row.get(v);
        if (seen) { seen.right = x; seen.count++; } else row.set(v,{left:x,right:x,count:1});
        continue;
      }
      other++;
      if (last < 0 || x-last > 3) start = x;
      last = x;
      if (last-start > right-left) { left = start; right = last; }
    }
    for (const [v,{left,right,count}] of row) {
      const line = open.get(v);
      // 同一种颜色空出一毫米以上就算另一行。
      if (line && y-line.bottom <= 1/MM) Object.assign(line,{bottom:y,left:Math.min(line.left,left),right:Math.max(line.right,right),count:line.count+count});
      else { const fresh = {color:v-2,top:y,bottom:y,left,right,count}; open.set(v,fresh); texts.push(fresh); }
    }
    if (right-left < least) continue;
    const previous = lines.at(-1), at = (y*width+((left+right) >> 1))*3;
    if (previous && y-previous.bottom <= 2 && left <= previous.right && right >= previous.left) Object.assign(previous,{bottom:y,left:Math.min(previous.left,left),right:Math.max(previous.right,right)});
    else lines.push({top:y,bottom:y,left,right,red:rgb[at]-rgb[at+1] > 60 && rgb[at]-rgb[at+2] > 60});
  }
  const ink = (x,y) => y >= 0 && y < height && map[y*width+x] > 1;
  const flat = lines.filter(l => (l.bottom-l.top)*MM < 4).map(l => {
    let crossed = 0;
    for (let x = l.left; x <= l.right; x++) if ((ink(x,l.top-2) || ink(x,l.top-3)) && (ink(x,l.bottom+2) || ink(x,l.bottom+3))) crossed++;
    return {top:tenth(l.top),bottom:tenth(l.bottom),left:tenth(l.left),right:tenth(l.right),red:l.red,crossed:crossed*MM >= 2};
  });
  return { width:tenth(width), height:tenth(height), lines:flat, other,
    texts:texts.filter(t => t.count > 12).map(({count,...t}) => ({...t,top:tenth(t.top),bottom:tenth(t.bottom),left:tenth(t.left),right:tenth(t.right)})) };
}
