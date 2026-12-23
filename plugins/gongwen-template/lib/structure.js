import { child, all, walk, textOf } from './xml.js';
import { MAIN, bind, bindPair, datePattern, dateShape, fieldBlock, fingerprints, flowSpacer, headPattern, normal, optionalHeadKey, placeholder } from './blocks.js';
import { createFormatter, describeLines } from './format.js';
import { checkStructure } from './checks.js';
import { outline } from './outline.js';
import { startsWithSurname } from './person.js';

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
export function pageNumber(b) {
  if (b.slots.length) return false;
  // sanitize 已限定域类型。只忽略完整页码域的结果，独立文本框另行判定。
  let found = false, depth = 0, outside = '', cached = '';
  walk(b.node,n => {
    if (n !== b.node && n.name === 'w:p') return false;
    if (n.name === 'w:fldSimple') { found = true; cached += textOf(n); return false; }
    if (n.name === 'w:instrText') found = true;
    if (n.name === 'w:fldChar') {
      const type = n.attrs['w:fldCharType'];
      if (type === 'begin') depth++;
      if (type === 'end' && depth) depth--;
    }
    if (n.name === 'w:t') { if (depth) cached += textOf(n); else outside += textOf(n); }
  });
  // 页码域里存着上次的显示结果，混入其他文字时交给用户核对。
  if (found && !/^[\dIVXLCivxlc—\-–－\s]*$/.test(cached)) return false;
  if (found) return !depth && /^[—\-–－\s第页共/\d·.]*$/.test(outside);
  return /^[—\-–－\s]*\d+[—\-–－\s]*$/.test(b.text) || /^第?\d+页(?:共\d+页)?$/.test(b.text.replace(/\s+/g,''));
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
// 红头会作为固定文字留在母版里，只有版式和文字都像机关名称时才自动保留，其余交给用户。
// opening 表示还在版头位置，short 表示字号不大的机关名称也算。
function bindMasthead(b, {align,red,size}, opening, short = opening) {
  const t = b.box ? b.text.replace(/\s/g,'') : b.text.trim();
  // 带数字的多半是日期或期号，两三个字又以姓氏开头的可能是人名。
  const name = t.replace(/\s/g,''), person = name.length <= 3 && startsWithSurname(name) && !/[报要刊讯告函令电件]$/.test(name);
  if (person || /[\d，,。；;！？!?:：]|^(?:请|各|根据|关于|为|经)|盖章|公章|签字|签名|签章/.test(t) || b.box && !(red && (size >= 18 || align === 'center' || align === 'distribute'))) return false;
  const masthead = opening && t.length <= 40 && red && size >= 28 && (align === 'center' || align === 'distribute');
  const titleLine = align === 'center' && size >= 20 && !red;
  const small = short && t.length <= (b.box ? 30 : 40) && !titleLine &&
    (/文件$/.test(t) || (red && /(?:政府|办公室|委员会|学院|大学|公司|中心|厅|局|院|办|署|部)$/.test(t)));
  if (!masthead && !small) return false;
  if (placeholder.test(t) || (b.box && /[X×_]/.test(t))) bind(b,'red_head');
  else Object.assign(b,{disposition:'KEEP',role:'red_head'});
  return true;
}
const formTitle = /(?:发文稿纸|发文审批单|审批单|签发单|请示报告卡片|审批表|登记表|处理单|呈批表|会签单)$/;
// 有固定写法、一看便知的段落。其余交给整篇识别。
function bindKnown(blocks, styles, formatter) {
  const hasPlaceholders = blocks.some(b => b.part === MAIN && !b.box && placeholder.test(b.text));
  let afterCc = false, opening = true, position = 0;
  for (const b of blocks) {
    const t = b.text.trim();
    if (b.part !== MAIN) {
      if (b.readOnly || b.role === 'label') continue;
      const optional = b.disposition === 'REVIEW' && b.part.startsWith('word/header') && optionalHeadKey(t);
      if (optional) bind(b,optional,false);
      else if (!b.slots.length && pageNumber(b)) Object.assign(b,{disposition:'KEEP',role:'page'});
      continue;
    }
    // 版头在最前面，遇到长段文字、普通标题或过了开头几行就不再认红头。
    if (t && !b.box && (++position > 12 || t.length > 60 || /^(?:关于|各)/.test(t))) opening = false;
    if (!t || b.readOnly || b.role === 'label') continue;
    describeHeading(b,styles);
    if (b.box || b.slots.length || b.disposition === 'FLOW') continue;
    const issuer = /^\s*签发人[:：]\s*(\S.*?)\s*$/d.exec(b.text), open = b.disposition === 'REVIEW';
    if (issuer && open) bind(b,'issuer_person',true,issuer.indices[1]);
    else if (/^[（(]\s*联系人[:：]/.test(t)) bind(b,'note',false);
    else if (/^[（(]?此页无正文[）)]?[。]?$/.test(t)) b.disposition = 'REMOVE';
    else if (/^(?:抄送|抄报|送)[:：]/.test(t) || /^[（(](?:抄送|抄报)[:：].*[）)]$/.test(t)) {
      // 「抄报」和写在括号里的，只替换冒号之后的机关名称。抄报和抄送分开填写。
      const upward = /^[（(]?抄报/.test(t), inside = /^[（(]/.test(t);
      if (upward || inside) {
        const start = b.text.search(/[:：]/)+1, value = b.text.slice(start).replace(inside ? /\s*[）)]\s*$/ : /[。.\s]*$/,'');
        bind(b,upward ? '抄报' : 'cc',false,[start+value.length-value.trimStart().length,start+value.length]);
        b.role = 'cc';
      } else bind(b,'cc',false);
      afterCc = true;
      continue;
    } else if (afterCc && /^[X×_、，,。\s]+$/.test(t)) {
      b.disposition = 'REMOVE';
      continue;
    } else if (/印发$/.test(t) && !/关于印发$/.test(t) && t.length <= 60) {
      // 旧范文表格里仅有机关名的印记仍按原规则清除。
      if (!b.cell || afterCc || hasPlaceholders || /日\s*印发$/.test(t)) bind(b,'print_info',false);
    } else if (/^[（(]共印[\dX×_]+份[）)]$/.test(t)) b.disposition = 'REMOVE';
    else if (open && !b.cell && !optionalHeadKey(t) && !headPattern.test(t) && bindMasthead(b,formatter.paragraph(b.node),opening,false)) continue;
    else if (open && /^(?:center|distribute)$/.test(formatter.paragraph(b.node).align) && formTitle.test(t.replace(/\s/g,'')) && !/[X×_]/.test(t)) {
      Object.assign(b,{disposition:'KEEP',role:'red_head'});
    }
    afterCc = false;
  }
}
/** 标题之前的文本框和表格里也可能有红头、文号和密级。只看开头 12 段，标题之后的不算版头。 */
function bindHead(blocks, formatter) {
  let position = 0;
  for (const b of blocks) {
    if (b.part !== MAIN || !b.text.trim()) continue;
    if (++position > 12 || b.disposition === 'FLOW' || b.slots.some(s => s.key === 'title')) return;
    if (b.disposition !== 'REVIEW' || b.readOnly || !b.cell && !b.box) continue;
    const optional = !b.box && optionalHeadKey(b.text.trim()), number = !b.box && headPattern.exec(b.text);
    if (optional) bind(b,optional,false);
    else if (number?.[2]) bindPair(b,'doc_no','issuer_person',number.indices.slice(1),true);
    else if (number) bind(b,'doc_no');
    else bindMasthead(b,formatter.paragraph(b.node),true,b.box);
  }
}
// 已经定下来的段落告诉识别核心，不再重新判断。
const known = { title:'title', doc_no:'doc_no', issuer_person:'issuer_person', addressee:'addressee', signer:'signer', date:'date',
  note:'note', cc:'imprint', print_info:'imprint', red_head:'red_head', copy_no:'pre', secret_level:'pre', urgency:'pre' };
function settledRole(b) {
  if (b.disposition === 'FLOW') return 'body';
  if (b.disposition === 'FIELD') return known[b.role === 'cc' ? 'cc' : b.slots[0].key] || 'unknown';
  if (b.disposition === 'REVIEW') return null;
  return b.role === 'red_head' ? 'red_head' : b.role === 'banji' ? 'imprint' : 'unknown';
}
const lead = b => /^\s*/.exec(b.text)[0].length;
/** 落款和日期：靠右、用空格推到右边或本来就是占位符的，允许用户留空。 */
function bindClosing(b, line, role) {
  const optional = line.align === 'right' || lead(b) >= 6 || /[X×_*○]/.test(b.text) || !/\d/.test(b.text) && role === 'date';
  // 「日期：」留在原处，只换后面的内容。
  const label = role === 'date' && /^\s*(?:日\s*期|时\s*间)\s*[:：]/.exec(b.text)?.[0].length || 0, value = b.text.slice(label);
  // 冒号后面空着时，整段空白都用来填写。
  bind(b,role,!optional,value.trim() ? [label+value.length-value.trimStart().length,b.text.trimEnd().length] : [label,b.text.length]);
}
// 栏目名会留在母版里，只认通用的词。「王五联系电话：」带着姓名，交给用户决定。
const columnName = new RegExp('^(?:'+[
  '单位','部门','科室','机构','企业','公司','项目','办公','值班','业务','技术','服务','咨询','监督','举报','会议',
  '承办','经办','主办','协办','负责','联系','报送','报告','填报','填表','审核','审批','签发','校对','拟稿','编辑','主编','编印','编发','承诺','申请','申报','报考','报名','推荐','确认',
  '法定','代表','紧急','直系亲属','主要','分管','本人','人员','人','姓名','名称','全称','职务','职称','身份','证件',
  '电话','手机','固话','传真','邮箱','电子','邮件','邮编','邮政','编码','地址','地点','时间','日期','方式','号码','号','证','账号','账户','户名','开户','银行',
  '类别','类型','密级','份号','编号','序号','文号','期号','出席','列席','请假','缺席','参会','参加','主持','记录','发送','主送','抄送','备注','页数','份数','性别','岗位','专业','学号',
  '院','校','系','部','处','科','室','及','和','与','或','的','[、/()]'].join('|')+')+$');
// 「联系人：张三」「类别：A」只留栏目名，后面的内容每次由用户填写。
function bindColumn(b, role) {
  const m = /^\s*([^:：]{2,14})[:：](?:\s*(\S.*?)\s*|(\s*))$/d.exec(b.text), label = m?.[1].replace(/\s/g,'');
  if (!label || !columnName.test(normal(label))) return;
  const [start,end] = m.indices[2] || m.indices[3];
  // 冒号后什么都没有，就是固定的栏目名。
  if (start === end) return void Object.assign(b,{disposition:'KEEP',role});
  Object.assign(b,fieldBlock(b,label),{role});
  Object.assign(b.slots[0],{start,end,required:false,policy:'user_only'});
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
// 标题前单独一行的「附件3」和规范性文件登记号。
function bindMark(b) {
  const t = b.text.trim();
  if (/^附件\s*[\d一二三四五六七八九十]*[:：]?$/.test(t)) bindOptional(b,'附件序号','pre');
  else if (/^[A-Z]{2,6}-?\d{4}-?\d{5,}$/.test(t)) bindOptional(b,'文件登记号','pre');
  else bindColumn(b,'pre');
}
// 签名栏只认通用的栏目词。「某某公司（盖章）」「王五（签字）」带着具体名称，要当字段换掉，不能留在母版里。
const signWords = '(?:法定|授权|单位|部门|机构|企业|公司|学院|学校|党组织|院|校|系|部|主管|主要|全称|名称|姓名|领导|代表|负责|承诺|申请|申报|推荐|确认|移交|接收|报考|报名|应征|参选|投标|报价|代办|经办|审核|人员?|本人|家长|甲方|乙方|手写|或|[/、]|\\((?:印刷体|身份证号|主要负责人|直系亲属|承租方|甲方|乙方)?\\))*';
const signMark = '(?:\\((?:主要负责人|负责人|承租方|手|亲笔)?(?:签字|签名|签章|盖章|公章|签)\\)|签字|手签|签名|签章|盖章|公章)';
const signLine = new RegExp('^'+signWords+'(?:'+signMark+'|(?:承诺|申请|确认)人):?_*(?:'+signWords+signMark+':?_*)?(?:日期:年月日)?$');
function apply(blocks, lines, result, itemised) {
  const byId = new Map(blocks.map(b => [b.id,b])), at = i => byId.get(lines[i].id);
  const roles = result.lines, open = i => at(i).disposition === 'REVIEW' && !at(i).slots.length;
  // 标题可能已写在正文的文本框、表格或空的控件里，那时不再另找。
  const titled = blocks.some(b => b.part === MAIN && b.slots.some(s => s.key === 'title'));
  const closing = new Set(roles.flatMap(r => [r.role,...r.parts.map(p => p.role)]).filter(r => ['signer','date'].includes(r)));
  // 份号、密级、紧急程度只在标题之前，没有标题时看正文之前。
  const first = role => roles.findIndex((r,i) => r.role === role && !optionalHeadKey(at(i).text.trim()));
  const head = [first('title'),first('body')].find(i => i >= 0) ?? 0;
  const closed = roles.some((r,i) => i > head && [r.role,...r.parts.map(p => p.role)].includes('signer'));
  let title = titled, signers = 0, opening = 0;
  for (const [i,line] of lines.entries()) {
    if (!open(i)) continue;
    const b = at(i), {parts} = roles[i], t = b.text.trim();
    // 「某某公司（盖章）」是落款，不是经办栏。
    const role = roles[i].role === 'aux' && new RegExp(signMark+'$').test(normal(t)) && !/[:：]/.test(t) ? 'signer' : roles[i].role;
    if (line.cell && role !== 'title') continue;
    // 只圈住要换的文字，排版空白和「签发人：」留在原处。
    const pair = parts.length === 2 && parts.map(p => {
      const own = b.text.slice(p.start,p.end), skip = p.role === 'issuer_person' ? /^\s*签\s*发\s*人\s*[:：]\s*/ : /^\s*/;
      const from = skip.exec(own)?.[0].length || 0;
      // 「签发人：」后面空着时，从冒号后开始填。
      return own.length === from ? [p.start+own.trimEnd().length,p.start+from] : [p.start+from,p.start+own.trimEnd().length];
    });
    const optional = i < head && optionalHeadKey(t);
    // 「承诺单位（盖章）____」「承诺人：」只有栏目名和空白，是签名栏，原样留着。
    if ((role === 'aux' || role === 'signer') && signLine.test(normal(b.text))) {
      Object.assign(b,{disposition:'KEEP',role:'signer'});
      continue;
    }
    if (optional) bind(b,optional,false);
    else if (i < head && role !== 'doc_no' && issuedLine(b.text)) bindIssued(b,issuedLine(b.text),closed);
    else if (role === 'red_head') bindMasthead(b,line,++opening <= 3);
    else if (pair) bindPair(b,parts[0].role,parts[1].role,pair,role === 'doc_no');
    else if (role === 'doc_no' || role === 'addressee') bind(b,role);
    else if (role === 'issuer_person') bind(b,role);
    else if (role === 'title' && !titled) {
      if (title) Object.assign(b,{disposition:'REMOVE',role:'title_continuation'});
      else bind(b,'title');
      title = true;
    } else if (role === 'subtitle') {
      // 标题下的日期和单位每份都会变，文末没有时才当作落款。
      const key = dateShape.test(normal(t)) ? 'date' : /(?:局|厅|委|办|会|院|校|部|处|室|公司|政府|中心|支部|大学|机关)$/.test(t) ? 'signer' : '';
      if (key && !closing.has(key)) { bind(b,key,false,[lead(b),b.text.trimEnd().length]); closing.add(key); }
      else if (!key && !closing.has('subtitle')) { bindOptional(b,'副标题','subtitle'); closing.add('subtitle'); }
    } else if (role === 'signer' && signers++) {
      bindOptional(b,'落款机关'+signers,'signer');
    } else if (role === 'signer' || role === 'date') bindClosing(b,line,role);
    else if (role === 'aux') bindColumn(b,'aux');
    else if (role === 'pre') bindMark(b);
    else if (role === 'note') bind(b,'note',false);
    else if (role === 'appendix') b.role = 'appendix';
  }
  if (result.kind !== 'form') {
    // 来样里已经写好 {{}} 标记的，表格里的内容不当作旧正文。
    const given = blocks.some(b => b.disposition === 'FLOW' || b.part === MAIN && b.text.includes('{{'));
    bindBody(blocks,lines,roles);
    markOld(blocks,lines,roles,given,itemised);
  }
}
// 正文中间的表格和表格后面的正文、附件和附件里的表格，都是旧内容。先做上记号，由用户决定整批清除还是逐段处理。
function markOld(blocks, lines, roles, given, itemised) {
  const main = blocks.filter(b => b.part === MAIN), role = new Map(lines.map((x,i) => [x.id,roles[i].role]));
  const flow = main.findLastIndex(b => b.disposition === 'FLOW');
  // 只有签批栏目、没有其他旧文字的表格是固定格式，不算旧正文。
  const unsettled = new Set(main.filter(b => b.disposition === 'REVIEW' && b.text.trim()).map(b => b.table));
  const approvals = new Set(main.filter(b => b.readOnly && !unsettled.has(b.table)).map(b => b.table));
  // 正文后面紧跟的表格也算，到落款、附件或版记为止。
  let end = flow;
  for (let i = flow+1; flow >= 0 && !given && i < main.length; i++) {
    const b = main[i];
    if (b.text.trim() && (b.cell ? imprint(b) || approvals.has(b.table) : role.get(b.id) !== 'body')) break;
    if (b.text.trim()) end = i;
  }
  // was 记下原来的归属，用户选择逐段处理时放回去。
  const mark = (list,old) => { for (const b of list) if (!b.box && b.disposition !== 'FLOW') Object.assign(b,{old},b.readOnly ? {} : {was:b.disposition,disposition:'REVIEW'}); };
  if (!itemised.has('body_text')) mark(main.slice(flow+1,end+1),'body');
  const start = main.findIndex(b => b.role === 'appendix');
  const stop = imprintStart(main,start >= 0 ? start : Math.max(flow,0));
  if (start >= 0 && !itemised.has('appendix_text')) mark(main.slice(start,stop),'appendix');
}
const imprint = b => ['cc','print_info','banji'].includes(b.role);
/** 版记排在全文最后，不属于附件。返回它从哪一段开始。 */
function imprintStart(main, start) {
  // 末尾的「（共印10份）」也是版记的一部分。
  // 表格要整张都是版记才算，名单里碰巧有一行带「印发」字样的不算。
  const mixed = new Set(main.filter(b => b.table && b.text.trim() && !imprint(b)).map(b => b.table));
  const belongs = b => !b.text.trim() || (b.table ? !mixed.has(b.table) : imprint(b) || b.disposition === 'REMOVE');
  let stop = main.length;
  const back = () => { for (let i = stop-1; i > start && belongs(main[i]); i--) if (main[i].text.trim()) stop = i; };
  back();
  // 抄送机关写了几行时，后面几行没有「抄送」字样，往前找三行以内。
  const cc = main.findLastIndex((b,i) => i > start && i < stop && b.role === 'cc' && !b.cell);
  const more = cc < 0 ? [] : main.slice(cc+1,stop).filter(b => b.text.trim());
  // 名单总有顿号或逗号，最后以句号收尾，不像名单的交给用户。
  const list = more.map(b => b.text).join('').trim();
  if (more.length && more.length <= 3 && /[、，,]/.test(list) && /。$/.test(list) && more.every(b => !b.cell && b.disposition === 'REVIEW' && b.text.trim().length <= 80 && !/[；;：:！!？?]|。./.test(b.text.trim()))) {
    for (const b of more) Object.assign(b,{disposition:'REMOVE',role:'cc'});
    stop = cc;
    back();
  }
  return stop;
}
function bindBody(blocks, lines, roles) {
  if (blocks.some(b => b.disposition === 'FLOW')) return;
  const main = blocks.filter(b => b.part === MAIN && !b.box), body = new Set(lines.filter((_,i) => roles[i].role === 'body').map(x => x.id));
  const start = main.findIndex(b => body.has(b.id) && b.disposition === 'REVIEW');
  if (start < 0) return;
  let end = start;
  // 正文须连续，遇到表格或已有归属的段落为止。中间的空行和线条一并归入。
  for (let i = start; i < main.length; i++) {
    const b = main[i];
    if (b.cell || b.readOnly || (b.text.trim() ? !body.has(b.id) || b.disposition !== 'REVIEW' : b.slots.length)) break;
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
    if (['cc','print_info','banji'].includes(b.role)) break;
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
  if (lines >= 2) for (const b of examples) b.disposition = 'REMOVE';
}
/** 留在母版里的文字不能含有这些历史内容。红头是机关名称，不在此列。 */
function historicalOf(blocks) {
  const historical = new Set();
  for (const b of blocks) {
    const text = b.original ?? b.text, normalized = normal(text);
    for (const item of fingerprints(text)) historical.add(item);
    if (datePattern.test(normalized) || headPattern.test(normalized)) historical.add(normalized);
    // 红头是机关名称，签名栏和经办栏留下的只有栏目名。
    if (['red_head','aux'].includes(b.role) || b.role === 'signer' && b.disposition === 'KEEP') continue;
    let offset = 0;
    for (const span of [...b.slots,{start:text.length,end:text.length}]) {
      const fixed = normal(text.slice(offset,span.start));
      for (const sentence of fixed.split(/[。!?;]/)) if (sentence.length >= 12) historical.add(sentence);
      offset = span.end;
    }
  }
  // 红头本来就要留在母版里，别处再写一遍同样的机关名称不算残留。日期、文号等仍然不放过。
  const kept = blocks.filter(b => b.role === 'red_head' && b.disposition === 'KEEP').map(b => normal(b.text));
  for (const item of historical) if (!fingerprints(item).length && !datePattern.test(item) && kept.some(t => t.includes(item))) historical.delete(item);
  return historical;
}
/**
 * 识别整篇结构。base 是只含确定归属的底稿，不会被改动。
 * pins 以段落编号记录用户点选的身份，其余段落据此重新判断。whole 表示用户已确认整份就是一份公文。
 * itemised 列出用户选择逐段处理的旧内容，不再整批做记号。
 */
export function recognize(base, docs, { pins = {}, whole = false, itemised = new Set() } = {}) {
  const blocks = base.map(b => ({...b,slots:b.slots.map(s => ({...s}))}));
  const styles = new Map(all(docs.get('word/styles.xml'),'w:style').map(n => [n.attrs['w:styleId'],n]));
  const formatter = createFormatter(docs.get('word/styles.xml')), byId = new Map(blocks.map(b => [b.id,b])), fixed = {};
  bindKnown(blocks,styles,formatter);
  // 来样里已经写好字段标记的，按标记来，没写的不再追问。
  const tagged = base.some(b => b.slots.length && b.role !== 'cell' || b.disposition === 'FLOW');
  // 控件明确标出的空标题位置，优先于按版式猜标题。
  const place = !blocks.some(b => b.part === MAIN && b.slots.some(s => s.key === 'title')) &&
    blocks.find(b => b.part === MAIN && !b.box && b.node.titlePlace && !b.cell && !b.slots.length && !b.text.trim());
  if (place) bind(place,'title');
  const lines = describeLines(blocks.map(b => b === place ? {...b,text:'标题'} : b),docs);
  for (const [i,line] of lines.entries()) {
    const b = byId.get(line.id);
    // 用户点选过的段落先退回待定，再按点选的身份归类。
    if (pins[line.id] && !base.find(x => x.id === line.id).slots.length) Object.assign(b,{disposition:'REVIEW',slots:[]});
    const role = pins[line.id] || settledRole(b);
    if (role) fixed[i] = role;
  }
  const result = outline(lines,{pins:fixed,whole,titled:blocks.some(b => b.part === MAIN && b.slots.some(s => s.key === 'title'))});
  apply(blocks,lines,result,itemised);
  bindHead(blocks,formatter);
  clearAttachmentSamples(blocks.filter(b => b.part === MAIN && !b.box));
  const isTitle = b => b.disposition === 'FIELD' && b.slots.some(s => s.key === 'title');
  const titled = blocks.find(b => b.part === MAIN && isTitle(b)) || blocks.find(isTitle);
  const title = blocks.filter(b => b === titled || b.role === 'title_continuation').map(b => b.text.trim()).join('');
  const content = blocks.filter(b => b.part === MAIN && b.text.trim());
  const docType = inferType(title,content.filter(b => !b.cell && !b.box),content.findLast(b => b.role === 'red_head')?.text || '');
  const outside = !!titled && (titled === place || !lines.some(x => x.id === titled.id));
  const doubts = result.doubts.filter(d => !(outside && d.item === 'title') && !(tagged && !d.lines.length))
    // 用户看不到行号，改成引用原文。
    .map(d => ({...d,reason:d.reason.replace(/第 (\d+) 行/g,(_,n) => quote(lines[n-1].text))}));
  if (['multiple','other','unsure'].includes(result.kind) && !tagged && !doubts.some(d => d.item === 'kind')) {
    doubts.push({item:'kind',lines:[],alternatives:[],reason:'不确定这份文件是不是一份完整的公文'});
  }
  return { blocks, docType, historical:historicalOf(blocks), structure:{ kind:result.kind, tagged, outside, doubts:byBlock(doubts,lines) } };
}
const quote = text => { const t = text.replace(/\s+/g,' ').trim(); return '「'+(t.length > 18 ? t.slice(0,18)+'…' : t)+'」'; };
const byBlock = (doubts,lines) => doubts.map(d => ({ ...d, lines:d.lines.map(i => lines[i].id),
  alternatives:d.alternatives.map(({pins}) => ({ pins:Object.fromEntries(Object.entries(pins).map(([i,role]) => [lines[i].id,role])) })) }));
/** 按当前归属再独立检查一遍。用户改过归属后也用它复核。 */
export function recheck({ blocks, docs, structure }) {
  if (structure.kind === 'form') return [];
  const lines = describeLines(blocks,docs);
  return byBlock(checkStructure(blocks,lines),lines).filter(d => !(structure.outside && d.item === 'title') && !(structure.tagged && !d.lines.length));
}
