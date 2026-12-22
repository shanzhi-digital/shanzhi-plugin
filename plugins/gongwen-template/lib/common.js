import { createHash } from 'node:crypto';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const MASTER_LIMIT = 5 * 1024 * 1024;
export class TemplateError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
export function check(condition, code = 'INVALID_ARGUMENT', message = '请核对输入参数。') {
  if (!condition) throw new TemplateError(code, message);
}
export function safeError(error) {
  return error instanceof TemplateError ? error : new TemplateError('FAILED', '操作失败，请检查文档、文件路径和访问权限。');
}
export const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
export const validKey = key => typeof key === 'string' && /^[a-zA-Z][\w]{0,63}$/.test(key)
  && !Object.hasOwn(Object.prototype, key) && key !== 'BODY_FLOW' && key !== 'bodyMarkdown';
const manualKey = /^(doc_no|issuer_person|date|signer|note|print_info|copy_no|secret_level|urgency)$/i;
export function humanOnly(key, label) {
  const name = String(label || '').normalize('NFKC').replace(/\s+/g, '').replace(/[:：]+$/, '');
  return manualKey.test(key) || manualKey.test(name) ||
    /^(发文字号|文号|成文日期|成文时间|日期|签发人|签发|签署人|落款|落款机关|落款单位|发文机关|发文单位|署名|附注|印发机关及日期|印发机关|印发日期|份号|密级|密级和保密期限|密级与保密期限|保密期限|紧急程度|缓急|缓急程度)$/.test(name);
}
