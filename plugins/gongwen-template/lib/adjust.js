import { all, child, el, textOf, txt, walk } from './xml.js';
import { logical, runs } from './ooxml-parser.js';
import { containers } from './graphics.js';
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
export const blankLead = b => leadOf(b.text.slice(0,[...underlines(b.node)][0]));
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
/** 标题没有设居中、靠空格或缩进摆在中间的，改成真正的居中。几行标题要都在中间才算。 */
export function centerTitle(lines, format, width) {
  const first = lines[0]?.node, looks = lines.map(b => ({b,f:spotOf(b.node,format(b.node))}));
  if (!first) return;
  const spots = looks.map(({b,f}) => {
    // 左缩进同时写了字数和磅值时，字数是按正文字号算的，换成标题字号会偏大，以磅值为准。
    const left = Number(child(child(b.node,'w:pPr'),'w:ind')?.attrs['w:left']) || f.left;
    const offset = left+f.first+leadOf(b.text)*f.size*20+f.tabs*420, u = f.size*20;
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
  const placed = full || looks[0].f.align === 'left' && looks.every(({f}) => ['left','center'].includes(f.align)) && spots.some(s => s.offset > width*0.04) && spots.every(s => s.own < width && s.off < width*0.06);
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
const span = tc => Number(val(child(child(tc,'w:tcPr'),'w:gridSpan'))) || 1;
/** 单元格里能写字的宽度，没有写明时返回 0。 */
function cellWidth(tc, table) {
  const own = child(child(tc,'w:tcPr'),'w:tcW')?.attrs, row = all(table,'w:tr').find(r => r.children.includes(tc)), grid = child(table,'w:tblGrid')?.children.filter(n => n.name === 'w:gridCol') || [];
  const cells = row.children.filter(n => n.name === 'w:tc'), start = cells.slice(0,cells.indexOf(tc)).reduce((n,c) => n+span(c),0);
  const width = own?.['w:type'] === 'dxa' && Number(own['w:w']) || grid.slice(start,start+span(tc)).reduce((n,g) => n+(Number(g.attrs['w:w']) || 0),0);
  const margin = side => Number((all(row,'w:tblCellMar')[0] || child(child(table,'w:tblPr'),'w:tblCellMar'))?.children.find(n => n.name === 'w:'+side)?.attrs['w:w'] ?? 108);
  return width ? width-margin('left')-margin('right') : 0;
}
const issued = /印\s*[发制]/, dated = /^\s*(?:[\dXx×〇○零一二三四五六七八九]\s*){2,4}[^年]{0,4}年/;
/**
 * 版记里印发机关靠左、日期靠右。中间靠空格隔开的，换了机关名称日期就不再靠右，改用右对齐的制表位。
 * 两样分在两格里的并成一格，免得都挤进右边的窄格。返回放字段的段落。
 */
export function alignImprint(b, format, main, cleared) {
  let host = b.node, text = b.text, width = 0;
  // 整行居中或靠右、中间用一长串空格隔开的，看上去也是一左一右。
  const spread = ['center','right'].includes(format(host).align) && !all(host,'w:br').length && /\S\s{3,}[\dXx×〇○零一二三四五六七八九]{4}\s*年/.test(text);
  if (!issued.test(text) || format(host).align !== 'left' && !dated.test(text) && !spread) return host;
  const table = b.cell && all(main,'w:tbl').find(t => all(t,'w:p').includes(host)), row = table && all(table,'w:tr').find(r => all(r,'w:p').includes(host));
  if (row) {
    const cells = row.children.filter(n => n.name === 'w:tc'), at = cells.findIndex(c => all(c,'w:p').includes(host)), left = cells[at-1];
    if (dated.test(text)) {
      const names = left && all(left,'w:p').filter(p => cleared(p));
      if (!names?.length || all(left,'w:p').length > names.length || all(cells[at],'w:p').length > 1 || [left,cells[at]].some(c => child(child(c,'w:tcPr'),'w:vMerge'))) return host;
      // 日期那一格要拿掉，里面有图形或图片时不并。
      if (containers.some(name => all(cells[at],name).length)) return host;
      const [a,c] = [left,cells[at]].map(x => child(child(x,'w:tcPr'),'w:tcW')?.attrs), total = span(left)+span(cells[at]);
      if (!child(left,'w:tcPr')) left.children.unshift(el('w:tcPr'));
      const props = child(left,'w:tcPr'), summed = a && c && a['w:type'] === c['w:type'] && [a,c].every(x => /^\d+$/.test(x['w:w']));
      // 两格的宽度没法直接相加时不写宽度，按表格的列宽算。
      if (summed) a['w:w'] = String(Number(a['w:w'])+Number(c['w:w']));
      props.children = props.children.filter(n => n.name !== 'w:gridSpan' && (summed || n.name !== 'w:tcW'));
      props.children.splice(props.children.findLastIndex(n => /^w:(?:cnfStyle|tcW)$/.test(n.name))+1,0,el('w:gridSpan',{'w:val':String(total)}));
      row.children = row.children.filter(n => n !== cells[at]);
      host = names[0];
      if (format(host).align !== 'left') setProp(host,el('w:jc',{'w:val':'left'}));
      width = cellWidth(left,table);
    } else width = cellWidth(cells[at],table);
  } else width = areaWidths(main)(host);
  const tabs = child(child(host,'w:pPr'),'w:tabs')?.children || [], f = format(host), u = f.size*20;
  if (!width || tabs.some(n => val(n) === 'right')) return host;
  // 左边空一个字的，右边也空一个字。
  let edge = f.left+f.first > 0 || leadOf(text) ? u : 0;
  if (spread) {
    edge = Math.max(0,Math.round((width-textWidth(text.trim(),f.size))/(f.align === 'center' ? 2 : 1)));
    setProp(host,el('w:ind',{...Object.fromEntries(['left','leftChars','right','rightChars','firstLineChars'].map(key => ['w:'+key,'0'])),'w:firstLine':String(edge)}));
    setProp(host,el('w:jc',{'w:val':'left'}));
    if (f.align === 'right') edge = 0;
  }
  setProp(host,el('w:tabs',{},[el('w:tab',{'w:val':'right','w:pos':String(Math.round(width-edge))})]));
  // 日期后面剩下的空格会把日期往左顶。
  for (const t of runs(host).reverse()) {
    const own = textOf(t);
    if (t.children[0]) t.children[0].value = own.trimEnd();
    if (own.trim()) break;
  }
  return host;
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
  if (!['left','center'].includes(f.align) || !text.trim() || f.first < 0 || f.tabs || all(p,'w:tab').some(n => !n.attrs['w:val']) || all(p,'w:br').length) return;
  const gap = [...text.matchAll(/[ \u3000]{3,}/g)].filter(m => m.index+m[0].length < text.length).sort((a,b) => b[0].length-a[0].length)[0], wide = new Map();
  // 行首的空格，预览按中文字体排，Word 跟着后面第一个字走，也按宽的算。
  const owner = new Map(all(p,'w:r').flatMap(r => r.children.map(t => [t,r])));
  // 汉字和数字挨着的地方，软件会自动空出四分之一个字，「2027年1月15日」一共多出一个多字。来样的日期常空着没填，看不出来。中间隔着空格的几栏也常正好占满一行。
  const end = text.trimEnd().length, seams = !movable && !(gap && text.slice(0,gap.index).trim()) ? 0 : (text.match(/[\u3400-\u9fff](?=[0-9A-Za-z])|[0-9A-Za-z](?=[\u3400-\u9fff])/g) || []).length/4;
  let at = 0, han = true, used = f.left+f.first+slack*u+textWidth(text.replace(/ /g,''),f.size)+seams*u;
  for (const t of nodes) {
    if (!textOf(t)) continue;
    const own = spaceWidth(owner.get(t),p);
    // 生僻字占两个位置，统一按字符串里的位置数。
    for (const ch of textOf(t)) {
      if (ch !== ' ') han = ch.codePointAt(0) > 255;
      // 汉字后面的空格，Word 按西文字体排，预览用的 LibreOffice 按中文字体排，宽一倍。按宽的算，至多少几个空格，不会折行。
      const size = ch === ' ' ? u*(han ? Math.max(own,0.5) : own) : u;
      if (ch === ' ' && at < end) used += size;
      wide.set(at,size);
      at += ch.length;
    }
  }
  let over = Math.min(used-width,(grown+seams)*u);
  if (over <= (gap || !movable ? 0 : -spare*u)) return;
  if (!gap) { over = Math.min(used-width+spare*u,(grown+seams)*u); if (movable && over > 0 && f.first >= over) moveTo(p,f.first-over,f,formatter); return; }
  const least = gap.index && text.slice(0,gap.index).trim() ? 2 : 0, cut = new Set();
  for (let i = gap.index+gap[0].length-1; i >= gap.index+least && over > 0; i--) { cut.add(i); over -= wide.get(i); }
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
/** 并排写几个单位的落款，中点和日期的中点差几个字。只有一个单位，或位置算不出来时为 0。 */
export function aimOf(signer, date, { paragraph }, width) {
  if (!signer || !date || !sideBySide(signer.text)) return 0;
  return Math.round((middleOf({...date,from:date.slots?.[0]?.start},paragraph,width)-middleOf(signer,paragraph,width))/paragraph(signer.node).size/2)/10;
}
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
/** 从 PDF 转来的来样，页码常是一页一个写死的数字，换了内容就对不上，改成会自己变的页码。 */
export function livePageNumber(p) {
  const text = runs(p).map(textOf).join(''), numbers = [...text.matchAll(/\d+/g)];
  if (!numbers.length || numbers.length > 2 || !/^[\s\d第页共/·.—–―－-]+$/.test(text)) return;
  let at = 0;
  const renew = r => {
    const props = child(r,'w:rPr'), made = [], put = nodes => el('w:r',{...r.attrs},[...(props ? [structuredClone(props)] : []),...nodes]);
    for (const n of r.children) if (n !== props) {
      if (n.name !== 'w:t') { made.push(put([n])); continue; }
      for (const part of textOf(n).split(/(\d+)/)) {
        const start = numbers.findIndex(m => m.index <= at && at < m.index+m[0].length);
        // 一个页码的几位数字可能分在几处，只在第一处放域。
        if (/^\d/.test(part)) { if (numbers[start].index === at) made.push(el('w:fldSimple',{'w:instr':start ? ' NUMPAGES ' : ' PAGE '},[put([el('w:t',{},[txt('1')])])])); }
        else if (part) made.push(put([el('w:t',{'xml:space':'preserve'},[txt(part)])]));
        at += part.length;
      }
    }
    return made;
  };
  const visit = n => { n.children = n.children.flatMap(c => c.name === 'w:r' && child(c,'w:t') ? renew(c) : c.name === 'w:p' || !c.children ? [c] : (visit(c),[c])); };
  visit(p);
}
