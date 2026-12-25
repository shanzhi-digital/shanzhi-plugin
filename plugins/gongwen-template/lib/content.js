import { schema } from './ooxml-renderer.js';
import { datePattern, normal } from './ooxml-parser.js';
import { shownParts } from './settings.js';
import { parseXml } from './xml.js';
import { readZip } from './zip.js';

// 正式公文应有署名和成文日期。纪要、表单、企业内部文书各有做法，不在此列。
const formal = /(?:通知|请示|报告|批复|函|意见|决定|通报|公告|通告|决议|命令|公报|议案)$/;
const closing = { signer:'落款机关', date:'成文日期' };

// 旧模板的字段键可能是大写的 SIGNER、DATE。几方各自签名、写日期的，第二处起编号是 signer_2、date_2，改了名称也认得；更早的模板靠名称认。
const canonical = s => {
  const key = s.key.toLowerCase();
  return /^(signer|date)(?:_\d+)?$/.exec(key)?.[1] || (/^落款机关\d/.test(s.label) ? 'signer' : /^成文日期[\d（(]/.test(s.label) ? 'date' : key);
};

/** 模板里有落款、日期的位置却还空着的字段。须由本人补填，或在核对卡确认留空。 */
export function blankClosing(manifest, fields) {
  return schema(manifest).filter(s => Object.hasOwn(closing,canonical(s)) && !s.required && !fields[s.key]?.trim());
}
/** 正文最后几行像落款或日期。人工字段只许本人填写，模型写进正文时要提醒。 */
export function closingInBody(markdown) {
  const lines = markdown.split(/\r?\n/).map(t => t.trim()).filter(Boolean), tail = lines.slice(-3);
  const at = tail.findIndex(line => datePattern.test(normal(line)));
  if (at < 0 || lines.length < 2) return '';
  const name = tail[at-1];
  return name && name.length <= 30 && !/[。；！？：:;!?]$/.test(name) && !name.startsWith('#') ? '落款和日期' : '日期';
}
/** 正文开头又写了一遍标题或主送机关。这两样由字段填写，写进正文会在成品里出现两次。 */
function repeatedOpening(markdown, fields) {
  const plain = text => normal(text || '').replace(/^#+/,'').replace(/[\s：:]+/g,''), opening = markdown.split(/\r?\n/).map(plain).filter(Boolean).slice(0,2);
  return [['title','标题'],['addressee','主送机关']].filter(([key]) => plain(fields[key]) && opening.includes(plain(fields[key]))).map(([,label]) => label).join('和');
}
/** 正文里与字段重复的内容。只用通用说法，不带正文和字段的原话，可以直接交给助手去改。 */
export function bodyNotes({manifest,fields,bodyMarkdown,bodyLocked}) {
  if (!manifest.flow || bodyLocked || !bodyMarkdown) return [];
  const repeated = repeatedOpening(bodyMarkdown,fields), written = closingInBody(bodyMarkdown);
  return [repeated && '正文开头重复了'+repeated+'，请核对',written && '正文末尾疑似由助手写了'+written+'，请核对'].filter(Boolean);
}
/** 以前保存的模板里，必填字段可能只写在不再显示的页眉页脚里，填了也看不到。列出是哪几栏。 */
export function hiddenFields({manifest,bindings}, docx) {
  const files = readZip(docx), main = 'word/document.xml', shown = shownParts(files,parseXml(files.get(main)));
  return schema(manifest).filter(s => s.required && !bindings.anchors.some(a => a.key === s.key && (a.part === main || shown.has(a.part)))).map(s => s.label);
}
/** 生成后给用户看的内容提醒。只陈述事实，不替用户判断对错。 */
export function contentNotes({docType,manifest,fields,bodyMarkdown,bodyLocked,hidden = []}) {
  const notes = [], blank = blankClosing(manifest,fields).map(s => closing[s.key.toLowerCase()] || s.label);
  if (hidden.length) notes.push('「'+hidden.join('」「')+'」写在不会显示的页眉页脚里，成品里看不到。请在成品里手工补上，或重新导入单位的文件并升级这份模板');
  if (blank.length) notes.push('成品里'+blank.join('、')+'是空的');
  if (formal.test(String(docType || '').trim())) {
    const keys = new Set(schema(manifest).map(canonical));
    const absent = Object.keys(closing).filter(key => !keys.has(key)).map(key => closing[key]);
    if (absent.length) notes.push('模板里没有'+absent.join('、')+'的填写位置，请确认版式中已有固定文字或另行补充');
  }
  return [...notes,...bodyNotes({manifest,fields,bodyMarkdown,bodyLocked})];
}
