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

// 一节写明的东西分成两半：纸张、页边距、分栏这些是版面，页眉页脚和页码是另一半，各定各的。
const isRef = n => /^w:(?:header|footer)Reference$/.test(n.name);
const refKey = n => n.name+' '+(n.attrs['w:type'] || 'default');
const on = n => !!n && !['0','false','off'].includes(n.attrs['w:val']);
const order = ['w:headerReference','w:footerReference','w:footnotePr','w:endnotePr','w:type','w:pgSz','w:pgMar','w:paperSrc','w:pgBorders','w:lnNumType','w:pgNumType','w:cols','w:formProt','w:vAlign','w:noEndnote','w:titlePg','w:textDirection','w:bidi','w:rtlGutter','w:docGrid'];
const FOOT = 'w:footerReference default', HEAD = 'w:headerReference default', kinds = ['w:headerReference','w:footerReference'];
/** 从哪里开始：另起一页、接着排、从单数页起。 */
const typeOf = section => child(section,'w:type')?.attrs['w:val'] || 'nextPage';
/** 两节之间会不会换页。接着排的分节，纸张一样时不换页。 */
export const turnsPage = (section, next) => !!next && (typeOf(next) !== 'continuous' || ['w:w','w:h'].some(key => child(section,'w:pgSz')?.attrs[key] !== child(next,'w:pgSz')?.attrs[key]));
export const across = section => { const page = child(section,'w:pgSz')?.attrs; return Number(page?.['w:w']) > Number(page?.['w:h']); };
export const columnsOf = section => Math.max(1,Number(child(section,'w:cols')?.attrs['w:num']) || child(section,'w:cols')?.children.filter(n => n.attrs).length || 1);
/** 每一节真正会显示的页眉页脚。首页的要开着「首页不同」，偶数页的要开着「奇偶页不同」，没写的沿用上一节。 */
export function shownRefs(sections, even) {
  const seen = new Map();
  return new Map(sections.map(s => {
    for (const n of s.children.filter(isRef)) seen.set(refKey(n),n.attrs['r:id']);
    const usable = { default:true, first:on(child(s,'w:titlePg')), even };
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
/** 各节的页眉页脚和页码。refs 里没写的沿用上一节，borrowed 记下哪些是沿用的；num 是页码的样式和起点；titled 表示首页不同。 */
export function readPages(sections) {
  const seen = new Map();
  return sections.map(s => {
    const own = new Map(s.children.filter(isRef).map(n => [refKey(n),n.attrs['r:id']])), refs = new Map([...seen,...own]);
    for (const [key,id] of own) seen.set(key,id);
    return { refs, borrowed:new Set([...refs.keys()].filter(key => !own.has(key))), num:{...child(s,'w:pgNumType')?.attrs}, titled:on(child(s,'w:titlePg')), type:typeOf(s), stated:!!child(s,'w:type') };
  });
}
/** 会显示哪些页眉页脚。opening 只要第一页上一定有的。 */
export const shownIn = (pages, even, opening) => [...pages.refs].filter(([key]) => ({ default:!opening || !pages.titled, first:pages.titled, even:even && !opening })[key.split(' ')[1]]).map(([,id]) => id);
/** numbered 判断一个页眉或页脚里有没有页码。 */
export const paged = (pages, numbered) => [FOOT,HEAD].some(key => numbered(pages.refs.get(key)));
/**
 * 前后两节合成一节以后，页眉页脚和页码怎么排。来样常在正文中间分节，让第一页不显示页码：第一页照前一节，用「首页不同」表示，后面各页照后一节。
 * 后一节另有自己的首页页眉页脚、合不起来时返回空。spare 表示后一节的内容都清掉了，只借它的页码。
 * front 表示标题就在这一节里。封面另有一节的，正文第一页不是公文的第一页，不用「首页不同」。
 */
export function joinPages(first, next, numbered, { spare = false, front = true } = {}) {
  const own = spare ? [] : [...next.refs].filter(([key]) => !next.borrowed.has(key)), both = {refs:new Map([...first.refs,...own])}, later = new Map(first.refs), foot = next.refs.get(FOOT);
  // 前一节有页码、后一节没有的，后一节多半只放版记，页眉页脚都照前一节。
  if (!paged(first,numbered) || paged(both,numbered)) for (const [key,id] of own) later.set(key,id);
  // 从已经拿掉的附件那一节沿用来的，只在前一节没有页码时借它的页脚，页眉不借。
  if (!paged({refs:later},numbered) && numbered(foot)) later.set(FOOT,foot);
  // 封面另有一节时，页码只看真正显示的那一节：前一节没有的，连起始页码和首页设置一起照后一节。
  const plain = !front && !first.titled, fresh = !paged(first,numbered) && paged({refs:later},numbered), firstOf = kind => first.refs.get(kind+(first.titled ? ' first' : ' default'));
  const titled = plain ? fresh && next.titled : first.titled || next.titled || [HEAD,FOOT].some(key => first.refs.get(key) !== later.get(key));
  // 前一节没有页码的，第一页照来样不显示，后一节的首页页脚用不上。
  if (!plain && next.titled && (first.titled || !fresh) && kinds.some(kind => later.get(kind+' first') !== firstOf(kind))) return null;
  const refs = new Map([...later].filter(([key]) => !key.endsWith(' first') || plain && titled));
  if (titled && !plain) for (const kind of kinds) if (firstOf(kind)) refs.set(kind+' first',firstOf(kind));
  // 页码从前一节的起点连续往下数，样式以真正显示页码的后一节为准。
  const {'w:start':_,...num} = (paged(first,numbered) && !paged(both,numbered) ? first : next).num, start = (plain && fresh ? next : first).num['w:start'];
  return { refs, borrowed:new Set(), num:{...num,...(start !== undefined ? {'w:start':start} : {})}, titled, type:first.type, stated:first.stated };
}
/** 第一页也照后面各页的样子。 */
export const evenOut = pages => ({...pages,titled:false,refs:new Map([...pages.refs].filter(([key]) => !key.endsWith(' first')))});
/** 只有后一节带页码的，把它的页脚也用到这一节，首页照来样不显示。whole 表示后一节马上就要去掉，这一节已经写了「首页不同」的也借。 */
export function lendPages(pages, next, numbered, whole) {
  if (!numbered(next.refs.get(FOOT)) || pages.titled && !whole || paged(pages,numbered)) return pages;
  const refs = new Map(pages.refs);
  for (const kind of kinds) if (refs.has(kind+' default') && !refs.has(kind+' first')) refs.set(kind+' first',refs.get(kind+' default'));
  // 奇偶页不同时，第二页用的是偶数页的页脚。
  for (const [key,id] of next.refs) if (/^w:footerReference (?:default|even)$/.test(key) && numbered(id)) refs.set(key,id);
  return {...pages,refs,titled:true};
}
/** 页眉页脚离纸边多远，跟着它原来那一节走。返回每个页眉页脚头一次用在哪一节的边距。 */
export function edgesOf(sections) {
  const edges = new Map();
  for (const s of sections) for (const n of s.children.filter(isRef)) if (!edges.has(n.attrs['r:id'])) edges.set(n.attrs['r:id'],child(s,'w:pgMar')?.attrs || {});
  return edges;
}
/** 写成一节：版面照 base，页眉页脚和页码照 pages。above 是上一节的，一样的不用再写。own 是 base 自己原来的页眉页脚，从别的节借来的连离纸边多远一起借，edges 见上。 */
export function writeSection(base, pages, above, own, edges) {
  const refs = [...pages.refs].filter(([key,id]) => above?.refs.get(key) !== id).map(([key,id]) => el(key.split(' ')[0],{'w:type':key.split(' ')[1],'r:id':id}));
  const rest = base.children.filter(n => order.includes(n.name) && !isRef(n) && !['w:type','w:pgNumType','w:titlePg'].includes(n.name)).map(n => structuredClone(n));
  const margin = rest.find(n => n.name === 'w:pgMar');
  for (const [key,name] of [[FOOT,'w:footer'],[HEAD,'w:header']]) { const id = pages.refs.get(key), far = edges?.get(id)?.[name]; if (margin && id && own.refs.get(key) !== id && far !== undefined) margin.attrs[name] = far; }
  if (pages.type !== 'nextPage' || pages.stated) rest.push(el('w:type',{'w:val':pages.type}));
  if (Object.keys(pages.num).length) rest.push(el('w:pgNumType',pages.num));
  if (pages.titled) rest.push(el('w:titlePg'));
  return el('w:sectPr',{},[...refs,...rest].sort((a,b) => order.indexOf(a.name)-order.indexOf(b.name)));
}
