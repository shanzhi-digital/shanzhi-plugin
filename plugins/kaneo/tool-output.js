// 把工具返回值整理成 DSH 宿主接受的「无损 JSON」（@deepseek-ai/dsh-util-values walkJsonValue）。
// 拒绝 undefined、NaN/Infinity、-0、非普通原型对象、symbol 键、稀疏数组和循环引用。

function cleanValue(value, ancestors) {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      if (!Number.isFinite(value)) return null;
      return Object.is(value, -0) ? 0 : value;
    case 'bigint':
      return value.toString();
    case 'object':
      break;
    default:
      return undefined;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (ancestors.has(value)) return null;

  if (Array.isArray(value)) {
    ancestors.add(value);
    const out = Array.from(value, (item) => {
      const cleaned = cleanValue(item, ancestors);
      return cleaned === undefined ? null : cleaned;
    });
    ancestors.delete(value);
    return out;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    let json;
    try {
      json = JSON.stringify(value);
    } catch {
      return null;
    }
    if (json === undefined) return undefined;
    return cleanValue(JSON.parse(json), ancestors);
  }

  ancestors.add(value);
  const entries = [];
  for (const key of Object.keys(value)) {
    const cleaned = cleanValue(value[key], ancestors);
    if (cleaned !== undefined) entries.push([key, cleaned]);
  }
  ancestors.delete(value);
  return Object.fromEntries(entries);
}

export function toToolOutput(value) {
  const cleaned = cleanValue(value, new Set());
  return cleaned === undefined ? null : cleaned;
}
