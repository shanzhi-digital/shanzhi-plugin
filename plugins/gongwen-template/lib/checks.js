import { continued, dateShape, normal } from './blocks.js';

/**
 * 识别之后的独立检查。只看每段最后会怎么处理、在纸面上是什么样子，不看识别时的打分，
 * 用来发现「识别得很有把握，其实认错了」的情况。返回的疑问与 outline 的格式相同。
 */
const sentence = /[。；;！!？?，,、]$/;
const numberShape = /^(?:[^。；，]{0,24}[〔[【(（][^〕\]】)）]{0,8}[〕\]】)）]第?[^。；，]{0,8}号.{0,16}|[（(]?[^。；，]{0,14}第[^。；，]{0,8}[期号次][)）]?)$/;
const headingShape = /^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十\d]+[）)]|\d+[.．、]|第[一二三四五六七八九十百]+[章条节部]|[总附]则$)/;

export function checkStructure(blocks, lines) {
  const byId = new Map(blocks.map(b => [b.id,b])), doubts = [];
  const items = lines.map((line,index) => {
    const b = byId.get(line.id), text = normal(line.text);
    return { ...line, index, t:text, disposition:b.disposition, role:b.role, old:b.old, keys:b.disposition === 'FIELD' ? b.slots.map(s => s.key) : [],
      cleared:b.disposition === 'REMOVE' && !continued(b) && !b.readOnly };
  });
  const free = items.filter(x => !x.cell), has = key => items.filter(x => x.keys.includes(key));
  // 主标题被清除或改成别的以后，它的第二行不再算标题。
  const titled = items.some(x => x.keys.includes('title')), isTitle = x => x.keys.includes('title') || titled && continued(x) === 'title';
  const title = items.filter(isTitle), flow = free.filter(x => x.disposition === 'FLOW');
  // extend 写明备选是在哪一项的现有结果上添一行，不是换掉。
  const add = (item,at,options,reason,extend) => doubts.push({ item, lines:at.map(x => x.index), alternatives:options.map(pins => ({pins,...(extend ? {extend} : {})})), reason });
  const pin = (list,role) => Object.fromEntries(list.map(x => [x.index,role]));
  const name = x => '「'+(x.t.length > 18 ? x.t.slice(0,18)+'…' : x.t)+'」';
  // 第一段长文字之前算文件开头。
  const long = free.find(x => x.t.length >= 45), opening = free.filter(x => !long || x.index < long.index).slice(0,14);
  const centred = opening.filter(x => x.align === 'center' && !x.red && x.t.length >= 3 && x.t.length <= 70 && !x.keys.length && !isTitle(x));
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
      add('title',[],best.map(x => pin(block(x),'title')),'没有找到公文标题');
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
        !headingShape.test(start.t) && !/如下|以下|下列/.test(start.t)) add('addressee',[],[pin([start],'addressee')],name(start)+'像是主送机关');
    else if (!has('addressee').length && /^[^。;,，、:]{2,30}(?:[局委部厅办院校处室会]|公司|政府|单位|部门|中心):.{15}/.test(start.t)) {
      add('addressee',[start],[],'开头这段好像把主送机关和正文写在了一起，建议在 Word 里分成两段再导入');
    }
    const tail = flow.slice(-5).filter(x => x !== start);
    const day = tail.findLast(x => x.t.length <= 24 && dateShape.test(x.t));
    if (day && !has('date').length) {
      const before = tail[tail.indexOf(day)-1], signer = before && before.t.length <= 40 && !sentence.test(before.t) && !headingShape.test(before.t) && !/^附件/.test(before.t);
      add('date',[],[{...(signer ? pin([before],'signer') : {}),...pin([day],'date')}],name(day)+'像是成文日期，现在当成了正文');
    } else {
      const right = tail.findLast(x => x.align === 'right' && x.t.length <= 40 && !sentence.test(x.t));
      if (right) add('signer',has('signer'),[pin([right],'signer')],name(right)+'像是落款，现在当成了正文','signer');
    }
    const banner = flow.slice(1).find(x => x.align === 'center' && x.size >= usual*1.25 && x.t.length <= 60 && (x.newPage || /^附件/.test(x.t)));
    if (banner) add('appendix',[banner],[pin([banner],'appendix')],'从'+name(banner)+'开始可能是附件或另一份文件');
    const outside = free.filter(x => x.t.length >= 40 && !['KEEP','FIELD','FLOW'].includes(x.disposition) && !x.old);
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
    const day = free.findLast(x => x.index > flow.at(-1).index && !x.keys.length && x.t.length <= 24 && dateShape.test(x.t) && !/印发$/.test(x.t));
    if (day && !doubts.some(d => d.item === 'date')) add('date',[],[pin([day],'date')],name(day)+'像是成文日期');
  }
  return doubts;
}
