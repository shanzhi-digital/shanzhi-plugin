import { child, all, parseXml, walk, textOf } from './xml.js';
import { readZip } from './zip.js';
import { humanOnly, sha256 } from './common.js';
import { MAIN, bind, bindPair, continued, copiesOf, datePattern, dateShape, fieldBlock, fingerprints, flowSpacer, headPattern, inPlace, normal, optionalHeadKey, placeholder, slot } from './blocks.js';
import { createFormatter, describeLines } from './format.js';
import { checkStructure } from './checks.js';
import { dateIndex, outline, printRows } from './outline.js';
import { blankColumns, besideSign, cardSide, columnGroups, columnName, groupAbove, columnWords, columnsIn, extraNames, namesOf, copyName, dayLabel, emptySpot, guessed, namesByLayout, namesByLook, onlyLabels, parties, roleWords, pastePlace, sealed, signSpots, signLine, signMark, titlesOnly } from './columns.js';
import { personIn, startsWithSurname } from './person.js';
import { judge, unsure } from './kept.js';
import { numberLevels } from './levels.js';
import { brief, briefly, copied, fullText, unseen, whole as full, written as shown } from './sight.js';

export { guessed, onlyLabels };
/** 识别时看一格、一行是不是只有栏目名，可以原样留下。 */
export const titleRow = text => titlesOnly(text) && !judge(text,true).problem;

const val = n => n?.attrs?.['w:val'];
function heading(text, props, inherited, level) {
  if (/^[一二三四五六七八九十百]+、/.test(text)) return 'h1';
  if (/^[（(][一二三四五六七八九十百]+[）)]/.test(text)) return 'h2';
  if (/^\d+[.．、]/.test(text)) return 'h3';
  level = val(child(props,'w:outlineLvl')) ?? val(child(inherited,'w:outlineLvl')) ?? level;
  if (/^[012]$/.test(level)) return 'h' + (Number(level) + 1);
  const style = /(?:heading|标题)\s*([123])/i.exec(val(child(props,'w:pStyle')));
  return style ? 'h' + style[1] : 'body';
}
// 记下段落是哪一级标题、编号是手写还是自动。
function describeHeading(b, styles) {
  const props = child(b.node, 'w:pPr');
  const style = styles.get(val(child(props, 'w:pStyle')));
  const inherited = child(style,'w:pPr');
  const num = child(props,'w:numPr'), base = child(inherited,'w:numPr');
  // 段落的 0 显式取消样式编号，残留的 ilvl 也不表示标题。
  const id = val(child(num,'w:numId')) ?? val(child(base,'w:numId'));
  const auto = /^0*[1-9]\d*$/.test(id);
  const level = auto ? val(child(num,'w:ilvl')) ?? val(child(base,'w:ilvl')) : null;
  b.numbering = auto ? 'auto' : 'manual';
  if (!b.cell) b.role = heading(b.text.trim(), props, inherited, level);
}
// 域的边界用来样里不可能有的字符记，来样自己写的竖线不会混进来。
const edge = '\u0001';
/** 页码那一段里，域的显示结果和域以外的文字分开收集。 */
function pageParts(b) {
  // sanitize 已限定域类型。只忽略完整页码域的结果，独立文本框另行判定。
  let found = false, depth = 0, outside = '', cached = '';
  walk(b.node,n => {
    if (n !== b.node && n.name === 'w:p') return false;
    if (n.name === 'w:fldSimple') { found = true; cached += edge+textOf(n); return false; }
    if (n.name === 'w:instrText') found = true;
    if (n.name === 'w:fldChar') {
      const type = n.attrs['w:fldCharType'];
      if (type === 'begin') { depth++; cached += edge; outside += edge; }
      if (type === 'end' && depth) depth--;
    }
    if (n.name === 'w:t') { if (depth) cached += textOf(n); else outside += textOf(n); }
  });
  return {found,depth,outside,cached};
}
// 页码到不了五位数。电话、编号写在页码旁边或者存在页码的显示结果里时，不能跟着留下。
const longNumber = text => /\d{5}/.test(text.replace(/[^\d\u0001]/g,''));
export function pageNumber(b) {
  if (b.slots.length) return false;
  const {found,depth,outside,cached} = pageParts(b);
  // 页码域里存着上次的显示结果，混入其他文字时交给用户核对。
  if (longNumber(cached) || longNumber(outside) || found && !/^[\dIVXLCivxlc—\-–－|｜\s\u0001]*$/.test(cached)) return false;
  // 「第1页，共10页」中间有逗号、顿号的也是。写死的数字不放宽：编译时换不成会变的，每一页都会印着同一个数。
  if (found) return !depth && /^[—\-–－|｜\s第页共/\d·.，,、\u0001]*$/.test(outside);
  // 太长的一段识别只看两头，中间夹着的姓名看不见，这里看全文。
  const text = fullText(b);
  return /^[—\-–－\s]*\d+[—\-–－\s]*$/.test(text) || /^第?\d+页(?:共\d+页)?$/.test(text.replace(/\s+/g,''));
}
/** 说是页码、整段原样留下的，全文里只能有页码用得到的字。识别认得更严，编译照这个再核一遍。 */
export const pageOnly = b => pageNumber(b) || !longNumber(fullText(b)) && /^[—\-–－|｜\s第页共/\d·.，,、]*$/.test(fullText(b));
const live = b => ['w:fldSimple','w:instrText'].some(name => all(b.node,name).length);
/** 页眉页脚里每一段的前后是谁、这一处有几段会变的页码。先算好，几千段也只看一遍。 */
function edgePlaces(blocks) {
  const parts = new Map(), places = new Map();
  for (const b of blocks) if (b.part !== MAIN && b.text.trim()) {
    const part = parts.get(b.part) || parts.set(b.part,{counted:0}).get(b.part), before = part.last;
    if (live(b) && pageNumber(b)) part.counted++;
    places.set(b,{part,before});
    if (before) places.get(before).after = b;
    part.last = b;
  }
  return places;
}
/** 写死的数字能不能当页码。挨着「值班电话：」「编号」的不是。同一处已经有会变的页码时，要写成「— 3 —」「第3页」才算。 */
function lonePage(b, {part,before,after}) {
  return (/[—\-–－第页]/.test(b.text) || live(b) || !part.counted) && ![before,after].some(x => x && /(?:[:：]|电话|手机|传真|热线|邮编|编号|编码|代码|号码|账号|文号|序号)$/.test(normal(x.text)));
}
function inferType(title, lines, redHead) {
  const type = text => /(请示|报告|批复|通知|函|纪要)$/.exec(text.replace(/\s/g,''))?.[1];
  const fromTitle = type(title);
  if (fromTitle) return fromTitle;
  for (const b of lines.slice().reverse()) {
    const t = b.text.replace(/\s/g,'');
    if (/^(?:妥否|以上请示).*请批(?:示|复)/.test(t)) return '请示';
    const closing = /^(?:特此|专此|此)(请示|报告|批复|通知|函)[。！]?$/.exec(t);
    if (closing) return closing[1];
  }
  return type(redHead) || (redHead ? '红头文件' : '公文');
}
// 中文数字写的日期、期次，还有「关于」「诉」，写的都是这一份的内容，不能当作每份都有的固定文字。
const ownWords = /[\d〇○零一二三四五六七八九十](?:年|月|日|期|次|届|号)|关于|诉/;
// 红头会作为固定文字留在母版里，只有版式和文字都像机关名称时才自动保留，其余交给用户。
// opening 表示还在版头位置，short 表示字号不大的机关名称也算。
// 页眉里的大红字也可能是这一次活动的名称，写着单位、文件种类的才是红头。
const headerMast = /(?:局|厅|委|府|院|校|会|大学|办公室|公司|中心|党).*(?:文件|材料|纪要|简报|专报|通报|信息)$/;
// 等着换成单位名称的字：「XX单位」「发文机关二」「【此处填写发文机关名称】」。留着不动会印进每一份成品。
const unitBlank = /[X×_]{2,}|[○〇]{2,}|某某|发文(?:机关|单位)|(?:机关|单位)(?:名称|[一二三四五六七八九])|此处|【/;
/** 从字面上看不会是红头的：带数字的多半是日期或期号，两三个字又以姓氏开头的可能是人名。 */
function notMasthead(t) {
  const name = t.replace(/\s/g,''), person = name.length <= 3 && startsWithSurname(name) && !/[报要刊讯告函令电件]$/.test(name);
  return person || /[\d，,。；;！？!?:：]|^(?:请|各|根据|关于|为|经)|盖章|公章|签字|签名|签章/.test(t) || ownWords.test(name);
}
function bindMasthead(b, {align,red,size}, opening, short = opening) {
  const t = b.box ? b.text.replace(/\s/g,'') : b.text.trim();
  // 打印稿里红头常是黑字，写着「某某文件」的照样算。
  if (notMasthead(t) || b.box && !(red && (size >= 18 || align === 'center' || align === 'distribute'))) return false;
  const masthead = opening && t.length <= 40 && red && size >= 28 && (align === 'center' || align === 'distribute');
  // 「某某工程招标文件」是标题，不是机关文件的红头。
  const titleLine = align === 'center' && size >= 20 && !red && !/(?<!招标|投标|采购|磋商|谈判|询价|比选|竞价|申报|征集|征询|征求|合同)文件$/.test(t);
  const small = short && t.length <= (b.box ? 30 : 40) && !titleLine &&
    (/文件$/.test(t) || (red && /(?:政府|办公室|委员会|学院|大学|公司|中心|厅|局|院|办|署|部)$/.test(t)));
  if (!masthead && !small) return false;
  if (placeholder.test(t) || unitBlank.test(t) || (b.box && /[X×_]/.test(t))) bind(b,'red_head');
  else Object.assign(b,{disposition:'KEEP',role:'red_head'});
  return true;
}
// 页眉页脚里的机关名称、「某某人民政府规章」「某某发布」和文书名称，每一份都一样。带日期、期号和「关于」的是这一份的内容。
// 「某某报告会」「首届运动会」是一次活动的名称，不是机关。
const eventName = /(?:报告|运动|座谈|研讨|交流|发布|推进|动员|表彰|推介|洽谈|博览|培训)会$|首届/;
const edgeText = /^(?!关于|各|请)[^\d,。;:]{2,30}(?:[局厅部委办会院校处科室所站]|中心|公司|政府|机关|大学|集团|支部)(?:规章|(?:行政)?规范性文件|文件|公报|发布)?$|^[\u4e00-\u9fa5]{2,10}(?:通知书|决定书|告知书|意见书|委托书|建议书|文书|稿纸)$/;
// 「某某市行政规范性文件」写的是地名，不是机关，说的也是这一类文件，每一份都一样。
const edgePlace = /^[\u4e00-\u9fa5]{2,12}(?:省|自治区|市|州|盟|地区|区|县|旗)(?:行政规范性文件|规范性文件|规章)$/;
// 原文隔着空白写了几样东西的也不能整行留下。
const sameEachTime = text => { const parts = text.trim().split(/\s+/); return !ownWords.test(normal(text)) && (parts.length === 1 || parts.every(x => x.length === 1)); };
// 简报、纪要的刊头，下面跟着期号。
const mastTitle = /^[^\d,。;:]{2,30}(?:纪要|简报|快报|专报|通讯|动态|信息|参考|(?:[局厅委府院校会部处]|办公室|中心|公司)\((?:函|通知|批复)\))$/;
const formTitle = /(?:发文稿纸|发文审批单|审批单|签发单|请示报告卡片|审批表|登记表|处理单|呈批表|会签单)$/;
// 「某某局用印审批表」是单位自己的表，和红头一样每份相同。「某某项目用地登记表」可能写着这一次的事情，留下时要请用户核对。
// 开头像人名的不自动留，后面跟着机构名称的不算人名。
const formUse = new RegExp('^(?:[^\\d]{2,24}(?:[局厅部委会院校处科室所站]|中心|公司|政府|机关|大学|集团))?(?:发文|收文|公文|文件|用印|用章|印章|盖章|请假|休假|出差|外出|因公|因私|公务|接待|车辆|用车|会议|会签|经费|费用|报销|采购|合同|报名|资格|信息|人员|来访|来电|值班|档案|物资|设备|固定资产|申请|审核|备案|登记|保密|信访|党委|党组|党支部|校长|院长|办公会|议题|国内|对外|职工|学生|教师|干部|领导|委员|推荐|变更|重要|事项|工作|项目|及|和|与|、|基本)*$');
// 「某某某科室请假审批表」的前面可能是人名，不能和「某某大学」一样不声不响留下。
const nearDept = /^.{2,4}(?:科室|处室|院系|学院|学校|部门?|办公室|中心|支部|党支部|党委|委员会|公司)/;
// 「某某某赴某某大学出差审批表」写的是一个人的事，后面的机构名称不是他的单位。
const going = /^[\u4e00-\u9fa5]{2,4}(?:赴|到|去|往|参加|参与|出席|列席|前往|调入|调离|调往|调任|调至|借调|入职|离职|报考)/;
export const dateIn = /[\d〇○零一二三四五六七八九]{2,4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}[日号]/;
function bindForm(b, t) {
  const use = t.replace(formTitle,''), own = formUse.test(use) && !(startsWithSurname(use) && nearDept.test(use));
  // 编了号的是正文里的小标题。
  if (/^(?:\d+[.、．]|[一二三四五六七八九十]+、|[（(])|关于/.test(use) || startsWithSurname(use) && going.test(use) || !own && startsWithSurname(use) && !/[局厅委院校]|大学|中心|公司|政府|机关|集团/.test(use)) return;
  // 自动留下的，保存时一定留得了。写着日期、号码、一句话的由用户定。
  if (t.length > 40 || /[:：。；;！!？?]/.test(t) || fingerprints(t).length || dateIn.test(normal(t)) || personIn(t) || judge(t,true).problem) return;
  Object.assign(b,{disposition:'KEEP',role:own ? 'red_head' : 'form_name'});
}
// 「某某会议纪要」这样的红字大标题，要看下面有没有别的标题才知道是刊头还是标题，留给整篇识别。
const headline = /(?:纪要|公报|报告|公告|通告|通报|决定|命令|[府部局会院署]令)$/;
const copyLine = new RegExp('^\\s*'+copyName.replace('][',']\\s*[')+'\\s*[:：]');
/** 「抄送：」整行填。「抄报：」「分送：」和写在括号里的，栏目名留下，只换冒号之后的机关名称，和抄送分开填写。 */
function bindCopy(b) {
  const [,inside,name] = /^\s*([（(]?)\s*(\S\s*\S?)\s*[:：]/.exec(b.text), own = name.replace(/\s/g,''), start = b.text.search(/[:：]/)+1;
  const value = b.text.slice(start).replace(inside ? /(?<!\s)\s*[）)]\s*$/ : /(?<![。.\s])[。.\s]+$/,'');
  if (!inside && /^抄?送$/.test(own)) bind(b,'cc',false);
  else bind(b,{抄送:'cc',报:'抄报',发:'发送'}[own] || own,false,[start+value.length-value.trimStart().length,start+value.length]);
  b.role = 'cc';
}
/** 这一行和 host 那一行写的是同一项，只填 host，这一行跟着去掉。并到哪一段要记清：那一段后来不填了，这一行得退回来让用户看见，见 strayed。 */
const joinTo = (b, host, role = b.role) => Object.assign(b,{disposition:'REMOVE',gone:'joined',into:host?.id,role,slots:[]});
/** 整篇看过版式才认得出的印发机关和日期。它上面的「分送：」「发：」也是版记的一行。表格里和日期分在几格写的机关名称，跟着日期那一格一起填。 */
function bindPrint(blocks, lines, byId, picked) {
  const free = b => b && !picked.has(b.id) && !b.slots.length && !b.readOnly && b.role !== 'label' && b.disposition !== 'FLOW';
  // 画在文本框里的版记也是表格，一样认。
  const at = new Map(lines.map(l => [l.id,l])), all = blocks.flatMap(b => at.get(b.id) || (b.part === MAIN && b.box && b.table && !b.twin && b.text.trim() ? {id:b.id,text:b.text,size:0,gap:0,cell:true,box:true,table:b.table,row:b.row} : []));
  for (const i of printRows(all)) {
    const b = byId.get(all[i].id);
    if (!free(b)) continue;
    bind(b,'print_info',false);
    all[i].print = true;
    if (all[i].cell) {
      for (const x of all) if (x !== all[i] && x.cell && x.row === all[i].row && free(byId.get(x.id)) && !copyLine.test(x.text)) joinTo(byId.get(x.id),b,'banji');
      continue;
    }
    // 分送的单位多时折成几行，字和印发那一行一样大。
    for (let own = lines.indexOf(all[i]), k = own-1; k > own-6 && lines[k] && !lines[k].cell && lines[k].size === lines[own].size && free(byId.get(lines[k].id)); k--) if (copyLine.test(lines[k].text)) bindCopy(byId.get(lines[k].id));
  }
}
/**
 * 版记里的「共印30份」：只换份数，「共印」和「份」留下。单独一行的，上面或下面要挨着版记；写在印发、校对那一行最后的，从那一栏里分出来。
 * 写在别处的看不出是不是版记，留给用户决定。
 */
function bindCopies(blocks, skip) {
  for (const box of [false,true]) {
    const list = blocks.filter(b => b.part === MAIN && !!b.box === box && b.text.trim()), alone = b => { const own = copiesOf(b.text); return !!own && !b.text.slice(0,own.from).trim(); };
    const beside = (i, step) => { let k = i+step; while (list[k] && alone(list[k])) k += step; return !!list[k] && imprint(list[k]); };
    for (const [i,b] of list.entries()) {
      const own = copiesOf(b.text);
      if (!own || b.readOnly || skip(b) || !imprint(b) && !beside(i,-1) && !beside(i,1)) continue;
      if (alone(b)) { if (!b.slots.length && (b.disposition === 'REVIEW' || b.role === 'banji')) bind(b,'copies',false,[own.start,own.end]); }
      else if (b.disposition === 'FIELD' && !b.slots.some(s => s.key === 'copies' || s.start >= own.from)) {
        const end = b.text.slice(0,own.from).trimEnd().length;
        b.slots = [...b.slots.map(s => ({...s,end:Math.max(s.start,Math.min(s.end,end))})),{...slot('copies',own.start,own.end,b.cell ? 'cell' : 'single'),required:false}];
      }
    }
  }
}
// 有固定写法、一看便知的段落。其余交给整篇识别。
function bindKnown(blocks, styles, formatter) {
  const places = edgePlaces(blocks);
  let copied = null, opening = true, position = 0, told = false;
  // 简报、纪要最后几行写着「报：」「发：」，和抄送一样属于版记。
  const last = new Set(blocks.filter(b => b.part === MAIN && !b.box && b.text.trim()).slice(-4));
  for (const b of blocks) {
    const t = b.text.trim();
    if (b.part !== MAIN) {
      if (b.readOnly || b.role === 'label') continue;
      const optional = b.disposition === 'REVIEW' && b.part.startsWith('word/header') && optionalHeadKey(t);
      if (optional) bind(b,optional,false);
      else if (!b.slots.length && pageNumber(b) && (!/\d/.test(pageParts(b).outside) || lonePage(b,places.get(b)))) Object.assign(b,{disposition:'KEEP',role:'page'});
      // 红头也有画在页眉里的大红字，和写在正文上面的按同样的条件认。
      else if (b.disposition === 'REVIEW' && !b.slots.length && b.part.startsWith('word/header') && headerMast.test(normal(t)) && bindMasthead(b,formatter.paragraph(b.node),true,false)) b.headed = true;
      else if (b.disposition === 'REVIEW' && !b.slots.length && edgePlace.test(normal(b.text)) && sameEachTime(b.text)) Object.assign(b,{disposition:'KEEP',role:'red_head'});
      else if (b.disposition === 'REVIEW' && !b.slots.length && edgeText.test(normal(b.text)) && !eventName.test(normal(b.text)) && normal(b.text).length > 3 && sameEachTime(b.text) && !(/[书件纸]$/.test(normal(b.text)) && startsWithSurname(normal(b.text)) && !/(?:局|厅|委|府|院|会)/.test(b.text))) Object.assign(b,{disposition:'KEEP',role:'red_head'});
      continue;
    }
    // 版头在最前面，遇到长段文字、普通标题或过了开头几行就不再认红头。
    if (t && !b.box && (++position > 12 || t.length > 60 || /^(?:关于|各)/.test(t))) opening = false;
    if (!t || b.readOnly || b.role === 'label') continue;
    describeHeading(b,styles);
    if (b.box || b.slots.length || b.disposition === 'FLOW') continue;
    // 版记画成表格的，「分送：」那一格和写在外面的一样填。
    if (b.role === 'banji' && copyLine.test(t)) { bindCopy(b); copied = b; continue; }
    const issuer = /^\s*签发人[:：]\s*(\S.*?)\s*$/d.exec(b.text), open = b.disposition === 'REVIEW';
    if (issuer && open) bindSigners(b) || bind(b,'issuer_person',true,issuer.indices[1]);
    else if (/^[（(]\s*联系人[:：]/.test(t)) bind(b,'note',false);
    else if (/^[（(]?此页无正文[）)]?[。]?$/.test(t)) Object.assign(b,{disposition:'REMOVE',gone:'filler'});
    else if (/^(?:抄\s*送|抄\s*报|送)\s*[:：]/.test(t) || /^[（(](?:抄\s*送|抄\s*报)\s*[:：].*[）)]$/.test(t)) {
      bindCopy(b);
      copied = b;
      continue;
    } else if (last.has(b) && open && /^[报发]\s*[:：]\s*\S/.test(t)) {
      bindCopy(b);
      continue;
    } else if (copied && /^[X×_、，,。\s]+$/.test(t)) {
      joinTo(b,copied);
      continue;
    // 印发机关和日期那一行看整篇版式，由 bindPrint 认。
    } else if (open && !b.cell && !optionalHeadKey(t) && !headPattern.test(t) && !headline.test(t.replace(/\s/g,'')) && bindMasthead(b,formatter.paragraph(b.node),opening,false)) continue;
    else if (open && !told && /^(?:center|distribute)$/.test(formatter.paragraph(b.node).align) && formTitle.test(t.replace(/\s/g,'')) && !/[X×_]/.test(t)) bindForm(b,t.replace(/\s/g,''));
    // 写过一段正文以后再出现的表名，是随文附上的那张表，和正文一起认。
    if (!b.cell && t.length >= 25 && /[。；;：:！!？?]$/.test(t)) told = true;
    copied = null;
  }
}
/** 标题之前的文本框和表格里也可能有红头、文号和密级。只看开头 12 段，标题之后的不算版头。 */
function bindHead(blocks, formatter) {
  let position = 0;
  // 发文字号也有写在文本框里的。正文里已经另有文号的不算；标题、正文以后的文本框是附件里别的文件，到那里就停了。
  const numbered = blocks.some(b => b.part === MAIN && b.slots.some(s => s.key === 'doc_no'));
  for (const b of blocks) {
    if (b.part !== MAIN || b.twin || !b.text.trim()) continue;
    if (++position > 12 || b.disposition === 'FLOW' || b.slots.some(s => s.key === 'title')) return;
    if (b.disposition !== 'REVIEW' || b.readOnly || !b.cell && !b.box) continue;
    const optional = !b.box && optionalHeadKey(b.text.trim()), number = !(b.box && numbered) && headPattern.exec(b.text);
    if (optional) bind(b,optional,false);
    else if (number?.[2]) bindPair(b,'doc_no','issuer_person',number.indices.slice(1),true);
    else if (number) bind(b,'doc_no');
    // 几家联合发文的，单位名称排在左边一格，「文件」两个字单独占右边一格。
    else bindMasthead(b,formatter.paragraph(b.node),true,b.box || normal(b.text) === '文件');
  }
}
/** 红头常写成几行，字有大有小。上下挨着红头、同样是红字、对齐也一样的一行，也是红头，漏了成品就少一行。 */
function joinMasthead(blocks, formatter) {
  const title = blocks.findIndex(b => b.slots.some(s => s.key === 'title')), head = blocks.slice(0,title < 0 ? undefined : title).filter(b => b.part === MAIN && !b.cell && b.text.trim()).slice(0,title < 0 ? 12 : 60);
  const look = new Map(head.map(b => [b,formatter.paragraph(b.node)]));
  const beside = (b, near) => {
    if (!near || near.role !== 'red_head' || b.disposition !== 'REVIEW' || b.slots.length) return;
    const x = look.get(b), y = look.get(near);
    if (!x.red || !y.red || x.align !== y.align || x.size < 18 || x.align !== 'center' && x.align !== 'distribute' && x.size !== y.size || b.text.trim().length > 40 || notMasthead(b.text.trim())) return;
    if (unitBlank.test(b.text)) bind(b,'red_head'); else Object.assign(b,{disposition:'KEEP',role:'red_head'});
  };
  // 几家单位中间常插着一个写「文件」的文本框，框里框外各看各的上下行。联合发文的有十几家，不限行数，挨不上就停。
  for (const list of [head.filter(b => !b.box),head.filter(b => b.box)]) {
    list.forEach((b,i) => beside(b,list[i-1]));
    list.reverse().forEach((b,i) => beside(b,list[i-1]));
  }
  // 几家联合发文的，各家的名称各填各的，用不着的一家可以空着。
  const names = [];
  for (const b of head) if (b.role === 'red_head' && b.disposition === 'FIELD' && !b.given && b.slots[0].key === 'red_head') {
    const name = normal(b.text), at = names.includes(name) ? names.indexOf(name) : names.push(name)-1;
    if (at) bindOptional(b,'发文机关标志'+(at+1),'red_head');
  }
}
// 已经定下来的段落告诉识别核心，不再重新判断。
const known = { title:'title', doc_no:'doc_no', issuer_person:'issuer_person', addressee:'addressee', signer:'signer', date:'date',
  note:'note', cc:'imprint', print_info:'imprint', copies:'imprint', red_head:'red_head', copy_no:'pre', secret_level:'pre', urgency:'pre' };
function settledRole(b) {
  if (b.disposition === 'FLOW') return 'body';
  if (continued(b)) return continued(b);
  if (b.disposition === 'FIELD') return known[['cc','note'].includes(b.role) ? b.role : b.slots[0].key] || 'unknown';
  if (b.disposition === 'REVIEW') return null;
  return ['red_head','form_name'].includes(b.role) ? 'red_head' : b.role === 'banji' ? 'imprint' : 'unknown';
}
const lead = b => /^\s*/.exec(b.text)[0].length;
/** 落款和日期：靠右、用空格推到右边或本来就是占位符的，允许用户留空。 */
function bindClosing(b, line, role) {
  const optional = line.align === 'right' || lead(b) >= 6 || /[X×_*○]/.test(b.text) || !/\d/.test(b.text) && role === 'date';
  // 前后用来对齐的空格留在原处。整行都空着的，整段空白用来填写。
  bind(b,role,!optional,b.text.trim() ? [b.text.length-b.text.trimStart().length,b.text.trimEnd().length] : undefined);
}
// 附注里的几栏换成 note_ 开头，一栏都没填时整行跟着附注一起去掉。来样里就空着等人填的，没填也留着。
const noteKey = (key, text, list) => toFill(text,list) ? key : key.replace(/^field_/,'note_');
// 「日期」「主送」在这里只是一个栏目，不是全文的那一项。
function columnSlot(label, start = 0, end = 0) {
  const own = slot(label,start,end), person = own.key === 'issuer_person';
  return {...own,label,key:person || own.key.startsWith('field_') ? own.key : 'field_'+sha256('栏目'+label).slice(0,12),required:person,policy:'user_only',column:true};
}
/** 签发人、会签人开头，和别的栏目写在一段里的：先按全文拆开，再认各栏是谁。空着的也留在自己的栏目名后面，不会填到下一栏去。是这样的一段才归类，返回是不是。 */
function bindSigners(b) {
  const list = /^\s*[会签]/.test(b.text) && columnsIn(b.text,b.names), family = label => /^签发人?$/.test(label) ? 'issuer' : /^会签人?$/.test(label) ? 'cosigner' : undefined;
  if (!list || list.length < 2 || !family(list[0].label) || !list.every(x => x.label && !x.stamp)) return false;
  Object.assign(b,{disposition:'FIELD',role:'issuer_person',slots:inPlace(list.map(x => {
    const kind = family(x.label);
    return kind ? {...slot(families[kind].label,x.start,x.end),family:kind,required:kind === 'issuer' && x.end > x.start,policy:'user_only',policyLocked:true} : columnSlot(x.label,x.start,x.end);
  }))});
  return true;
}
// 一行有几栏的，哪一栏是文号、哪一栏是日期。
const itemColumn = { doc_no:/(?:编号|文号|字号)$/, date:/(?:日期|时间)$/ }, empty = x => x.start === x.end;
// 主送写着「（举报人姓名）：」的，整行就是要填的那一项。
const wholeItem = (key, list) => /^(?:title|addressee)$/.test(key) && (empty(list[0]) || !list[0].label);
/**
 * 一行归到哪一类，只决定里面的内容怎么处理；栏目名在这里统一留下，字段只占内容那一截，一行有几栏的分开填。
 * 自动认的和用户指的都走这一步。open 表示这一行空着等人手写，只在第一栏留一个可以不填的位置，原来的空白和横线不动。
 */
function leaveNames(b, open = false) {
  // 抄送、印发整行填写，抬头由写作那一步补上。
  if (['cc','print_info','copies'].includes(b.role) || !b.slots.length) return;
  const taken = new Set();
  b.slots = inPlace(b.slots.flatMap(s => {
    const list = columnsIn(b.text.slice(s.start,s.end),b.names);
    if (!list || wholeItem(s.key,list)) return [s];
    const sign = s.key === 'signer' || s.label === beforeDay, first = list.find(x => !x.label) || list[0];
    // 签名栏旁边的联系电话、日期各是各的；标题、文号、日期只占其中一栏；附注和零散的行，每一栏都另起名称。
    const host = sign ? list.filter(x => !besideSign.test(x.label)) : /^(?:title|doc_no|addressee|date|issuer_person)$/.test(s.key) ? [list.find(x => itemColumn[s.key]?.test(x.label)) || first] : [];
    const made = list.map((x,i) => {
      const {start,end} = open ? {start:x.start,end:x.start} : sign && empty(x) && x.fill || x, at = {start:s.start+start,end:s.start+end}, mine = host.length ? host.includes(x) : sign && !i;
      if (mine) return {...s,...at,required:s.required && !empty(x)};
      const own = columnSlot(x.label || (list[i+1]?.label || '盖章')+'前的内容',at.start,at.end);
      return b.role === 'note' ? {...own,key:noteKey(own.key,b.text.slice(s.start,s.end),list)} : own;
      // 印好的「公章」是盖章的地方，没有东西可填。
    }).filter((_,i) => !list[i].stamp || !empty(list[i]) || list.every(x => x.stamp));
    // 日期前面空着的签名栏留给人手写，只填日期。
    if (s.label === beforeDay) return made.filter(x => !empty(x));
    if (!open && made.length === 1 && (made[0].column || s.family === 'day' || s.key === 'date') && empty(made[0])) {
      const [x] = made, rest = b.text.slice(x.end);
      // 冒号后什么都没有，就是固定的栏目名；还有空白的，整段空白都用来填写。
      // 内容写在下面几行的（folds），这一行要留出填的地方。
      if (x.column && !b.folds && (!rest || !/[:：]$/.test(b.text.slice(0,x.start))) && stays({...b,slots:[],disposition:'KEEP'})) return [];
      if (!rest.trim()) x.end = b.text.length;
    }
    if (open) return made.slice(0,1);
    // 同名的两栏只填前一栏，后一栏留空。两位签发人是两个人，各填各的，名称由 harmonize 编号。
    return made.filter(x => { const again = x.column && !familyOf(b,x) && taken.has(x.key); taken.add(x.key); if (again) setAside(b,x); return !again; });
  }));
  if (!b.slots.length) b.disposition = 'KEEP';
  b.parted = true;
}
// 空着的，或者只写着「　年　月　日」的。
const blankDay = /^[\s_年月日]*$/;
// 和字一样宽的空白。
export const spaces = text => text.replace(/[^\s]/g,c => /[\u2e80-\uffff]/.test(c) ? '\u3000' : ' ');
/** 这一栏不填了，栏目名留着，里面的旧内容换成空白。字数不变，别的栏目位置不动；编译时文件里的字照着改。 */
function setAside(b, s) {
  // 后面只剩句号的，句号一起去掉。
  const end = /^[\s。；;，,、.]*$/.test(b.text.slice(s.end)) ? b.text.length : s.end;
  if (!blankDay.test(b.text.slice(s.start,s.end))) Object.assign(b,{text:b.text.slice(0,s.start)+spaces(b.text.slice(s.start,end))+b.text.slice(end),wiped:true});
  b.spare = [...b.spare || [],s];
  b.slots = b.slots.filter(x => x !== s);
}
/** 各栏都空着，等人填。 */
const toFill = (text, list) => !!list && list.every(x => blankDay.test(text.slice(x.start,x.end)));
/** 整行只有空着的签字盖章栏。 */
const toSign = (text, list) => toFill(text,list) && new RegExp(signMark+'|\\([^()]*章\\)').test(normal(text));
/** 换掉字段以后这一段还剩什么，字段的位置用下划线代替。两处从同一个字开始的（前一处空着），先换长的那一处，不然后面的位置会错开。 */
const besideOf = b => [...b.slots].sort((x,y) => y.start-x.start || y.end-x.end).reduce((text,s) => text.slice(0,s.start)+'_'+text.slice(s.end),b.text);
/** 留在母版里的字，编译时过不过得了核对。和编译用的是同一套：固定保留的整行都查，字段只查旁边的字。 */
function stays(b) {
  const rest = b.disposition === 'KEEP' ? b.text : besideOf(b);
  return !personIn(rest) && (b.disposition === 'KEEP' || onlyLabels(rest,b.names)) && !judge(rest,b.disposition !== 'KEEP').problem;
}
/** 说不清归到哪一类的一行，里面有栏目名的照栏目处理。一个栏目名都没有的不动，返回假。 */
// 「联系人及电话____」没有冒号，名称后面直接画着横线的，也是空着的一栏。
const drawn = text => /[^_\s]\s*_{3,}\s*$/.test(text) && titlesOnly(text);
function bindRow(b, role) {
  const list = columnsIn(b.text,b.names);
  if (!list && drawn(b.text) && stays({...b,slots:[],disposition:'KEEP'})) return !!Object.assign(b,{disposition:'KEEP',role,slots:[]});
  if (!list) return false;
  // 空着的签字盖章栏，和表格里空着的栏目，留给人手写。
  const hand = !b.folds && (b.cell && toFill(b.text,list) || toSign(b.text,list));
  // 整行固定保留过不了核对的，改成可以不填的字段，旁边的栏目名会列给用户看。
  if (hand && stays({...b,slots:[],disposition:'KEEP'})) Object.assign(b,{disposition:'KEEP',role,slots:[]});
  else {
    Object.assign(b,{disposition:'FIELD',role:b.cell ? 'cell' : role,slots:[{...slot('栏目',0,b.text.length),required:false,policy:'user_only'}]});
    leaveNames(b,hand);
  }
  return true;
}
/** 标题前面整页的封面：同样的标题先写过一遍，或者和标题隔着分页。那一页整个不要，栏目名也跟着去掉。 */
function coverPage(blocks) {
  const main = blocks.filter(b => b.part === MAIN && !b.box), at = main.findIndex(b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title')), title = normal(main[at]?.text || '');
  const turned = b => all(b.node,'w:sectPr').length > 0 || all(b.node,'w:br').some(n => n.attrs['w:type'] === 'page'), leads = b => /^(?!0|false|off)/.test(val(child(child(b.node,'w:pPr'),'w:pageBreakBefore')) ?? (child(child(b.node,'w:pPr'),'w:pageBreakBefore') ? '1' : '0'));
  // 标题写过两遍的，两遍之间的「单位名称（盖章）」也在封面上。
  const twice = title.length > 5 && main.slice(0,Math.max(at,0)).some(b => normal(b.text) === title);
  return new Set(main.slice(0,twice ? at : main.findLastIndex((b,i) => i < at && (turned(b) || leads(main[i+1])))+1));
}
/** 哪几段的栏目名不用留：正文里的句子，整块清掉的旧附件、旧目录、旧表格，封面，来样自己写好标记的。 */
function outsideNames(blocks, given = b => b.given) {
  const cover = coverPage(blocks);
  return b => given(b) || b.readOnly || b.role === 'label' || b.disposition === 'FLOW' || !!(b.old || b.toc) || cover.has(b);
}
/** 没有归入正文的大段文字：挨着的几行待定，里面有长句子。会整批问用户要不要，其中的「整改措施：……」是正文里的话，不是栏目。空着的签字栏、几栏并排都空着的除外。 */
function looseText(blocks, rows) {
  const found = new Set();
  let run = [];
  // 本身就是一排栏目、带着勾选框的，再长也不是话。几栏并排都空着的，是等人填的表。
  const prose = b => normal(b.text).length >= 40 && !/[□☐☑]/.test(b.text) && !columnsIn(b.text);
  const close = () => { if (run.some(prose)) for (const b of run) { const list = columnsIn(b.text,namesByLayout([{text:b.text}])); if (!toSign(b.text,list) && !(list?.length > 1 && toFill(b.text,list))) found.add(b); } run = []; };
  for (const b of blocks) if (b.part === MAIN && !b.box && !b.cell && b.text.trim()) { if (b.disposition === 'REVIEW' && !rows.has(b)) run.push(b); else close(); }
  close();
  return found;
}
const allText = blocks => blocks.map(b => b.original ?? b.text).join('\n');
const layoutNames = (blocks, skip, whole) => namesByLayout(blocks.filter(b => b.part === MAIN && !b.box && !b.cell && b.text.trim()).map(b => ({text:skip(b) ? '' : shown(b)})),whole);
// 一格里写着好几栏的，只在这一格里互相印证。
const ownNames = (b, shared, whole) => b.cell ? [...shared,...namesByLayout([{text:shown(b)}],whole)] : shared;
/**
 * 每一行里要留下、columnTitle 又不认得的名称，记在 names 上，编译时只放行这几个。names 只在这里写：
 * 每次识别、用户每次改过归属以后，都照来样的原文重新算；别处传进来的、上一次留下的都不用。
 */
export function markNames(blocks, skip = outsideNames(blocks)) {
  const whole = allText(blocks), shared = layoutNames(blocks,skip,whole);
  for (const b of blocks) {
    const text = shown(b), own = ownNames(b,shared,whole), list = columnsIn(text,own);
    delete b.names;
    if (list) b.names = extraNames(text,list);
    // 先前按栏目拆开、现在没有旁证的，栏目名不再放行，退回整行填写。
    if (b.parted && b.disposition === 'FIELD' && !b.given && b.slots.length && !stays(b)) Object.assign(b,{slots:[{...b.slots[0],start:0,end:b.text.length}],parted:false});
  }
}
/** 归属都定下来以后走一遍：字段让出栏目名，还没有归到哪一类的行，有栏目名的照栏目处理。改了别处的归属、被挤出来的行也在这里重新认。rows 是识别时就看出是联系人一类、标题前标注的行。 */
function settleNames(blocks, manual, rows) {
  const outside = outsideNames(blocks), text = looseText(blocks,rows), skip = b => outside(b) || manual.has(b.id);
  markNames(blocks,b => outside(b) || text.has(b));
  // 页眉页脚里带着会变的页码的，不拆开。
  for (const b of blocks) if (!skip(b) && (b.part === MAIN || !live(b))) {
    const before = {...b};
    if (b.disposition === 'FIELD') leaveNames(b);
    else if (b.disposition === 'REVIEW' && !text.has(b) && (rows.has(b) || !b.apart)) {
      const sure = /^(?:head|tail)$/.test(b.column) || rows.has(b) && columnsIn(b.text,b.names)?.every(x => columnName.test(x.label));
      // 识别时没看出是什么、名称又不常见的，独立检查照样要看它。
      if (bindRow(b,rows.get(b) || 'aux') && !sure) b.loose = true;
    }
    // 拆开以后过不了核对的，照原来的办法处理。
    if (before.disposition !== 'KEEP' && ['FIELD','KEEP'].includes(b.disposition) && !stays(b)) { for (const k of Object.keys(b)) if (!(k in before)) delete b[k]; Object.assign(b,before); }
  }
  // 落款另有一行的，单独一行「（加盖单位公章）」只是盖章的位置，不再填第二家。
  const signed = blocks.filter(b => b.disposition === 'FIELD' && b.role === 'signer' && !skip(b));
  if (signed.some(b => !sealed(b.text))) for (const b of signed) if (sealed(b.text)) Object.assign(b,{disposition:'KEEP',slots:[]});
}
/** 用户把一段改成字段：里面有栏目名的，栏目名留在原处，只换后面的内容。label 是用户起的名称，没有起就用栏目名。 */
export function nameField(b, label) {
  const made = {...b,...fieldBlock(b,label || '栏目')}, list = b.cell ? null : columnsIn(b.text,b.names);
  // 「某某系部（公章）」认不出名称的，括号也留下。
  if (!list || !label && !list.some(x => x.label)) return label ? made : null;
  Object.assign(made.slots[0],{required:false,policy:'user_only'});
  leaveNames(made);
  if (!made.slots.length) Object.assign(made,{disposition:'FIELD',slots:[columnSlot(list[0].label,list[0].start,b.text.length)]});
  if (!label) for (const s of made.slots) s.later = true;
  // 名称起成「附注」的，仍用这一栏自己的名称：附注全篇只有一处，和别的附注并在一起，这一行就没了。
  const [first] = made.slots, named = label ? slot(label,first.start,first.end) : null;
  if (named) Object.assign(first,named.key === 'note' ? {key:noteKey(first.key,b.text,list)} : named);
  return made;
}
/** 一段自己的文字，不含套在里面的文本框。 */
function ownText(p) { let text = ''; walk(p,n => { if (n !== p && n.name === 'w:p') return false; if (n.name === 'w:t') text += textOf(n); }); return text; }
/**
 * 总检查：来样里该留的栏目名，母版里有没有。不用留的几种见 outsideNames，另外还有用户点了清除的。返回没找到的，每个写明在哪一块。
 * parsed 是识别结果，master 是母版，docx 或者解开以后的各个部件都行。不看编译时记了什么，别的版本编的母版也能查。
 */
export function lostNames(parsed, master) {
  const {manual = new Map()} = parsed, blocks = briefly(parsed.blocks), files = master instanceof Map ? master : readZip(master), skip = outsideNames(blocks), whole = allText(blocks), shared = layoutNames(blocks,skip,whole), lines = new Map();
  for (const [part,data] of files) if (part === MAIN || /^word\/(?:header|footer)\d*\.xml$/.test(part)) lines.set(part,all(data.name || data.children ? data : parseXml(data),'w:p').map(p => normal(ownText(p).replace(/⟦GWT:\w+⟧/g,'_')).replace(/_/g,'')).filter(Boolean));
  // 按左边一格的名称整格来填的，格子里自己又写着「手机：　固定电话：」几栏，也会一起换掉，照样要查。
  const tagged = outsideNames(blocks,b => b.given && !b.cell);
  const title = blocks.findIndex(b => b.slots.some(s => s.key === 'title')), flow = blocks.findIndex(b => b.disposition === 'FLOW'), found = [];
  // 抄送、印发只要还有一项要填，抬头由写作那一步补上，母版里没有。
  const written = role => ['cc','print_info'].includes(role) && blocks.some(b => b.role === role && b.disposition !== 'REMOVE');
  const kept = [...lines.values()].flat(), place = (b,i) => b.part !== MAIN || b.cell ? 'other' : i < title ? 'head' : flow < 0 || i < flow ? 'title' : 'closing';
  for (const [i,b] of blocks.entries()) {
    const text = shown(b), list = lines.has(b.part) && !skip(b) && !(manual.has(b.id) && b.disposition === 'REMOVE') && !written(b.role) && !continued(b) && columnsIn(text,[...ownNames(b,shared,whole),...b.names || []]);
    if (!list || b.slots.some(s => wholeItem(s.key,list))) continue;
    // 一段对一段：先找几个栏目名都在的，没有这样的一段再逐个找。
    // 落款写着「某某局（盖章）」的，单位名称换成新的，只看括号还在不在。
    const names = namesOf(text,b.role === 'signer' ? list.map(x => x.fill && empty(x) ? {...x,label:'',end:x.fill.end} : x) : list).map(x => x.replace(/_/g,'')).filter(Boolean), rest = lines.get(b.part), at = rest.findIndex(t => names.every((x,k) => t.includes(x,k && t.indexOf(names[k-1])+1)));
    if (at >= 0) { rest.splice(at,1); continue; }
    for (const x of new Set(names)) if (!rest.some(t => t.includes(x))) found.push({region:place(b,i),kind:'label',text:x});
  }
  // 认不得的名称，上面那一遍看不见。再只按排法找一遍：被要填的位置盖住、母版里哪儿都没有的，也要报。
  for (const [i,b] of blocks.entries()) if (b.disposition === 'FIELD' && !b.twin && lines.has(b.part) && !tagged(b) && !written(b.role) && !b.slots.some(s => /^(?:title|addressee|doc_no|cc|print_info)$/.test(s.key)))
    for (const {name:t,start,end} of namesByLook(shown(b)))
      if (b.slots.some(s => s.start <= start && s.end >= end) && !kept.some(x => x.includes(t)) && !found.some(x => x.text.includes(t) || t.includes(x.text))) found.push({region:place(b,i),kind:'label',text:t});
  return found;
}
// 简报、纪要刊头里同一行的「编印单位　日期」，返回两段文字的位置。
function issuedLine(text) {
  const end = text.trimEnd().length, day = /[\dX×_*]{2,4}年[\dX×_*]{1,2}月[\dX×_*]{1,2}日$/.exec(text.slice(Math.max(0,end-16),end));
  if (!day) return null;
  const at = end-day[0].length, unit = text.slice(0,at), name = unit.trim();
  return /\s$/.test(unit) && /^[^\d，。：:]{2,30}$/.test(name) ? [[unit.indexOf(name),unit.indexOf(name)+name.length],[at,end]] : null;
}
// 文末另有落款时，编印单位和日期单独填写，不和落款共用。
function bindIssued(b, ranges, closed) {
  if (!closed) return bindPair(b,'signer','date',ranges,false);
  bindPair(b,'编印单位','编印日期',ranges,false);
  b.role = 'pre';
  for (const s of b.slots) s.policy = 'user_only';
}
// 整段作为可留空的字段，内容每次由用户填写。
function bindOptional(b, label, role) {
  Object.assign(b,fieldBlock(b,label),{role});
  Object.assign(b.slots[0],{start:lead(b),end:b.text.trimEnd().length,required:false,policy:'user_only'});
}
// 标题前单独一行的「附件3」「附件1-1」「附2：」，规范性文件登记号，和写着公开类别的「A类」「类别 B」。
function bindMark(b, rows) {
  const t = normal(b.text);
  if (/^附件?[\d一二三四五六七八九十]{0,3}(?:-\d{1,2})?[:.、]?$/.test(t)) bindOptional(b,'附件序号','pre');
  else if (/^[A-Z]{2,8}(?:\d{2}[A-Z]?)?-?\d{4}-?\d{4,}$/.test(t)) bindOptional(b,'文件登记号','pre');
  else if (/^(?:类别:?)?[A-D]类?$/.test(t)) bindOptional(b,'类别','pre');
  else rows.set(b,'pre');
}
/** 用户指明是落款的段落。 */
function bindSigner(b, line, dated) {
  if (blankColumns(b.text)) return void Object.assign(b,{disposition:'KEEP',role:'signer'});
  const day = dated ? dateIndex(b.text) : -1;
  if (day > 0 && b.text.slice(0,day).trim()) return splitDay(b,'signer',0,day);
  bindClosing(b,line,'signer');
  // 联合发文把几家单位写在一段里的，一格里要能换行。只有一家的仍填一行。
  if (!b.cell && b.text.trim().split(/\s{2,}|\n/).length > 1) b.slots[0].kind = 'multi';
}
/** 这一行是不是同时写着落款和日期：日期前面另有单位或签名栏。前面只有空格、只写着「成文日期」「签发日期：」的，整行都是日期。 */
export function signedDay(text) {
  const day = dateIndex(text), front = day < 0 ? '' : text.slice(0,day);
  if (day >= 0 && front.trim()) return !dayLabel(front) && (!/^\s*[\u4e00-\u9fa5\s]{0,10}(?:日期|时间)\s*[:：]?\s*$/.test(front) || /[局厅委院校处科室府]|公司|单位|中心|签字|签名|签章|盖章/.test(front));
  // 「承诺人（签字）：　　日期：」两栏都空着。
  return day < 0 && titlesOnly(text) && /日期|时间/.test(text) && !dayLabel(text) && text.split(/[:：]/).filter(x => normal(x)).length > 1;
}
const beforeDay = '日期前的内容';
// 日期和前面的文字写在同一行，各填各的。
function splitDay(b, first, from, at) {
  const front = b.text.slice(from,at), start = from+front.length-front.trimStart().length;
  bindPair(b,first,'date',[[start,start+front.trim().length],[at,b.text.trimEnd().length]],false);
  b.role = first === 'signer' ? first : 'date';
  b.slots[0].policy = 'user_only';
}
// 「某某局　2026年1月2日」前半截是单位名称。
function unitFront(text) {
  const day = dateIndex(text);
  return day > 0 && /^[^\d，。：:]{2,30}(?:局|厅|委|办|会|院|校|部|处|室|公司|政府|中心|支部|大学|机关)$/.test(text.slice(0,day).trim());
}
function bindDay(b, line, signed) {
  const day = dateIndex(b.text), front = day < 0 ? '' : b.text.slice(0,day);
  // 并排两栏签字的，下面并排写着两个日期。同一天的、都空着的，两处填一样的内容。
  const beside = front.replace(/(?:日期|时间)\s*[:：]\s*$/,''), first = dateIndex(beside);
  if (first >= 0 && !beside.slice(0,first).replace(/(?:日期|时间)\s*[:：]/,'').trim() && normal(beside.slice(first)) === normal(b.text.slice(day))) {
    bindPair(b,'date','date',[[first,beside.trimEnd().length],[day,b.text.trimEnd().length]],false);
    return;
  }
  if (!front.trim() || dayLabel(front)) return bindClosing(b,line,'date');
  // 「承诺人（签名）：　　年　月　日」签名和日期都等人手写，整行留着。
  if (signLine.test(normal(front)) && !/[\d〇○零一二三四五六七八九十]/.test(normal(b.text.slice(day)))) return void Object.assign(b,{disposition:'KEEP',role:'signer'});
  // 前面并排着别的空栏目时，栏目名留下，只换日期。
  if (titlesOnly(front)) return bind(b,'date',false,[day,b.text.trimEnd().length]);
  splitDay(b,!signed && unitFront(b.text) ? 'signer' : beforeDay,0,day);
}
/** 按用户指定的位置归类。标题、文号、主送只写在 host 那一段，其余几段清除。body 由整篇识别去排。 */
function applyPick(b, line, item, {picks,host}, dated) {
  if (item === 'signer') bindSigner(b,line,dated || picks.date?.includes(b.id));
  else if (item === 'date') bindDay(b,line,!!picks.signer);
  else if (item === 'appendix') b.role = 'appendix';
  else if (b.id === host[item] && item === 'doc_no' && headPattern.exec(b.text)?.[2]) bindPair(b,'doc_no','issuer_person',headPattern.exec(b.text).indices.slice(1),true);
  else if (b.id === host[item]) bind(b,item,true,b.cell || b.box ? undefined : [lead(b),b.text.trimEnd().length]);
  else joinTo(b,{id:host[item]},item+'_continuation');
}
/** 用户指定了某一项的位置，别处就不再是这一项。 */
function release(blocks, picks) {
  for (const b of blocks) {
    if (b.part !== MAIN) continue;
    const other = item => picks[item] && !picks[item].includes(b.id);
    // 空白的签名栏照旧留着，只是不再算落款。
    if (b.disposition === 'KEEP' && b.role === 'signer' && other('signer')) b.role = 'aux';
    // 写在同一行的落款和日期，只指定了其中一项时整行仍归那一项。
    else if (b.disposition === 'FIELD' && !b.slots.some(s => picks[s.key]?.includes(b.id)) && (b.slots.some(s => other(s.key)) || b.role === 'signer' && other('signer'))) {
      Object.assign(b,{disposition:'REVIEW',slots:[],role:'body',given:false});
    }
  }
}
const holder = (b,key) => b.disposition === 'FIELD' && b.slots.some(s => s.key === key);
/** 标题、文号、主送只写在一处。紧接着的几行算同一项的续行，隔开的退回待定。来样里写明的和用户亲手定的不动。 */
function single(blocks, manual) {
  const main = blocks.filter(b => b.part === MAIN && !b.twin && b.text.trim());
  for (const key of ['title','doc_no','addressee']) {
    let last = main.some(b => manual.has(b.id) && holder(b,key)) ? -Infinity : undefined, first;
    for (const [i,b] of main.entries()) {
      if (b.given || manual.has(b.id) || !holder(b,key)) continue;
      if (last === undefined) { last = i; first = b; }
      else if (last === i-1 && b.slots.length === 1) { joinTo(b,first,key+'_continuation'); last = i; }
      else Object.assign(b,{disposition:'REVIEW',slots:[],role:'body'});
    }
  }
}
/** 附注写成挨着的几行，合成一栏，可以写几行。隔开的各填各的，名称由 harmonize 编号。来样里写明的和用户亲手定的不动。 */
function joinNotes(blocks, manual) {
  let host, last;
  for (const b of blocks.filter(b => b.part === MAIN && !b.twin && b.text.trim())) {
    const own = !b.cell && !b.box && !b.given && !manual.has(b.id) && b.disposition === 'FIELD' && b.role === 'note' && b.slots.length === 1 && b.slots[0].key === 'note';
    if (own && last) { joinTo(b,host); host.slots[0].kind = 'multi'; }
    else if (own) host = b;
    last = own;
  }
}
/**
 * 全篇能有好几处、各填各的几类，名称在这里统一编号：几家单位落款、几位签发人和会签人、隔开写的几处附注、日期前面的文字。
 * family 记下一处属于哪一类。第一处用 key 那个编号，自己的必填不变；后面几处是「签发人2」这样的名称。lock 是只许本人填的。
 */
const families = { signer:{label:'落款机关',key:'signer',lock:true}, issuer:{label:'签发人',key:'issuer_person',lock:true,required:true}, cosigner:{label:'会签人'}, note:{label:'附注',key:'note'}, front:{label:beforeDay} };
// 填表的格子（role 是 cell）由 separate 按哪一行分开，这里不再编号。版头排在表格里的签发人不是填表，照样编。
const familyOf = (b,s) => s.key === 'signer' ? 'signer' : s.label === beforeDay ? 'front' : b.role === 'cell' ? undefined : {issuer_person:'issuer',note:'note'}[s.key];
/** 哪一段的第几格。先留空的几格也算在内，留空一格，后面的次序不变。 */
const placeOf = (b,s) => b.id+'#'+[...b.slots,...b.spare || []].filter(x => x !== s && (x.start < s.start || x.start === s.start && x.end < s.end)).length;
export const cellKey = (b,s) => 'cell@'+placeOf(b,s);
/** 用户给字段改的名称和限制记在哪里：各填各的几类、表格外的日期和表格里各填各的栏目，记在哪一段的第几格上；几处填一样内容的，跟着字段走。 */
const settingKey = (b,s) => s.family ? s.family+'@'+placeOf(b,s) : s.apart ? cellKey(b,s) : s.key === 'date' && !b.cell ? 'day@'+placeOf(b,s) : s.key;
/** 改一处要记到哪几处：几处共用一个字段的，每一处都记，清掉其中一处也不会丢。origin 是自动认出来的栏目才有的。 */
export function settingKeys(blocks, b, s) {
  const same = (test,run) => blocks.flatMap(x => x.disposition === 'FIELD' ? x.slots.filter(v => v.key === s.key && test(v,x)).map(v => run(x,v)) : []);
  // 同一位签发人写在两处的，两处都记。
  if (s.family && s.family !== 'day') return same(v => v.family === s.family,settingKey);
  // 日期只有一处时也按字段记一份，重新指定位置以后还认得。
  return [...s.apart || s.family || s.split ? [] : [s.key],...same((v,x) => !x.cell && (v.family === 'day' || v.key === 'date'),(x,v) => 'day@'+placeOf(x,v)),...same(v => v.origin,cellKey)];
}
/** 只有一处时，设置也按字段编号记着，重新指定位置以后还认得。记过它的几处都不在了就不再用，免得换到别处名下。before 是改动以前的段落。 */
export function dropStray(before, blocks, edits) {
  const shared = (list,run) => { for (const b of list) if (b.disposition === 'FIELD') for (const s of b.slots) if (!s.apart && !s.family && !s.split && edits.has(s.key)) run(s.key,s.origin ? cellKey(b,s) : s.key === 'date' && !b.cell ? 'day@'+placeOf(b,s) : ''); };
  shared(before,(key,own) => { if (own && !edits.has(own)) edits.set(own,edits.get(key)); });
  const trial = blocks.map(copied), known = new Map();
  harmonize(trial,edits);
  shared(trial,(key,own) => known.set(key,known.get(key) || !own || edits.has(own)));
  for (const [key,held] of known) if (!held) edits.delete(key);
  if (trial.some(b => b.disposition === 'FIELD' && b.slots.some(s => s.split))) edits.delete('date');
}
// 用来区分同名栏目的话会成为字段名，只认通用的词，免得把来样里的人名和单位带进去。数字只认一两位的序号。
const whoShape = new RegExp('^(?:'+columnWords+'|'+roleWords+'|副|正|员|[甲乙丙丁]方|第?[一二三四五六七八九十\\d]{1,2}(?![一二三四五六七八九十\\d])|[-—]+)+$');
// 十二个字以上的整句会和「来样原句不能留下」的检查相撞，改用行号。
const whoWord = text => text.length < 12 && whoShape.test(text) ? text : '';
const bare = text => normal(text).replace(/:$/,'');
// 「项目负责人：」「配偶姓名」后面的电话、职务是这个人的。
function personBeside({left = []} = {}, label) {
  for (const text of left) {
    const own = bare(text), t = own.replace(/(.)(?:姓名|名称)$/,'$1');
    if (own === label) continue;
    if (/(?:人|员|长|主任|代表|配偶|父亲|母亲|子女|[甲乙丙丁校业]方)$/.test(t)) return whoWord(t);
  }
  return '';
}
const sectionAbove = ({above = ''} = {}) => whoWord(normal(above).replace(/^(?:附?表[一二三四五六七八九十\d]+(?:\(附\))?[-—:、.]*|\(?[一二三四五六七八九十\d]+[)、.]+)/,'').replace(/\([^()]*\)$/,'').replace(/(..)(?:基本)?(?:信息|情况)$/,'$1'));
// 全篇只有一个的，几张表里写的是同一样东西。
const wholeDocument = /^(?:title|doc_no|addressee|cc|print_info|copies|red_head|copy_no|secret_level|urgency)$/, wholeLabel = /^(?:项目名称|文件名称|文件标题|文件编号)$/;
// 这几样写得一样多半是碰巧，不说明是同一个人。
const trait = /^(?:性别|年龄|民族|籍贯|职务|职称|职级|岗位|学历|学位|专业|政治面貌|部门|班级|年级|关系|备注|说明|意见|数量|份数)$/;
const unwritten = text => !text.trim() || /[X×_*○□☐]|\.{3}|…/.test(text);
/** 自动编号要让开的名称：来样里自己写了标记的、用户定成字段的几处（slots）已经在用的，还有用户改过的。撞上了，两处就会填成一样的内容，或者名称一样分不清谁是谁。 */
function inUse(slots, edits) {
  // 只改过必填、没改名称的，记录里没有名称，不算占着。
  const keys = new Set(slots.map(s => s.key)), labels = new Set([...slots,...edits.values()].map(x => x.label).filter(Boolean).map(normal));
  return s => keys.has(s.key) || !!s.label && labels.has(normal(s.label));
}
/** 表格里、文末几处同名的栏目，写的不是同一个人时各填各的。用户清除其中几处以后重新排一遍。 */
function separate(blocks, edits) {
  const groups = new Map(), main = blocks.filter(b => b.part === MAIN && !b.twin), tables = [...new Set(main.filter(b => b.table).map(b => b.table))];
  const outside = new Set(blocks.filter(b => b.part !== MAIN && b.disposition === 'FIELD').flatMap(b => b.slots.map(s => s.key)));
  for (const b of main) for (const s of [...b.disposition === 'FIELD' ? b.slots : [],...left(b)]) {
    // 来样里自己写的标记，同名的照来样的意思填一样的内容。
    const auto = b.cell ? b.role === 'cell' && !b.text.includes('{{') : !b.given && !s.family && (s.later || ['aux','note','pre'].includes(b.role)) && /^(?:field|note)_/.test(s.origin?.key || s.key);
    if (auto) { s.origin ||= {key:s.key,label:s.label,required:s.required}; Object.assign(s,s.origin); }
    delete s.apart;
    const key = s.origin?.key || s.key, text = b.text.slice(s.start,s.end).trim();
    (groups.get(key) || groups.set(key,[]).get(key)).push({b,s,auto,text,blank:unwritten(text)});
  }
  const busy = inUse([...groups.values()].flat().filter(x => !x.auto).map(x => x.s),edits), clash = label => busy(slot(label,0,0));
  for (const [key,list] of groups) {
    // 用户后设的、名称照栏目名来的排在最后，原来认出来的名称不变。
    const cells = list.filter(x => x.auto).sort((x,y) => !!x.s.later-!!y.s.later), fixed = list.filter(x => !x.auto);
    if (!cells.length) continue;
    const origin = cells[0].s.origin.label, placed = cells.map(x => x.b.table), whole = (wholeDocument.test(key) || wholeLabel.test(normal(origin))) && new Set(placed).size === placed.length;
    const single = trait.test(normal(origin));
    // 用户单独改过名称的那一格，不并到别处的同名字段里。
    const renamed = x => { const own = edits.get(cellKey(x.b,x.s)); return !!own && JSON.stringify(own) !== JSON.stringify(edits.get(key)); };
    // 分别设置过的几格也不再并到一起，清掉其中一格以后还是各填各的。
    for (const x of cells) x.own = JSON.stringify(edits.get(cellKey(x.b,x.s)));
    const alike = (x,k) => {
      if (k === fixed ? renamed(x) : k[0].auto && k[0].own !== x.own) return false;
      if (whole) return true;
      // 并排签字的两栏是同一天签的。
      if (key === 'date' && x.b.spot && k.some(y => y.b.table === x.b.table && y.b.spot?.row === x.b.spot.row && (y.text === x.text || y.blank && x.blank))) return true;
      // 不同的表里写着一样的内容，是同一样东西。空着的、只写着「XXX」的看不出来，同一张表里的又多半是名单，各算各的。
      return !x.blank && !single && k.some(y => y.text === x.text) && !(x.b.table && k.some(y => y.b.table === x.b.table));
    };
    // 用户另设的和表格外写明的是同一个字段，不拆。
    const kinds = fixed.length ? [fixed] : [];
    for (const x of cells) {
      // 空着的只会并进另设的字段或者同一行的日期，几千行的名单不用逐个去比。
      // 几页表格里一模一样的空签字行，填的是同一个，不各占一处。
      const same = x.blank && !x.b.table && toSign(x.b.text,columnsIn(x.b.text,x.b.names)) ? kinds.find(k => k !== fixed && !k[0].b.table && normal(k[0].b.text) === normal(x.b.text)) : (x.blank || single) && !whole && key !== 'date' ? undefined : kinds.find(k => alike(x,k));
      if (same) same.push(x); else kinds.push([x]);
    }
    // 只有一处、页眉里也有同名栏目的，是同一项。
    const alone = kinds.length === 1, joined = alone && outside.has(key) && !kinds[0].some(x => x.auto && renamed(x));
    for (const k of kinds) if (k !== fixed && !joined) for (const x of k) x.s.apart = 'cell';
    if (joined || alone && !outside.has(key)) continue;
    // 不在表格里的那一处是这一项本来的位置，名称不动。
    const home = kinds.find(k => k === fixed || k.some(x => !x.b.cell)), rest = kinds.filter(k => k !== home), base = key === 'date' ? '日期' : origin;
    const names = namesFor(rest.map(k => k[0]),tables,normal(base));
    let n = 1;
    for (const [i,k] of rest.entries()) {
      const {name,vague} = names[i];
      if (!k[0].b.cell) { n = Math.max(n+1,i+2); while (clash(base+n)) n++; }
      const label = k[0].b.cell ? base+'（'+name+(k.length > 1 ? '等 '+k.length+' 处' : '')+'）' : base+n;
      const next = i === 0 && !home && !outside.has(key) && !key.startsWith('field_') ? {key,label} : {...slot(label,0,0),label};
      // 只能按行号区分的，多半是一张名单，人数不够时后面几行可以空着。
      for (const x of k) Object.assign(x.s,{key:x.b.role === 'note' ? noteKey(next.key) : next.key,label,...(vague ? {apart:'row'} : {}),required:x.s.origin.required && (i === 0 || !vague) && !/选填/.test(x.b.spot?.above || '')},humanOnly(key,x.s.origin.label) ? {policy:'user_only',policyLocked:true} : {});
    }
  }
}
/** 能说清是谁的用称呼，重名的加上第几张表，再不行就写第几行、第几处。 */
function namesFor(list, tables, label) {
  const own = list.map(({b,s}) => whoWord(bare(b.text.slice(0,s.start) || b.spot?.left[0] || ''))), several = new Set(own).size > 1;
  const found = list.map(({b:{spot,table}},i) => {
    const at = tables.length > 1 ? '表 '+(tables.indexOf(table)+1)+' ' : '', who = personBeside(spot,label) || sectionAbove(spot);
    // 「密级」和「保密期限」归在同一项下，用各自的栏目名区分。
    return spot ? [several && own[i],who,who && at+who,at+'第 '+spot.row+' 行'] : [];
  });
  const counts = new Map(), seen = new Map();
  for (const names of found) for (const name of new Set(names)) counts.set(name,(counts.get(name) || 0)+1);
  return found.map(names => {
    const name = names.find(x => x && counts.get(x) === 1), row = names[3];
    if (name) return {name,vague:name === row};
    seen.set(row,(seen.get(row) || 0)+1);
    return {name:(row || '')+'第 '+seen.get(row)+' 处',vague:true};
  });
}
// 「乙方（盖章）：」「受托单位：」写明是哪一方签的。
const signingParty = new RegExp('^('+parties+')(?:\\([^()]*\\))*(?::|$)');
const dayText = (b,s) => { const t = normal(b.text.slice(s.start,s.end)); return /[\d〇○零一二三四五六七八九十]/.test(t) ? t : ''; };
/**
 * 表格外的几处日期，写的不是同一天，或者各在不同的签字方下面，就各填各的。
 * 来样里自己写了标记的几处照来样的意思填一样的，编号不动，别的日期和它们比。
 */
function splitDays(blocks, edits) {
  const days = [];
  let who = '';
  for (const b of blocks) {
    if (b.part !== MAIN || b.box || !b.text.trim()) continue;
    who = signingParty.exec(normal(b.text))?.[1] || who;
    const s = !b.cell && b.disposition === 'FIELD' && b.slots.find(s => s.key === 'date' || s.family === 'day');
    if (!s) continue;
    Object.assign(s,{key:'date',label:'成文日期'});
    delete s.family;
    delete s.split;
    days.push({b,s,who,day:dayText(b,s),set:JSON.stringify(edits.get('day@'+placeOf(b,s)))});
    who = '';
  }
  const marked = days.filter(x => x.b.given), home = marked.length ? marked : days.slice(0,1);
  // 分别改过设置的几处不并到一起。
  const alike = (x,h) => x.set === h.set && (!x.who || !h.who || x.who === h.who) && (!x.day || !h.day || x.day === h.day);
  const rest = days.filter(x => !home.includes(x) && !home.some(h => alike(x,h)));
  if (!rest.length) return;
  // family 是另有编号的几处，split 是编号仍为 date 的那一处，设置同样只按段落记。
  for (const x of days) x.s[rest.includes(x) ? 'family' : 'split'] = 'day';
  const taken = new Set(blocks.flatMap(b => b.slots.filter(s => s.family !== 'day').map(s => s.key)));
  let n = 1;
  for (const x of rest) {
    do n++; while (taken.has('date_'+n));
    // 编号用固定的样子，改了名称以后，生成时仍认得这是日期。
    const label = x.who && !days.some(y => y !== x && y.who === x.who) ? '成文日期（'+x.who+'）' : '成文日期'+n;
    Object.assign(x.s,{key:'date_'+n,label,policy:'user_only',policyLocked:true});
  }
}
/**
 * 归属都定下来以后，统一给联合落款编号，再把用户改过的名称、必填、填写人和行数放到同名字段上。
 * 识别完和每次手动修改后都要走这一步，后面不再单独改字段。
 */
export function harmonize(blocks, edits = new Map()) {
  const main = blocks.filter(b => b.part === MAIN && !b.twin && b.disposition === 'FIELD'), counts = {}, persons = new Map();
  splitDays(blocks,edits);
  separate(blocks,edits);
  for (const b of main) if (!b.given) for (const s of b.slots) s.family ||= familyOf(b,s);
  const taken = inUse(blocks.filter(b => b.disposition === 'FIELD').flatMap(b => b.slots.filter(s => !s.family)),edits);
  for (const b of main) if (!b.given) for (const s of b.slots) {
    const kind = families[s.family], name = s.family === 'issuer' && normal(b.text.slice(s.start,s.end));
    if (!kind) continue;
    // 同一位签发人写了两遍的，填的是同一个人。
    let named = name && !/[_X×*]/.test(name) && persons.get(name);
    while (!named) {
      const n = counts[s.family] = (counts[s.family] || 0)+1, first = n === 1;
      named = slot(kind.label+(first ? '' : n),0,0);
      if (kind.key && kind.key !== 'note') named.key = kind.key+(first ? '' : '_'+n);
      if (taken(first ? {key:named.key} : named)) named = null;
    }
    if (name) persons.set(name,named);
    // 第一家用「落款机关」，生成时会提醒是否留空。自己的必填记在 must 上，排到后面去过、又排回第一家的，照原来的。
    const lone = named.key === kind.key;
    if (!lone) s.must ??= s.required;
    Object.assign(s,{key:named.key,label:named.label},!lone ? {required:!!(kind.required && s.must),policy:'user_only'} : s.must === undefined ? {} : {required:s.must},kind.lock ? {policyLocked:true} : {});
  }
  const fields = blocks.filter(b => b.disposition === 'FIELD'), locked = new Set(), latest = new Map();
  // 几处共用一个字段、各有各的设置时，以最后改的为准。
  const own = new Map(fields.flatMap(b => b.slots.filter(s => settingKey(b,s) !== s.key).map(s => [settingKey(b,s),s.key])));
  for (const [k,v] of edits) if (own.has(k)) latest.set(own.get(k),v);
  for (const b of fields) for (const s of b.slots) {
    const {kind,turn,...rest} = latest.get(s.key) || !s.apart && !s.family && !s.split && edits.get(s.key) || {};
    Object.assign(s,rest,b.cell ? {kind:'cell'} : kind ? {kind} : {});
    if (s.policyLocked || humanOnly(s.key,s.label)) locked.add(s.key);
  }
  // 有一处只许人填，同名的几处就都只许人填。
  for (const b of fields) for (const s of b.slots) if (locked.has(s.key)) s.policy = 'user_only';
  strayed(blocks);
  mirror(blocks);
}
/**
 * 说是并进了别处的几行，那一处得真的有地方填。用户把那一处清掉、改成固定保留，或者识别到后来那一处没有要填的了，这几行退回待确认，列出来给用户看；那一处又能填了，再并回去。
 * 先留空给人手写的也算有地方填。
 */
function strayed(blocks) {
  const byId = new Map(blocks.map(b => [b.id,b])), gone = b => b?.gone === 'joined' && b.disposition === 'REMOVE';
  for (const b of blocks) if (b.text.trim() && (gone(b) || b.linked && b.disposition === 'REVIEW')) {
    let host = byId.get(b.into);
    for (let n = 0; gone(host) && n < 20; n++) host = byId.get(host.into);
    const held = !!host && host !== b && (host.disposition === 'FIELD' && host.slots.length > 0 || !!host.spare);
    if (!held && gone(b)) { Object.assign(b,{disposition:'REVIEW',linked:b.role,role:'body'}); delete b.gone; }
    else if (held && b.linked) { Object.assign(b,{disposition:'REMOVE',gone:'joined',role:b.linked,slots:[]}); delete b.linked; }
  }
}
/** 名单写到行末是顿号，还没写完，下一行接着写的是同一栏。并到上一行一起填，那一栏可以填几行。下一行自己另有栏目名的不算。 */
function joinList(blocks, manual) {
  let above;
  for (const b of blocks) if (b.part === MAIN && !b.box && !b.cell && b.text.trim()) {
    const last = above?.slots.at(-1), open = last && ['aux','note'].includes(above.role) && above.disposition === 'FIELD' && !above.text.slice(last.end).trim();
    if (open && /、\s*$/.test(above.more || above.text) && !manual.has(b.id) && !/[:：]/.test(b.text) && (b.disposition === 'REVIEW' || b.role === 'note' && b.disposition === 'FIELD')) {
      joinTo(b,above,above.role); last.kind = 'multi'; above.more = b.text;
    } else above = b;
  }
  for (const b of blocks) delete b.more;
}
/** 贴证件的地方每份都一样。上面那一段留在模板里的，它也留下；上面是旧附件、还没定的，跟着一起走。字多到核对那一关不放行的，照旧由用户定。 */
function keepPaste(blocks, manual) {
  let above, place;
  for (const b of blocks) if (b.part === MAIN && b.text.trim() && !b.twin) {
    // 框里「身份证复印件粘贴处」下一行写着「（正面）」的，是同一句断成两行。
    if (place && b.box && b.disposition === 'REVIEW' && !manual.has(b.id) && cardSide(b.text)) Object.assign(b,{disposition:'KEEP',role:'aux',slots:[]});
    place = false;
    if (!b.cell && !manual.has(b.id) && (b.disposition === 'REVIEW' || b.role === 'note' && b.disposition === 'FIELD') && ['KEEP','FIELD'].includes(above?.disposition) && pastePlace(b.text,b.box) && !judge(b.text).problem) { Object.assign(b,{disposition:'KEEP',role:'aux',slots:[]}); place = !!b.box; }
    if (!b.box) above = b;
  }
}
/** 文本框存了新旧两种画法的，旧的那份从来不单独定，每次都照正本抄一遍，两份填的是同一个字段。位置记的是正本的，编译时换到旧的那份自己的节点上。 */
function mirror(blocks) {
  const byId = blocks.some(b => b.twin) && new Map(blocks.map(b => [b.id,b]));
  for (const b of blocks) if (b.twin) {
    const from = byId.get(b.twin);
    for (const k of ['text','full','original','disposition','gone','into','linked','role','drop','headed','loose','parted','names','spare','wiped','given']) if (k in from) b[k] = from[k]; else delete b[k];
    const {slots,spare} = copied(from);
    Object.assign(b,{slots,...(spare ? {spare} : {})});
  }
}
// 留空给人手写的格子和栏目，用户后来把这一段设成别的就不算了。
const left = b => b.spare && (b.slots.length ? b.disposition === 'FIELD' : b.disposition !== 'REVIEW') ? b.spare : [];
/**
 * 可填的位置超过上限时，先留空给人手写：先是说不清归哪一类、只按栏目名设的，再是另一方空着的日期、名单后面只能按行号区分的几项，最后是联系人一类的栏目，都从后往前。
 * 栏目名都留着，里面原有的旧内容清掉。说得清是谁的、用户亲手定过的不动。
 */
export function leaveBlank(blocks, manual) {
  const groups = new Map();
  for (const b of blocks) if (b.disposition === 'FIELD') for (const s of b.slots) (groups.get(s.key) || groups.set(s.key,[]).get(s.key)).push({b,s});
  const free = test => [...groups.values()].filter(list => list.every(({b,s}) => !s.required && !manual.has(b.id) && test(b,s))), alone = b => b.part === MAIN && b.slots.length === 1;
  // 「姓名：王小明」栏目名和内容写在一格里的不能整格清掉。
  const rows = free((b,s) => alone(b) && s.apart === 'row' && (!b.text.slice(s.start,s.end).trim() || !(b.text.slice(0,s.start)+b.text.slice(s.end)).trim()));
  // 日期空着本来就是等人签的，先留它。
  const days = free((b,s) => alone(b) && s.family === 'day' && s.key !== 'date' && /^[年月日_]*$/.test(normal(b.text.slice(s.start,s.end))));
  const named = free((b,s) => s.column && !b.given && !(b.cell && !b.loose)), taken = named.filter(list => list.every(x => x.b.loose)), spare = [...named.filter(list => !taken.includes(list)),...rows.filter(list => !taken.includes(list)),...days,...taken], over = groups.size-12;
  // 全留空也降不到上限的，一处都不动，由用户决定。
  if (!(over > 0 && spare.length >= over)) return;
  // 留空以后整行只剩栏目名、又过不了固定保留的核对的，先不动它；实在不够，才退回给用户决定。
  const chosen = new Set(), gone = new Set(), fixed = b => { const x = {...b}; for (const s of b.slots) setAside(x,s); return stays({...x,disposition:'KEEP'}); };
  for (const strict of [true,false]) for (const list of [...spare].reverse()) {
    if (chosen.size >= over || chosen.has(list) || strict && named.includes(list) && list.some(({b,s}) => b.slots.every(x => x === s || gone.has(x)) && !fixed(b))) continue;
    chosen.add(list);
    for (const {s} of list) gone.add(s);
  }
  for (const {b,s} of spare.filter(list => chosen.has(list)).flat()) {
    if (named.some(list => list[0].s === s || list.some(x => x.s === s))) { setAside(b,s); if (!b.slots.length) b.disposition = stays({...b,disposition:'KEEP'}) ? 'KEEP' : 'REVIEW'; }
    // 清掉旧值、留空给人手写的格子，用户在提醒里看得到，理由不写。
    else Object.assign(b,{disposition:s.apart && b.text.slice(s.start,s.end).trim() ? 'REMOVE' : 'KEEP',gone:undefined,spare:[s],slots:[]});
  }
}
const spareNote = '要填的地方超过 12 处，';
const unnamedNote = '来样里有 ';
/** 留空了几处、有几个字段还没有像样的名称，要告诉用户。重新识别、手动修改以后跟着变。 */
export function noteSpare(warnings, blocks) {
  const kept = blocks.filter(b => left(b).length), count = kept.reduce((n,b) => n+left(b).length,0), days = kept.some(b => !b.cell), others = warnings.filter(w => !w.includes(spareNote) && !w.startsWith(unnamedNote));
  const unnamed = [...new Set(blocks.flatMap(b => b.disposition === 'FIELD' ? b.slots.map(s => s.label) : []).filter(t => /^待命名栏目\d+$/.test(t)))];
  if (unnamed.length) others.push(unnamedNote+unnamed.length+' 个内容控件的名称像是原来的内容，已经换成「'+unnamed[0]+'」'+(unnamed.length > 1 ? '等' : '')+'，请在下面改成栏目名称。');
  return count ? [...others,(days ? '' : '表格里')+spareNote+'后面 '+count+' 处'+(days ? '空着的栏目' : '同名的空栏')+'先留空，请在成品里手工填写。想一次填好，可以把来样拆成几份再导入。'] : others;
}
function apply(blocks, lines, result, itemised, picked, picking, manual) {
  const byId = new Map(blocks.map(b => [b.id,b])), at = i => byId.get(lines[i].id);
  const roles = result.lines, open = i => at(i).disposition === 'REVIEW' && !at(i).slots.length;
  // 标题可能已写在正文的文本框、表格或空的控件里，那时不再另找。
  const titled = blocks.find(b => b.part === MAIN && b.slots.some(s => s.key === 'title'));
  const closing = new Set(roles.flatMap(r => [r.role,...r.parts.map(p => p.role)]).filter(r => ['signer','date'].includes(r)));
  // 份号、密级、紧急程度只在标题之前，没有标题时看正文之前。
  const first = role => roles.findIndex((r,i) => r.role === role && !optionalHeadKey(at(i).text.trim()));
  const head = [first('title'),first('body')].find(i => i >= 0) ?? 0;
  const closed = roles.some((r,i) => i > head && [r.role,...r.parts.map(p => p.role)].includes('signer'));
  const {picks,host} = picking, numbered = picks.doc_no?.find(id => roles[lines.findIndex(x => x.id === id)]?.parts.length);
  // 文号写成几行时，写进带签发人的那一行。
  if (numbered && !byId.get(host.doc_no).slots.length) host.doc_no = numbered;
  // 附注只有一两行。文末整块的名词解释、来源注释每份都要重写，和旧附件一起清除。
  const remarks = new Set(), remark = i => roles[i]?.role === 'note' && open(i) && !lines[i].cell && !picked.has(at(i).id) && !columnsIn(at(i).text);
  for (let i = 0; i < lines.length; i++) {
    const run = [];
    while (remark(i)) run.push(at(i++));
    if (run.length > 4 || run.reduce((n,b) => n+b.text.trim().length,0) > 120 && !(run.length === 1 && /^[（(].*[）)]$/s.test(run[0].text.trim()))) for (const b of run) remarks.add(b);
  }
  const rows = new Map();
  let title = titled, caption, opening = 0, issued = blocks.some(b => b.slots.some(s => s.key === 'issuer_person'));
  for (const [i,line] of lines.entries()) {
    if (!open(i)) continue;
    const b = at(i), {parts} = roles[i], t = b.text.trim(), item = picked.get(b.id);
    if (remarks.has(b)) continue;
    // 「某某公司（盖章）」是落款，不是经办栏。
    const role = roles[i].role === 'aux' && new RegExp(signMark+'$').test(normal(t)) && !/[:：]/.test(t) ? 'signer' : roles[i].role;
    if (line.cell && role !== 'title' && !item && !(roles[i].frame && ['signer','date'].includes(role))) continue;
    // 只圈住要换的文字，排版空白和「签发人：」留在原处。
    const pair = parts.length === 2 && parts.map(p => {
      const own = b.text.slice(p.start,p.end), skip = p.role === 'issuer_person' ? /^\s*(?:会\s*签\s*人|签\s*发\s*人?)\s*[:：]\s*|^\s*/ : /^\s*/;
      const from = skip.exec(own)?.[0].length || 0;
      // 「签发人：」后面空着时，从冒号后开始填。
      return own.length === from ? [p.start+own.trimEnd().length,p.start+from] : [p.start+from,p.start+own.trimEnd().length];
    });
    if (item && item !== 'body') {
      if (item === 'doc_no' && pair && b.id === host.doc_no) bindPair(b,parts[0].role,parts[1].role,pair,true);
      else applyPick(b,line,item,picking,parts.length > 0);
      if (item === 'title') title = byId.get(host.title);
      continue;
    }
    const optional = i < head && optionalHeadKey(t);
    // 「承诺单位（盖章）____」「承诺人：」只有栏目名和空白，是签名栏，原样留着。
    if ((role === 'aux' || role === 'signer') && (signLine.test(normal(b.text)) || role === 'signer' && (emptySpot(b.text) || blankColumns(b.text) || signSpots(b.text)))) {
      Object.assign(b,{disposition:'KEEP',role:'signer'});
      continue;
    }
    if (optional) bind(b,optional,false);
    else if (i < head && role !== 'doc_no' && issuedLine(b.text)) bindIssued(b,issuedLine(b.text),closed);
    else if (role === 'red_head' || role === 'pre' && !b.cell && mastTitle.test(normal(b.text)) && result.lines[i+1]?.role === 'doc_no') {
      if (!bindMasthead(b,line,++opening <= 3) && result.lines[i+1]?.role === 'doc_no' && mastTitle.test(normal(b.text)) && !ownWords.test(normal(b.text)) && !placeholder.test(b.text)) Object.assign(b,{disposition:'KEEP',role:'red_head'});
    }
    else if (pair) {
      // 写明「签发人：」的就是签发人，前面另有几位都一样。只写着姓名、前面已经有签发人的，是会签的人。
      const second = parts[1].role, said = /^\s*(会)?\s*签/.exec(b.text.slice(parts[1].start,parts[1].end)), with2 = second === 'issuer_person' && (said ? !!said[1] : issued);
      bindPair(b,parts[0].role,with2 ? '会签人' : second,pair,role === 'doc_no');
      if (with2) b.slots.find(s => s.label === '会签人').family = 'cosigner';
      else issued ||= second === 'issuer_person';
    }
    else if (role === 'doc_no' || role === 'addressee') bind(b,role);
    else if (role === 'issuer_person') {
      // 会签的人和签发人各填各的，栏目名留下。下面接着只写姓名的几行并到上一栏，那一栏可以填几行。
      const own = /^\s*(?:会\s*签\s*人|签\s*发\s*人?)\s*[:：]\s*/.exec(b.text)?.[0] || '', from = own.length || lead(b), end = b.text.trimEnd().length;
      if (bindSigners(b)) issued ||= b.slots.some(s => s.family === 'issuer');
      else if (/^\s*签/.test(own)) { bind(b,role,true,end > from ? [from,end] : [own.trimEnd().length,b.text.length]); issued = true; }
      else if (own) {
        bindOptional(b,'会签人','issuer_person');
        Object.assign(b.slots[0],{family:'cosigner'},end > from ? {start:from,end} : {start:own.trimEnd().length,end:b.text.length});
      } else {
        const above = blocks.slice(0,blocks.indexOf(b)).findLast(x => x.role === 'issuer_person' && x.slots.length);
        joinTo(b,above,'issuer_person');
        if (above && !above.cell) above.slots.at(-1).kind = 'multi';
      }
    }
    else if (role === 'title' && !titled) {
      if (title) joinTo(b,title,'title_continuation');
      else { bind(b,'title'); title = b; }
    } else if (role === 'subtitle') {
      if (bindRow(b,/[:：][\s_]*$/.test(b.text) ? 'aux' : 'subtitle') || /[:：][\s_]*$/.test(b.text)) continue;
      // 一句话断成几行的，跟着第一行一起换掉。
      // 「——在某某大会」下一行接着写「第二次会议上」的，也是同一句。
      const told = i && at(i-1).role === 'subtitle' && /^[—–-].*(?:大会|会议|全会)$/.test(at(i-1).text.trim()) && /(?:会议?上?|报告|讲话|发言)[)）]?$/.test(t) && !/^[—–(（-]/.test(t);
      // 「在某某会上」「某某市市长　王某某」「（征求意见稿）」一行接一行的，合成一栏「题注」，可以写几行。
      const under = caption?.at === i-1 && t.length <= 60 && !/[:：]/.test(t), join = () => { const above = at(i-1); joinTo(b,under ? caption.host : above.into ? byId.get(above.into) : above,'subtitle'); if (under) { const [s] = caption.host.slots; Object.assign(s,{...slot('题注',s.start,s.end),required:false,policy:'user_only',kind:'multi'}); caption.at = i; } };
      if (told || result.lines[i].tail) { join(); continue; }
      // 标题下的日期和单位每份都会变，文末没有时才当作落款。
      // 「（征求意见稿）（2026年1月）」写着两样，整行按副标题填。「——在某某大会上」「——某某大会」说的是在哪里讲的，不是落款。
      const key = result.lines[i+1]?.tail ? '' : dateShape.test(normal(t)) && !/[)）][(（]/.test(normal(t)) ? 'date' : /(?:局|厅|委|办|会|院|校|部|处|室|公司|政府|中心|支部|大学|机关)$/.test(t) && !/^[—–-].*(?:大会|会议|全会)$/.test(t) ? 'signer' : '';
      if (key && !closing.has(key)) { bind(b,key,false,[lead(b),b.text.trimEnd().length]); closing.add(key); }
      else if (!key && !closing.has('subtitle')) { bindOptional(b,'副标题','subtitle'); closing.add('subtitle');
        // 写着「来源：」「包号：」这样带栏目名的，不并。一连六行以上的是目录、封面，不是题注。
        const next = roles.findIndex((r,j) => j > i && r.role !== 'subtitle');
        caption = /[:：]/.test(t) || (next < 0 ? roles.length : next)-i > 5 ? undefined : {host:b,at:i};
      }
      else if (under) join();
    } else if (role === 'contents') b.role = 'contents';
    else if (role === 'date') bindDay(b,line,true);
    else if (role === 'signer') bindSigner(b,line,false);
    // 版记上面打出来的一整行横线是线，不是附注。画的下划线留着等人填，照旧。
    else if (role === 'note' && typedLine.test(b.text) && !/[_＿]/.test(b.text)) Object.assign(b,{disposition:'REMOVE',gone:'line',role:'divider'});
    else if (role === 'aux' || role === 'note' && drawn(b.text) && !columnsIn(b.text,b.names)) rows.set(b,'aux');
    else if (role === 'pre') bindMark(b,rows);
    else if (role === 'note' && /^[(〔【\[](?:此处)?请?(?:加盖|盖)?(?:红色|本?单位|公司|部门|机关|学校|业务)*(?:公章|印章|盖章|签章|章):?[)〕】\]]$/.test(normal(t))) {
      // 「（公章）」是盖章的位置，每份都一样，写着具体单位的不算。「〔此处加盖红色印章〕」是写给人看的说明，不进成品。
      Object.assign(b,/此处/.test(t) ? {disposition:'REMOVE',gone:'filler',role:'note'} : {disposition:'KEEP',role:'note'});
    }
    else if (role === 'note') bind(b,'note',false);
    else if (role === 'appendix') b.role = 'appendix';
  }
  // 落款本来就有好几行的，每一处都允许填几行。
  const signed = blocks.filter(b => b.part === MAIN && !b.cell && b.disposition === 'FIELD' && b.role === 'signer');
  if (signed.length > 1) for (const b of signed) for (const s of b.slots) if (s.key === 'signer') s.kind = 'multi';
  // 来样里已经写好 {{}} 标记的，表格里的内容不当作旧正文。
  // 用户指定了正文的首尾时，中间的表格就是旧正文。
  const given = !picks.body_start && !picks.body_end && blocks.some(b => b.disposition === 'FLOW' || b.part === MAIN && b.text.includes('{{'));
  if (result.kind !== 'form' || picks.body_start?.length || picks.body_end) bindBody(blocks,lines,roles,id => ['FIELD','KEEP'].includes(manual.get(id)?.disposition));
  // 用户指定过的表格字段不算旧内容，不跟着整批清除。
  if (result.kind !== 'form') markOld(blocks,lines,roles,given,itemised,id => fieldItems.includes(picked.get(id)),remarks);
  return rows;
}
// 正文中间的表格和表格后面的正文、附件和附件里的表格，都是旧内容，做上记号 old 默认清除。用户选了逐段处理的只记 apart，留给他逐段定。
function markOld(blocks, lines, roles, given, itemised, chosen, remarks) {
  const main = blocks.filter(b => b.part === MAIN), role = new Map(lines.map((x,i) => [x.id,roles[i].role]));
  // 用表格摆放的落款不是旧正文。
  const seated = new Set(lines.filter((_,i) => roles[i].frame).map(x => x.id));
  const flow = main.findLastIndex(b => b.disposition === 'FLOW');
  // 只有签批栏目、没有其他旧文字的表格是固定格式，不算旧正文。
  const unsettled = new Set(main.filter(b => b.disposition === 'REVIEW' && b.text.trim()).map(b => b.table));
  const approvals = new Set(main.filter(b => b.readOnly && !unsettled.has(b.table)).map(b => b.table));
  // 正文后面紧跟的表格也算，到落款、附件或版记为止。
  let end = flow;
  for (let i = flow+1; flow >= 0 && !given && i < main.length; i++) {
    const b = main[i];
    // 文本框里的字不属于正文，也不隔断正文。
    if (b.box) continue;
    if (b.text.trim() && (b.cell ? imprint(b) || approvals.has(b.table) || seated.has(b.id) : role.get(b.id) !== 'body')) break;
    if (b.text.trim()) end = i;
  }
  // 来样在附件里也写了标记的，附件就是模板的一部分，不能默认清掉。
  // 正文里的表格写了标记的，那张表格留下。签批表是固定格式，不跟着清除。
  const written = b => b.given && b.role !== 'cell' || b.text.includes('{{'), marked = new Set(main.filter(b => b.table && written(b)).map(b => b.table));
  const mark = (list,old) => {
    if (old === 'appendix' && list.some(written)) return;
    for (const b of list) if (!b.box && b.disposition !== 'FLOW' && !chosen(b.id) && !written(b) && !marked.has(b.table) && !approvals.has(b.table))
      Object.assign(b,itemised.has(old+'_text') ? {apart:old} : {old},itemised.has(old+'_text') ? {} : {gone:old},b.readOnly || itemised.has(old+'_text') ? {} : {disposition:'REMOVE',drop:true});
  };
  const start = main.findIndex(b => b.role === 'appendix');
  const stop = imprintStart(main,start >= 0 ? start : Math.max(flow,0));
  // 自动目录在打开时已经去掉文字，这里只归到同一类。画着图形的那段留下图形。
  mark(main.filter(b => b.role === 'contents' || b.toc && b.drop),'contents');
  mark(main.slice(flow+1,end+1),'body');
  if (start >= 0) mark(main.slice(start,stop),'appendix');
  for (const b of remarks) b.role = 'appendix';
  mark([...remarks],'appendix');
}
const imprint = b => ['cc','print_info','copies','banji'].includes(b.role);
/** 版记排在全文最后，不属于附件。返回它从哪一段开始。 */
function imprintStart(main, start) {
  // 表格要整张都是版记才算，名单里碰巧有一行带「印发」字样的不算。
  const mixed = new Set(main.filter(b => b.table && b.text.trim() && !imprint(b)).map(b => b.table));
  // 用一整行横线字符隔开的，和排在最后单独一行的「某规字〔2026〕1号」，也是版记的。
  const ruled = b => !b.cell && typedLine.test(b.text), coded = b => !b.cell && stop === main.length && headPattern.test(b.text);
  const belongs = b => !b.text.trim() || ruled(b) || coded(b) || (b.table ? !mixed.has(b.table) : imprint(b) || b.disposition === 'REMOVE');
  let stop = main.length;
  // 抄送和印发日期之间常单独写一行印发机关。
  const between = i => { const b = main[i], above = main.slice(start+1,i).findLast(x => x.text.trim()); return stop < main.length && !b.cell && b.text.trim().length <= 30 && !/[，,。；;：:]/.test(b.text) && above?.role === 'cc'; };
  const back = () => { for (let i = stop-1; i > start && (belongs(main[i]) || between(i)); i--) if (main[i].text.trim()) stop = i; };
  back();
  // 抄送机关写了几行时，后面几行没有「抄送」字样，往前找三行以内。
  const cc = main.findLastIndex((b,i) => i > start && i < stop && b.role === 'cc' && !b.cell);
  const more = cc < 0 ? [] : main.slice(cc+1,stop).filter(b => b.text.trim() && !ruled(b));
  // 名单总有顿号或逗号，最后以句号收尾，不像名单的交给用户。抄送那一行停在逗号上的，后面一行只剩一家也是。
  const list = more.map(b => b.text).join('').trim();
  if (more.length && more.length <= 3 && /[、，,]/.test(main[cc].text.trim().slice(-1)+list) && /。$/.test(list) && more.every(b => !b.cell && b.disposition === 'REVIEW' && b.text.trim().length <= 80 && !/[；;：:！!？?]|。./.test(b.text.trim()))) {
    for (const b of more) joinTo(b,main[cc],'cc');
    stop = cc;
    back();
  }
  // 只有横线和登记号的，不是版记。
  if (!main.slice(stop).some(imprint)) return main.length;
  // 登记号说不清是谁的，不写理由。
  for (const b of main.slice(stop)) if (ruled(b) || b.disposition === 'REVIEW' && !b.cell && headPattern.test(b.text)) Object.assign(b,{disposition:'REMOVE',gone:ruled(b) ? 'line' : undefined,role:'banji',slots:[]});
  return stop;
}
/**
 * 正文区里成组的栏目：标出在开头、结尾还是中间。开头和结尾的移出正文，每次都要填；中间的移走会把正文断成两截，只标不动。
 * 用户指过正文从哪里开始、到哪里结束的，正文区里的照用户的，不再移；above 是这时紧挨在正文上面的那一组，见 columnsAbove。
 * stay 里的开头或结尾那一组留在正文里，见 recognize 里的 unnamed。
 */
function moveColumns(blocks, rows, picks, above, stay) {
  const main = blocks.filter(b => b.part === MAIN && !b.box), flows = main.filter(b => b.disposition === 'FLOW');
  if (!flows.length) return;
  const flow = flows.filter(b => b.text.trim()), before = new Map(main.map((b,i) => [b,main[i-1]]));
  const places = columnGroups(flow.map(b => ({text:b.text,heading:/^h[1-3]$/.test(b.role),listed:b.listed,gap:!before.get(b)?.text.trim()})));
  for (const [i,b] of flow.entries()) if (places[i]) b.column = places[i];
  // 单独看像签名栏的「申请人：」，在这一组里也只是一栏。
  for (const b of above) Object.assign(b,{disposition:'REVIEW',slots:[],column:'head'});
  for (const place of ['head','tail']) if (!stay.has(place)) {
    const own = main.filter(b => b.column === place && (b.disposition === 'REVIEW' || !picks[place === 'head' ? 'body_start' : 'body_end']));
    let last;
    for (const b of own) {
      // 名单折到下面几行的，跟着上一栏一起换。
      if (last && !/[:：]|\t|\s{3,}\S/.test(b.text.trim())) { joinTo(b,last,'aux'); last.folds = true; continue; }
      Object.assign(b,{disposition:'REVIEW',role:'body'});
      rows.set(b,'aux');
      last = b;
    }
    // 栏目和正文之间的空行不再算正文。
    const left = flows.filter(b => b.disposition === 'FLOW'), from = left.findIndex(b => b.text.trim()), to = left.findLastIndex(b => b.text.trim());
    for (const [i,b] of left.entries()) if (i < from || i > to) b.disposition = 'KEEP';
  }
}
/**
 * 用户确认过正文从哪一段开始，重新识别时上面那一组栏目不再是正文，要先定下来，不然会被认成主送、副标题。
 * 从正文上面往回数，整组刚好接到正文为止，中间不能有别的行，也不能有用户已经指过、改过的段落（held）。返回它们在 lines 里的位置。
 */
function columnsAbove(lines, byId, id, held) {
  const to = lines.findIndex(x => x.id === id), free = x => !x.cell && !held(x.id) && byId.get(x.id).disposition === 'REVIEW' && !byId.get(x.id).slots.length;
  let from = to;
  while (from > 0 && free(lines[from-1])) from--;
  const best = to < 0 ? 0 : from+groupAbove(lines.slice(from,to+1).map((x,i) => ({text:x.text,gap:!i || x.gap > 0})));
  return lines.slice(best,Math.max(to,0)).map((_,i) => best+i);
}
// 「大会提案工作组联系人：」「本支部联系电话：」：前面那几个字说的是哪一家、哪件事，不能留在模板里。
const contactLead = /^(?:e-?mail|[^:,。;!?]{1,20}?(?:联系人|联络人|电话|手机|邮箱|传真|联系方式)(?:及(?:联系)?(?:电话|方式))?(?:姓名|号码)?(?:\([^()]*\))?):/i;
/** 认得出是联系信息、栏目名又留不下的一行，整行换成「联系信息」来填，原文一个字都不进名称。几行各填各的。只写着名称、后面空着的不换，换掉就没有名称了，由用户定。 */
function bindContacts(blocks, skip) {
  let count = 0;
  for (const b of blocks) {
    const t = normal(b.text);
    if (b.part !== MAIN || b.cell || b.box || b.twin || b.disposition !== 'REVIEW' || b.old || b.apart || skip(b) || t.length > 80 || /[。;](?!$)|^\d/.test(t) || !contactLead.test(t) || !t.slice(t.indexOf(':')+1).replace(/[_\-—]/g,'')) continue;
    bind(b,'联系信息'+(++count > 1 ? count : ''),true,[lead(b),b.text.trimEnd().length]);
    Object.assign(b,{role:'aux'});
    b.slots[0].policy = 'user_only';
  }
}
/** 移出正文的栏目，来样里写着内容的每次都要填，不能默认空着；只留了空白和横线的，等人手写。名单折成几行的，可以填几行。 */
function requireColumns(blocks, skip) {
  for (const b of blocks) if (/^(?:head|tail)$/.test(b.column) && b.disposition === 'FIELD' && !skip(b)) for (const s of b.slots) {
    if (/[^\s_—\-:：，,、；;。.]/.test(b.text.slice(s.start,s.end))) s.required = true;
    if (b.folds && s === b.slots.at(-1)) Object.assign(s,{kind:'multi',required:true});
  }
  for (const b of blocks) delete b.folds;
}
function bindBody(blocks, lines, roles, fixed) {
  if (blocks.some(b => b.disposition === 'FLOW')) return;
  const main = blocks.filter(b => b.part === MAIN && !b.box), body = new Set(lines.filter((_,i) => roles[i].role === 'body').map(x => x.id));
  const start = main.findIndex(b => body.has(b.id) && b.disposition === 'REVIEW' && !fixed(b.id));
  if (start < 0) return;
  let end = start;
  // 正文须连续，遇到表格、已有归属或用户亲手定成字段的段落为止。中间的空行和线条一并归入。
  for (let i = start; i < main.length; i++) {
    const b = main[i];
    if (b.cell || b.readOnly || (b.text.trim() ? !body.has(b.id) || b.disposition !== 'REVIEW' || fixed(b.id) : b.slots.length)) break;
    if (b.text.trim()) end = i;
  }
  for (const b of main.slice(start,end+1)) b.disposition = 'FLOW';
}
// 识别落款后的编号附件样例。正文须有占位附件说明，整组只有编号、占位符和排版提示才可清除。
function clearAttachmentSamples(main) {
  const date = main.findLastIndex(b=>b.role==='date' && /[X×_]/.test(b.text));
  if (date < 1 || !main.some(b=>b.disposition==='FLOW' && /^\s*附件[:：]/.test(b.text) && placeholder.test(b.text))) return;
  const examples = [];
  let lines = 0;
  for (const b of main.slice(date+1)) {
    if (imprint(b)) break;
    if (!examples.length && b.role === 'note') continue;
    if (b.cell || b.slots.length) return;
    if (flowSpacer(b)) continue;
    if (b.disposition !== 'REVIEW' || ['w:txbxContent','w:pict','w:drawing','w:sectPr'].some(k=>all(b.node,k).length)) return;
    const t = b.text.replace(/\s/g,'');
    if (/^附件\d+$/.test(t)) {
      if (examples.length && lines < 2) return;
      lines = 0;
    } else {
      const sample = t.replace(/^(?:关于|[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|\d+[.．])/,'')
        .replace(/[一二三]级标题|[23]号小标宋|(?:黑体|楷体|仿宋)3号/g,'');
      if (!examples.length || !placeholder.test(sample) || !/^[X×_()（） 。]+$/.test(sample)) return;
      lines++;
    }
    examples.push(b);
  }
  if (lines >= 2) for (const b of examples) Object.assign(b,{disposition:'REMOVE',gone:'filler'});
}
/** 留在母版里的文字不能含有这些历史内容。红头是机关名称，不在此列。 */
function historicalOf(blocks) {
  const historical = new Set();
  for (const b of blocks) {
    const text = b.original ?? b.text, normalized = normal(text);
    for (const item of fingerprints(text)) historical.add(item);
    if (datePattern.test(normalized) || headPattern.test(normalized)) historical.add(normalized);
    // 红头是机关名称，签名栏和经办栏留下的只有栏目名。
    if (['red_head','form_name','aux'].includes(b.role) || b.role === 'signer' && b.disposition === 'KEEP') continue;
    let offset = 0;
    for (const span of [...b.slots,{start:text.length,end:text.length}]) {
      const beside = text.slice(offset,span.start), fixed = onlyLabels(beside,b.names) ? '' : normal(beside);
      for (const sentence of fixed.split(/[。!?;]/)) if (sentence.length >= 12) historical.add(sentence);
      offset = span.end;
    }
  }
  return historical;
}
/**
 * 识别整篇结构。base 是只含确定归属的底稿，不会被改动。
 * picks 记录用户指定的位置：每一项对应哪几段，空列表表示来样里没有。body_start 和 body_end 列出正文新包含的段落。其余段落据此重新判断。
 * whole 表示用户已确认整份就是一份公文。
 * itemised 列出用户选择逐段处理的旧内容，不再整批清除。
 * manual 是用户亲手定过的段落，edits 是用户改过的字段名称和限制，都在识别之后放回去，再统一编号。
 */
// 整张表只有一个格子、里面是好几段长文字的，是网页转存留下的框，不是数据表。正文写不进表格，要提醒用户先在 Word 里拆掉。
const boxedIn = (base, docs) => all(docs.get(MAIN),'w:tbl').some(table => {
  if (all(table,'w:tc').length !== 1) return false;
  const own = new Set(all(table,'w:p'));
  return base.filter(b => own.has(b.node) && b.text.trim().length >= 60).length >= 3;
});
// 一整行横线字符。够长的，成品里照画成一条线，见 regions.js 的 slimLines。
const typedLine = /^\s*(?:[—–―─━_＿－=-]\s*){8,}$/, strokes = /^\s*(?:[—–―─━═_＿－=~～-]\s*){4,}$/;
/**
 * 版头里一整行的横线是当线用的，不是一行字，不参加认标题。返回这几段，后面那一行算作上面有线。
 * 「甲方：」下面、连着几行的横线是等人填写的，到了正文、栏目就不再往下找。
 */
function headRules(blocks, skip) {
  const found = new Set(), main = blocks.filter(b => b.part === MAIN && !b.box && b.text.trim());
  for (const [i,b] of main.slice(0,16).entries()) {
    const t = normal(b.text), last = main[i-1];
    if (b.cell || b.disposition === 'FLOW') break;
    // 「______」六个字是还没填的份号。
    if (optionalHeadKey(b.text.trim())) continue;
    if (strokes.test(b.text)) { if (strokes.test(last?.text) || strokes.test(main[i+1]?.text)) break; if (!skip(b)) found.add(b); }
    else if (t.length >= 30 && /[,。;]/.test(t) || /^(?:[一二三四五六七八九十]+、|第[一二三四五六七八九十]+[章条])/.test(t) || /:/.test(t) && !headPattern.test(b.text) && !/^(?:签发人|会签人|签发|会签)/.test(t)) break;
  }
  // 上面有字、够长的，成品里照画；别的留给用户决定。
  for (const b of found) if (b !== main[0] && typedLine.test(b.text)) Object.assign(b,{disposition:'REMOVE',gone:'line',role:'divider'});
  return found;
}
export function recognize(base, docs, { picks = {}, whole = false, itemised = new Set(), manual = new Map(), edits, stay = new Set() } = {}) {
  // given 是来样里写明的字段标记和表格栏目，字段旁边的文字由来样自己负责。
  // 从这里到最后换回全文为止，太长的段落只看两头。
  const blocks = brief(base.map(b => ({...b,slots:b.slots.map(s => ({...s})),...(b.slots.length ? {given:true} : {})})));
  const styles = new Map(all(docs.get('word/styles.xml'),'w:style').map(n => [n.attrs['w:styleId'],n]));
  const formatter = createFormatter(docs.get('word/styles.xml')), byId = new Map(blocks.map(b => [b.id,b])), fixed = {};
  bindKnown(blocks,styles,formatter);
  // 来样里已经写好字段标记的，按标记来，没写的不再追问。
  const tagged = base.some(b => b.slots.length && b.role !== 'cell' || b.disposition === 'FLOW');
  const picked = pickedRoles(picks), holds = (id,item) => byId.get(id)?.slots.some(s => s.key === item), marked = new Set();
  const picking = { picks, host:Object.fromEntries(['title','doc_no','addressee'].filter(k => picks[k]?.length).map(k => [k,(k === 'doc_no' && picks[k].find(id => headPattern.exec(byId.get(id).text)?.[2])) || picks[k].find(id => holds(id,k)) || picks[k][0]])) };
  // 用户指定了正文的首尾时，来样里标好的正文区也照指定的来。
  if (picks.body_start || picks.body_end) for (const b of blocks) if (b.disposition === 'FLOW') { marked.add(b.id); b.disposition = 'REVIEW'; }
  for (const b of blocks) {
    // 用户指定过的段落先退回待定，再按指定的身份归类。原来就写明是这一项的不动。
    const item = picked.get(b.id);
    if (!item || holds(b.id,item) && (picking.host[item] ?? b.id) === b.id) continue;
    Object.assign(b,{disposition:'REVIEW',slots:[],given:false});
    if (b.cell || b.box) applyPick(b,{},item,picking);
  }
  release(blocks,picks);
  // 控件明确标出的空标题位置，优先于按版式猜标题。
  const place = !picks.title && !blocks.some(b => b.part === MAIN && b.slots.some(s => s.key === 'title')) &&
    blocks.find(b => b.part === MAIN && !b.box && b.node.titlePlace && !b.cell && !b.slots.length && !b.text.trim());
  if (place) bind(place,'title');
  const rules = headRules(blocks,b => b.disposition !== 'REVIEW' || b.slots.length || picked.has(b.id) || manual.has(b.id)), under = new Set();
  for (const b of rules) { const next = blocks.slice(blocks.indexOf(b)+1).find(x => x.part === MAIN && !x.box && x.text.trim()); if (next) under.add(next.id); }
  const lines = describeLines(blocks.filter(b => !rules.has(b)).map(b => b === place ? {...b,text:'标题'} : b),docs).map(l => under.has(l.id) ? {...l,rule:true} : l).map(l => { const b = byId.get(l.id); return b.numbering === 'auto' || b.table ? {...l,...(b.numbering === 'auto' ? {auto:true} : {}),...(b.table ? {table:b.table} : {})} : l; });
  // 记下紧跟在旧目录后面的那一行。
  for (let i = 0, behind = false; i < blocks.length; i++) {
    if (blocks[i].toc) behind = true;
    else if (behind && blocks[i].text.trim()) {
      const next = lines.find(l => l.id === blocks[i].id);
      if (next) next.behind = true;
      behind = false;
    }
  }
  bindPrint(blocks,lines,byId,picked);
  bindCopies(blocks,b => picked.has(b.id));
  const only = allowed(lines,picks);
  // 单位和日期同在一行，用户只指了日期时，前面的单位仍是落款。
  if (!picks.signer) for (const id of picks.date || []) if (unitFront(byId.get(id).text)) picked.set(id,'signer');
  for (const [i,line] of lines.entries()) {
    const role = picked.get(line.id) || settledRole(byId.get(line.id)) || marked.has(line.id) && only.body.has(i) && 'body';
    if (role) fixed[i] = role;
  }
  const above = picks.body_start?.length ? columnsAbove(lines,byId,picks.body_start[0],id => picked.has(id) && picked.get(id) !== 'body' || manual.has(id)) : [];
  for (const i of above) fixed[i] ??= 'aux';
  const result = outline(lines,{pins:fixed,only,settled:new Set(Object.keys(picks)),whole,marked:base.some(b => b.text.includes('{{')),titled:blocks.some(b => b.part === MAIN && b.slots.some(s => s.key === 'title'))});
  // 只写着 {{正文}} 的段落，正文不在这里时就没有用了。
  for (const [i,line] of lines.entries()) if (marked.has(line.id) && !only.body.has(i) && /^\s*\{\{[^{}]*\}\}\s*$/.test(byId.get(line.id).text)) Object.assign(byId.get(line.id),{disposition:'REMOVE',gone:'filler'});
  for (const [i,f] of result.lines.entries()) if (f.listed) byId.get(lines[i].id).listed = true;
  const rows = apply(blocks,lines,result,itemised,picked,picking,manual);
  numberLevels(blocks.filter(b => b.part === MAIN && !b.box && b.text.trim()),docs);
  moveColumns(blocks,rows,picks,above.map(i => byId.get(lines[i].id)),stay);
  bindHead(blocks,formatter);
  joinMasthead(blocks,formatter);
  release(blocks,picks);
  for (const b of blocks) if (manual.has(b.id)) { const own = copied(manual.get(b.id)); full([b],spaces); Object.assign(b,own,{gone:own.disposition === 'REMOVE' ? 'user' : undefined,slots:inPlace(own.slots)}); brief([b]); }
  single(blocks,manual);
  settleNames(blocks,manual,rows);
  joinNotes(blocks,manual);
  requireColumns(blocks,b => manual.has(b.id));
  bindContacts(blocks,b => manual.has(b.id));
  // 一组里有一栏认不出名称的，移出去这一栏就没了，整组留在正文里跟着重写。用户指明正文在这一组下面的，照用户的。
  const unnamed = ['head','tail'].filter(place => !stay.has(place) && !(place === 'head' && above.length) && blocks.some(b => b.column === place && b.disposition === 'REVIEW' && !manual.has(b.id)));
  if (unnamed.length) return recognize(base,docs,{picks,whole,itemised,manual,edits,stay:new Set([...stay,...unnamed])});
  bindCopies(blocks,b => picked.has(b.id) || manual.has(b.id));
  joinList(blocks,manual);
  keepPaste(blocks,manual);
  // 要原样留下的字，得看过全文。太长的一段中间还有没看见的字、又不在要填的地方里的，由用户定。
  for (const b of blocks) if (['KEEP','FIELD'].includes(b.disposition) && !b.readOnly && !manual.has(b.id) && !picked.has(b.id) && unseen(b)) b.disposition = 'REVIEW';
  // 来样写好的标记、控件，旁边留着说不清的字，整段先不要，由用户看过再定。用户指着这一段说是哪一项的，已经看过了。
  for (const b of blocks) if (b.given && b.role !== 'cell' && b.disposition === 'FIELD' && !manual.has(b.id) && !picked.has(b.id) && unsure(besideOf(b),b.names).length) b.disposition = 'REVIEW';
  harmonize(blocks,edits);
  leaveBlank(blocks,manual);
  clearAttachmentSamples(blocks.filter(b => b.part === MAIN && !b.box));
  full(blocks,spaces);
  // 理由只跟着清掉的段落走，后来又留下、改成字段的不带。
  for (const b of blocks) if (b.disposition !== 'REMOVE' || !b.gone) delete b.gone;
  const isTitle = b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title');
  const titled = blocks.find(b => b.part === MAIN && isTitle(b)) || blocks.find(isTitle);
  const title = blocks.filter(b => b === titled || continued(b) === 'title').map(b => b.text.trim()).join('');
  const content = blocks.filter(b => b.part === MAIN && b.text.trim());
  const docType = inferType(title,content.filter(b => !b.cell && !b.box),content.findLast(b => ['red_head','form_name'].includes(b.role))?.text || '');
  const outside = !!titled && (titled === place || !lines.some(x => x.id === titled.id));
  const doubts = result.doubts.filter(d => !(outside && d.item === 'title') && !(tagged && !d.lines.length))
    // 用户看不到行号，改成引用原文。
    .map(d => ({...d,reason:d.reason.replace(/第 (\d+) 行/g,(_,n) => quote(lines[n-1].text))}));
  if ((['multiple','other','unsure'].includes(result.kind) && !tagged || result.nature) && !doubts.some(d => d.item === 'kind')) {
    doubts.push({item:'kind',lines:[],alternatives:[],reason:'不确定这份文件是不是一份完整的公文'});
  }
  return { blocks, docType, historical:historicalOf(blocks), structure:{ kind:result.kind, ...(result.nature ? {nature:result.nature} : {}), ...(result.kind === 'form' && boxedIn(base,docs) ? {boxedIn:true} : {}), tagged, outside, margins:result.margins, doubts:byBlock(doubts,lines) } };
}
const fieldItems = ['title','doc_no','addressee','signer','date'];
// 同一段被指定成几项时，后写的为准。落款和日期可以同在一行，按落款处理时再分开。
function pickedRoles(picks) {
  const roles = new Map();
  for (const item of ['body_start','body_end','appendix','date','signer','addressee','doc_no','title']) {
    for (const id of picks[item] || []) roles.set(id,item.startsWith('body_') ? 'body' : item);
  }
  return roles;
}
// 指定过的项只能落在指定的行，正文不能越过指定的首尾。
function allowed(lines, picks) {
  const only = {}, at = new Map(lines.map((x,i) => [x.id,i])), rows = item => picks[item].map(id => at.get(id)).filter(i => i !== undefined);
  for (const item of fieldItems) if (picks[item]) only[item] = new Set(rows(item));
  if (picks.appendix) { const [from = Infinity] = rows('appendix'); only.appendix = { has:i => i >= from }; }
  // body_start 是空列表时，来样里没有正文。
  const from = picks.body_start ? Math.min(...rows('body_start')) : 0, to = picks.body_end ? Math.max(...rows('body_end')) : Infinity;
  if (picks.body_start || picks.body_end) only.body = { has:i => i >= from && i <= to };
  // 附件在正文后面，不会排到指定的正文开头之前。
  if (picks.body_start?.length && !picks.appendix) only.appendix = { has:i => i > from };
  return only;
}
const quote = text => { const t = text.replace(/\s+/g,' ').trim(); return '「'+(t.length > 18 ? t.slice(0,18)+'…' : t)+'」'; };
const byBlock = (doubts,lines) => doubts.map(d => ({ ...d, lines:d.lines.map(i => lines[i].id),
  alternatives:d.alternatives.map(({pins,at,...rest}) => ({ ...rest, pins:Object.fromEntries(Object.entries(pins).map(([i,role]) => [lines[i].id,role])), ...(at ? {at:at.map(i => lines[i].id)} : {}) })) }));
/** 按当前归属再独立检查一遍。用户改过归属后也用它复核。 */
export function recheck({ blocks, docs, structure }) {
  if (structure.kind === 'form') return [];
  const lines = describeLines(briefly(blocks),docs), start = blocks.find(b => b.disposition === 'FLOW' && b.text.trim())?.id, led = blocks.some(b => b.column === 'head' && b.disposition !== 'FLOW');
  // 上面刚移出去一组栏目的，正文第一行居中写着「议定事项」也不是标题，写着「某某：」也不是主送。
  const settled = d => led && ['body_start','addressee'].includes(d.item) && d.alternatives.length && d.alternatives.every(a => Object.keys(a.pins).every(id => id === start));
  return byBlock(checkStructure(blocks,lines),lines).filter(d => !settled(d) && !(structure.outside && d.item === 'title') && !(structure.tagged && !d.lines.length && !(d.points < 0)));
}
