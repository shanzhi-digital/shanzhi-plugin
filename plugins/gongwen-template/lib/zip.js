import { crc32, inflateRawSync, deflateRawSync } from 'node:zlib';
import { check } from './common.js';

export const INPUT_LIMIT = 20 * 1024 * 1024;
const TOTAL = 50 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const FAR = 0xffffffff;
const FOREIGN = '这不是真正的 .docx 文件，可能只是改了后缀名。请用 Word 或 WPS 打开，另存为 .docx 后再试。';
const HUGE = '文件里的内容太多，解开后超过 50 MiB 或 500 项。请删掉不需要的图片，另存为新的 .docx 后再试。';
const LOCKED = '文件加了密，读不出来。请在 Word 或 WPS 里取消密码，另存后再试。';
function valid(ok, message = '文件已损坏，或者没有下载完整。请重新获取，或用 Word、WPS 打开后另存为新的 .docx 再试。') {
  check(ok, 'INVALID_ZIP', message);
}
const usable = name => name.length && Buffer.byteLength(name) <= 1024 && !/[\\:\x00-\x1f]/.test(name) && !/^(?:\/|\ufeff)/.test(name)
  && name.replace(/\/$/, '').split('/').every(part => part && part !== '.' && part !== '..');
function unique(name, seen) {
  const key = name.normalize('NFC').toLowerCase();
  valid(!seen.has(key));
  seen.add(key);
}
// 有的压缩软件用反斜杠分隔文件夹，或在开头多写一个斜杠。名称不是 UTF-8 的条目与文档内容无关，返回空串略过。
function entryName(raw) {
  try { return utf8.decode(raw).replaceAll('\\','/').replace(/^\/+/,''); } catch { return ''; }
}

const END = Buffer.from('PK\x05\x06');
/** 找到结尾的目录记录。下载时末尾常被多塞几个字节，先找恰好到文件末尾的，再找最靠后的一个。 */
function findEnd(b) {
  let last = -1;
  for (let e = b.lastIndexOf(END); e > 0; e = b.lastIndexOf(END,e-1)) {
    const end = e+22 <= b.length ? e+22+b.readUInt16LE(e+20) : Infinity;
    if (end === b.length) return e;
    if (last < 0 && end < b.length) last = e;
  }
  return last;
}
// 只认中央目录，本地头里的标志和长度常与它不一致。兼容 Word 写出的 data descriptor 和大文件格式（ZIP64）。绝不解压到文件系统。
export function readZip(bytes) {
  valid(bytes.length <= INPUT_LIMIT,HUGE);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  valid(b.toString('latin1',0,2) === 'PK',FOREIGN);
  valid(b.length >= 22);
  const u16 = i => b.readUInt16LE(i), u32 = i => b.readUInt32LE(i), u64 = i => { valid(i+8 <= b.length); return Number(b.readBigUInt64LE(i)); };
  const e = findEnd(b);
  valid(e >= 0);
  let count = u16(e + 10), length = u32(e + 12), start = u32(e + 16), stop = e;
  if (count === 0xffff || length === FAR || start === FAR) {
    valid(e >= 76 && u32(e - 20) === 0x07064b50);
    stop = u64(e - 12);
    valid(stop + 56 <= e && u32(stop) === 0x06064b50);
    [count,length,start] = [32,40,48].map(i => u64(stop + i));
  }
  valid(count <= 500,HUGE);
  valid(start + length <= stop);
  let pos = start, total = 0;
  const entries = new Map(), seen = new Set(), spans = [];
  for (let i = 0; i < count; i++) {
    valid(pos + 46 <= stop && u32(pos) === 0x02014b50);
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16), n = u16(pos + 28), extra = pos + 46 + n;
    let packed = u32(pos + 20), size = u32(pos + 24), offset = u32(pos + 42);
    const raw = b.subarray(pos + 46, extra);
    pos = extra + u16(pos + 30) + u16(pos + 32);
    valid(pos <= stop);
    if ([size,packed,offset].includes(FAR)) {
      let at = extra;
      while (at + 4 <= pos && u16(at) !== 1) at += 4 + u16(at + 2);
      valid(at + 4 <= pos);
      at += 4;
      const next = value => { if (value !== FAR) return value; at += 8; return u64(at - 8); };
      size = next(size);
      packed = next(packed);
      offset = next(offset);
    }
    total += size;
    valid(!(flags & 0x2041),LOCKED);
    valid(total <= TOTAL,HUGE);
    const name = entryName(raw);
    if (!usable(name)) continue;
    unique(name, seen);
    valid([0, 8].includes(method) && offset + 30 <= start && u32(offset) === 0x04034b50
      && u16(offset + 26) === n && raw.equals(b.subarray(offset + 30, offset + 30 + n)));
    const from = offset + 30 + n + u16(offset + 28), end = from + packed;
    valid(end <= start && spans.every(([lo, hi]) => end <= lo || offset >= hi));
    spans.push([offset, end]);
    const payload = b.subarray(from, end);
    let value;
    try {
      value = method ? inflateRawSync(payload, { maxOutputLength: size || 1 }) : payload;
    } catch { valid(false); }
    valid(value.length === size && crc32(value) === crc);
    entries.set(name, value);
  }
  return entries;
}

// 固定 DOS 日期和压缩选项，确保预览和确认可独立重编译并比对 SHA-256。
export function writeZip(entries, method = 8) {
  const files = entries instanceof Map ? entries : new Map(Object.entries(entries));
  valid(files.size <= 500 && [0, 8].includes(method),HUGE);
  let total = 0, offset = 0;
  const local = [], central = [], seen = new Set();
  for (const [name, value] of files) {
    valid(usable(name));
    unique(name, seen);
    const path = Buffer.from(name), data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    total += data.length;
    valid(total <= TOTAL,HUGE);
    const body = method ? deflateRawSync(data) : data;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(path.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50);
    dir.writeUInt16LE(20, 4);
    header.copy(dir, 6, 4);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, path);
    local.push(header, path, body);
    offset += header.length + path.length + body.length;
    valid(offset <= INPUT_LIMIT,HUGE);
  }
  const end = Buffer.alloc(22), directory = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  valid(offset + directory.length + 22 <= INPUT_LIMIT,HUGE);
  return Buffer.concat([...local, directory, end]);
}
