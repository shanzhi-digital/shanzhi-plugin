import { all, child, el, lift, textOf, txt, walk } from './xml.js';
import { containers } from './graphics.js';

// 域是 Word 里会自动更新的内容，由一段指令和一段显示结果组成。指令里可能有路径、作者和网址，一律去掉，只留看得见的文字。
// 页码每页不同，不能变成固定文字，连同指令一起保留。
const page = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?![A-Z])/i;
const formats = /\\\*\s*(?:MERGEFORMAT|CHARFORMAT|ArabicDash|Arabic|roman|alphabetic|Ordinal|OrdText|CardText|Hex|CHINESENUM\d|DBNUM\d|DBCHAR|SBCHAR|GB\d|CIRCLENUM)(?![A-Z\d])|\\#\s*(?:"[0#,.]{1,12}"|[0#,.]{1,12})/gi;
const contents = /^\s*(?:TOC|TOA|INDEX)(?![A-Z])/i;
const visible = new Set(['w:t','w:tab','w:ptab','w:br','w:cr','w:sym','w:noBreakHyphen','w:softHyphen']);

/** 可以留下的页码指令，去掉夹带的内容。不是页码时返回 undefined。counted 表示指令里套着页码域。 */
function pageCode(code, counted) {
  // 「= 页码 - 1」用来从第二页起编号，拆开就成了每页一样的数字。
  if (counted && /^\s*=[\s\d+\-*/()]*$/.test(code.replace(formats,''))) return code;
  const name = page.exec(code);
  if (!name) return undefined;
  const rest = code.slice(name[0].length);
  return rest.replace(formats,'').trim() ? ' '+[name[1],...(rest.match(formats) || [])].join(' ')+' ' : code;
}
/** 没有存显示结果的域里，能从指令看出样子的几种：复选框、带圈数字和拼音。 */
function display(code) {
  if (/^\s*FORMCHECKBOX/i.test(code)) return '□';
  if (!/^\s*EQ(?![A-Z])/i.test(code)) return '';
  const circled = Number(/\(\s*[○〇◯O]\s*[,;，]\s*(\d{1,2})\s*\)/.exec(code)?.[1]);
  if (circled >= 1 && circled <= 20) return String.fromCharCode(0x245f+circled);
  return /[,;，]\s*([^()\\,;，]{1,10})\)+\s*$/.exec(code)?.[1].trim() || '';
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
    const f = { node, parent, coded:!!parent && parent.ready === undefined, begin:at, row:Math.max(rows.length-1,0), codes:[], home:paragraph };
    stack.push(f);
    return f;
  }
  const ready = (f,at,paragraph) => Object.assign(f,{ ready:at, before:written, turn:paragraph });
  const close = (end,paragraph) => fields.push(Object.assign(stack.pop(),{ end, after:written, stop:rows.length, last:paragraph }));
  (function visit(parent, paragraph) {
    for (const n of parent.children || []) {
      const f = stack.at(-1);
      // 段落属性里的制表位也叫 w:tab，不是文字。
      if (n.name === 'w:pPr' || n.name === 'w:rPr') continue;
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
  /** 页码域缺结束标记或跨到下一段时，在本段内补全，否则各段分开处理后只剩半个域。补不了时返回 false。 */
  function mend(f) {
    if (f.coded || f.split || !f.home || !page.test(f.codes.map(textOf).join(''))) return false;
    for (const at of [f.ready,f.end]) if (at !== undefined && homes[at] !== f.home) gone.add(items[at]);
    const end = el('w:fldChar',{'w:fldCharType':'end'});
    if (homes[f.ready] === f.home) f.home.children.push(el('w:r',{},[end]));
    else f.run.children.push(end);
    return true;
  }
  // 指令部分从哪一项到哪一项，用首尾加减一来记，套了多少层都只算一遍。
  const cover = new Int32Array(items.length+1);
  for (const f of fields) {
    const complete = f.end !== undefined, simple = f.node.name === 'w:fldSimple', code = simple ? f.node.attrs['w:instr'] || '' : f.codes.map(textOf).join('');
    const kept = complete && f.home === f.last || mend(f) ? pageCode(code,f.counted) : undefined;
    if (kept !== undefined) {
      if (f.coded) f.parent.counted = true;
      if (simple) f.node.attrs['w:instr'] = kept;
      else if (kept !== code) {
        f.codes[0].children = [txt(kept)];
        for (const n of f.codes.slice(1)) gone.add(n);
      }
      continue;
    }
    const shown = complete && f.after === f.before ? display(code) : '';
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
const textIn = list => list.filter(n => n.name === 'w:t').map(textOf).join('').trim();
const isBreak = n => n.name === 'w:br' && n.attrs['w:type'] === 'page';
const drawn = p => containers.some(name => all(p,name).length);
const section = p => child(child(p,'w:pPr'),'w:sectPr');
// 目录条目以页码结尾。写成完整句子或很长的，是误放在目录域里的正文。
const prose = text => !/\d$|未找到|No table of/i.test(text) && (/[。；！？]$/.test(text) || text.length > 200);
const heading = /^(?:目[录次]|(?:table\s*of\s*)?contents)$/i;

/** 旧目录的文字全部去掉，段落标上 toc。标题「目录」和中间的空行一并算上。 */
function clearContents(doc, tables, styles) {
  const names = new Map(all(styles,'w:style').map(n => [n.attrs['w:styleId'],child(n,'w:name')?.attrs['w:val'] || '']));
  const listed = p => /^(?:toc|目录)\s*\d$/i.test(names.get(child(child(p,'w:pPr'),'w:pStyle')?.attrs['w:val']) || '');
  const remove = (p,list) => {
    for (const n of list) n.stale = true;
    walk(p,n => { if (n.children) n.children = n.children.filter(c => !c.stale); });
    // 前后还有别的文字或分页时，只去掉目录那一截。
    if (!leaves(p).some(n => n.name !== 'w:t' || textOf(n).trim())) p.toc = true;
  };
  const last = new Map(), seen = new Set();
  // 目录域套着目录域时，外层已经包括里层。
  for (const {items,homes,rows,row,stop,ready,end,complete} of tables.sort((a,b) => a.begin-b.begin)) if (complete && !(end <= last.get(rows))) {
    last.set(rows,end);
    const shown = Map.groupBy(items.slice(ready+1,end).map((n,i) => [n,homes[ready+1+i]]).filter(([n]) => visible.has(n.name)),([,p]) => p);
    for (let i = row; i < stop; i++) {
      const p = rows[i], list = (shown.get(p) || []).map(([n]) => n);
      if (!prose(textIn(list))) remove(p,list);
    }
  }
  // 没有结束标记时说不准到哪里为止，遇到第一段不像条目的就停下。
  for (const {rows,row,complete} of tables) if (!complete) for (let i = row; i < rows.length && !seen.has(rows[i]); i++) {
    const p = rows[i], list = leaves(p), text = textIn(list);
    seen.add(p);
    if (/\d$/.test(text) && (listed(p) || list.some(n => n.name === 'w:tab'))) remove(p,list);
    else if (text) break;
  }
  for (const p of all(doc,'w:p')) if (!p.toc) {
    const list = leaves(p), text = textIn(list);
    if (/\d$/.test(text) && (p.contents || listed(p))) remove(p,list);
  }
  walk(doc,parent => {
    if (!parent.children?.some(n => n.toc)) return;
    const list = parent.children.filter(n => n.attrs), blank = n => n?.name === 'w:p' && !leaves(n).length && !section(n) && !drawn(n);
    for (let i = list.length-1; i >= 0; i--) if (list[i].toc && !list[i-1]?.toc) {
      let at = i-1;
      while (blank(list[at])) at--;
      const title = list[at], near = title?.toc || title?.name === 'w:p' && heading.test(textIn(leaves(title)).replace(/\s/g,''));
      if (!near) continue;
      if (!title.toc) remove(title,leaves(title));
      for (const n of list.slice(at+1,i)) n.toc = true;
    }
    if (parent.name === 'w:body') closeGap(doc,list);
    // 单元格里只留最后一段，不剩一串空行。
    if (parent.name === 'w:tc') parent.children = parent.children.filter(n => !n.toc || n === list.at(-1) || drawn(n));
  });
}
/** 目录常单独占一页或一节。去掉以后前后两处分页只留一处，不多出空白页。 */
function closeGap(doc, list) {
  const sections = all(doc,'w:sectPr');
  const empty = n => n?.name === 'w:p' && !drawn(n) && leaves(n).every(isBreak), paged = n => leaves(n).some(isBreak);
  for (let from = 0; from < list.length; from++) {
    if (!list[from].toc) continue;
    let to = from, front = from-1;
    while (list[to+1]?.toc) to++;
    let back = section(list[to]) ? to : to+1;
    while (back !== to && empty(list[back]) && !section(list[back]) && !paged(list[back])) back++;
    while (empty(list[front]) && !section(list[front]) && !paged(list[front])) front--;
    const before = list[front], after = list[back], open = front < 0 || before.name === 'w:p' && section(before);
    const cut = n => { walk(n,x => { if (x.children) x.children = x.children.filter(c => !isBreak(c)); }); if (!section(n) && !leaves(n).length) n.toc = true; };
    from = to;
    if (!after || !(back === to || empty(after))) continue;
    const ending = section(after), broken = !open && before.name === 'w:p' && leaves(before).length && isBreak(leaves(before).at(-1));
    if (!open && !broken) continue;
    // 封面和目录同在一节时，分节要留着，去掉前面那处分页。
    if (ending && broken) cut(before);
    else if (ending ? mergeNext(sections,after,ending) : paged(after)) cut(after);
    else continue;
    for (const n of list.slice(front+1,back)) n.toc = true;
  }
}
/** 去掉空出来的一节。下一节没写的页眉页脚本来沿用这一节，补给它；从哪里起页也照这一节。 */
function mergeNext(sections, p, ending) {
  const at = sections.indexOf(ending), next = sections[at+1];
  if (!next) return false;
  sections.splice(at,1);
  const key = n => n.name+(n.attrs['w:type'] || 'default'), isRef = n => /^w:(?:header|footer)Reference$/.test(n.name), own = new Set(next.children.filter(isRef).map(key));
  next.children = [...ending.children.filter(n => isRef(n) && !own.has(key(n))),...next.children.filter(n => n.name !== 'w:type')];
  const type = child(ending,'w:type'), props = child(p,'w:pPr');
  if (type) next.children.splice(next.children.findLastIndex(n => isRef(n) || /^w:(?:foot|end)notePr$/.test(n.name))+1,0,type);
  props.children = props.children.filter(n => n !== ending);
  return true;
}
/** 展开一个部件里的域。styles 是样式表，用来认目录样式。返回有没有去掉旧目录。 */
export function expandFields(doc, styles) {
  const found = { gone:new Set(), lifted:new Set(), tables:[] };
  scan(doc,found);
  const open = n => found.gone.has(n) ? [] : found.lifted.has(n) ? lift(n).flatMap(open) : [n];
  if (found.gone.size || found.lifted.size) walk(doc,n => { if (n.children) n.children = n.children.flatMap(open); });
  clearContents(doc,found.tables,styles);
  return all(doc,'w:p').some(p => p.toc);
}
