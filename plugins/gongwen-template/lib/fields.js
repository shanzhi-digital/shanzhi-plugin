import { all, child, el, lift, textOf, txt, walk } from './xml.js';
import { containers } from './graphics.js';

// 域是 Word 里会自动更新的内容，由一段指令和一段显示结果组成。指令里可能有路径、作者和网址，一律去掉，只留看得见的文字。
// 页码每页不同，不能变成固定文字，连同指令一起保留。
const page = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?![A-Z])/i;
const formats = /\\\*\s*(?:MERGEFORMAT|CHARFORMAT|ArabicDash|Arabic|roman|alphabetic|Ordinal|OrdText|CardText|Hex|CHINESENUM\d|DBNUM\d|DBCHAR|SBCHAR|GB\d|CIRCLENUM)(?![A-Z\d])|\\#\s*(?:"[0#,.]{1,12}"|[0#,.]{1,12})/gi;
const contents = /^\s*(?:TOC|TOA|INDEX)(?![A-Z])/i;
const visible = new Set(['w:t','w:tab','w:ptab','w:br','w:cr','w:sym','w:noBreakHyphen','w:softHyphen']);

/**
 * 可以留下的页码指令，去掉夹带的内容。不是页码时返回 undefined。counted 表示指令里套着页码域。
 * 「= 页码 - 1」「首页不显示页码」这类写法拆开就成了每页一样的数字，整个留下。
 * 算法里的数字最多三个、合起来不超过四位，引号里不能有数字，免得没显示出来的电话、编号藏在里面。
 */
function pageCode(code, counted) {
  const plain = code.replace(formats,''), numbers = plain.match(/\d+/g) || [];
  if (counted && numbers.length <= 3 && numbers.join('').length <= 4 && ![...plain.matchAll(/["“”]([^"“”]*)["“”]/g)].some(m => /\d/.test(m[1])) && /^\s*(?:=|IF(?![A-Z]))/i.test(code)
    && /^[\s\d=<>+\-*/(),;."“”—–－·第共页]*$/.test(plain.replace(/(?<![A-Z])(?:IF|INT|MOD|ROUND|ABS|MIN|MAX|AND|OR|NOT)(?![A-Z])/gi,''))) return code;
  const name = page.exec(code);
  if (!name) return undefined;
  const rest = code.slice(name[0].length);
  return rest.replace(formats,'').trim() ? ' '+[name[1],...(rest.match(formats) || [])].join(' ')+' ' : code;
}
/** 表单里的复选框和下拉框没有显示结果，选中了什么写在域的设置里。 */
export function formValue(n) {
  const box = all(n,'w:checkBox')[0], list = all(n,'w:ddList')[0], value = x => x?.attrs['w:val'];
  if (box) {
    const state = child(box,'w:checked') || child(box,'w:default');
    return state && !/^(?:0|false|off)$/.test(value(state)) ? '☑' : '□';
  }
  return list ? value(list.children.filter(c => c.name === 'w:listEntry')[Number(value(child(list,'w:result')) || 0)]) || '' : '';
}
/** 没有存显示结果的域里，能从指令看出样子的几种：复选框、下拉框、提示文字、带圈数字、拼音、分数和加框字。 */
function display(code, chosen) {
  if (/^\s*FORM(?:CHECKBOX|DROPDOWN)/i.test(code)) return chosen || (/CHECKBOX/i.test(code) ? '□' : '');
  const prompt = /^\s*MACROBUTTON\s+\S+\s+(\S.*?)\s*$/i.exec(code);
  if (prompt) return prompt[1];
  if (!/^\s*EQ(?![A-Z])/i.test(code)) return '';
  const circled = Number(/\(\s*[○〇◯O]\s*[,;，]\s*(\d{1,2})\s*\)/.exec(code)?.[1]), last = /[,;，]\s*([^()\\,;，]{1,10})\)+\s*$/.exec(code)?.[1].trim() || '';
  if (circled >= 1 && circled <= 20) return String.fromCharCode(0x245f+circled);
  // 带圈的字和注音只留字本身。
  if (/\\o\s*\\ac|\\s\s*\\up/i.test(code)) return last;
  const fraction = /\\f\s*\(([^(),]*),([^(),]*)\)/i.exec(code);
  if (fraction) return fraction[1].trim()+'/'+fraction[2].trim();
  return code.replace(/^\s*EQ/i,'').replace(/\\\*\s*(?:"[^"]*"|\S+)/g,'').replace(/\\r\s*\([^(),]*,/gi,'√').replace(/\\[a-z]+\d*/gi,'').replace(/[(),，;\s]/g,'').slice(0,40);
}
/**
 * 按出现顺序找出一篇里所有的域。文本框自成一篇，里面残缺的域不影响外面。
 * gone 记下要去掉的节点，lifted 记下只去外壳的节点，tables 记下目录域。
 * 残缺的域可能成千上万，各处只记位置，最后一次算清，免得层层重复登记把内存占满。
 */
function scan(root, found) {
  const {gone,lifted,tables} = found, items = [], homes = [], rows = [], stack = [], fields = [];
  let written = 0;
  const add = (node,paragraph) => { homes.push(paragraph); return items.push(node)-1; };
  function open(node, paragraph) {
    const parent = stack.at(-1), at = add(node,paragraph);
    const f = { node, parent, coded:!!parent && parent.ready === undefined, begin:at, row:Math.max(rows.length-1,0), codes:[], groups:[], home:paragraph };
    // 指令中间套着别的域的，前后分成两截。
    if (f.coded) parent.apart = true;
    stack.push(f);
    return f;
  }
  const ready = (f,at,paragraph) => Object.assign(f,{ ready:at, before:written, turn:paragraph });
  const close = (end,paragraph) => fields.push(Object.assign(stack.pop(),{ end, after:written, stop:rows.length, last:paragraph }));
  (function visit(parent, paragraph) {
    for (const n of parent.children || []) {
      const f = stack.at(-1);
      // 段落属性里的制表位也叫 w:tab，不是文字。
      if (n.name === 'w:pPr' || n.name === 'w:rPr') {
        walk(n,x => { if (x.name === 'w:instrText' || x.name === 'w:fldChar') gone.add(x); });
        continue;
      }
      if (n.name === 'w:txbxContent') scan(n,found);
      else if (n.name === 'w:p') {
        rows.push(n);
        visit(n,n);
      } else if (n.name === 'w:fldSimple') {
        const own = open(n,paragraph);
        ready(own,own.begin,paragraph);
        visit(n,paragraph);
        // 里面残缺的域到这里为止。
        while (stack.at(-1) !== own) fields.push(stack.pop());
        close(items.length,paragraph);
      } else if (n.name === 'w:fldChar') {
        const type = n.attrs['w:fldCharType'];
        if (type === 'begin') open(n,paragraph);
        else if (!f || f.node.name === 'w:fldSimple' || type !== 'end' && (type !== 'separate' || f.ready !== undefined)) gone.add(n);
        else {
          const at = add(n,paragraph);
          if (f.ready === undefined) ready(f,at,paragraph);
          if (type === 'end') close(at,paragraph);
        }
      } else if (n.name === 'w:instrText') {
        add(n,paragraph);
        // 指令只在开始和分隔之间有用，别处的多余指令同样可能带着路径。
        if (!f || f.ready !== undefined) gone.add(n);
        else {
          f.codes.push(n);
          if (f.apart || !f.groups.length) f.groups.push([]);
          f.groups.at(-1).push(n);
          f.apart = false;
          f.run = parent;
          f.split ||= paragraph !== f.home;
        }
      } else if (n.name === 'w:fldData') gone.add(n);
      else if (visible.has(n.name)) {
        add(n,paragraph);
        if (n.name !== 'w:t' || textOf(n)) written++;
      } else visit(n,paragraph);
    }
  })(root,null);
  while (stack.length) fields.push(stack.pop());
  // 每一处后面同一段里第一处有字的地方，从后往前记一遍；这些字在哪个文字块里、要在哪一块后面补上结束标记，也先记着，最后一起放。残缺的域有几千个也只走一遍。
  const words = [], holders = new Map(), patches = new Map();
  for (let i = items.length-1; i >= 0; i--) words[i] = homes[i+1] !== homes[i] ? undefined : items[i+1].name === 'w:t' && textOf(items[i+1]).trim() ? items[i+1] : words[i+1];
  const runOf = (p, t) => { if (!holders.has(p)) holders.set(p,new Map(p.children.flatMap(n => all(n,'w:t').map(x => [x,n])))); return holders.get(p).get(t); };
  /** 页码域缺结束标记或跨到下一段时，在本段内补全，否则各段分开处理后只剩半个域。补不了时返回 false。 */
  function mend(f) {
    if (f.coded || f.split || !f.home || !page.test(f.codes.map(textOf).join(''))) return false;
    for (const at of [f.ready,f.end]) if (at !== undefined && homes[at] !== f.home) gone.add(items[at]);
    const end = el('w:fldChar',{'w:fldCharType':'end'});
    if (homes[f.ready] !== f.home) return !!f.run.children.push(end);
    // 接在页码数字后面。找不到数字时放在段末。
    const number = words[f.ready], after = number && /^[\s\d—–－-]*$/.test(textOf(number)) && runOf(f.home,number) || null;
    const own = patches.get(f.home) || patches.set(f.home,new Map()).get(f.home);
    return !!(own.get(after) || own.set(after,[]).get(after)).push(el('w:r',{},[end]));
  }
  // 指令部分从哪一项到哪一项，用首尾加减一来记，套了多少层都只算一遍。
  const cover = new Int32Array(items.length+1);
  for (const f of fields) {
    const complete = f.end !== undefined, simple = f.node.name === 'w:fldSimple', code = simple ? f.node.attrs['w:instr'] || '' : f.codes.map(textOf).join('');
    const kept = complete && f.home === f.last || mend(f) ? pageCode(code,f.counted && !f.mixed) : undefined;
    if (kept !== undefined) {
      if (f.coded) f.parent.counted = true;
      if (simple) f.node.attrs['w:instr'] = kept;
      else if (kept !== code) {
        f.codes[0].children = [txt(kept)];
        for (const n of f.codes.slice(1)) gone.add(n);
      // 「PA」「GE」这样断成几截的合成一截，后面看指令的地方才看得全。
      } else for (const [first,...more] of f.groups) if (more.length) {
        first.children = [txt([first,...more].map(textOf).join(''))];
        for (const n of more) gone.add(n);
      }
      continue;
    }
    if (f.coded) f.parent.mixed = true;
    // 页码的算法里夹着别的内容，只能留下现在的数字。
    if (f.counted) found.fixed = true;
    const shown = complete && f.after === f.before ? display(code,f.node.shown) : '';
    for (const n of f.codes) gone.add(n);
    if (simple) {
      lifted.add(f.node);
      if (shown) f.node.children = [el('w:r',{},[el('w:t',{},[txt(shown)])])];
    } else {
      if (shown) Object.assign(f.node,{name:'w:t',attrs:{},children:[txt(shown)]});
      else gone.add(f.node);
      for (const at of [f.ready,f.end]) if (at !== undefined) gone.add(items[at]);
      // 指令跨了几段的多半是残缺的域错配到后面，里面的文字留给用户核对，不擅自去掉。
      if (complete && f.home === f.turn) {
        cover[f.begin+1]++;
        cover[f.ready]--;
      }
    }
    if (contents.test(code)) tables.push({ ...f, complete, items, homes, rows });
  }
  for (const [p,own] of patches) p.children = [...p.children.flatMap(n => own.has(n) ? [n,...own.get(n)] : [n]),...own.get(null) || []];
  for (let i = 0, depth = 0; i < items.length; i++) {
    depth += cover[i];
    if (depth > 0) (items[i].name === 'w:fldSimple' ? lifted : gone).add(items[i]);
  }
}
/** 段落自己的文字和换行，不含套在里面的文本框。 */
function leaves(p) {
  const list = [];
  walk(p,n => {
    if (n !== p && n.name === 'w:p' || n.name === 'w:pPr') return false;
    if (visible.has(n.name)) list.push(n);
  });
  return list;
}
const textIn = list => list.map(n => n.name === 'w:t' ? textOf(n) : /tab$/.test(n.name) ? '\t' : '').join('').trim();
const isBreak = n => n.name === 'w:br' && n.attrs['w:type'] === 'page';
const drawn = p => containers.some(name => all(p,name).length);
const section = p => child(child(p,'w:pPr'),'w:sectPr');
// 目录条目以页码结尾，公文常把页码写成「- 1 -」，前言用罗马数字。
const roman = '[ivxlcⅰ-ⅻⅠ-Ⅻ]+', dash = '\\s*[-—–－]?\\s*$';
// 只看末尾一小段就够，前面有一长串空格也不会拖慢。
const atEnd = pattern => ({ test:text => pattern.test(text.trimEnd().slice(-60)) });
const numbered = atEnd(new RegExp('\\d'+dash+'|[\\s.…·—–－-]'+roman+dash,'i'));
// 转成普通文字的条目，页码前面隔着制表位、空格或点线。「联系电话：88886666」「9:00-17:00」不是。
const paged = atEnd(new RegExp('(?:[\\t.…·]|\\s)[-—–－]?\\s*(?:\\d{1,4}|'+roman+')'+dash,'i'));
const missing = /未找到|No table of/i;
// 写成完整句子或很长的，是误放在目录域里的正文。
const prose = text => !numbered.test(text) && !missing.test(text) && (/[。；！？]$/.test(text) || text.length > 200);
const heading = /^(?:(?:[图表]|图表|表格|插图|附图|附表)?目[录次](?:contents)?|(?:table\s*of\s*)?contents|listof(?:figures|tables))[:：]?$/i;

/** 旧目录的文字全部去掉，段落标上 toc。标题「目录」和中间的空行一并算上。 */
function clearContents(doc, tables, styles) {
  const names = new Map(all(styles,'w:style').map(n => [n.attrs['w:styleId'],child(n,'w:name')?.attrs['w:val'] || '']));
  const listed = p => /^(?:toc|contents|目录)\s*\d$/i.test(names.get(child(child(p,'w:pPr'),'w:pStyle')?.attrs['w:val']) || '');
  // 先记下每段要去掉哪些，最后一起去。broken 表示这一段原来带着分页。
  const doomed = new Map(), remove = (p,list) => {
    if (!doomed.has(p)) doomed.set(p,new Set());
    for (const n of list) doomed.get(p).add(n);
  };
  const last = new Map(), seen = new Set();
  // 目录域套着目录域时，外层已经包括里层。
  for (const {items,homes,rows,row,stop,ready,end,complete} of tables.sort((a,b) => a.begin-b.begin)) if (complete && !(end <= last.get(rows))) {
    last.set(rows,end);
    const shown = Map.groupBy(items.slice(ready+1,end).map((n,i) => [n,homes[ready+1+i]]).filter(([n]) => visible.has(n.name)),([,p]) => p);
    for (let i = row; i < stop; i++) {
      const p = rows[i], list = (shown.get(p) || []).map(([n]) => n), text = textIn(list);
      // 结束标记被挤到后面时，正文也会落在范围里。看着不像条目的留给用户核对。
      if (!text || !prose(text) && (listed(p) || numbered.test(text) || missing.test(text) || text.includes('\t'))) remove(p,list);
    }
  }
  // 没有结束标记时说不准到哪里为止，遇到第一段不像条目的就停下。
  for (const {rows,row,complete} of tables) if (!complete) for (let i = row; i < rows.length && !seen.has(rows[i]); i++) {
    const p = rows[i], list = leaves(p), text = textIn(list);
    seen.add(p);
    if (numbered.test(text) && listed(p) || paged.test(text) && text.includes('\t')) remove(p,list);
    else if (text) break;
  }
  for (const p of all(doc,'w:p')) if (!doomed.has(p) && (p.contents || listed(p))) {
    const list = leaves(p);
    if (paged.test(textIn(list))) remove(p,list);
  }
  const wipe = p => {
    const list = doomed.get(p);
    p.broken = [...list].some(isBreak);
    if (list.size) walk(p,n => { if (n.children) n.children = n.children.filter(c => !list.has(c)); });
    // 前后还有别的文字或分页时，只去掉目录那一截。
    if (leaves(p).every(n => n.name === 'w:t' && !textOf(n).trim())) p.toc = true;
  };
  for (const p of doomed.keys()) wipe(p);
  walk(doc,parent => {
    if (!parent.children?.some(n => n.toc)) return;
    // 书签可以写在段落外面，不算内容。
    const list = parent.children.filter(n => n.attrs && !/^w:(?:bookmark|perm)(?:Start|End)$/.test(n.name));
    for (let i = list.length-1; i >= 0; i--) if (list[i].toc && !list[i-1]?.toc) {
      let at = i-1;
      while (blank(list[at]) && !section(list[at]) && !leaves(list[at]).some(isBreak)) at--;
      const title = list[at], own = title?.name === 'w:p' ? leaves(title) : [];
      if (!title?.toc && !heading.test(textIn(own).replace(/\s/g,''))) continue;
      if (!title.toc) {
        remove(title,own);
        wipe(title);
      }
      for (const n of list.slice(at+1,i)) n.toc = true;
    }
    if (parent.name === 'w:body') closeGaps(doc,list,styles);
    // 单元格里只留最后一段，不剩一串空行。
    const kept = list.findLast(n => n.name === 'w:p');
    if (parent.name === 'w:tc') parent.children = parent.children.filter(n => !n.toc || n === kept || drawn(n));
  });
}
// 只有空格、制表位和分页的段落，看着是空的。
const blank = n => n?.name === 'w:p' && !drawn(n) && leaves(n).every(x => x.name === 'w:t' ? !textOf(x).trim() : x.name !== 'w:sym');
/** 目录常单独占一页或一节。去掉以后，前面的内容和后面的内容之间只留一处分页，不多出空白页，也不挤到一页上。 */
function closeGaps(doc, list, styles) {
  const sections = all(doc,'w:sectPr'), byId = new Map(all(styles,'w:style').map(n => [n.attrs['w:styleId'],n]));
  const on = props => { const n = child(props,'w:pageBreakBefore'); return n && !/^(?:0|false|off)$/.test(n.attrs['w:val']); };
  // 段前分页可以写在段落上，也可以来自样式。
  const leads = p => {
    if (p?.name !== 'w:p') return false;
    const props = child(p,'w:pPr'), seen = new Set(), [first] = leaves(p);
    if (first && isBreak(first)) return true;
    if (child(props,'w:pageBreakBefore')) return on(props);
    for (let n = byId.get(child(props,'w:pStyle')?.attrs['w:val']); n && !seen.has(n); n = byId.get(child(n,'w:basedOn')?.attrs['w:val'])) {
      seen.add(n);
      if (child(child(n,'w:pPr'),'w:pageBreakBefore')) return on(child(n,'w:pPr'));
    }
    return false;
  };
  const cut = (p, only) => walk(p,n => { if (n.children) n.children = n.children.filter(c => only ? c !== only : !isBreak(c)); });
  const turns = p => p.broken || leaves(p).some(isBreak) || on(child(p,'w:pPr'));
  for (let from = 0, to; from < list.length; from = to+1) {
    to = from;
    if (!blank(list[from])) continue;
    while (blank(list[to+1])) to++;
    const gap = list.slice(from,to+1), front = list[from-1], back = list[to+1]?.name === 'w:sectPr' ? undefined : list[to+1];
    if (!gap.some(n => n.toc)) continue;
    const edges = gap.map((n,i) => n.toc || section(n) || turns(n) ? i : -1).filter(i => i >= 0), before = front?.name === 'w:p' ? front : undefined;
    const tail = before && leaves(before).at(-1), ends = !!tail && isBreak(tail), split = before && section(before), owned = gap.filter(section);
    let kept;
    if (split || owned.length) {
      // 前面的内容自己那一节要留着，只属于目录的几节并到后面去。
      kept = front && !split ? owned[0] : undefined;
      // 分节本来就会换页，前面那段末尾的分页多余了。
      if (kept && ends) cut(before,tail);
      const first = split || kept && section(kept), at = first ? sections.indexOf(first)+1 : sections.indexOf(section(owned[0]));
      const starts = first ? sections.slice(at,at+owned.filter(n => n !== kept).length+1).map(n => child(n,'w:type')?.attrs['w:val'] || 'nextPage') : [];
      for (const n of owned) if (n !== kept) mergeNext(sections,n);
      const next = sections[at];
      // 只要有一处要换页，正文就另起一页。
      if (first && next) startWith(next,starts.find(type => type !== 'continuous') || (ends || gap.some(turns) ? 'nextPage' : 'continuous'));
    } else if (back && leads(back)) {
      if (ends) cut(before,tail);
    } else if (front && back && !ends) {
      kept = gap.findLast(n => !n.toc && turns(n)) || gap.find(n => n.toc && turns(n));
      if (kept?.toc) {
        kept.toc = false;
        kept.children = [el('w:r',{},[el('w:br',{'w:type':'page'})])];
      }
    }
    if (!edges.length) continue;
    for (const n of gap.slice(edges[0],edges.at(-1)+1)) if (n !== kept) {
      cut(n);
      n.toc = true;
    } else if (section(n)) {
      cut(n);
      n.toc = false;
    }
  }
}
/** 这一节从哪里开始：接着排、另起一页或从单数页起。 */
function startWith(section, type) {
  if ((child(section,'w:type')?.attrs['w:val'] || 'nextPage') === type) return;
  const at = section.children.findLastIndex(n => isRef(n) || /^w:(?:foot|end)notePr$/.test(n.name) || n.name === 'w:type');
  const rest = section.children.filter((n,i) => n.name !== 'w:type' || i > at);
  rest.splice(section.children.slice(0,at+1).filter(n => n.name !== 'w:type').length,0,el('w:type',{'w:val':type}));
  section.children = rest;
}
const isRef = n => /^w:(?:header|footer)Reference$/.test(n.name);
/** 去掉空出来的一节。下一节没写的页眉页脚本来沿用这一节，补给它。 */
function mergeNext(sections, p) {
  const props = child(p,'w:pPr'), ending = section(p), at = sections.indexOf(ending), next = sections[at+1];
  if (!next) return;
  const key = n => n.name+(n.attrs['w:type'] || 'default'), own = new Set(next.children.filter(isRef).map(key));
  sections.splice(at,1);
  next.children = [...ending.children.filter(n => isRef(n) && !own.has(key(n))),...next.children];
  props.children = props.children.filter(n => n !== ending);
}
/** 展开一个部件里的域。styles 是样式表，用来认目录样式。返回有没有去掉旧目录，有没有页码变成了固定数字。 */
export function expandFields(doc, styles) {
  const found = { gone:new Set(), lifted:new Set(), tables:[] };
  scan(doc,found);
  const open = n => found.gone.has(n) ? [] : found.lifted.has(n) ? lift(n).flatMap(open) : [n];
  if (found.gone.size || found.lifted.size) walk(doc,n => { if (n.children) n.children = n.children.flatMap(open); });
  clearContents(doc,found.tables,styles);
  return { contents:all(doc,'w:p').some(p => p.toc), fixed:found.fixed === true };
}
