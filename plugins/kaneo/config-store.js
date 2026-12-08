import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// 只保存非机密配置：服务器地址、当前账户和账户公开信息、GitHub API 地址及项目-仓库映射。
// 令牌与 GitHub Token 存在凭据存储里（见 credential-store.js），绝不落盘到本文件。

export const DEFAULT_CONFIG = Object.freeze({
  serverUrl: 'http://49.234.186.241:3245',
  githubApiUrl: 'https://api.github.com',
});

const ACCOUNT_STATUSES = new Set(['ok', 'expired', 'revoked']);
const AUTH_TYPES = new Set(['device', 'api-key']);
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const MAX_REPO_MAPPINGS = 50;

export function resolveConfigPath(options = {}) {
  if (typeof options.configPath === 'string' && options.configPath.trim()) {
    return options.configPath.trim();
  }
  if (typeof process.env.KANEO_DSH_CONFIG_PATH === 'string' && process.env.KANEO_DSH_CONFIG_PATH.trim()) {
    return process.env.KANEO_DSH_CONFIG_PATH.trim();
  }
  return join(homedir(), '.kaneo-dsh', 'dsh-config.json');
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanIsoDate(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return Number.isNaN(Date.parse(value)) ? '' : value.trim();
}

export function cleanBaseUrl(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\/+$/u, '').replace(/\/api$/u, '');
  return trimmed || fallback;
}

export function isHeaderSafeSecret(value) {
  return typeof value === 'string' && /^[\x21-\x7e]+$/u.test(value);
}

/** 把 Kaneo 的任意字符串 userId 映射为符合宿主凭据段规则（/^[a-z][a-z0-9-]*$/）的稳定账户 ID。 */
export function accountIdForUser(userId) {
  const raw = cleanText(userId);
  if (!raw) return '';
  return `a${createHash('sha256').update(raw).digest('hex').slice(0, 16)}`;
}

export function normalizeRepoMapping(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const projectKey = cleanText(raw.projectKey);
  const repo = cleanText(raw.repo).replace(/^https?:\/\/github\.com\//iu, '').replace(/\.git$/iu, '').replace(/^\/+|\/+$/gu, '');
  const baseBranch = cleanText(raw.baseBranch) || 'main';
  if (!projectKey || !REPO_PATTERN.test(repo)) return null;
  return { projectKey, repo, baseBranch };
}

export function normalizeAccount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const userId = cleanText(raw.userId);
  if (!userId) return null;
  return {
    id: accountIdForUser(userId),
    userId,
    name: cleanText(raw.name),
    email: cleanText(raw.email),
    role: cleanText(raw.role),
    authType: AUTH_TYPES.has(raw.authType) ? raw.authType : 'device',
    addedAt: cleanIsoDate(raw.addedAt),
    status: ACCOUNT_STATUSES.has(raw.status) ? raw.status : 'ok',
  };
}

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const accounts = [];
  for (const item of Array.isArray(src.accounts) ? src.accounts : []) {
    const account = normalizeAccount(item);
    if (account && !accounts.some((existing) => existing.id === account.id)) accounts.push(account);
  }
  const activeAccountId = accounts.some((account) => account.id === src.activeAccountId) ? src.activeAccountId : null;
  const repoMappings = [];
  const seenKeys = new Set();
  for (const item of Array.isArray(src.repoMappings) ? src.repoMappings : []) {
    const mapping = normalizeRepoMapping(item);
    if (!mapping) continue;
    const dedup = mapping.projectKey.toLowerCase();
    if (seenKeys.has(dedup)) continue;
    seenKeys.add(dedup);
    repoMappings.push(mapping);
    if (repoMappings.length >= MAX_REPO_MAPPINGS) break;
  }
  return {
    serverUrl: cleanBaseUrl(src.serverUrl, DEFAULT_CONFIG.serverUrl),
    githubApiUrl: cleanBaseUrl(src.githubApiUrl, DEFAULT_CONFIG.githubApiUrl),
    activeAccountId,
    accounts,
    repoMappings,
  };
}

function readConfigFile(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writePrivateJsonFile(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // 受限文件系统可能不支持 chmod。
  }
}

export function loadConfig(options = {}) {
  return normalizeConfig(readConfigFile(resolveConfigPath(options)) || {});
}

export function saveConfig(config, options = {}) {
  const normalized = normalizeConfig(config);
  writePrivateJsonFile(resolveConfigPath(options), { version: 1, ...normalized });
  return normalized;
}
