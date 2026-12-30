import { check, humanOnly } from './common.js';
import { flowEligible, inPlace } from './blocks.js';
import { cellKey, dropStray, harmonize, leaveBlank, markNames, nameField, settingKeys, spaces } from './structure.js';
import { reconcile } from './review.js';
import { brief, copied, whole } from './sight.js';

const settable = ['label','required','policy','kind'];
/** 用户逐段修改归属、字段名称和限制。改过的段落记在 manual，改过的设置记在 edits，重新识别后照样放回去。 */
export function change(parsed, changes) {
  const blocks = brief(parsed.blocks.map(copied)), at = new Map(blocks.map((b,i) => [b.id,i]));
  const manual = new Map(parsed.manual), edits = new Map(parsed.edits), edited = [];
  // 改的是文本框旧画法那一份的，算在正本上。
  changes = changes.map(x => { const twin = blocks[at.get(x.id)]?.twin; return twin ? {...x,id:twin} : x; });
  for (const given of changes) {
    const i = at.get(given.id), before = blocks[i];
    // 先留空的格子改回字段时，核对卡带来的「字段14」只是默认名称，仍用它原来的名称。
    // 选过由谁填写的，权限和必填照卡上显示的来，只带着默认名称的仍用原来的限制。
    const chosen = {...given.slots?.[0],...given}, named = before && !before.slots.length && /^字段\d+$/.test(chosen.label ?? '') && (before.spare || nameField(before));
    const patch = !named ? given : {id:given.id,disposition:given.disposition,...(['user_only','model'].includes(chosen.policy) ? {policy:chosen.policy,required:chosen.required,kind:chosen.kind} : {})};
    check(before && !before.readOnly,'READ_ONLY','审核签字栏不可修改。');
    const disposition = patch.disposition || before.disposition;
    check(['KEEP','REMOVE','FIELD','FLOW'].includes(disposition));
    check(disposition !== 'FLOW' || before.disposition === 'FLOW' || flowEligible(before));
    const {spare,...rest} = before;
    // 超过上限时先留空的格子，改回来还填原来那一处，栏目名不动。
    const b = disposition !== 'FIELD' || before.slots.length ? before : spare ? {...rest,slots:inPlace(spare).map(s => ({...s}))} : patch.label === undefined && nameField(before) || nameField(before,patch.label || '字段'+(i+1));
    // drop 表示连同所在的段落和表格一起删掉，不留空表。
    blocks[i] = {...b,disposition,drop:disposition === 'REMOVE' && patch.drop === true};
    if (disposition === 'REMOVE') blocks[i].gone = 'user';
    else delete blocks[i].gone;
    for (const [index,s] of b.slots.entries()) {
      // 对着整行说的「每次填写」、必不必填，管这一行的每一格；名称只能是第一格的。
      const asked = patch.slots?.find(v => v.key === s.key) || (index === 0 ? patch : patch.slots ? {} : {policy:patch.policy,required:patch.required}), label = asked.label ?? s.label;
      check(typeof label === 'string' && label.trim() && label.length <= 64 && !/[{}⟦⟧]/.test(label));
      const next = { label:label.trim(), required:(asked.required ?? s.required) === true, kind:!b.cell && ['multi','single'].includes(asked.kind) ? asked.kind : s.kind,
        policy:s.policyLocked || humanOnly(s.key,label.trim()) || (asked.policy ?? s.policy) === 'user_only' ? 'user_only' : 'model' };
      // 恢复原来的字段时只记一起送来的那几样，没送来的不再写一遍，免得把旧名称带给同名的别处。
      const turned = before.disposition !== 'FIELD' && before.slots.length ? settable.filter(k => asked[k] != null) : null;
      // 改过的一格先记在这一格名下，编号时才不会和内容一样的别处并成一个字段。
      if (b.cell && turned?.some(k => next[k] !== s[k])) edits.set(cellKey(b,s),{...edits.get(cellKey(b,s)),...Object.fromEntries(turned.map(k => [k,next[k]]))});
      if (turned ? turned.length : before.disposition !== 'FIELD' || settable.some(k => next[k] !== s[k])) edited.push({i,index,next,asked,turned,known:before.disposition === 'FIELD' && before.slots.length > 0});
    }
  }
  // 同名字段有几处时，以改的这一处为准。一次改了几处的，后面几处只取明确写了的那几样。
  const first = new Set();
  // turn 是第几次改。分开改过的两处，写得一样也不是同一个字段。
  let turn = Math.max(0,...[...edits.values()].map(v => v.turn || 0));
  const record = list => { for (const {i,index,next,asked,turned} of list) if (blocks[i].disposition === 'FIELD') {
    const keys = settingKeys(blocks,blocks[i],blocks[i].slots[index]), key = keys[0], old = edits.get(key);
    // 后设的没有起名，名称由编号来定，不记。
    const later = blocks[i].slots[index].later;
    const taken = turned || settable.filter(k => asked[k] != null || !first.has(key) && !(later && k === 'label') && (k !== 'kind' || next.kind !== 'single' && next.kind !== 'cell'));
    first.add(key);
    turn++;
    for (const k of keys) {
      edits.delete(k);
      edits.set(k,{...old,...Object.fromEntries(taken.map(k => [k,next[k]])),turn});
    }
  } };
  // 原来就有的字段先记下设置，免得和同一次新设的同名字段混在一起。
  record(edited.filter(x => x.known));
  dropStray(parsed.blocks,blocks,edits);
  // 新设的要先编号，再按编号后的字段记，免得记到别家单位名下。
  harmonize(blocks,edits);
  record(edited.filter(x => !x.known));
  harmonize(blocks,edits);
  // 记下来的位置要对着全文。
  whole(blocks,spaces);
  for (const {id} of changes) {
    const {disposition,slots,role,drop,text,spare,wiped,parted} = blocks[at.get(id)];
    manual.delete(id);
    // 有几栏留空了的，旧内容已经换成空白，重新识别以后也照这样放回去。
    manual.set(id,{disposition,slots,role,drop,parted,...(wiped ? {text,wiped,spare} : {})});
  }
  // 用户多设一处以后超过上限的，先把还没人动过的几栏留空。
  brief(blocks);
  if (edited.some(x => !x.known)) leaveBlank(blocks,manual);
  markNames(blocks);
  whole(blocks,spaces);
  return reconcile({...parsed,blocks,manual,edits});
}
