import { all, child, el, serializeXml } from './xml.js';
import { MAIN } from './blocks.js';
import { linksOf } from './package.js';

// 文档设置里既有变量、修订标识等历史信息，也有决定排版的开关。
// 丢掉兼容模式会让表格、红头整体偏移，所以逐项按白名单重建排版开关，其余一律不带。
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const COMPAT = 'http://schemas.microsoft.com/office/word';
const flag = /^(?:0|1|true|false|on|off)$/;
const language = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const values = {
  'w:mirrorMargins':flag, 'w:gutterAtTop':flag, 'w:bordersDoNotSurroundHeader':flag, 'w:bordersDoNotSurroundFooter':flag,
  'w:autoHyphenation':flag, 'w:evenAndOddHeaders':flag, 'w:noPunctuationKerning':flag, 'w:defaultTabStop':/^\d{1,5}$/,
  'w:characterSpacingControl':/^(?:doNotCompress|compressPunctuation|compressPunctuationAndJapaneseKana)$/
};
const switches = new Set(('useSingleBorderforContiguousCells wpJustification noTabHangInd noLeading spaceForUL noColumnBalance ' +
  'balanceSingleByteDoubleByteWidth noExtraLineSpacing doNotLeaveBackslashAlone ulTrailSpace doNotExpandShiftReturn ' +
  'spacingInWholePoints lineWrapLikeWord6 printBodyTextBeforeHeader printColBlack wpSpaceWidth showBreaksInFrames subFontBySize ' +
  'suppressBottomSpacing suppressTopSpacing suppressSpacingAtTopOfPage suppressTopSpacingWP suppressSpBfAfterPgBrk ' +
  'swapBordersFacingPages truncateFontHeightsLikeWP6 mwSmallCaps usePrinterMetrics doNotSuppressParagraphBorders wrapTrailSpaces ' +
  'footnoteLayoutLikeWW8 shapeLayoutLikeWW8 alignTablesRowByRow forgetLastTabAlignment adjustLineHeightInTable autoSpaceLikeWord95 ' +
  'noSpaceRaiseLower doNotUseHTMLParagraphAutoSpacing layoutRawTableWidth layoutTableRowsApart useWord97LineBreakRules ' +
  'doNotBreakWrappedTables doNotSnapToGridInCell applyBreakingRules doNotWrapTextWithPunct doNotUseEastAsianBreakRules ' +
  'useWord2002TableStyleRules growAutofit useFELayout useNormalStyleForList doNotUseIndentAsNumberingTabStop ' +
  'useAltKinsokuLineBreakRules allowSpaceOfSameStyleInTable doNotSuppressIndentation doNotAutofitConstrainedTables ' +
  'autofitToFirstFixedWidthCell underlineTabInNumList displayHangulFixedWidth splitPgBreakAndParaMark doNotVertAlignCellWithSp ' +
  'doNotBreakConstrainedForcedTable doNotVertAlignInTxbx useAnsiKerningPairs cachedColBalance').split(' ').map(name => 'w:'+name));
const modes = {
  compatibilityMode:/^1[1-5]$/, overrideTableStyleFontSizeAndJustification:flag, enableOpenTypeFeatures:flag, doNotFlipMirrorIndents:flag,
  differentiateMultirowTableHeaders:flag, useWord2013TrackBottomHyphenation:flag, allowHyphenationAtTrackBottom:flag, allowTextAfterFloatingTableBreak:flag
};
function pick(n, rule) {
  const value = n.attrs['w:val'];
  if (value === undefined) return rule === flag ? [el(n.name)] : [];
  return rule.test(value) ? [el(n.name,{'w:val':value})] : [];
}
function compat(n) {
  if (switches.has(n.name)) return pick(n,flag);
  const {'w:name':name,'w:uri':uri,'w:val':value} = n.attrs;
  if (n.name !== 'w:compatSetting' || uri !== COMPAT || !Object.hasOwn(modes,name) || !modes[name].test(value)) return [];
  return [el(n.name,{'w:name':name,'w:uri':uri,'w:val':value})];
}
/** 只重建影响排版的设置，没有可保留的内容时返回空串。对自己的输出再做一次，结果不变。 */
export function layoutSettings(doc) {
  const kept = (child(doc,'w:settings')?.children || []).filter(n => n.attrs).flatMap(n => {
    if (Object.hasOwn(values,n.name)) return pick(n,values[n.name]);
    if (n.name === 'w:themeFontLang') {
      const langs = Object.fromEntries(['w:val','w:eastAsia','w:bidi'].filter(key => language.test(n.attrs[key] ?? '')).map(key => [key,n.attrs[key]]));
      return Object.keys(langs).length ? [el(n.name,langs)] : [];
    }
    const items = n.name === 'w:compat' ? n.children.filter(c => c.attrs).flatMap(compat) : [];
    return items.length ? [el(n.name,{},items)] : [];
  });
  return kept.length ? serializeXml(el('w:settings',{'xmlns:w':W},kept)) : '';
}

// 两节的其余属性必须完全一致才能合并。属性先后和修订编号不算差异，页眉页脚、页码起点和首页设置另行处理。
const handled = ['w:type','w:pgNumType','w:titlePg','w:formProt','w:printerSettings','w:sectPrChange'];
// 纸张和页边距差不到 1 毫米看不出来。页眉页脚到纸边的距离、只有一栏时的栏距，都不影响正文，也不算两种版面。
const measured = { 'w:pgSz':['w:w','w:h'], 'w:pgMar':['w:top','w:right','w:bottom','w:left','w:gutter'] };
const single = n => n.name === 'w:cols' && !(Number(n.attrs['w:num']) > 1) && n.children.filter(c => c.attrs).length < 2;
const plainNode = n => [n.name,Object.entries(n.attrs).filter(([key]) => !/rsid|^xmlns/.test(key)).sort(([a],[b]) => a < b ? -1 : 1),n.children.filter(c => c.attrs).map(plainNode)];
const shape = (section, skip = []) => JSON.stringify(section.children.filter(n => n.attrs && !isRef(n) && !handled.includes(n.name) && !measured[n.name] && !single(n) && !skip.includes(n.name) && !(/^w:(?:rtlGutter|bidi|noEndnote)$/.test(n.name) && !on(n))).map(plainNode));
const alike = (a, b, skip = []) => shape(a,skip) === shape(b,skip) && Object.entries(measured).every(([name,keys]) => {
  if (skip.includes(name)) return true;
  const [x,y] = [a,b].map(s => child(s,name)?.attrs || {});
  return keys.every(key => Math.abs((Number(x[key]) || 0)-(Number(y[key]) || 0)) <= 57);
});
const isRef = n => /^w:(?:header|footer)Reference$/.test(n.name);
const refKey = n => n.name+' '+(n.attrs['w:type'] || 'default');
const on = n => !!n && !['0','false','off'].includes(n.attrs['w:val']);
const tail = ['w:textDirection','w:bidi','w:rtlGutter','w:docGrid','w:printerSettings','w:sectPrChange'];
const order = ['w:footnotePr','w:endnotePr','w:type','w:pgSz','w:pgMar','w:paperSrc','w:pgBorders','w:lnNumType','w:pgNumType','w:cols','w:formProt','w:vAlign','w:noEndnote','w:titlePg',...tail];
/** 按规范的先后放进一个设置，原来有的换掉。 */
const put = (section, n) => {
  const rest = section.children.filter(c => c.name !== n.name), at = rest.findIndex(c => order.indexOf(c.name) > order.indexOf(n.name));
  rest.splice(at < 0 ? rest.length : at,0,n);
  section.children = rest;
};
const paged = (section, numbered) => section.children.some(n => /Reference default$/.test(refKey(n)) && numbered(n.attrs['r:id']));
const startOf = section => child(section,'w:pgNumType')?.attrs['w:start'];
/** 从哪里开始：另起一页、接着排、从单数页起。 */
export const typeOf = section => child(section,'w:type')?.attrs['w:val'] || 'nextPage';
/** 后一节只剩版记时不必自成一节：版面照前一节，只在前一节没有页码时借它的页码。 */
export function takeOver(sections, section, numbered) {
  // 正文分栏排的，版记跟着分栏会排到页面外面。
  if (section.children.some(n => n.name === 'w:cols' && !single(n))) return false;
  const next = sections[sections.indexOf(section)+1], own = {children:next.children};
  next.children = section.children.map(n => structuredClone(n));
  next.at = section.at;
  lendPages(next,own,numbered);
  return true;
}
/**
 * 后一节只剩落款、日期这些收尾内容的，照正文那一节排，否则页边距差得多、并不成一节时，落款会单独占一页。
 * 只有页边距、行网格、页眉页脚这些不同才这样做。纸张、分栏、行号不同，或后一节另有首页页眉页脚的不动，返回 false。
 */
export function takeClosing(sections, section, numbered) {
  const next = sections[sections.indexOf(section)+1], firsts = s => s.children.filter(n => isRef(n) && n.attrs['w:type'] === 'first').map(n => refKey(n)+n.attrs['r:id']).sort().join();
  // 正文那一节没写页边距的，没法照着排。
  if (!child(section,'w:pgMar') || !alike(section,next,['w:pgMar','w:docGrid','w:paperSrc','w:vAlign','w:footnotePr','w:endnotePr','w:noEndnote']) || on(child(next,'w:titlePg')) && firsts(next) !== firsts(section)) return false;
  return takeOver(sections,section,numbered);
}
/** 从正文到落款之间的分节会不会换页。接着排的分节，纸张一样时不换页。 */
export const turnsPage = (section, next) => typeOf(next) !== 'continuous' || ['w:w','w:h'].some(key => child(section,'w:pgSz')?.attrs[key] !== child(next,'w:pgSz')?.attrs[key]);
/** 前面的旧封面、旧目录清掉以后，单数页、双数页对不上，正文改成另起一页，免得中间空出一页。 */
export function turnPage(section) {
  if (/^(?:odd|even)Page$/.test(typeOf(section))) put(section,el('w:type',{'w:val':'nextPage'}));
}
/** 空出来的一节去掉以前，把版面设置交给后一节：沿用它的页眉页脚，从它写的那一页数起。后一节原来接着排的，改成和它一样另起一页。 */
export function handOver(sections, section, numbered) {
  const next = sections[sections.indexOf(section)+1];
  // 后面几节沿用的也是这一节的，改记到后一节名下。
  for (const s of sections) for (const n of s.children) if (n.from === section.at) if (s === next) delete n.from; else n.from = next.at;
  if (typeOf(next) === 'continuous') put(next,el('w:type',{'w:val':typeOf(section)}));
  // 从 0 数起的那一页是不显示页码的封面，封面去掉以后从 1 数。
  const start = startOf(section);
  if (start !== undefined && startOf(next) === undefined && paged(section,numbered) && paged(next,numbered)) put(next,el('w:pgNumType',{...child(next,'w:pgNumType')?.attrs,'w:start':String(Math.max(1,Number(start) || 0))}));
}
/** 每一节真正会显示的页眉页脚。首页的要开着「首页不同」，偶数页的要开着「奇偶页不同」，没写的沿用上一节。opening 只要这一节第一页上一定有的。 */
export function shownRefs(sections, even, opening) {
  const seen = new Map();
  return new Map(sections.map(s => {
    for (const n of s.children.filter(isRef)) seen.set(refKey(n),n.attrs['r:id']);
    const titled = on(child(s,'w:titlePg')), usable = { default:!opening || !titled, first:titled, even:even && !opening };
    return [s,[...seen].filter(([key]) => usable[key.split(' ')[1]]).map(([,id]) => id)];
  }));
}
/** 正文里的各节，按先后。分节几乎都写在正文的直接下级段落里，不用整篇找。 */
export const sectionsOf = doc => (child(child(doc,'w:document'),'w:body')?.children || []).flatMap(n => n.name === 'w:sectPr' ? [n] : n.name === 'w:p' ? child(child(n,'w:pPr'),'w:sectPr') || [] : n.children ? all(n,'w:sectPr') : []);
export const oddEven = settings => /<w:evenAndOddHeaders(?: w:val="(?:1|true|on)")?\/>/.test(settings || '');
/** 整个文档包里真正会显示的页眉页脚部件。without 是打算去掉的一节。 */
export function shownParts(files, doc, without) {
  const links = linksOf(files,MAIN), sections = sectionsOf(doc).filter(s => s !== without);
  return new Set([...shownRefs(sections,oddEven(files.get('word/settings.xml')?.toString())).values()].flat().map(id => links.get(id)?.path));
}
/** 这一节引用哪些页眉页脚、首页是否不同。前后两节一样时，合起来不会丢东西。 */
export const refsOf = section => section?.children.filter(n => isRef(n) || n.name === 'w:titlePg').map(n => refKey(n)+' '+(n.attrs['r:id'] ?? n.attrs['w:val'])).sort().join('|');
export const footOf = section => section?.children.find(n => refKey(n) === 'w:footerReference default')?.attrs['r:id'];
/** 某一节没有写的页眉页脚沿用上一节。中间的分节会被拿掉，所以先逐节写明，并在 from 里记下是从第几节沿用的，免得页码跟着一起丢。 */
export function carryRefs(sections) {
  const seen = new Map();
  sections.forEach((s,i) => {
    s.at = i;
    const own = s.children.filter(isRef), missing = [...seen].filter(([key]) => !own.some(n => refKey(n) === key)).map(([,n]) => ({...structuredClone(n),from:n.from ?? n.at}));
    for (const n of own) seen.set(refKey(n),{...n,at:i});
    s.children = [...missing,...s.children];
  });
}
/** 分节都整理完以后，沿用来的页眉页脚去掉，照常接着上一节。原来那一节已经拿掉、上一节又没有页码的，留下带页码的页脚。 */
export function settleRefs(sections, numbered) {
  const alive = new Set(sections.map(s => s.at));
  let above;
  for (const s of sections) {
    const paged = numbered(above);
    s.children = s.children.filter(n => n.from === undefined || !alive.has(n.from) && !paged && refKey(n) === 'w:footerReference default' && numbered(n.attrs['r:id']));
    above = footOf(s) ?? above;
  }
}
/**
 * 版记单独成一节、只有那一节带页码的，正文写长以后第二页就没有页码。把那一节的页脚也用到正文这一节，首页照来样不显示。
 * whole 表示后一节整节清空、马上就要去掉，正文这一节已经写了「首页不同」的也借。
 */
export function lendPages(section, next, numbered, whole) {
  const own = kind => section.children.find(n => refKey(n) === kind), foot = next?.children.find(n => refKey(n) === 'w:footerReference default');
  if (!foot || !numbered(foot.attrs['r:id']) || on(child(section,'w:titlePg')) && !whole || ['w:headerReference default','w:footerReference default'].some(kind => numbered(own(kind)?.attrs['r:id']))) return;
  // 奇偶页不同时，第二页用的是偶数页的页脚。
  const lent = next.children.filter(n => /^w:footerReference (?:default|even)$/.test(refKey(n)) && numbered(n.attrs['r:id']));
  const refs = section.children.filter(n => isRef(n) && !lent.some(x => refKey(x) === refKey(n))), rest = section.children.filter(n => !isRef(n) && n.name !== 'w:titlePg');
  for (const kind of ['w:headerReference','w:footerReference']) {
    const usual = own(kind+' default');
    if (usual && !own(kind+' first')) refs.push(el(kind,{...usual.attrs,'w:type':'first'}));
  }
  const i = rest.findIndex(n => tail.includes(n.name));
  rest.splice(i < 0 ? rest.length : i,0,el('w:titlePg'));
  refs.push(...lent.map(n => el(n.name,{...n.attrs})));
  section.children = [...refs.filter(n => n.name === 'w:headerReference'),...refs.filter(n => n.name === 'w:footerReference'),...rest];
}
/**
 * 页码从头连续数。来样后面几节常写着从第几页起，前面的内容换掉以后就对不上了。
 * at 是正文所在的那一节，first 是来样第一节写的起始页码。
 * 前面还有封面的，正文第一页写着 0 就改成 1。
 */
export function continuePages(sections, at, first) {
  sections.forEach((s,i) => {
    const n = child(s,'w:pgNumType');
    if (n && i === at && i > 0 && Number(n.attrs['w:start']) === 0 && !on(child(s,'w:titlePg'))) n.attrs['w:start'] = '1';
    if (!n || i <= at && !(Number(n.attrs['w:start']) > 1)) return;
    const {'w:start':_,...kept} = n.attrs;
    n.attrs = i === 0 && first !== undefined ? {...kept,'w:start':first} : kept;
  });
}
/**
 * 来样常在正文中间插入分节符，让第一页不显示页码。模板的正文长短不定，分节符留着会把落款强行推到新的一页。
 * 前后两节版面相同时合并成一节，第一页的不同之处改用「首页不同」表示。版面不同，或后一节另有自己的首页页眉页脚时不动，返回 false。
 * numbered 判断一个页眉或页脚里有没有页码。borrow 表示后一节只剩空壳，只借它的页码。
 * front 表示标题就在这一节里。封面另有一节的，正文第一页不是公文的第一页，不用「首页不同」。
 */
/** 合不成一节的，后一节改成接着排、不换页：纸张和页边距照前一节。 */
export function runOn(sections, section) {
  const next = sections[sections.indexOf(section)+1], page = ['w:pgSz','w:pgMar'];
  if (!next || page.some(name => !child(section,name))) return false;
  next.children = next.children.filter(n => n.name !== 'w:type').flatMap(n => page.includes(n.name) ? [structuredClone(child(section,n.name))] : [n]);
  next.children.splice(next.children.findLastIndex(n => /^w:(?:header|footer)Reference$|^w:(?:footnote|endnote)Pr$/.test(n.name))+1,0,el('w:type',{'w:val':'continuous'}));
  return true;
}
export function mergeSection(sections, first, numbered = () => false, borrow = false, front = true) {
  const at = sections.indexOf(first), next = sections[at+1];
  if (at < 0 || !next || !alike(first,next)) return false;
  // 某一节没有写的页眉页脚沿用上一节。
  const inherited = sections.slice(0,at+1).reduce((map,s) => {
    for (const n of s.children.filter(isRef)) map.set(refKey(n),n);
    return map;
  },new Map());
  const later = new Map(inherited), id = (map, key) => map.get(key)?.attrs['r:id'], foot = 'w:footerReference default';
  // 从已经拿掉的附件那一节沿用来的，不是后一节自己的：只在前一节没有页码时借它的页脚，页眉不借。
  const theirs = next.children.filter(isRef).map(n => [refKey(n),n]), written = theirs.filter(([,n]) => n.from === undefined && !borrow), lent = theirs.find(([key]) => key === foot)?.[1];
  const merged = new Map([...inherited,...written]), shown = map => ['w:footerReference default','w:headerReference default'].some(key => numbered(id(map,key)));
  // 前一节有页码、后一节没有的，后一节多半只放版记，页眉页脚都照前一节。
  if (!shown(inherited) || shown(merged)) for (const [key,n] of written) later.set(key,n);
  if (lent && !shown(later) && numbered(lent.attrs['r:id'])) later.set(foot,lent);
  const kinds = ['w:headerReference','w:footerReference'], own = on(child(first,'w:titlePg')), plain = !front && !own;
  // 这时页码只看真正显示的那一节：前一节没有的，连起始页码和首页设置一起照后一节。
  const fresh = plain && !shown(inherited) && shown(later), differs = plain ? fresh && on(child(next,'w:titlePg')) : own || on(child(next,'w:titlePg')) || kinds.some(kind => id(inherited,kind+' default') !== id(later,kind+' default'));
  const refs = [...later.values()].filter(n => n.attrs['w:type'] !== 'first' || plain && differs), firstOf = kind => kind+(own ? ' first' : ' default');
  // 前一节没有页码的，第一页照来样不显示，后一节的首页页脚用不上。
  if (!plain && on(child(next,'w:titlePg')) && !(!own && !shown(inherited) && shown(later)) && kinds.some(kind => id(later,kind+' first') !== id(inherited,firstOf(kind)))) return false;
  if (differs && !plain) for (const kind of kinds) {
    const source = inherited.get(firstOf(kind));
    if (source) refs.push(el(kind,{...source.attrs,'w:type':'first'}));
  }
  // 正文在前一节，页边距以前一节为准。
  const rest = next.children.filter(n => !isRef(n) && !['w:type','w:pgNumType','w:titlePg'].includes(n.name)).map(n => {
    const from = child(first,n.name)?.attrs, keys = (from && measured[n.name] || []).filter(key => from[key] !== undefined);
    return keys.length ? {...n,attrs:{...n.attrs,...Object.fromEntries(keys.map(key => [key,from[key]]))}} : n;
  });
  const insert = (n, before) => {
    const i = rest.findIndex(c => before.includes(c.name));
    rest.splice(i < 0 ? rest.length : i,0,structuredClone(n));
  };
  if (child(first,'w:type')) insert(child(first,'w:type'),rest.map(n => n.name).filter(name => !/^w:(?:footnotePr|endnotePr)$/.test(name)));
  // 页码从前一节的起点连续往下数，样式以真正显示页码的后一节为准。
  const {'w:start':_,...style} = child(shown(inherited) && !shown(merged) ? first : next,'w:pgNumType')?.attrs || {}, start = startOf(fresh ? next : first);
  if (start !== undefined) style['w:start'] = start;
  if (Object.keys(style).length) insert(el('w:pgNumType',style),['w:cols','w:formProt','w:vAlign','w:noEndnote',...tail]);
  if (differs) insert(el('w:titlePg'),tail);
  next.children = [...refs.filter(n => n.name === kinds[0]),...refs.filter(n => n.name === kinds[1]),...rest].map(n => { const {from:_,...copy} = structuredClone(n); return copy; });
  return true;
}
