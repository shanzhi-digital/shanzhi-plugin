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
// 系统的文件错误换成大白话。原始报错带路径，不外传。
const denied = '没有权限读写这个位置，或者文件正被其他程序占用。请关闭正在打开它的 Word 或 WPS，或换一个文件夹后重试。';
const busy = '文件正被其他程序占用。请关闭正在打开它的 Word 或 WPS 后重试。';
const missing = '找不到这个文件或文件夹，可能已被移动、改名或删除。请确认位置后重试。';
const unreadable = '文件读写出错，可能还在网盘里没有下载完，或者磁盘有问题。请先在本机打开一次确认正常，再重试。';
const fileErrors = {
  ENOENT:missing, ENOTDIR:missing, EACCES:denied, EPERM:denied, EROFS:denied, EBUSY:busy, ETXTBSY:busy, EAGAIN:busy,
  ENOSPC:'磁盘空间不够了。请清理出一些空间，或换一个文件夹后重试。', EDQUOT:'磁盘空间不够了。请清理出一些空间，或换一个文件夹后重试。',
  ENAMETOOLONG:'文件夹的路径太长。请换一个层级少一些的文件夹后重试。', EMFILE:'同时打开的文件太多。请关闭一些程序后重试。', ENFILE:'同时打开的文件太多。请关闭一些程序后重试。',
  EEXIST:'这个位置已经有同名的文件，不能当文件夹用。请换一个文件夹后重试。', EISDIR:'这是一个文件夹。请选择里面的 .docx 文件。',
  EINVAL:'路径里有系统不允许的字符。请换一个文件夹后重试。',
  EIO:unreadable, UNKNOWN:unreadable, EDEADLK:unreadable, ETIMEDOUT:unreadable
};
export function safeError(error) {
  if (error instanceof TemplateError) return error;
  if (Object.hasOwn(fileErrors,error?.code ?? '')) return new TemplateError('FILE_'+error.code,fileErrors[error.code]);
  return new TemplateError('FAILED','这一步没有完成，已有的内容没有改动。请重试；如果总是这样，请重启小智办公后再试。');
}
export const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
export const validKey = key => typeof key === 'string' && /^[a-zA-Z][\w]{0,63}$/.test(key)
  && !Object.hasOwn(Object.prototype, key) && key !== 'BODY_FLOW' && key !== 'bodyMarkdown';
const manualKey = /^(doc_no|issuer_person|date|signer|note|print_info|copies|copy_no|secret_level|urgency)$/i;
export function humanOnly(key, label) {
  const name = String(label || '').normalize('NFKC').replace(/\s+/g, '').replace(/[:：]+$/, '');
  return manualKey.test(key) || manualKey.test(name) ||
    /^(发文字号|文号|成文日期|成文时间|日期|签发人|签发|签署人|落款|落款机关|落款单位|发文机关|发文单位|署名|附注|印发机关及日期|印发机关|印发日期|共印份数|印发份数|份号|密级|密级和保密期限|密级与保密期限|保密期限|紧急程度|缓急|缓急程度)$/.test(name);
}
