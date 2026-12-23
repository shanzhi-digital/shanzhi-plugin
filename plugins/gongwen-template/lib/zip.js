import { crc32, inflateRawSync, deflateRawSync } from 'node:zlib';
import { check } from './common.js';

export const INPUT_LIMIT = 20 * 1024 * 1024;
const TOTAL = 50 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const FOREIGN = '这不是真正的 .docx 文件，可能只是改了后缀名。请用 Word 或 WPS 打开，另存为 .docx 后再试。';
const HUGE = '文件里的内容太多，解开后超过 50 MiB 或 500 项。请删掉不需要的图片，另存为新的 .docx 后再试。';
const LOCKED = '文件加了密，读不出来。请在 Word 或 WPS 里取消密码，另存后再试。';
function valid(ok, message = '文件已损坏，或者没有下载完整。请重新获取，或用 Word、WPS 打开后另存为新的 .docx 再试。') {
  check(ok, 'INVALID_ZIP', message);
}
function validateName(name, seen) {
  const key = name.normalize('NFC').toLowerCase();
  valid(name.length && Buffer.byteLength(name) <= 1024 && !seen.has(key)
    && !/[\\:\x00-\x1f]/.test(name) && !/^(?:\/|\ufeff)/.test(name)
    && name.replace(/\/$/, '').split('/').every(part => part && part !== '.' && part !== '..'));
  seen.add(key);
}

// 使用中央目录的最终长度，兼容 Word 写出的 data descriptor。绝不解压到文件系统。
export function readZip(bytes) {
  valid(bytes.length <= INPUT_LIMIT,HUGE);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  valid(b.toString('latin1',0,2) === 'PK',FOREIGN);
  valid(b.length >= 22);
  const u16 = i => b.readUInt16LE(i);
  const u32 = i => b.readUInt32LE(i);
  let e = b.length - 22;
  const min = Math.max(0, e - 65535);
  while (e >= min && (u32(e) !== 0x06054b50 || e + 22 + u16(e + 20) !== b.length)) e--;
  valid(e >= min && u32(e + 4) === 0);
  const count = u16(e + 10), start = u32(e + 16);
  valid(count <= 500,HUGE);
  valid(count === u16(e + 8) && start + u32(e + 12) === e);
  let pos = start, total = 0;
  const entries = new Map(), seen = new Set(), spans = [];
  for (let i = 0; i < count; i++) {
    valid(pos + 46 <= e && u32(pos) === 0x02014b50 && !u16(pos + 34));
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16);
    const packed = u32(pos + 20), size = u32(pos + 24), n = u16(pos + 28), offset = u32(pos + 42);
    const raw = b.subarray(pos + 46, pos + 46 + n);
    pos += 46 + n + u16(pos + 30) + u16(pos + 32);
    total += size;
    valid(!(flags & 1),LOCKED);
    valid(total <= TOTAL,HUGE);
    valid(pos <= e && !(flags & ~0x80e) && [0, 8].includes(method));
    const name = utf8.decode(raw);
    validateName(name, seen);
    valid(offset + 30 <= start && u32(offset) === 0x04034b50 && u16(offset + 6) === flags
      && u16(offset + 8) === method && u16(offset + 26) === n && raw.equals(b.subarray(offset + 30, offset + 30 + n)));
    if (!(flags & 8)) valid(u32(offset + 14) === crc && u32(offset + 18) === packed && u32(offset + 22) === size);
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
  valid(pos === e);
  return entries;
}

// 固定 DOS 日期和压缩选项，确保预览和确认可独立重编译并比对 SHA-256。
export function writeZip(entries, method = 8) {
  const files = entries instanceof Map ? entries : new Map(Object.entries(entries));
  valid(files.size <= 500 && [0, 8].includes(method),HUGE);
  let total = 0, offset = 0;
  const local = [], central = [], seen = new Set();
  for (const [name, value] of files) {
    validateName(name, seen);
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
