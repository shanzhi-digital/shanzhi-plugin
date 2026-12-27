import { inflateSync } from 'node:zlib';
import { setProp } from './adjust.js';
import { MAIN } from './blocks.js';
import { sha256 } from './common.js';
import { createFormatter } from './format.js';
import { packageGraphics } from './ooxml-compiler.js';
import { missingPosition } from './graphics.js';
import { story } from './ooxml-parser.js';
import { TYPES } from './package.js';
import { lookAt } from './paint.js';
import { all, child, el, parseXml, serializeXml, txt } from './xml.js';
import { readZip, writeZip } from './zip.js';

// 用小智办公自带的 LibreOffice 引擎（ctx.officeKit）在本机渲染，量出每样东西在哪一页的什么位置。
// 引擎的字体和分页与 Word/WPS 不完全相同，所以只比较同一台机器上的渲染结果，不判断绝对位置。
const DPI = 120, TIMEOUT = 20000;
// 像素要装得下 A2 大小的纸，来样里真有比 A3 还大的。引擎自己最多给到一千六百多万。
const LIMIT = { images:8, pixels:6e6, dimension:8192, bytes:16*1024*1024 };
export const DAMAGED = '模板里的红线或文本框缺少位置信息，成品中可能错位。请核对单位原始文件；如果模板是用旧版插件保存的，请重新导入一次。';
export const isDamaged = docx => packageGraphics(docx).some(missingPosition);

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

// 新一节的页码是单是双，和它落在第几张纸对不上时，引擎先补一张空白页，后面的正文只排一页就停了，转图会少画后面几页。
// 对不对得上要排完才知道，所以后面的节只要自己定了页码就算。
export const skipsPages = main => all(main,'w:sectPr').slice(1).some(s =>
  child(s,'w:pgNumType')?.attrs['w:start'] != null || /^(?:odd|even)Page$/.test(child(s,'w:type')?.attrs['w:val']));
// 一层设置里四边的缩进，每边是 [按字数写的, 按磅值写的]。悬挂就是首行往回退，记成负的。
const sides = ({ attrs = {} } = {}) => {
  const read = (...keys) => { const key = keys.find(k => attrs['w:'+k] !== undefined); return key && (Number(attrs['w:'+key]) || 0); }, back = (hanging, first) => hanging === undefined ? first : -hanging;
  return { left:[read('leftChars','startChars'),read('left','start')], right:[read('rightChars','endChars'),read('right','end')], first:[back(read('hangingChars'),read('firstLineChars')),back(read('hanging'),read('firstLine'))] };
};
/**
 * 按字数写的缩进换成磅值。引擎一律按段落样式的字号换算，写着三号字、样式是五号的，会偏出去一大截。
 * Word 是首行和悬挂按这一段自己的字号，左右按正文样式的字号，左缩进里含着悬挂：来样里两样都写的两万多段，存的磅值都对得上。
 * 磅值差不多的用磅值，它连字距也算进去了；差得多的是没更新的旧数，以字数为准，Word 自带的「日期」样式就写着 25 个字、100 磅值。
 */
function inPoints(files, doc) {
  const sheet = parseXml(files.get('word/styles.xml') || '<w:styles xmlns:w="w"/>'), { paragraph, styleSize } = createFormatter(sheet), styles = new Map(all(sheet,'w:style').map(n => [n.attrs['w:styleId'],n]));
  const normal = [...styles].find(([,n]) => n.attrs['w:type'] === 'paragraph' && ['1','true'].includes(n.attrs['w:default']))?.[0], base = styleSize(el('w:p')), chains = new Map();
  const chain = id => {
    if (!chains.has(id)) { const list = []; for (let n = styles.get(id); n && !list.includes(n) && list.length < 50; n = styles.get(child(n,'w:basedOn')?.attrs['w:val'])) list.unshift(n); chains.set(id,list.map(n => child(child(n,'w:pPr'),'w:ind')).filter(Boolean).map(sides)); }
    return chains.get(id);
  };
  let changed = false;
  for (const p of all(doc,'w:p')) {
    const props = child(p,'w:pPr'), ind = child(props,'w:ind'), levels = [...chain(child(props,'w:pStyle')?.attrs['w:val'] || normal),sides(ind ?? {})];
    const last = (side, i) => levels.findLast(l => l[side][i] !== undefined), chars = side => last(side,0)?.[side][0];
    if (!['left','right','first'].some(chars)) continue;
    const near = (want, was) => was !== undefined && Math.abs(was-want) <= Math.max(40,Math.abs(want)*0.15) ? was : Math.round(want), twips = side => last(side,0)[side][1];
    const first = chars('first') ? near(chars('first')*paragraph(p).size/5,twips('first')) : last('first',1)?.first[1] ?? 0, attrs = {...ind?.attrs};
    const put = (name, value, ...others) => { for (const key of [name,...others]) { delete attrs['w:'+key]; delete attrs['w:'+key+'Chars']; } attrs['w:'+name] = String(value); attrs['w:'+name+'Chars'] = '0'; };
    if (chars('left')) put('left',near(chars('left')*base/5+Math.max(0,-first),twips('left')),'start');
    if (chars('right')) put('right',near(chars('right')*base/5,twips('right')),'end');
    // 样式里写的是另一种的，也要写 0 盖住。
    if (chars('first')) { put(first < 0 ? 'hanging' : 'firstLine',Math.abs(first),first < 0 ? 'firstLine' : 'hanging'); attrs[first < 0 ? 'w:firstLineChars' : 'w:hangingChars'] = '0'; }
    setProp(p,el('w:ind',attrs));
    changed = true;
  }
  return changed;
}
/**
 * 拿去画的那一份，来样、试写稿和成品都从这里过，绕开引擎和 Word 不一样的地方，两边才是同一把尺子。原文件不动。
 * 会少画几页的，补上统计信息里的「段落数」，引擎见到这一项就会全部排完，写几都一样，不影响正文和页码；按字数写的缩进换成磅值。
 */
function forEngine(docx) {
  const files = readZip(docx), kind = 'extended-properties', part = 'docProps/app.xml', office = 'http://schemas.openxmlformats.org/officeDocument/2006/', chars = data => /Chars="-?[1-9]/.test(data);
  const indented = chars(files.get('word/styles.xml')), main = parseXml(files.get(MAIN));
  let changed = false;
  for (const [name,data] of files) if (story.test(name) && (indented || chars(data))) {
    const doc = name === MAIN ? main : parseXml(data);
    if (inPoints(files,doc)) { files.set(name,serializeXml(doc)); changed = true; }
  }
  if (!skipsPages(main)) return changed ? writeZip(files) : docx;
  const put = (name, root, node, old) => {
    const doc = parseXml(files.get(name)), list = child(doc,root);
    list.children = [...list.children.filter(n => !old(n.attrs || {})),node];
    files.set(name,serializeXml(doc));
  };
  put(TYPES,'Types',el('Override',{ PartName:'/'+part, ContentType:'application/vnd.openxmlformats-officedocument.'+kind+'+xml' }),a => a.PartName === '/'+part);
  put('_rels/.rels','Relationships',el('Relationship',{ Id:'gwtStats', Type:office+'relationships/'+kind, Target:part }),a => a.Type?.endsWith('/'+kind));
  files.set(part,serializeXml(el('Properties',{ xmlns:office+kind },[el('Paragraphs',{},[txt('1')])])));
  return writeZip(files);
}
/**
 * 渲染并量出位置。引擎不可用、超时、几次结果不一致时返回 null，表示没查成，不影响导入和生成。
 */
export function createLayoutChecker(ctx, options = {}) {
  const measured = new Map();
  let round = 0;
  async function render(kit, docx, signal, long) {
    // 小智办公按内容和参数留着最近几份结果。每一遍的上限差一个字节，逼它真的重画，不然「再量一遍」拿到的还是上次那张图。
    const version = sha256(docx), maxBytes = LIMIT.bytes-(round++%4096);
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
      Promise.resolve(kit.renderImages({ extension:'docx', dpi:DPI, source, maxImages:LIMIT.images,
        maxPixels:LIMIT.pixels, maxDimension:LIMIT.dimension, maxBytes, ...(pages ? {pages} : {}) },signal)).then(resolve,reject);
    });
    const measure = async (result, pages) => {
      need(Array.isArray(result?.images) && result.images.length && result.images.length <= LIMIT.images);
      const found = [];
      for (const [i,image] of result.images.entries()) {
        // 逐页让出主线程，避免几页连续占用。
        await new Promise(resolve => setImmediate(resolve));
        signal.throwIfAborted();
        found.push({page:pages ? pages[i] : i+1,...lookAt(decodePng(image.png))});
      }
      return found;
    };
    try {
      // 不指定页码就画全部页，页数超过上限时引擎报错。太长的只看头两页和末两页。
      const every = async () => { const pages = await measure(await request()); return { count:pages.length, pages }; };
      if (!long) try { return await every(); } catch (error) { if (error?.code !== 'output-too-large') throw error; }
      let front;
      // 字多却只有一页的，没有第二页可画。
      try { front = await request([1,2]); } catch (error) { if (long && error?.code === 'invalid-request') return await every(); throw error; }
      const count = front.pageCount, tail = [count-1,count].filter(n => n > 2), pages = await measure(front,[1,2]);
      need(Number.isSafeInteger(count) && count > 1);
      return { count, pages:tail.length ? [...pages,...await measure(await request(tail),tail)] : pages };
    } finally { bytes = null; }
  }
  async function once(docx, signal, long) {
    const kit = ctx.get('officeKit');
    if (typeof kit?.renderImages !== 'function') return null;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(Error('版式检查超时')),options.layoutTimeoutMs ?? TIMEOUT);
    try { return await render(kit,docx,AbortSignal.any([timeout.signal,...(signal ? [signal] : [])]),long); }
    catch { return timeout.signal.aborted ? 'timeout' : null; }
    finally {
      clearTimeout(timer);
      timeout.abort(Error('版式检查已结束'));
    }
  }
  /**
   * 量一份文档，按内容缓存数字，与账号和模板无关。引擎偶尔漏画页脚，sure 为真时要有两次一模一样才算数，
   * 最多量三次；一直不一样就是没查成，不能拿其中一次当结论。
   */
  async function measure(docx, signal, { sure = false, long = false } = {}) {
    const key = sha256(docx), known = measured.get(key);
    if (known && (known.sure || !sure)) return known.look;
    if (typeof ctx.get('officeKit')?.renderImages !== 'function') return null;
    const seen = known ? [JSON.stringify(known.look)] : [];
    let look = null, sheet;
    try { sheet = forEngine(docx); } catch { return null; }
    for (let i = 0; i < 3 && !look && !signal?.aborted; i++) {
      const now = await once(sheet,signal,long);
      if (now === 'timeout' || typeof ctx.get('officeKit')?.renderImages !== 'function') break;
      // 出错时稍等再试，超时说明引擎卡住，不再等。
      if (!now) { if (!sure) break; await new Promise(resolve => setTimeout(resolve,options.layoutRetryMs ?? 1000)); continue; }
      const text = JSON.stringify(now);
      if (!sure || seen.includes(text)) look = now;
      seen.push(text);
    }
    if (!look || signal?.aborted) return null;
    measured.set(key,{look,sure});
    if (measured.size > 20) measured.delete(measured.keys().next().value);
    return look;
  }
  return { measure, clear:() => measured.clear() };
}
