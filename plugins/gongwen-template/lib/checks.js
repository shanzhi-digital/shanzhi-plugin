import { continued, dateShape, normal } from './blocks.js';
import { contractParty, leadIn, receiver } from './outline.js';
import { startsWithSurname } from './person.js';

/**
 * 识别之后的独立检查。只看每段最后会怎么处理、在纸面上是什么样子，不看识别时的打分，
 * 用来发现「识别得很有把握，其实认错了」的情况。返回的疑问与 outline 的格式相同。
 */
const sentence = /[。；;！!？?，,、]$/;
const numberShape = /^(?:[^。；，]{0,24}[〔[【(（][^〕\]】)）]{0,8}[〕\]】)）]第?[^。；，]{0,8}号.{0,16}|[（(]?[^。；，]{0,14}第[^。；，]{0,8}[期号次][)）]?)$/;
const headingShape = /^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十\d]+[）)]|\d+[.．、]|第[一二三四五六七八九十百]+[章条节部]|[总附]则$)/;

// 反向核验用的写法：标题常见的文种、落款和主送常见的结尾、来样里等人填写的占位文字。
const genre = /(?:通知|报告|请示|批复|通报|决定|决议|意见|公告|通告|公报|函|纪要|办法|方案|总结|讲话|汇报|规定|规程|细则|制度|规划|计划|要点|简报|快报|专报|签报|证明|介绍信|说明|公示|命令|令|答复|预案|章程|解读|解答|声明|启事|守则|须知|规则|标准|规范|指引|指南|条例|书|信|目录|清单|提示|安排|致辞|报)(?:[(（].{1,16}[)）])?[》”」]?$/;
const partyEnd = /(?:[局厅部门委会院校处室科办所站社队馆园店场组县市区镇乡村街道府司署厂库团学]|(?<![施执进实])行|中心|机关|单位|机构|集团|支部|党委|小组|专班|代表|企业|们|同志|人|先生|女士|领导|委员|军)(?:[（(].*[)）])?$/;
// 「某某局　某某局」几家写在一行的，逐个看。
const unitLine = text => text.trim().split(/\s{2,}/).every(x => partyEnd.test(normal(x).replace(/^\((.*)\)$/,'$1')));
const signMark = /签字|签名|手签|签章|盖章|公章|鲜章|手印|\(章\)|(?:人|代表|单位|机构|企业|公司)(?:\([^()]*\))?:/;
/** 像不像落款：单位、姓名、签字的位置，或者还空着等人填的。 */
export const signable = text => unitLine(text) || signMark.test(normal(text)) || blankText.test(normal(text)) || normal(text).length <= 4;
const blankText = /[X×_*○]{2,}|【|\[|某|\{\{/;

/**
 * 要不要提醒，看几条线索合起来的分数。标题、文号、主送、正文开头算一头，正文结尾、落款、日期算另一头，每头够 enough 分才提醒。
 * 分数是拿 700 多份公开公文上的对错拟合出来再取整的，按网站分组交叉验证过，见 docs/adr/0007。
 * 样本里很少见、但故意改错时只有它能发现，误报又少的几条，也给足分。
 * margins 看识别时差多少分就会认成别的样子：差得越少分越高，差到 within 就不算。
 * 差不到 unsure 分的，单凭这一条就提醒。这几个数是逐项定的：每多打扰五份认对的，至少要多碰上三份认错的。
 * 定的时候每次留出一张考卷不看，在它上面量过，见 docs/adr/0007。
 */
export const sides = {
  head:{ items:['title','doc_no','addressee','body_start'], enough:5, margins:{ body_start:{most:2,within:40}, addressee:{most:2,within:40}, doc_no:{most:2,within:45} }, unsure:{ title:12, doc_no:25, body_start:16 } },
  tail:{ items:['body_end','signer','date','appendix'], enough:5, margins:{ body_end:{most:4,within:30}, signer:{most:4,within:45} }, unsure:{ body_end:10, signer:10, date:37 } },
};
// 联系方式有的算正文末尾，有的另列在正文后面。
const reachable = /电话|手机|邮箱|传真|联系人|联系方式|地址|邮编|网址|@|1[3-9]\d{9}|0\d{2,3}[-—]\d{7,8}/;
const itemised = /^(?:[一二三四五六七八九十]+、|\d+[.、]|第.{1,3}[章条])/;

export function checkStructure(blocks, lines) {
  const byId = new Map(blocks.map(b => [b.id,b])), doubts = [];
  const items = lines.map((line,index) => {
    const b = byId.get(line.id), text = normal(line.text);
    return { ...line, index, t:text, disposition:b.disposition, role:b.loose ? 'body' : b.role, loose:!!b.loose, old:b.old, keys:b.disposition === 'FIELD' ? b.slots.map(s => s.family === 'day' ? 'date' : s.key) : [],
      cleared:b.disposition === 'REMOVE' && !continued(b) && !b.readOnly, joined:b.gone === 'joined' };
  });
  const free = items.filter(x => !x.cell), has = key => items.filter(x => x.keys.includes(key));
  // 主标题被清除或改成别的以后，它的第二行不再算标题。
  const titled = items.some(x => x.keys.includes('title')), isTitle = x => x.keys.includes('title') || titled && continued(x) === 'title';
  const title = items.filter(isTitle), flow = free.filter(x => x.disposition === 'FLOW');
  // extend 写明备选是在哪一项的现有结果上添一行，不是换掉。
  const add = (item,at,options,reason,extend) => doubts.push({ item, lines:at.map(x => x.index), alternatives:options.map(pins => ({pins,...(extend ? {extend} : {})})), reason });
  const pin = (list,role) => Object.fromEntries(list.map(x => [x.index,role]));
  const name = x => '「'+(x.t.length > 18 ? x.t.slice(0,18)+'…' : x.t)+'」';
  // 只提醒看一眼、不拦保存的疑点。
  // points 是它有多说明问题，明摆着不对的给足分，单凭这一条就提醒。
  const remind = (item,at,reason,points = 5) => doubts.push({ item, lines:at.map(x => x.index), alternatives:[], reason, soft:true, points });
  // 第一段长文字之前算文件开头。
  const long = free.find(x => x.t.length >= 45), opening = free.filter(x => !long || x.index < long.index).slice(0,14);
  const centred = opening.filter(x => x.align === 'center' && !x.red && x.t.length >= 3 && x.t.length <= 70 && !x.keys.length && !isTitle(x) && !(x.role === 'red_head' && x.disposition === 'KEEP'));
  const block = x => {
    // 同字号紧挨着的居中行算同一个标题。
    const group = [x];
    for (const next of free.slice(free.indexOf(x)+1,free.indexOf(x)+4)) {
      if (next.align !== 'center' || next.size !== x.size || next.gap || sentence.test(next.t) || dateShape.test(next.t) || next.keys.length) break;
      group.push(next);
    }
    return group;
  };

  if (!title.length) {
    if (free.reduce((n,x) => n+x.t.length,0) > 80) {
      // 纪要、简报的红色刊头也可能就是标题。
      const heads = opening.filter(x => x.role === 'red_head' && !/文件$/.test(x.t));
      const best = [...heads,...centred.filter(x => !dateShape.test(x.t) && !numberShape.test(x.t)).sort((a,b) => b.size-a.size || a.index-b.index)].slice(0,2);
      // 第一行就是文号、下面直接是主送或正文的，来样本来就没有标题，第一屏标题一栏已经写着没有找到，不再问。
      if (best.length || !free[0].keys.includes('doc_no')) add('title',[],best.map(x => pin(block(x),'title')),'没有找到公文标题');
    }
  } else {
    const first = title[0], last = title.at(-1), bigger = centred.find(x => x.size > Math.max(...title.map(t => t.size)));
    if (bigger) add('title',title,[pin(block(bigger),'title')],name(bigger)+'的字比现在认出的标题更大');
    else if (numberShape.test(first.t) && !/关于/.test(first.t)) add('title',title,[pin([first],'doc_no')],'现在认出的标题'+name(first)+'更像文号或期号');
    else {
      const next = free.find(x => x.index === last.index+1);
      if (next && !next.keys.length && next.align === 'center' && next.size === last.size && next.bold === last.bold && !next.gap &&
          !dateShape.test(next.t) && !sentence.test(next.t) && !/^[（(]/.test(next.t)) add('title',title,[pin([next],'title')],name(next)+'可能也是标题的一部分','title');
    }
  }
  const number = opening.find(x => (!title.length || x.index < title[0].index) && !x.keys.length && numberShape.test(x.t) && !/^关于/.test(x.t));
  if (number && !has('doc_no').length) add('doc_no',[],[pin([number],'doc_no')],name(number)+'像是发文字号或期号');
  // 文号也有写在标题下面的。
  const under = !has('doc_no').length && title.length && free.find(x => x.index > title.at(-1).index && x.index <= title.at(-1).index+2 && x.disposition !== 'FLOW' && numberShape.test(x.t) && !/^关于/.test(x.t));
  if (under) remind('doc_no',[under],name(under)+'像是发文字号或期号');

  // 主送是一串单位或人的名称。很长、又不以名称收尾的，多半是冒号结尾的正文开头。
  const to = has('addressee')[0];
  if (to && to.t.length > 30 && !/(?:[局委部厅办院校处室会司府站所队馆社行区县市镇乡厂学园体户]|单位|部门|中心|公司|人员?|们|机构|企业|海关|集团|组织|专班)[)）]?[:：]?$/.test(to.t)) {
    add('addressee',[to],[pin([to],'body')],name(to)+'很长，像正文的开头，不像主送机关');
  }
  if (!flow.length) {
    if (free.filter(x => x.t.length >= 25).length >= 2) add('body_start',[],long ? [pin([long],'body')] : [],'没有找到正文');
  } else {
    const start = flow[0], end = flow.at(-1), sizes = new Map();
    for (const x of flow) sizes.set(x.size,(sizes.get(x.size) || 0)+x.t.length);
    const usual = [...sizes].sort((a,b) => b[1]-a[1])[0][0];
    if (start.align === 'center' && start.t.length <= 40 && !sentence.test(start.t) && !headingShape.test(start.t) && flow.length > 1) {
      add('body_start',[start],[pin([start],start.size >= usual*1.25 ? 'title' : 'subtitle')],name(start)+'居中排列，可能不是正文',start.index === title.at(-1)?.index+1 && 'title');
    } else if (!has('addressee').length && /[:：]$/.test(start.t) && start.t.length <= 60 && start.align === 'left' && start.indent < start.size*10 &&
        !headingShape.test(start.t) && !contractParty.test(start.t) && !/如下|以下|下列/.test(start.t) && !leadIn.test(start.t) && !/(?:签字|签名|签章|盖章)\)?:$/.test(start.t)) add('addressee',[],[pin([start],'addressee')],name(start)+'像是主送机关');
    else if (!has('addressee').length && /^[^。;:]{2,120}:.{15}/.test(start.t) && start.t.split(':')[0].split(/[,、]/).every(x => /^.{2,30}(?:[局委部厅办院校处室会]|公司|政府|单位|部门|中心|机构)$/.test(x) && !/^[^各有]{0,6}(?:单位|部门)$/.test(x))) {
      remind('addressee',[start],'开头这段好像把主送机关和正文写在了一起，建议在 Word 里分成两段再导入');
    }
    const tail = flow.slice(-5).filter(x => x !== start);
    const day = tail.findLast(x => x.t.length <= 24 && dateShape.test(x.t));
    if (day && !has('date').length) {
      const before = tail[tail.indexOf(day)-1], signer = before && before.t.length <= 40 && !sentence.test(before.t) && !headingShape.test(before.t) && !/^附件/.test(before.t);
      add('date',[],[{...(signer ? pin([before],'signer') : {}),...pin([day],'date')}],name(day)+'像是成文日期，现在当成了正文');
    } else {
      const right = tail.findLast(x => x.align === 'right' && x.t.length <= 40 && !sentence.test(x.t) && !headingShape.test(x.t));
      if (right) add('signer',has('signer'),[pin([right],'signer')],name(right)+'像是落款，现在当成了正文','signer');
    }
    const banner = flow.slice(1).find(x => x.align === 'center' && x.size >= usual*1.25 && x.t.length <= 60 && (x.newPage || /^附件/.test(x.t)));
    if (banner) add('appendix',[banner],[pin([banner],'appendix')],'从'+name(banner)+'开始可能是附件或另一份文件');
    const outside = free.filter(x => x.t.length >= 40 && !x.joined && !['KEEP','FIELD','FLOW'].includes(x.disposition) && !x.old && !['subtitle','aux'].includes(x.role));
    const before = outside.find(x => x.index < start.index && (!title.length || x.index > title.at(-1).index));
    if (before) add('body_start',[start],[pin([before],'body')],name(before)+'是一大段文字，现在没有算进正文');
    const closing = Math.min(...['signer','date'].flatMap(key => has(key).map(x => x.index)).filter(i => i > end.index),Infinity);
    const after = outside.find(x => x.index > end.index && x.index < closing);
    // 正文须连续，隔着表格的旧文字并不进来，留给「要不要一起清除」去问。
    if (after && !items.some(x => x.cell && x.index > end.index && x.index < after.index)) add('body_end',[end],[pin([after],'body')],name(after)+'是一大段文字，现在没有算进正文');
  }
  for (const x of has('signer')) if (x.keys.length === 1 && (dateShape.test(x.t) || /^附件/.test(x.t))) {
    add('signer',has('signer'),[pin([x],dateShape.test(x.t) ? 'date' : 'body')],'现在认出的落款'+name(x)+'不像单位名称');
  }
  if (!has('date').length && flow.length) {
    const day = free.findLast(x => x.index > flow.at(-1).index && !x.keys.some(k => k !== 'note') && x.t.length <= 24 && dateShape.test(x.t) && !/印发$/.test(x.t));
    // 落款和日期都没有，清除的内容里却有日期，多半是把落款也划进了附件，要问清楚。已经有落款、日期又隔得远的，是附件自己的日期，只提醒。
    // 只写着「　年　月　日」的，是附表里等人填的日期。
    if (day?.old && !/[\d〇○零一二三四五六七八九十]/.test(day.t)) /^附/.test(free.find(x => x.role === 'appendix')?.t) || remind('date',[day],'正文后面没有落款和日期，清除的附件里倒有一处要填的日期');
    else if (day?.old && has('signer').length && free.filter(x => x.old === day.old && x.index < day.index).length > 3) remind('date',[day],'正文后面没有日期，后面清除的旧内容里倒有「'+day.t+'」');
    else if (day?.old) {
      // 紧挨着日期上面的单位名称是落款，跟着日期一起认回来。
      const above = free[free.indexOf(day)-1], by = !has('signer').length && above?.old === day.old && !above.cell && above.t.length <= 40 && partyEnd.test(above.t) ? [above] : [];
      add('date',[],[{...pin(by,'signer'),...pin([day],'date')}],'正文后面没有'+(has('signer').length ? '' : '落款和')+'日期，清除的旧内容里却有'+name(day));
    } else if (day && !doubts.some(d => d.item === 'date')) add('date',[],[pin([day],'date')],name(day)+'像是成文日期');
  }
  verify();
  weigh();
  return doubts;

  /** 反过来核对：六项的样子和常见公文不一样时，提醒用户看一眼。 */
  function verify() {
    const whole = title.map(x => x.t).join(''), start = flow[0], end = free.findLast(x => x.disposition === 'FLOW' || x.old === 'body');
    if (title.length && !title[0].cell) {
      const joined = title.slice(0,-1).find((x,i) => genre.test(x.t) && !/^(?:的|及|和|与|》|、|[（(])/.test(title[i+1].t));
      // 两行标题中间夹着期号或文号的，上面一行多半是刊名。
      const numbered = has('doc_no').some(x => x.index > title[0].index && x.index < title.at(-1).index);
      const mark = title.find(x => /^附(?:件|表|录)[\d一二三四五六七八九十]*[:：]?$|^(?:份号|签发人|密级|编号)[:：]/.test(x.t));
      if (mark) remind('title',[mark],name(mark)+'不像标题的一部分');
      else if (joined && numbered) remind('title',[joined],name(joined)+'自己就像一个完整的标题，看看这几行是不是同一个标题');
      // 只写着单位名称的。
      else if (!joined && !genre.test(whole) && !/关于/.test(whole) && !blankText.test(whole) && partyEnd.test(whole)) remind('title',title,'认出的标题'+name(title[0])+'不太像公文标题');
    }
    // 标题是连着的几行，中间隔着文号或者别的段落的，多半有一截不是标题。
    const apart = title.find((x,i) => i && x.index-title[i-1].index > 1);
    if (apart) remind('title',[apart],'标题'+name(title[0])+'和'+name(apart)+'中间隔着别的内容，看看是不是同一个标题');
    // 同样的标题后面又单独写了一次，多半是前面一页写说明、后面才是样例，或者封面和正文各写一次。
    const again = whole.length >= 4 && !title[0].cell && free.find((x,i) => x.index > title.at(-1).index && !x.keys.length && x.old !== 'contents' && x.old !== 'appendix' && [1,2,3].some(n => free.slice(i,i+n).map(y => y.t).join('') === whole));
    if (again) remind('title',[again],'标题'+name(title[0])+'在后面又单独写了一次，看看这份公文从哪里开始');
    // 正文刚开头又有一行居中的通知、报告、证明，下面接着写正文的，前面几行多半是说明。
    const second = !again && flow.slice(1).find(x => x.index <= start.index+5 && x.align === 'center' && x.t.length >= 5 && !sentence.test(x.t) && !headingShape.test(x.t) && !/^附/.test(x.t) && /(?:通知|报告|请示|批复|通报|公告|通告|公示|函|纪要|证明|协议|合同|书|信)(?:[(（].*[)）])?$/.test(x.t) && items[x.index+1] && !items[x.index+1].cell && items[x.index+1].align !== 'center');
    if (second) remind('title',[second],name(second)+'居中排，像另一个标题，看看前面几行是不是说明');
    // 标题上下紧挨着一行同样大小的居中文字，却没有算进标题。
    const beside = title.length && !title[0].cell && [free[free.indexOf(title[0])-1],free[free.indexOf(title.at(-1))+1]].find((x,i) => x && !isTitle(x) && !x.red && x.align === 'center' && x.size === title[0].size && !(i ? x : title[0]).gap &&
      !dateShape.test(x.t) && !numberShape.test(x.t) && !/^[（(].*[)）]$|^—/.test(x.t));
    if (beside) remind('title',[beside],name(beside)+'和标题紧挨着、一样大，看看是不是标题的一部分');
    if (!start) return;
    // 正文只有一两句，表格和附件以外的别的文字却有一大段，多半只认到了一小截。
    const amount = list => list.reduce((n,x) => n+x.t.length,0);
    if (amount(flow) < 30 && amount(free.filter(x => x.disposition !== 'FLOW' && x.old !== 'appendix' && x.old !== 'contents')) > 200) remind('body_start',[start],'正文只认到'+name(start)+'这一小段，看看是不是还有别的');
    // 归到标题说明或附注里的，样子却是正文的一句话。
    const sentenceLike = x => headingShape.test(x.t) || /^附件.{0,3}[:：]./.test(x.t) || x.align !== 'center' && x.align !== 'right' && !/^[（(]|^(?:注|备注|说明|附|联系|抄送|报送)/.test(x.t) && (/[。；;！!:：]$/.test(x.t) || x.t.length >= 32);
    const above = free.findLast(x => x.index < start.index && x.role === 'subtitle' && sentenceLike(x));
    if (above) remind('body_start',[above],name(above)+'当作了标题下的说明，看看是不是正文的开头');
    // 附注写在落款下面。正文前面的多半是讲话人、作者的署名。
    const early = free.find(x => x.index < start.index && x.role === 'note');
    if (early) remind('signer',[early],name(early)+'写在正文前面，却当作了附注，看看是不是署名');
    const table = items.filter(x => x.cell && x.index < start.index && x.index > (title.at(-1)?.index ?? Infinity) && x.disposition === 'REVIEW');
    if (table.length) remind('body_start',[],'标题和正文之间有一张表格，没有算进正文，请在下面逐格决定去留');
    const to = has('addressee'), ahead = free[free.indexOf(start)-1];
    if (!to.length && /^(?:尊敬|亲爱)的|^致[:：]/.test(start.t)) remind('addressee',[start],start.t.length > 40 ? '开头这段好像把称呼和正文写在了一起，建议在 Word 里分成两段再导入' : name(start)+'像是主送，现在当成了正文');
    // 标题、文号下面直接就是空两格的一整段，来样本来就没写主送。
    else if (!to.length && (/(?:通知|请示|批复)$/.test(whole) || /函$/.test(whole) && whole.includes('关于')) && !(start.indent >= start.size*20 && start.t.length >= 30 && ahead && (isTitle(ahead) || ahead.keys.length))) remind('addressee',[],'这类公文一般有主送机关，这里没有找到');
    else if (to.length && !/^各.*[:：]$|^(?:尊敬|亲爱|全体|致)/.test(to.at(-1).t) && !blankText.test(to.at(-1).t) && to.at(-1).t.length > 4 && !receiver.test(to.at(-1).t) && !/^\([^()]{2,12}\):?$|[你您]好[!:,]?$/.test(to.at(-1).t) && !(to.at(-1).t.split(/[、,]/).filter(x => partyEnd.test(x)).length > 2)) remind('addressee',to,name(to.at(-1))+'不太像主送机关');
    if (start.align !== 'center' && start.t.length <= 24 && !contractParty.test(start.t) && !/^(?:当事人|被处罚|申请人)|[。；;！!？?，,]|(?:决定|承诺|以下|如下|下列|答复|批复|通知|函告|通告|公告|公示).{0,6}[:：]$/.test(start.t) && !headingShape.test(start.t) && !blankText.test(start.t) && flow.length > 1) remind('body_start',[start],'正文第一行'+name(start)+'很短，看看是不是正文',2);
    const after = items.filter(x => x.index > end.index), next = after.find(x => !x.cell), signer = has('signer').filter(x => x.index > end.index), columns = items.filter(x => x.role === 'signer' && x.disposition === 'KEEP');
    const date = has('date').filter(x => x.index > end.index), closing = signer.length+columns.length;
    // 「特此通知」「请批示」以后除了附件说明，一般不再有正文。
    const done = flow.findIndex(x => x.t.length <= 24 && /^(?:特此|专此).{2,6}[。!！]?$|请(?:予)?(?:批示|批复|审批|审阅|审议|批准)[。!！]?$/.test(x.t));
    // 工作报告开头也写「请予审议」，后面还有好几页，不算结束语。
    const over = done >= 0 && flow.length-done <= 9;
    const trailing = !over ? flow.slice(1).slice(-4).find((x,i,rest) => /^(?:备注|附注|注)\d*[:：.、]/.test(x.t) && !rest.slice(i+1).some(y => headingShape.test(y.t))) || /^(?:说明\d*[:：]|(?:报送|分送|抄送|抄报|编发|印发)[:：].*[^。；;]$)/.test(end.t) && end : flow.slice(done+1).find((x,i,rest) => !/^附/.test(x.t) && !rest.slice(0,i).some(y => /^附/.test(y.t)));
    if (!/[。；;！!？?）)…]$/.test(end.t) && !headingShape.test(end.t) && !/^(?:特此|专此|此致|附件|附[:：]|附表)|^[^:：]{1,16}[:：]./.test(end.t) && (!blankText.test(end.t) || partyEnd.test(end.t) || end.align !== 'left') && !items[end.index-1]?.t.startsWith('附件')) remind('body_end',[end],'正文最后一行'+name(end)+'不像写完的一句话',2);
    else if (trailing) remind('body_end',[trailing],name(trailing)+'写在正文后面，看看从这里开始还是不是正文');
    else if (next && next.role === 'note' && sentenceLike(next)) remind('body_end',[next],name(next)+'当作了附注，看看是不是正文的结尾');
    else if (flow.some((x,i) => i && /^附(?:件|表|录)[:：]?[\d一二三四五六七八九十]*(?:[-—–.]\d+)?[:：]?$/.test(x.t) && !/^\d/.test(flow[i+1]?.t || ''))) remind('body_end',[end],'正文里有单独一行「附件」，看看附件是不是混进了正文');
    else if (next && next.role === 'aux' && !closing && !date.length && !/^(?:出席|列席|请假|缺席|记录|主持)/.test(next.t)) remind('body_end',[next],name(next)+'没有算进正文，看看对不对',2);
    // 「附件1：某某表」下面紧接着就是表格的，写的是附件的名称，不是正文末尾的清单。
    if (/^附(?:件|表|图)[\d一二三四五六七八九十]*:?[^\d:]/.test(end.t) && items[end.index+1]?.cell && !items[end.index+1].gap) remind('body_end',[end],'正文最后一行'+name(end)+'下面紧接着表格，看看是不是附件');
    if (closing && !date.length) {
      // 日期和签名写在同一行的，原样留着由人手写。
      if (!columns.some(x => /^[^年]*年[^月]*月.*日/.test(x.t))) remind('date',[],'有落款，没有找到成文日期');
    }
    if (date.length && !closing) {
      // 日期前后紧挨着一行短文字，又没有归到落款里。
      const beside = after.find(x => !x.cell && !x.old && !x.keys.includes('date') && x.index <= date.at(-1).index+3 && x.t.length <= 30 && (partyEnd.test(x.t) || /[签章]/.test(x.t)) && !/^(?:注|附|联系|抄送|报送)/.test(x.t));
      // 日期上面一行就是正文最后一行，却是单位名称，或者没有靠左排。
      const above = !beside && next?.keys.includes('date') && !end.cell && end.t.length <= 30 && !/[。；;！!：:]$|^附/.test(end.t) && !headingShape.test(end.t) && (partyEnd.test(end.t) || end.align !== 'left') && end;
      if (beside || above) remind('signer',[beside || above],'有日期，没有找到落款。看看'+name(beside || above)+'是不是');
    }
    if (!closing && !date.length && !end.cell && flow.length > 1 && end.t.length <= 30 && partyEnd.test(end.t) && !/[。；;！!：:]$|^附/.test(end.t) && !headingShape.test(end.t)) remind('signer',[end],'没有找到落款。看看'+name(end)+'是不是');
    // 单位名称上面、下面又有等人签字的空栏，落款可能只是单位名称这一行。单位那一栏自己也等着盖章的是一起签的，很常见。
    const named = columns.length && signer.find(x => !signMark.test(x.t) && !/:$/.test(x.t) && !/^[(_]/.test(x.t));
    if (named) remind('signer',[named,...columns],name(columns[0])+'也算进了落款，落款可能只是'+name(named)+'这一行');
    // 「市长 张三」是签署人，「（某某单位公章）」写明了单位。
    const known = t => partyEnd.test(t.replace(/^[（(](.*)[)）]$/,'$1').replace(/[（(][^（()）]*[)）]$|公章$/,'')) || /(?:长|主任|书记|经理|代表)[\u4e00-\u9fa5]{2,3}$/.test(t);
    const opinion = signer.find(x => /意见(?:\([^()]*\))?:/.test(x.t));
    if (opinion) remind('signer',[opinion],name(opinion)+'像审批意见栏，看看是不是落款');
    // 成文日期已经写过，后面同一行又写着单位和日期的，多半是印发的机关和日期。
    const issuedBy = signer.find(x => x.keys.includes('date') && date[0].index < x.index);
    if (issuedBy) remind('signer',[issuedBy],'前面已经有成文日期，'+name(issuedBy)+'看看是不是印发的机关和日期');
    // 单位、姓名前面不会写着编号。
    const entry = signer.find(x => headingShape.test(x.t) || /^附[件表图]/.test(x.t));
    if (entry) remind('signer',[entry],name(entry)+'像清单里的一条，看看是不是落款');
    const odd = signer.find(x => x.keys.length === 1 && !blankText.test(x.t) && !/[:：]/.test(x.t) && !known(x.t) && x.t.length > 3);
    if (odd) remind('signer',[odd],name(odd)+'不太像单位名称或姓名',1);
    const attached = free.find(x => x.role === 'appendix');
    // 「附件：1.某某表」是写在正文末尾的清单，附件本身从单独一行「附件1」开始。
    const signed = free.some(x => attached && x.index < attached.index && x.keys.some(k => k === 'signer' || k === 'date'));
    if (attached && !signed && /^附(?:件|表|图|录)[\d一二三四五六七八九十]*[:：].*[^\d.、．\s]/.test(attached.t)) remind('body_end',[attached],name(attached)+'像是正文末尾列的附件清单，现在当作附件清除了');
    // 印发、公布的那份文件，名称在标题或正文里提到过，就是附件。单独一行写着「注释：」的，下面是整块注释。
    else if (attached && !/^附|^.{0,4}(?:注释|解释|备注|注)[:：]?$/.test(attached.t) && ![whole,...flow.map(x => x.t)].some(t => t.includes(attached.t)) && (attached.align !== 'center' && !attached.newPage || headingShape.test(attached.t))) remind('body_end',[attached],'从'+name(attached)+'开始当作附件清除了，看看是不是正文');
  }
  /** 版式上的旁证。单独一条说明不了问题，合起来够分才提醒。负分说明这样写很正常。 */
  function weigh() {
    const start = flow[0], end = flow.at(-1);
    if (!start) return;
    const text = x => x.text.normalize('NFKC').replace(/\s/g,''), first = text(start), last = text(end), from = free.indexOf(start), to = free.indexOf(end);
    const waiting = free.slice(0,from).find(x => x.disposition === 'REVIEW' || x.loose);
    // 没定下来的段落本来就要用户逐段决定，这里只作旁证。
    if (waiting) remind('body_start',[waiting],name(waiting)+'在正文前面，还没定下来是什么',3);
    if (title.length && free.indexOf(title[0]) > 2) remind('title',title,'标题前面还有好几行，看看标题对不对',2);
    if (/^\((?![一二三四五六七八九十\d]+\))[^()]*(?:\([^()]*\)[^()]*)*(?:\)|$)$/.test(first) && !/:$/.test(first)) remind('body_start',[start],'正文第一行'+name(start)+'写在括号里，看看是不是标题下的说明');
    if (title.length > 2) remind('title',[],'',-2);
    // 「（试行）」「（2026—2030年）」单独一行时，有的是标题的一部分，有的是标题下的说明。
    const aside = title.length > 1 && /^\([^()]*\)$/.test(text(title.at(-1))) && title.at(-1);
    if (aside) remind('title',[aside],name(aside)+'算作了标题的最后一行，也可能只是标题下的说明');
    // 机关名称和事由分两号字是常见排法。
    if (!title[0]?.cell && new Set(title.filter((x,i) => i || !partyEnd.test(x.t) || /[县市区镇乡村]$/.test(x.t)).map(x => x.size)).size > 1) remind('title',title,'标题这几行的字号不一样，看看是不是都算标题');
    // 有的来样用很大的缩进把一行推到右边。
    if ((start.align === 'right' || start.align === 'left' && start.indent > start.size*200) && !headingShape.test(start.t) && !/^第.{1,3}[章条节]/.test(start.t)) remind('body_start',[start],'正文第一行'+name(start)+'靠右排，看看是不是正文');
    // 首尾两行和正文里多数的长段落比一比，版式不一样的多半是认错了位置。
    const rows = flow.filter(x => x !== start && x !== end && x.t.length >= 30), inset = x => x.indent >= x.size*20;
    const usual = key => { const all = rows.map(key), top = [...new Set(all)].sort((a,b) => all.filter(v => v === b).length-all.filter(v => v === a).length)[0]; return rows.length < 2 ? undefined : top; };
    const size = usual(x => x.size), opening = first.length <= 30 && !/[。;]$/.test(first) && !headingShape.test(start.t);
    if (!start.indent && start.align === 'left' && !contractParty.test(start.t)) remind('body_start',[start],'正文第一行'+name(start)+'没有空两格，看看是不是正文',usual(inset) ? 3 : 2);
    const unit = has('addressee').at(-1);
    if (unit && inset(unit) && unit.align === 'left' && (!receiver.test(unit.t) || leadIn.test(unit.t)) && !/^(?:各|尊敬|亲爱|全体)/.test(unit.t) && !(unit.t.length <= 4 && startsWithSurname(unit.t))) remind('addressee',[unit],name(unit)+'前面空了两格，看看是主送机关还是正文里的小标题');
    if (opening && !inset(start) && start.align !== 'center' && !contractParty.test(start.t)) remind('body_start',[start],'正文第一行'+name(start)+'很短，也没有空两格，看看是不是正文',3);
    if (size && start.size !== size) remind('body_start',[start],'正文第一行'+name(start)+'和后面的字号不一样，看看是不是正文',3);
    const next = free[to+1];
    if (next && !next.old && !next.gap && next.align === end.align && next.size === end.size && inset(next) === inset(end) && ['aux','note'].includes(next.role) && !/^[（(]/.test(next.t) && !(next.role === 'aux' && /[。;!]$/.test(last) && !/^[^:,。;]{2,12}:/.test(last))) remind('body_end',[next],name(next)+'和正文排得一样，看看是不是正文',4);
    else if (next?.role === 'note' && !/^[（(].*[)）]$/.test(next.t)) remind('body_end',[next],name(next)+'当作了附注，看看是不是正文的结尾',4);
    if (last.length < 60 && reachable.test(last)) remind('body_end',[end],'正文最后一行'+name(end)+'是联系方式，看看要不要算进正文',3);
    if (next && !next.old && reachable.test(next.t)) remind('body_end',[next],'正文下面的'+name(next)+'没有算进正文，看看对不对',3);
    if (end !== start && size && end.size !== size) remind('body_end',[end],'正文最后一行'+name(end)+'和前面的字号不一样，看看是不是正文',4);
    if (itemised.test(first)) remind('body_start',[],'',-4);

    const signer = free.filter(x => x.role === 'signer' && ['FIELD','KEEP'].includes(x.disposition) || x.keys.some(k => k.startsWith('signer')));
    const closing = [...signer,...free.filter(x => x.keys.some(k => k.startsWith('date')))].map(x => free.indexOf(x)), until = closing.length ? Math.min(...closing) : to+4;
    // 落款前的联系人、负责人是常见写法，不算。
    const issued = x => ['cc','print_info','copies'].includes(x.role) || /^[（(]?(?:抄送|抄报|报送|分送|印发)[:：]|印发$/.test(x.t);
    const between = free.slice(to+1,until).find(x => x.disposition !== 'REMOVE' && x.role !== 'aux' && !issued(x)), left = signer.find(x => x.align === 'left' && !(x.t.length <= 60 && !/[。;]/.test(x.t) && signMark.test(x.t)) && !unitLine(x.text));
    if (between) remind('body_end',[between],name(between)+'夹在正文和落款之间，看看是不是正文',4);
    if (left) remind('signer',[left],'落款'+name(left)+'靠左排，看看对不对',has('date').some(x => x.align === 'left') ? 2 : 4);
    // 正文不会停在一个空着的栏目上，多半是签名栏或联系人。
    const below = items[end.index+1];
    // 「名单如下：」下面接着就是表格的，正文本来就停在这里。
    if (end !== start && /^[^,。;]{2,20}:$/.test(last)) below?.cell && /(?:如下|所示|下表):$/.test(last) || remind('body_end',[end],'正文最后一行'+name(end)+'是空着的栏目，看看是不是正文');
    else if (/^[^(:,。;][^:,。;]{1,13}:/.test(last) && !/^附/.test(last) && !/^[^:]*:.{12,}[。;]$/.test(last) && last.length < 60) remind('body_end',[end],'正文最后一行'+name(end)+'像一个栏目，看看是不是正文',4);
    const place = flow.slice(1).slice(-4).find(x => x.t.length <= 60 && !/[。;]$|^附/.test(text(x)) && !headingShape.test(x.t) && /签字|签名|签章|盖章|公章|_{4,}$/.test(text(x)));
    if (place) remind('body_end',[place],name(place)+'像签字的位置，看看是不是正文');
    if (items.some(x => x.cell)) remind('body_end',[],'',1);
    if (!signer.length && !has('date').length) {
      const sign = free.slice(to+1).find(x => !x.old && !issued(x) && x.t.length <= 40 && /签字|签名|签章|盖章|公章|年.{0,4}月.{0,4}日/.test(x.t));
      if (sign) remind('signer',[sign],'没有找到落款和日期。看看'+name(sign)+'是不是');
      else remind('signer',[],'',-3);
    }
    if (/^附/.test(last)) remind('body_end',[],'',-3);
  }
}
