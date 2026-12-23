import { inflateSync } from 'node:zlib';
import { sha256 } from './common.js';
import { sampleValueForSlot, renderDocument } from './ooxml-renderer.js';
import { packageGraphics, setText } from './ooxml-compiler.js';
import { fieldSpans } from './adjust.js';
import { logical, pageNumber, story, token } from './ooxml-parser.js';
import { missingPosition, withoutGraphics } from './graphics.js';
import { readZip, writeZip } from './zip.js';
import { all, child, lift, parseXml, serializeXml, textOf, walk } from './xml.js';

// 用小智办公自带的 LibreOffice 引擎（ctx.officeKit）在本机渲染前两页，量出红线和页码的位置再比对。
// 引擎的字体和分页与 Word/WPS 不完全相同，所以只比较同一台机器上的两次渲染结果，不判断绝对位置。
const DPI = 120, MM = 25.4 / DPI, TIMEOUT = 20000;
const LINE_TOLERANCE = 2;
const LIMIT = { images:2, pixels:4e6, dimension:8192, bytes:16*1024*1024 };
export const DAMAGED = '模板里的红线或文本框缺少位置信息，成品中可能错位。请核对单位原始文件；如果模板是用旧版插件保存的，请重新导入一次。';

const signature = Buffer.from('89504e470d0a1a0a','hex');
const need = ok => { if (!ok) throw Error('PNG 无效或超出限制'); };
/** 解码 8 位非隔行 PNG，透明处按白纸合成，返回 RGB 像素。格式不对或过大时抛错。 */
export function decodePng(input) {
  const png = Buffer.isBuffer(input) ? input : Buffer.from(input);
  need(png.length <= LIMIT.bytes && png.length > 45 && png.subarray(0,8).equals(signature));
  const parts = [];
  let header, ended = false;
  for (let i = 8; i < png.length && !ended;) {
    need(i+12 <= png.length);
    const size = png.readUInt32BE(i), type = png.toString('latin1',i+4,i+8);
    need(i+12+size <= png.length);
    const data = png.subarray(i+8,i+8+size);
    if (type === 'IHDR') { need(!header && size === 13); header = data; }
    else if (type === 'IDAT') { need(header); parts.push(data); }
    else if (type === 'tRNS') need(header[9] > 3);
    else if (type === 'IEND') ended = true;
    i += size+12;
  }
  need(header && ended && parts.length);
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4), channels = {0:1,2:3,4:2,6:4}[header[9]];
  need(header[8] === 8 && channels && !header[10] && !header[11] && !header[12]);
  need(width && height && width <= LIMIT.dimension && height <= LIMIT.dimension && width*height <= LIMIT.pixels);
  const stride = width*channels, raw = inflateSync(Buffer.concat(parts),{maxOutputLength:(stride+1)*height});
  need(raw.length === (stride+1)*height);
  let above = new Uint8Array(stride), line = new Uint8Array(stride);
  const rgb = new Uint8Array(width*height*3), gray = channels < 3, alpha = channels % 2 === 0;
  for (let y = 0, at = 0, out = 0; y < height; y++) {
    const filter = raw[at++];
    need(filter <= 4);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? line[x-channels] : 0, up = above[x], corner = x >= channels ? above[x-channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left+up) >> 1;
      else if (filter === 4) {
        const p = left+up-corner, a = Math.abs(p-left), b = Math.abs(p-up), c = Math.abs(p-corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      line[x] = raw[at++]+add;
    }
    for (let x = 0; x < stride; x += channels) {
      const a = alpha ? line[x+channels-1] : 255;
      for (let c = 0; c < 3; c++) {
        const v = line[gray ? x : x+c];
        rgb[out++] = a === 255 ? v : Math.round((v*a+255*(255-a))/255);
      }
    }
    [above,line] = [line,above];
  }
  return { width,height,rgb };
}

/** 量出一页里的红色横线，以及页面最下方那行短文字（页码）偏左、居中还是偏右。 */
export function measurePage({width,height,rgb}) {
  const at = (x,y) => (y*width+x)*3;
  const lines = [];
  for (let y = 0; y < height; y++) {
    let start = -1, last = -1, left = 0, right = -1;
    for (let x = 0, i = at(0,y); x < width; x++, i += 3) {
      const r = rgb[i];
      if (r <= 150 || r-rgb[i+1] <= 60 || r-rgb[i+2] <= 60) continue;
      if (last < 0 || x-last > 3) start = x;
      last = x;
      if (last-start > right-left) { left = start; right = last; }
    }
    if (right-left < width*0.35) continue;
    const previous = lines.at(-1);
    if (previous && y-previous.bottom <= 2) previous.bottom = y;
    else lines.push({top:y,bottom:y,left,right});
  }
  const ink = (x,y) => {
    if (y < 0 || y >= height) return false;
    const i = at(x,y);
    return rgb[i] < 150 || rgb[i+1] < 150 || rgb[i+2] < 150;
  };
  // 线的上下两侧在同一列都有笔画，说明文字被线穿过。竖向表格线只有一两列，不计入。
  for (const line of lines) {
    let crossed = 0;
    for (let x = line.left; x <= line.right; x++) {
      if ((ink(x,line.top-2) || ink(x,line.top-3)) && (ink(x,line.bottom+2) || ink(x,line.bottom+3))) crossed++;
    }
    line.crossed = crossed*MM >= 2;
  }
  let foot = null, blank = 0;
  for (let y = height-1; y > height*0.84; y--) {
    let left = -1, right = -1;
    for (let x = 0, i = at(0,y); x < width; x++, i += 3) {
      if (rgb[i] < 130 && rgb[i+1] < 130 && rgb[i+2] < 130) { if (left < 0) left = x; right = x; }
    }
    if (left < 0) { if (foot && ++blank*MM > 2) break; continue; }
    blank = 0;
    foot = foot ? {left:Math.min(foot.left,left),right:Math.max(foot.right,right)} : {left,right};
  }
  let number = null;
  if (foot && foot.right-foot.left < width*0.3) {
    const center = (foot.left+foot.right)/2/width;
    number = center < 0.42 ? '左侧' : center > 0.58 ? '右侧' : '居中';
  }
  return { lines:lines.map(({top,bottom,crossed}) => ({y:Math.round((top+bottom)*5*MM)/10,crossed})), number };
}
// 红线自上而下按顺序配对，条数不同时跳过代价最小的，不让一条线抢走下一条的位置。
function pairLines(expected, actual) {
  const memo = new Map();
  function best(i, j) {
    if (i === expected.length) return { cost:(actual.length-j)*1000, pairs:[] };
    if (j === actual.length) return { cost:(expected.length-i)*1000, pairs:[] };
    const key = i+','+j;
    if (memo.has(key)) return memo.get(key);
    const match = best(i+1,j+1), skipExpected = best(i+1,j), skipActual = best(i,j+1);
    const options = [
      { cost:match.cost+Math.abs(expected[i].y-actual[j].y), pairs:[[expected[i],actual[j]],...match.pairs] },
      { cost:skipExpected.cost+1000, pairs:skipExpected.pairs },{ cost:skipActual.cost+1000, pairs:skipActual.pairs }];
    const result = options.reduce((a,b) => b.cost < a.cost ? b : a);
    memo.set(key,result);
    return result;
  }
  return best(0,0).pairs;
}
/**
 * 比对两次渲染的结果。issues 是给用户看的问题，checked 是实际比过的项目。
 * 正文内容不同时后续页的红线会随正文移动，这时只比第一页的红线，用 firstPageLines 指明。
 * 文档本来没有页码时 numbered 为 false，免得把页底的正文当成页码。
 */
export function compareLayout(expected, actual, { firstPageLines = false, numbered = true } = {}) {
  const issues = [], checked = [];
  for (const [i,page] of expected.entries()) {
    const name = '第 '+(i+1)+' 页', other = actual[i];
    if (!other) continue;
    const comparable = i === 0 || !firstPageLines, many = page.lines.length+other.lines.length > 200;
    if (comparable && many) issues.push(name+'红线太多，没有自动比对');
    if (comparable && !many) {
      const pairs = pairLines(page.lines,other.lines);
      if (page.lines.length) checked.push(name+'红线');
      const offsets = pairs.map(([a,b]) => b.y-a.y).filter(offset => Math.abs(offset) > LINE_TOLERANCE);
      const crossed = pairs.filter(([a,b]) => b.crossed && !a.crossed).length;
      if (offsets.length > 3) issues.push(name+'有 '+offsets.length+' 条红线偏移，最多约 '+Math.round(Math.max(...offsets.map(Math.abs)))+' 毫米');
      else for (const offset of offsets) issues.push(name+'红线偏'+(offset < 0 ? '上' : '下')+'约 '+Math.round(Math.abs(offset))+' 毫米');
      if (crossed) issues.push(name+(crossed > 1 ? '有 '+crossed+' 条红线压到文字' : '红线压到文字'));
      if (page.lines.length > pairs.length) issues.push(name+'缺少 '+(page.lines.length-pairs.length)+' 条红线');
      if (other.lines.length > pairs.length) issues.push(name+'多出 '+(other.lines.length-pairs.length)+' 条红线');
    }
    if (page.number && numbered) {
      checked.push(name+'页码');
      if (!other.number) issues.push(name+'没有找到页码');
      else if (page.number !== other.number) issues.push(name+'页码应在'+page.number+'，现在在'+other.number);
    }
  }
  return { issues,checked };
}
/**
 * 版式检查。引擎缺失、超时或出错时返回 null，表示没有检查，不影响导入和生成。
 */
export function createLayoutChecker(ctx, options = {}) {
  const measured = new Map(), single = new Set();
  async function render(kit, docx, signal) {
    const version = sha256(docx);
    let bytes = docx;
    signal.addEventListener('abort',() => { bytes = null; },{once:true});
    const source = { key:JSON.stringify(['gongwen-template',version]), version, bytes:docx.length, async read() {
      // 已取消或超时的请求不能再读到文档内容。
      if (!bytes || signal.aborted) throw signal.reason ?? Error('已取消');
      return { bytes,version };
    } };
    const request = pages => new Promise((resolve,reject) => {
      if (signal.aborted) return reject(signal.reason);
      // 引擎可能不理会取消信号，到时间就不再等它。
      signal.addEventListener('abort',() => reject(signal.reason),{once:true});
      Promise.resolve(kit.renderImages({ extension:'docx', dpi:DPI, pages, source, maxImages:LIMIT.images,
        maxPixels:LIMIT.pixels, maxDimension:LIMIT.dimension, maxBytes:LIMIT.bytes },signal)).then(resolve,reject);
    });
    try {
      let result;
      try { result = await request(single.has(version) ? [1] : [1,2]); }
      catch (error) {
        if (error?.code !== 'invalid-request' || single.has(version)) throw error;
        result = await request([1]);
        // 只有一页的文档，再量时不用先试第二页。
        single.add(version);
        if (single.size > 50) single.delete(single.values().next().value);
      }
      const pages = [];
      if (!Array.isArray(result?.images) || !result.images.length || result.images.length > LIMIT.images) return null;
      for (const image of result.images) {
        // 逐页让出主线程，避免两页连续占用。
        await new Promise(resolve => setImmediate(resolve));
        signal.throwIfAborted();
        pages.push(measurePage(decodePng(image.png)));
      }
      return pages;
    } finally { bytes = null; }
  }
  async function once(docx, signal) {
    const kit = ctx.get('officeKit');
    if (typeof kit?.renderImages !== 'function') return null;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(Error('版式检查超时')),options.layoutTimeoutMs ?? TIMEOUT);
    try { return await render(kit,docx,AbortSignal.any([timeout.signal,...(signal ? [signal] : [])])); }
    catch { return timeout.signal.aborted ? 'timeout' : null; }
    finally {
      clearTimeout(timer);
      timeout.abort(Error('版式检查已结束'));
    }
  }
  // 引擎偶尔漏画页脚，需要确认时最多量三次，取前后一致的结果。出错时稍等再试，超时说明引擎卡住，不再等。
  async function steady(docx, signal, first) {
    const seen = first ? [JSON.stringify(first)] : [];
    for (let i = 0; i < 3 && !signal?.aborted; i++) {
      const pages = await once(docx,signal);
      if (pages === 'timeout' || typeof ctx.get('officeKit')?.renderImages !== 'function') break;
      if (!pages) {
        await new Promise(resolve => setTimeout(resolve,options.layoutRetryMs ?? 1000));
        continue;
      }
      const text = JSON.stringify(pages);
      if (seen.includes(text)) return pages;
      seen.push(text);
    }
    return seen.length ? JSON.parse(seen.at(-1)) : null;
  }
  // 按文档内容缓存测量数字。内容相同结果就相同，与账号和模板无关。
  async function measure(docx, signal, { cache = false, sure = false } = {}) {
    const key = cache && sha256(docx), known = key && measured.get(key);
    if (known && (known.sure || !sure)) return known.pages;
    const pages = sure ? await steady(docx,signal,known?.pages) : await once(docx,signal);
    if (!Array.isArray(pages) || signal?.aborted) return null;
    if (key) {
      measured.set(key,{pages,sure});
      if (measured.size > 20) measured.delete(measured.keys().next().value);
    }
    return pages;
  }
  /** 比对两份文档。expected 和 actual 按需测量，比出问题时各自再确认一遍，避免把引擎的偶发漏画当成错位。 */
  async function compare(expected, actual, rest = {}) {
    let pages = await Promise.all([expected(false),actual(false)]), result = verdict(...pages,rest);
    if (pages.every(Boolean) && compareLayout(...pages,rest).issues.length) {
      pages = await Promise.all([expected(true),actual(true)]);
      if (pages.every(Boolean)) result = verdict(...pages,rest);
    }
    return result;
  }
  function verdict(expected, actual, { damaged = false, notes = [], removed = false, ...rest } = {}) {
    const compared = expected && actual ? compareLayout(expected,actual,rest) : null;
    const issues = [...(damaged ? [DAMAGED] : []),...notes,...(compared?.issues || [])], checked = compared?.checked || [];
    if (removed && compared?.issues.length) issues.push('有段落设为清除，后面的内容会上移，上述位置变化可能由此引起');
    return { status:issues.length ? 'review' : !compared ? 'unchecked' : checked.length ? 'ok' : 'none', issues, checked };
  }
  return { measure, compare, verdict, clear:() => measured.clear() };
}
/** 页脚里有没有页码。只量页面底部，页眉里的页码不在比对范围内。 */
export function hasPageNumber(bytes) {
  for (const [part,data] of readZip(bytes)) {
    if (!/^word\/footer\d*\.xml$/.test(part)) continue;
    const doc = parseXml(data);
    const simple = all(doc,'w:fldSimple').some(n => /^\s*PAGE\b/i.test(n.attrs['w:instr'] || ''));
    // Word 可能把一条指令拆在几个 run 里。
    const split = all(doc,'w:p').some(p => /(?:^|[^A-Z])PAGE(?![A-Z])/i.test(all(p,'w:instrText').map(textOf).join('')));
    if (simple || split || all(doc,'w:p').some(node => pageNumber({node,text:logical(node),slots:[]}))) return true;
  }
  return false;
}
export const isDamaged = docx => packageGraphics(docx).some(missingPosition);

/**
 * 去掉来样的内容控件外壳，文字和格式不变。母版本来就不带控件，而引擎会把控件旁边的浮动表格排到别处，
 * Word 和 WPS 不会，所以先去壳再比。
 */
export function withoutControls(bytes) {
  const files = readZip(bytes);
  for (const [part,data] of files) {
    if (!story.test(part) || !data.includes('<w:sdt')) continue;
    const doc = parseXml(data);
    const open = n => n.name === 'w:sdt' ? (child(n,'w:sdtContent') ? lift(n,lift(child(n,'w:sdtContent'))) : []).flatMap(open) : [n];
    walk(doc,n => { if (n.children) n.children = n.children.flatMap(open); });
    files.set(part,serializeXml({...doc,children:doc.children.filter(n => n.attrs)}));
  }
  return writeZip(files);
}
/** 用示例内容生成成稿，作为判断成品红线位置的参照。 */
export function sampleDocument(template) {
  const fields = Object.fromEntries(template.manifest.fields.filter(s => s.required).map(s => [s.key,sampleValueForSlot(s)]));
  return renderDocument({...template,fields,bodyMarkdown:template.manifest.flow ? '示例正文第一段。\n示例正文第二段。' : ''}).docx;
}
/**
 * 把来样自己的内容按原位置填回母版，得到应与来样版式一致的文档。只在本机渲染，不保存也不上传。
 * 正文直接放回清理后的原段落，不经过标题和编号的重新排版。
 */
export function refill(compiled, blocks) {
  // 带分节符的空段落本来就留在母版里，不再放回一次。有文字的照常放回，分节符已经挪到后面的空段落。
  const originals = new Map(), flow = blocks.filter(b => b.disposition === 'FLOW' && (b.text.trim() || !all(b.node,'w:sectPr').length));
  for (const b of blocks) if (b.disposition === 'FIELD') for (const s of fieldSpans(b)) {
    const key = b.part+':'+s.key;
    originals.set(key,[...(originals.get(key) || []),b.text.slice(s.start,s.end)]);
  }
  const files = readZip(compiled.cleanDocx);
  for (const [part,data] of files) {
    if (!story.test(part)) continue;
    const doc = parseXml(data);
    walk(doc,n => {
      if (!n.children) return;
      n.children = n.children.flatMap(p => {
        if (p.name !== 'w:p' || !p.children.some(r => r.name === 'w:r' && textOf(child(r,'w:t')) === token('BODY_FLOW'))) return [p];
        const lines = p.children.filter(r => r.name === 'w:r' && !child(r,'w:t'));
        return flow.map((b,i) => {
          const copy = withoutGraphics(b.node), props = child(copy,'w:pPr');
          if (props) props.children = props.children.filter(x => x.name !== 'w:sectPr');
          if (!i) copy.children.splice(copy.children.findIndex(x => x.name === 'w:pPr')+1,0,...lines);
          return copy;
        });
      });
    });
    walk(doc,n => {
      if (n.name !== 'w:t' || !textOf(n).includes('⟦GWT:')) return;
      setText(n,textOf(n).replace(/⟦GWT:(\w+)⟧/g,(_,key) => originals.get(part+':'+key)?.shift() ?? ''));
    });
    files.set(part,serializeXml(doc));
  }
  return writeZip(files);
}
