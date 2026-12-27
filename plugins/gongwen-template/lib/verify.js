import { MAIN, fingerprints, normal } from './blocks.js';
import { createFormatter } from './format.js';
import { hasImage, hasRedLine, isPlainLine } from './graphics.js';
import { judge as nameLike } from './kept.js';
import { sampleValueForSlot, renderDocument, schema } from './ooxml-renderer.js';
import { runs, story } from './ooxml-parser.js';
import { colors, CYCLE, EDGE, paintTemplate, PLACES } from './paint.js';
import { shownParts } from './settings.js';
import { all, child, parseXml, textOf, walk } from './xml.js';
import { readZip } from './zip.js';

// 每一份模板和成品都自己检查。该有什么只从来样和用户的确认算，母版、试写稿和成品都是被检查的一方，
// 这样编译时弄丢了什么，这里照样知道。检查只问「该有的在不在、纸面上的东西有没有来历」，不认具体画法。
const tight = t => normal(t).replace(/[_\s]/g,''), clip = (t, n = 16) => { const s = t.replace(/\s+/g,' ').trim(); return s.length > n ? s.slice(0,n)+'…' : s; };
const words = n => tight(all(n,'w:t').map(textOf).join(''));
/** 对应核对卡上六项里的哪一项，其余返回 undefined。 */
const itemOf = key => ({title:'title',title_continuation:'title',doc_no:'doc_no',addressee:'addressee',BODY_FLOW:'body',signer:'signer',date:'date'})[key];
const inImprint = (key, label) => /^(?:cc|print_info)/.test(key) || /抄送|抄报|印发|编印/.test(label);

/** 成品里该有的：要留下的字、每个栏目名、每个字段。 */
function expected({ blocks, files, docs }) {
  // 来样自己就不显示的页眉页脚，丢掉是对的。
  const kept = [], fields = new Map(), shown = shownParts(files,docs.get(MAIN));
  for (const b of blocks) if (b.part === MAIN || shown.has(b.part)) {
    if (b.disposition === 'KEEP' && !b.readOnly && b.role !== 'page' && tight(b.text)) kept.push({part:b.part,text:b.text.trim()});
    if (b.disposition !== 'FIELD') continue;
    let from = 0;
    for (const s of [...b.slots].sort((x,y) => x.start-y.start)) {
      const before = b.text.slice(from,s.start).trim(), found = fields.get(s.key) || fields.set(s.key,{label:s.label,places:[]}).get(s.key);
      if (tight(before)) kept.push({part:b.part,text:before,key:s.key});
      found.places.push({before,was:b.text.slice(s.start,s.end)});
      from = s.end;
    }
    if (tight(b.text.slice(from))) kept.push({part:b.part,text:b.text.slice(from).trim()});
  }
  return { kept, fields, body:blocks.some(b => b.disposition === 'FLOW' && b.text.trim()) };
}
const inner = /[^\s，。；、:：（(）)]{2,20}(?:[（(][^（()）]{1,6}[）)])?\s*[:：]/g;
/** 不用编译就看得出来的：会跟着旧内容一起换掉的栏目名，标题上面会清掉的字。 */
export function sourceNotes(parsed) {
  const notes = [];
  for (const [key,{label,places}] of expected(parsed).fields) {
    if (/^(?:title|addressee|cc|note|print_info)$/.test(key) || label === '附件序号') continue;
    // 夹在一项内容中间的，或者整项只有栏目名的。
    const names = places.flatMap(({was}) => [...was.matchAll(inner)].filter(m => was.slice(0,m.index).trim() || !was.slice(m.index+m[0].length).trim()).map(m => m[0].replace(/\s*[:：]$/,'').trim()));
    if (names.length) notes.push({item:itemOf(key),text:names.map(n => '「'+n+'」').join('')+'会和后面的旧内容一起换掉，新公文里要自己补上'});
  }
  const at = parsed.blocks.findIndex(b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title'));
  // 只说夹在红头里的，和写在文本框里的。标题前面孤零零的一行说明，清掉是对的。
  const above = parsed.blocks.slice(0,Math.max(0,at)).filter(b => b.part === MAIN && b.text.trim()), from = above.findIndex(b => ['KEEP','FIELD'].includes(b.disposition));
  // 同一个文本框常有新旧两种写法，只算一行。人名和「附件1」本来就不该固定保留，不提。
  const gone = [...new Map(above.filter((b,i) => b.disposition === 'REMOVE' && (b.box || from >= 0 && i > from) && tight(b.text).length > 1 && !/_continuation$/.test(b.role) && !/^附件/.test(tight(b.text)) && !nameLike(b.text).problem).map(b => [tight(b.text),b])).values()];
  if (gone.length) notes.push({text:'红头里的'+(gone.length > 1 ? ' '+gone.length+' 行字会清掉，第一行是' : '')+'「'+clip(gone[0].text)+'」'+(gone.length > 1 ? '' : '会清掉')+'。每份都要有的，请在「逐段查看和修改」里改成固定保留'});
  return notes;
}

const intro = '为做好示例工作，根据有关规定，现将有关事项通知如下。', duty = '各单位要对照职责分工，全面排查风险隐患，建立问题清单和责任清单，明确整改措施、责任人员和完成时限，实行闭环管理。能够立即整改的，要当场督促整改到位；一时难以整改的，要落实临时管控措施。';
const closing = '请各单位结合实际抓好落实，并于检查结束后五个工作日内书面报送情况。', heading = '关于开展示例工作的通知', long = '关于进一步加强全市重点领域示例工作统筹协调和推动各项任务落实见效有关事项并公开征求社会各界意见建议的通知';
const chapters = [intro,'# 总体要求',duty,closing,'# 重点任务','## 压实责任',duty,'## 开展排查',duty,closing,'### 检查方式',duty,'### 检查内容',duty,'## 抓好整改',duty,'# 工作要求',duty,closing,duty,'附件：1.示例工作任务分工表','2.示例工作情况统计表'];
/** 几份长短不同的试写稿。full 是全填；bare 只填必填的；one 是版记只填一个。 */
function drafts({ fields:slots, flow, maxHeadingLevel }) {
  const value = (s, title) => s.key === 'title' ? title : sampleValueForSlot(s), foot = slots.filter(s => inImprint(s.key,s.label));
  const fill = (title, wanted) => Object.fromEntries(slots.map(s => [s.key,wanted(s) ? value(s,title) : '']));
  const brief = flow ? intro+'\n'+closing : '', whole = flow ? chapters.map(l => l.replace(/^#+/,m => '#'.repeat(Math.min(m.length,maxHeadingLevel)))).join('\n') : '';
  return {
    short:{fields:fill(heading,() => true),bodyMarkdown:brief},
    full:{fields:fill(long,() => true),bodyMarkdown:whole},
    // 没有选填项的，和全填的短稿一样，不用再写一份。
    ...(slots.some(s => !s.required) ? {bare:{fields:fill(heading,s => s.required),bodyMarkdown:brief}} : {}),
    ...(foot.length > 1 ? {one:{fields:fill(heading,s => s.required || !foot.includes(s) || s === foot.at(-1)),bodyMarkdown:brief}} : {})
  };
}
/** 读出涂过色的稿子：会显示的各部分里，每一段由哪几样东西组成。 */
function read(docx, ids) {
  const files = readZip(docx), main = parseXml(files.get(MAIN)), shown = shownParts(files,main), names = new Map([...ids].map(([name,i]) => [colors[i],name])), lines = [];
  for (const [part,data] of files) if (part === MAIN || story.test(part) && shown.has(part)) {
    for (const node of all(part === MAIN ? main : parseXml(data),'w:p')) {
      const pieces = [];
      walk(node,r => {
        if (r !== node && r.name === 'w:p') return false;
        const text = r.name === 'w:r' && r.children.filter(t => t.name === 'w:t').map(textOf).join('');
        if (text) pieces.push({name:names.get(child(child(r,'w:rPr'),'w:color')?.attrs['w:val']) ?? '',text});
      });
      if (pieces.length) lines.push({part,node,pieces});
    }
  }
  return { lines, main, files };
}
const bordered = p => ['w:top','w:bottom','w:between'].some(side => { const v = child(child(child(p,'w:pPr'),'w:pBdr'),side)?.attrs['w:val']; return v && !/^(?:nil|none)$/.test(v); });
const drawn = n => { let found = false; walk(n,x => { if (/^(?:wps:wsp|v:line|v:rect|v:shape)$/.test(x.name) && isPlainLine(x)) found = true; }); return found; };
// 旧表格的内容清掉以后剩下的框：全空，或者大半空着。
const hollow = t => { const cells = all(t,'w:tc'); return !hasImage(t) && (!words(t) || cells.length >= 6 && cells.filter(words).length <= cells.length*0.2); };
/** 没有字的表格外壳、空文本框，最后一行字后面还剩着的线。红线除外，函的页底本来就有一条。 */
function shells(main) {
  const body = child(child(main,'w:document'),'w:body').children, last = body.findLastIndex(words);
  return { table:body.filter(n => n.name === 'w:tbl' && hollow(n)).length, box:all(main,'w:txbxContent').filter(n => !words(n) && !hasImage(n)).length,
    line:last < 0 ? 0 : body.slice(last+1).filter(n => n.name === 'w:p' && (bordered(n) || drawn(n)) && !hasRedLine(n)).length };
}
const remains = { table:'一个空表格', box:'一个空的文本框', line:'一条线，下面没有字' };
const alignments = { left:'两端对齐', center:'居中', right:'居右', distribute:'分散对齐' };
const say = f => [alignments[f.align] || f.align,f.size+' 磅',f.bold ? '加粗' : ''].filter(Boolean).join('、');
/** 新写的标题、正文和来样比对齐、字号、加粗。来样正文按字数取用得最多的样子。标题常靠缩进摆在中间，在不在中间由看图管，这里不比对齐。 */
function styles({ blocks, docs }, { lines, files }) {
  const made = createFormatter(parseXml(files.get('word/styles.xml') || '<w:styles xmlns:w="w"/>')), source = createFormatter(docs.get('word/styles.xml')), votes = new Map(), notes = [];
  for (const b of blocks) if (b.disposition === 'FLOW' && b.text.trim().length >= 25) {
    // 一段常被拆成几百个 run，写法一样的只算一次。
    const {align} = source.paragraph(b.node), props = b.node.children.filter(c => c.name === 'w:pPr'), same = new Map();
    walk(b.node,r => {
      if (r !== b.node && r.name === 'w:p') return false;
      const count = r.name === 'w:r' && all(r,'w:t').map(textOf).join('').trim().length;
      if (!count) return;
      const own = JSON.stringify(child(r,'w:rPr'));
      if (!same.has(own)) { const {size,bold} = source.paragraph({name:'w:p',attrs:{},children:[...props,r]}); same.set(own,JSON.stringify({align,size,bold})); }
      votes.set(same.get(own),(votes.get(same.get(own)) || 0)+count);
    });
  }
  const [most,count] = [...votes].sort((a,b) => b[1]-a[1])[0] || [], total = [...votes.values()].reduce((a,b) => a+b,0);
  // 差不到一磅，纸面上看不出来。
  const compare = (item, label, name, usual) => {
    const line = lines.find(l => l.part === MAIN && l.pieces.some(p => p.name === name)), now = line && made.paragraph(line.node);
    if (now && (Math.abs(now.size-usual.size) >= 1 || now.bold !== usual.bold || item === 'body' && now.align !== usual.align)) notes.push({item,text:'新写的'+label+'会是「'+say(now)+'」，来样是「'+say(usual)+'」'});
  };
  if (count > total*0.5) compare('body','正文','BODY_FLOW',JSON.parse(most));
  const title = blocks.find(b => b.part === MAIN && !b.box && b.disposition === 'FIELD' && b.slots.length === 1 && b.slots[0].key === 'title' && b.text.trim());
  if (title) compare('title','标题','title',source.paragraph(title.node));
  return notes;
}
const spots = { head:'红头', title:'标题区', body:'正文', closing:'落款', imprint:'版记', other:'别处' }, things = { line:'线', box:'文本框', image:'图片', table:'表格', text:'文字' };
/** 编译时没放进母版的东西。 */
const droppedNotes = dropped => (dropped || []).map(({region,kind,text}) => ({text:(spots[region] || '来样')+'里有'+(kind === 'line' ? '一条' : kind === 'text' ? '' : '一个')+(things[kind] || '东西')+(text ? '「'+clip(text)+'」' : '')+'没有放进模板，需要时请在成品里补上'}));
/**
 * 不用渲染就能查的。stops 是不能保存的：该有的字、栏目名或字段没了，或者混进了要清掉的旧文字。
 * notes 是看起来不对、但不能断定的。papers 是涂好色、留着去渲染的两份稿子。
 */
export function checkTemplate(parsed, compiled) {
  // 上传的不只是母版里的字，字段名、编号和正文样板也一起查。
  const packed = normal(JSON.stringify([compiled.manifest,compiled.bindings,compiled.prototypes])), stale = [...parsed.historical].find(mark => packed.includes(mark)), named = stale && compiled.manifest.fields.find(f => normal(f.label).includes(stale));
  const { kept, fields, body } = expected(parsed), { template, ids } = paintTemplate(compiled), // 每一条都要写明是哪几个字、去哪里改，而且照着改完一定存得了：不要了就清除，清不掉的从来样里删。
    stops = stale ? [{text:(named ? '字段名「'+clip(named.label)+'」' : '正文的样式')+'里还带着来样的「'+clip(stale)+'」。请在「逐段查看和修改」里'+(named ? '改掉这个字段名' : '把带这几个字的段落清除')}] : [], notes = droppedNotes(compiled.dropped), papers = {};
  const was = shells(parsed.docs.get(MAIN)), foot = compiled.manifest.fields.filter(s => inImprint(s.key,s.label)), written = drafts(compiled.manifest), leftover = new Set();
  const stamped = parsed.blocks.some(b => b.role === 'imprint' && b.disposition === 'KEEP' && b.text.trim());
  for (const [name,values] of Object.entries(written)) {
    let docx;
    try { docx = renderDocument({...template,...values}).docx; }
    catch { notes.push({text:'用这份模板试写公文没有写成，保存以后可能也写不了。请核对改动过的段落'}); break; }
    const draft = name === 'full' ? read(docx,ids) : {main:parseXml(readZip(docx).get(MAIN))}, now = shells(draft.main), emptied = name === 'bare' && foot.length && !stamped && foot.every(s => !s.required);
    if (name === 'short' || name === 'full') papers[name] = {docx,ids,body,manifest:compiled.manifest,fields:values.fields};
    for (const kind of ['table','box','line']) if (now[kind] > (kind === 'line' && emptied ? 0 : was[kind])) leftover.add(kind);
    if (name !== 'full') continue;
    const fixed = draft.lines.map(l => tight(l.pieces.filter(p => PLACES.includes(p.name)).map(p => p.text).join(''))), text = fixed.join('\n'), old = [];
    const missing = kept.filter(k => !text.includes(tight(k.text)));
    for (const k of missing.slice(0,3)) stops.push({text:(k.key ? '栏目名' : '要固定保留的文字')+'「'+clip(k.text)+'」没有放进模板。请在「逐段查看和修改」里找到这一段，改成字段；用不上就清除'});
    for (const [key,{label}] of fields) if (!draft.lines.some(l => l.pieces.some(p => p.name === key))) stops.push({item:itemOf(key),text:'「'+label+'」的填写位置没有放进模板。请在「逐段查看和修改」里重新指定这一段；用不上就清除'});
    // 要留的字不管用户能不能改，都不算旧文字。
    if (body && !draft.lines.some(l => l.pieces.some(p => p.name === 'BODY_FLOW'))) stops.push({item:'body',text:'正文的填写位置没有放进模板。请点「正文」旁边的「改」，重新指定从哪一段开始、到哪一段结束'});
    const wanted = [...kept,...parsed.blocks.filter(b => b.disposition === 'KEEP')].map(k => tight(k.text)), cleared = tight(parsed.blocks.flatMap(b => b.disposition === 'REMOVE' || b.disposition === 'FLOW' ? [b.text] : b.disposition === 'FIELD' ? b.slots.map(s => b.text.slice(s.start,s.end)) : []).join('\n'));
    for (const l of draft.lines) for (const p of l.pieces) { const t = tight(p.text); if (PLACES.includes(p.name) && t.length > 1 && /[^\d\-—–―第页共/]/.test(t) && !wanted.some(w => w.includes(t)) && cleared.includes(t)) old.push(p.text); }
    if (old.length) stops.push({text:'来样的旧文字「'+clip(old[0])+'」还留在模板里。请在「逐段查看和修改」里把这一段设为字段；已经清除了还在的，请在来样里删掉这几个字，再重新导入'});
    // 栏目名和它后面的字段要在同一行，先后也要和来样一样。
    for (const [key,{label,places}] of fields) for (const {before} of places) if (tight(before) && !draft.lines.some(l => {
      const at = l.pieces.findIndex(p => p.name === key);
      return at >= 0 && tight(l.pieces.slice(0,at).filter(p => PLACES.includes(p.name)).map(p => p.text).join('')).endsWith(tight(before));
    })) notes.push({item:itemOf(key),text:'「'+label+'」没有接在「'+clip(before)+'」后面'});
    const order = parsed.blocks.filter(b => b.part === MAIN && !b.box && b.disposition === 'FIELD').flatMap(b => b.slots.map(s => s.key)), seen = draft.lines.filter(l => l.part === MAIN).flatMap(l => l.pieces.map(p => p.name)).filter(n => order.includes(n));
    const first = list => [...new Set(list)], a = first(order).filter(k => seen.includes(k)), b = first(seen), wrong = a.find((k,i) => k !== b[i]);
    if (wrong) notes.push({item:itemOf(wrong),text:'「'+fields.get(wrong).label+'」的先后和来样不一样'});
    notes.push(...styles(parsed,draft));
  }
  for (const kind of leftover) notes.push({text:'写出来的公文里会剩下'+remains[kind]});
  return { stops, notes, papers };
}

const near = (a, b, by) => Math.abs(a-b) <= by, middle = t => (t.left+t.right)/2;
/** 版记最下面离纸边多远，单位毫米。写到页底、剩下的翻到下一页开头的，也是在页底。 */
const footGap = (look, texts) => {
  const last = Math.max(...texts.map(t => t.page));
  return Math.min(...look.pages.filter(p => p.page > last-2).map(p => p.height-Math.max(...texts.filter(t => t.page === p.page).map(t => t.bottom))));
};
/**
 * 来样每一段在哪几页的什么位置。颜色隔 CYCLE 段才重复，按先后推算是哪一段。文本框、并排的格子会打乱先后，
 * 所以同时留着几种走法，最后取整体最顺的一种，一处认岔不会带偏后面。不连着的末页从后往前认。
 */
function locate(look, order) {
  const found = new Map();
  const follow = (texts, start, turn) => {
    let ways = new Map([[start,{cost:0}]]);
    for (const t of texts) {
      const next = new Map();
      // 来样里原有的彩色图片会被当成字，跳过它比硬套上去顺。
      for (const [at,way] of ways) next.set(at,{...way,cost:way.cost+4});
      for (const [at,way] of ways) for (let move = -CYCLE; move <= 2*CYCLE; move++) {
        const i = at+turn*move;
        if (i < 0 || i >= order.length || i%CYCLE !== t.color) continue;
        const cost = way.cost+(move < 0 ? 3-move/2 : Math.max(0,move-1));
        if (!next.has(i) || next.get(i).cost > cost) next.set(i,{cost,back:way,i,t});
      }
      ways = new Map([...next].sort((a,b) => a[1].cost-b[1].cost).slice(0,8));
    }
    for (let way = [...ways.values()].reduce((a,b) => b.cost < a.cost ? b : a); way.back; way = way.back) found.set(order[way.i],[way.t,...(found.get(order[way.i]) || [])]);
  };
  const over = (a, b) => Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) > (a.bottom-a.top)/2 && Math.min(a.right,b.right)-Math.max(a.left,b.left) > (a.right-a.left)/2;
  const lines = pages => pages.flatMap(p => {
    // 几种颜色叠在同一块地方的是彩色图片，不是字。
    const rows = [], real = p.texts.filter(t => t.color < EDGE && t.bottom-t.top > 1.2 && p.texts.filter(o => o !== t && over(t,o)).length < 2);
    // 并排的两格，字的顶端常差零点几毫米，算同一行，从左往右认。
    for (const t of real.sort((a,b) => a.top-b.top)) if (rows.length && t.top < (rows.at(-1)[0].top+rows.at(-1)[0].bottom)/2) rows.at(-1).push(t); else rows.push([t]);
    return rows.flatMap(row => row.sort((a,b) => a.left-b.left).map(t => ({page:p.page,...t})));
  });
  const apart = look.pages.findIndex((p,i) => p.page !== i+1), front = apart < 0 ? look.pages : look.pages.slice(0,apart);
  if (order.length) follow(lines(front),0,1);
  if (order.length && apart > 0) follow(lines(look.pages.slice(apart)).reverse(),order.length-1,-1);
  for (const list of found.values()) list.sort((a,b) => a.page-b.page || a.top-b.top);
  return found;
}
/** 把来样里量到的位置归到字段、正文名下。用户改了识别以后重新归一次就行，不用再渲染。foot 是版记各行，atBottom 是版记在不在页底：编译照它决定贴不贴页底，看成品时也用它。 */
export function placeSample(look, order, blocks) {
  const at = locate(look,order), by = new Map();
  for (const b of blocks) for (const name of b.disposition === 'FIELD' ? new Set(b.slots.map(s => s.key)) : b.disposition === 'FLOW' ? ['BODY_FLOW'] : b.role === 'title_continuation' ? ['title'] : [])
    if (at.has(b.id)) by.set(name,[...(by.get(name) || []),...at.get(b.id)]);
  // 旁边还有栏目名或别的字段的，量到的是整段，不是它自己的位置。
  const shared = new Set(blocks.filter(b => b.disposition === 'FIELD').flatMap(b => b.slots.filter(s => tight(b.text.slice(0,s.start)+b.text.slice(s.end))).map(s => s.key)));
  const paragraphs = blocks.filter(b => b.disposition === 'FLOW').map(b => at.get(b.id)).filter(l => l?.length > 1);
  const rows = b => b.disposition === 'KEEP' && /^(?:cc|print_info)$/.test(b.role) || b.disposition === 'FIELD' && b.slots.some(s => inImprint(s.key,s.label)), placed = list => list.flatMap(b => at.get(b.id) || []).sort((a,b) => a.page-b.page || a.top-b.top);
  const kept = placed(blocks.filter(rows)), foot = placed(blocks.filter(b => b.disposition === 'FIELD' && rows(b)));
  return { look, by, shared, foot, atBottom:kept.length > 0 && footGap(look,kept) < 60, indented:paragraphs.length > 2 && paragraphs.filter(([first,...rest]) => first.left-Math.min(...rest.map(t => t.left)) > 5).length > paragraphs.length*0.6 };
}
const group = list => list?.length ? { page:list[0].page, left:Math.min(...list.map(t => t.left)), right:Math.max(...list.map(t => t.right)),
  top:Math.min(...list.filter(t => t.page === list[0].page).map(t => t.top)), bottom:Math.max(...list.filter(t => t.page === list[0].page).map(t => t.bottom)) } : null;
/**
 * 看画出来的稿子有没有问题，返回 [{item?,text}]。look 是量到的位置，sample 是来样里的位置。
 * 写完的成品没有来样可比，只看稿子自己：填的看不看得见，有没有空白页和没有字的线。
 */
export function judge({ look, ids, manifest, fields, body }, sample) {
  const notes = [], add = (text, item) => { if (!notes.some(n => n.text === text)) notes.push({...(item ? {item} : {}),text}); };
  const labels = new Map(manifest.fields.map(s => [s.key,s.label])), imprint = manifest.fields.filter(s => inImprint(s.key,s.label)).map(s => s.key), names = new Map([...ids].map(([name,i]) => [i,name])), here = new Map();
  for (const p of look.pages) for (const t of p.texts) { const name = names.get(t.color) ?? ''; here.set(name,[...(here.get(name) || []),{page:p.page,...t}]); }
  const source = sample?.by, edge = ids.get('edge'), whole = look.pages.length === look.count, written = p => p.texts.filter(t => t.color !== edge), foot = imprint.flatMap(k => here.get(k) || []), was = sample?.foot || [];
  if (whole) for (const [key,value] of Object.entries(fields)) if (value.trim().length > 1 && !here.has(key)) add('「'+labels.get(key)+'」填了以后看不见，可能被排到纸面外面去了',itemOf(key));
  if (whole && body && !here.has('BODY_FLOW')) add('正文看不见','body');
  if (!sample?.look.pages.some(p => p.texts.every(t => t.color === EDGE))) for (const p of look.pages) if (!written(p).length) add('第 '+p.page+' 页'+(p.lines.some(l => l.top > 25 && l.bottom < p.height-25) ? '只有线，没有字' : '是空白的'));
  const title = group(here.get('title'));
  if (!title) return notes;
  const first = look.pages.find(p => p.page === title.page), kin = source && group(source.get('title')), home = kin && sample.look.pages.find(p => p.page === kin.page);
  const alone = (p, l) => Math.min(...p.texts.map(t => t.top <= l.top && t.bottom >= l.top ? 0 : Math.min(Math.abs(t.top-l.bottom),Math.abs(l.top-t.bottom))),9999) > 14;
  // 来样也有这么一条旁边没有字的线，照原样留着不算，函的页底红线就是这样。没有来样可比时，红线不说。
  const usual = l => sample ? sample.look.pages.some(p => p.lines.some(k => near(k.left,l.left,3) && near(k.right,l.right,3) && k.red === l.red && alone(p,k))) : l.red;
  const bare = new Set(), struck = new Set();
  for (const p of look.pages) for (const l of p.lines) {
    if (p.page < title.page || p.page === title.page && l.top < title.bottom || l.top < 22 || l.bottom > p.height-22) continue;
    if (alone(p,l) && !usual(l)) bare.add(p.page);
    if (l.crossed && !sample?.look.pages.some(p => p.lines.some(k => k.crossed))) struck.add(p.page);
  }
  if (bare.size) add('第 '+[...bare].join('、')+' 页有一条线，旁边没有字');
  if (struck.size) add('第 '+[...struck].join('、')+' 页有一条线压在字上');
  // 来样的标题行距本来就这么大的不算。
  const spread = (rows = []) => rows.some((t,i) => i && t.page === rows[i-1].page && t.top-rows[i-1].top > 32);
  if (spread(here.get('title')) && !spread(source?.get('title'))) add('标题排成几行时，行与行隔得太开','title');
  // 一页上只有版记，前一页的空处又放得下。来样的版记本来就单独在一页的不算。
  const after = new Set([...imprint,'tail'].map(k => ids.get(k))), floor = Math.max(...look.pages.flatMap(p => written(p).map(t => t.bottom)));
  const apart = was.length && sample.look.pages.some(p => p.page === was.at(-1).page && p.texts.every(t => t.color === EDGE || was.some(o => o.page === p.page && o.top === t.top && o.color === t.color)));
  for (const [i,p] of look.pages.entries()) {
    const own = written(p), before = look.pages[i-1]?.page === p.page-1 && written(look.pages[i-1]);
    if (apart || !before?.length || !own.length || !own.every(t => after.has(t.color))) continue;
    if (floor-Math.max(...before.map(t => t.bottom)) > Math.max(...own.map(t => t.bottom))-Math.min(...own.map(t => t.top))+15) add('版记单独占了一页，前一页还放得下');
  }
  if (!sample) return notes;

  // 以下都和来样比。
  if (kin) {
    const above = (p, t) => t.top-Math.max(0,...[...p.texts,...p.lines].filter(x => x.bottom < t.top-1).map(x => x.bottom));
    if (above(first,title) > 55 && title.top-kin.top > 25) add('标题上面空出一大块','title');
    const old = source.get('title');
    if (old.every(t => near(middle(t),home.width/2,6)) && old.at(-1).left > 35 && here.get('title').some(t => !near(middle(t),middle(old.at(-1)),8))) add('标题不在中间，来样的标题是居中的','title');
    const red = (p, end) => p.lines.filter(l => l.red && l.right-l.left > 60 && l.top < end), had = red(home,kin.top), has = red(first,title.top);
    if (has.length !== had.length) add('标题上面的红线'+(has.length < had.length ? '少' : '多')+'了 '+Math.abs(has.length-had.length)+' 条');
    else for (const [i,l] of has.entries()) {
      // 上面清掉一行字，红线和标题会一起往上走，两样的距离没变就不算偏。
      const by = Math.round(l.top-had[i].top), apart = (title.top-l.top)-(kin.top-had[i].top);
      if (Math.abs(by) > 5 && Math.abs(apart) > 5) add('标题上面的红线偏'+(by < 0 ? '上' : '下')+'约 '+Math.abs(by)+' 毫米');
      if (l.crossed && !had[i].crossed) add('标题上面的红线压在字上');
    }
  }
  // 标题以下、正文写完以前的横线。来样里一条都没有，稿子里却有。
  const placed = l => sample.look.pages.some(p => p.lines.some(k => near(k.top,l.top,2) && near(k.left,l.left,3) && near(k.right,l.right,3)));
  const inside = (look, by) => {
    const top = group(by.get('title')), last = by.get('BODY_FLOW')?.at(-1);
    // 每一页同一个位置都有的，是页眉页脚的线。
    const furniture = (l, page) => look.pages.some(p => p.page !== page && p.lines.some(k => near(k.top,l.top,1) && near(k.left,l.left,2) && near(k.right,l.right,2)));
    const underline = (l, p) => p.texts.some(t => l.top-t.bottom < 2 && l.top-t.top > 1 && t.top < l.top && t.left < l.right && t.right > l.left);
    return !top || !last ? 0 : look.pages.flatMap(p => p.lines.filter(l => l.right-l.left > 60 && l.bottom < p.height-22 && l.top > 22 && !furniture(l,p.page) && !underline(l,p) && (look === sample.look || !placed(l)) && (p.page > top.page || p.page === top.page && l.top > top.bottom) && (p.page < last.page || p.page === last.page && l.bottom < last.top))).length;
  };
  if (inside(look,here) && !inside(sample.look,source)) add('正文里多出一条线','body');
  if (was.length && foot.length) {
    // 最上面那条线常离字很远（格子高、字靠下），中间没有别的字的也可能是版记的：wide 为真时一起数，两种数法都对不上才算多了、少了。
    const around = (look, texts, wide) => look.pages.flatMap(page => {
      const own = texts.filter(t => t.page === page.page), first = Math.min(...own.map(t => t.top)), above = Math.max(22,...page.texts.filter(t => t.bottom < first).map(t => t.bottom));
      const top = wide ? Math.min(first-9,above) : first-9, bottom = Math.max(...own.map(t => t.bottom))+9;
      return own.length ? page.lines.filter(l => l.top > top && l.top < bottom && l.right-l.left > 60) : [];
    });
    // 函的页底红线位置是固定的，稿子写短了会挨着版记，不算版记的线。
    const own = around(sample.look,was), fixed = sample.look.pages.flatMap(p => p.lines).filter(l => l.red && !own.includes(l)), same = (a, b) => near(a.top,b.top,2) && near(a.left,b.left,3) && near(a.right,b.right,3);
    // 来样的版记有哪一行没找到位置，或者正好从新一页开头、上面的线留在了前一页，就没法比。跨了页的，断开的地方会多画两条线，也没法比。
    const cut = sample.look.pages.some(p => p.page === was[0].page && p.texts.every(t => t.color === EDGE || t.top >= was[0].top) && !p.lines.some(l => l.bottom < was[0].top+1 && l.top > was[0].top-9));
    const whole = texts => texts.every(t => t.page === texts[0].page);
    const made = wide => around(look,foot,wide).filter(l => !l.red || !fixed.some(k => same(k,l))).length, few = made(false)-around(sample.look,was,true).length, many = made(true)-own.length;
    const by = cut || !whole(was) || !whole(foot) || !imprint.every(k => source.has(k)) ? 0 : few > 0 ? few : many < 0 ? many : 0;
    if (by) add('版记的线'+(by < 0 ? '少' : '多')+'了 '+Math.abs(by)+' 条');
    if (sample.atBottom && footGap(look,foot) > 90) add('版记停在页面中间，来样的在页底');
  }
  for (const key of ['doc_no','signer','date','addressee']) {
    const a = group(source.get(key)), b = group(here.get(key)), width = (look, t) => look.pages.find(p => p.page === t.page).width;
    // 来样中间夹着横放的纸，左右就没法比。
    if (a && b && !sample.shared.has(key) && near(width(sample.look,a),width(look,b),5) && Math.min(Math.abs(a.left-b.left),Math.abs(a.right-b.right),Math.abs(middle(a)-middle(b))) > 25) add('「'+labels.get(key)+'」不在来样的位置',itemOf(key));
  }
  const text = here.get('BODY_FLOW') || [], left = Math.min(...text.map(t => t.left));
  if (sample.indented && text.length > 2 && text.filter(t => t.left-left > 5).length < text.length*0.1) add('正文每段开头没有空两格，来样是空的','body');
  const low = (p, color) => p.texts.filter(t => t.color === color && t.top > p.height*0.84);
  if (sample.look.pages.every(p => low(p,EDGE).length)) { const empty = look.pages.find(p => !low(p,edge).length); if (empty) add('第 '+empty.page+' 页的页脚是空的，来样每页的页脚都有字'); }
  if (look.pages.some(p => low(p,edge).some(t => t.bottom > p.height-5)) && !sample.look.pages.some(p => low(p,EDGE).some(t => t.bottom > p.height-5))) add('页码贴在纸边上');
  return notes;
}
/** 写完的成品照样涂色写一份，内容和真的完全一样，只用来查看，查完就丢。 */
export function paintProduct(template, fields, bodyMarkdown) {
  const { template:painted, ids } = paintTemplate(template), { docx } = renderDocument({...painted,fields,bodyMarkdown}), slots = schema(template.manifest), { lines, main, files } = read(docx,ids);
  // 不用渲染也看得出来的：以前保存的模板里，字段可能只写在不再显示的页眉页脚里，填了也看不到。
  const shown = shownParts(files,main), lost = slots.filter(s => fields[s.key]?.trim() && !template.bindings.anchors.some(a => a.key === s.key && (a.part === MAIN || shown.has(a.part))));
  const notes = lost.length ? [{text:'「'+lost.map(s => s.label).join('」「')+'」写在不会显示的页眉页脚里，成品里看不到。请在成品里手工补上，或重新导入单位的文件并升级这份模板'}] : [];
  // 有几项没填，留下了没字的线或格子。模板全填时也有的，是它本来的样子。
  try {
    const usual = shells(read(renderDocument({...painted,...drafts(painted.manifest).full}).docx,ids).main), now = shells(main);
    for (const kind of Object.keys(remains)) if (now[kind] > usual[kind]) notes.push({text:'成品里剩下'+remains[kind]+'，用不上时请删掉'});
  } catch { /* 很早以前的模板可能写不出全填的稿子，那就不比 */ }
  // 只填了栏目名的，成品里本来就不写。写进去了却看不见的才要说。
  const present = new Set(lines.flatMap(l => l.pieces.map(p => p.name)));
  return { docx, ids, notes, fields:Object.fromEntries(Object.entries(fields).filter(([key]) => present.has(key))), body:present.has('BODY_FLOW'), manifest:{fields:slots} };
}
/** 模板名称、文种、摘要里的手机号、身份证号、日期、文号和人名。用户自己写的不改，只提醒。 */
export function nameNotes(meta) {
  return [['name','模板名称'],['docType','文种'],['summary','摘要']].flatMap(([key,label]) => {
    let text = String(meta[key] || '');
    const marks = [...new Set(fingerprints(text))];
    for (const mark of [...marks,'关于','老同志']) text = text.replaceAll(mark,' ');
    // 「某某同志」不在开头的，从称呼往前数两三个字再看。
    const hit = [...text.split(/[\s（）()《》]+/),...[...text.matchAll(/同志|先生|女士/g)].flatMap(m => [3,2].map(n => text.slice(Math.max(0,m.index-n)).trim()))].find(s => s && nameLike(s,true).problem);
    const found = [...marks,...(hit ? [/^.{2,3}?(?=同志|先生|女士)/.exec(hit)?.[0] ?? hit] : [])];
    return found.length ? [label+'里有「'+found.join('」「')+'」，会跟着模板一起上传，请确认要不要留'] : [];
  });
}
