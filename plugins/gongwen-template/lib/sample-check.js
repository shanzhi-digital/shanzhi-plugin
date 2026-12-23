import { all, parseXml, walk, textOf } from './xml.js';
import { MAIN } from './blocks.js';
import { createFormatter } from './format.js';
import { renderDocument, sampleValueForSlot } from './ooxml-renderer.js';
import { readZip } from './zip.js';

const names = { left:'两端对齐', center:'居中', right:'居右', distribute:'分散对齐' };
const say = f => [names[f.align] || f.align,f.size+' 磅',f.bold ? '加粗' : ''].filter(Boolean).join('、');
const same = (a,b) => a.align === b.align && a.size === b.size && a.bold === b.bold;
const probe = '这是检查版式用的一段示例正文，内容没有实际含义。';
/**
 * 用正式写作的同一条路径生成一份示例稿，再读回来，看新写的内容会是什么样子。
 * 版式比对放回的是来样原来的段落，发现不了「新正文全部居中」一类的问题。
 */
export function checkSample(compiled, { blocks, docs }) {
  const fields = Object.fromEntries(compiled.manifest.fields.map(s => [s.key,sampleValueForSlot(s)]));
  const { docx } = renderDocument({...compiled,fields,bodyMarkdown:compiled.manifest.flow ? probe : ''}), files = readZip(docx);
  const made = createFormatter(parseXml(files.get('word/styles.xml') || '<w:styles xmlns:w="w"/>')), source = createFormatter(docs.get('word/styles.xml'));
  const paragraphs = all(parseXml(files.get(MAIN)),'w:p').map(node => ({ text:all(node,'w:t').map(textOf).join(''), node })), notes = [];
  if (compiled.manifest.flow) {
    // 按字数统计来样正文实际用得最多的样子，与挑选样板的办法无关。
    const votes = new Map();
    for (const b of blocks) if (b.disposition === 'FLOW' && b.text.trim().length >= 25) {
      const align = source.paragraph(b.node).align;
      for (const [key,count] of runVotes(b.node,source)) {
        const id = align+'|'+key;
        votes.set(id,(votes.get(id) || 0)+count);
      }
    }
    const most = [...votes].sort((a,b) => b[1]-a[1])[0], total = [...votes.values()].reduce((a,b) => a+b,0);
    const body = paragraphs.find(p => p.text.includes(probe));
    if (!body) notes.push('示例稿里没有找到正文，请不要保存这个模板');
    else if (most && most[1] > total*0.5) {
      const [align,size,bold] = most[0].split('|'), usual = {align,size:Number(size),bold:bold === 'true'}, now = made.paragraph(body.node);
      if (!same(now,usual)) notes.push('新写的正文会是「'+say(now)+'」，来样里多数正文是「'+say(usual)+'」');
    }
  }
  const title = blocks.find(b => b.part === MAIN && !b.box && b.disposition === 'FIELD' && b.slots.length === 1 && b.slots[0].key === 'title' && b.text.trim());
  if (title) {
    const usual = source.paragraph(title.node), now = paragraphs.find(p => p.text.includes(fields.title));
    if (!now) notes.push('示例稿里没有找到标题，请不要保存这个模板');
    else if (!same(made.paragraph(now.node),usual)) notes.push('新标题会是「'+say(made.paragraph(now.node))+'」，来样标题是「'+say(usual)+'」');
  }
  return notes;
}
function runVotes(p, formatter) {
  const votes = new Map();
  walk(p,(n,parents) => {
    if (n !== p && n.name === 'w:p') return false;
    if (n.name !== 'w:r') return;
    const text = all(n,'w:t').map(textOf).join('').trim();
    if (!text) return;
    // 单独成段计算这一小段文字的格式。
    const f = formatter.paragraph({ name:'w:p', attrs:{}, children:[...p.children.filter(c => c.name === 'w:pPr'),n] }), key = f.size+'|'+f.bold;
    votes.set(key,(votes.get(key) || 0)+text.length);
  });
  return votes;
}
