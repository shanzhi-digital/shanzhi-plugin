import { constants, crc32, deflateSync, inflateSync } from 'node:zlib';

// 图片文件里除了画面，还常带着作者、拍摄时间和地点、修改记录、缩略图。勾选保留的只是画面，其余的不能跟着模板上传。
// 只抄画面用得到的部分，不认识的一律不带。像素数据原样抄，不重新压缩。结构读不通时返回 null。

// 颜色配置重新写一份：只抄管颜色的几样，每一样都照规定的类型读，长度正好、数值在颜色该有的范围里才算读得通。有一样读不通，整份配置不带。
// 说明和版权规范里要有，写成固定的几个字。
const colour = /^(?:[rgbk]TRC|[rgb]XYZ|wtpt|bkpt|chad|A2B[0-3]|B2A[0-3]|gamt)$/;
const fixed = (b, at, count, most) => Array.from({length:count},(_,i) => b.readInt32BE(at+i*4)/65536).every(x => Math.abs(x) <= most);
/** 一种颜色标签占多少字节。类型不对、数值不像颜色的返回 0。 */
function colourSize(b) {
  const type = b.length >= 12 ? b.toString('latin1',0,4) : '', count = type && b.readUInt32BE(8);
  if (type === 'XYZ ') return b.length >= 20 && fixed(b,8,3,2) ? 20 : 0;
  if (type === 'sf32') return b.length >= 44 && fixed(b,8,9,4) ? 44 : 0;
  if (type === 'para') { const size = 12+[1,3,4,5,7][b.readUInt16BE(8)]*4; return size <= b.length && !b.readUInt16BE(10) && fixed(b,12,(size-12)/4,32) ? size : 0; }
  if (type === 'curv') {
    if (count > 8192 || 12+count*2 > b.length) return 0;
    const line = Array.from({length:count},(_,i) => b.readUInt16BE(12+i*2)), up = line.every((v,i) => !i || v >= line[i-1]), down = line.every((v,i) => !i || v <= line[i-1]);
    return count < 2 || up || down ? 12+count*2 : 0;
  }
  if (type !== 'mft1' && type !== 'mft2' || b.length < 52 || !fixed(b,12,9,4)) return 0;
  const [from,to,grid] = b.subarray(8,11), wide = type === 'mft2', [first,last] = wide ? [b.readUInt16BE(48),b.readUInt16BE(50)] : [256,256];
  const size = (wide ? 52 : 48)+(first*from+grid**from*to+last*to)*(wide ? 2 : 1);
  return from && to && from < 5 && to < 5 && size <= b.length ? size : 0;
}
const plainText = 'ICC';
function named(name, modern) {
  if (modern) { const b = Buffer.alloc(34); b.write('mluc',0,'latin1'); b.writeUInt32BE(1,8); b.writeUInt32BE(12,12); b.write('enUS',16,'latin1'); b.writeUInt32BE(6,20); b.writeUInt32BE(28,24); b.write('\0I\0C\0C',28,'latin1'); return b; }
  if (name === 'cprt') return Buffer.from('text\0\0\0\0'+plainText+'\0','latin1');
  const b = Buffer.alloc(94);
  b.write('desc',0,'latin1'); b.writeUInt32BE(4,8); b.write(plainText,12,'latin1');
  return b;
}
function cleanProfile(b) {
  const count = b.length > 132 ? b.readUInt32BE(128) : 0, word = at => b.toString('latin1',at,at+4);
  if (!count || count > 100 || 132+count*12 > b.length || word(36) !== 'acsp' || !/^(?:scnr|mntr|prtr|spac)$/.test(word(12)) || !/^(?:RGB |GRAY|CMYK)$/.test(word(16)) || !/^(?:XYZ |Lab )$/.test(word(20)) || b[8] > 5) return null;
  const tags = [], others = [], ranges = [];
  for (let i = 0; i < count; i++) {
    const at = 132+i*12, name = word(at), from = b.readUInt32BE(at+4), size = b.readUInt32BE(at+8);
    // 别的标签一概不抄。颜色和它们指到同一段的，分不清是颜色还是字。
    if (!colour.test(name)) { others.push([from,from+size]); continue; }
    if (from < 132+count*12 || from+size > b.length || tags.some(t => t.name === name)) return null;
    const own = b.subarray(from,from+size), used = colourSize(own);
    if (!used) return null;
    const data = Buffer.from(own.subarray(0,used));
    data.fill(0,4,8);
    tags.push({name,data});
    ranges.push([from,from+used]);
  }
  if (!tags.length || ranges.some(([a,b]) => others.some(([c,d]) => a < d && c < b))) return null;
  tags.push(...['desc','cprt'].map(name => ({name,data:named(name,b[8] >= 4)})));
  const head = Buffer.alloc(132+tags.length*12), body = [], places = new Map();
  b.copy(head,8,8,10); b.copy(head,12,12,24); head.write('acsp',36,'latin1');
  // 日期、光源都写固定的，厂商、型号、制作者和校验码留空。
  for (const [i,v] of [2000,1,1].entries()) head.writeUInt16BE(v,24+i*2);
  head.writeUInt32BE(b.readUInt32BE(64) & 3,64);
  for (const [i,v] of [0xf6d6,0x10000,0xd32d].entries()) head.writeUInt32BE(v,68+i*4);
  head.writeUInt32BE(tags.length,128);
  let at = head.length;
  for (const [i,{name,data}] of tags.entries()) {
    const id = data.toString('latin1');
    if (!places.has(id)) { places.set(id,at); const pad = Buffer.alloc(-data.length & 3); body.push(data,pad); at += data.length+pad.length; }
    head.write(name,132+i*12,'latin1'); head.writeUInt32BE(places.get(id),136+i*12); head.writeUInt32BE(data.length,140+i*12);
  }
  head.writeUInt32BE(at,0);
  return Buffer.concat([head,...body]);
}
// 画面、透明和颜色，长度都有规定，不对的不要。文字、时间、EXIF、各家软件自己加的数据块不在其中；动画只留第一张，Word 本来就不会动。
const pngKept = { PLTE:n => n > 0 && n <= 768 && n%3 === 0, tRNS:(n, kind) => kind === 3 ? n > 0 && n <= 256 : n === ({0:2,2:6})[kind], gAMA:n => n === 4, cHRM:n => n === 32, sRGB:n => n === 1, sBIT:n => n > 0 && n <= 4, bKGD:(n, kind) => n === ({3:1,0:2,4:2,2:6,6:6})[kind], pHYs:n => n === 9, cICP:n => n === 4, mDCV:n => n === 24, cLLI:n => n === 8 };
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type,'latin1'),data]), head = Buffer.alloc(4), tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head,body,tail]);
}
/** 一张图解开以后该有多少字节：每一行前面多一个字节。交错存放的分七遍，每遍各算各的。 */
function rasterSize(b) {
  const wide = b.readUInt32BE(0), high = b.readUInt32BE(4), bits = b[8]*({0:1,2:3,3:1,4:2,6:4})[b[9]], pass = (w, h) => w > 0 && h > 0 ? (Math.ceil(w*bits/8)+1)*h : 0;
  if (!b[12]) return pass(wide,high);
  return [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]].reduce((n,[x,y,dx,dy]) => n+pass(Math.ceil((wide-x)/dx),Math.ceil((high-y)/dy)),0);
}
/** 画面数据原样抄。后面多出来的字节不是画面，去掉。 */
function pngPixels(parts, head) {
  const data = Buffer.concat(parts), size = rasterSize(head);
  if (!(size > 0 && size <= 2**28)) return null;
  const { buffer, engine } = inflateSync(data,{info:true,finishFlush:constants.Z_SYNC_FLUSH,maxOutputLength:size+2**20});
  if (buffer.length > size) return [deflateSync(buffer.subarray(0,size))];
  return engine.bytesWritten < data.length ? [data.subarray(0,engine.bytesWritten)] : parts;
}
function png(b) {
  if (b.subarray(0,8).toString('latin1') !== '\x89PNG\r\n\x1a\n') return null;
  const out = [b.subarray(0,8)], seen = new Set(), pixels = [];
  let place;
  for (let at = 8, head; at+12 <= b.length;) {
    const size = b.readUInt32BE(at), type = b.toString('latin1',at+4,at+8), end = at+12+size, data = b.subarray(at+8,end-4), again = seen.has(type);
    if (end > b.length || !seen.size && (type !== 'IHDR' || size !== 13)) return null;
    seen.add(type);
    if (type === 'IHDR' && !again) { head = data; out.push(pngChunk(type,data)); }
    else if (type === 'IDAT') { place ??= out.push(null)-1; pixels.push(data); }
    else if (type === 'IEND') {
      const kept = pixels.length ? pngPixels(pixels,head) : null;
      if (!kept) return null;
      out[place] = Buffer.concat(kept.map(x => pngChunk('IDAT',x)));
      return Buffer.concat([...out,pngChunk(type,Buffer.alloc(0))]);
    } else if (type === 'iCCP' && !again) {
      // 颜色配置的名称可以随便写，换成固定的。
      const zero = data.indexOf(0);
      let profile = null;
      try { profile = zero >= 0 && cleanProfile(inflateSync(data.subarray(zero+2),{maxOutputLength:2**24})); } catch { /* 读不通的不带 */ }
      if (profile) out.push(pngChunk(type,Buffer.concat([Buffer.from('icc\0\0'),deflateSync(profile)])));
    } else if (!again && Object.hasOwn(pngKept,type) && pngKept[type](size,head[9]) && !(type === 'PLTE' && head[9] !== 3)) out.push(pngChunk(type,data));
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
/** 这一段规定有多长，多出来的不要。读不通的返回 -1，不认识的返回 0。另一种压缩办法（算术编码）Word 本来就不显示，当作读不通。 */
function jpegSize(mark, d) {
  let at = 0;
  if (mark === 0xdb) { while (at < d.length && d[at] < 32 && (d[at] & 15) < 4) at += d[at] >> 4 ? 129 : 65; return at && at <= d.length ? at : -1; }
  if (mark === 0xc4) { while (at+17 <= d.length && (d[at] & 0xee) === 0) { const next = at+17+d.subarray(at+1,at+17).reduce((a,x) => a+x,0); if (next > d.length || next > at+273) break; at = next; } return at || -1; }
  const size = mark === 0xdd || mark === 0xdc ? 2 : mark === 0xda ? 4+2*d[0] : mark >= 0xc0 && mark <= 0xc7 ? 6+3*d[5] : mark > 0xc8 && mark <= 0xcf ? -1 : 0;
  return size <= d.length ? size : -1;
}
const segment = (mark, data) => { const head = Buffer.from([0xff,mark,0,0]); head.writeUInt16BE(data.length+2,2); return Buffer.concat([head,data]); };
function jpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out = [b.subarray(0,2)], profile = [], seen = new Set();
  let at = 2, framed = false, scanned = false, place;
  while (at < b.length) {
    if (b[at] !== 0xff) return null;
    while (b[at+1] === 0xff) at++;
    const mark = b[at+1];
    if (mark === 0xd9) break;
    if (at+4 > b.length) return null;
    const end = at+2+b.readUInt16BE(at+2), data = b.subarray(at+4,end);
    if (end < at+4 || end > b.length) return null;
    const app = mark >= 0xe0 && mark <= 0xef, name = app ? data.toString('latin1',0,12) : '', first = !seen.has(mark);
    if (mark === 0xe0 && first && name.startsWith('JFIF\0') && data.length >= 14) {
      // 开头这一段可以夹一张缩略图，只留前面的尺寸说明。
      seen.add(mark);
      out.push(segment(mark,Buffer.concat([data.subarray(0,12),Buffer.alloc(2)])));
    } else if (mark === 0xe1) {
      const turn = orientation(data);
      if (first && turn > 1 && turn < 9) { seen.add(mark); out.push(upright(turn)); }
    } else if (mark === 0xe2 && name === 'ICC_PROFILE\0' && data.length > 14) {
      // 颜色配置可能分成几段，先占住位置，凑齐以后一起清理。
      place ??= out.push(null)-1;
      profile.push({order:data[12],data:data.subarray(14)});
    } else if (mark === 0xee && first && name.startsWith('Adobe') && data.length >= 12) {
      // 只有最后一个字节有用，说的是颜色怎么换算。
      seen.add(mark);
      out.push(segment(mark,Buffer.from([...Buffer.from('Adobe'),0,100,0,0,0,0,Math.min(data[11],2)])));
    } else if (!app) {
      const size = jpegSize(mark,data);
      if (size < 0) return null;
      if (size) out.push(segment(mark,data.subarray(0,size)));
    }
    if (mark >= 0xc0 && mark <= 0xc7 && mark !== 0xc4) framed = true;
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
  const clean = profile.length > 0 && cleanProfile(Buffer.concat(profile.sort((a,b) => a.order-b.order).map(p => p.data))), room = 65519, count = clean ? Math.ceil(clean.length/room) : 0;
  if (count > 255) return null;
  if (place) out[place] = Buffer.concat(Array.from({length:count},(_,i) => segment(0xe2,Buffer.concat([Buffer.from('ICC_PROFILE\0','latin1'),Buffer.from([i+1,count]),clean.subarray(i*room,(i+1)*room)]))));
  // 末尾少了结束标记的照样能显示，补上。
  return Buffer.concat([...out.filter(Boolean),Buffer.from([0xff,0xd9])]);
}

/** 一张图的压缩数据读到「结束」为止占几个字节。中间断了的返回全长。 */
function lzwEnd(data, bits) {
  const clear = 1 << bits, stop = clear+1;
  let size = bits+1, next = stop+1, first = true;
  for (let at = 0; at+size <= data.length*8;) {
    let code = 0;
    for (let i = 0; i < size; i++) code |= (data[(at+i) >> 3] >> ((at+i) & 7) & 1) << i;
    at += size;
    if (code === stop) return Math.ceil(at/8);
    if (code === clear) { size = bits+1; next = stop+1; first = true; continue; }
    if (first) first = false;
    else if (next < 4096) next++;
    if (next === 1 << size && size < 12) size++;
  }
  return data.length;
}
function gif(b) {
  if (!/^GIF8[79]a$/.test(b.toString('latin1',0,6)) || b.length < 14) return null;
  const table = flags => flags & 0x80 ? 3*2**((flags & 7)+1) : 0;
  let at = 13+table(b[10]), drawn = false;
  const out = [b.subarray(0,at)], done = () => drawn ? Buffer.concat([...out,Buffer.from([0x3b])]) : null;
  // 一串小段，每段前面写着长度，零表示结束。
  const blocks = i => { const parts = []; while (b[i]) { parts.push(b.subarray(i+1,i+1+b[i])); i += b[i]+1; } return b[i] === 0 ? {end:i+1,parts} : null; };
  while (at < b.length) {
    const kind = b[at], picture = kind === 0x2c, from = at+10+table(b[at+9]);
    if (kind === 0x3b) return done();
    if (!picture && kind !== 0x21) return null;
    const found = blocks(picture ? from+1 : at+2);
    if (!found) return null;
    const { end, parts } = found, label = b[at+1];
    if (picture) {
      if (b[from] < 2 || b[from] > 8) return null;
      drawn = true;
      const data = Buffer.concat(parts), size = lzwEnd(data,b[from]);
      // 画面读完以后还有字节的，不是画面。
      if (size === data.length) out.push(b.subarray(at,end));
      else { out.push(b.subarray(at,from+1)); for (let i = 0; i < size; i += 255) { const part = data.subarray(i,Math.min(size,i+255)); out.push(Buffer.from([part.length]),part); } out.push(Buffer.from([0])); }
    } else if (label === 0xf9 && parts[0]?.length >= 4) out.push(Buffer.from([0x21,0xf9,4,parts[0][0] & 0x1f,...parts[0].subarray(1,4),0]));
    else if (label === 0xff && /^(?:NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(parts[0]?.toString('latin1'))) {
      // 扩展块只留透明和延时、循环播放次数，照规定重写。
      const loop = parts.find((x,i) => i && x.length === 3 && x[0] === 1);
      if (loop) out.push(Buffer.from([0x21,0xff,11]),Buffer.from('NETSCAPE2.0','latin1'),Buffer.from([3,1,loop[1],loop[2],0]));
    }
    at = end;
  }
  return done();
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
  const out = Buffer.from(b.subarray(0,from+size)), colours = old ? 0 : b.readUInt32LE(46), used = bits > 8 ? 0 : Math.min(colours || 2**bits,2**bits);
  // 真彩色的图用不到调色板。
  if (!old && bits > 8) out.writeUInt32LE(0,46);
  const palette = 14+head+(head === 40 && method === 3 ? 12 : head === 40 && method === 6 ? 16 : 0)+used*(old ? 3 : 4);
  if (palette < from) out.fill(0,palette,from);
  out.writeUInt32LE(out.length,2);
  out.fill(0,6,10);
  // 新版的头里可以写颜色配置文件在哪个文件夹，改成标准颜色。
  if (head >= 108 && [0x4c494e4b,0x4d424544].includes(out.readUInt32LE(70))) out.writeUInt32LE(0x73524742,70);
  // 标准颜色用不到后面的色度和灰度，说明里写的也不看。
  if (head >= 108 && out.readUInt32LE(70)) out.fill(0,74,122);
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
