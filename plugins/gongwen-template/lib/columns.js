import { normal } from './blocks.js';
import { hasSurname, rarer, startsWithSurname } from './person.js';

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
const columnShape = new RegExp('^(?:公司|企业|学院|学校|院校|院|校|系|部|处|科|室)?(?:'+columnWords+')+$');
/** 整个名称都由最常用的栏目词拼成，一看就是联系人一类的栏目。 */
export const columnName = { test:text => text.length <= 24 && columnShape.test(text) };
// 版记里写给谁的几行：抄送、抄报、分送、报送、发。
export const copyName = '[抄分报发呈][送报]?';
const rowName = new RegExp('^(?:'+copyName+'|主?送|年月日)$');
// 签名栏只认通用的栏目词。「某某公司（盖章）」「王五（签字）」带着具体名称，要当字段换掉，不能留在母版里。
// 审批表里一栏一栏签字的几步，「初审（签名）」是栏目，不是姓名。
const steps = '初审|复审|终审|会审|审核|审定|审签|审批|审阅|复核|核稿|核签|核准|校对|校核|拟稿|起草|签发|签批|会签|承办|经办|代办|批准|验收|监制|制单|制表|填报|填表|记录';
const signWords = '(?:'+steps+'|法定|被?授权|委托|受托|项目|课题|研究者|参与者|工会|主席|单位|部门|机构|企业|公司|学院|学校|党组织|院|校|系|部|主管|主要|全称|名称|姓名|领导|代表|负责|承诺|申请|申报|推荐|确认|移交|接收|报考|报名|应征|参选|投标|报价|人员?|本人|家长|甲方|乙方|手写|或|[/、]|\\((?:印刷体|身份证号|部门|课题|主要负责人|直系亲属|承租方|甲方|乙方)?\\))*';
export const signMark = '(?:\\((?:主要负责人|负责人|承租方|手|亲笔)?(?:签字|签名|签章|盖章|公章|鲜章|签)\\)|签字|手签|签名|签章|盖章|公章|鲜章)';
export const signLine = new RegExp('^'+signWords+'(?:'+signMark+'|(?:承诺|申请|确认)人):?_*(?:'+signWords+signMark+':?_*)?(?:(?:签[订署字名])?(?:日期|时间):_*(?:年_*月_*日)?)?$');
// 能原样留在母版里的栏目名，一个栏目一个完整名称。并排几个栏目时逐个核对，免得把已经填写的单位当成栏目。
const unitName = '(?:(?:公告|公示|发文|发布|制定|编制|编印|印发|委托|受托|主管|主办|承办|协办|经办|建设|施工|监理|用工|派出|举办|权利义务承接|承接|事业|评估|评估主体|报送|填报|申报|申请|推荐|承诺|移交|接收|投标|报价|应征|联系)?(?:单位|机关|机构|部门|科室|企业|公司)(?:名称|全称)?)';
const personName = '(?:法定代表人?|被?委托人|受委?托人|被授权人|法人代表|授权代表|委托代理人|主要负责人|分管领导|主管领导|实际控制人|负责人|承诺人|申请人|申报人|报考人员?|报名人|推荐人|经办人|代办人|承办人|报送人|紧急联系人|联系人|审核人|审批人|签发人|填表人|填报人|制表人|校对人?|拟稿人|移交人|接收人|报价人|投标人|应征人|领导|本人|家长)';
const contactName = '(?:统一社会信用代码|(?:联系|办公|单位|值班|固定)?电话|联系方式|手机号?码?|传真|(?:电子)?邮箱|(?:电子|邮政)信箱|(?:联系|通讯|通信|单位)?地址|邮编|邮政编码|身份证号?码?|姓名|职务|职称)';
const dayName = '(?:(?:公告|公示|承诺|申请|申报|填报|填表|签订|签署|签字|签名|发布|成文|报送|制表|编制|印发|检查|会议|活动|公布|制定|批准|审核|审批|登记|受理|送达|联系)?(?:日期|时间))';
const nameMark = '(?:\\((?:单位|主要负责人|负责人|直系亲属|承租方|手写|亲笔)?(?:公章|盖章|签章|签字|签名|盖单位章|单位章|手印|签)?\\)|手写签名|签字|手签|签名|签章|盖章|公章)?';
const labelName = new RegExp('^(?:(?:'+[unitName,personName,contactName].join('|')+')'+nameMark+'|'+dayName+')$');
export const isLabel = text => { const t = normal(text).replace(/_/g,''); return t.length <= 30 && labelName.test(t); };
// 签字、盖章的栏目叫什么的都有，「考生签名」「供应商名称（盖章）」「法人代表或经营者（签名）」，一个个收不全，拆成词来认：
// 整个名称都由下面的通用词拼成，去掉签字盖章和括号以后，末尾落在一类人、一类单位或者「名称」「意见」上。
// 人名、单位的字号拆不出通用词，不管姓氏多少见、夹在哪里都过不了。认不出的整段换掉，由自检提醒，这里宁可少认。
const word = {
  who:'代表人?|负责人|法人(?:代表)?|[代受委]托?(?:理|托)人|被?委托人|受委托人|执行人|经[办手]人|联系人|申请人|承诺人|声明人|证明人|见证人|担保人|保证人|监护人|责任人|当事人|被?调查人|询问人|记录人|介绍人|推荐人|邀请人|[出受转]让人|挂牌人|竞得人|[投招]标人|采购人|[发承]包人|[出承]租人|借款人|[收付领]款人|领取人|签收人|收件人|(?:受)?送达人|报名人|填[表报]人|制表人|[审复]核人|审批人|批准人|签发人|验收人|检查人|移交人|接收人|完成人|供应商|生产商|经销商|代理商|承包商|获?资助者|举办者|研究者|参与者|参加者|受[试检]者|患者|志愿者|经营者|管理者|使用者|作者|译者|考生|学生|研究生|家长|教师|导师|辅导员|班主任|运动员|教练员|裁判员|领队|队长|组长|班长|科长|处长|校长|院长|矿长|厂长|站长|所长|书记|主任|主席|总?经理|董事长?|监事|会计|出纳|股东|专家|评委|委员|会员|职工|员工|职员|人员|个人|本人|人才|领导|家属|工程师|建筑师|设计师|医[师生]|律师|厨师|[甲乙丙双]方|(?:出租|承租|采购|供货|鉴证|委托|受托|合作|建设|施工|监理)方',
  unit:'单位|企业|公司|机构|组织|部门|部室|科室|处室|院系|学院|学校|党委|党组|党组织|党支部|党总支|支部|工会|团委|小组|团队|委员会|理事会|董事会|业主(?:大会)?',
  name:'名称|全称|简称|姓名|意见|日期|时间|职务|职称|联系电话|联系方式|电话|手机号?码?|身份证号码?',
  kind:'所在|所属|上级|下级|主管|分管|直属|主体|主要|第[一二三]|全体|所有|共同|授权|委托|受托|代理|代为|法定|响应|报价|投标|招标|供应|采购|销售|生产|施工|建设|监理|设计|勘察|评审|评估|审计|审核|审批|鉴证|检测|检验|教学|科研|学术|研究|培养|实习|用人|聘用|录用|应聘|应征|劳务|派遣|社会|人事|财务|后勤|行政|技术|质量|安全|管理|工作|公示|起草|编制|捐资|捐赠|实施|合作|推荐|申报|申请|承诺|项目|课题|校外|校内|集体|获得|知情|同意|职能|业务|联合|牵头|参与|调查|注册|成员',
  sign:'签字|签名|签章|盖(?:公|印)?章|公章|印章|手签|手写|亲笔|打印|印刷体|[按捺印]?(?:指印|手印)|加盖',
  // 「盖」「章」「和」「须」都是姓氏，单字不收，免得「盖处长」「和主任」拼得出来。
  link:'或者?|及|其|并|需|[、/]'
};
// 用来说明是谁的几个词，两边都用。
export const roleWords = '校方|企业方|用人|课程|登记|注册|联络|参会|交流|收件|收货|班长|班主任|辅导员|团长|领队|队长|组长|主任|配偶|父亲|母亲|子女|监护|家长|合伙|法人|团队|成员|核心|其他|基本|信息|情况|保密|期限';
const ending = [word.who,word.unit,word.name,personName,contactName,steps,columnWords].join('|'), plainWords = new RegExp('^(?!'+word.link+')(?:'+[ending,word.kind,word.sign,word.link,roleWords].join('|')+')+$');
const endsWell = new RegExp('(?:'+ending+')$'), signTail = new RegExp('(?:'+word.sign+'|'+word.link+')+$');
/** 是不是栏目名。识别时决定留不留、编译时核对留下的字，都只问这一个函数。 */
export function columnTitle(text) {
  const t = normal(text).replace(/_/g,'').replace(/\(章\)/g,'(盖章)');
  // 名称断成两行，只剩半个括号的，不算。
  if (t.split('(').length !== t.split(')').length) return false;
  if (labelName.test(t) && t.length <= 30 || columnName.test(t) || signLine.test(t)) return true;
  if (t.length < 2 || t.length > 40 || !plainWords.test(t.replace(/[()]/g,''))) return false;
  const core = t.replace(/\([^()]*\)/g,'').replace(signTail,'');
  return endsWell.test(core) || !core;
}
/** 开头「承诺日期：」一类栏目名的长度，没有时为 0。 */
export function dayLabel(text) {
  const m = /^\s*([^:：]{2,10})[:：]/.exec(text);
  return m && new RegExp('^'+dayName+'$').test(normal(m[1])) ? m[0].length : 0;
}
/** 会原样留在母版里的文字，是否只有栏目名和标点。编译时用它再核对一遍。own 是这一段里按排法认出来的栏目名。 */
export function onlyLabels(text, own) {
  // 空着的「　年　月　日」「　年　月」和空白一样。「年　　级：」「年　　龄：」是字中间空开的栏目名，不是日期。
  text = text.replace(/^\s*\d{1,2}[、.．](?!\d)/,'').replace(/(?<![^\s_:：）)])年(?:[\s_]*月(?:[\s_]*日)?)?(?![^\s_。，（(]|[\s_]+[\u4e00-\u9fa5]\s*[:：])/g,'  ');
  const plain = normal(text).replace(/[_。，、；;,.\-—]/g,'');
  if (plain.length <= 60 && signLine.test(plain)) return true;
  // 「（抄报：……）」的括号跨在栏目两边。
  const bare = x => x.replace(/^\((?!.*\))/,'').replace(/^([^(]*)\)$/,'$1'), is = x => !x || columnTitle(x) || rowName.test(x) || !!own?.includes(x) || onlyBracket.test(x) && sealed(x);
  return plain.split(':').every(x => is(bare(x))) || text.length <= 2000 && text.split(/[:：_]/).every(x => is(bare(tidy(x))) || x.split(/\s{2,}|\t|(?=[（(][^（()）]*[）)]\s*$)/).every(y => is(bare(tidy(y)))));
}
const tidy = text => normal(text).replace(/[。，、；;,.\-—]/g,'');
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
export const besideSign = new RegExp('^(?:'+contactName+'|联系人|'+dayName+')$');
export const headingWords = '名称|单位|机构|部门|科室|姓名|人员|负责人|联系人|人数|日期|时间|期限|周期|年度|地点|地址|电话|方式|内容|事项|情况|意见|说明|备注|要求|目标|依据|原因|理由|用途|来源|类别|类型|种类|级别|等级|性质|编号|号码|代码|金额|经费|费用|预算|合计|总额|数量|规格|型号|主题|题目|标题|项目|任务|计划|安排|进度|步骤|措施|成果|结果|结论|范围|标准|条件|职责|分工|职务|职称|签字|签名|签章|盖章|签发|会签|核稿|复核|审核|审批|批示|校对|份数|页数|附件|事由|年龄|性别|民族|籍贯|学历|学位|专业|职级|岗位|工作|关系|称谓|政治面貌|出生年月日?|身份证号码?|班级|年级|学院|学校|院系|单价|总价|小计';

// 括号里写的是在这里签字盖章：「（盖章）」「（加盖单位人事部门公章）」「（签字或盖章）」「（单位对外章）」。带着具体名称的不算。
const signs = new RegExp('(?:'+word.sign+'|章)$'), official = /^(?:加盖|盖)?本?(?:单位|公司|部门|学校|机关)(?:对外|人事|行政|党务|业务|合同|财务|法人|部门|专用|骑缝|公|印)*章$/;
// 「院长和书记签字」「盖章和签字」的「和」是连词；「签章、和院长签字」的不是，那是一位姓和的院长。
const joined = /(?<=[\u4e00-\u9fa5])[和与](?=签|盖|加盖|手印|指印)|(?<=[\u4e00-\u9fa5])(?<!签字|签名|[签盖公]章|手印|指印)[和与](?=.)/g;
export const sealed = text => { const t = normal(text).replace(/^\((.*)\):?$/,'$1').replace(joined,'或'); return t.length <= 20 && (t === '章' || signs.test(t) && (signLine.test('('+t+')') || plainWords.test(t)) || official.test(t)); };
const bracket = /[（(][^（()）]{1,20}[）)](?:\s*[:：])?/g, onlyBracket = /^[（(][^（()）]{1,20}[）)]$/, person = new RegExp('(?:'+word.who+')$');
// 「万元」「平方米」「人次」。
const measure = /^(?:人民币)?[十百千万亿]{0,3}(?:元|美元|平方米|平方公里|公里|公顷|米|m|亩|吨|公斤|人次?|户|个|家|台|辆|套|件|次|天|岁|分|%|％|k?g|mg|m[²³23])(?:[/、·*]\S{1,8})?$/i;
const wide = /(?:^|\s{2,}|\t)(\S+(?: \S+)*)\s*$/;
/** 冒号前面一小截里，哪几个字是栏目名。上一栏的内容和这一栏的名称之间隔着空格或标点，先看一大段空格后面的，再看最后一个词，再看「联 系 人」这样字中间空开的。 */
function nameBefore(front, whole, title) {
  const piece = wide.exec(front)?.[1], ahead = piece ? front.slice(0,front.trimEnd().length-piece.length) : '';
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
  const title = name => columnTitle(name) || rowName.test(normal(name)) || !!own?.includes(normal(name));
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
    if (!names.length && before.trim() && (!/(?:\s{2,}|\t|[（(]\s*|[〕\]）)]\s*\S{0,8}号\s*)$/.test(before) || before.length > 60 || /[，,。；;:：]/.test(before))) return null;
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
      const piece = wide.exec(text.slice(a,b))?.[1] || '', p = a+text.slice(a,b).trimEnd().length-piece.length;
      if (!piece || /[:：]/.test(piece) || !(signLine.test(normal(piece)) || !column && names.length && normal(piece).length > 1 && title(piece))) return put(a,b);
      if (p > a) bare(a,p);
      list.push(now = {label:normal(piece),at:p,start:p+piece.length,end:p+piece.length});
    };
    for (const m of text.slice(start,stop).matchAll(bracket)) {
      // 一句话里提到「（盖章）」的不算，后面要空开或者到头了才是。
      if (!sealed(m[0]) || !/^(?:$|[。；;，,、]|\s{2}|\t)/.test(text.slice(start+m.index+m[0].length,end)) && !/[:：]$/.test(m[0]) && !now) continue;
      const mark = start+m.index, front = text.slice(at,mark), piece = wide.exec(front.slice(-60))?.[1] || '', p = at+front.trimEnd().length-piece.length, next = mark+m[0].length;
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
const sealedAfter = (text, x, stop) => [...text.slice(x.end,stop).matchAll(bracket)].find(m => sealed(m[0]));
/** columnsIn 认出来的一行里，要留下的栏目名，去掉空格和冒号。前面没有名称的，是后面「（盖章）」这几个字。 */
export const namesOf = (text, list) => list.map((x,i) => x.label || normal(sealedAfter(text,x,list[i+1]?.at ?? text.length)?.[0] || '').replace(/:$/,'')).filter(Boolean);
// 说的是一件事的哪一方面，不是人、单位和联系方式。
const entity = /附件|名称|单位|机构|部门|科室|学院|学校|院系|班级|年级|姓名|人员|人$|地址|电话|职|性别|民族|籍贯|年龄|出生|身份|政治|学历|学位|专业|岗位|称谓|关系|签|章/;
// 单位的简称常停在行业上：「某某科技」「某某建筑」「某某项目」。
const trade = /(?:科技|技术|建筑|建设|工程|项目|标段|置业|地产|物业|物流|商贸|贸易|实业|产业|传媒|文化|教育|咨询|投资|控股|资本|基金|证券|保险|食品|农业|机械|电子|电器|网络|信息|软件|通信|电力|能源|环保|医药|医疗|医学|化工|材料|装饰|设计|旅游|酒店|餐饮|超市|服饰|家居|汽车|航空|股份|小学|中学|大学|分校|大厦|广场|商城|小区|花园|医院|门诊|诊所|药房|支行|分行|品牌)$/;
const matter = new RegExp('^([\\u4e00-\\u9fa5]{2,3})?(?:'+headingWords.split('|').filter(w => !entity.test(w) && !trade.test(w)).join('|')+')$');
const surnamed = t => startsWithSurname(t) || rarer.test(t), unitTail = /(?:[局厅部委办会院校处室科所站社队馆园店场组县市区镇乡村街道府司署厂库团学省行]|公司|集团|中心|机关)$/;
// 停在一类人、一类单位、联系方式和签字上的，前面那几个字多半说的是具体哪一个：「某某某电话」「某某科技联系人」。通用的那些 columnTitle 已经认了。
const whose = new RegExp('(?:'+[personName,contactName,unitName,word.who,word.unit,word.sign].join('|')+'|[长师任记员生理总士])$');
/** 词表里没有、但看写法是栏目名的：两三个字的限定词加上通用的词，「评价年度」「公开方式」。 */
const matters = t => { const m = matter.exec(t); return !!m && (!m[1] || !surnamed(m[1]) && common(t)); };
// 「某某科技」写在名称中间的。
const named = new RegExp('..'+trade.source.replace(/\$$/,''));
// 里面有字能当姓氏、像单位，整个词却只有一种意思的，剥掉以后再看剩下的。只在这里用，不会让名称变得认得。
const plainOnes = ['政府','公开','选项','属性','执行','检查','经营','线索','工程','阶段','车辆','通知','座机','建档','一线','一级','二级','三级'];
// 名称里去掉通用的词，看剩下的字是谁的。
const strip = words => { const re = new RegExp([word.who,word.unit,word.name,personName,contactName,unitName,...words.sort((x,y) => y.length-x.length)].join('|'),'g'); return t => t.replace(re,' ').split(' ').filter(Boolean); };
const stock = [word.kind,headingWords,roleWords,steps,columnWords].join('|').split('|').concat(plainOnes), without = strip(stock.slice()), beside = strip(stock.filter(w => !trade.test(w)));
// 系统自带的中文分词：普通的词分出来是整词，「热依汗」「鑫源」这样的姓名和字号会散成单字。没有这项功能时一律当作分不清。
const splitter = globalThis.Intl?.Segmenter ? new Intl.Segmenter('zh',{granularity:'word'}) : null;
/** 说得清是普通词：全由两个字以上的词组成，或者只多出一个「可」「拟」这样的虚字。姓名里少数民族的、字号里生造的，都没有姓氏可查，只能反过来要求它是词。 */
const particle = /^(?:是否宜?|[可拟各总原现应实已未需每其为与被获])/;
const whole = t => !!splitter && [...splitter.segment(t)].every(x => x.segment.length > 1);
const plain = t => { const rest = t.replace(particle,''); return !rest || /^[的者我]$/.test(t) || whole(t) || whole(rest); };
/** 能看出是普通短词的：通用词以外的字都是说得清的词，其中没有姓氏，没有县、局、公司这类字，也没有「某某科技」。人名、单位名不管夹在哪里，都过不了。 */
const common = t => /^(?!附件|[一二三四五六七八九十]是)[\u4e00-\u9fa5]{2,12}$/.test(t) && !unitTail.test(t) && !whose.test(t)
  && without(t).every(x => plain(x) && !hasSurname(x) && !/[县市区镇乡村局厅部委办院校学园馆店所社站队厂司会行]|街道|集团|中心/.test(x)) && !beside(t).some(x => named.test(x));
/** 冒号后面写的是人名、单位、号码、金额、日期的，冒号前面多半也是某个人、某个单位。 */
const someones = value => { const v = normal(value); return /\d{7}/.test(v.replace(/-/g,'')) || /\d[十百千万亿]{0,3}元$|\d年|\d{4}[-/.]\d/.test(v) || /^[\u4e00-\u9fa5]{2,4}$/.test(v) && surnamed(v) || unitTail.test(v) || trade.test(v); };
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
/**
 * 按排法认词表里没有的栏目名：同一行或者挨着的几行里，好几处都是「短词：内容」，其中有认得的栏目名，别的短词就也是栏目名；
 * 整篇识别已经认作附注、单独一行写着「公开属性：主动公开」的也是。像人名、单位名的不算，见 common 和 someones。
 * lines 是按先后排的各行 {text,note}，空的 text 表示隔开了。
 */
export function namesByLayout(lines) {
  const found = new Set();
  let group = [];
  const close = () => {
    // 三个字以内的短词分不清是不是人名，只有整排都空着、等人填写时才算。
    const titled = group.filter(x => columnTitle(x.label)), blank = titled.length > 1 && group.every(x => !normal(x.value).replace(/_/g,''));
    const safe = x => common(x.label) && (blank || x.label.length > 3 && !someones(x.value)), known = group.filter(x => titled.includes(x) || matters(x.label) && (group.length > 1 || x.value.trim()) || x.note && x.value.trim() && safe(x));
    for (const x of group) if (!titled.includes(x) && (known.includes(x) || known.length && group.length > 1 && safe(x))) found.add(x.label);
    group = [];
  };
  for (const {text,note} of lines) { const own = text.length <= 300 ? pairsIn(text) : []; if (own.length) group.push(...own.map(x => ({...x,note:note && own.length === 1}))); else close(); }
  close();
  return [...found];
}
