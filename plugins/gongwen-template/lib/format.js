import { child, all, el, walk, textOf } from './xml.js';

// 段落在 Word 里实际显示的样子。依次取直接设置、字符样式、段落样式（含继承）和文档默认值。
const val = n => n?.attrs?.['w:val'];
const off = value => ['0','false','off','none'].includes(value);
export const isRed = color => {
  if (/^(?:red|darkRed)$/i.test(color || '')) return true;
  const rgb = /^([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color || '')?.slice(1).map(v => parseInt(v,16));
  return !!rgb && rgb[0] >= 128 && rgb[0] >= 2 * Math.max(rgb[1],rgb[2]);
};
const aligns = { both:'left', start:'left', end:'right', distribute:'distribute', thaiDistribute:'left', lowKashida:'left' };
// 中文等宽字符按一个字宽，其余按半个字宽。
export const textWidth = (text,size) => [...text].reduce((sum,ch) => sum + (ch.codePointAt(0) > 255 ? 20 : 10) * size,0);

/** 某个编号的某一级：[这一级的定义, 这个编号自己改过的地方]。 */
export function levelOf(numberingDoc, numId, level = '0') {
  const root = child(numberingDoc,'w:numbering'), num = numId && all(root,'w:num').find(n => n.attrs['w:numId'] === numId), override = num && all(num,'w:lvlOverride').find(n => n.attrs['w:ilvl'] === level);
  const abstract = num && all(root,'w:abstractNum').find(n => n.attrs['w:abstractNumId'] === val(child(num,'w:abstractNumId')));
  return [child(override,'w:lvl') || all(abstract,'w:lvl').find(n => n.attrs['w:ilvl'] === level),override];
}
// 字的各项格式在文件里有规定的先后。
/** 文字的排版属性，按规范要求的先后。 */
export const runProps = 'rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout'.split(' ').map(n => 'w:'+n);
export function createFormatter(stylesDoc, numberingDoc) {
  const root = child(stylesDoc,'w:styles'), defaults = child(root,'w:docDefaults');
  const baseRun = child(child(defaults,'w:rPrDefault'),'w:rPr'), basePara = child(child(defaults,'w:pPrDefault'),'w:pPr');
  const styles = new Map(all(root,'w:style').map(n => [n.attrs['w:styleId'],n]));
  const normal = [...styles].find(([,n]) => n.attrs['w:type'] === 'paragraph' && ['1','true'].includes(n.attrs['w:default']))?.[0];
  // 从自身到最上层的样式链里这一类设置，循环继承时到此为止。被下层完全盖住的不起作用，去掉，几千层的继承链也只剩几层。
  // 每个文字块都要查一遍，算过的记下来。Word 自己也不支持很深的继承，真实文件最多六层，查到五十层为止。
  const chains = {};
  function chain(id, key) {
    const known = chains[key] ??= new Map();
    if (known.has(id)) return known.get(id);
    const found = [], seen = new Set(), written = new Set();
    for (let n = styles.get(id); n && !seen.has(n) && seen.size < 50; n = styles.get(val(child(n,'w:basedOn')))) {
      seen.add(n);
      const props = child(n,key), size = written.size;
      for (const c of props?.children || []) if (c.attrs) {
        written.add(c.name);
        for (const name of Object.keys(c.attrs)) written.add(c.name+' '+name);
      }
      if (written.size > size) found.push(props);
    }
    known.set(id,found);
    return found;
  }
  const numbers = new Map(), numbered = node => {
    const key = [val(child(node,'w:numId')),val(child(node,'w:ilvl'))].join(' ');
    if (node && !numbers.has(key)) numbers.set(key,child(levelOf(numberingDoc,val(child(node,'w:numId')),val(child(node,'w:ilvl')))[0],'w:pPr'));
    return numbers.get(key);
  };
  const layers = (own,ids,key,base) => [own,...ids.flatMap(id => chain(id,key)),base].filter(Boolean);
  const pick = (list,name) => list.map(n => child(n,name)).find(Boolean);
  const attr = (list,name,...keys) => {
    for (const n of list) for (const key of keys) {
      const value = child(n,name)?.attrs[key];
      if (value !== undefined) return value;
    }
  };
  // 一层设置里的一边：[按字数写的, 按磅值写的]。悬挂和首行是同一项，悬挂就是首行往回退，记成负的。
  const side = (node, ...names) => {
    const attrs = child(node,'w:ind')?.attrs || {}, read = (tail, keys) => { const key = keys.map(k => 'w:'+k+tail).find(k => attrs[k] !== undefined); return key && (Number(attrs[key]) || 0); };
    return ['Chars',''].map(tail => { const back = names[0] === 'firstLine' ? read(tail,['hanging']) : undefined; return back === undefined ? read(tail,names) : -back; });
  };
  /**
   * 四种缩进实际是多少，单位二十分之一磅。换算只在这里做，byChars 是按字数写的那几边。
   * 写了「几个字」的只看字数，Word 和 WPS 也是这样排：首行、悬挂按这一段第一个 run 的字号，左右按正文样式的字号，左缩进里含着悬挂。
   * 一起写着的磅值是存盘时算好的副本，四万多段里差 2 毫米以上的只有千分之三，还常是旧数：改了样式的字号没跟着更新，Word 自带的「日期」样式写着
   * 25 个字、100 磅值，首行写着 31680 的是能写的最大值，都不能信。没写字数或字数是 0 的才看磅值。
   */
  function indents([own,...rest], size) {
    // 段落自己挂着自动编号的，编号那一级的缩进盖在样式上面，一项一项地盖：来样里样式写着首行空两个字的，Word 挂编号时要另写一个 0 去抵消；
    // 左缩进写几个字的，存盘的磅值都正好是这几个字加上编号那一级的悬挂。
    const list = [own,numbered(child(own,'w:numPr')),...rest].filter(Boolean);
    const byChars = [], base = runFormat(undefined,normal).size;
    const find = (name, names, unit, more = () => 0) => {
      const levels = list.map(n => side(n,...names)), chars = levels.find(l => l[0] !== undefined)?.[0];
      if (!chars) return levels.find(l => l[1] !== undefined)?.[1] ?? 0;
      byChars.push(name);
      return Math.round(chars*unit/5)+more();
    };
    const first = find('first',['firstLine'],size);
    return { first, left:find('left',['left','start'],base,() => Math.max(0,-first)), right:find('right',['right','end'],base), byChars };
  }
  function runFormat(run,paragraphStyle) {
    const own = child(run,'w:rPr');
    const list = layers(own,[val(child(own,'w:rStyle')),paragraphStyle],'w:rPr',baseRun);
    const bold = pick(list,'w:b');
    return { size:(Number(val(pick(list,'w:sz'))) || 20) / 2, bold:!!bold && !off(val(bold)), red:isRed(val(pick(list,'w:color'))),
      font:attr(list,'w:rFonts','w:eastAsia','w:eastAsiaTheme') || '' };
  }
  /** 整段的版式。字号、加粗、颜色和字体取占字数最多的写法，不受开头几个字影响。 */
  function paragraph(p) {
    const props = child(p,'w:pPr'), style = val(child(props,'w:pStyle')) || normal;
    const list = layers(props,[style],'w:pPr',basePara), votes = new Map();
    let text = '', tabs = 0, opening;
    walk(p,(n,parents) => {
      if (n !== p && n.name === 'w:p') return false;
      if (n.name === 'w:r') opening ??= n;
      if (n.name === 'w:tab' && parents.at(-1)?.name === 'w:r' && !text.trim()) tabs++;
      if (n.name !== 'w:t') return;
      const value = textOf(n), run = parents.findLast(a => a.name === 'w:r');
      text += value;
      const weight = value.replace(/\s/g,'').length;
      if (!run || !weight) return;
      const format = runFormat(run,style), key = JSON.stringify(format), vote = votes.get(key);
      if (vote) vote.weight += weight;
      else votes.set(key,{format,weight,run});
    });
    const main = [...votes.values()].sort((a,b) => b.weight-a.weight)[0];
    const format = main?.format || runFormat(p,style), { left, right, first, byChars } = indents(list,opening ? runFormat(opening,style).size : format.size);
    const jc = val(pick(list,'w:jc')) || 'left';
    return { ...format, align:aligns[jc] || jc, indent:Math.max(0,left+first), left, right:Math.max(0,right), first, byChars, line:attr(list,'w:spacing','w:line') || '',
      text, tabs, run:main?.run || null };
  }
  /** 一截一截地读：每截文字是什么格式。 */
  function pieces(p) {
    const style = val(child(child(p,'w:pPr'),'w:pStyle')) || normal, list = [];
    walk(p,(n,parents) => {
      if (n !== p && n.name === 'w:p') return false;
      const run = n.name === 'w:t' && parents.findLast(a => a.name === 'w:r');
      if (run) list.push({ text:textOf(n), run, format:runFormat(run,style) });
    });
    return list;
  }
  /** 一截字搬到另一段去要带的格式。两段样式不一样的，把样式里写的也写全，样式里没写的写明不要，样子才不变。 */
  function carried(run, from, to) {
    const own = child(run,'w:rPr'), [style,next] = [from,to].map(p => val(child(child(p,'w:pPr'),'w:pStyle')) || normal), made = new Map();
    if (style === next) return structuredClone(own) || el('w:rPr');
    for (const n of [...layers(own,[val(child(own,'w:rStyle')),style],'w:rPr',baseRun),el('',{},[['w:b','0'],['w:i','0'],['w:color','auto'],['w:sz','20']].map(([name,v]) => el(name,{'w:val':v})))].flatMap(x => x.children)) if (n.attrs && n.name !== 'w:rStyle') {
      const had = made.get(n.name), bare = key => key.replace(/theme$/i,'');
      if (!had) made.set(n.name,el(n.name,{...n.attrs}));
      else if (n.name === 'w:rFonts') for (const [key,v] of Object.entries(n.attrs)) if (!Object.keys(had.attrs).some(k => bare(k) === bare(key))) had.attrs[key] = v;
    }
    return el('w:rPr',{},[...made.values()].sort((a,b) => runProps.indexOf(a.name)-runProps.indexOf(b.name)));
  }
  /** 半角空格有多宽，以字为单位。西文字体的空格只有四分之一个字宽，中文字体是半个。 */
  function spaceWidth(run, p) {
    const own = child(run,'w:rPr'), list = layers(own,[val(child(own,'w:rStyle')),val(child(child(p,'w:pPr'),'w:pStyle')) || normal],'w:rPr',baseRun);
    return /times|arial|calibri|cambria|georgia|verdana|tahoma|helvetica|minor|major/i.test(attr(list,'w:rFonts','w:ascii','w:asciiTheme') || '') ? 0.25 : 0.5;
  }
  /** 段落样式里写的字号。预览按它换算缩进的字数。 */
  const styleSize = p => runFormat(undefined,val(child(child(p,'w:pPr'),'w:pStyle')) || normal).size;
  /** 段落上实际起作用的一项设置，自己没写的看样式。 */
  const setting = (p, name) => { const props = child(p,'w:pPr'); return pick(layers(props,[val(child(props,'w:pStyle')) || normal],'w:pPr',basePara),name); };
  return { paragraph, pieces, carried, spaceWidth, styleSize, setting };
}
/** 版心宽度，单位为二十分之一磅。读不到时按 A4 常用边距。 */
export const textAreaWidth = mainDoc => sectionWidth(all(mainDoc,'w:sectPr').at(-1));
export function sectionWidth(section) {
  const size = child(section,'w:pgSz')?.attrs, margin = child(section,'w:pgMar')?.attrs;
  const width = Number(size?.['w:w']) - Number(margin?.['w:left']) - Number(margin?.['w:right']);
  return width > 2000 ? width : 8845;
}
// 不少来样用空格、制表符或缩进把文字推到中间或右边，按看到的位置算对齐。
function visualAlign({align,indent,size,text,tabs},width) {
  if (align === 'distribute') return 'center';
  if (align !== 'left') return align;
  const lead = /^\s*/.exec(text)[0], own = textWidth(text.trim(),size);
  const offset = indent + textWidth(lead,size) + tabs*420;
  if (offset > width*0.33 && own < width*0.7) return offset+own > width*0.62 ? 'right' : 'center';
  if (offset > width*0.2 && own < width*0.6 && Math.abs(offset+own/2-width/2) < width*0.09) return 'center';
  return 'left';
}
const drawn = ['w:drawing','w:pict','mc:AlternateContent'];
/**
 * 供整篇识别使用的段落清单：主文档里有文字的段落，按出现顺序。文本框不在其中。
 * 空段、线条和分节只记在下一段有文字的段落上。
 */
export function describeLines(blocks,docs,mainPart = 'word/document.xml') {
  // 识别不看编号那一级的缩进：编号顶格的小标题，不该说成没有空两格。
  const formatter = createFormatter(docs.get('word/styles.xml')), width = textAreaWidth(docs.get(mainPart)), lines = [];
  let gap = 0, rule = false, broken = false;
  for (const b of blocks) {
    if (b.part !== mainPart || b.box) continue;
    const hasRule = all(b.node,'w:pBdr').length > 0 || all(b.node,'v:line').length > 0 || drawn.some(key => all(b.node,key).length);
    const breaks = all(b.node,'w:sectPr').length > 0 || all(b.node,'w:br').some(n => n.attrs['w:type'] === 'page');
    if (!b.text.trim()) {
      gap++;
      rule ||= hasRule;
      broken ||= breaks;
      continue;
    }
    const f = formatter.paragraph(b.node), newPage = child(child(b.node,'w:pPr'),'w:pageBreakBefore');
    lines.push({ id:b.id, text:b.text, align:visualAlign({...f,text:b.text},width), size:f.size, bold:f.bold, red:f.red, font:f.font,
      indent:Math.round(f.indent), gap, rule, newPage:broken || !!newPage && !off(val(newPage)), cell:!!b.cell, ...(b.cell ? {row:b.row} : {}) });
    gap = 0;
    rule = hasRule;
    broken = breaks;
  }
  return lines;
}
