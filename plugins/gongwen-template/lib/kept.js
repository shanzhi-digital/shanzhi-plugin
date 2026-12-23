import { normal } from './blocks.js';
import { isSurname, startsWithSurname } from './person.js';
import { isLabel, onlyLabels } from './structure.js';

// 原样留在母版里的文字，全部由这里判断。上传以后收不回来，所以只放行说得清的，拿不准的都列出来请用户核对。
const general = /^(?:各|本|贵|我|该|你|有关|相关|上级|下级|所属|直属)|^.{0,2}(?:单位|机关|部门|公司|领导|同志)$/;
// person.js 只收了最常见的姓氏。这里补上较少见、又很少用来开头组词的，只用来多拦一些，不影响识别。
const rarer = /^[邢樊葛庞颜倪庄聂鲁岳翟殷詹耿焦俞柳甘舒阮柯梅凌裴霍涂苗翁冉骆辛靳柴鲍喻祁蒲滕屈饶牟尤穆卓缪芦褚娄窦戚岑卜晏柏瞿佟臧闵苟邬卞姬栾隋刁寇桑郎甄丛虞敖巩佘苑邝]/;
// 其中几乎只当姓氏用的，两个字也能认出是姓名。
const only = /^[邢樊倪聂翟詹耿俞阮裴翁冉骆靳鲍喻祁牟尤缪褚娄戚岑晏瞿佟臧闵苟邬卞栾隋甄虞佘邝郭冯潘蒋崔谭姚薛闫阎邱郝龚覃][\u4e00-\u9fa5]$/;
const named = t => startsWithSurname(t) || rarer.test(t);
const gaps = /[_\s，,。；;、：:（）()]+/;
/** 单独写着的词像不像姓名或单位名称。识别不全，只用来提醒。 */
const namesOne = t => !general.test(t) && (/^[\u4e00-\u9fa5]{2,3}$/.test(t) && named(t) && !/[年月日号份期次项元]$/.test(t) ||
  named(t) && /^[\u4e00-\u9fa5]{2,3}(?:同志|先生|女士|负责|经办|联系|签发)/.test(t) || /^[\u4e00-\u9fa5]{4,}(?:公司|集团|大学|学院|中学|小学|医院|银行|政府|委员会|管理局|办公室)$/.test(t));
const unitEnd = /(?:[局委部厅办院校处室会司府站所队馆社行区县市镇乡厂学园体户]|单位|部门|中心|公司|人员?|们|机构|企业|海关|集团|组织|专班|街道)$/;
const asking = /[请将须把按]|应(?!急)|要求|务必|不得|根据|报送|交回|决定/;
const nameList = t => !asking.test(t) && !/的/.test(t) && t.replace(/:$/,'').split(/[、,]/).every(x => x.length <= 25 && unitEnd.test(x.replace(/\([^()]*\)$/,'')));
const formName = t => t.length <= 30 && !asking.test(t) && !/关于|[,、:。!?;]/.test(t) && /(?:表|书|单|卡片|稿纸|证明)$/.test(t);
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
/**
 * text 是会原样留下的文字，字段的位置用下划线代替。返回 problem（不能留的原因）或 ask（要列给用户核对的文字）。
 * loose 用于来样自己写了标记的段落和表格栏目：旁边的句子是来样有意写的，只查姓名、日期一类。
 */
export function judge(text, loose = false) {
  const t = normal(text).replace(/_/g,'');
  if (!t || onlyLabels(text)) return { ask:[] };
  const pieces = text.split(gaps).filter(Boolean), name = [text.replace(/_/g,''),...pieces].find(x => nameAlone(normal(x)));
  if (name) return { problem:'「'+name.trim()+'」像是姓名' };
  if (loose) return { ask:pieces.filter(namesOne) };
  if (writtenDate.test(t)) return { problem:'「'+t.slice(0,20)+'」里有具体日期' };
  const column = filledColumn(text);
  if (column) return { problem:'「'+column+'」后面还有来样的内容' };
  const whole = stock.test(t) || nameList(t) || formName(t);
  if (!whole && t.split(/[。!?;]/).some((x,i,all) => x.length >= 12 && !nameList(x) && !formName(x) || i < all.length-1 && x.length >= 4)) return { problem:'这是来样的原句' };
  return { ask:[text.trim().replace(/\s+/g,' ')] };
}
