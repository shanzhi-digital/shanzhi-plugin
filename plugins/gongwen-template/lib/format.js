import { child, all, walk, textOf } from './xml.js';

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

export function createFormatter(stylesDoc) {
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
  const layers = (own,ids,key,base) => [own,...ids.flatMap(id => chain(id,key)),base].filter(Boolean);
  const pick = (list,name) => list.map(n => child(n,name)).find(Boolean);
  const attr = (list,name,...keys) => {
    for (const n of list) for (const key of keys) {
      const value = child(n,name)?.attrs[key];
      if (value !== undefined) return value;
    }
  };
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
    let text = '', tabs = 0;
    walk(p,(n,parents) => {
      if (n !== p && n.name === 'w:p') return false;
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
    const format = main?.format || runFormat(p,style), ind = (...keys) => Number(attr(list,'w:ind',...keys)) || 0;
    const left = Math.max(ind('w:left','w:start'),ind('w:leftChars','w:startChars')*format.size/5);
    const first = Math.max(ind('w:firstLine'),ind('w:firstLineChars')*format.size/5) - ind('w:hanging');
    const jc = val(pick(list,'w:jc')) || 'left';
    return { ...format, align:aligns[jc] || jc, indent:Math.max(0,left+first), left, first, line:attr(list,'w:spacing','w:line') || '',
      text, tabs, run:main?.run || null };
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
  return { paragraph, spaceWidth, styleSize, setting };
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
      indent:Math.round(f.indent), gap, rule, newPage:broken || !!newPage && !off(val(newPage)), cell:!!b.cell });
    gap = 0;
    rule = hasRule;
    broken = breaks;
  }
  return lines;
}
