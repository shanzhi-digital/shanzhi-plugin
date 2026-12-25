import { crc32, deflateSync, inflateSync } from 'node:zlib';

// 图片文件里除了画面，还常带着作者、拍摄时间和地点、修改记录、缩略图。勾选保留的只是画面，其余的不能跟着模板上传。
// 只抄画面用得到的部分，不认识的一律不带。像素数据原样抄，不重新压缩。结构读不通时返回 null。

// 颜色配置里真正管颜色的标签，其余的是版权、描述、设备和各家软件自己写的内容。
const colour = /^(?:[rgbk]TRC|[rgb]XYZ|wtpt|bkpt|chad|A2B[0-3]|B2A[0-3]|D2B[0-3]|B2D[0-3]|gamt|lumi|chrm|cicp)$/;
/** 清空颜色配置里的文字，颜色数据和总长度不变。读不通的返回 null，由调用的地方整块不带。 */
function cleanProfile(b) {
  const count = b.length > 132 ? b.readUInt32BE(128) : 0, table = 132+count*12;
  if (!count || count > 100 || table > b.length || b.toString('latin1',36,40) !== 'acsp') return null;
  // 先全部清零，再把认得的抄回来，标签之间的空当也就不会藏东西。
  const out = Buffer.alloc(b.length);
  b.copy(out,0,0,table);
  // 设备厂商、型号、制作者和校验码。
  for (const [from,to] of [[48,56],[80,128]]) out.fill(0,from,to);
  const tags = Array.from({length:count},(_,i) => ({name:b.toString('latin1',132+i*12,136+i*12),from:b.readUInt32BE(136+i*12),size:b.readUInt32BE(140+i*12)}));
  if (tags.some(t => t.from < table || t.size < 8 || t.from+t.size > b.length)) return null;
  for (const {name,from,size} of tags) if (!colour.test(name)) {
    // 留下类型，内容是空的。多语言文字还要写明每条的长度，不然整份配置会被当成坏的。
    b.copy(out,from,from,from+4);
    if (b.toString('latin1',from,from+4) === 'mluc' && size >= 16) out.writeUInt32BE(12,from+12);
  }
  for (const {name,from,size} of tags) if (colour.test(name)) b.copy(out,from,from,from+size);
  return out;
}
// 画面、透明、颜色和动画。文字、时间、EXIF 和各家软件自己加的数据块不在其中。
const pngKept = new Set(['IHDR','PLTE','IDAT','IEND','tRNS','gAMA','cHRM','sRGB','iCCP','sBIT','bKGD','pHYs','hIST','cICP','mDCV','cLLI','acTL','fcTL','fdAT']);
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type,'latin1'),data]), head = Buffer.alloc(4), tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head,body,tail]);
}
function png(b) {
  if (b.subarray(0,8).toString('latin1') !== '\x89PNG\r\n\x1a\n') return null;
  const out = [b.subarray(0,8)], seen = new Set();
  for (let at = 8; at+12 <= b.length;) {
    const size = b.readUInt32BE(at), type = b.toString('latin1',at+4,at+8), end = at+12+size;
    if (end > b.length || !seen.size && type !== 'IHDR') return null;
    seen.add(type);
    if (type === 'iCCP') {
      // 颜色配置的名称可以随便写，换成固定的。
      const data = b.subarray(at+8,end-4), zero = data.indexOf(0);
      let profile = null;
      try { profile = zero >= 0 && cleanProfile(inflateSync(data.subarray(zero+2),{maxOutputLength:2**24})); } catch { /* 读不通的不带 */ }
      if (profile) out.push(pngChunk(type,Buffer.concat([Buffer.from('icc\0\0'),deflateSync(profile)])));
    } else if (pngKept.has(type)) out.push(b.subarray(at,end));
    if (type === 'IEND') return seen.has('IDAT') ? Buffer.concat(out) : null;
    at = end;
  }
  return null;
}

// 照片横竖靠这一项，去掉后有的软件会显示成躺倒的，单独写回去。
function orientation(data) {
  if (data.toString('latin1',0,6) !== 'Exif\0\0') return 0;
  const t = data.subarray(6), little = t.toString('latin1',0,2) === 'II', u16 = i => little ? t.readUInt16LE(i) : t.readUInt16BE(i), u32 = i => little ? t.readUInt32LE(i) : t.readUInt32BE(i);
  try {
    const dir = u32(4), count = u16(dir);
    for (let i = 0; i < count; i++) if (u16(dir+2+i*12) === 0x0112) return u16(dir+10+i*12);
  } catch { /* 写坏的拍摄信息，当作没有 */ }
  return 0;
}
function upright(value) {
  const b = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000000000000000000','hex');
  b.writeUInt16LE(value,28);
  return b;
}
function jpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out = [b.subarray(0,2)], profile = [];
  let at = 2, framed = false, scanned = false;
  while (at < b.length) {
    if (b[at] !== 0xff) return null;
    while (b[at+1] === 0xff) at++;
    const mark = b[at+1];
    if (mark === 0xd9) break;
    if (at+4 > b.length) return null;
    const end = at+2+b.readUInt16BE(at+2), data = b.subarray(at+4,end);
    if (end < at+4 || end > b.length) return null;
    const app = mark >= 0xe0 && mark <= 0xef, name = app ? data.toString('latin1',0,12) : '';
    if (mark === 0xe0 && name.startsWith('JFIF\0') && data.length >= 14) {
      // 开头这一段可以夹一张缩略图，只留前面的尺寸说明。
      const plain = Buffer.concat([Buffer.from([0xff,0xe0,0,16]),data.subarray(0,14)]);
      plain[16] = plain[17] = 0;
      out.push(plain);
    } else if (mark === 0xe1) {
      const turn = orientation(data);
      if (turn > 1 && turn < 9) out.push(upright(turn));
    } else if (mark === 0xe2 && name === 'ICC_PROFILE\0' && data.length > 14) {
      // 颜色配置可能分成几段，先占住位置，凑齐以后一起清理。
      profile.push({place:out.push(null)-1,order:data[12],head:b.subarray(at,at+18),data:data.subarray(14)});
    } else if (mark === 0xee && name.startsWith('Adobe') || !app && mark !== 0xfe) out.push(b.subarray(at,end));
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4,0xc8,0xcc].includes(mark)) framed = true;
    at = end;
    if (mark !== 0xda) continue;
    // 画面数据里的 FF 后面跟着 00 或重新同步的标记，遇到别的才是下一段。
    scanned = true;
    let next = at;
    for (;;) {
      next = b.indexOf(0xff,next);
      if (next < 0 || next+1 >= b.length) next = b.length;
      if (next === b.length || !(b[next+1] === 0 || b[next+1] >= 0xd0 && b[next+1] <= 0xd7 || b[next+1] === 0xff)) break;
      next += b[next+1] === 0xff ? 1 : 2;
    }
    out.push(b.subarray(at,next));
    at = next;
  }
  if (!framed || !scanned) return null;
  const parts = profile.sort((a,b) => a.order-b.order), clean = parts.length > 0 && cleanProfile(Buffer.concat(parts.map(p => p.data)));
  let from = 0;
  for (const {place,head,data} of parts) if (clean) out[place] = Buffer.concat([head,clean.subarray(from,from += data.length)]);
  // 末尾少了结束标记的照样能显示，补上。
  return Buffer.concat([...out.filter(Boolean),Buffer.from([0xff,0xd9])]);
}

function gif(b) {
  if (!/^GIF8[79]a$/.test(b.toString('latin1',0,6)) || b.length < 14) return null;
  const table = flags => flags & 0x80 ? 3*2**((flags & 7)+1) : 0;
  let at = 13+table(b[10]), drawn = false;
  const out = [b.subarray(0,at)];
  // 一串小段，每段前面写着长度，零表示结束。
  const blocks = i => { while (b[i]) i += b[i]+1; return b[i] === 0 ? i+1 : -1; };
  while (at < b.length) {
    const kind = b[at];
    if (kind === 0x3b) return drawn ? Buffer.concat([...out,Buffer.from([0x3b])]) : null;
    if (kind !== 0x2c && kind !== 0x21) return null;
    const end = blocks(kind === 0x2c ? at+11+table(b[at+9]) : at+2);
    if (end < 0) return null;
    // 扩展块只留透明和延时、循环播放次数。
    const label = b[at+1], loop = label === 0xff && /^(?:NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(b.toString('latin1',at+3,at+14));
    if (kind === 0x2c) drawn = true;
    if (kind === 0x2c || label === 0xf9 || loop) out.push(b.subarray(at,end));
    at = end;
  }
  return drawn ? Buffer.concat([...out,Buffer.from([0x3b])]) : null;
}

function bmp(b) {
  if (b.toString('latin1',0,2) !== 'BM' || b.length < 30) return null;
  const from = b.readUInt32LE(10), head = b.readUInt32LE(14), old = head === 12;
  if (!old && (head < 40 || head > 124) || 14+head > from || from >= b.length) return null;
  const width = old ? b.readUInt16LE(18) : b.readInt32LE(18), height = old ? b.readUInt16LE(20) : Math.abs(b.readInt32LE(22));
  const bits = b.readUInt16LE(old ? 24 : 28), method = old ? 0 : b.readUInt32LE(30), packed = method === 1 || method === 2;
  if (!(width > 0 && height > 0) || ![1,4,8,16,24,32].includes(bits) || !packed && ![0,3,6].includes(method)) return null;
  const size = packed ? b.readUInt32LE(34) : Math.floor((width*bits+31)/32)*4*height;
  if (!size || from+size > b.length) return null;
  // 画面前后的空当里也能藏东西：前面除了调色板都清零，后面的不要。
  const out = Buffer.from(b.subarray(0,from+size)), colours = old ? 0 : b.readUInt32LE(46), used = bits > 8 ? colours : colours || 2**bits;
  const palette = 14+head+(head === 40 && method === 3 ? 12 : head === 40 && method === 6 ? 16 : 0)+used*(old ? 3 : 4);
  if (palette < from) out.fill(0,palette,from);
  out.writeUInt32LE(out.length,2);
  out.fill(0,6,10);
  // 新版的头里可以写颜色配置文件在哪个文件夹，改成标准颜色。
  if (head >= 108 && [0x4c494e4b,0x4d424544].includes(out.readUInt32LE(70))) out.writeUInt32LE(0x73524742,70);
  if (head === 124) out.fill(0,126,138);
  return out;
}

/** 按开头几个字节认图片格式，不看扩展名。 */
export function imageKind(bytes) {
  const head = Buffer.from(bytes.subarray(0,8)).toString('latin1');
  return head === '\x89PNG\r\n\x1a\n' ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpeg' : head.startsWith('GIF8') ? 'gif' : head.startsWith('BM') ? 'bmp' : '';
}
const readers = { png, jpg:jpeg, jpeg, gif, bmp };
/** 只留画面，去掉图片自带的作者、时间、地点、说明和缩略图。读不通的返回 null。 */
export function cleanImage(bytes, format) {
  try { return readers[format]?.(Buffer.from(bytes)) ?? null; } catch { return null; }
}
