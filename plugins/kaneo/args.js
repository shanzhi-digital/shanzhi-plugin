// 工具参数校验和结果整理的公共函数。报错文案写给模型看，说明参数和改法。
import { ApiError } from './api-client.js';

export const MAX_TEXT_LENGTH = 200;
export const MAX_LONG_TEXT_LENGTH = 8000;

export function invalid(message) {
  return new ApiError(message, { code: 'INVALID_ARGUMENT' });
}

export function rejectUnknown(args, allowed, toolName) {
  const unknown = Object.keys(args).filter((key) => args[key] !== undefined && !allowed.includes(key));
  if (unknown.length) {
    throw invalid(`${toolName} 不认识参数 ${unknown.join('、')}。可用参数：${allowed.join('、')}。`);
  }
}

export function optText(args, key, max = MAX_TEXT_LENGTH) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalid(`${key} 必须是字符串。`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw invalid(`${key} 太长了，最多 ${max} 个字。`);
  return trimmed;
}

/** 可选文字字段：未传返回 undefined，传空字符串表示显式清空（返回 ''）。 */
export function optNullableText(args, key, max = MAX_LONG_TEXT_LENGTH) {
  const value = args[key];
  if (value === undefined) return undefined;
  if (value === null) return '';
  if (typeof value !== 'string') throw invalid(`${key} 必须是字符串或 null。`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`${key} 太长了，最多 ${max} 个字。`);
  return trimmed;
}

export function optInt(args, key, min, max) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${key} 必须是 ${min} 到 ${max} 之间的整数。`);
  }
  return value;
}

export function optEnum(args, key, values) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!values.includes(value)) throw invalid(`${key} 只能是 ${values.join('、')} 之一。`);
  return value;
}

export function optBool(args, key) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw invalid(`${key} 必须是 true 或 false。`);
  return value;
}

export function optStringList(args, key, maxItems = 20, maxItemLen = MAX_TEXT_LENGTH) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const list = Array.isArray(value) ? value : [value];
  if (list.length > maxItems) throw invalid(`${key} 最多只能给 ${maxItems} 项。`);
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw invalid(`${key} 里的每一项都必须是字符串。`);
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxItemLen) throw invalid(`${key} 里有条目超过 ${maxItemLen} 字。`);
    out.push(trimmed);
  }
  return out;
}

export function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 接受 YYYY-MM-DD 或完整 ISO 时间，返回 YYYY-MM-DD；传空串且 allowEmpty=true 返回 ''。 */
export function optDate(args, key, { allowEmpty = false } = {}) {
  const value = args[key];
  if (value === undefined) return undefined;
  if (value === null || value === '') return allowEmpty ? '' : undefined;
  if (typeof value !== 'string') throw invalid(`${key} 必须是 YYYY-MM-DD 格式的日期，例如 2026-12-07。`);
  const trimmed = value.trim();
  if (!trimmed) return allowEmpty ? '' : undefined;
  if (isRealDate(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}T/u.test(trimmed) && !Number.isNaN(Date.parse(trimmed))) {
    return trimmed.slice(0, 10);
  }
  throw invalid(`${key} 必须是 YYYY-MM-DD 格式的日期，例如 2026-12-07。`);
}

/**
 * 把 YYYY-MM-DD 转成 Kaneo 接口接受的 UTC ISO 时间字符串。
 * 写入 startDate/dueDate 默认用 UTC 中午 12:00（midday），避免西时区浏览器把 00:00Z 渲染成前一天；
 * 查询范围边界可用 start（00:00:00.000Z）或 end（23:59:59.999Z）。
 */
export function toKaneoIsoDate(day, bound = 'midday') {
  if (!day) return undefined;
  if (/^\d{4}-\d{2}-\d{2}T/u.test(day) && !Number.isNaN(Date.parse(day))) return new Date(day).toISOString();
  if (!isRealDate(day)) return undefined;
  if (bound === 'start') return `${day}T00:00:00.000Z`;
  if (bound === 'end') return `${day}T23:59:59.999Z`;
  return `${day}T12:00:00.000Z`;
}

export function text(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

export function dateText(value, withTime = false) {
  if (!value) return '';
  const str = typeof value === 'string' ? value : value instanceof Date ? value.toISOString() : String(value);
  const normalized = str.replace('T', ' ').replace(/Z$/u, '');
  return withTime ? normalized.slice(0, 16) : normalized.slice(0, 10);
}

export function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
