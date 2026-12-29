import { normal } from './blocks.js';
import { spelled } from './carry.js';
import { isSurname, personIn, startsWithSurname } from './person.js';
import { isLabel, knownColumn, onlyLabels, rarer } from './columns.js';

// 原样留在母版里的文字，全部由这里判断。上传以后收不回来，所以只放行说得清的，拿不准的都列出来请用户核对。
const general = /^(?:各|本|贵|我|该|你|有关|相关|上级|下级|所属|直属)|^.{0,2}(?:单位|机关|部门|公司|领导|同志)$/;
// 其中几乎只当姓氏用的，两个字也能认出是姓名。
const only = /^[邢樊倪聂翟詹耿俞阮裴翁冉骆靳鲍喻祁牟尤缪褚娄戚岑晏瞿佟臧闵苟邬卞栾隋甄虞佘邝郭冯潘蒋崔谭姚薛闫阎邱郝龚覃][\u4e00-\u9fa5]$/;
const named = t => startsWithSurname(t) || rarer.test(t);
const gaps = /[_\s，,。；;、：:（）()]+/;
/** 单独写着的词像不像姓名或单位名称。识别不全，只用来提醒。 */
const namesOne = t => !general.test(t) && (/^[\u4e00-\u9fa5]{2,3}$/.test(t) && named(t) && !/[年月日号份期次项元]$/.test(t) ||
  named(t) && /^[\u4e00-\u9fa5]{2,3}(?:同志|先生|女士|负责|经办|联系|签发)/.test(t) || /^[\u4e00-\u9fa5]{4,}(?:公司|集团|大学|学院|中学|小学|医院|银行|政府|委员会|管理局|办公室)$/.test(t));
const unitEnd = /(?:[局委部厅办院校处室会司府站所队馆社行区县市镇乡厂学园体户]|单位|部门|中心|公司|人员?|们|机构|企业|海关|集团|组织|专班|街道)$/;
// 「申请审批表」「请示报告卡片」里的「请」不是要求别人做事。
const asking = /[将须把按]|(?<!申)请(?!示)|应(?!急)|要求|务必|不得|根据|报送|交回|决定/;
const nameList = t => !asking.test(t) && !/的/.test(t) && t.replace(/:$/,'').split(/[、,]/).every(x => x.length <= 25 && unitEnd.test(x.replace(/\([^()]*\)$/,'')));
const formName = t => t.length <= 30 && !asking.test(t) && !/关于|[,:。!?;]/.test(t) && (!/、/.test(t) || /(?:审批|登记|会签|处理|呈批|签发)[表单]$/.test(t)) && /(?:表|书|单|卡片|稿纸|证明)$/.test(t);
// 每份公文都一样的套话。
const stock = /^\(?(?:特此(?:通知|公告|通告|报告|函告|函复|批复|公示|证明|说明|通报|请示|委托|承诺)|此(?:页|件)(?:无正文|公开发布|主动公开|依申请公开|不予公开)|以下无正文|(?:妥否|当否|可否),?请(?:批示|审批|批复|审议|予批准))\)?[。!?]?\)?$/;
const writtenDate = /[\d〇○零一二三四五六七八九十]{2,4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}[日号]|(?:19|20)\d\d([-./])\d{1,2}\1\d{1,2}/;
const roleWord = /(?:人|员|长|师|者|代表|干部|部|处|科|室|局|方|组|会|办|主任|书记|经理|委员|同学|学生|家属|双方|单位|机关|部门|领导)$/;
const signedName = /^([\u4e00-\u9fa5]{2,4}?)(?:同志|先生|女士|\(?(?:签字|签名|签章)\)?)/;
// 单独写着的三字姓名、「某某同志」「某某（签字）」。两字的多半和「金额」一类的词分不开，只提醒，姓氏不会用来组词的才算。
function nameAlone(t) {
  if (onlyLabels(t) || general.test(t)) return false;
  const name = signedName.exec(t)?.[1];
  if (name) return !roleWord.test(name) && !general.test(name);
  return !unitEnd.test(t) && (only.test(t) || /^[\u4e00-\u9fa5]{3}$/.test(t) && named(t) || /^[\u4e00-\u9fa5]{4}$/.test(t) && startsWithSurname(t) && !isSurname(t[0]));
}
const unfilled = /^(?:见|详见|同上|另附)|^(?:无|意见|\(?(?:签字|签名|签章|盖章)\)?|[Xx×*○〇/年月日]+)$/;
/** 「日期：某某」「承诺人：某某日期：」这样栏目后面已经填了内容的，返回栏目名。后面是单位名称的可以留。 */
function filledColumn(text) {
  const parts = normal(text).replace(/_/g,'').split(':');
  for (const [i,part] of parts.entries()) if (i+1 < parts.length) {
    // 栏目名写在上一栏内容的后面时，从末尾往前找最长的一个。
    const label = tail(part), next = parts[i+1], value = i+2 < parts.length ? next.slice(0,next.length-tail(next).length) : next;
    if (label && value && !unfilled.test(value) && !onlyLabels(value) && !unitEnd.test(value)) return label;
  }
  return '';
}
function tail(text) {
  for (let i = Math.max(0,text.length-24); i < text.length; i++) if (isLabel(text.slice(i))) return text.slice(i);
  return '';
}
// 「同意某某某离职」是对一个人作出的决定。「高中生入党」「高级工为」里的是一类人，不是姓名。
const decided = /(?:同意|批准|任命|免去|聘任|聘用|录用|给予|推荐|表彰|处分|辞退|解聘|调离|调任|审议)([\u4e00-\u9fa5]{3,4}?)(?:同志|离职|辞职|晋升|调离|调任|调动|任职|入职|转正|请假|休假|退休|入党|担任|为)/;
const someone = t => { const name = decided.exec(t)?.[1]; return !!name && startsWithSurname(name) && (name.length === 3 || !isSurname(name[0])) && !/[生工类员师者组部方级位队班岗科室人制图]$/.test(name); };
const leaving = /^[\u4e00-\u9fa5]{2,4}(?:离职|辞职|晋升|调离|调任|任职|入职|转正|退休|入党)/;
// 每份都一样的公文套话，整段由这些词连成的不用核对。
const joiners = new Set('关于|根据|按照|依据|依照|为|为了|现|现将|兹|特|特此|有关|相关|规定|要求|精神|部署|安排|工作|情况|事项|问题|内容|意见|经|研究|函告|函复|函商|通知|报告|通报|公告|通告|公布|公示|批复|答复|说明|汇报|请示|决定|决议|纪要|方案|办法|证明|邀请函|复函|公函|函|申请|申请书|协议|协议书|合同|承诺书|会议|如下|以下|印发|转发|发给|报送|送|给|你|你们|我|我们|贵|本|该|各|单位|部门|机关|局|委|公司|请|予|予以|认真|切实|严格|遵照|参照|执行|贯彻|落实|抓好|做好|组织|实施|办理|结合|实际|联系|支持|配合|审阅|审议|审批|批示|批准|为盼|为荷|妥否|附件|编印|合计|共|共计|万元|亿元|元|前|工作日|年|月|日|期|号|第|之|的|地|和|与|及|并|对|向|在|于|将|把|就|由|至|等|人|名|份|项|个|次|届|页'.split('|'));
// 「于」「向」「元」「月」这些单字既是连接词，也是姓和名：「联系人于元元」。单字只能夹在词的中间，两个单字连着写的说不清；常连着写的几对列在这里。
const pairs = new Set('请各|请于|请将|请把|请由|请向|请对|请在|请予|请你|请贵|现将|现就|现予|我局|你局|贵局|本局|各局|我委|你委|贵委|本委|之日|年月|年月日|月日|日前|月前|年前|前将|前报|前送|和各|及各|由各|对各|向各|为各'.split('|'));
/** 整个由连接词拼成，而且没有两个单字连在一起。 */
function linkedUp(text) {
  // 走到第几个字：上一个是词还是单字分开记。
  const afterWord = new Set([0]), afterOne = new Set();
  for (let i = 0; i < text.length; i++) {
    const word = afterWord.has(i);
    if (!word && !afterOne.has(i)) continue;
    for (let n = 2; n <= 4; n++) if (joiners.has(text.slice(i,i+n)) || pairs.has(text.slice(i,i+n))) afterWord.add(i+n);
    if (word && joiners.has(text[i])) afterOne.add(i+1);
  }
  return afterWord.has(text.length) || afterOne.has(text.length);
}
// 「审批局」「联系公司」由连接词拼得出来，说的却是一家单位；「我局」「贵公司」「有关部门」不是。
const aUnit = /(?<!^|[你我贵本该各们]|有关|相关)(?:局|委|公司)/;
// 一行开头的「1.」「（一）」「附件1：」。别处的数字都是内容。
const ordinal = /^\s{0,8}[（(]?(?:(?:附件|附表|附图|附录|表|图)?\s{0,4}\d{1,2}\s{0,4}(?:[)）、:：]|[.．](?!\d)|(?=_))|[一二三四五六七八九十]{1,3}\s{0,4}[)）、.．])/;
const gap = /[\s，,、：:（）()【】[\]《》“”"「」\-—–~～·…/¥￥]+/, sure = t => !t || /^[Xx×*○〇]+$/.test(t) || /^[\u4e00-\u9fa5]+$/.test(t) && (linkedUp(t) && !aUnit.test(t) || knownColumn(t));
/**
 * 标记、控件旁边留下的字里，说不清的几截。text 里字段的位置用下划线代替，names 是这一行里另外认出来的栏目名。
 * 整个由栏目词、连接词、空着的占位拼成才算说得清；带数字、英文的，写着《某某办法》的，都算说不清。
 */
export function unsure(text, names) {
  if (onlyLabels(text,names)) return [];
  return text.replace(ordinal,'').split(/_+|[。；;！!？?]/).map(x => x.trim()).filter(x => !onlyLabels(x) && !stock.test(normal(x)) && !x.split(gap).every(sure));
}
// 红头里看得出是单位名、文种名的字。
const office = /单位|机[关构]|政府|委员会|办公|大学|学院|[中小]学|学校|公司|集团|协会|学会|中心|党[委组]|支部|工会|法院|检察|银行|医院|文件|发布|公报|规章|公告|通知|通报|纪要|简报|专报|快报|材料|[局厅部处院校所站署委办馆社表单书函令]$/;
// 红头里说的是哪一种文件，去掉以后剩下的才是谁发的。
const papers = new Set('文件|公文|函|令|通知|通报|通告|公告|公报|报告|请示|批复|决定|决议|意见|纪要|会议|会议纪要|简报|专报|快报|信息|材料|情况|说明|信访|举报|投诉|申诉|个人|先进|事迹|申请|申请书|审批|登记|呈批|单|表|书|稿纸|专用|红头|规章'.split('|'));
const place = /[省市县区州盟旗镇乡村街港岛]$|^(?:江苏|安徽|江西|云南|宁夏|贵州|广东|广西|武汉|黄山|金华|万宁)$/;
// 说的是一个人的事：「李卫东示例大学请假审批表」「王建国劳模创新工作室」。
const affair = /请假|休假|离职|辞职|入职|转正|调动|调入|录用|聘用|退休|晋升|入党|考核|处分|劳模|工匠|工作室|事迹|信访|举报|申诉/;
/** 「梁思远文件」：姓开头，去掉文种只剩两三个字，又不像地名的。 */
const personal = t => [2,3].some(n => named(t.slice(0,n)) && !place.test(t.slice(0,n)) && spelled(t.slice(n),papers)) || named(t) && ![2,3].some(n => place.test(t.slice(0,n))) && affair.test(t);
/** 红头照原样留。看不出是单位、文种的，夹着英文的，像是写着某个人、某件事的，要列给用户看一眼。 */
export const plainHead = text => { const t = normal(text).replace(/_/g,''); return office.test(t) && !/[A-Za-z]{3}|[拟被与诉]|关于/.test(t) && !personal(t); };
/**
 * text 是会原样留下的文字，字段的位置用下划线代替。返回 problem（不能留的原因）或 ask（要列给用户核对的文字）。
 * loose 用于来样自己写了标记的段落和表格栏目：旁边的句子是来样有意写的，只查姓名、日期一类。
 */
export function judge(text, loose = false) {
  const t = normal(text).replace(/_/g,'');
  if (!t || onlyLabels(text)) return { ask:[] };
  const pieces = text.split(gaps).filter(Boolean), name = [text.replace(/_/g,''),...pieces].find(x => nameAlone(normal(x)));
  if (name) return { problem:'「'+name.trim()+'」像是姓名' };
  if (loose) {
    if (someone(t)) return { problem:'「'+t.slice(0,20)+'」写的是具体某个人的事' };
    // 字段旁边除了栏目名和「关于……的通知」这样的连接词，都要请用户看过。
    const beside = unsure(text).map(x => x.replace(/\s+/g,' ').replace(/^[，,、（(]+|(?<![，,、）):：])[，,、）):：]+$/g,''));
    return { ask:[...new Set([...beside,...pieces.filter(namesOne)])] };
  }
  if (writtenDate.test(t)) return { problem:'「'+t.slice(0,20)+'」里有具体日期' };
  const column = filledColumn(text);
  if (column) return { problem:'「'+column+'」后面还有来样的内容' };
  const whole = stock.test(t) || nameList(t) || formName(t);
  if (!whole && t.split(/[。!?;]/).some((x,i,all) => x.length >= 12 && !nameList(x) && !formName(x) || i < all.length-1 && x.length >= 4)) return { problem:'这是来样的原句' };
  return { ask:[text.trim().replace(/\s+/g,' ')] };
}
