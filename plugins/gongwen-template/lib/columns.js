import { aliases, normal } from './blocks.js';
import { isSurname } from './person.js';

/** 词表里的写法列成一个个词：「联系人?」是「联系」和「联系人」。只认竖线、括号、问号、方括号和斜杠转义。 */
export function wordsIn(list) {
  let at = 0;
  const cross = (a, b) => a.flatMap(x => b.map(y => x+y));
  const either = () => {
    const found = [];
    for (;;) {
      let now = [''];
      while (at < list.length && list[at] !== '|' && list[at] !== ')') {
        let next;
        if (list.startsWith('(?:',at)) { at += 3; next = either(); at++; }
        else if (list[at] === '[') { const end = list.indexOf(']',at); next = [...list.slice(at+1,end)]; at = end+1; }
        else { if (list[at] === '\\') at++; next = [list[at++]]; }
        if (list[at] === '?') { at++; next = [...next,'']; }
        now = cross(now,next);
      }
      found.push(...now);
      if (list[at] !== '|') return found;
      at++;
    }
  };
  return either();
}
/**
 * 整个名称是不是由词表里的词一个接一个拼成的。一个词一个词往前走，走过的地方不再走第二遍：
 * 写成「(?:姓名|…)+」的正则，同一个词在几张表里都有时，每多一个词就慢几倍，十几个词能卡住十秒。
 * tail 是末尾有多长一截全是这些词。
 */
function speller(...lists) {
  const words = new Set(lists.flatMap(wordsIn).filter(Boolean)), most = Math.max(...[...words].map(w => w.length));
  const reach = (t, from) => { const ok = new Set([from]); let end = from; for (let i = from; i < t.length; i++) if (ok.has(i)) for (let n = 1; n <= most && i+n <= t.length; n++) if (words.has(t.slice(i,i+n))) { ok.add(i+n); end = Math.max(end,i+n); } return end === t.length; };
  return { test:t => t !== '' && reach(t,0), starts:t => [...words].some(w => t.startsWith(w)), tail:t => { let i = 0; while (i < t.length && !reach(t,i)) i++; return t.length-i; } };
}

// 栏目名：「联系人：」「（盖章）」这些每一份都有、只换后面内容的字。一行里哪几个字是栏目名，只在这里认；
// 这一行归到哪一类、内容怎么处理，由 structure.js 定，和栏目名留不留没有关系。
// 栏目名会留在母版里，只认通用的词。「王五联系电话：」带着姓名，交给用户决定。
export const columnWords = [
  '单位','部门','科室','处室','院系','机构','办公室','项目','办公','值班','业务','技术','服务','咨询','监督','举报','会议',
  '承办','经办','解读','主办','协办','会签','负责','联系','报送','报告','填报','填表','审核','审批','签发','校对','拟稿','编辑','主编','编印','编发','承诺','申请','申报','报考','报名','推荐','确认',
  '法定','代表','紧急','直系亲属','主要','主管','分管','本人','人员','人','姓名','名称','全称','职务','职称','身份','证件',
  '电话','手机','固话','传真','邮箱','电子邮件','电子邮箱','电子信箱','邮件','邮编','邮政编码','编码','地址','地点','时间','日期','方式','号码','号','证','账号','账户','户名','开户','银行',
  '居民','考生','学生','导师','复试','报考','所在','班级','年级','学历','学位','答复','办理','类别','类型','密级','份号','编号','序号','文号','期号','出席','列席','请假','缺席','参会','参加','主持','记录','发送','主送','抄送','备注','页数','份数','性别','岗位','专业','学号',
  '证券','股票','债券','转债','代码','简称','公告','网址','领导',
  // 「和」是姓氏，不收。
  '及','或','[、/()]'].join('|');
// 「公司联系人」是栏目，「邮政公司联系人」「技术服务部经办人」带着具体单位，所以这些字眼只能出现在最前面。
const heads = ['公司','企业','学院','学校','院校','院','校','系','部','处','科','室'], columnMade = speller(columnWords);
/** 整个名称都由最常用的栏目词拼成，一看就是联系人一类的栏目。 */
export const columnName = { test:text => text.length <= 24 && (columnMade.test(text) || heads.some(h => text.startsWith(h) && columnMade.test(text.slice(h.length)))) };
// 版记里写给谁的几行：抄送、抄报、分送、报送、发。
export const copyName = '[抄分报发呈][送报]?';
const rowName = new RegExp('^(?:'+copyName+'|主?送|年月日)$');
// 签名栏只认通用的栏目词。「某某公司（盖章）」「王五（签字）」带着具体名称，要当字段换掉，不能留在母版里。
// 审批表里一栏一栏签字的几步，「初审（签名）」是栏目，不是姓名。
const steps = '初审|复审|终审|会审|审核|审定|审签|审批|审阅|复核|核稿|核签|核准|校对|校核|拟稿|起草|签发|签批|会签|承办|经办|代办|批准|验收|监制|制单|制表|填报|填表|记录';
const signWords = '(?:'+steps+'|法定|被?授权|委托|受托|项目|课题|研究者|参与者|工会|主席|单位|部门|机构|企业|公司|学院|学校|党组织|院|校|系|部|主管|主要|全称|名称|姓名|领导|代表|负责|承诺|申请|申报|推荐|确认|移交|接收|报考|报名|应征|参选|投标|报价|人员?|本人|家长|甲方|乙方|手写|或|[/、]|\\((?:印刷体|身份证号|部门|课题|主要负责人|直系亲属|承租方|甲方|乙方)?\\))*';
export const signMark = '(?:\\((?:主要负责人|负责人|承租方|手|亲笔)?(?:签字|签名|签章|盖章|公章|鲜章|签)\\)|签字|手签|签名|签章|盖章|公章|鲜章)';
const signShape = new RegExp('^'+signWords+'(?:'+signMark+'|(?:承诺|申请|确认)人):?_*(?:'+signWords+signMark+':?_*)?(?:(?:签[订署字名])?(?:日期|时间):_*(?:年_*月_*日)?)?$');
/** 整行都是签字栏。签字栏都很短，横线不算在内；先看长短再比，一段几万字、翻来覆去都是这些词的话也不会反复去试。 */
export const signLine = { test:text => text.length <= 80 || text.replace(/_+/g,'').length <= 80 ? signShape.test(text) : false };
// 能原样留在母版里的栏目名，一个栏目一个完整名称。并排几个栏目时逐个核对，免得把已经填写的单位当成栏目。
const unitName = '(?:(?:公告|公示|发文|发布|制定|编制|编印|印发|委托|受托|主管|主办|承办|协办|经办|建设|施工|监理|用工|派出|举办|权利义务承接|承接|事业|评估|评估主体|报送|填报|申报|申请|推荐|承诺|移交|接收|投标|报价|应征|联系)?(?:单位|机关|机构|部门|科室|企业|公司)(?:名称|全称)?)';
const personName = '(?:法定代表人?|被?委托人|受委?托人|被授权人|法人代表|授权代表|委托代理人|主要负责人|分管领导|主管领导|实际控制人|负责人|承诺人|申请人|申报人|报考人员?|报名人|推荐人|经办人|代办人|承办人|报送人|紧急联系人|联系人|审核人|审批人|签发人|填表人|填报人|制表人|校对人?|拟稿人|移交人|接收人|报价人|投标人|应征人|领导|本人|家长)';
const contactName = '(?:(?:联系|办公|单位|值班)?电话|联系方式|手机号?码?|传真|(?:电子)?邮箱|(?:联系|通讯|通信|单位)?地址|邮编|邮政编码|身份证号?码?|姓名|职务|职称)';
const dayName = '(?:(?:公告|公示|承诺|申请|申报|填报|填表|签订|签署|签字|签名|发布|成文|报送|制表|编制|印发|检查|会议|活动|公布|制定|批准|审核|审批|登记|受理|送达|联系)?(?:日期|时间))';
const nameMark = '(?:\\((?:单位|主要负责人|负责人|直系亲属|承租方|手写|亲笔)?(?:公章|盖章|签章|签字|签名|盖单位章|单位章|手印|签)?\\)|手写签名|签字|手签|签名|签章|盖章|公章)?';
const labelName = new RegExp('^(?:(?:'+[unitName,personName,contactName].join('|')+')'+nameMark+'|'+dayName+')$');
export const isLabel = text => { const t = normal(text).replace(/_/g,''); return t.length <= 30 && labelName.test(t); };
// 签字、盖章的栏目叫什么的都有，「考生签名」「供应商名称（盖章）」「法人代表或经营者（签名）」，一个个收不全，拆成词来认：
// 整个名称都由下面的通用词拼成，去掉签字盖章和括号以后，末尾落在一类人、一类单位或者「名称」「意见」上。
// 人名、单位的字号拆不出通用词，不管姓氏多少见、夹在哪里都过不了。认不出的整段换掉，由自检提醒，这里宁可少认。
const word = {
  who:'代表人?|负责人|法人(?:代表)?|[代受委]托?(?:理|托)人|被?委托人|受委托人|执行人|经[办手]人|联系人|申请人|承诺人|声明人|证明人|见证人|担保人|保证人|监护人|责任人|当事人|被?调查人|询问人|记录人|介绍人|推荐人|邀请人|[出受转]让人|挂牌人|竞得人|[投招]标人|采购人|[发承]包人|[出承]租人|借款人|[收付领]款人|领取人|签收人|收件人|(?:受)?送达人|报名人|填[表报]人|制表人|[审复]核人|审批人|批准人|签发人|验收人|检查人|移交人|接收人|完成人|供应商|生产商|经销商|代理商|承包商|获?资助者|举办者|研究者|参与者|参加者|受[试检]者|患者|志愿者|经营者|管理者|使用者|作者|译者|考生|学生|研究生|家长|教师|导师|辅导员|班主任|运动员|教练员|裁判员|领队|队长|组长|班长|科长|处长|校长|院长|矿长|厂长|站长|所长|书记|主任|主席|总?经理|董事长?|监事|会计|出纳|股东|专家|评委|委员|会员|职工|员工|职员|人员|个人|本人|人才|领导|家属|工程师|建筑师|设计师|医[师生]|律师|厨师|[甲乙丙双]方|(?:出租|承租|采购|供货|鉴证|委托|受托|合作|建设|施工|监理)方',
  unit:'单位|企业|公司|机构|组织|部门|科室|处室|院系|学院|学校|党委|党组|党组织|党支部|党总支|支部|工会|团委|小组|团队|委员会|理事会|董事会|业主(?:大会)?',
  name:'名称|全称|简称|姓名|意见|日期|时间|职务|职称|联系电话|联系方式|电话|手机号?码?|身份证号码?',
  kind:'所在|所属|上级|下级|主管|分管|直属|主体|主要|第[一二三]|全体|所有|共同|授权|委托|受托|代理|代为|法定|响应|报价|投标|招标|供应|采购|销售|生产|施工|建设|监理|设计|勘察|评审|评估|审计|审核|审批|鉴证|检测|检验|教学|科研|学术|研究|培养|实习|用人|聘用|录用|应聘|应征|劳务|派遣|社会|人事|财务|后勤|行政|技术|质量|安全|管理|工作|公示|起草|编制|捐资|捐赠|实施|合作|推荐|申报|申请|承诺|项目|课题|校外|校内|集体|获得|知情|同意|职能|业务|联合|牵头|参与|调查|注册|成员',
  sign:'签字|签名|签章|盖(?:公|印)?章|公章|印章|手签|手写|亲笔|打印|印刷体|[按捺]?(?:指印|手印)|加盖',
  // 「盖」「章」「和」「须」都是姓氏，单字不收，免得「盖处长」「和主任」拼得出来。
  link:'或者?|及|其|并|需|[、/]'
};
const ending = word.who+'|'+word.unit+'|'+word.name, linking = speller(word.link), plainWords = speller(ending,word.kind,word.sign,word.link), signTail = speller(word.sign,word.link);
const endsWell = new RegExp('(?:'+ending+')$');
// 括号不看。不能从「或」「及」这样的连接词写起。
const made = (list, t) => { const own = t.replace(/[()]/g,''); return !linking.starts(own) && list.test(own); }, trimmed = (list, t) => { const own = t.replace(/\([^()]*\)/g,''); return own.slice(0,own.length-list.tail(own)); };
// 「建设」「联合」「技术」「证券」都是普通词，拼在单位词前面就成了一家具体的单位：「建设银行联系人」「技术学院电话」。
// 单位词前面什么都没有，或者只写着它是哪一方、谁所在的（「申报学院」「申请人所在公司」「学院党委」），才说得清不是哪一家。
const agencies = /公司|集团|银行|学校|学院(?!长)|大学|中学|小学|医院|办公室|委员会|理事会|董事会|工会|团委|党委|党组|党支部|党总支|支部|政府|中心/g;
const whose = speller(word.who,word.unit,personName,'所在|所属|所有|上级|下级|主管|分管|直属|主体|主要|第[一二三]|全体|共同|授权|委托|受托|报价|投标|招标|采购|供货|供应|申报|申请|推荐|承诺|承办|主办|协办|承担|承接|报送|报名|报考|填报|用人|用工|聘用|录用|应聘|实习|培养|派遣|派出|牵头|参与|参加|开户|毕业|就读|会签|收款|付款|校内|校外|项目|课题|机关|院校|学生|导师|被?(?:行政)?处罚|学术|学位|评审|评标|劳务派遣|是否|校|院|系|本|该|各|原|现|及|或|和|与|[、/]');
/** 名称里说的是不是具体哪一家单位。括号里面、外面各看各的。 */
export const particular = name => name.split(/[()]/).some(t => [...t.matchAll(agencies)].some(m => m.index && !whose.test(t.slice(0,m.index))));
/** 是不是栏目名。识别时决定留不留、编译时核对留下的字，都只问这一个函数。 */
export function columnTitle(text) {
  const t = normal(text).replace(/_/g,'').replace(/\(章\)/g,'(盖章)');
  // 名称断成两行，只剩半个括号的，不算。
  if (t.split('(').length !== t.split(')').length) return false;
  if (!(labelName.test(t) && t.length <= 30 || columnName.test(t) || signLine.test(t))) {
    if (t.length < 2 || t.length > 40 || !made(plainWords,t)) return false;
    const core = trimmed(signTail,t);
    if (core && !endsWell.test(core)) return false;
  }
  return !particular(t);
}
// 用来说明是谁的几个词，认姓名栏时也用。
export const roleWords = '校方|企业方|用人|课程|登记|注册|联络|参会|交流|收件|收货|班长|班主任|辅导员|团长|领队|队长|组长|主任|配偶|父亲|母亲|子女|监护|家长|合伙|法人|团队|成员|核心|其他|基本|信息|情况|保密|期限';
// 识别时多认的：联系方式多几种写法，名称可以停在一类人（「申请者」「监理员」）、一个步骤或者栏目词上。全部由通用词拼成，拼不出人名和单位名。
// 正文开头结尾那几栏常用的词，会议、课题、作品、案件各一批。每个都是说一种事的普通词，凑不成人名和单位名；单字一律不收。
const matters = '成员|议题|议程|主审|指导|案由|住所地?|领域|年份|年限|年度|品牌|规格|型号|版本号?|经费号?|产品|作品|参赛|书稿|研究|课题|编写|审稿|责任编辑|听证员?|听证组|陈述人|书记员|住址|主体资格|证照|毕业|团队|汇报人|列席人|承担|联络员|被?行政处罚人|被?处罚|会议|现场|专职|兼职|出访';
const contact = '(?:统一社会信用代码|固定电话|座机(?:号码?)?|(?:电子|邮政)信箱|'+contactName+')', wide = {end:[ending,'部室','(?:'+word.kind+'|'+steps+')(?:人|者|员)',personName,contact,steps,columnWords,matters].join('|'),sign:word.sign+'|印(?:指印|手印)|签[字名章]处'};
const wideWords = speller(wide.end,word.kind,wide.sign,word.link,roleWords), wideEnd = new RegExp('(?:'+wide.end+')$'), wideTail = speller(wide.sign,word.link);
/**
 * 识别时认不认作栏目名，比 columnTitle 宽一些。只有 columnTitle 不认得的才算多认，要写进 names，编译时才放行，保存前照样列给用户核对。
 * 判断能不能留在母版里的 judge 只用 columnTitle，不用这个。
 */
export function readsAsTitle(text) {
  if (columnTitle(text)) return true;
  const t = normal(text).replace(/_/g,'').replace(/\(章\)/g,'(盖章)');
  if (t.length < 2 || t.length > 40 || t.split('(').length !== t.split(')').length) return false;
  if (!made(wideWords,t)) return false;
  const core = trimmed(wideTail,t);
  // 「机构编制委员会办公室」说的是一个单位。
  if (core && !(wideEnd.test(core) && !/(?:委员会|办公室|党委|党组|工会|团委|理事会|董事会|银行)$/.test(core))) return false;
  return !particular(t);
}
/** 开头「承诺日期：」一类栏目名的长度，没有时为 0。 */
export function dayLabel(text) {
  const m = /^\s*([^:：]{2,10})[:：]/.exec(text);
  return m && new RegExp('^'+dayName+'$').test(normal(m[1])) ? m[0].length : 0;
}
// 版记里的「（共印＿份）」。份数还写在里面的不算。
const copiesLeft = /[（(]?\s{0,3}(?:存\s{0,3}档\s{0,3})?共\s{0,3}印\s{0,3}[:：]?\s*_+\s*份\s*[）)]?/;
/**
 * 会原样留在母版里的文字，是否只有栏目名和标点。编译时用它再核对一遍。
 * own 只有识别时按栏目拆开的行才有，是这一行里 columnTitle 不认得、识别时另外认出来的名称，见 structure.js 的 markNames。
 * 有 own 的，行首的「1、」和空着的「　年　月　日」也不算内容。「年　　级：」「年　　龄：」是字中间空开的栏目名，不是日期。
 */
export function onlyLabels(text, own) {
  text = text.replace(copiesLeft,'');
  if (own) return ownLabels(text,x => columnTitle(x) || own.some(y => bare(y) === x));
  const plain = normal(text).replace(/[_。，、；;,.\-—]/g,'');
  return plain.length <= 60 && signLine.test(plain) || plain.split(':').every(x => {
    // 「（抄报：……）」的括号跨在栏目两边。
    const name = x.replace(/^\((?!.*\))/,'').replace(/^([^(]*)\)$/,'$1');
    return !name || columnTitle(name) || rowName.test(name);
  });
}
/** 识别时看一段是不是只有栏目名、没有内容，认名称和 readsAsTitle 一样宽。能不能留在母版里，另由编译核对。 */
export const titlesOnly = text => ownLabels(text,t => readsAsTitle(t) || onlyBracket.test(t) && sealed(t));
const bare = x => normal(x).replace(/[。，、；;,.\-—]/g,'').replace(/^\((?!.*\))/,'').replace(/^([^(]*)\)$/,'$1');
function ownLabels(text, titled) {
  const rest = text.replace(/^\s*\d{1,2}[、.．](?!\d)/,'').replace(/(?<![^\s_:：）)])年(?:[\s_]*月(?:[\s_]*日)?)?(?![^\s_。，（(]|[\s_]+[\u4e00-\u9fa5]\s*[:：])/g,'  ');
  const is = x => { const t = bare(x); return !t || titled(t) || rowName.test(t); };
  // 几栏之间没有冒号的，隔着一大段空格或者后面跟着括号的再拆开看。
  return onlyLabels(rest) || rest.length <= 2000 && rest.split(/[:：_]/).every(x => is(x) || x.split(/\s{2,}|\t|(?=[（(][^（()）]*[）)]\s*$)/).every(is));
}
// 「时　间：」「参会人员：」一类短名称带着冒号的一行，和用制表位、一大段空格隔开的「时间　　　上午9点」。名称是什么都行，只看排法；能不能留在母版里另由 onlyLabels 定。
// 冒号后面整段取下来再去掉两头的空白，不在正则里去：中间隔着一长串空格的会越算越慢。
const shaped = /^\s*(?![（(]?(?:\d|[一二三四五六七八九十]+[、.．）)]|第[一二三四五六七八九十\d]+(?:[条章节项]|部分)))([\u4e00-\u9fa5][^:：。，；;,!！?？《》“”]{0,18}?)\s*[:：](.*)$/s, tabbed = /^\s*([\u4e00-\u9fa5](?:[\u4e00-\u9fa5]| (?=[\u4e00-\u9fa5])){1,10})(?:\t|\s{3,})(.*)$/s;
const toWhom = /(?:局|厅|委|办|部|处|室|院|校|会|中心|公司|政府|单位|机关|组织|同志|先生|女士|们)(?:\([^()]*\))?$/, vacant = /^[_\s\-—XＸx×〇○Oo*＊.．…年月日时分（）()\[\]〔〕【】]*$/, leads = /(?:如下|下列|以下|包括|分别(?:为|是)|其中|名单)[^。]{0,12}[:：。]?$|[:：]$/, sentence = /[。；;!！?？]$/;
/** 逐行看是不是栏目、是不是接着上一栏写的。每行只读一遍，后面反复来问也不重算。 */
function columnRows(rows) {
  const texts = rows.map(r => r.text.trim()), known = [], read = i => known[i] !== undefined ? known[i] : known[i] = one(i);
  const one = i => {
    const r = rows[i], m = r && !r.heading && !r.listed && (shaped.exec(r.text) || tabbed.exec(r.text)), name = m && normal(m[1]), value = m && m[2].trim();
    // 「示例市教育局：」「各示例单位：」冒号后面空着的，是写给谁的，不是栏目。
    const to = name && !value && toWhom.test(name) && !readsAsTitle(name);
    return name && !to && name.length <= 14 && !/如下|下列|以下/.test(name) && (shaped.test(r.text) || readsAsTitle(name)) ? {name,value} : null;
  };
  // 名单、说明写不下，折到下面的几行，跟着上一栏。再往下还要有别的栏目。
  const folded = i => { let j = i; while (j < i+4 && rows[j] && !rows[j].heading && !rows[j].listed && texts[j].length <= 60 && !/[:：。]/.test(texts[j])) j++; return j > i && !!read(j); };
  // 「陈某某　　吕某某」一排姓名接着一排，后面没有别的栏目也是同一栏的。
  const roll = t => /^[\u4e00-\u9fa5、\s]+$/.test(t) && /[\u4e00-\u9fa5]\s+[\u4e00-\u9fa5]/.test(t);
  // 最后一行只剩一个人的，紧跟着才算。
  const rolls = i => !!rows[i] && !rows[i].heading && !rows[i].listed && (roll(texts[i]) || !rows[i].gap && /^[\u4e00-\u9fa5]{2,3}$/.test(texts[i]));
  // 第 i 行自己不是栏目，能不能接着上一行往下写。上一栏写的是一排姓名、或者上一行也是接着写的，才接得上姓名。
  const goes = i => folded(i) || (read(i-1) ? roll(read(i-1).value) : true) && rolls(i);
  return { texts, read, goes };
}
const long = x => sentence.test(x.value) && x.value.length >= 15;
/**
 * 正文区里成组的栏目：连着两行以上都是「短名称：内容」，名称不相同，后面和叙述分得开；或者有空着等人填的。
 * rows 是正文区里有字的每一段，按先后排：text、heading（标题或编了号的一条）、listed（附件条目）、gap（上面空了一行）。返回每一段的 'head'、'tail'、'mid' 或空。
 * 不算的：上一行是引出清单的话；在编了号的一节里面；一半以上写成完整的一句话；整个正文区只有这几行，拿走就没有正文了。
 */
export function columnGroups(rows) {
  const place = rows.map(() => ''), numbered = rows.findIndex(r => r.heading), {texts,read,goes} = columnRows(rows);
  for (let i = 0; i < rows.length; i++) {
    const own = [];
    let k = i;
    for (let x; (x = read(k)) || own.length >= 2 && goes(k); k++) if (x) own.push(x);
    const end = k, same = new Set(own.map(x => x.name)).size < 2;
    // 开头几栏下面紧接着「认定的事实：经调查，……。」写成整句的，从那一行起是正文。
    while (!i && own.length > 2 && long(own.at(-1)) && k > 1 && read(k-1)) { own.pop(); k--; }
    const names = new Set(own.map(x => x.name)).size;
    // 一连几百行都叫一个名字的，从中间哪一行数起都凑不成一组，直接跳过去。
    if (names < 2) { if (same) i = Math.max(i,end-1); continue; }
    // 分得开：后面空了一行，是标题、附件，或者一段写完整的话。
    const below = rows[k], apart = !below || below.heading || below.listed || below.gap || texts[k].length >= 25 || sentence.test(texts[k]), blank = own.some(x => vacant.test(x.value));
    const told = own.filter(long).length*2 >= own.length, inside = i > 0 && (leads.test(texts[i-1]) || rows[i-1].heading || k < rows.length && numbered >= 0 && numbered < i);
    if (names*2 >= own.length && !told && !inside && (blank || apart) && (i > 0 || rows.slice(k).some(r => !r.listed))) place.fill(i ? k < rows.length ? 'mid' : 'tail' : 'head',i,k);
    i = k-1;
  }
  return place;
}
/** 最后一行是正文。紧挨在它上面、一直排到它为止的一组栏目从第几行开始，没有时返回最后一行。算不算一组和 columnGroups 开头那一组一样，从下往上只走一遍。 */
export function groupAbove(rows) {
  const {read,goes} = columnRows([...rows.slice(0,-1),{...rows.at(-1),heading:true}]), to = rows.length-1, names = new Set();
  let best = to, count = 0, told = 0, after = to;
  // 最末一栏写成整句的，从那一行起是正文，凑不成一组。
  const tail = read(to-1) && long(read(to-1));
  for (let i = to-1; i >= 0; i--) {
    const x = read(i);
    // 接着往下写的几行，上面至少要有两栏。
    if (!x) { if (!goes(i)) break; after = i; continue; }
    names.add(x.name); count++; told += long(x);
    if ((after === to || after-i >= 2) && names.size >= 2 && names.size*2 >= count && told*2 < count && !(tail && count > 2)) best = i;
  }
  return best;
}
/** 整段只有栏目名和空白，等人手写。 */
export const blankColumns = text => {
  // 「日期：＿＿年＿＿月＿＿日」也是空着的。
  const names = text.replace(/([:：])[\s_]*年[\s_]*月[\s_]*日[\s_]*$/,'$1').split(/[:：]/);
  return signLine.test(normal(text)) || names.length > 1 && !normal(names.at(-1)).replace(/_/g,'') && names.slice(0,-1).every(x => isLabel(x.replace(/^[\s_]+/,'')));
};
// 「代表：」「竞得人：」「甲方（盖章）：」和整行的下划线，是空着等人签的位置。
const sides = '(?:[甲乙丙丁]方|(?:出让|受让|竞得|挂牌|委托|受托|发包|承包|出租|承租|出借|借用|采购|供应|建设|施工|移交|接收)(?:人|方|单位)|(?:法定|授权|委托)?代表人?)';
export const emptySpot = text => new RegExp('^(?:'+sides+nameMark+':_*)+$|^_+$').test(normal(text));
// 和签名写在一行的联系电话、日期，各按各的栏目填，不算落款。
export const besideSign = new RegExp('^(?:'+contact+'|联系人|'+dayName+')$');
export const headingWords = '名称|单位|机构|部门|科室|姓名|人员|负责人|联系人|人数|日期|时间|期限|周期|年度|地点|地址|电话|方式|内容|事项|情况|意见|说明|备注|要求|目标|依据|原因|理由|用途|来源|类别|类型|种类|级别|等级|性质|编号|号码|代码|金额|经费|费用|预算|合计|总额|数量|规格|型号|主题|题目|标题|项目|任务|计划|安排|进度|步骤|措施|成果|结果|结论|范围|标准|条件|职责|分工|职务|职称|签字|签名|签章|盖章|签发|会签|核稿|复核|审核|审批|批示|校对|份数|页数|附件|事由|年龄|性别|民族|籍贯|学历|学位|专业|职级|岗位|工作|关系|称谓|政治面貌|出生年月日?|身份证号码?|班级|年级|学院|学校|院系|单价|总价|小计';

// 括号里写的是在这里签字盖章：「（盖章）」「（加盖单位人事部门公章）」「（签字或盖章）」「（单位对外章）」。带着具体名称的不算。
const signs = new RegExp('(?:'+wide.sign+'|章)$'), official = /^(?:加盖|盖)?本?(?:单位|公司|部门|学校|机关)(?:对外|人事|行政|党务|业务|合同|财务|法人|部门|专用|骑缝|公|印)*章$/;
// 「院长和书记签字」「盖章和签字」的「和」是连词；「签章、和院长签字」的不是，那是一位姓和的院长。
const joined = /(?<=[\u4e00-\u9fa5])[和与](?=签|盖|加盖|手印|指印)|(?<=[\u4e00-\u9fa5])(?<!签字|签名|[签盖公]章|手印|指印)[和与](?=.)/g;
export const sealed = text => { const t = normal(text).replace(/^\((.*)\):?$/,'$1').replace(joined,'或'); return t.length <= 20 && (t === '章' || signs.test(t) && (signLine.test('('+t+')') || !linking.starts(t) && wideWords.test(t)) || official.test(t)); };
const bracket = /[（(][^（()）]{1,20}[）)](?:\s*[:：])?/g, onlyBracket = /^[（(][^（()）]{1,20}[）)]$/, person = new RegExp('(?:'+word.who+')$');
// 「万元」「平方米」「人次」。
const measure = /^(?:人民币)?[十百千万亿]{0,3}(?:元|美元|平方米|平方公里|公里|公顷|米|m|亩|吨|公斤|人次?|户|个|家|台|辆|套|件|次|天|岁|分|%|％|k?g|mg|m[²³23])(?:[/、·*]\S{1,8})?$/i;
// 几栏之间隔着一大段空格、制表符，或者换了行。
const spaced = /(?:^|\s{2,}|[\t\n])(\S+(?: \S+)*)\s*$/;
// 空开单独写着、等人盖章的地方：「公　章」「公　　章（党委）」「科研管理部门公章」。全是通用词才算，「某某公司公章」带着具体名称，不算。
const spread = /(?:^|\s{2,}|\t)([^\s:：]*公\s*章(?:[（(][^（()）]{1,10}[）)])?)\s*$/, letters = /^\s*((?:[\u4e00-\u9fa5]\s+){2,}章)\s*$/, stampPlace = t => /公章(?:\([^()]*\))?$/.test(t) && columnTitle(t);
/** 冒号前面一小截里，哪几个字是栏目名。上一栏的内容和这一栏的名称之间隔着空格或标点，先看一大段空格后面的，再看最后一个词，再看「联 系 人」这样字中间空开的。 */
function nameBefore(front, whole, title) {
  const piece = spaced.exec(front)?.[1], ahead = piece ? front.slice(0,front.trimEnd().length-piece.length) : '';
  // 「承诺人签字　　　　日期：」前面已经是另一栏的，不连在一起。
  const list = [whole && !(ahead.trim() && signLine.test(normal(ahead))) && front.trim(),piece,/(?:[^\s，,、；;。（）()]|[（(][^（）()]*[）)])*$/.exec(front)[0]], found = list.find(x => x && normal(x).length > 1 && title(x));
  // 「〔2026〕　号签发人：」的「号」是文号的。
  if (found) return found.replace(/^号(?=签)/,'');
  let name = /(?:(?<![^\s，,、；;])[^\s，,、；;]\s+){1,7}[^\s，,、；;]$/.exec(front)?.[0] || '';
  while (name && !title(name)) name = name.replace(/^\S\s*/,'');
  return normal(name).length > 1 ? name : '';
}
/**
 * 一行里有哪几栏。每一栏写明名称 label、名称从哪里开始 at、内容从哪里到哪里 start 和 end，空着的 start 和 end 相同。
 * 前面没有名称的内容（「某某局（盖章）」里的「某某局」），label 是空的。各栏内容以外的字都是栏目名、标点和空格。
 * 一个栏目名都没有的、是一句话里提到的，返回空，仍按整行处理。own 是这份来样里按排法认出来的栏目名。
 */
export function columnsIn(text, own) {
  if (text.length > 2000 || !/[:：（(]|签|章|印/.test(text)) return null;
  // 「时间：　年　月　日　：　至」冒号前面的「年月日」是等着填的日期，不是另一栏。
  const title = name => !/^年(?:月日?)?$/.test(normal(name)) && (readsAsTitle(name) || rowName.test(normal(name)) || !!own?.includes(normal(name)));
  // 前面的「1、」和整行外面的括号留在原处。
  const open = /^\s*(?:\d{1,2}[、.．]\s*(?!\d))?(?:[（(]\s*(?=[^（()）]*[:：]))?/.exec(text)[0].length, wrapped = /[（(]/.test(text.slice(0,open)), names = [];
  let end = text.trimEnd().length, from = open;
  // full 是连句末标点一起算到哪里。整行写在括号里的，最外面那个括号不算。
  const full = wrapped && /[）)]/.test(text[end-1]) ? --end : end;
  while (end > open && /[\s。；;]/.test(text[end-1])) end--;
  if (wrapped && full === text.trimEnd().length && /[）)]/.test(text[end-1])) end--;
  for (const {index} of text.slice(0,end).matchAll(/[:：]/g)) {
    // 栏目名都很短，只看冒号前面一小截，一段特别长也不会拖慢。
    const near = Math.max(from,index-60), front = text.slice(near,index).replace(/_/g,' ').trimEnd(), name = nameBefore(front,!names.length && near === from,title);
    // 「（盖章/签字）：」的冒号是括号的一部分。
    if (!name || onlyBracket.test(name.trim()) && sealed(name)) continue;
    const at = near+front.length-name.length, before = text.slice(open,at);
    // 前面还有内容的，要隔着一大段空格或者括号，一句话里提到的不算。
    if (!names.length && before.trim() && (!/(?:\s{2,}|[\t\n]|[（(]\s*|[〕\]）)]\s*\S{0,8}号\s*)$/.test(before) || before.length > 60 || /[，,。；;:：]/.test(before))) return null;
    from = index+1;
    // 表格上面的「单位：万元」说的是数字用什么单位，不是栏目。
    if (/^(?:计量)?单位$/.test(normal(name)) && measure.test(normal(text.slice(from,end)))) continue;
    names.push({label:normal(name),at,start:from});
    // 「证明人：（签字） 联系电话：」冒号后面紧跟着的括号归前一栏。
    const mark = /^\s*[（(][^（()）]{1,20}[）)]/.exec(text.slice(from,from+40))?.[0];
    if (mark && sealed(mark)) from += mark.length;
  }
  const list = [];
  // 一栏的内容里再找签字盖章的字样：「某某局（盖章）　　承诺人（签字）」。
  const read = (column, start, stop) => {
    let at = start, now = column;
    const put = (a, b) => {
      let own = text.slice(a,b).replace(b === end ? /\s+$/ : /(?<![\s，,、；;])[\s，,、；;]+$/,'');
      if (/[（(]\s*$/.test(own)) own = own.replace(/[\s，,、；;]*[（(]\s*$/,'');
      if (/[）)]$/.test(own) && own.split(/[（(]/).length < own.split(/[）)]/).length) own = own.slice(0,-1);
      if (!own.replace(/[\s，,、；;]/g,'')) return;
      const x = {start:a+own.length-own.trimStart().length,end:a+own.length};
      if (now && now.start === now.end) Object.assign(now,x);
      else list.push(now = {label:'',at:x.start,...x});
    };
    // 单独写着「承诺人签字」「单位盖章」没有括号、没有冒号的。这一行后面另有栏目的，前面空开写着的「单位名称」也是一栏。
    const bare = (a, b) => {
      const mark = letters.exec(text.slice(a,b))?.[1] || spread.exec(text.slice(a,b))?.[1], stamp = !!mark && stampPlace(normal(mark)), piece = stamp ? mark : spaced.exec(text.slice(a,b))?.[1] || '', p = a+text.slice(a,b).trimEnd().length-piece.length;
      if (!piece || /[:：]/.test(piece) || !(stamp || signLine.test(normal(piece)) || !column && names.length && normal(piece).length > 1 && title(piece))) return put(a,b);
      if (p > a) bare(a,p);
      list.push(now = {label:normal(piece),at:p,start:p+piece.length,end:p+piece.length,...(stamp ? {stamp} : {})});
    };
    for (const m of text.slice(start,stop).matchAll(bracket)) {
      // 一句话里提到「（盖章）」的不算，后面要空开或者到头了才是。
      if (!sealed(m[0]) || !/^(?:$|[。；;，,、]|\s{2}|\t)/.test(text.slice(start+m.index+m[0].length,end)) && !/[:：]$/.test(m[0]) && !now) continue;
      const mark = start+m.index, front = text.slice(at,mark), piece = spaced.exec(front.slice(-60))?.[1] || '', p = at+front.trimEnd().length-piece.length, next = mark+m[0].length;
      if (piece && title(piece)) {
        bare(at,p);
        // 「单位名称（盖章）」写的是单位的名称该写在哪里，用来填落款时换掉括号前面的字；「承诺人（签字）」填在后面。
        list.push(now = {label:normal(piece+m[0]).replace(/:$/,''),at:p,start:next,end:next,...(/(?:人|员|代表|长|师|商|者|方|签字|签名|盖章)$/.test(normal(piece)) ? {} : {fill:{start:p,end:p+piece.length}})});
      } else {
        bare(at,mark);
        if (!now) list.push(now = {label:normal(m[0]).replace(/:$/,''),at:mark,start:next,end:next,fill:{start:mark,end:mark}});
      }
      at = next;
    }
    bare(at,stop);
  };
  // 最后一栏写的是整句话时，句末的标点跟着一起换。
  if (/[，,。；;](?=[^]*[^\s，,、。；;])/.test(text.slice(names.at(-1)?.start ?? end,end))) end = Math.max(end,full);
  const first = names[0]?.at ?? end;
  read(null,open,first);
  for (const [i,x] of names.entries()) {
    const column = {...x,end:x.start};
    list.push(column);
    read(column,x.start,names[i+1]?.at ?? end);
  }
  // 「身份证号码：　　　，是　　县」冒号后面空着、接着往下写的，是一句留了空的话。
  if (list.some(x => /^[，,、。；;]/.test(text.slice(x.start,x.end)))) return null;
  // 前面没有名称的内容是一句话的，这一行不是栏目。
  if (list.some(x => !x.label && (x.end-x.start > 60 || /[，,。；;]/.test(text.slice(x.start,x.end))))) return null;
  return list.some(x => x.label) || list.some((x,i) => sealedAfter(text,x,list[i+1]?.at ?? end)) ? list : null;
}
/** 整行都是空着等人签字、盖章的地方：「负责人签名：　　公　章（党委）」。 */
export const signSpots = text => { const list = columnsIn(text); return !!list && list.every(x => x.label && x.start === x.end && (signLine.test(x.label) || stampPlace(x.label))); };
const sealedAfter = (text, x, stop) => [...text.slice(x.end,stop).matchAll(bracket)].find(m => sealed(m[0]));
/** 一行栏目里要留下、columnTitle 又不认得的名称和盖章的括号，编译时只放行这几个。 */
export const extraNames = (text, list) => [...new Set([...namesOf(text,list),...(text.match(bracket) || []).filter(sealed).map(x => normal(x).replace(/:$/,''))])].filter(x => !columnTitle(x));
/** columnsIn 认出来的一行里，要留下的栏目名，去掉空格和冒号。前面没有名称的，是后面「（盖章）」这几个字。 */
export const namesOf = (text, list) => list.map((x,i) => x.label || normal(sealedAfter(text,x,list[i+1]?.at ?? text.length)?.[0] || '').replace(/:$/,'')).filter(Boolean);
// person.js 只收了最常见的姓氏。这里补上较少见、又很少用来开头组词的，只用来多拦一些，不影响识别。
export const rarer = /^[邢樊葛庞颜倪庄聂鲁岳翟殷詹耿焦俞柳甘舒阮柯梅凌裴霍涂苗翁冉骆辛靳柴鲍喻祁蒲滕屈饶牟尤穆卓缪芦褚娄窦戚岑卜晏柏瞿佟臧闵苟邬卞姬栾隋刁寇桑郎甄丛虞敖巩佘苑邝]/;
// 《百家姓》的单姓和后来常见的几个，多数也是常用字，只在分不清是不是人名、宁可当成人名的时候用。
const every = new Set('赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄麴家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍郤璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公肖付闫代邸苟邝冼仝亓缑郄覃占栗佟尧郐隋晋楚商牟佘佴墨哈年阳归海仉督岳帅亢况有琴言福令狐纳兰粟初战鹿藏扎亚柒佃种闭鲜生母才普门但候由冶敬揭斯典区肇植税巨丛涂綦芦苑');
// 复姓拆成单个字，多半不是姓氏字：「上官自然情况」分出来是「上官」和「自然」两个普通词。
const double = /欧阳|太史|端木|上官|司马|东方|独孤|南宫|万俟|闻人|夏侯|诸葛|尉迟|公羊|赫连|澹台|皇甫|宗政|濮阳|公冶|太叔|申屠|公孙|慕容|仲孙|钟离|长孙|宇文|司徒|鲜于|司空|闾丘|子车|亓官|司寇|巫马|公西|颛孙|壤驷|公良|漆雕|乐正|宰父|谷梁|拓跋|夹谷|轩辕|令狐|段干|百里|呼延|东郭|南门|羊舌|微生|梁丘|左丘|东门|西门|第五|淳于|单于|纳兰|完颜|叶赫|爱新/;
const surnames = new Map(), hasSurname = t => double.test(t) || [...t].some(c => { if (!surnames.has(c)) surnames.set(c,every.has(c) || isSurname(c) || rarer.test(c)); return surnames.get(c); });
// 像单位、像地方的字，和省份的简称。省市名里没有这些字、也没有姓氏字的，另外列出来。
const placed = /[县市区镇乡村局厅部委办院校学园馆店所社站队厂司会行州省旗盟岛湾港桥路巷庄堡寨坝沟岭坪洲滩江河湖海山川城沪渝浙皖豫湘粤琼黔滇陇]|集团|中心|北京|天津|重庆|陕西|新疆|邯郸|保定|承德|廊坊|太原|大同|长治|临汾|赤峰|阿拉善|抚顺|本溪|营口|阜新|盘锦|长春|辽源|鸡西|鹤岗|大庆|绥化|南京|无锡|嘉兴|绍兴|合肥|蚌埠|淮南|淮北|铜陵|鹰潭|宜春|济南|淄博|烟台|潍坊|日照|临沂|菏泽|鹤壁|济源|十堰|孝感|仙桃|湘潭|湘西|深圳|汕头|茂名|汕尾|清远|百色|来宾|宜宾|遵义|铜仁|黔西南|黔南|曲靖|玉溪|临沧|大理|德宏|迪庆|拉萨|日喀则|阿里|宝鸡|渭南|汉中|酒泉|定西|陇南|固原|克拉玛依|博尔塔拉|喀什|阿勒泰|长三角|珠三角|西北|西南/;
// 取名常用的字。一个词从头到尾都是这样的字，「芳敏」「志强」「晨光」，多半是没写姓的名字或者字号。
const calling = /^[伟芳娜敏静丽磊军洋勇艳杰娟涛超秀霞刚桂英玉兰红鹏辉建国志文燕雪晴宇浩然涵梓轩欣怡佳思嘉俊凯博小春冬雨晓月星晨光天美新锐远大鑫晶晖耀旭东飞翔龙虎凤莉莹琳琴琪瑶璐瑞珍珠玲珊婷婉媛嫣妍倩倪菲萍蓉莲荷菊兴旺荣宗祖德仁义礼智信诚善福禄寿喜庆祥瑜瑾瑄昊昕晟曦旻朗明亮波涌泽润淑清雅洁心慧颖悦愉恒毅坚忠孝廉正义帆帅彬斌森栋梁柱楠桐楷松柏竹杉雯霖露霏云瀚海峰岩岚峻岳]{2,}$/;
// 单位的简称常停在行业上：「某某科技」「某某建筑」「某某项目」。
const trade = '科技|技术|建筑|建设|工程|项目|标段|置业|地产|物业|物流|商贸|贸易|实业|产业|传媒|文化|教育|咨询|投资|控股|资本|基金|证券|保险|食品|农业|机械|电子|电器|网络|信息|软件|通信|电力|能源|环保|医药|医疗|医学|化工|材料|装饰|设计|旅游|酒店|餐饮|超市|服饰|家居|汽车|航空|股份|小学|中学|大学|分校|大厦|广场|商城|小区|花园|医院|门诊|诊所|药房|支行|分行|品牌';
// 说的是一件事的哪一方面。人、单位、联系方式和签字的不算：「某某某电话」「某某科技联系人」前面那几个字多半说的是具体哪一个，通用的那些 readsAsTitle 已经认了。
const entity = /附件|名称|单位|机构|部门|科室|学院|学校|院系|班级|年级|姓名|人员|人$|地址|电话|职|性别|民族|籍贯|出生|身份|政治|学历|学位|专业|岗位|称谓|签|章|项目/;
const aspects = headingWords.split('|').concat('选项','属性','形式','简称','主编','编辑'), headed = new RegExp('(?:'+aspects.join('|')+')$'), topic = new RegExp('(?:'+aspects.filter(w => !entity.test(w)).join('|')+')$');
// 只用来拆词的通用词：里面有的字能当姓氏、像单位，整个词却只说一种事，不会是谁的名字。单独写着这些词不算栏目名。
const plainOnes = ['政府','公开','选项','属性','形式','执行','检查','经营','线索','阶段','车辆','用车','出车','通知','工程','成立','支出','资助','邮寄','评价','移交','接收','领取','建档','是否','学术诚信','一线','一级','二级','三级'];
const known = new RegExp([word.who,word.unit,word.name,personName,contact,unitName,...[word.kind,headingWords,roleWords,steps,columnWords].join('|').split('|').concat(plainOnes).sort((x,y) => y.length-x.length)].join('|'),'g');
// 系统自带的中文分词：普通的词分出来是整词，「热依汗」「鑫源」这样的姓名和字号会散成单字。
const splitter = globalThis.Intl?.Segmenter ? new Intl.Segmenter('zh',{granularity:'word'}) : null;
const wordsOf = t => { const list = splitter ? [...splitter.segment(t)].map(x => x.segment) : []; return list.length && list.every(x => x.length > 1) ? list : null; };
/**
 * 名称里去掉通用的词和开头的「可」「拟」，剩下的能不能全部分成两个字以上的词。能的返回这些词，全是通用词的返回空表。
 * 散成单字的、没有分词功能的，都返回 null，当作分不清。
 */
function restOf(t) {
  // 「获奖情况」整个是词，「获资助金额」要去掉「获」才是，两种都试。「应」「原」也是姓氏，「应校长盖章」说的是一个人，不当词头。
  const bare = t.replace(/^(?:是否宜?|[可拟各总现实已未需每其为与被获])(?=.)/,'');
  for (const x of bare === t || !topic.test(t) ? [t] : [t,bare]) {
    const list = x.replace(known,' ').split(' ').filter(Boolean).map(wordsOf);
    if (list.every(Boolean)) return list.flat();
  }
  return null;
}
/**
 * 词表里没有的短词，说得清是一个栏目名的才认：以一件事的某一方面结尾，「评价年度」「信息公开选项」；其余的字都是通用词，或者是能分出来的普通词，「光谱范围」。
 * 分出来的词里有姓氏字、全是取名用的字、有像单位和地方的字、是省市名、后面跟着行业的（「腾飞科技」），都不认。
 */
const plain = t => {
  if (!/^(?!附件|[一二三四五六七八九十]是)[\u4e00-\u9fa5]{2,12}$/.test(t) || /.(?:学院|委员会|办公室|党委|工会|团委|银行|公司)/.test(t)) return false;
  // 全是通用词的，以「名称」「岗位」结尾也行；带着别的词的，那个词可能说的是具体哪一家。
  const rest = headed.test(t) ? restOf(t) : null;
  return !!rest && (!rest.length || topic.test(t)) && !rest.some(x => hasSurname(x) || calling.test(x) || placed.test(x) || new RegExp(x+'(?:'+trade+')').test(t));
};
/** 不全是通用词、靠分词才认出来的，要列给用户核对。 */
export const guessed = t => /^[\u4e00-\u9fa5]+$/.test(t) && !readsAsTitle(t) && restOf(t)?.length !== 0;
/** 表单里常见的栏目，识别时一格一格照着认。 */
export const formFields = new Set([
  '姓名','部门','单位','申请人','事项','事由','标题','电话','联系方式','日期','金额','地址','编号','备注','内容','项目名称',
  '申请日期','填表人','职务','性别','年龄','工作单位','申请事由','申请内容','联系电话','文号','发文字号','时间','地点',
  '主送','主送机关','抄送','抄送机关','附件','文件名称','文件标题','文件编号','拟稿部门','拟稿单位','拟稿人','拟稿部门拟稿人',
  '填报部门','填报单位','填报人','填报时间','编印时间','印发时间','校对','份数','印数','用印部门','用印时间','用印内容',
  '处理情况','报告内容','请示事项','份号','密级','密级和保密期限','密级与保密期限','保密期限','缓急','缓急程度','紧急程度'
]);
// 识别时自己起的几个名称，不写在来样里。
const given = new Set(['附件序号','副标题','题注','说明','联系信息','文件登记号']), roles = new RegExp('^(?:'+roleWords+')+$');
/** 「乙方」「受托单位」：写明是哪一方签的。识别时拿来给各方的日期起名，保存时也要认得，所以只有这一份。 */
export const parties = '[甲乙丙丁]方|(?:出让|受让|竞得|挂牌|委托|受托|发包|承包|出租|承租|出借|借用|采购|供应|建设|施工|移交|接收|承诺|申请|推荐|担保|见证)(?:人|方|单位)';
const party = new RegExp('^(?:'+parties+')$');
/**
 * 认不认识这个栏目名：列明的栏目，或者整个由通用的栏目词拼成、又不是说具体哪一家单位的。
 * 控件叫什么、标记左边一格和旁边的字留不留、保存前名称放不放行，都只问这一个函数，免得识别时认、保存时又拦下。
 */
export function knownColumn(name) {
  const t = normal(name).replace(/:$/,'');
  if (!t) return false;
  if (aliases.has(t) || aliases.has(t.toLowerCase()) || formFields.has(t) || given.has(t) || party.test(t)) return true;
  return onlyLabels(t) || readsAsTitle(t) || roles.test(t) || /^[\u4e00-\u9fa5]{2,}$/.test(t) && !particular(t) && !guessed(t);
}
const lookHead = /(^\s*[（(]?|\s{2,}|\t|[，,；;。)）])\s*(?:\d{1,2}[.、．]\s*)?([^\s:：，,。；;]{2,20}(?:\s[^\s:：，,。；;]{1,6}){0,3}|[\u4e00-\u9fa5](\s{1,6})[\u4e00-\u9fa5](?:\3[\u4e00-\u9fa5]){0,3})\s*[:：]/g;
const lookSign = /(?:^|\s{2,}|\t)\s*([^\s:：，,。；;]{2,20}(?:签字|签名|签章|盖章|公章|[（(][^（()）]{0,4}(?:签字|签名|签章|盖章|公章|章)[^（()）]{0,4}[）)]))(?=\s*$|\s{2,}|\s*[:：])/g;
/**
 * 只看原文怎么排，像栏目名的都算，认不认得都行：几个字（「年　　龄」空开写的也算）加冒号，后面空着或者隔一段又是一栏；一栏里只写着「某某签字」。
 * 只用来查「有没有栏目名被填的内容盖住」，多报一句不要紧。能不能留在母版里另有规矩，不能用这个。返回名称和它在原文里的起止。
 */
export function namesByLook(text) {
  if (text.length > 300) return [];
  const found = [], add = (name, start) => { const own = normal(name).replace(/_/g,'').replace(/^\((?!.*\))/,'').replace(/^([^(]*)\)$/,'$1'), t = own.replace(/\([^()]*\)/g,'');
    if (t.length > 1 && t.length <= 16 && !/[\d〇○【】]|^(?:附件|附表|附录|附?注$|对于|关于|根据|按照)|(?:如下|以下)$/.test(t) && !/^[^:]{4,}(?:公司|集团|基金会|协会|大学|医院|委员会|中心)$/.test(t)) found.push({name:own,start,end:start+name.length}); };
  const heads = [...text.matchAll(lookHead)].map(m => ({gap:m[1].trim(),name:m[2],start:m.index+m[0].lastIndexOf(m[2]),next:m.index+m[0].length}));
  // 这一行开头就是一栏，后面才算接着下一栏；逗号后面的长句子不算。
  const listed = heads.length > 1 && !text.slice(0,heads[0].start).replace(/[\s（(\d.、．]/g,'');
  for (const [i,h] of heads.entries()) {
    const value = text.slice(h.next,heads[i+1]?.start ?? text.length), blank = !value.replace(/[\s_＿年月日；;，,）)]/g,'') || /^[\s_＿]{3}/.test(value);
    if ((blank || listed && !/。/.test(value)) && !(/[，,。]/.test(h.gap) && (!listed || normal(h.name).length > 6))) add(h.name,h.start);
  }
  for (const m of text.matchAll(lookSign)) { const start = m.index+m[0].lastIndexOf(m[1]); if (!heads.some(h => h.start < start+m[1].length && start < h.next)) add(m[1],start); }
  return found;
}
// 贴证件的地方：「身份证复印件粘贴处」「被授权人身份证正面」。只认一种写法：谁的（通用的称呼，可以没有）、什么证件、复印件还是照片、哪一面、贴在这里，按这个次序写完，不多一个字。姓名、单位写不进来。
const holder = '(?:'+personName+'|法人|授权人|代理人|办理人|考生|学生|投标人|供应商|单位|企业|监护人)', side = '(?:\\(?(?:[正反背]面|正、?反面|人像面|国徽面)\\)?)';
const card = '(?:(?:居民)?身份证|营业执照|(?:事业单位)?法人证书|资质证书|资格证书?|毕业证书?|学位证书?|学生证|工作证|户口[本簿]|驾驶证|(?:近期|免冠|[一二两]寸)?照片)', stick = '(?:(?:粘贴|张贴|贴)(?:[在于]此)?(?:处|区域?|位置))';
const pasted = new RegExp('^(?:'+holder+'(?:\\('+holder+'\\))?)?'+card+side+'?(原件|复印件|扫描件|影印件|照片)?'+side+'?('+stick+')?$'), sided = new RegExp(side), alone = new RegExp('^'+side+'$');
/** 整段只写着「（正面）」「反面」。 */
export const cardSide = text => alone.test(normal(text));
/** 这一段是不是贴证件的地方。boxed 是画在文本框里的，只写「身份证正面」也算；写成普通一段的，要说明贴在这里，免得把附件材料的名称当成它。 */
export const pastePlace = (text, boxed = false) => { const m = pasted.exec(normal(text)); return !!m && !!(m[2] || boxed && (m[1] || sided.test(m[0]))); };
/** 「短词：内容」一处一处拆开。不全是这种写法的返回空。 */
function pairsIn(text) {
  const found = [];
  for (const piece of text.replace(/^\s*[（(]/,'').split(/\s{2,}|\t|\s(?=[^\s:：]{2,12}[:：])/).filter(x => x.trim())) {
    const m = /^\s*([^:：，,。；;]{2,12})[:：]([\s\S]*)$/.exec(piece);
    if (m) found.push({label:normal(m[1]),value:m[2]});
    else if (found.length) found.at(-1).value += ' '+piece;
    else return [];
  }
  return found;
}
// 分出来的词在来样别处是一个单位名称的一部分，「腾飞科技有限公司」，就是单位的字号。
const unitEnd = '公司|集团|科技|大学|学院|医院|银行|事务所|研究院|[县市区镇乡村局]', unitTail = new RegExp('(?:'+unitEnd+')$');
let scanned = {whole:'',names:[]};
/** 来样里前后都不是汉字、看着像一个单位名称的几个字。全文只扫一遍，接着问同一份来样的直接用。 */
function unitsIn(whole) {
  if (scanned.whole !== whole) scanned = {whole,names:[...new Set((whole.match(/[\u4e00-\u9fa5]+/g) || []).filter(x => x.length <= 28 && unitTail.test(x)))]};
  return scanned.names;
}
/**
 * 按排法认词表里没有的栏目名：同一行或者挨着的几行里，好几处都是「短词：内容」的，或者单独一行写着「公开属性：主动公开」的。
 * 人名、单位名、地名、带数字的一律不认，见 plain；拿不准的不认，照原来的办法处理。
 * lines 是按先后排的各行 {text}，空的 text 表示隔开了。whole 是来样的全部文字，用来查单位的字号。
 */
export function namesByLayout(lines, whole = '') {
  const found = new Set();
  let group = [];
  const names = unitsIn(whole), owned = t => restOf(t).some(x => { const own = new RegExp('^.{0,4}'+x+'.{0,8}(?:'+unitEnd+')$'); return names.some(n => own.test(n)); });
  const close = () => {
    // 单独一行、前后没有别的栏目的，要写着内容才算。
    for (const x of group) if ((group.length > 1 || x.value.trim()) && !readsAsTitle(x.label) && plain(x.label) && !owned(x.label)) found.add(x.label);
    group = [];
  };
  for (const {text} of lines) { const own = text.length <= 300 ? pairsIn(text) : []; if (own.length) group.push(...own); else close(); }
  close();
  return [...found];
}
