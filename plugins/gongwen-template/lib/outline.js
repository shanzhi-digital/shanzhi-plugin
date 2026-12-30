import { typed } from './levels.js';
import { blanks, normal, offCopies, optionalHeadKey } from './blocks.js';
import { startsWithSurname } from './person.js';

const roles = ['pre','red_head','doc_no','issuer_person','title','subtitle','contents','addressee','body',
  'aux','signer','date','note','appendix','imprint','unknown'];
const frameRoles = new Set(['signer','date','unknown']);
const cellRoles = new Set(['pre','red_head','doc_no','issuer_person','title','imprint','unknown']);
const labels = {
  pre:'版头标注',red_head:'红头',doc_no:'发文字号或期号',issuer_person:'签发人',title:'标题',
  subtitle:'副标题或署名',contents:'目录',addressee:'主送机关',body:'正文',aux:'经办或联系信息',signer:'落款',
  date:'成文日期',note:'附注',appendix:'附件正文',imprint:'版记',unknown:'其他内容',
};

// 版头、正文、落款之间通常顺排，倒排仍可由明确的段落特征或人工确认支持。
function transition(a,b) {
  if (!a) return roles.indexOf(b) <= roles.indexOf('title') ? 0 : b === 'body' || b === 'addressee' ? -10 : -36;
  if (a === b) return ({ title:-5, signer:-6, date:-36, doc_no:-28, addressee:-48 })[b] ?? 0;
  // 表内无归属的行视作正文的间隔，不让它重启版头。
  if (a === 'unknown') a = 'body';
  if (b === 'unknown') return 0;
  if (b === 'appendix') return -38;
  if (b === 'imprint') return 0;
  if (a === 'appendix') return b === 'body' ? -28 : -65;
  if (b === 'doc_no' && (a === 'title' || a === 'issuer_person')) return 0;
  if (a === 'date' && b === 'signer' || a === 'note' && (b === 'date' || b === 'signer')) return -6;
  if (['note','date','signer'].includes(a) && b === 'aux') return 0;
  // 紧急程度、「附件1」一类的标注也有写在红头或文号下面的。
  if (b === 'pre' && ['red_head','doc_no','issuer_person'].includes(a)) return -6;
  // 目录也有排在标题前面的。
  if (a === 'contents' && ['title','doc_no'].includes(b)) return -12;
  if (roles.indexOf(a) > roles.indexOf(b)) return -70;
  if (b === 'subtitle' && a !== 'title') return -32;
  if (roles.indexOf(a) < roles.indexOf('title') && (b === 'body' || b === 'addressee')) return -14;
  if (roles.indexOf(a) < roles.indexOf('body') && roles.indexOf(b) > roles.indexOf('body')) return -40;
  if (a === 'signer' && b === 'date') return 7;
  return 0;
}

// 有上限的身份按连续行数分开保留，短一些的次优前缀可能接出更好的整篇。
// apart(i,身份) 是第 i 行接着上一行的同一身份时另加的分，用来表示中间隔开了。
function decode(rows, limits, link, apart = () => 0) {
  const states = Object.keys(rows[0]).flatMap(role => Array(limits[role] || 1).fill(role));
  const n = rows.length, m = states.length;
  const edges = states.map((b,j) => states.map((a,k) => {
    if (limits[b] && (states[j-1] === b ? k !== j-1 : a === b)) return -Infinity;
    return link(a,b);
  }));
  const scores = new Float64Array(n*m), prev = new Int32Array(n*m), next = new Int32Array(n*m);
  for (let j = 0; j < m; j++) {
    scores[j] = states[j-1] === states[j] ? -Infinity : link(null,states[j])+rows[0][states[j]];
  }
  const gaps = rows.map((_,i) => states.map(role => i && limits[role] ? apart(i,role) : 0));
  for (let i = 1; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const p = i*m+j;
      let best = -Infinity;
      for (let k = 0; k < m; k++) {
        const source = (i-1)*m+k, value = scores[source]+edges[j][k]+(states[j] === states[k] ? gaps[i][j] : 0);
        if (value > best) { best = value; prev[p] = source; }
      }
      scores[p] = best+rows[i][states[j]];
    }
  }
  let end = (n-1)*m;
  for (let p = end+1; p < n*m; p++) if (scores[p] > scores[end]) end = p;
  // 最佳前缀加最佳后缀就是强制经过该状态的全篇最高分，后缀不重复计当前行。
  let tail = new Float64Array(m), buffer = new Float64Array(m);
  for (let i = n-2; i >= 0; i--) {
    for (let k = 0; k < m; k++) {
      const p = i*m+k;
      let best = -Infinity;
      for (let j = 0; j < m; j++) {
        const value = edges[j][k]+(states[j] === states[k] ? gaps[i+1][j] : 0)+rows[i+1][states[j]]+tail[j];
        if (value > best) { best = value; next[p] = (i+1)*m+j; }
      }
      scores[p] += best;
      buffer[k] = best;
    }
    [tail,buffer] = [buffer,tail];
  }
  function trace(p) {
    const path = Array(n), i = Math.floor(p/m);
    for (let j = i, k = p; j >= 0; j--, k = prev[k]) path[j] = states[k%m];
    for (let j = i+1, k = next[p]; j < n; j++, k = next[k]) path[j] = states[k%m];
    return path;
  }
  return {score:scores[end],path:trace(end),states,scores,trace};
}

const digits = '[0-9Xx×✕*_□○O〇零一二三四五六七八九十廿]';
const day = '(?:'+digits+'{0,6}|[_X]{7,20})年(?:'+digits+'{0,4}|[_X]{5,20})月(?:'+digits+'{0,4}|[_X]{5,20})';
const calendar = new RegExp(day+'[日号]?$|(?:[12]\\d{3}|[12]\\dXX|X{4})([./-])(?:\\d{1,2}|X{1,2})\\1(?:\\d{1,2}|X{1,2})$');
// 并排两栏签字的，下一行并排写着两个日期。写着「至」的是一段时间。
const twoDays = new RegExp('^(?:(?:日期|时间):)?'+day+'日(?:(?:日期|时间):)?'+day+'日$');
// 日期还没写，只有「日期」两个字。
const dayWord = /^\(?(?:成文|落款|发文|签署|签订|填表|填报)?日期\)?$/;
const serial = new RegExp('(?:[〔【(\\[]'+digits+'{0,6}[〕】)\\]](?:第)?(?:(?:[A-Z]{1,4}-?)?(?:'+digits+'+-)*'+digits+'*|【.{1,12}】|[A-Z])|第'+digits+'*|[\u4e00-\u9fa5]{0,6}字第?'+digits+'+)[号期次][)】]?(?:附件\\d*)?$');
const genre = /(?:通知|报告|请示|批复|通报|决定|意见|公告|通告|函|纪要|办法|方案|总结|讲话|汇报|规定|细则|制度|规划|计划|要点|简报|证明|介绍信|说明|公示|命令|答复|预案|章程|解读|声明|启事|守则|须知|标准|(?:倡议|承诺|责任|决定|建议|委托|授权|保证|声明|告知|协议)书|(?:慰问|感谢|表扬|贺)信)(?:\(.{1,16}\))?$/;
const column = /(?:号码?|证号|电话|手机|类型|地址|邮箱|邮编|传真|时间|方式|职务|账号|户名|开户行|姓名|单位|部门|(?:联系|经办|负责|承诺|申请|确认)人)(?:\([^()]*\))?:$/;
// 「承诺日期：」「公告时间：」这样写着办理动作的日期。「会议时间」「截止时间」说的是事情本身，不算。
const dayLabel = /^(?:公告|公示|承诺|申请|申报|填报|填表|签订|签署|签字|签名|发布|成文|报送|制表|编制|公布|出具)?(?:日期|时间)(?::|(?=[_X\d]*年))/;
const eventDay = /^[^:。;,]{0,8}(?:成立|截止|报名|会议|活动|开标|培训|出生|开始|结束|起始|开工|施工|竣工|服务|有效|考试|面试|比赛|开放|办理)(?:日期|时间|期限):/;
// 文末等人签字盖章的一行，栏目名后面是空的。
const signature = /(?:签字|签名|手签|签章|盖章|公章|鲜章|手印|单位章|\(章\))[)]?[^:。;,]{0,8}:?_*$/;
// 「（试行）」「（2026—2030年）」和标题一样大时是标题的一部分。「（征求意见稿）」只说明稿子的状态，不算。
const edition = /^\((?:试行|暂行|\d{4}年?[-—–―~至]+\d{4}年?)\)$/;
const sealHint = /^\((?:加盖|盖)?(?:单位)?(?:公章|印章|印|章)\)$|^\((?:公司|单位)?(?:盖章|签章|签字|签名)\)$/;
const unitEnd = '(?:[局厅部委会院校处室办所站社队馆]|中心|公司|政府|机关|大学|单位|机构|集团)';
// 「公告单位：某某中心」写明了是哪一家出的文。
const issuing = new RegExp('^[^:。;,]{0,8}(?:单位|机关|机构):[^:。;,]{2,30}'+unitEnd+'$');
const bracketUnit = new RegExp('^\\([^()]{2,}'+unitEnd+'\\)$');
export const names = new RegExp('^[^:。;《》\\d]{2,30}'+unitEnd+'(?:\\([^()]*\\))?$');
// 联合发文的几家单位连着写在一行里。
const manyUnits = new RegExp('^[^:。;《》\\d]{4,}'+unitEnd+'$');
// 主送的末尾是单位或者称呼。「现郑重承诺：」「遗失补办：」末尾是一件事，不是收件的人。
export const receiver = /(?:[局厅部门委会院校处室科办所站社队馆园店场组县市区镇乡村街道府司署厂库行团学们人军户者]|中心|机关|单位|机构|集团|支部|小组|专班|代表|企业|同志|先生|女士|领导|委员|老师|家长|朋友|同学|公司|团体|海关|商会|协会|[党会学队社]员|职工|员工|师生|[学考]生|群众|[居村市]民|业主|分子|[来嘉]宾|政协|人大|妇联|残联|侨联|工商联|科协|文联|主任|[市县区镇乡村局院校处科部厅省州会行队站所厂社]长|人民|法庭|监狱|基地|(?:气象|电视|广播|天文)台)(?:\([^()]*\))?:?$/;
// 「尊敬的　　，您好！」是称呼，不写冒号也是主送。
const greeting = /^(?:尊敬|亲爱)的[^,。;!:]{0,30}[,:!]?[您你]好[!:。,]?$/;
// 引出下文的话，或者是一件事的名称。
export const leadIn = /(?:日期|期限|承诺|声明|同意|决定|通知|公告|通告|公布|公示|报告|说明|规定|要求|证明|确认|约定|表示|意见|建议|答复|批复|如下|事项|内容|办法|方式|流程|标准|条件|材料|时间|地点|补办|更改|变更|办理|申请|注意|提示|目标|任务|原则|情况|背景|意义|依据|范围|对象|措施|安排|步骤|目的|地址|概况|简介|概述|名称)(?:\([^()]*\))?:$/;
// 正文写完以后另列的联系方式和备注。
const contact = /^\(?(?:[^:。;,]{0,10}联系人|解读(?:单位|机关|机构|部门|人)|(?:联系|咨询|监督|举报|办公|值班|服务)?电话|手机|传真|(?:电子)?邮箱|电子(?:邮件|信箱)|E-?mail|邮编|邮政编码|(?:联系|通讯|通信|邮寄|办公|单位|报送)?地址|联系方式|网址|(?:联系|受理|咨询)(?:单位|科室|部门|部室|处室|机构)|[经承]办人?)[^:]{0,8}:[^_;,。]/i;
const entry = /^[^:,。;]{2,12}:[^_]/, owner = /^[^:]{0,10}(?:人|员|机关|单位|机构|部门|组长)(?:\([^()]*\))?:/, remarks = /^(?:注|备注|附注|附记|(?:来源)?注释)\d*[:.、]/;
// 双方或几方签字的位置：「出让人：某某局」「代表：」「某某（签章）　某某（签章）」和整行的下划线。
const party = /^(?:[甲乙丙丁]方|(?:出让|受让|竞得|挂牌|委托|受托|发包|承包|出租|承租|出借|借用|采购|供应|建设|施工|移交|接收|承诺|申请|填报|填表|声明|证明|报告|保证)(?:人|方|单位))(?:\([^()]*\))?:|^(?:法定|授权|委托)?代表(?:人)?(?:\([^()]*\))?:/;
// 合同、委托书开头写双方是谁的一行。
export const contractParty = /^(?:[甲乙]方|(?:被|受)?委托人|(?:出|承)租[人方])/;
// 「承诺人签名：　　身份证号码：」「申请人（签字）：　　日期：」签字的位置后面并排着别的空栏。
const signedBeside = /^[^:。;,]{0,10}(?:签名|签字|手签|签章)[)]?:_*(?:(?:身份证号?码?|证件号码?|联系电话|联系方式|手机号?码?|电话|日期|时间):[_年月日]*)+$/;
const signing = t => /^_+$/.test(t) || t.length <= 60 && !/[。;!?]/.test(t) && /\((?:签字|签名|签章|盖章|公章|手印)[^()]*\)/.test(t);
const section = /^(?:[一二三四五六七八九十]+、|\([一二三四五六七八九十\d]+\)|\d{1,2}[.、]|第[一二三四五六七八九十百\d]+(?:[章条节编篇]|部分)|[总附]则$)/;

// 只在识别用的副本中折叠空白，分段位置始终以原文为准。
function describe(line) {
  const t = normal(line.text);
  // 签发人也有写成「签发：」的，还有只写姓名、和文号隔着一段空格的。
  const signedNo = /^\s*\S{1,20}[〔\[【(（]\s*\d{4}\s*[〕\]】)）]\s*\d+\s*号\s{2,}(?=[\u4e00-\u9fa5](?:\s{0,3}[\u4e00-\u9fa5]){1,3}\s*$)/.exec(line.text.normalize('NFKC'))?.[0];
  const issuer = signedNo && !/(?:急|密|公开|存档|附件|印发|归档)$/.test(t) && startsWithSurname(t.slice(signedNo.replace(/\s/g,'').length)) ? signedNo.replace(/\s/g,'').length : t.search(/签发人|会签人|签发:/), number = issuer < 0 ? t : t.slice(0,issuer);
  // 还没填的编号常写成「【待补：期号】」「[年份]」，按空着的编号看。
  const coded = number.replace(/(.)【[^】]{1,16}】$/,'$1').replace(/【[^】]{1,16}】/g,'X').replace(/([〔\[(])(?:年份|年度|年)([〕\])])/g,'$1$2').replace(/顺序号$/,'号');
  const doc = number.length <= 45 && !number.startsWith('关于') && (serial.test(number) || serial.test(coded) || /^\(?(?:(?:公告|通告|文件|发文)?编号|文号|登记号):[^:。,;]*\d[^:。,;]*$/.test(number) || /^[【[(]?(?:[^:]{1,6}:)?[文期]号[】)\]]?$/.test(number));
  // 首尾须是同一对括号，「（二）……（责任单位：某局）」不算。
  // 「（2026—2028年）（征求意见稿）」连着写两个的也算，并排两处「（请手签）」不算。
  const single = /^\((?:[^()]|\([^()]*\))*\)$/.test(t), bracket = single || /^(?:\([^()]*\)){2,}$/.test(t) && !/签|章|印/.test(t);
  // 「日期：　年　月　日」也是单独一行的日期。
  const dated = dayLabel.exec(t)?.[0].length || 0;
  const date = calendar.exec(blanks(single ? t.slice(1,-1) : t)), days = !line.cell && twoDays.test(blanks(t));
  // 「紧急联系人电话：　　2026年　月　日」是并排的两栏，日期自成一栏。
  // 「成立时间：　年　月　日」说的是事情本身，不是落款的日期。
  const beside = date?.index > 0 && !dated && !eventDay.test(t) && /^[^:。;,]{2,16}:_*$/.test(t.slice(0,date.index)) && /[:：][\s_]{2,}[^:：]*$/.test(line.text);
  const alone = beside || days || date?.index === dated || dated === t.length && dated > 0 && !/^时间/.test(t) || !line.cell && line.align !== 'left' && dayWord.test(t);
  const joined = date?.index > 0 && !bracket && !line.cell && (t.length <= 40 || t.length <= 120 && line.align === 'right' && manyUnits.test(t.slice(0,date.index))) && !/[月,。:;、]/.test(t.slice(0,date.index));
  const marker = /^附(?:(?:件|表|录)(?:[一二三四五六七八九十\d]*(?:[-—–.]\d{1,2})?[:.、]?|:\d{1,2}(?:[-—–.]\d{1,2})?)|[一二三四五六七八九十\d]{1,2}:?)$/.test(t);
  // 正文写完以后另列的「名词解释」，和附件一样不属于正文。
  const glossary = /^(?:(?:有关|相关|专业)?(?:名词|术语)(?:解释|注释|说明)|《.{2,30}》(?:有关|相关).{0,6}(?:名词|术语)(?:解释|注释))$/.test(t);
  // 联合发文时，几个单位常写在同一行，中间用空格隔开。
  const names = line.text.trim().split(/\s{2,}/);
  const joint = names.length > 1 && names.every(x => /^[^\d,，。:：;；、]{4,30}(?:[局厅部委会院校处办]|中心|公司|政府|机关|大学|办公室)(?:[(（][^()（）]{2,12}[)）])?$/.test(x.replace(/\s/g,'')));
  const punct = /[。;!?,、]$/.test(t), colon = t.endsWith(':');
  const heading = section.test(t), type = genre.test(t);
  // 份号、密级、紧急程度和规范性文件登记号。
  const stamp = !!optionalHeadKey(line.text.trim()) || /^[A-Z]{2,6}-?\d{4}-?\d{5,}$/.test(t);
  // 文末等人签字盖章的一行。只写着「（公章）」的是盖章提示，括号里写明是哪一家的才算落款。
  const sign = !line.cell && !heading && !punct && t.length <= 300 && t.replace(/_+/g,'').length <= 40 && !sealHint.test(t) &&
    (signature.test(t.replace(/(?:(?:签[订署字名]?)?(?:日期|时间):)?[年月日_]*$/,'')) || signedBeside.test(t) || bracket && t.length <= 24 && bracketUnit.test(t));
  return { ...line,t,stamp,party:!heading && (t.length <= 60 && party.test(t) || signing(t)),joint,doc,issuer,alone,joined,date,bracket,marker,glossary,punct,colon,heading,type,sign,
    center:line.align === 'center',right:line.align === 'right' };
}

// 识别时去掉了空白，这里换回原文里的位置。
function rawIndex(text, at) {
  let cut = text.length-text.trimStart().length, used = 0;
  for (const ch of text.trimStart()) {
    if (used === at) break;
    used += ch.normalize('NFKC').trim().length;
    cut += ch.length;
  }
  return cut;
}
/** 段落末尾的日期从原文第几个字开始，没有日期时为 -1。 */
export function dateIndex(text) {
  // 日期后面常跟着「（印）」「（盖章）」。
  const day = calendar.exec(blanks(text.normalize('NFKC').replace(/\s/g,'').replace(/\((?:印|章|盖章|公章|签章|印章)\)$/,'')));
  if (!day) return -1;
  const cut = rawIndex(text,day.index);
  return cut+text.slice(cut).search(/\S/);
}

// 同行的第二个要素也参加有无该项的判断。
function companion(f,role) {
  if (role === 'doc_no' && f.issuer > 0) return 'issuer_person';
  if (role === 'signer' && f.joined) return 'date';
}

function result(f,role,only,i) {
  const extra = companion(f,role);
  if (!extra || only[extra] && !only[extra].has(i)) return {role,parts:[]};
  const text = f.text, start = text.length-text.trimStart().length, end = text.trimEnd().length;
  const cut = rawIndex(text,extra === 'date' ? f.date.index : f.issuer);
  return {role,parts:[{role,start,end:text.slice(0,cut).trimEnd().length},
    {role:extra,start:cut+text.slice(cut).search(/\S/),end}]};
}

// 版记里写着抄送给谁的一行。
const copies = /^\(?(?:抄送|抄报|分送|报送|送):/;
// 「某某办公室　2026年5月18日印发」。日期还没填的写成「【待补：印发日期】印发」。
const printedCell = /^(?!\d)[^。;,、《》]{3,50}(?:日|[】\]])印[发制]?$/, dayPrinted = /(?:日|[】\]])印[发制]?$/;
// 「某某办公室印发」。「关于印发」后面还有话，「已印发」说的是办得怎么样了。
const namedCell = /^(?!\d)[^。;,、《》]{2,40}(?<!关于|已|未|待)印[发制]$/;
/** 表格的一行里，印发日期写在第几段；不是版记的返回 -1。上面已经写着抄送的，只写日期也算。 */
function inRow(own, copied) {
  const text = own.map(x => x.t), day = text.findLastIndex(t => dayPrinted.test(t) && t.length <= 60);
  if (day >= 0 && (copied || printedCell.test(text[day]) || day < 3 && printedCell.test(text.slice(0,day+1).join('')))) return day;
  return text.findLastIndex(t => namedCell.test(t));
}
// 印发机关和日期那一行：前面是单位，后面是日期，末尾常写着「印发」「印制」。
const printed = new RegExp('^[^:。;,、《》]{3,40}?'+day+'日([印编制发刷]{0,4})$');
/**
 * 版记里印发机关和日期那一行是第几行。按它在页面上的样子认：正文写完以后，一行两头分别是单位和日期，
 * 排在成文日期或抄送后面、字比正文小、被空行或线推开，凑够两样才算。行尾的「共印30份」另算，不看。写着「印发」「印制」的本身就够，但写在正文前面的是标题。
 * 写在表格里的，机关和日期可以分在几格，连起来读；要写着「印发」，排在落款、日期后面或者全文最后。一张表里好几行都写着日期印发的是清单，不是版记。
 */
export function printRows(lines) {
  if (!lines.length) return [];
  const all = lines.map(l => ({...l,text:offCopies(l.text),t:normal(offCopies(l.text))})), size = bodySize(all), rows = [];
  const tables = new Map(), end = new Map(all.map((f,i) => [f.table,i])), outside = all.map((f,i) => f.box ? -1 : i).filter(i => i >= 0), foot = outside.at(-3) ?? 0;
  let begun = false, behind = false;
  for (const [i,f] of all.entries()) {
    if (f.cell) {
      if (all[i-1]?.cell && all[i-1].row === f.row) continue;
      let to = i;
      while (all[to]?.cell && all[to].row === f.row) to++;
      const own = all.slice(i,to), copied = own.some(x => copies.test(x.t));
      if (copied) begun = behind = true;
      const at = behind || end.get(f.table) >= foot ? inRow(own,copied) : -1;
      if (at >= 0) tables.set(f.table,[...(tables.get(f.table) || []),i+at]);
      continue;
    }
    const row = printed.exec(blanks(f.t)), named = /印发$/.test(f.t) && !/关于印发$/.test(f.t) && f.t.length <= 60;
    if ((begun || i >= foot) && (named || row && (row[1] || /\S(?:\s{3,}|\s*\t\s*)\S+\s*年/.test(f.text)))
      && (named || /印/.test(row[1]) || [behind,f.size < size,f.gap > 2 || f.rule || f.newPage].filter(Boolean).length > 1)) { rows.push(i); continue; }
    begun ||= f.t.length >= 25 && /[。;:!?]$/.test(f.t) || /^抄[送报]:/.test(f.t);
    behind ||= begun && (/^抄[送报]:/.test(f.t) || f.t.length <= 40 && dateIndex(f.text) >= 0);
  }
  // 有一行写着日期的认这一行，没有写日期的要只有一行才认。
  const only = list => { const dated = list.filter(i => dayPrinted.test(all[i].t)); return dated.length === 1 ? dated : dated.length || list.length > 1 ? [] : list; };
  return [...rows,...[...tables.values()].flatMap(only)].sort((a,b) => a-b);
}

// 用文字量估计正文的常用字号，避免短标题和表格栏名主导比较。
function bodySize(lines) {
  const weights = new Map();
  for (const f of lines) if (!f.cell) weights.set(f.size,(weights.get(f.size) || 0)+Math.min(300,f.t.length));
  return [...weights].sort((a,b) => b[1]-a[1])[0]?.[0] || lines[0].size;
}

// 「目录」下面的条目到了后面会原样再出现一次，再次出现的地方才是正文。
function contents(lines) {
  // 页码也有写成「- 1 -」的。
  const entry = f => f && f.t.length < 60 ? f.t.replace(/[.·…—–-]*\d*[—–-]?$/,'') : '', at = lines.findIndex((f,i) => i < 20 && !f.cell && /^目录:?$/.test(f.t)), start = at < 0 ? -1 : lines.findIndex((f,i) => i > at+1 && entry(f) && entry(f) === entry(lines[at+1]));
  // 自动目录在打开时已经去掉，紧跟在后面的「附图：」清单也是目录里的：连着两行以上，或者后面还会原样出现一次。
  const from = lines.findIndex(f => f.behind), item = f => f && !f.cell && !f.punct && f.t.length < 60 && /^附[图表件录]/.test(f.t);
  let to = from;
  while (to >= 0 && item(lines[to])) to++;
  if (to > from+1 || to > from && !lines[from].newPage && lines.some((f,i) => i > from && entry(f) === entry(lines[from]))) for (const f of lines.slice(from,to)) f.toc = true;
  // 「第一章」「第二章」「第三章」一行接一行，接着又从「第一章」写起的，前面那几行是目录，写没写「目录」两个字都是。
  const mark = lines.map(f => !f.cell && f.t.length < 60 ? typed(f.t) : null), next = (i,at) => /^(?:部分|章)$/.test(mark[i]?.kind) && mark[i].at === at;
  for (let i = 0; i < Math.min(lines.length,30); i++) if (next(i,1)) {
    let k = i+1;
    while (next(k,k-i+1) && mark[k].kind === mark[i].kind) k++;
    if (k-i >= 3 && next(k,1) && mark[k].kind === mark[i].kind) { for (const f of lines.slice(i,k)) f.toc = true; if (/^目录:?$/.test(lines[i-1]?.t || '')) lines[i-1].toc = true; }
    i = k-1;
  }
  if (start > 0 && start-at < 90 && lines.slice(at,start).every(f => !f.cell && f.t.length < 60)) {
    // 目录也有排在标题前面的，遇到比条目大的居中文字就到头了。
    const title = lines.findIndex((f,i) => i > at+1 && i < start && f.center && f.size > lines[at+1].size*1.08);
    for (const f of lines.slice(at,title > 0 ? title : start)) f.toc = true;
  }
}

// 一句话被回车断成几行的，单看哪一行都会认错，先并成一块再判断。返回每一块包含哪几行。
function gather(lines, options) {
  const f = lines.map(describe), groups = lines.map((_,i) => [i]), plain = x => x && !x.cell && !x.newPage && !x.marker;
  const tie = (a,b) => {
    const whole = describe({...lines[a],text:lines.slice(a,b+1).map(x => x.text.trim()).join('')}), same = i => (options.pins?.[i] || '')+Object.values(options.only || {}).map(x => x.has(i));
    // 用户只指了其中一行时照用户的来。合起来带着日期、文号的，要分开看。
    if (whole.joined || whole.alone || whole.issuer >= 0 || lines.slice(a,b+1).some((_,k) => same(a+k) !== same(a) || groups[a+k].length !== 1)) return;
    groups[a] = lines.slice(a,b+1).map((_,k) => a+k);
    for (let k = a+1; k <= b; k++) groups[k] = [];
  };
  const open = t => (t.match(/\(/g) || []).length-(t.match(/\)/g) || []).length;
  let listing = false;
  for (let i = 0; i < f.length; i++) {
    const x = f[i], next = f[i+1];
    if (!groups[i].length) continue;
    if (!plain(x)) { listing = false; continue; }
    // 括号没有写完的，到右括号为止。
    if (open(x.t) > 0) {
      let k = i+1, left = open(x.t);
      while (k < f.length && k <= i+3 && plain(f[k]) && !f[k].gap && !f[k].heading && (left += open(f[k].t)) > 0) k++;
      if (left === 0 && k < f.length && k <= i+3 && plain(f[k])) { tie(i,k); continue; }
    }
    // 主送机关太多，断成几行。
    if (i < 15 && /[,、]$/.test(x.t) && !x.center) {
      let k = i+1;
      while (k < i+4 && plain(f[k]) && !f[k].gap && !f[k].heading && /[,、]$/.test(f[k].t)) k++;
      if (plain(f[k]) && !f[k].gap && f[k].colon && !f[k].heading && receiver.test(f[k].t)) { tie(i,k); continue; }
    }
    // 附件名称太长，断成两行。
    listing = /^附件[^:]{0,3}:./.test(x.t) || listing && /^\d+[.、]/.test(x.t);
    if (listing && !x.punct && x.t.length >= 12) {
      const tail = y => plain(y) && !y.gap && !y.right && !y.heading && !y.punct && !y.colon && !y.alone && !y.joined && y.t.length <= 32 && !names.test(y.t);
      const after = f[i+2];
      if (tail(next) && (!after || /^\d+[.、]/.test(after.t) || after.marker || after.right || after.alone || after.center && after.gap)) tie(i,i+1);
    }
  }
  return groups.filter(g => g.length);
}

// 从后往前看，每一行到文末的落款或附件为止，后面还有没有正文。夹在正文中间的联系电话、地址不是文末的经办信息。
function foresee(lines) {
  for (const [i,f] of lines.entries()) {
    if (!f.afterBody || f.cell || f.auto) continue;
    const above = lines[i-1];
    // 一连几行的联系方式是一整块。上面是「解读人：某某」或者「三、解读机关及联系方式」这样的小标题时，它是那一节的内容，仍是正文。
    if (contact.test(f.t) && !f.heading && !f.listed) {
      let k = i-1;
      while (k > 0 && !lines[k].cell && !lines[k].heading && !lines[k].listed && entry.test(lines[k].t) && owner.test(lines[k].t) && !contact.test(lines[k].t)) k--;
      const top = lines[k];
      f.reach = above?.reach || (/^(?:特此|专此)/.test(top?.t || '') ? 'aux' : k < i-1 || (top?.heading || top?.auto) && !top.punct && !top.listed && !top.date && top.t.length <= 30 ? 'body' : 'aux');
    }
    // 从「备注：」到落款、附件或文末都是备注。中间又出现大标题的不算。
    if (remarks.test(f.t) && !above?.remark) {
      let k = i+1;
      while (k < lines.length && !lines[k].cell && !lines[k].right && !lines[k].center && !lines[k].marker && !lines[k].alone && !lines[k].joined && !lines[k].party && !lines[k].listed && !/^(?:[一二三四五六七八九十]+、|第[一二三四五六七八九十百\d]+[章条])/.test(lines[k].t)) k++;
      let below = k;
      while (lines[below]?.cell) below++;
      const end = lines[below];
      if (!end || end.right || end.marker || end.alone || end.joined || end.party || end.center && lines[below+1]?.alone) for (const x of lines.slice(i,k)) x.remark = true;
    }
  }
  let more = false, signed = false;
  for (const f of lines.toReversed()) {
    f.more = more;
    if (f.cell) continue;
    // 附件说明后面还有落款的，不管怎么排都在正文里。落款后面补写一行「附：」的不算。
    if (f.appended || f.marker) signed = false;
    else if (f.alone || f.joined || f.party || f.joint) signed = true;
    if (f.appended || f.marker || f.print || /^\(?(?:抄送|抄报|印发):/.test(f.t) || (f.alone || f.joined) && (f.right || f.center || f.indent > f.size*80)) more = false;
    else if (f.remark || f.party || f.joint || f.reach === 'aux') continue;
    else if (f.listed && signed || !f.right && !f.center && !f.bracket && !f.sign && !/^注\d*:/.test(f.t) && (f.listed && !/^附:/.test(f.t) || f.heading || f.punct && f.t.length >= 12 || f.t.length >= 32 || /(?:为盼|为荷|为感|批示|批复|支持|审批|认定)[。!]$/.test(f.t))) more = true;
  }
  for (const [i,f] of lines.entries()) if (f.right && !f.afterBody && /^[\u4e00-\u9fa5]{2,4}$/.test(f.t) && (lines[i-1]?.issuer === 0 || lines[i-1]?.cosign)) f.cosign = true;
  // 签名下面和它排在一起的几行空栏目，「考生编号：」「复试专业：」，是签名的人要填的。
  for (const [i,f] of lines.entries()) if (f.right && f.colon && f.afterBody && !f.sign && !f.party && f.t.length <= 16 && !/(?:印|章|人|代表|单位)(?:\([^()]*\))?:$/.test(f.t)) f.under = !!lines[i-1]?.right && (lines[i-1].sign || lines[i-1].party && lines[i-1].colon || lines[i-1].under);
  // 正文写完以后连着两行以上都是签字的位置，每一行都是落款。
  const spot = f => f?.party && f.afterBody && !f.more && !f.cell && !f.auto && !f.remark;
  for (const [i,f] of lines.entries()) if (spot(f) && (spot(lines[i-1]) || spot(lines[i+1]))) f.spot = true;
  // 加粗的「遗失补办：」后面又有同样写法的几行，是各段的小标题，不是主送机关。
  const looks = f => [f.size,f.bold,f.align,f.indent].join();
  for (const [i,f] of lines.entries()) if (f.colon && f.bold && f.t.length <= 24 && !f.cell) f.twin = lines.slice(i+1,i+80).some(x => x.colon && x.bold && x.t.length <= 24 && looks(x) === looks(f));
  // 正文之前连着几行空栏目，如「承诺人：」「联系电话：」，是要填写的内容，不是主送机关。
  const blank = f => !f.cell && !f.afterBody && !f.heading && (/^[^,、。;]{2,24}:_*$/.test(f.t) || /^[甲乙]方(?::\([^()]*\))$/.test(f.t)) && !/^各|(?:如下|决定|同志|们):/.test(f.t);
  for (let i = 0, k; i < lines.length; i = k+1) {
    for (k = i; k < lines.length && blank(lines[k]);) k++;
    const run = lines.slice(i,k);
    // 接在主送和「本人：　，性别：　」这样的一行后面的，已经是正文。
    const both = new Set(run.map(f => contractParty.exec(f.t)?.[0]).filter(Boolean)).size > 1;
    if (both && lines[i-1] && !lines[i-1].cell) for (const f of run) f.sides = true;
    else if (run.length > 1 && run.filter(f => column.test(f.t)).length >= 2 && !(i > 1 && !lines[i-1].center && !lines[i-1].cell && !lines[i-1].marker && lines[i-1].colon)) for (const f of run) f.front = true;
  }
  // 「特此公告」后面一连几行都写着单位的，是落款。
  let ended = false;
  for (const f of lines) if (!f.cell) {
    f.ended = ended;
    ended = /^(?:特此|专此)/.test(f.t) || ended && issuing.test(f.t);
  }
}

// 「附件：」下面是不是只有附件名称。没有编号的、写着标点的，要紧接着就是落款才算。
function listed(lines, i, apart) {
  let k = i+1, sure = true;
  for (; k < lines.length && k <= i+12; k++) {
    const f = lines[k], numbered = /^\d+[.、]/.test(f.t);
    if (f.cell || f.newPage || f.marker || f.alone || f.joined || f.t.length > 60 || /^(?:特此|专此)/.test(f.t) || !numbered && (f.right || f.center || f.punct || f.heading)) break;
    if (!numbered || f.punct) sure = false;
  }
  const next = lines[k];
  if (apart) return k > i+1 && sure && !!next?.marker;
  return k > i+1 && (next ? !next.cell && (next.right || next.alone || next.joined || /^(?:特此|专此)/.test(next.t) || sure && !!next.marker) : sure);
}

// 「名词解释」后面不再有落款，条目自己从头编号，才是附在最后的说明。编号接着前面往下排的，它只是正文里的一节。
function ending(lines, i) {
  const next = lines.findIndex((f,k) => k > i && f.marker), rest = lines.slice(i+1,next < 0 ? lines.length : next).filter(f => !f.cell);
  return !rest.some(f => f.right || f.alone || f.joined) && /^一/.test(rest.find(f => /^[一二三四五六七八九十]+、/.test(f.t))?.t || '一');
}

// 随文附上、要人填写的表单。前面是通知、办法一类的公文时，它是附件，不是另一份公文。
const blankForm = /(?:回执|(?:报名|申请|申报|登记|汇总|审批|推荐|统计|信息|情况|反馈|评分|评审)表|(?:责任|承诺|委托|授权|保证)书|清单|名单|一览表)(?:\([^()]*\))?$/;
// 填报用的表、说明怎么操作的手册和各种名录，不是公文。「清单」「编制说明」也有作公文印发的，不算在内。
const paperwork = /(?:申报书|项目申请书|手册|(?:使用|填写|填报|填表|指标)说明|流程|常见问题|答疑|目录|名录|样例|选题|提纲|[考试]题|操作指南|课题指南|表)(?:\([^()]*\))?$/;
const formal = /(?:通知|公告|通告|公示|函|规程|办法|方案|指南|简章|章程|细则|规定|制度|意见)(?:\([^()]*\))?$/;
// 标准有自己的封面和固定的几节，前四样写在封面上。普通公文也会提到其中一两样，发布标准的公告还会附上全文，所以要从头就是封面，并且凑够四样才算。
const standardSigns = [/^ICS[\d.]*(?:CCS[A-Z]?\d*)?$/i, /^(?:ICS[\d.]*)?CCS[A-Z]?\d*$/i, /^(?!.*(?:关于|发布|批准|印发))[^《》,。]{0,12}(?:团体|行业|地方|国家|企业)标准$/, /^(?:[TQ]\/[A-Z]|GB|DB\d|[A-Z]{2,4}\/T)[^\u4e00-\u9fa5]{2,}$/,
  /按照GB\/T1\.1/, /^\d*规范性引用文件$/, /^\d*术语和定义$/, /^本(?:文件|标准)由.{2,40}(?:归口|提出)/];
const isStandard = lines => {
  const top = lines.slice(0,15), cover = standardSigns.slice(0,4).filter(r => top.some(f => r.test(f.t))), first = lines.findIndex(f => cover.some(r => r.test(f.t)));
  // 封面前面已经有通知、公告的标题或者一句正文的，标准是它的附件。
  const led = lines.slice(0,first).some(f => /^关于|^[^关]{0,40}关于|(?:通知|公告|通告|公示|函|批复|决定)$/.test(f.t) || f.punct && f.t.length >= 10);
  return cover.length >= 2 && first <= 3 && !led && !top.some(f => /编制说明(?:\([^()]*\))?$/.test(f.t)) && standardSigns.filter(r => lines.some(f => f.t.length <= 200 && r.test(f.t))).length >= 4;
};
// 比选文件、采购文件由公告、须知、评审办法、响应文件格式等好几部分合成，后面还附着各种表格的格式。单独一份公告只会提到其中几样。
const numbering = /^(?:附件[一二三四五六七八九十\d]{0,3}:?|第[一二三四五六七八九十\d]{1,3}(?:章|部分|节))?(?:\(?[一二三四五六七八九十\d]{1,3}\)?[、.]?)?/;
const tenderParts = [/^(?:投标人|供应商|响应人|参选人|申请人|报价人|投标|磋商|谈判|询价|比选|竞价)须知/,/^.{0,8}(?:评标|评审|评选|评分|比选|打分|定标|评定)(?:办法|标准|方法|细则|程序|评分表)/,/^.{0,12}(?:投标|响应|比选(?:申请)?|报价|参选|竞价|磋商|应答)文件的?(?:格式|组成|构成|编制|内容)/,
  /^(?:法定代表人|法人代表|法人|单位负责人)?(?:身份证明书?|(?:授权)?(?:委托)?(?:授权)?(?:证明)?书)(?:\([^()]*\))?$/,/^.{0,8}(?:报价(?:函|表|单|一览表)|开标一览表|投标函|响应函|比选函)(?:\([^()]*\))?$/,/^(?:采购|项目|服务|技术|用户)(?:需求|要求|规格)(?:书|及要求)?$/,
  /^.{0,30}(?:招标|采购|比选|询价|磋商|谈判|竞价|遴选)(?:公告|邀请书?|邀请函)$/,/^(?:合同(?:条款|草案|格式|文本|主要条款)|拟签订的合同)/,/^.{0,30}(?:无重大违法|重大违法记录|信用|廉洁|资格).{0,14}(?:声明函?|承诺书|声明书)$/];
const tenderName = /(?:招标|采购|比选|询价|磋商|谈判|竞价|遴选|征询)文件(?:\([^()]*\))?$/;
// 响应文件的格式里，每一份都留着供应商签字盖章的位置。
const bidder = /^(?:供应商|投标人|参选|响应|报价|比选|申请人|投标单位|法定代表人|被?授权).{0,20}(?:盖章|签字|签章|公章)/;
const isTender = (lines,name,cover,head) => {
  // 公告、办法说的是同一批事，也会逐项提到，名称写明了是一份公文。
  const single = /(?:公告|公示|通知|通告|办法|规定|规则|细则|制度|函|邀请书)(?:\([^()]*\))*$/;
  if (lines.length < 60 || single.test(name) || !cover.some(f => /文件(?:\([^()]*\))*$/.test(f.t)) && !head.some(f => /方案(?:\([^()]*\))*$/.test(f.t)) && cover.some(f => !f.heading && single.test(f.t))) return false;
  const short = lines.filter(f => f.t.length <= 50), names = short.map(f => f.t.replace(numbering,'')), found = tenderParts.filter(r => names.some(t => r.test(t))).length;
  return found >= (tenderName.test(name) ? 3 : 5) && short.filter(f => bidder.test(f.t)).length >= 2;
};
// 「某某评审标准实施细则」内容大半是逐条打分的表格时，是一套标准。没有表格的评审细则、考核办法是正常公文。
const criteria = /(?:评审|评定|评价|评估|考核|考评|评分|验收|检查)(?:标准|指标)(?:体系)?(?:实施)?(?:细则)?(?:\([^()]*\))?$/;
// 正文的长段和独立落款也能为缺少规范标题的公文提供依据。
function classify(lines,size,{pins = {},whole,marked}) {
  const mentioned = new Set(), attached = new Set(), last = lines.findLastIndex(f => !f.cell && !f.center && !f.right && (f.heading || f.punct && f.t.length >= 25));
  let named = '';
  let title, split, plain = false, lead = false, closed = false, prose = 0, fields = 0, questions = 0, date = false, cells = 0;
  let top = 0, body = false, appendix = false, han = 0, number = false, issues = false, sections = 0;
  for (const [i,f] of lines.entries()) {
    f.afterBody = body;
    f.closed = closed;
    if (f.doc) number = true;
    if (pins[i] === 'title') title = f;
    if (title) f.stamp = false;
    if (f.cell) { cells++; continue; }
    if (f.toc) continue;
    if (/^问[:\d]/.test(f.t) && /^答[:\d]/.test(lines[i+1]?.t)) questions++;
    if (/[\u3400-\u9fff]/.test(f.t)) han++;
    // 「单位名称：」一类的栏目。句子中间的冒号不算。
    if (/^[^:]{1,12}:/.test(f.t) && !/^\d{1,2}:\d/.test(f.t) && !f.doc && !f.heading) fields++;
    if (f.t.length >= 32) prose++;
    if (f.t.length >= 25 && title && !cells) lead = true;
    if (f.heading) sections++;
    // 「附件：」单独一行，下面紧跟着编号的附件名称，再往下就是落款或者没有了，这是附件说明，不是附件。
    // 清单另起一页时，要在后面又见到「附件1」才能确定。
    const listing = !closed && f.marker && f.colon && listed(lines,i,f.newPage);
    if ((body || date) && f.marker && !listing || body && f.glossary && !f.heading && !appendix && ending(lines,i)) { appendix = true; f.attached ||= f.glossary && !f.marker; }
    f.appended = appendix;
    // 正文末尾的附件说明，第二条起往往只剩编号。
    f.listed = !appendix && (listing || /^附件[^:]{0,3}:./.test(f.t) || !date && !closed && !lines[i-1]?.party && /^附:./.test(f.t) || !!lines[i-1]?.listed && f.heading);
    const emphasized = f.size > size*1.2 && !f.right || f.center && (f.size > size || !title && !f.t.includes(':'));
    // 附件说明里点过名、现在居中另起的，或者全篇正文都写完以后居中放大另起的表名、图名，是附件，前面不写「附件」两个字的也有。
    const own = f.t.replace(/^《|》$/g,'');
    if (f.listed) attached.add(f.t.replace(/^附[^:]{0,4}:/,'').replace(/^\d+[.、]/,'').replace(/^《|》?[。;]?$/g,''));
    else if (body && !appendix && f.center && f.t.length >= 4 && (attached.has(own) || i > last && f.size > size*1.08 && /(?:表|图|清单|名单)(?:\([^()]*\))?$/.test(own))) appendix = f.appended = f.attached = true;
    // 用户指明是标题的，末尾带着标点也是标题，不当成正文的开头。
    const heading = pins[i] === 'title' || (f.type || emphasized || f.red && !body) && !f.doc && !f.heading &&
      !f.punct && !f.colon && !f.bracket && !f.marker && !f.stamp && f.t.length < 75;
    if (heading && !appendix) {
      // 已经落款或者标题写着印发、转发的，前面用书名号提到过、现在居中另起的，或者印发类通知后面居中另起、紧接着就是第一章第一条的，是随文附上的文件。
      const quoted = (closed || issues) && f.t.length >= 6 && (mentioned.has(own) || named.includes(own) || f.center && [...mentioned].some(x => x.startsWith(own)));
      const issued = quoted || f.center && (issues && f.type && lines.slice(i+1,i+4).some(x => /^(?:第[一1][章条]|总则$)/.test(x.t)));
      // 新标题要有前一份的正文和后一份的内容作证，排除连续的多行标题。
      if (body && title && i+1 < lines.length && (closed || issued || f.center && title.center && f.size === title.size && f.size > size && f.size >= top)
          && (f.type || f.size > size || quoted) && !split) {
        // 几行居中的字合起来才是完整的标题。
        const full = [];
        for (let k = i; lines[k]?.center && k < i+5 && !lines[k].punct; k++) full.push(lines[k].t);
        const filled = formal.test(title.t) && full.some((_,k) => blankForm.test(full.slice(0,k+1).join('')));
        // 后面这份的文号和签发人也属于它。标题写成几行的，落款以后同样大的上一行是标题的开头，不是前一份的附注。
        const opens = x => x.closed && x.center && x.size === f.size && x.size > size*1.08 && !x.alone && !x.joined && !x.sign && !x.party && !x.bracket && !x.punct && !x.marker && !x.cell;
        let from = i;
        while (from && (lines[from-1].doc || lines[from-1].issuer === 0 || opens(lines[from-1]))) from--;
        // 印发类通知后面接着的是被印发的文件，用户确认过是一份的也按附件算。
        if (issues || whole || quoted || filled) appendix = f.appended = f.attached = lines[from].attached = true;
        else split = from;
      }
      if (!body && /[印转]发|公布|颁布/.test(f.t)) issues = true;
      if (!body) named += f.t;
      // 前面只写了几句说明，标题这时候才出现的，正文从标题后面算起。
      if (!title && body && f.center && f.type && i <= 6) { body = false; f.afterBody = false; }
      if (!body && !f.red) plain = true;
      // 前面有更大的标题时，同样大小的几个居中小标题是各部分的名称，不是另一份公文。
      if (!body) top = Math.max(top,f.size);
      title = f;
    }
    // 记下前面提到过的文件名称，太多时不再记，免得拖慢。
    if (mentioned.size < 200) for (const m of f.t.matchAll(/《([^《》]{4,80})》?/g)) mentioned.add(m[1]);
    // 短正文可能未加标点，后接落款或独立附件也提供分界。靠右的是签发人、会签人的姓名，不是正文。
    const next = lines[i+1];
    if ((title || f.size >= size) && !heading && !f.doc && f.issuer < 0 && !f.colon && !f.bracket && !f.alone &&
        (f.punct || f.t.length >= 32 || f.heading || title && !f.center && !f.right && !f.red && (next?.right || next?.alone || next?.marker))) body = true;
    // 「委托单位（公章）：　　签署时间：　年　月　日」也写着日期。
    if (f.sign && f.date) date = true;
    if (f.alone || f.joined) {
      date = true;
      // 正文里顶格写的一句，末尾碰巧是日期的，不算落款。
      if (body && (f.alone || f.right || f.center || f.indent > f.size*60)) closed = true;
    }
  }
  const n = lines.length;
  // 「某某会议纪要」「某某人民政府令」用红色大字写在最前面，下面又没有别的标题，它自己就是标题。
  if (!plain) for (const f of lines) if (f.red && !f.afterBody && (f.type || /(?:府|部|局|会|院|署)令$/.test(f.t)) && f.size > size*1.2) f.sole = true;
  // 大量栏目、连串问答、说明性文种比单独一处大字更能说明材料的用途。
  // 按正文算的时间不是落款的日期，但仍说明这是一份公文。
  date ||= lines.some(f => f.event);
  const guide = !date && title && (/(?<!申报|办事|服务|办理|申请|报名|报考|备案|征集|征稿)指南|范文|问答|汇编|合集|[格版]式说明/.test(title.t) || !title.type && /[格版]式/.test(title.t));
  const form = cells/n;
  // 正文之前字最大的几行合起来是这份材料的名字。
  const cover = lines.slice(0,15).filter(f => f.center && !f.red && !f.afterBody && !f.appended && f.t.length >= 3), head = Math.max(0,...cover.map(f => f.size));
  const name = cover.filter(f => f.size === head).map(f => f.t).join(''), sheet = !number && paperwork.test(name);
  // 来样里自己写了标记的，做模板的意思很明确，不再判断。
  const nature = marked || whole ? undefined : isStandard(lines) ? 'standard' : criteria.test(name) && cells >= 200 && form > .5 ? 'criteria' : isTender(lines,name,cover,cover.filter(f => f.size === head)) ? 'tender' : undefined;
  // 用最接近的其他类型衡量把握，长段占比为单份公文提供补充证据。
  const scores = {
    single:(title || number ? 5 : 0)+(title && number ? 3 : 0)+(date ? 4 : 0)+(prose/n > .12 ? 2 : 0)+(sections > 1 ? 2 : 0),
    multiple:split ? 16 : -5,
    // 标题下先有成段文字再有表格的，是附了表格的公文。标题后直接是表格、说明排在最后的仍是表格。
    form:lead || title && prose > 2 && form < .8 ? -4 : form > .55 ? 20 : 14*form-4,
    other:nature ? 40 : questions || guide || sheet || fields/n > (title?.type ? .7 : .5) && !date && !number || han < (n-cells)/2 ? 18 : 3,
  };
  const [first,second] = Object.keys(scores).sort((a,b) => scores[b]-scores[a]);
  const margin = scores[first]-scores[second];
  return {kind:margin < 2 ? 'unsure' : first,margin,split,nature};
}

function score(lines,size,i) {
  const f = lines[i], before = lines[i-1], after = lines[i+1];
  const {t,center,right,punct,colon,heading,type,bracket,alone,joined,doc,issuer,red,marker} = f;
  const len = t.length, large = f.size > size*1.08;
  // 单列的印章、印制信息和联系人栏目容易与右排落款相邻。
  // 「（盖章）」后面就是日期、前面又没有单位名称时，它占的就是落款的位置。
  const seal = /^[(〔【\[]此处.{0,10}章[)〕】\]]$/.test(t) || /章[〕)]$/.test(t) && (red || bracket) && !(bracket && after?.alone && !before?.right && !(before?.center && !before.punct));
  const imprint = /^\(?(?:抄送|抄报|印发|主题词):|^(?:报送|分送):.*(?:编发|印发|分送|抄送):/.test(t);
  // 正文后面的签字栏，和写明了是哪一家出的文的那一行。括号里写着单位的，要靠右又挨着日期才算。
  // 单位名称还空着的，括号里写的是「行业主管部门或属地政府等」。
  const vacant = bracket && right && after?.alone && after.right && !before?.right && !sealHint.test(t) && len <= 30;
  const signed = f.spot || vacant && f.afterBody || f.afterBody && !f.more && (f.sign && (!bracket || (right || center) && after?.alone && !before?.right) || issuing.test(t) && (after?.alone || f.ended) || /(?:单位|机构|企业|公司)(?:名称|全称)?:_*$/.test(t) && after?.sign);
  const aux = !signed && !alone && !f.more && f.reach !== 'body' && !f.remark && !(heading && before?.heading) && (f.reach === 'aux' || /^.{0,8}(?:负责人|[承经]办人|联系人|电话)[^:，,。]{0,4}(?::|_{3,}$)/.test(t) || f.afterBody && /^(?:(?:主要|分管|主管)领导|[承经]办人员|审核人?|拟稿人?|校对人?):[^:。;,]{0,8}$/.test(t) ||
    f.afterBody && /^(?:出席|列席|请假|参加人|参会|会议记录|记录)[^:]{0,4}:/.test(t) ||
    // 承诺书、证明末尾连着几行空的栏目，如「身份证号：」「联系电话：」。
    f.afterBody && colon && len <= 16 && !heading && !/如下:$/.test(t) && (column.test(t) || f.under) && (after?.colon && after.t.length <= 16 || after?.alone));
  // 「活动时间」下一行才写日期的，是栏目名，不是落款。
  const topic = !right && !center && (after?.alone || before?.alone) && /(?:时间|日期|地点|期限)$/.test(t);
  // 居中、放大和文种结尾是独立标题的主要信号。
  let title = (center ? 18 : -8)+(large ? 21 : 0)+(type ? 26 : 0);
  // 正文句、分级条款及独立标记很少构成标题的一部分。
  if (punct || colon || heading) title -= 48;
  // 标题里引用别的文件时，文号会单独占一行，字号和上下两行标题一样大。
  // 「当事人：某公司」这样的栏目行不是标题，也不是落款。
  const labelled = /^[^:]{1,10}:./.test(t);
  if (labelled) title -= 30;
  const cited = bracket && center && (doc && large && [before,after].every(x => x?.center && x.size === f.size) ||
    edition.test(t) && !f.gap && before?.center && before.size === f.size && (large || before.type) && !before.bracket);
  if (cited) title += 26;
  if ((alone || joined || doc) && !cited || issuer === 0 || marker || bracket && !cited) title -= 50;
  // 正文后的居中行、缩小字号的短行更像小标题或副题。
  if (f.afterBody || len < 3 && !type) title -= 42;
  if (before?.size > f.size && !type) title -= 18;
  // 版头红字和机关文件标志通常位于文号之前，只有期号时刊名也可独立作标题。
  const mast = /文件$/.test(t);
  // 简报、纪要的刊头里，常有一行「编印单位　日期」。
  const issued = joined && !f.afterBody ? 40 : 0;
  if (f.sole) title += 40;
  // 靠左排、和正文一样大的红字，是范本里提醒人填写的，不是红头。
  const prompt = red && !center && !right && !large && !mast && !f.afterBody && !after?.doc;
  // 「某某办公室　2026年3月8日」是刊头下的编印单位和日期，印成红字也不是红头。
  const redHead = (f.sole ? -44 : prompt ? -8 : red && !issued ? 44 : after?.doc ? -8 : -24)+(mast ? 60 : 0)+issued-(f.afterBody ? 90 : 0);
  if (red && after?.doc && (lines[i+2]?.center && lines[i+2].size > size || lines[i+2]?.type)) title -= 56;
  // 副题、署名和通过日期通常在主标题下缩小一号或加括号。
  const sub = (center ? 13 : -14)-(f.afterBody ? 42 : 0)+(cited ? 0 : bracket || alone || /^—/.test(t) ? 44 : 0)
    +(f.front ? 90 : 0)-(large ? 8 : 0)-(heading || colon || punct || len > 45 && !bracket || doc ? 42 : 0)-(len < 3 ? 20 : 0);
  // 主送独占一行，以冒号收尾；缩进的长引句和编号条目通常仍属正文。
  // 只剩冒号的一行，是还没填的主送机关。
  // 主送机关后面漏写了冒号：标题下顶格写着一串单位名称，再下面才是缩进的正文。
  // 「致：某某公司」后面常不写冒号。
  const toward = (/^致:?[^:。;]{3,40}:?$/.test(t) || greeting.test(t)) && !f.afterBody;
  // 占位符和两三个字的姓名也算收件人。说的是一件事的不是主送，自动编号的和靠右的也不是。
  // 主送机关顶格写，「活动原则：」再短，缩进两格也是正文里的小标题。
  const doubt = receiver.test(t) ? 0 : leadIn.test(t) && (len > 4 || f.indent > f.size*20) ? 60 : len <= 5 || /[X×*_]{2}|[【\[(]/.test(t) || /^(?:各|尊敬|全体|致)/.test(t) ? 0 : 12;
  // 「会签人：」下面靠右只写着姓名的几行，也是会签的人。
  const cosign = right && !f.afterBody && len >= 2 && len <= 4 && f.cosign;
  const roster = !f.afterBody && !center && !right && !f.indent && !punct && after?.indent > 0 && len >= 4 && t.split(/[、,]/).every(x => names.test(x));
  // 逐个点名的单位再多，也还是主送机关。「各省、自治区、直辖市教育厅」里前几个不像单位名称，多数像就行。
  const each = colon ? t.slice(0,-1).split(/[、,]/) : [], listing = colon && receiver.test(t) && each.filter(x => names.test(x)).length >= each.length*.6;
  const to = f.front || f.auto || f.twin || signature.test(t) ? -60 : roster || toward ? 44 : t === ':' && !f.afterBody ? 70 : colon && !heading && !/(?:如下|决定):$|^附[件图表]|是指|以下|下列|包括|根据|按照|为了|^(?:兹|现|经|为|本人|我)/.test(t) && !f.afterBody ? 44
    -(len > 70 && !listing || after?.colon && len < 6 && after.t.length < 6 ? 48 : 0)-(f.indent ? 10 : 0)-doubt-(right ? 30 : 0) : -36;
  // 「特此通知」一类的结束语、「注：」开头的说明都不是落款。
  const ending = /^(?:特此|专此|此复|此致)/.test(t), remark = /^注\d*:/.test(t);
  // 紧接着表格的居中短行是表名。
  const caption = !f.cell && after?.cell && center;
  // 「此致」下面一行写的是收信的单位，不是落款。
  const saluted = /^此致[,:]?$/.test(before?.t || '') && !after?.alone;
  // 普通左排段、整句及条款共同提供正文连续性的依据。
  const body = (center ? -4 : right ? -9 : 7)+(heading ? 12 : 0)
    +(punct ? 10 : 0)+(f.sides || saluted ? 80 : 0)+(f.listed || ending || caption && f.afterBody ? 30 : 0)-(f.appended ? 40 : 0)+(f.reach === 'body' && !f.more ? 20 : 0)-(f.joint ? 20 : 0)-(alone || doc || red && !prompt ? 20 : 0);
  // 靠右短行和紧挨日期、印章的名称像落款；同一行的日期也提供这个依据。
  // 单位名称太长折成两行时，上一行也算。
  const folded = (center || right) && f.gap && after && !after.gap && (after.center || after.right) && !after.punct && after.t.length <= 32 && lines[i+2]?.alone;
  const near = after?.alone || before?.alone && !bracket || after && /章[〕)]$/.test(after.t) || folded;
  const signer = (f.joint ? 48 : right ? 25 : center ? 5 : -11)+(near && !seal ? 38 : 0)+(joined ? 56 : 0)+(signed ? 50 : 0)-(f.more && !right && !center && !after?.alone && !before?.alone ? 40 : 0)
    -(!signed && (punct || heading || len > 32 && !joined || alone || seal || aux || doc || bracket || red || f.listed || ending || remark || caption || labelled || topic || center && large && !near || colon && (!after?.alone || /(?:号码?|电话|类型|地址|邮箱|时间)(?:\([^()]*\))?:$/.test(t))) ? 62 : 0);
  // 日期后的小字和括号行多为附注，印章提示不占落款一行。
  // 附注写在落款下面。紧跟在正文后面、和正文一样大的括号行，下面又是落款的，是正文的最后一句。
  const inside = bracket && f.afterBody && !f.closed && !right && !center && !red && !seal && !sealHint.test(t) && f.size === before?.size && !before.bracket && !/^(?:特此|专此|此致)/.test(before.t) && !/^\((?:联系|注|备注|此|以下|本页)|(?:主动|申请|不予|免予)公开|公开(?:方式|形式|属性|选项|类别)|正文.{0,3}(?:结束|到此)/.test(t) &&
    after && !after.cell && (after.right || after.sign) && (lines[i+2]?.alone || after.alone || after.joined);
  const note = f.remark && !f.appended ? 40 : inside ? -9 : f.more && !bracket ? -30 : seal || bracket || remark && f.closed ? 22 : heading || len > 50 ? -9 : f.closed && (f.size < size || red) ? 20 : f.closed ? 3 : -9;
  // 独立附件标记开启新内容，内含的标题、日期不应再算到主文。
  const prose = body+(f.appended ? 40 : 0);
  const appendix = f.attached || marker && f.appended ? prose+95 : f.appended
    ? Math.max(prose,title,f.closed ? Math.max(note,signer,alone ? 56 : 0) : 0)
    : prose-26;
  // 小字后留空、划线或换页，再用大字起头，前面的文字常是版头标注。
  const pre = f.stamp && !f.afterBody ? 50 : issued || (marker ? 25 : after?.size > f.size && (after.gap || after.rule || after.newPage) ? 18 : -4);
  // 文号、签发人和成文日期有固定骨架，版记和经办信息通常另起一行。
  const scores = {
    pre, red_head:redHead, doc_no:doc && !cited && !f.afterBody ? 58 : -43, issuer_person:issuer === 0 || cosign ? 56 : -42,
    title:cosign ? title-60 : title, subtitle:sub, contents:f.toc ? 160 : -60, addressee:to, body, aux:aux ? 56 : signed ? 15 : -35, signer,
    date:alone ? 56 : -50, note, appendix, imprint:imprint ? 55 : -15,
    // 纯标点和分隔符不延长正文，表内普通栏目也没有正文身份。
    unknown:f.cell ? 0 : /^[。!?;:、,.-]+$/u.test(t) && to < 0 && !(f.more && /^[.。]{2,}$/.test(t)) ? 50 : -50,
  };
  if (f.cell) for (const role of roles) if (!cellRoles.has(role)) scores[role] = -Infinity;
  if (f.frame) for (const role of roles) if (!frameRoles.has(role)) scores[role] = -Infinity;
  return scores;
}

// 先提示会改变整段范围的判断。正文末行经常邻接附注，比文号和日期更容易误报。
// 每处最多给几种备选，后面几种允许比提问的界限再低多少分。
const choices = 4, spread = 30;
// 分差小于 firm 的要用户点选，再大一些的只提醒看一眼。
const firm = {title:8,body_start:8,body_end:5,doc_no:12,signer:8,date:12,addressee:8,appendix:12};
// 日期差得多一些也会认错，留着备选好写出另一种可能。
const thresholds = {title:21,body_start:20,body_end:15,doc_no:25,signer:20,date:37,addressee:20,appendix:25};

function review(lines,plan,pins,settled) {
  const {path,states,scores,trace} = plan, doubts = [], margins = {};
  for (const [item,threshold] of Object.entries(thresholds)) {
    if (settled.has(item)) continue;
    const role = item.startsWith('body_') ? 'body' : item;
    const has = (i,r) => r === role || companion(lines[i],r) === role;
    const indices = [];
    for (let i = 0; i < path.length; i++) if (has(i,path[i])) indices.push(i);
    // 改变首行只能去掉本行或在它之前增加；末行同理，内部的变化不计。
    const first = item === 'body_start' || item === 'appendix', last = item === 'body_end';
    const selected = first ? indices.slice(0,1) : last ? indices.slice(-1) : indices;
    if (selected.length && selected.every(i => pins[i])) continue;
    // 逐行比较成员资格的改变，也涵盖从无到有、只多一行或只少一行的情形。每行留下改变后最好的一种。
    const flips = [];
    for (let i = 0; i < path.length; i++) {
      if (first && i > selected[0] || last && i < selected[0]) continue;
      const current = has(i,path[i]);
      let pos;
      for (let j = 0; j < states.length; j++) {
        const p = i*states.length+j;
        if (current !== has(i,states[j]) && scores[p] > (scores[pos] ?? -Infinity)) pos = p;
      }
      if (pos !== undefined) flips.push(pos);
    }
    flips.sort((a,b) => scores[b]-scores[a] || a-b);
    // 摇摆在落款和附注、附件之间的，两种都会换掉，不算没把握。
    const swing = flips.find(p => { const pair = [path[Math.floor(p/states.length)],states[p%states.length]]; return !(item === 'signer' && pair.includes('signer') && pair.some(r => ['note','appendix'].includes(r))); });
    if (swing !== undefined) margins[item] = plan.score-scores[swing];
    if (!flips.length || plan.score-scores[flips[0]] >= threshold) continue;
    // 最后一段算正文还是算附注、附件，都是要换掉的旧内容，不影响模板有哪些字段，提醒一声就够了。
    const [line,state] = [Math.floor(flips[0]/states.length),flips[0]%states.length], pair = [path[line],states[state]], minor = last && pair.every(r => ['body','aux','note','appendix','imprint','unknown'].includes(r)) ||
      // 是落款还是附注，两种都是要填的一栏。是落款还是附件里的文字，附件本来就默认清除，第一屏也看得到落款是哪一行。
      ['signer','date'].includes(item) && pair.every(r => [item,'signer','date','note','aux','appendix'].includes(r)) && pair.some(r => ['note','appendix'].includes(r));
    // 回溯完整备选，按这一项最后落在哪几行去重，把最可能的几种都交给用户挑。
    const alternatives = [], seen = new Set([selected.join()]);
    let reason;
    for (const pos of flips.slice(0,24)) {
      if (alternatives.length >= choices || plan.score-scores[pos] >= threshold+spread) break;
      const other = trace(pos), changes = {}, row = Math.floor(pos/states.length), all = [];
      for (let i = 0; i < path.length; i++) {
        if (other[i] !== path[i]) changes[i] = other[i];
        if (has(i,other[i])) all.push(i);
      }
      const at = first ? all.slice(0,1) : last ? all.slice(-1) : all;
      reason ||= '第 '+(row+1)+' 行像'+labels[path[row]]+'，也像'+labels[other[row]]+'。';
      if (seen.has(at.join())) continue;
      seen.add(at.join());
      alternatives.push({pins:changes,at});
    }
    doubts.push({item,lines:selected,alternatives,reason,...(plan.score-scores[flips[0]] >= firm[item] || minor ? {soft:true} : {})});
  }
  return {doubts,margins};
}

// 各项之间要对得上：落款到日期为止，标题中间不缺行。对不上的那几行调整分数，再排一遍。
function mend(main, path, rows) {
  let changed = false;
  const has = (i,role) => path[i] === role || companion(main[i],path[i]) === role, adjust = (i,role,by) => { if (Number.isFinite(rows[i][role])) { rows[i][role] += by; changed = true; } };
  const day = path.findIndex((_,i) => has(i,'date')), first = path.indexOf('signer');
  // 双方协议里，后一方的落款后面还有自己的日期。日期后面另有一栏等人签字的也留着。
  if (day >= 0 && first >= 0 && first <= day) for (let i = day+1; i < path.length; i++) {
    if (path[i] === 'signer' && !main[i].sign && !path.slice(i,i+6).some((_,k) => has(i+k,'date'))) adjust(i,'signer',-160);
  }
  // 标题是连着的几行。中间隔着文号的，上面的单位名称、刊名是红头，下面才是标题。
  const number = path.indexOf('doc_no'), below = number < 0 ? -1 : path.indexOf('title',number);
  if (below > 0 && below-number <= 3 && !main.slice(1,below+1).some(f => f.newPage) && main.slice(below).some((f,k) => path[below+k] === 'title' && f.type)) for (let i = 0; i < number; i++) if (path[i] === 'title' && !/关于/.test(main[i].t)) { adjust(i,'title',-160); adjust(i,'red_head',90); }
  for (let i = 1; i < path.length-1; i++) {
    const to = path.indexOf('title',i+1);
    if (path[i] !== 'title' && path[i-1] === 'title' && to > 0 && to-i <= 2 && !main[i-1].type && main.slice(i,to).every(f => !f.cell && f.center && f.size === main[i-1].size && !f.gap)) for (let k = i; k < to; k++) adjust(k,'title',160);
  }
  return changed;
}

/**
 * @param {Line[]} lines 主文档里有文字的段落，按出现顺序
 * @param {{pins?:Record<number,Role>, only?:Record<Role,{has(i:number):boolean}>, settled?:Set<string>, whole?:boolean, titled?:boolean}} options pins 是已经确定的段落身份，必须遵守。only 限定某种身份只能落在哪些行，settled 是用户已经定下、不必再问的项。whole 表示用户已确认整份就是一份公文，titled 表示标题的位置已经写明
 * @returns {{ kind:Kind, lines:Result[], doubts:Doubt[], margins:Record<string,number> }} margins 是每一项再差多少分就会认成别的样子，越小越没把握
 */
// 「附件：」「附：」「附表：」开头的一行，后面写着名称或者条目。写成一整句的说明不算。
const attaching = /^附(?:件|表|图|录)?(?:[一二三四五六七八九十]|\d{1,2})?:/;
/**
 * 正文末尾附件说明的每一行：开头那一行，下面编了号的条目，条目太长折下来的半行。只传出去作记号，不改归类。
 * 折下来的半行没有编号，也没有写完一句话；遇到编号更大的章节、一整句话、等人填的「某某：」就停。
 */
function entries(lines, path) {
  const own = new Set(), told = x => /[。;]$/.test(x.t) && x.t.length > 40;
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i];
    if (own.has(i) || !['body','note'].includes(path[i]) || f.cell || !attaching.test(f.t) || told(f)) continue;
    const rows = [];
    for (let k = i+1; k < lines.length && k <= i+30; k++) {
      const x = lines[k];
      if (path[k] !== path[i] || x.cell || told(x) || /^(?:特此|专此)|:$/.test(x.t) || attaching.test(x.t) || !/^(?:\d+[.、]|[表图][一二三四五六七八九十\d]+:?)/.test(x.t) && (x.heading || x.t.length > 40 || x.t.includes(':'))) break;
      rows.push(k);
    }
    // 只写着「附件：」的，下面要有条目。
    if (/:$/.test(f.t) && !rows.length) continue;
    for (const k of [i,...rows]) own.add(k);
  }
  return own;
}
export function outline(lines, options = {}) {
  if (!lines.length) return {kind:'other',lines:[],doubts:[]};
  const groups = gather(lines,options), first = groups.map(g => g[0]);
  if (groups.length === lines.length) return read(lines,options);
  const at = {}, pins = {}, only = {};
  groups.forEach((g,k) => { for (const i of g) at[i] = k; if (options.pins?.[g[0]]) pins[k] = options.pins[g[0]]; });
  for (const [role,rows] of Object.entries(options.only || {})) only[role] = {has:k => rows.has(first[k])};
  const {kind,lines:made,doubts,margins} = read(groups.map(g => ({...lines[g[0]],text:g.map((i,k) => k ? lines[i].text.trim() : lines[i].text).join('')})),{...options,pins,only});
  const spread = list => list.flatMap(k => groups[k]);
  return { kind, margins, lines:lines.map((_,i) => ({...made[at[i]],...(first[at[i]] === i ? {} : {tail:true})})), doubts:doubts.map(d => ({ ...d, lines:spread(d.lines),
    reason:d.reason.replace(/第 (\d+) 行/g,(_,n) => '第 '+(first[n-1]+1)+' 行'),
    alternatives:d.alternatives.map(a => ({ ...a, pins:Object.fromEntries(Object.entries(a.pins).flatMap(([k,role]) => groups[k].map(i => [i,role]))), ...(a.at ? {at:spread(a.at)} : {}) })) })) };
}
// 用表格摆放的落款：全文最后一张小表格里只有单位、签字的位置和日期，按普通的几行看。
function framed(all) {
  const last = all.findLastIndex(f => f.cell), {table} = all[last] || {};
  if (!table || all[last+1] && !all[last+1].marker) return;
  const own = all.filter(f => f.table === table), at = all.indexOf(own[0]), above = all[at-1];
  // 几个日期各不相同的是日程，不是落款。
  if (new Set(own.filter(f => f.alone && /\d/.test(f.t)).map(f => f.t)).size > 1) return;
  if (own.length <= 8 && above && !above.cell && above.punct && own.some(f => f.alone) && own.every(f => f.alone || f.sign || f.party || names.test(f.t))) for (const f of own) Object.assign(f,{cell:false,frame:true});
}
// 正文里的「公示时间：」「申请日期：」写的是事情本身。上面没有落款，下面还有正文或者真正的成文日期的，都不是落款的日期。
const noticeDay = /^(?!承诺|填报|填表|签|成文|制表|编制|落款)(?:[^:。;,]{2,8}(?:日期|时间|期限)|时间):/;
function timetable(lines) {
  const prose = f => !f.cell && !f.bracket && f.punct && f.t.length >= 20 && !/^(?:备注|附注|说明|注):/.test(f.t);
  const party = /^(?:[甲乙丙丁]方|[^:。;,]{1,4}[人方])(?:\([^()]*\))?:/;
  // 每一行下面到附件为止：有没有正文，有没有另外的成文日期，中间隔没隔着别的签字方，有没有别的内容。
  const under = [];
  let text = false, dated = false, other = false, below = false;
  for (let i = lines.length-1; i >= 0; i--) {
    const f = lines[i];
    under[i] = {text,dated,other,below};
    if (f.cell) continue;
    if (f.marker && !(f.colon && dated && listed(lines,i,f.newPage))) text = dated = other = below = false;
    if (prose(f)) text = true;
    if (f.joined && !/^(?:有效|截[至止]|自|至)/.test(f.t) || f.alone && (f.right || f.center || !noticeDay.test(f.t))) { dated = true; other = false; }
    else if (f.party && party.test(f.t)) other = true;
    if (f.alone || f.joined || f.heading || prose(f) && f.t.length >= 25) below = true;
  }
  // 写在签字栏下面的：正文之后写着签字盖章的，时间就是签字的时间。「申请人：」「甲方：」在正文里也常见，
  // 下面另有成文日期的不算，除非时间空着等人签，或者往下还有另一方；同一个时间几方各写一遍的，几方一样处理。
  // 没有别的日期的，要么后面不再有正文，要么日期和它是一对（申请人、申请日期）。
  let seen = false, sealed = false, open = false, who = '', kept = '';
  for (const [i,f] of lines.entries()) {
    const {text,dated,other,below} = under[i], above = lines[i-1];
    if (f.sign || f.party || f.joint) {
      sealed ||= (seen || !text) && (f.joint || /盖章|公章|签字|签名|签章/.test(f.t));
      open = true; who = f.t.slice(0,2);
    } else if (!f.cell && (f.heading || prose(f))) { sealed = open = false; kept = ''; }
    seen ||= prose(f);
    const name = f.t.slice(0,f.t.indexOf(':')+1), blank = !/[\d〇零一二三四五六七八九十]/.test(f.t);
    // 同一个时间写了两遍的，是各方各自签的。
    const twice = lines.some((x,j) => j !== i && x.alone && !x.cell && x.t.startsWith(name));
    // 公告里说到合同哪天签订的，下面接着写正文、另有落款日期。
    const told = seen && text && dated && !blank && !twice && /^签(?:订|约|署)(?:日期|时间):/.test(f.t);
    if (f.cell || !f.alone || !noticeDay.test(f.t) && !told || !below || f.right || f.center || sealed) continue;
    const own = name === '时间:' || name.startsWith(who);
    if (!text && !dated && twice) continue;
    if (open && (!text && !dated || seen && (kept === name || own && (!dated || other) || blank && !/^(?:公[示告]|报名|会议|活动|开标|截止|听证|考试|面试|培训)/.test(name)))) { kept = name; continue; }
    // 紧挨在标题下面的「发布时间：」是公文自己的日期。
    if (!seen && above?.center && /\d/.test(f.t) && /^(?:发布|公布|印发)/.test(name)) continue;
    // 上一行写着单位的，这一行多半是落款的日期。下面另有成文日期时，「拟录用单位：」「实施机构：」说的是公示的事。
    if (above && (above.right || above.alone && !dated || !above.party && (dated ? !text && names.test(above.t) : names.test(above.t) || issuing.test(above.t)))) continue;
    f.alone = false; f.event = true;
  }
}
function read(lines, options) {
  const pins = options.pins || {}, only = options.only || {}, all = lines.map(describe), size = bodySize(all);
  framed(all);
  timetable(all);
  contents(all);
  const guess = classify(all,size,options), {split} = guess;
  foresee(all.slice(0,split));
  const kind = options.whole ? 'single' : guess.kind;
  const doubts = [];
  if (!options.whole && guess.margin < 3) doubts.push({item:'kind',lines:[],alternatives:[],reason:'这份材料的版式不够明确，请确认它是否是一份独立公文。'});
  const main = kind === 'multiple' ? all.slice(0,split) : all;
  let path = [], margins = {};
  if (kind !== 'form' && kind !== 'other') {
    // 表格里填好的日期、单位不决定全文的先后，只当作间隔。
    const pin = i => pins[i] && (main[i].cell && !cellRoles.has(pins[i]) || main[i].frame && !frameRoles.has(pins[i])) ? 'unknown' : pins[i];
    const rows = strict => main.map((f,i) => {
      const row = score(main,size,i);
      for (const role of roles) {
        if (pin(i) ? pin(i) !== role : options.titled && role === 'title' || only[role] && !only[role].has(i)) row[role] = strict ? -Infinity : row[role]-200;
      }
      return row;
    });
    // 表格外已经有标题、也写过正文的，后面表格里居中的字不会再是标题。
    const titled = table => { const at = main.findIndex((f,i) => !f.cell && table[i].title >= 39), prose = at < 0 ? -1 : main.findIndex((f,i) => i > at && !f.cell && !f.center && f.t.length >= 25); if (prose > 0) for (let i = prose+1; i < main.length; i++) if (main[i].cell && !pins[i]) table[i].title = -Infinity; return table; };
    // 同一个标题分成几行时，中间不会再空一行。
    const apart = i => main[i].gap && !pins[i] ? -80 : 0;
    let table = titled(rows(true)), plan = decode(table,{title:4},transition,apart);
    if (Number.isFinite(plan.score) && mend(main,plan.path,table)) plan = decode(table,{title:4},transition,apart);
    // 定下来的身份彼此矛盾、排不出任何顺序时，放宽限制重新判断，不能拿无效的结果往下走。
    if (!Number.isFinite(plan.score)) {
      plan = decode(rows(false),{title:4},transition,apart);
      if (kind === 'single' && !options.whole) doubts.push({item:'kind',lines:[],alternatives:[],reason:'有几处内容的先后顺序不像一份普通公文，请确认它是否是一份独立公文。'});
    }
    path = plan.path;
    const found = review(main,plan,pins,options.settled || new Set());
    doubts.push(...found.doubts);
    margins = found.margins;
  }
  const attached = entries(all,path);
  return {kind,...(guess.nature ? {nature:guess.nature} : {}),lines:all.map((f,i) => ({...result(f,path[i] || pins[i] || 'unknown',only,i),...(f.frame ? {frame:true} : {}),...(attached.has(i) ? {listed:true} : {})})),doubts,margins};
}
