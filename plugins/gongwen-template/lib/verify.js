import { MAIN, fingerprints, normal } from './blocks.js';
import { change } from './edit.js';
import { createFormatter } from './format.js';
import { strays } from './gate.js';
import { hasImage, hasRedLine, isPlainLine } from './graphics.js';
import { judge as nameLike } from './kept.js';
import { ledger, unsaid } from './ledger.js';
import { compileTemplate } from './ooxml-compiler.js';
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
const inImprint = (key, label) => /^(?:cc|print_info|copies)/.test(key) || /抄送|抄报|印发|编印/.test(label);

/** 成品里该有的，一处一处按先后排：要留下的字、每个栏目名、每个字段。text 是要留的字，key 是字段，或者这个栏目名后面的字段。 */
function expected(parsed) {
  const by = new Map(parsed.blocks.map(b => [b.id,b])), spots = [], fields = new Map();
  for (const {id,place,use} of ledger(parsed)) {
    const b = by.get(id), at = {place,box:b.box,part:b.part};
    // 打出来的一串横线原样留着，它是线不是字。
    if (use === 'fixed' && b.disposition === 'REMOVE') spots.push({...at,text:b.text.trim(),line:true});
    else if ((use === 'fixed' || use === 'blank') && !b.readOnly && b.role !== 'page' && tight(b.text)) spots.push({...at,text:b.text.trim()});
    if (use !== 'field') continue;
    let from = 0;
    for (const s of [...b.slots].sort((x,y) => x.start-y.start)) {
      const before = b.text.slice(from,s.start).trim(), found = fields.get(s.key) || fields.set(s.key,{label:s.label,places:[]}).get(s.key);
      if (tight(before)) spots.push({...at,text:before,label:s.label});
      spots.push({...at,key:s.key,label:s.label,value:b.text.slice(s.start,s.end)});
      found.places.push({before});
      from = s.end;
    }
    if (tight(b.text.slice(from))) spots.push({...at,text:b.text.slice(from).trim()});
  }
  return { spots, kept:spots.filter(x => x.text && !x.line), fields, body:parsed.blocks.some(b => b.disposition === 'FLOW' && b.text.trim()) };
}
// 排在标题、正文的哪一边。只有正文以前、正文以后和页眉页脚三处，写进中间的不比。
const sideOf = place => ({head:'front',title:'front',closing:'tail',imprint:'tail',header:'edge',footer:'edge'})[place];
const sideNames = { front:'正文前面', tail:'正文后面', edge:'页眉页脚' };
// 「联系人：王某」整个算成了落款、附注，写的时候栏目名会一起换掉。整段只有栏目名的，编译时另有登记。抄送、印发、文号这些本来就是连着写的。
const swallowed = ({key,value}) => key && !/^(?:cc|print_info|addressee|title|doc_no)|^(?:note|field)_/.test(key) && /^\s{0,8}([\u4e00-\u9fff]{2,8})\s{0,4}[:：]\s{0,8}\S/.exec(value)?.[1];
/** 最长的一串先后没变的，返回不在里面的几样。 */
function displaced(list) {
  const ends = [], back = new Map();
  for (const x of list) {
    let k = ends.findIndex(e => e.at >= x.at);
    if (k < 0) k = ends.length;
    back.set(x,ends[k-1]);
    ends[k] = x;
  }
  const stay = new Set();
  for (let x = ends.at(-1); x; x = back.get(x)) stay.add(x);
  return list.filter(x => !stay.has(x));
}
/**
 * 该有的每一处，都要在母版里、在正文的同一边、先后不变。找到一处划掉一处，同名的两处少了一处也看得出来。
 * 一处都没有的不在这里说：那是不能保存的，由试写稿来查。
 */
function placeNotes({ spots, fields, body }, template, ids) {
  const { lines } = read(template.cleanDocx,ids), keys = [...ids.keys()], mark = name => String.fromCharCode(0xE000+keys.indexOf(name)), flat = lines.map(l => l.pieces.map(p => p.name && !PLACES.includes(p.name) ? mark(p.name) : p.text.includes('BODY_FLOW') ? mark('BODY_FLOW') : tight(p.text)).join(''));
  const host = lines.findIndex(l => l.pieces.some(p => p.text.includes('BODY_FLOW'))), sides = lines.map((l,i) => l.part !== MAIN ? 'edge' : host < 0 ? '' : i < host ? 'front' : 'tail'), whole = flat.join('\n'), left = [...flat], notes = [], few = new Map();
  const find = (word, side) => { for (const [i,t] of left.entries()) if (side === undefined || !sides[i] || sides[i] === side) { const at = t.indexOf(word); if (at >= 0) { left[i] = t.slice(0,at)+'\0'.repeat(word.length)+t.slice(at+word.length); return {line:i,at:i*1e5+at}; } } };
  const wordOf = x => x.key ? mark(x.key) : tight(x.text), main = spots.filter(x => x.part === MAIN && sideOf(x.place) && wordOf(x));
  // 长的先找，免得短的占了长的里面那几个字。
  for (const x of [...main].sort((a,b) => wordOf(b).length-wordOf(a).length)) x.found = find(wordOf(x),body ? sideOf(x.place) : undefined);
  for (const x of main) if (!x.found) {
    const word = wordOf(x), name = x.key ? x.label : clip(x.text), moved = find(word);
    if (moved) notes.push({item:itemOf(x.key),text:'「'+name+'」来样写在'+sideNames[sideOf(x.place)]+'，模板里到了'+sideNames[sides[moved.line]]});
    else if (x.line) notes.push({place:'红线',text:'标题上面打出来的一串横线没有放进模板，需要时请在成品里补上'});
    else if (whole.includes(word)) few.set(word,{name,item:itemOf(x.key),all:main.filter(y => wordOf(y) === word).length,lost:(few.get(word)?.lost || 0)+1});
  }
  for (const {name,item,all,lost} of few.values()) notes.push({item,text:'「'+name+'」'+(all > lost ? '来样里有 '+all+' 处，模板里只有 '+(all-lost)+' 处' : '没有放进模板')+'，需要时请在成品里补上'});
  for (const x of spots) { const name = swallowed(x); if (name) notes.push({item:itemOf(x.key),text:'「'+x.label+'」这一处连栏目名「'+name+'」也会一起换掉，写的时候要把它带上'}); }
  // 文本框摆在哪里不看先后。
  for (const x of displaced(main.filter(x => x.found && !x.box).map(x => ({...x,at:x.found.at}))).slice(0,3)) notes.push({item:itemOf(x.key),text:'「'+(x.key ? x.label : clip(x.text))+'」的先后和来样不一样'});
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
    // 同一个文本框常存着新旧两种画法，只读新的。
    const nodes = [];
    walk(part === MAIN ? main : parseXml(data),(n,parents) => { if (n.name === 'mc:Fallback' && all(child(parents.at(-1),'mc:Choice'),'w:txbxContent').length) return false; if (n.name === 'w:p') nodes.push(n); });
    for (const node of nodes) {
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
const spots = { head:'红头', title:'标题区', body:'正文', closing:'落款', imprint:'版记' }, things = { line:'线', box:'文本框', image:'图片', table:'表格', text:'文字' };
/** 页眉或页脚没留进模板的话。有什么说什么：只有字的不提图，只有图的不提字。 */
const lostEnd = (place, { words, pictures } = {}) => '来样的'+place+(pictures && !words ? '里有图，没有留进模板。每份公文都要有的（比如单位标志），请在「固定图片」里勾选' :
  words ? '有字'+(pictures ? '也有图' : '')+'，模板里是空的。每份都一样的字，可以在「逐段查看和修改」里改成固定保留，改不了的请在成品里补上'+(pictures ? '；要留的图，请在「固定图片」里勾选' : '') : '有内容，模板里是空的，需要时请在成品里补上');
/** 丢了的栏目名，全篇合成一句，最多点三个。叫人去改成固定保留的，先照着改一遍，编得成、名称回来了、别的没跟着丢才算；其余只说补上。 */
function labelNotes(lost, parsed) {
  const names = new Set(lost.map(x => tight(x.text))), regions = new Set(lost.map(x => x.region)), say = list => list.slice(0,3).map(t => '「'+clip(t)+'」').join('')+(list.length > 3 ? '等 '+list.length+' 个' : '');
  if (!names.size) return [];
  let fixed = [], moved = [];
  // 只试点到名字的那几个。几个一起改也要编得成，不能把要填的位置改没了。
  for (const name of [...names].slice(0,3)) {
    const at = parsed.blocks.filter(b => b.disposition === 'FIELD' && tight(b.original ?? b.text).includes(name)), wanted = [...fixed,name], tried = [...moved,...at.map(b => ({id:b.id,disposition:'KEEP'}))];
    try { if (at.length && compileTemplate(change(parsed,tried)).dropped.every(x => x.kind !== 'label' || names.has(tight(x.text)) && !wanted.includes(tight(x.text)))) [fixed,moved] = [wanted,tried]; } catch { /* 存不了，不叫人去改 */ }
  }
  const go = who => '请在「逐段查看和修改」里把'+who+'所在的段落改成固定保留，';
  return [{text:(regions.size === 1 && spots[[...regions][0]] || '来样')+'的栏目名'+say([...names])+'没有放进模板。'+(!fixed.length ? '请在成品里补上' : fixed.length === names.size ? go(names.size > 1 ? '它们' : '它')+'或者在成品里补上' : go(say(fixed))+'其余的在成品里补上')}];
}
/** 编译时没放进母版的东西。红头里丢了几处字的，合成一句。核对卡上已经一行行列出来的不再说。 */
function droppedNotes(dropped = [], parsed) {
  const place = region => spots[region] || '来样';
  // 标题以上的图片，有没有勾得了的。
  const ends = b => b.slots.some(s => s.key === 'title'), at = parsed.blocks.findIndex(parsed.blocks.some(ends) ? ends : b => b.disposition === 'FLOW'), top = new Set(parsed.blocks.slice(0,Math.max(0,at)).map(b => b.id)), tickable = parsed.images.some(i => top.has(i.blockId) && i.supported && !i.keep);
  const told = new Set(unsaid(parsed).lines.map(x => tight(x.text))), words = dropped.filter(x => x.region === 'head' && x.kind === 'text' && !told.has(tight(x.text))).map(x => '「'+clip(x.text)+'」');
  return [...labelNotes(dropped.filter(x => x.kind === 'label'),parsed),
    ...(words.length ? [{text:'红头里的'+words.slice(0,3).join('')+(words.length > 3 ? '等 '+words.length+' 处字' : '')+'没有留进模板。请在「逐段查看和修改」里，把每份都一样的改成固定保留，每份不一样的（比如文号）改成字段'}] : []),
    ...(dropped.some(x => x.region === 'head' && x.kind === 'image') ? [{text:'标题上面有一张大图，没有留进模板。它要是红头，写出来的公文就没有红头了，'+(tickable ? '请在「固定图片」里勾选' : '这种格式的图片留不住，请在成品里补上')}] : []),
    ...dropped.filter(x => x.kind !== 'label' && !(x.region === 'head' && /^(?:text|image)$/.test(x.kind))).map(({region,kind,text}) => ({...(region === 'head' && kind === 'line' ? {place:'红线'} : {}),
      text:place(region)+'里有'+(kind === 'line' ? '一条' : kind === 'text' ? '' : '一个')+(things[kind] || '东西')+(text ? '「'+clip(text)+'」' : '')+'没有放进模板，需要时请在成品里补上'}))];
}
export { strays };
/**
 * 不用渲染就能查的。stops 是不能保存的：该有的字、栏目名或字段没了，混进了要清掉的旧文字，或者有说不清来历的内容。
 * notes 是看起来不对、但不能断定的。papers 是涂好色、留着去渲染的两份稿子。
 */
export function checkTemplate(parsed, compiled) {
  // 说不清来历的一样都不能存，别的检查自己出了错也一样。
  const odd = strays(parsed,compiled);
  try { const seen = checkLook(parsed,compiled); return {...seen,stops:[...seen.stops,...odd]}; }
  catch (error) { if (odd.length) return { stops:odd, notes:[], papers:{} }; throw error; }
}
function checkLook(parsed, compiled) {
  // 上传的不只是母版里的字，字段名、编号和正文样板也一起查。
  const packed = normal(JSON.stringify([compiled.manifest,compiled.bindings,compiled.prototypes])), stale = [...parsed.historical].find(mark => packed.includes(mark)), named = stale && compiled.manifest.fields.find(f => normal(f.label).includes(stale));
  const wanting = expected(parsed), { kept, fields, body } = wanting, { template, ids } = paintTemplate(compiled), // 每一条都要写明是哪几个字、去哪里改，而且照着改完一定存得了：不要了就清除，清不掉的从来样里删。
    stops = stale ? [{text:(named ? '字段名「'+clip(named.label)+'」' : '正文的样式')+'里还带着来样的「'+clip(stale)+'」。请在「逐段查看和修改」里'+(named ? '改掉这个字段名' : '把带这几个字的段落清除')}] : [], notes = droppedNotes(compiled.dropped,parsed), papers = {};
  const was = shells(parsed.docs.get(MAIN)), foot = compiled.manifest.fields.filter(s => inImprint(s.key,s.label)), written = drafts(compiled.manifest), leftover = new Set();
  // 印得出来的页眉页脚里，会清掉的字、能勾又没勾的图。
  const shown = shownParts(parsed.files,parsed.docs.get(MAIN)), ends = Object.fromEntries([['header','页眉'],['footer','页脚']].map(([where,place]) => { const own = x => shown.has(x.part) && x.part.includes(where); return [place,{
    words:parsed.blocks.some(b => own(b) && b.disposition === 'REMOVE' && b.role !== 'page' && b.text.trim()), pictures:parsed.images.some(i => own(i) && i.supported && !i.keep) }]; }));
  const stamped = parsed.blocks.some(b => b.role === 'imprint' && b.disposition === 'KEEP' && b.text.trim());
  for (const [name,values] of Object.entries(written)) {
    let docx;
    try { docx = renderDocument({...template,...values}).docx; }
    catch { notes.push({text:'用这份模板试写公文没有写成，保存以后可能也写不了。请核对改动过的段落'}); break; }
    const draft = name === 'full' ? read(docx,ids) : {main:parseXml(readZip(docx).get(MAIN))}, now = shells(draft.main), emptied = name === 'bare' && foot.length && !stamped && foot.every(s => !s.required);
    // 画两份：全填的长稿，和选填全空的短稿。没有选填项的，短稿就是全填的。
    if (name === 'full' || name === (written.bare ? 'bare' : 'short')) papers[name] = {docx,ids,body,ends,manifest:compiled.manifest,fields:values.fields};
    for (const kind of ['table','box','line']) if (now[kind] > (kind === 'line' && emptied ? 0 : was[kind])) leftover.add(kind);
    if (name !== 'full') continue;
    const fixed = draft.lines.map(l => tight(l.pieces.filter(p => PLACES.includes(p.name)).map(p => p.text).join(''))), text = fixed.join('\n'), old = [];
    const missing = kept.filter(k => !text.includes(tight(k.text)));
    for (const k of missing.slice(0,3)) stops.push({text:(k.label ? '栏目名' : '要固定保留的文字')+'「'+clip(k.text)+'」没有放进模板。请在「逐段查看和修改」里找到这一段，改成字段；用不上就清除'});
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
    notes.push(...placeNotes(wanting,template,ids),...styles(parsed,draft));
  }
  for (const kind of leftover) notes.push({text:'写出来的公文里会剩下'+remains[kind]});
  // 页眉页脚里的图默认不留，多半又是每份都要有的标志。勾过一张的就是知道在哪里勾，不再说。place 相同的提醒只留最后一句，整个页眉都空了的由量完位置的那句来说。
  if (!parsed.images.some(i => i.keep && i.placement !== 'body')) for (const [place,{pictures}] of Object.entries(ends)) if (pictures) notes.push({place,text:lostEnd(place,{pictures})});
  return { stops, notes, papers };
}

const near = (a, b, by) => Math.abs(a-b) <= by, middle = t => (t.left+t.right)/2;
// 同一样东西在来样和稿子里各在哪里，都按行量，都和这几条界线比，单位毫米。界线照看过图的几十份定：左右挪动不到两个字宽的看不出毛病。
const LIMIT = { side:12, gap:25, indent:5 };
/** 正文区里的字。和页眉页脚同在一行的，是页眉里的彩色徽标一类，颜色碰巧一样。 */
const mainTexts = (p, edge) => { const others = p.texts.filter(t => t.color === edge); return p.texts.filter(t => t.color !== edge && !others.some(o => o.top <= (t.top+t.bottom)/2 && o.bottom >= (t.top+t.bottom)/2)); };
/** 一页一页归成行，并排的算一行。gap 是上面空多少，线也算东西；页上头一行从版心顶上量起，前一页末尾空着的记在 before 里。 */
function rowsOf(look, edge, start, without = () => false) {
  let last;
  return look.pages.flatMap(p => {
    const rows = [];
    for (const t of mainTexts(p,edge).filter(t => !without({page:p.page,...t})).sort((a,b) => a.top-b.top)) {
      const row = rows.at(-1);
      if (row && t.top < (row.top+row.bottom)/2) { row.texts.push(t); row.left = Math.min(row.left,t.left); row.right = Math.max(row.right,t.right); row.bottom = Math.max(row.bottom,t.bottom); }
      else rows.push({ page:p.page, left:t.left, right:t.right, top:t.top, bottom:t.bottom, foot:p.height-t.bottom, width:p.width, texts:[t] });
    }
    const before = last?.page === p.page-1 ? Math.max(0,last.foot-35) : 0;
    last = rows.at(-1);
    return rows.map((row,i) => ({ ...row, before:i ? 0 : before, gap:row.top-Math.max(rows[i-1]?.bottom ?? start,...p.lines.filter(l => l.bottom < row.top-1).map(l => l.bottom)) }));
  });
}
/** 左边、右边、中间，有一样没动就是对齐方式没变，只是字数不同。两头都写着字的一行，左边不能动，右边不能短一截。 */
const shift = (a, b, how) => { const [l,r,m] = [a.left-b.left,a.right-b.right,middle(a)-middle(b)]; return how === 'ends' ? Math.max(Math.abs(l),r) : Math.min(...[l,r,m].map(Math.abs)); };
const side = row => near(middle(row),row.width/2,6) ? '居中' : middle(row) > row.width/2 ? '靠右' : '靠左';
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
    const rows = [], real = mainTexts(p,EDGE).filter(t => t.color < EDGE && t.bottom-t.top > 1.2 && p.texts.filter(o => o !== t && over(t,o)).length < 2);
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
    if (at.has(b.id)) by.set(name,[...(by.get(name) || []),...at.get(b.id).map(t => ({...t,block:b.id}))]);
  const rows = b => b.disposition === 'KEEP' && /^(?:cc|print_info)$/.test(b.role) || b.disposition === 'FIELD' && b.slots.some(s => inImprint(s.key,s.label)), placed = list => list.flatMap(b => at.get(b.id) || []).sort((a,b) => a.page-b.page || a.top-b.top);
  // 段首空着：一行往里缩、同一段紧接着的下一行顶格，折成几行的正文段落多数是这样才算。主送和正文写在一段里、中间只换了行的也量得到。
  const wrapped = blocks.filter(b => b.disposition === 'FLOW').map(b => at.get(b.id) || []).filter(list => list.length > 1), indented = wrapped.length > 0 &&
    wrapped.filter(list => { const left = Math.min(...list.map(x => x.left)); return list.some((t,i) => list[i+1] && t.left-left > LIMIT.indent && list[i+1].left-left < 2); }).length >= wrapped.length/2;
  // 左右怎么比：版记里隔着一大段空白、写在两头的（比如印发机关和印发日期），两头都要对上。来样自己没有准位置的不比：
  // 写在表格里的跟着格子走；空着或者写着「****」「年　月　日」等人填的；两个单位并排写在一行的；前面敲一串半角空格推过去的，
  // 引擎换了字体，三号字的一个空格就差出一毫米半，八个往上比不准。
  const how = new Map(), after = new Map();
  for (const b of blocks) if (b.disposition === 'FIELD') for (const s of b.slots) {
    const apart = b.slots.length === 1 && /\S(?:\t|[ \u3000]{3,})[ \t\u3000]*(.*\S)/.exec(b.text)?.[1];
    if (b.cell || !/[^\s_*×X○〇年月日()（）]/i.test(b.text.slice(s.start,s.end)) || apart && !rows(b) || /^[ \u00a0]{8,}/.test(b.text)) how.set(s.key,'skip');
    else if (/(?:日|印发?)$/.test(apart || '')) how.set(s.key,'ends');
    // 一行里写几栏、中间拿空格隔开的，前面一栏没填会用全角空格垫出原来那么宽。引擎换了字体，字窄了空格不窄，后面的就不在原处，等前面填了再比。
    const padded = b.slots.filter(o => o.end <= s.start && /^[ \u3000]{2}/.test(b.text.slice(o.end))).map(o => o.key);
    if (padded.length) after.set(s.key,padded);
  }
  const kept = placed(blocks.filter(rows)), foot = placed(blocks.filter(b => b.disposition === 'FIELD' && rows(b)));
  // 每一行是哪一样东西，看线画在谁和谁之间时用。
  const flow = blocks.findIndex(b => b.disposition === 'FLOW' && b.text.trim()), named = blocks.flatMap((b,i) => { const names = b.disposition === 'FIELD' ? b.slots.map(s => s.key) : b.disposition === 'FLOW' ? ['BODY_FLOW'] : b.disposition === 'KEEP' ? [i < flow || flow < 0 ? 'front' : 'tail'] : []; return names.flatMap(name => (at.get(b.id) || []).map(t => ({...t,name}))); });
  return { look, by, foot, atBottom:kept.length > 0 && footGap(look,kept) < 60, how, after, indented, seats:seatsOf(look,named) };
}
/** 横过纸面的每条线，上下紧挨着的是哪一行。一行里并排写着几样的都算。页眉页脚的线不看。 */
function seatsOf(look, named) {
  return look.pages.flatMap(p => p.lines.filter(l => l.right-l.left > 60 && l.top > 22 && l.bottom < p.height-22).map(l => {
    const own = named.filter(t => t.page === p.page), over = own.filter(t => t.bottom <= l.top+1.5), under = own.filter(t => t.top >= l.bottom-1.5), edge = Math.max(...over.map(t => t.bottom)), brim = Math.min(...under.map(t => t.top));
    return { line:l, page:p.page, above:new Set(over.filter(t => edge-t.bottom < 3).map(t => t.name)), below:new Set(under.filter(t => t.top-brim < 3).map(t => t.name)) };
  }));
}
const group = list => list?.length ? { page:list[0].page, left:Math.min(...list.map(t => t.left)), right:Math.max(...list.map(t => t.right)),
  top:Math.min(...list.filter(t => t.page === list[0].page).map(t => t.top)), bottom:Math.max(...list.filter(t => t.page === list[0].page).map(t => t.bottom)) } : null;
/**
 * 看画出来的稿子有没有问题，返回 [{item?,text}]。look 是量到的位置，sample 是来样里的位置。
 * 写完的成品没有来样可比，只看稿子自己：填的看不看得见，有没有空白页和没有字的线。
 */
export function judge({ look, ids, manifest, fields, body, ends:held = {} }, sample) {
  const notes = [], add = (text, item, place) => { if (!notes.some(n => n.text === text)) notes.push({...(item ? {item} : {}),...(place ? {place} : {}),text}); };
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
  // 来样同一处的线也有字压着，比如函的页脚，不算。
  const bare = new Set(), struck = new Set(), through = (p, l) => p.texts.some(t => t.top < l.top && t.bottom > l.bottom && t.left < l.right && t.right > l.left);
  for (const p of look.pages) for (const l of p.lines) {
    if (p.page < title.page || p.page === title.page && l.top < title.bottom || l.top < 22 || l.bottom > p.height-22) continue;
    if (alone(p,l) && !usual(l)) bare.add(p.page);
    if (l.crossed && !sample?.look.pages.some(p => p.lines.some(k => k.crossed || near(k.top,l.top,1) && through(p,k)))) struck.add(p.page);
  }
  if (bare.size) add('第 '+[...bare].join('、')+' 页有一条线，旁边没有字');
  if (struck.size) add('第 '+[...struck].join('、')+' 页有一条线压在字上');
  // 一页上就几行字，前一页明明放得下。floor 是正文写得到的最下面。
  const floor = Math.max(...[[look,edge],...(sample ? [[sample.look,EDGE]] : [])].flatMap(([l,color]) => l.pages.flatMap(p => mainTexts(p,color).map(t => t.bottom))));
  const breaks = (look, color) => look.pages.flatMap((p,i) => {
    const own = p => mainTexts(p,color).sort((a,b) => a.top-b.top), before = look.pages[i-1]?.page === p.page-1 && own(look.pages[i-1]), now = own(p);
    return before?.length && now.length ? [{before,now,page:p.page,room:floor-Math.max(...before.map(t => t.bottom)),tall:Math.max(...now.map(t => t.bottom))-now[0].top}] : [];
  });
  const after = new Set([...imprint,'tail'].map(k => ids.get(k))), named = list => list.map(t => names.get(t.color)).filter(k => source?.has(k));
  for (const {before,now,page,room,tall} of breaks(look,edge)) {
    if (room <= tall+LIMIT.gap) continue;
    if (now.every(t => after.has(t.color))) {
      // 来样的版记也是空着就另起一页的，照来样。
      if (!sample || !breaks(sample.look,EDGE).some(x => x.room > LIMIT.gap && was.some(o => o.page === x.page))) add((now.some(t => imprint.includes(names.get(t.color))) ? '版记单独占了一页' : '有一页只有几行字')+'，前一页还放得下');
      continue;
    }
    // 别的东西，要来样里前后两样写在同一页上才算。封面后面、大标题前面本来就另起一页的不算，来样没量到的也不算。
    // 一项在来样里分成几段的，成品写在头一段那里。
    const last = named(before).at(-1), next = named(now)[0], ended = last && source.get(last).findLast((t,_,all) => last === 'BODY_FLOW' || t.block === all[0].block);
    if (last && next && here.get(next)[0].page === page && ended.page === source.get(next)[0].page) add('有一页只有几行字，前一页还放得下');
  }
  if (!sample) return notes;

  // 以下都和来样比。
  if (kin) {
    const red = (p, end) => p.lines.filter(l => l.red && l.right-l.left > 60 && l.top < end), has = red(first,title.top), had = red(home,kin.top);
    if (has.length !== had.length) add('标题上面的红线'+(has.length < had.length ? '少' : '多')+'了 '+Math.abs(has.length-had.length)+' 条',undefined,'红线');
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
    // 红线是纸上固定的，不算版记的。来样跨了页的，断开处引擎会多画两条，没法比。
    const around = (look, texts) => look.pages.reduce((sum,page) => {
      const own = texts.filter(t => t.page === page.page), top = Math.min(...own.map(t => t.top))-9, bottom = Math.max(...own.map(t => t.bottom))+9;
      return sum+page.lines.filter(l => !l.red && l.top > top && l.top < bottom && l.right-l.left > 60).length;
    },0);
    // 只说少了的。成品的线都照文件里写的来，比量到的来样还多，是引擎没把来样的线画出来。
    const lost = was.every(t => t.page === was[0].page) ? around(sample.look,was)-around(look,foot) : 0;
    if (lost > 0) add('版记的线少了 '+lost+' 条');
    // 来样贴着版心底部的，稿子往上缩一截就看得出来。版心两边一样，直接比离纸边多远。
    if (sample.atBottom && footGap(look,foot)-footGap(sample.look,was) > LIMIT.gap) add('版记停在页面中间，来样的在页底');
  }
  // 线要在原来那两行之间。条数少了的上面已经说过，不再说。挨着正文的多半是清掉的旧表格留下的边框，只有一边有字的多半是页眉页脚的，都不比。稿子里两行分在两页的，线跟着哪一行都对。
  const seated = seatsOf(look,[...here].flatMap(([name,texts]) => texts.map(t => ({...t,name})))), meet = (a, b) => [...a].some(x => b.has(x)), both = (a, b) => look.pages.some(p => [a,b].every(set => [...set].some(k => here.get(k)?.some(t => t.page === p.page)))), spoken = set => { const [name] = [...set].filter(x => here.has(x)); return name && (labels.get(name) || (name === 'front' ? '红头' : name === 'tail' ? '后面留下的字' : '')); };
  for (const {line,above,below} of sample.seats || []) {
    const [up,down] = above.has('BODY_FLOW') || below.has('BODY_FLOW') ? [] : [spoken(above),spoken(below)];
    if (up && down && both(above,below) && !notes.some(n => (line.red ? /红线少了/ : /版记的线少了/).test(n.text)) && !seated.some(x => meet(above,x.above) && meet(below,x.below))) add('来样在'+(up === down ? '「'+up+'」中间' : '「'+up+'」和「'+down+'」之间')+'有一条'+(line.red ? '红' : '')+'线，稿子里没有画在那里');
  }
  // 每样东西在哪里：左右各离多远、上面空多少，来样和稿子用同一把尺子量。
  const start = Math.min(...[[look,edge],[sample.look,EDGE]].flatMap(([l,color]) => l.pages.flatMap(p => mainTexts(p,color).map(t => t.top)))), rows = rowsOf(look,edge,start), old = rowsOf(sample.look,EDGE,start);
  const known = new Map(), told = new Set(), rowsIn = (list, texts = []) => [...new Set(texts.map(t => list.find(row => row.page === t.page && t.top >= row.top && t.bottom <= row.bottom)).filter(Boolean))], edgeLeft = Math.min(...rows.map(r => r.left)), reach = Math.max(...rows.map(r => r.right))-edgeLeft;
  for (const {key,label} of manifest.fields) {
    // 来样分成几段写的，和其中一段对得上就行。标题的几段是一句话接着写的，看最后一段。
    const how = sample.how.get(key), was = source.get(key) || [], parts = [...new Set(was.map(t => t.block))].map(id => rowsIn(old,was.filter(t => t.block === id))).filter(a => a.length), b = rowsIn(rows,here.get(key)), end = b.at(-1);
    if (!parts.length || !b.length) continue;
    known.set(key,{a:rowsIn(old,was),b});
    // 写满一整行的看不出对齐，留给另一份稿子。标题写在正中间、主送顶格写、落款正对着下面的日期总是对的，日期自己另外比。来样中间夹着横放的纸，左右没法比。并排的几样只说一次。
    const last = parts.at(-1).at(-1), dated = /^signer/.test(key) && rowsIn(rows,here.get('date'))[0], proper = key === 'title' ? side(end) === '居中' : key === 'addressee' ? near(b[0].left,edgeLeft,3) : dated && near(middle(end),middle(dated),3);
    if (how === 'skip' || sample.after?.get(key)?.some(k => !fields[k]?.trim()) || told.has(end) || !near(last.width,end.width,5) || !how && end.right-end.left > reach*0.92 || proper) continue;
    // 折成几行的，头一行和头一行比，末一行和末一行比，对上一样就行。
    if (Math.min(...(key === 'title' ? parts.slice(-1) : parts).flatMap(a => [shift(a[0],b[0],how),shift(a.at(-1),end,how)])) > LIMIT.side) add('「'+label+'」不在来样的位置，来样是'+(how ? '写在两头' : side(last))+'的',itemOf(key));
    told.add(end);
  }
  // 没填的几样在来样里占着的地方，空出来是应该的。
  const blank = Object.entries(fields).filter(([,value]) => !value.trim()).flatMap(([key]) => source.get(key) || []), most = Math.max(0,...[...old,...rowsOf(sample.look,EDGE,start,t => blank.some(o => o.page === t.page && o.top === t.top && o.color === t.color))].filter(r => r.foot > 60).map(r => r.gap+r.before)), titled = known.get('title');
  for (const row of rows) {
    if (row.foot < 60 || row.texts.some(t => imprint.includes(names.get(t.color)))) continue;
    if (titled?.b.includes(row)) {
      // 上面清掉几行字、标题还在老地方的，不算空。
      const at = titled.b.indexOf(row), was = titled.a[0];
      if (at ? row.gap > LIMIT.gap && row.gap > Math.max(0,...titled.a.slice(1).map(r => r.gap)) : Math.min(row.gap-was.gap,row.top-was.top) > LIMIT.gap) add(at ? '标题排成几行时，行与行隔得太开' : '标题上面空出一大块','title');
    } else if (row.gap-most > LIMIT.gap) add('有一页中间空出一大块');
  }
  const text = here.get('BODY_FLOW') || [], left = Math.min(...text.map(t => t.left));
  // 和看来样同一种量法：一行往里缩、紧接着的下一行顶格，才是段首空着。不拿最靠左的一行当准，有一行标题偏左就全看错。
  if (sample.indented && text.length > 2 && text.filter((t,i) => text[i+1] && t.left-text[i+1].left > LIMIT.indent).length < text.length*0.1) add(left-edgeLeft > LIMIT.indent ? '正文整段都往里缩了，来样只有每段开头空两格' : '正文每段开头没有空两格，来样是空的','body');
  // 页眉页脚：该不该有字，头一页和来样头一页比，后面的和后面的比；页脚在哪里，来样有一页对得上就行，来样常从中间重新编号，单双页会错开。来样双页上没有页脚的，双页该写在哪边不知道。
  const ends = {'页眉':(p, color) => p.texts.filter(t => t.color === color && t.bottom < p.height*0.16), '页脚':(p, color) => p.texts.filter(t => t.color === color && t.top > p.height*0.84).map(t => ({...t,up:p.height-t.bottom}))};
  for (const p of look.pages) {
    const mates = sample.look.pages.filter(q => near(q.width,p.width,5)), like = mates.filter(q => (q.page === 1) === (p.page === 1)), old = mates.flatMap(q => ends.页脚(q,EDGE));
    for (const [name,texts] of Object.entries(ends)) if (!texts(p,edge).length && like.length && like.every(q => texts(q,EDGE).length)) add(lostEnd(name,held[name]),undefined,name);
    if (mates.some(q => q.page%2 === p.page%2 && ends.页脚(q,EDGE).length) && ends.页脚(p,edge).some(t => !old.some(o => shift(o,t) < LIMIT.side && near(o.up,t.up,LIMIT.side)))) add('页脚的字不在来样的位置');
  }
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
