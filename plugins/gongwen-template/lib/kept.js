import { normal } from './blocks.js';
import { spelled } from './carry.js';
import { isSurname, personIn, startsWithSurname } from './person.js';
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
const joiners = new Set('关于|根据|按照|依据|依照|为|为了|现|现将|兹|特|特此|有关|相关|规定|要求|精神|部署|安排|工作|情况|事项|问题|内容|意见|经|研究|函告|函复|函商|通知|报告|通报|公告|通告|公布|公示|批复|答复|说明|汇报|请示|决定|决议|纪要|方案|办法|证明|邀请函|复函|公函|函|申请|申请书|协议|协议书|合同|承诺书|会议|如下|以下|印发|转发|发给|报送|送|给|你|你们|我|我们|贵|本|该|各|单位|部门|机关|局|委|公司|请|予|予以|认真|切实|严格|遵照|参照|执行|贯彻|落实|抓好|做好|组织|实施|办理|结合|实际|联系|支持|配合|审阅|审议|审批|批示|批准|为盼|为荷|妥否|附件|编印|合计|共|共计|万元|亿元|元|工作日|年|月|日|期|号|第|之|的|地|和|与|及|并|对|向|在|于|将|把|就|由|至|等|人|名|份|项|个|次|届|页'.split('|')), joining = { test:t => { const plain = t.replace(/(?<!\d)\d{1,2}(?!\d)/g,''); return !!plain && spelled(plain,joiners); } };
// 标记左边一格的文字也会留下。以这些词收尾的短语是栏目名，前面正好三个字、像人名的不算。
const headingWords = '名称|单位|机构|部门|科室|姓名|人员|负责人|联系人|人数|日期|时间|期限|周期|年度|地点|地址|电话|方式|内容|事项|情况|意见|说明|备注|要求|目标|依据|原因|理由|用途|来源|类别|类型|种类|级别|等级|性质|编号|号码|代码|金额|经费|费用|预算|合计|总额|数量|规格|型号|主题|题目|标题|项目|任务|计划|安排|进度|步骤|措施|成果|结果|结论|范围|标准|条件|职责|分工|职务|职称|签字|签名|签章|盖章|签发|会签|核稿|复核|审核|审批|批示|校对|份数|页数|附件|事由|年龄|性别|民族|籍贯|学历|学位|专业|职级|岗位|工作|关系|称谓|政治面貌|出生年月日?|身份证号码?|班级|年级|学院|学校|院系|单价|总价|小计';
const cellEnd = new RegExp('(?:'+headingWords+'):?$'), cellPerson = new RegExp('^.{3}(?:'+headingWords+'):?$');
const cellName = t => t.length <= 14 && cellEnd.test(t) && !(startsWithSurname(t) && cellPerson.test(t));
/** 内容控件的名称像不像原来写在里面的内容：和里面的文字一样、写着具体的人或事。这样的名称不能当字段名，字段名会随模板上传。 */
export function takenFromText(name, inside) {
  const n = normal(name).replace(/:$/,''), t = normal(inside), label = tail(n);
  if (onlyLabels(n)) return false;
  if (t && t === n) return true;
  // 「请输入会议主题」是提示语，本来就写着栏目名。
  const prompt = /^[\[【(<]?(?:请(?:输入|录入|填写|填入|选择|在此)|单击|点击|在此|此处)/.test(t) && t.length <= n.length+16;
  if (!prompt && n.length >= 4 && t.includes(n) && !t.startsWith(n+':')) return true;
  const front = label && n.slice(0,-label.length).replace(/的$/,'');
  // 「批准人」「审议事项」「是否同意」是栏目，后面写了一长串的才是事情。
  return n.length > (label ? 24 : 16) && /[\u4e00-\u9fa5]/.test(n) || /关于|[。;!?,、]/.test(n) || n.length > 6 && /同意/.test(n) || n.length > 8 && /决定|审议|批准/.test(n)
    || /^(?:任命|免去|同意|聘任|录用|表彰|处分)./.test(n) && startsWithSurname(n.slice(2)) || startsWithSurname(n) && leaving.test(n)
    || !!personIn(name) || !!judge(n,true).problem || !!front && front.length > 1 && !!judge(front,true).problem;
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
  if (loose) {
    if (someone(t)) return { problem:'「'+t.slice(0,20)+'」写的是具体某个人的事' };
    // 字段旁边除了栏目名和「关于……的通知」这样的连接词，都要请用户看过。编号、金额没有汉字也算。
    const beside = !/_/.test(text) ? (cellName(t) ? [] : [text.trim().replace(/\s+/g,' ')]) : text.split(/_+|[。；;！!？?]/).map(x => x.trim().replace(/^[，,、（(]+|(?<![，,、）):：])[，,、）):：]+$/g,'')).filter(x => ((normal(x).match(/[\u4e00-\u9fa5]/g) || []).length > 1 || /\d{3}|[¥$]\d/.test(normal(x))) && !onlyLabels(x) && !joining.test(normal(x)) && !stock.test(normal(x)));
    return { ask:[...new Set([...beside,...pieces.filter(namesOne)])] };
  }
  if (writtenDate.test(t)) return { problem:'「'+t.slice(0,20)+'」里有具体日期' };
  const column = filledColumn(text);
  if (column) return { problem:'「'+column+'」后面还有来样的内容' };
  const whole = stock.test(t) || nameList(t) || formName(t);
  if (!whole && t.split(/[。!?;]/).some((x,i,all) => x.length >= 12 && !nameList(x) && !formName(x) || i < all.length-1 && x.length >= 4)) return { problem:'这是来样的原句' };
  return { ask:[text.trim().replace(/\s+/g,' ')] };
}
