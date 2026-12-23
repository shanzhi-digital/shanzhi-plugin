import { all, child, el, serializeXml } from './xml.js';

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
const plainNode = n => [n.name,Object.entries(n.attrs).filter(([key]) => !/rsid|^xmlns/.test(key)).sort(([a],[b]) => a < b ? -1 : 1),n.children.filter(c => c.attrs).map(plainNode)];
const shape = section => JSON.stringify(section.children.filter(n => n.attrs && !isRef(n) && !handled.includes(n.name)).map(plainNode));
const isRef = n => /^w:(?:header|footer)Reference$/.test(n.name);
const refKey = n => n.name+' '+(n.attrs['w:type'] || 'default');
const on = n => !!n && !['0','false','off'].includes(n.attrs['w:val']);
const tail = ['w:textDirection','w:bidi','w:rtlGutter','w:docGrid','w:printerSettings','w:sectPrChange'];
/**
 * 来样常在正文中间插入分节符，让第一页不显示页码。模板的正文长短不定，分节符留着会把落款强行推到新的一页。
 * 前后两节版面相同时合并成一节，第一页的不同之处改用「首页不同」表示。版面不同，或后一节另有自己的首页页眉页脚时不动，返回 false。
 */
export function mergeSection(sections, first) {
  const at = sections.indexOf(first), next = sections[at+1];
  if (at < 0 || !next || shape(first) !== shape(next)) return false;
  // 某一节没有写的页眉页脚沿用上一节。
  const inherited = sections.slice(0,at+1).reduce((map,s) => {
    for (const n of s.children.filter(isRef)) map.set(refKey(n),n);
    return map;
  },new Map());
  const later = new Map(inherited);
  for (const n of next.children.filter(isRef)) later.set(refKey(n),n);
  const id = (map, key) => map.get(key)?.attrs['r:id'];
  const kinds = ['w:headerReference','w:footerReference'], own = on(child(first,'w:titlePg'));
  const differs = own || on(child(next,'w:titlePg')) || kinds.some(kind => id(inherited,kind+' default') !== id(later,kind+' default'));
  const refs = [...later.values()].filter(n => n.attrs['w:type'] !== 'first'), firstOf = kind => kind+(own ? ' first' : ' default');
  if (on(child(next,'w:titlePg')) && kinds.some(kind => id(later,kind+' first') !== id(inherited,firstOf(kind)))) return false;
  if (differs) for (const kind of kinds) {
    const source = inherited.get(firstOf(kind));
    if (source) refs.push(el(kind,{...source.attrs,'w:type':'first'}));
  }
  const rest = next.children.filter(n => !isRef(n) && !['w:type','w:pgNumType','w:titlePg'].includes(n.name));
  const insert = (n, before) => {
    const i = rest.findIndex(c => before.includes(c.name));
    rest.splice(i < 0 ? rest.length : i,0,structuredClone(n));
  };
  if (child(first,'w:type')) insert(child(first,'w:type'),rest.map(n => n.name).filter(name => !/^w:(?:footnotePr|endnotePr)$/.test(name)));
  // 页码从前一节的起点连续往下数，样式以真正显示页码的后一节为准。
  const {'w:start':_,...style} = child(next,'w:pgNumType')?.attrs || {}, start = child(first,'w:pgNumType')?.attrs['w:start'];
  if (start !== undefined) style['w:start'] = start;
  if (Object.keys(style).length) insert(el('w:pgNumType',style),['w:cols','w:formProt','w:vAlign','w:noEndnote',...tail]);
  if (differs) insert(el('w:titlePg'),tail);
  next.children = [...refs.filter(n => n.name === kinds[0]),...refs.filter(n => n.name === kinds[1]),...rest].map(n => structuredClone(n));
  return true;
}
