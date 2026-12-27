import { all, child, el, textOf, txt, walk } from './xml.js';
import { logical, runs } from './ooxml-parser.js';
import { sectionWidth, textWidth } from './format.js';

// 来样里靠空格、换行、手调缩进摆出来的样子，换了内容就会散掉。编译时改成同样效果、又不怕内容长短的写法。
const val = n => n?.attrs?.['w:val'];
const order = ('pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap ' +
  'overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc ' +
  'textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange').split(' ').map(name => 'w:'+name);
/** 段落属性按规范要求的先后排好。有的来样自己就是乱的，严格的软件会说文件损坏。 */
export function sortProps(props) {
  const place = n => { const i = order.indexOf(n.name); return i < 0 ? order.length : i; };
  props.children.sort((a,b) => place(a)-place(b));
}
/** 写入一项段落属性。 */
export function setProp(p, node) {
  let props = child(p,'w:pPr');
  if (!props) p.children.unshift(props = el('w:pPr'));
  props.children = [...props.children.filter(n => n.attrs && n.name !== node.name),node];
  sortProps(props);
}
/** 开头的空格相当于几个字宽。 */
export const leadOf = text => [...(/^\s*/.exec(text)[0])].reduce((n,ch) => n+(ch === '\u3000' ? 1 : 0.5),0);
// 顶到右边的落款留出十分之一个字。算得刚好放下时，各软件的字宽和取整差一点，最后一个字就会掉到下一行。
const spare = 0.1;
/** 不是分页、分栏的换行。 */
export const isBreak = n => n.name === 'w:cr' || n.name === 'w:br' && !/^(?:page|column)$/.test(n.attrs['w:type']);
/** 一段里用换行分成几截的，各截的文字。空的一截不算。 */
export function partsOf(p) {
  const parts = [''];
  walk(p,n => { if (n !== p && n.name === 'w:p') return false; if (n.name === 'w:t') parts[parts.length-1] += textOf(n); else if (isBreak(n)) parts.push(''); });
  return parts.filter(t => t.trim());
}
/** 首行缩进写成字数和磅值两种，字号变了也对得上。字数往下取整，同样是怕放不下。 */
export function setFirstLine(p, twips, size, was, chars) {
  const {'w:hanging':_,'w:hangingChars':__,...kept} = child(child(p,'w:pPr'),'w:ind')?.attrs || {}, first = Math.max(0,Math.round(twips));
  // 有的软件按样式的字号算字数，样式和正文字号不同时会差出好几个字。来样只写了多宽的，也只写多宽。was 是原来的宽度，样式里另有缩进时对不上。
  // 原来没有缩进、靠空格摆位的，跟着日期那一行：chars 是它的字号，没写字数的是 0。字号不同时按字数算会各偏各的，只写多宽。
  const plain = kept['w:firstLineChars'] === undefined && was !== undefined && was === (Number(kept['w:firstLine']) || 0) && !(chars === size && !was);
  setProp(p,el('w:ind',{...kept,...(plain ? {} : {'w:firstLineChars':String(Math.floor(first*5/size+1e-6))}),'w:firstLine':String(first)}));
}
/** 生成时把首行起点挪到 first。样式的字比实际的大时，预览按样式的字算字数，会顶到版心外面、一行只剩一个字，这时只写宽度。 */
function moveTo(p, first, f, { styleSize }, chars) {
  setFirstLine(p,first,f.size,f.first,chars);
  const own = child(child(p,'w:pPr'),'w:ind').attrs;
  if (own['w:firstLineChars'] && styleSize(p) > f.size) own['w:firstLineChars'] = '0';
}
// 底色是提醒人填写用的，写进成品就成了瑕疵。底是白的，上面铺着灰点的也算。
const tinted = n => n.name === 'w:highlight' && val(n) !== 'none' || n.name === 'w:shd' && (!/^(?:auto|ffffff)?$/i.test(n.attrs['w:fill'] || '') || /^(?:pct|solid|.+(?:Stripe|Cross)$)/.test(val(n)));
// 白字靠深色底才看得见，底色是版式的一部分，不去。
const pale = r => { const rgb = val(child(child(r,'w:rPr'),'w:color')); return /^[a-f\d]{6}$/i.test(rgb) && rgb.match(/../g).every(v => parseInt(v,16) > 200); };
export function removeTint(node) {
  if ([node,...all(node,'w:r')].some(pale)) return;
  for (const props of [child(node,'w:rPr'),child(node,'w:pPr')]) if (props) {
    props.children = props.children.filter(n => !tinted(n));
    // 白底平时看不出来，折成几行以后，预览会用下一行的白底盖住上一行的下半截。改成没有底，样式里另有底色的也不会露出来。
    for (const n of props.children) if (n.name === 'w:shd' && /^ffffff$/i.test(n.attrs['w:fill'] || '')) n.attrs = {...n.attrs,'w:fill':'auto'};
  }
}
/** 带下划线的字各在第几个。下划线上的空白是让人手填的，不是排版用的空格。 */
function underlines(p) {
  const found = new Set();
  let at = 0;
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p') return false;
    if (n.name !== 'w:t') return;
    const mark = child(child(parents.findLast(x => x.name === 'w:r'),'w:rPr'),'w:u'), end = at+textOf(n).length;
    if (mark && val(mark) !== 'none') for (let i = at; i < end; i++) found.add(i);
    at = end;
  });
  return found;
}
/** 段首用来排版的空格相当于缩进几个字。 */
const blankLead = b => leadOf(b.text.slice(0,[...underlines(b.node)][0]));
/** 段首空了几个字。主送和正文写在一段里、中间换行的，看字最多的那一截，那一截不吃首行缩进。 */
export function leadIn(b, f) {
  const parts = partsOf(b.node), main = parts.reduce((a,t) => t.length > a.length ? t : a,parts[0] || '');
  return main === parts[0] ? blankLead(b)+f.tabs*21/f.size : leadOf(main)-f.first/f.size/20;
}
/** 字段两头的空格是排版用的，留在字段外面。日期前面带下划线的空白是让人手填的，随字段一起换掉。来样里自己写的标记，旁边的空白不动。 */
export function fieldSpans(b) {
  const underlined = underlines(b.node);
  return b.slots.map(s => {
    const text = b.text.slice(s.start,s.end), tail = text.length-text.trimEnd().length;
    if (!text.trim()) return s;
    let start = s.start+text.length-text.trimStart().length;
    // 文号两边都是带下划线的空白，是画在版头下面的一条线，前面的空白管着文号的位置，留着。
    const line = s.key === 'doc_no' && !b.text.slice(0,start).trim() && !b.text.slice(s.end).trim() && underlined.has(s.end);
    if (start === s.start && !b.given && !line) while (start > 0 && underlined.has(start-1) && !b.text[start-1].trim() && !b.slots.some(o => o !== s && o.start < start && start <= o.end)) start--;
    return {...s,start,end:s.end-tail};
  });
}
/** 字段原来的文字分成几行时，中间的换行和制表符跟着旧文字一起去掉。 */
export function dropBreaks(p, spans) {
  const gone = new Set();
  let at = 0;
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p') return false;
    if (n.name === 'w:t') at += textOf(n).length;
    else if (parents.at(-1)?.name === 'w:r' && (n.name === 'w:cr' || n.name === 'w:tab' || n.name === 'w:br' && n.attrs['w:type'] !== 'page') && spans.some(s => s.start < at && at < s.end)) gone.add(n);
  });
  if (gone.size) walk(p,n => { if (n.children) n.children = n.children.filter(c => !gone.has(c)); });
}
/** 各段落所在的版心宽度，返回按段落查宽度的函数。 */
export function areaWidths(main) {
  const found = new Map();
  let waiting = [], width = sectionWidth();
  walk(main,n => {
    if (n.name === 'w:p') waiting.push(n);
    if (n.name !== 'w:sectPr') return;
    width = sectionWidth(n);
    for (const p of waiting) found.set(p,width);
    waiting = [];
  });
  return p => found.get(p) ?? width;
}
/** WPS 有时把首行缩进的磅值写成上限 31680，这时只有字数是真的。 */
const spotOf = (p, f) => {
  const chars = Number(child(child(p,'w:pPr'),'w:ind')?.attrs['w:firstLineChars']);
  return f.first >= 31680 && chars > 0 ? {...f,first:chars*f.size/5} : f;
};
/** 行网格一行多高，没有网格的是 0。 */
export function pitchOf(section) {
  const grid = child(section,'w:docGrid')?.attrs;
  return /^(?:lines|snapToChars)/.test(grid?.['w:type']) ? Number(grid['w:linePitch']) || 0 : 0;
}
/** 一行有多高，单位是二十分之一磅。pitch 是行网格的行高，没有网格的是 0。 */
export function lineHeight(p, { paragraph, setting }, pitch = 0) {
  const space = setting(p,'w:spacing')?.attrs, line = Number(space?.['w:line']) || 240, own = paragraph(p).size*26, snap = pitch && !['0','false','off'].includes(val(setting(p,'w:snapToGrid')));
  return space?.['w:lineRule'] === 'exact' ? line : space?.['w:lineRule'] === 'atLeast' ? Math.max(line,own) : line/240*(snap ? Math.ceil(own/pitch)*pitch : own);
}
/**
 * 来样标题只有一行时，行距写多大都看不出来，新标题一折行就散得很开。行距改成字高的一倍半，多出来的挪到段前段后，只有一行的标题还在原处。
 * 来样标题自己就有几行的，照来样。parts 是标题原来的文字，换行分成几截。
 */
export function closeTitle(lines, parts, formatter, width, pitch) {
  // 标题后面换行写着令号、日期的，那一截不是标题。
  const [{ node:p }] = lines, own = parts.filter((t,i) => !i || !/^\s*[（(]?\s*(?:\S{0,20}\s*第?\s*[\d〇○零一二三四五六七八九十百]+\s*号|(?:\d{4}|[〇○零一二三四五六七八九]{4})\s*年\s*\S{1,3}\s*月.{0,6})\s*[）)]?\s*$/.test(t)), { size, indent } = formatter.paragraph(p), want = size*30, tall = Math.round(lineHeight(p,formatter,pitch));
  if (lines.length > 1 || own.length !== 1 || indent+textWidth(own[0].trim(),size) > width || tall <= want*1.2) return;
  const space = formatter.setting(p,'w:spacing')?.attrs || {}, more = (tall-want)/2;
  // 字在一行的正中间，多出来的上下各分一半。
  const edge = side => {
    const auto = space['w:'+side+'Autospacing'], rows = Number(space['w:'+side+'Lines']);
    const own = auto && !['0','false','off'].includes(auto) ? 280 : rows > 0 ? rows/100*(pitch || 240) : Number(space['w:'+side]) || 0;
    return {['w:'+side]:String(Math.round(own+more)),['w:'+side+'Lines']:'0',['w:'+side+'Autospacing']:'0'};
  };
  setProp(p,el('w:spacing',{...space,...edge('before'),...edge('after'),'w:line':String(want),'w:lineRule':'exact'}));
}
/** 段首的空格有多宽。空格常是另外一种字号，按它自己的算；没写字号的照样式。 */
function leadWidth(p, usual) {
  let sum = 0;
  for (const run of all(p,'w:r')) {
    const text = all(run,'w:t').map(textOf).join('');
    sum += leadOf(text)*(Number(val(child(child(run,'w:rPr'),'w:sz')))/2 || usual)*20;
    if (text.trim()) break;
  }
  return sum;
}
/** 标题没有设居中、靠空格或缩进摆在中间的，改成真正的居中。几行标题要都在中间才算。 */
export function centerTitle(lines, { paragraph, styleSize }, width) {
  const first = lines[0]?.node, looks = lines.map(b => ({b,f:spotOf(b.node,paragraph(b.node))}));
  if (!first) return;
  const spots = looks.map(({b,f}) => {
    // 左缩进同时写了字数和磅值时，字数是按正文字号算的，换成标题字号会偏大，以磅值为准。
    const left = Number(child(child(b.node,'w:pPr'),'w:ind')?.attrs['w:left']) || f.left;
    const offset = left+f.first+leadWidth(b.node,styleSize(b.node) || f.size)+f.tabs*420, u = f.size*20;
    // 占位的 × 有的软件按一个字宽排，有的按半个，两种都量，取更像居中的那种。
    return [b.text.trim(),b.text.trim().replace(/×/g,'一')].map(text => {
      const own = textWidth(text,f.size);
      // 一段写成两行、靠悬挂缩进让第二行落在中间的，看第二行的位置。
      const rest = f.first < 0 ? own-Math.floor((width-rightOf(b.node,f.size)-offset)/u)*u : 0;
      if (rest > 0) return { own:rest, offset:left, off:Math.abs(left+rest/2-width/2) };
      return { own, offset, off:f.align === 'center' ? 0 : Math.abs(offset+own/2-width/2) };
    }).reduce((a,b) => b.off < a.off ? b : a);
  });
  // 顶格写、最后一行也写满了的，看不出是不是居中，按公文的规矩居中。
  const u = looks[0].f.size*20, line = Math.floor(width/u)*u, full = lines.length === 1 && looks[0].f.align === 'left' && !spots[0].offset && spots[0].own-Math.floor((spots[0].own-1)/line)*line > width*0.88;
  const placed = full || looks[0].f.align === 'left' && looks.every(({f}) => ['left','center'].includes(f.align)) && spots.some(s => s.offset > width*0.04) && spots.every((s,i) => looks[i].f.align === 'center' || s.own < width && s.off < width*0.06);
  if (!placed && looks[0].f.align !== 'center') return;
  // 居中又带悬挂缩进的，标题一折行，后面几行就偏到右边。
  if (placed || looks[0].f.first < 0) {
    setProp(first,el('w:ind',Object.fromEntries(['left','leftChars','right','rightChars','firstLine','firstLineChars'].map(key => ['w:'+key,'0']))));
    setProp(first,el('w:jc',{'w:val':'center'}));
  }
  // 字段前后剩下的空格和制表符会让居中偏向一边。
  let begun = false;
  const own = [];
  walk(first,n => { if (n !== first && n.name === 'w:p') return false; if (n.name === 'w:r') own.push(n); });
  for (const r of own) {
    const t = child(r,'w:t');
    if (!begun) r.children = r.children.filter(n => n.name !== 'w:tab');
    begun ||= !!t && !!textOf(t).trim();
  }
  const list = runs(first);
  for (const [nodes,cut] of [[list,'trimStart'],[[...list].reverse(),'trimEnd']]) for (const t of nodes) {
    const text = textOf(t);
    if (text !== text[cut]() && t.children[0]) t.children[0].value = text[cut]();
    if (text.trim()) break;
  }
}
/** 段落实际用的那一级自动编号。直接设置优先，没有时看样式。 */
export function numberingOf(p, stylesDoc, numberingDoc) {
  const styles = all(stylesDoc,'w:style'), props = child(p,'w:pPr'), seen = new Set(), found = [child(props,'w:numPr')];
  let id = val(child(props,'w:pStyle')) || styles.find(n => n.attrs['w:type'] === 'paragraph' && ['1','true'].includes(n.attrs['w:default']))?.attrs['w:styleId'];
  while (id && !seen.has(id)) {
    seen.add(id);
    const style = styles.find(n => n.attrs['w:styleId'] === id);
    found.push(child(child(style,'w:pPr'),'w:numPr'));
    id = val(child(style,'w:basedOn'));
  }
  const pick = name => found.map(n => val(child(n,name))).find(v => v !== undefined), numId = pick('w:numId'), level = pick('w:ilvl') || '0';
  const root = child(numberingDoc,'w:numbering'), num = numId && all(root,'w:num').find(n => n.attrs['w:numId'] === numId);
  const abstract = num && all(root,'w:abstractNum').find(n => n.attrs['w:abstractNumId'] === val(child(num,'w:abstractNumId')));
  const override = num && all(num,'w:lvlOverride').find(n => n.attrs['w:ilvl'] === level);
  return { numId, level:Number(level), override, lvl:child(override,'w:lvl') || all(abstract,'w:lvl').find(n => n.attrs['w:ilvl'] === level) };
}
/** 来样的列表可能从「二、」或第十二条接着往下数，新公文一律从头开始。 */
export function restart({ lvl, override }) {
  for (const n of [child(lvl,'w:start'),child(override,'w:startOverride')]) if (n) n.attrs['w:val'] = '1';
}
/** 不用自动编号以后，编号那一级带来的缩进补到段落上。 */
export function foldIndent(p, { lvl }, size) {
  const own = child(child(p,'w:pPr'),'w:ind')?.attrs || {}, ind = child(child(lvl,'w:pPr'),'w:ind')?.attrs;
  if (!ind || Object.keys(own).some(key => /left|start|first|hang/i.test(key))) return;
  const n = key => Number(ind['w:'+key]) || 0;
  setFirstLine(p,(n('left') || n('start'))-n('hanging')+n('firstLine'),size);
}
// 手写编号沿用来样的标点，如「1．」「(一)」。和默认写法相同时不记。
export function markOf(role, text) {
  if (role === 'h2') return /^\s*\(/.test(text) ? '()' : '';
  return role === 'h3' && /^\s*\d+([.．、] ?)/.exec(text)?.[1].replace(/^\.$/,'') || '';
}
/** 几个字的悬挂缩进：首行从 start 开始，折行后从 left 开始，单位都是字。leftChars 按 Word 的写法记首行的起点，left 才是折行后的。 */
export function setHanging(p, start, left, size) {
  const n = chars => String(Math.round(chars*100)), twips = chars => String(Math.round(chars*size*20));
  setProp(p,el('w:ind',{'w:leftChars':n(start),'w:left':twips(left),'w:hangingChars':n(left-start),'w:hanging':twips(left-start)}));
}
/** 一段填好以后比来样多占几行。以前保存的模板没有记来样有多长，算 0。 */
export function extraLines(p, { paragraph }, width) {
  const f = paragraph(p), lines = chars => Math.max(1,Math.ceil(chars*f.size*20/width)), own = textWidth(f.text.trim(),1)/20;
  return Number.isFinite(p.grown) ? lines(own)-lines(own-p.grown) : 0;
}
/**
 * 靠空格隔开或顶到右边的一行，填进更长的名称后会折行，折下来的字掉到最左边。
 * 联合落款分成几行时，slack 是这一行比最长的一行短几个字，各行按最长的一行算，减得一样多才对得齐。
 * 放不下时减少空格，仍放不下的不管。空格实际多宽要看用户的字体，估不准，来样原来放得下，所以最多只减比来样多出来的宽度 grown（几个字）。没有空格、靠首行缩进定位的落款和日期减少缩进。居中的一行同样处理。
 */
export function fitLine(p, formatter, area, movable, grown, slack = 0) {
  const { paragraph, spaceWidth } = formatter, f = spotOf(p,paragraph(p)), nodes = runs(p), text = nodes.map(textOf).join(''), u = f.size*20, width = area-rightOf(p,f.size);
  // 居中的标题又写着首行缩进，一行放不下时第一行会短一截、歪在右边。
  if (p.keys?.includes('title') && f.align === 'center' && f.first > 0 && textWidth(text.trim(),f.size) > width-f.left-f.first) return setFirstLine(p,0,f.size);
  if (!['left','center'].includes(f.align) || !text.trim() || f.left+f.first < -u/2 || f.tabs || all(p,'w:tab').some(n => !n.attrs['w:val']) || all(p,'w:br').length) return;
  const gap = [...text.matchAll(/[ \u3000]{3,}/g)].filter(m => m.index+m[0].length < text.length).sort((a,b) => b[0].length-a[0].length)[0], wide = new Map();
  // 行首的空格，预览按中文字体排，Word 跟着后面第一个字走，也按宽的算。
  const owner = new Map(all(p,'w:r').flatMap(r => r.children.map(t => [t,r])));
  // 汉字和数字挨着的地方，软件会自动空出四分之一个字，「2027年1月15日」一共多出一个多字。来样的日期常空着没填，看不出来。中间隔着空格的几栏也常正好占满一行。
  const end = text.trimEnd().length, seams = !movable && !(gap && text.slice(0,gap.index).trim()) ? 0 : (text.match(/[\u3400-\u9fff](?=[0-9A-Za-z])|[0-9A-Za-z](?=[\u3400-\u9fff])/g) || []).length/4;
  let at = 0, han = true, used = f.left+f.first+slack*u+textWidth(text.replace(/ /g,''),f.size)+seams*u;
  for (const t of nodes) {
    if (!textOf(t)) continue;
    // 加宽、紧缩的字距每个字都有。
    const own = spaceWidth(owner.get(t),p), pitch = Number(child(child(owner.get(t),'w:rPr'),'w:spacing')?.attrs['w:val']) || 0;
    // 生僻字占两个位置，统一按字符串里的位置数。
    for (const ch of textOf(t)) {
      if (ch !== ' ') han = ch.codePointAt(0) > 255;
      // 汉字后面的空格，Word 按西文字体排，预览用的 LibreOffice 按中文字体排，宽一倍。按宽的算，至多少几个空格，不会折行。
      const size = ch === ' ' ? u*(han ? Math.max(own,0.5) : own) : u;
      if (at < end) used += pitch+(ch === ' ' ? size : 0);
      wide.set(at,size);
      at += ch.length;
    }
  }
  const least = gap?.index && text.slice(0,gap.index).trim() ? 2 : 0, spots = gap ? Array.from({length:gap[0].length-least},(_,i) => gap.index+gap[0].length-1-i) : [], room = spots.reduce((sum,i) => sum+wide.get(i),0), need = used-width+spare*u;
  // 靠缩进摆过去的，整行往左让。中间空着一大截、收得下的，收中间。
  if (movable && need > 0 && room < used-width && grown > -Infinity) {
    if (f.first >= need) moveTo(p,f.first-need,f,formatter);
    else if (!f.first && f.left >= need) setProp(p,el('w:ind',{...child(child(p,'w:pPr'),'w:ind').attrs,'w:left':String(Math.round(f.left-need)),'w:leftChars':'0'}));
    return;
  }
  // 前面空一大截推过去的，收的也是整行往左让，照实际超出的收。
  let over = movable && !least && grown > -Infinity ? need : Math.min(used-width,(grown+seams)*u);
  if (over <= 0) return;
  const cut = new Set();
  for (const i of spots) if (over > 0) { cut.add(i); over -= wide.get(i); }
  if (over > 0) return;
  at = 0;
  for (const t of nodes) {
    const kept = textOf(t).split('').filter(() => !cut.has(at++)).join('');
    if (t.children[0]) t.children[0].value = kept;
  }
}
/** 段落自己写的右缩进。 */
const rightOf = (p, size) => { const own = child(child(p,'w:pPr'),'w:ind')?.attrs || {}; return Number(own['w:right'] ?? own['w:end']) || (Number(own['w:rightChars']) || 0)*size/5; };
/** 一行里并排写着几个名称，中间用空格隔开。 */
const sideBySide = text => /\S\s{3,}\S/.test(text.trim());
/** 缩进是按字数写的，返回字号；不是的返回 0。 */
export const charSize = (p, { paragraph }) => Number(child(child(p,'w:pPr'),'w:ind')?.attrs['w:firstLineChars']) > 0 ? paragraph(p).size : 0;
/** 一行字的中点离版心左边多远。from 表示只看从第几个字开始的一段，如「联系电话：」后面的日期。 */
function middleOf({ node, text, from = 0 }, paragraph, width) {
  const f = spotOf(node,paragraph(node)), line = text.trimEnd(), at = from+/^\s*/.exec(line.slice(from))[0].length, start = f.left+f.first;
  const room = width-rightOf(node,f.size)-textWidth(line,f.size), side = f.align === 'right' ? room : f.align === 'center' ? (start+room)/2 : start;
  return side+textWidth(line.slice(0,at),f.size)+textWidth(line.slice(at),f.size)/2;
}
/** 几家单位分两行并排写的，第一行已经改为对着日期，后面几行也对过去。 */
export function follow(p, date, formatter, width) {
  const { paragraph } = formatter, f = spotOf(p,paragraph(p)), text = textOf(p), day = textOf(date), gap = middleOf({node:date,text:day,from:Math.max(0,day.search(/\S{4}年/))},paragraph,width)-middleOf({node:p,text},paragraph,width);
  const room = width-rightOf(p,f.size)-f.left-f.first-textWidth(text.trimEnd(),f.size)-spare*f.size*20, shift = Math.min(gap,Math.max(0,room));
  if (f.align === 'left' && !f.tabs && f.first >= 0 && shift > f.size*20) moveTo(p,f.first+shift,f,formatter,charSize(date,formatter));
}
/**
 * 靠空格或缩进摆在右边的落款，本来是对着日期居中的。换成长短不同的单位名称后从同一处写起就会偏到一边，
 * 所以按差出来的一半挪动缩进，中点留在原处。grown 是比来样多出几个字。
 * 来样一行并排写几个单位的，只填一个时改为对着日期，aim 是两者的中点差几个字。
 */
export function keepCenter(p, formatter, width, grown, aim, chars) {
  const { paragraph } = formatter, f = spotOf(p,paragraph(p)), u = f.size*20;
  if (!Number.isFinite(grown) || Math.abs(grown) < 2 || f.align !== 'left' || f.tabs || f.first < 0 || !aim && f.left+f.first+leadOf(f.text)*u < width*0.3) return;
  const room = width-rightOf(p,f.size)-f.left-f.first-textWidth(f.text.trimEnd(),f.size)-spare*u, shift = Math.min(-grown*u/2+(sideBySide(f.text) ? 0 : aim*u),Math.max(0,room));
  if (f.first+shift >= 0) moveTo(p,f.first+shift,f,formatter,chars);
}
/** 从 PDF 转来的来样，页码常是一页一个写死的数字，换了内容就对不上，改成会自己变的页码。分成几段写：写成 fldSimple 的，软件不理会里面的字体和字号。 */
export function livePageNumber(p) {
  const text = runs(p).map(textOf).join(''), numbers = [...text.matchAll(/\d+/g)];
  if (!numbers.length || numbers.length > 2 || !/^[\s\d第页共/·.—–―－-]+$/.test(text)) return;
  let at = 0;
  const renew = r => {
    const props = child(r,'w:rPr'), made = [], put = nodes => el('w:r',{...r.attrs},[...(props ? [structuredClone(props)] : []),...nodes]), mark = type => put([el('w:fldChar',{'w:fldCharType':type})]);
    for (const n of r.children) if (n !== props) {
      if (n.name !== 'w:t') { made.push(put([n])); continue; }
      for (const part of textOf(n).split(/(\d+)/)) {
        const start = numbers.findIndex(m => m.index <= at && at < m.index+m[0].length);
        // 一个页码的几位数字可能分在几处，只在第一处放域。
        if (/^\d/.test(part)) { if (numbers[start].index === at) made.push(mark('begin'),put([el('w:instrText',{'xml:space':'preserve'},[txt(start ? ' NUMPAGES ' : ' PAGE ')])]),mark('separate'),put([el('w:t',{},[txt('1')])]),mark('end')); }
        else if (part) made.push(put([el('w:t',{'xml:space':'preserve'},[txt(part)])]));
        at += part.length;
      }
    }
    return made;
  };
  const visit = n => { n.children = n.children.flatMap(c => c.name === 'w:r' && child(c,'w:t') ? renew(c) : c.name === 'w:p' || !c.children ? [c] : (visit(c),[c])); };
  visit(p);
}
