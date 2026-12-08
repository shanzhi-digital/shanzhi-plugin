import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ApiError } from './api-client.js';
import { writePrivateJsonFile } from './config-store.js';

// Kaneo 令牌和可选 GitHub Token 的存放处。
// 优先用 DSH 宿主凭据服务 ctx.get('credentials')（~/.dsh/.credentials.yaml，0600）；
// 无宿主服务时退回同目录 0600 的 credentials.json。两种模式互不混用。

export const CREDENTIAL_SCOPE = 'kaneo';
export const CREDENTIAL_RECORD_KIND = 'grant';
const KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/u;
const ALLOWED_RECORD_KINDS = new Set([CREDENTIAL_RECORD_KIND]);

export function assertValidCredentialRecord(record) {
  if (!isPlainObject(record) || !ALLOWED_RECORD_KINDS.has(record.kind) || !isPlainObject(record.payload)) {
    throw new TypeError(`凭据记录必须为 { kind: "${CREDENTIAL_RECORD_KIND}", payload: {...} }，以兼容小智办公宿主凭据库。`);
  }
}

export function credentialKey(id) {
  if (!KEY_SEGMENT_PATTERN.test(id)) {
    throw new TypeError('凭据记录 id 必须是小写字母开头的小写字母、数字或连字符。');
  }
  return `${CREDENTIAL_SCOPE}/${id}`;
}

export function credentialsFilePath(configPath) {
  return join(dirname(configPath), 'credentials.json');
}

const readFailed = () =>
  new ApiError('读取本机凭据失败，请稍后重试；如果一直失败，请检查小智办公的凭据存储。', {
    code: 'CREDENTIAL_READ_FAILED',
  });
const writeFailed = () =>
  new ApiError('保存本机凭据失败，请稍后重试；如果一直失败，请检查小智办公的凭据存储。', {
    code: 'CREDENTIAL_WRITE_FAILED',
  });

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hostCredentialService(ctx) {
  if (!ctx || typeof ctx.get !== 'function') return null;
  let service;
  try {
    service = ctx.get('credentials');
  } catch {
    return null;
  }
  if (
    service &&
    typeof service.readRecord === 'function' &&
    typeof service.modifyRecord === 'function' &&
    typeof service.deleteRecord === 'function'
  ) {
    return service;
  }
  return null;
}

function readFileRecords(filePath) {
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw readFailed();
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw readFailed();
  }
  if (!isPlainObject(parsed) || (parsed.records !== undefined && !isPlainObject(parsed.records))) {
    throw readFailed();
  }
  return { ...(parsed.records || {}) };
}

function writeFileRecords(filePath, records) {
  try {
    writePrivateJsonFile(filePath, { version: 1, records });
  } catch {
    throw writeFailed();
  }
}

export function createCredentialStore(ctx, { filePath }) {
  return {
    kind() {
      return hostCredentialService(ctx) ? 'dsh-credentials' : 'file';
    },

    async read(id) {
      const key = credentialKey(id);
      const host = hostCredentialService(ctx);
      if (host) {
        try {
          return (await host.readRecord(key)) ?? undefined;
        } catch {
          throw readFailed();
        }
      }
      return readFileRecords(filePath)[key];
    },

    async write(id, record) {
      assertValidCredentialRecord(record);
      const key = credentialKey(id);
      const host = hostCredentialService(ctx);
      if (host) {
        try {
          await host.modifyRecord(key, async () => record);
        } catch {
          throw writeFailed();
        }
        return;
      }
      const records = readFileRecords(filePath);
      records[key] = record;
      writeFileRecords(filePath, records);
    },

    async remove(id) {
      const key = credentialKey(id);
      const host = hostCredentialService(ctx);
      if (host) {
        try {
          await host.deleteRecord(key);
        } catch {
          throw writeFailed();
        }
        return;
      }
      const records = readFileRecords(filePath);
      if (!Object.prototype.hasOwnProperty.call(records, key)) return;
      delete records[key];
      writeFileRecords(filePath, records);
    },
  };
}
