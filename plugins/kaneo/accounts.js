import { randomUUID } from 'node:crypto';
import { ApiError, KANEO_DEVICE_CLIENT_ID, defaultApiClient, normalizeServerUrl } from './api-client.js';
import {
  accountIdForUser,
  isHeaderSafeSecret,
  loadConfig,
  normalizeRepoMapping,
  resolveConfigPath,
  saveConfig,
} from './config-store.js';
import { createCredentialStore, credentialsFilePath } from './credential-store.js';
import { isOfficialGithubApi, normalizeGithubApiUrl } from './github-client.js';

// Kaneo 多账户管理与凭据隔离：
// - 支持浏览器设备授权（OAuth2 Device Flow，/api/auth/device/code + token）和 API Key 直连；
// - 令牌与可选 GitHub Token 均绑定保存时的 URL origin 存于宿主凭据库，界面与模型工具永不回显明文。

export const AUTH_REQUIRED_KIND = 'kaneo-auth-required';
export const CLIENT_NAME = '小智办公 · 研发看板';

const GITHUB_CREDENTIAL_ID = 'github-token';
const MAX_ACTIVE_AUTHORIZATIONS = 3;
const MAX_TRACKED_AUTHORIZATIONS = 10;
const DEFAULT_POLL_INTERVAL_SECONDS = 3;
const DEFAULT_AUTHORIZATION_TTL_SECONDS = 600;
const SETTINGS_PATCH_KEYS = new Set([
  'serverUrl',
  'disconnectAccounts',
  'githubApiUrl',
  'githubToken',
  'clearGithubToken',
  'repoMappings',
]);

export function authRequiredOutput(reason, serverUrl, account = null) {
  const who = account ? `「${account.name || account.email || account.id}」` : '';
  let message = '需要先连接 Kaneo 研发看板账户：请点下方卡片的「连接账户」完成浏览器授权（或在「设置 → 研发看板配置」里填入 API Key），完成后回复「继续」。';
  if (reason === 'expired') {
    message = `Kaneo 账户${who}的授权已过期：请点下方卡片的「连接账户」重新授权后，回复「继续」。`;
  } else if (reason === 'revoked') {
    message = `Kaneo 账户${who}的授权已失效：请点下方卡片的「连接账户」重新授权后，回复「继续」。`;
  }
  return { kind: AUTH_REQUIRED_KIND, reason, serverUrl, message };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(max, Math.max(min, num));
}

function originOf(url) {
  return new URL(url).origin;
}

export function isLoopbackHost(hostname) {
  let host = String(hostname || '').toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.+$/u, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/^127(?:\.\d{1,3}){3}$/u.test(host) || host === '0.0.0.0') return true;
  if (host === '::1' || host === '::') return true;
  return /^::(?:ffff:)?127\./u.test(host);
}

function resolveVerifyUrl(serverUrl, data) {
  const server = new URL(serverUrl);
  const raw =
    typeof data.verification_uri_complete === 'string' && data.verification_uri_complete.trim()
      ? data.verification_uri_complete.trim()
      : typeof data.verification_uri === 'string' && data.verification_uri.trim()
        ? data.verification_uri.trim()
        : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      const usable =
        ['http:', 'https:'].includes(parsed.protocol) &&
        !parsed.username &&
        !parsed.password &&
        (!isLoopbackHost(parsed.hostname) || isLoopbackHost(server.hostname));
      if (usable) {
        if (!parsed.searchParams.has('user_code') && typeof data.user_code === 'string' && data.user_code.trim()) {
          parsed.searchParams.set('user_code', data.user_code.trim());
        }
        return parsed.href;
      }
    } catch {
      // 落到同源拼接。
    }
  }
  const fallback = new URL('/device', server.origin);
  if (typeof data.user_code === 'string' && data.user_code.trim()) {
    fallback.searchParams.set('user_code', data.user_code.trim());
  }
  return fallback.href;
}

export function createAccountManager(ctx, deps = {}) {
  const apiClient = deps.apiClient || defaultApiClient;
  const configPath = resolveConfigPath(deps);
  const credentialStore = deps.credentialStore || createCredentialStore(ctx, { filePath: credentialsFilePath(configPath) });
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const env = deps.env || process.env;
  const pendingAuths = new Map();

  const load = () => loadConfig({ configPath });
  const save = (cfg) => saveConfig(cfg, { configPath });

  function pruneAuthorizations() {
    const current = now();
    for (const [id, req] of pendingAuths) {
      if (req.status !== 'pending' || current > req.expiresAtMs) {
        if (req.status === 'pending' && current > req.expiresAtMs) req.status = 'expired';
      }
    }
    while (pendingAuths.size > MAX_TRACKED_AUTHORIZATIONS) {
      const oldestKey = pendingAuths.keys().next().value;
      if (oldestKey === undefined) break;
      pendingAuths.delete(oldestKey);
    }
  }

  function activePendingCount() {
    const current = now();
    let count = 0;
    for (const req of pendingAuths.values()) {
      if (req.status === 'pending' && current <= req.expiresAtMs) count += 1;
    }
    return count;
  }

  async function readGithubTokenRecord(githubApiUrl) {
    let record;
    try {
      record = await credentialStore.read(GITHUB_CREDENTIAL_ID);
    } catch {
      return { token: '', source: 'none' };
    }
    const payload = record?.payload;
    if (
      payload &&
      typeof payload.token === 'string' &&
      isHeaderSafeSecret(payload.token) &&
      payload.origin === originOf(githubApiUrl)
    ) {
      return { token: payload.token, source: 'stored' };
    }
    if (isOfficialGithubApi(githubApiUrl)) {
      const envToken = cleanText(env?.GITHUB_TOKEN);
      if (envToken && isHeaderSafeSecret(envToken)) {
        return { token: envToken, source: 'env' };
      }
    }
    return { token: '', source: 'none' };
  }

  async function readAccountCredential(accountId, serverUrl) {
    const record = await credentialStore.read(accountId);
    const payload = record?.payload;
    if (!payload || typeof payload.token !== 'string' || !isHeaderSafeSecret(payload.token)) {
      return null;
    }
    if (payload.origin && payload.origin !== originOf(serverUrl)) {
      return null;
    }
    return {
      token: payload.token,
      authType: payload.authType === 'api-key' ? 'api-key' : 'device',
    };
  }

  async function upsertConnectedAccount(cfg, user, { token, authType }) {
    const userId = cleanText(user?.id);
    if (!userId) {
      throw new ApiError('Kaneo 没有返回有效的用户标识，无法完成连接。', { code: 'INVALID_RESPONSE' });
    }
    const id = accountIdForUser(userId);
    const origin = originOf(cfg.serverUrl);
    await credentialStore.write(id, {
      kind: 'grant',
      payload: { version: 1, type: 'kaneo-token', token, authType, origin },
    });
    const entry = {
      id,
      userId,
      name: cleanText(user?.name) || cleanText(user?.email) || userId,
      email: cleanText(user?.email),
      role: cleanText(user?.role),
      authType,
      addedAt: new Date(now()).toISOString(),
      status: 'ok',
    };
    const nextAccounts = cfg.accounts.filter((item) => item.id !== id);
    nextAccounts.unshift(entry);
    const saved = save({ ...cfg, activeAccountId: id, accounts: nextAccounts });
    return { account: saved.accounts.find((a) => a.id === id) || entry, config: saved };
  }

  async function getState() {
    const cfg = load();
    const gh = await readGithubTokenRecord(cfg.githubApiUrl);
    return {
      serverUrl: cfg.serverUrl,
      githubApiUrl: cfg.githubApiUrl,
      hasGithubToken: Boolean(gh.token),
      githubTokenSource: gh.source,
      repoMappings: cfg.repoMappings,
      activeAccountId: cfg.activeAccountId,
      accounts: cfg.accounts,
      credentialStoreKind: credentialStore.kind(),
    };
  }

  async function saveSettings(patch) {
    if (!isPlainObject(patch)) {
      throw new ApiError('配置更新参数格式不正确。', { code: 'INVALID_REQUEST' });
    }
    for (const key of Object.keys(patch)) {
      if (!SETTINGS_PATCH_KEYS.has(key)) {
        throw new ApiError(`不支持的配置项：${key}。`, { code: 'INVALID_REQUEST' });
      }
    }
    const cfg = load();
    let nextServerUrl = cfg.serverUrl;
    let nextAccounts = cfg.accounts;
    let nextActiveAccountId = cfg.activeAccountId;
    let disconnected = false;

    if (patch.serverUrl !== undefined) {
      nextServerUrl = normalizeServerUrl(patch.serverUrl);
      if (nextServerUrl !== cfg.serverUrl && cfg.accounts.length > 0) {
        if (patch.disconnectAccounts !== true) {
          throw new ApiError('更换服务器地址会断开当前已连接的全部账户，请确认后再保存。', {
            code: 'CONFIRM_SERVER_CHANGE',
          });
        }
        for (const account of cfg.accounts) {
          await credentialStore.remove(account.id);
        }
        pendingAuths.clear();
        nextAccounts = [];
        nextActiveAccountId = null;
        disconnected = true;
      } else if (nextServerUrl !== cfg.serverUrl) {
        pendingAuths.clear();
      }
    }

    let nextGithubApiUrl = cfg.githubApiUrl;
    if (patch.githubApiUrl !== undefined) {
      nextGithubApiUrl = normalizeGithubApiUrl(patch.githubApiUrl);
      if (originOf(nextGithubApiUrl) !== originOf(cfg.githubApiUrl) && patch.githubToken === undefined) {
        await credentialStore.remove(GITHUB_CREDENTIAL_ID);
      }
    }

    if (patch.clearGithubToken === true) {
      await credentialStore.remove(GITHUB_CREDENTIAL_ID);
    } else if (patch.githubToken !== undefined) {
      const rawToken = typeof patch.githubToken === 'string' ? patch.githubToken.trim() : '';
      if (!rawToken) {
        await credentialStore.remove(GITHUB_CREDENTIAL_ID);
      } else {
        if (!isHeaderSafeSecret(rawToken)) {
          throw new ApiError('GitHub Token 包含非法空白或不可见字符，请重新复制后粘贴。', { code: 'INVALID_ARGUMENT' });
        }
        await credentialStore.write(GITHUB_CREDENTIAL_ID, {
          kind: 'grant',
          payload: { version: 1, type: 'github-token', token: rawToken, origin: originOf(nextGithubApiUrl) },
        });
      }
    }

    let nextRepoMappings = cfg.repoMappings;
    if (patch.repoMappings !== undefined) {
      if (!Array.isArray(patch.repoMappings)) {
        throw new ApiError('项目与仓库映射必须是数组。', { code: 'INVALID_ARGUMENT' });
      }
      const validated = [];
      for (const item of patch.repoMappings) {
        if (!item || typeof item !== 'object') continue;
        const projectKey = cleanText(item.projectKey);
        const repo = cleanText(item.repo);
        if (!projectKey && !repo) continue;
        const normalized = normalizeRepoMapping(item);
        if (!normalized) {
          throw new ApiError(`仓库映射格式无效（项目「${projectKey || '未填'}」→「${repo || '未填'}」），仓库应写成 owner/repo。`, {
            code: 'INVALID_ARGUMENT',
          });
        }
        validated.push(normalized);
      }
      nextRepoMappings = validated;
    }

    save({
      serverUrl: nextServerUrl,
      githubApiUrl: nextGithubApiUrl,
      activeAccountId: nextActiveAccountId,
      accounts: nextAccounts,
      repoMappings: nextRepoMappings,
    });
    const state = await getState();
    return { state, disconnected };
  }

  async function testConnection(serverUrl, signal) {
    const cfg = load();
    const target = serverUrl !== undefined && String(serverUrl).trim() ? normalizeServerUrl(serverUrl) : cfg.serverUrl;
    await apiClient.probeHealth(target, { signal });
    return { ok: true, serverUrl: target, changed: target !== cfg.serverUrl };
  }

  async function startAuthorization(signal) {
    pruneAuthorizations();
    if (activePendingCount() >= MAX_ACTIVE_AUTHORIZATIONS) {
      throw new ApiError('当前已有多个进行中的授权请求，请先完成或取消后再试。', { code: 'TOO_MANY_PENDING' });
    }
    const cfg = load();
    const data = await apiClient.requestDeviceCode(cfg.serverUrl, KANEO_DEVICE_CLIENT_ID, { signal });
    const interval = clampNumber(data.interval, 1, 30, DEFAULT_POLL_INTERVAL_SECONDS);
    const expiresIn = clampNumber(data.expires_in, 60, 3600, DEFAULT_AUTHORIZATION_TTL_SECONDS);
    const expiresAtMs = now() + expiresIn * 1000;
    const requestId = `kauth_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const verifyUrl = resolveVerifyUrl(cfg.serverUrl, data);
    pendingAuths.set(requestId, {
      requestId,
      serverUrl: cfg.serverUrl,
      deviceCode: data.device_code,
      userCode: data.user_code,
      verifyUrl,
      interval,
      expiresAtMs,
      status: 'pending',
    });
    return {
      requestId,
      userCode: data.user_code,
      verifyUrl,
      interval,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async function pollAuthorization(requestId) {
    if (typeof requestId !== 'string' || !requestId) {
      throw new ApiError('缺少授权请求标识。', { code: 'INVALID_REQUEST' });
    }
    const req = pendingAuths.get(requestId);
    if (!req) return { status: 'expired', message: '授权请求不存在或已过期，请重新发起。' };
    const cfg = load();
    if (cfg.serverUrl !== req.serverUrl) {
      pendingAuths.delete(requestId);
      return { status: 'error', message: '服务器地址已经变更，这次授权作废，请重新连接账户。' };
    }
    if (req.status === 'expired' || now() > req.expiresAtMs) {
      req.status = 'expired';
      return { status: 'expired' };
    }
    if (req.status !== 'pending') {
      return { status: req.status };
    }
    const polled = await apiClient.pollDeviceToken(req.serverUrl, KANEO_DEVICE_CLIENT_ID, req.deviceCode);
    if (polled.status === 'pending') return { status: 'pending' };
    if (polled.status === 'slow_down') {
      req.interval = Math.min(30, req.interval + 5);
      return { status: 'pending', interval: req.interval };
    }
    if (polled.status === 'denied' || polled.status === 'expired') {
      req.status = polled.status;
      return { status: polled.status };
    }
    const user = await apiClient.getCurrentUser({
      serverUrl: req.serverUrl,
      token: polled.accessToken,
      authType: 'device',
    });
    const { account } = await upsertConnectedAccount(cfg, user, {
      token: polled.accessToken,
      authType: 'device',
    });
    req.status = 'approved';
    const state = await getState();
    return { status: 'approved', account, state };
  }

  function cancelAuthorization(requestId) {
    if (typeof requestId === 'string' && requestId) {
      pendingAuths.delete(requestId);
    }
    return { ok: true };
  }

  async function connectWithApiKey(apiKey, signal) {
    const raw = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!raw) throw new ApiError('请填写 Kaneo API Key。', { code: 'INVALID_ARGUMENT' });
    if (!isHeaderSafeSecret(raw)) {
      throw new ApiError('API Key 包含空白或不可见字符，请重新复制后粘贴。', { code: 'INVALID_ARGUMENT' });
    }
    const cfg = load();
    const user = await apiClient.getCurrentUser(
      { serverUrl: cfg.serverUrl, token: raw, authType: 'api-key' },
      { signal },
    );
    const { account } = await upsertConnectedAccount(cfg, user, { token: raw, authType: 'api-key' });
    const state = await getState();
    return { account, state };
  }

  async function setActiveAccount(accountId) {
    if (typeof accountId !== 'string' || !accountId) {
      throw new ApiError('缺少账户标识。', { code: 'INVALID_REQUEST' });
    }
    const cfg = load();
    if (!cfg.accounts.some((item) => item.id === accountId)) {
      throw new ApiError('找不到对应的账户。', { code: 'NOT_FOUND' });
    }
    save({ ...cfg, activeAccountId: accountId });
    return { state: await getState() };
  }

  async function disconnectAccount(accountId) {
    if (typeof accountId !== 'string' || !accountId) {
      throw new ApiError('缺少账户标识。', { code: 'INVALID_REQUEST' });
    }
    const cfg = load();
    await credentialStore.remove(accountId);
    const nextAccounts = cfg.accounts.filter((item) => item.id !== accountId);
    let nextActive = cfg.activeAccountId;
    if (nextActive === accountId) {
      const candidate = nextAccounts.find((item) => item.status === 'ok') || nextAccounts[0] || null;
      nextActive = candidate ? candidate.id : null;
    }
    save({ ...cfg, activeAccountId: nextActive, accounts: nextAccounts });
    return { state: await getState() };
  }

  function markAccountStatus(accountId, status) {
    const cfg = load();
    if (!cfg.accounts.some((item) => item.id === accountId)) return;
    const nextAccounts = cfg.accounts.map((item) => (item.id === accountId ? { ...item, status } : item));
    save({ ...cfg, accounts: nextAccounts });
  }

  async function withActiveAccount(fn) {
    const cfg = load();
    const account = cfg.accounts.find((item) => item.id === cfg.activeAccountId) || null;
    if (!account) {
      return { ok: false, authRequired: authRequiredOutput('no-account', cfg.serverUrl, null) };
    }
    if (account.status === 'expired' || account.status === 'revoked') {
      return { ok: false, authRequired: authRequiredOutput(account.status, cfg.serverUrl, account) };
    }
    const cred = await readAccountCredential(account.id, cfg.serverUrl);
    if (!cred) {
      markAccountStatus(account.id, 'expired');
      return { ok: false, authRequired: authRequiredOutput('expired', cfg.serverUrl, account) };
    }
    try {
      const value = await fn({
        serverUrl: cfg.serverUrl,
        accountId: account.id,
        userId: account.userId,
        token: cred.token,
        authType: cred.authType,
        account,
      });
      return { ok: true, value };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'UNAUTHORIZED') {
        markAccountStatus(account.id, 'expired');
        return { ok: false, authRequired: authRequiredOutput('expired', cfg.serverUrl, account) };
      }
      throw error;
    }
  }

  async function getGithubConfig() {
    const cfg = load();
    const gh = await readGithubTokenRecord(cfg.githubApiUrl);
    return {
      apiUrl: cfg.githubApiUrl,
      token: gh.token,
      tokenSource: gh.source,
      repoMappings: cfg.repoMappings,
    };
  }

  async function describeConnection() {
    const state = await getState();
    const active = state.accounts.find((item) => item.id === state.activeAccountId) || null;
    const connected = Boolean(active && active.status === 'ok');
    return {
      connected,
      status: active ? active.status : 'no-account',
      serverUrl: state.serverUrl,
      account: active
        ? { id: active.id, userId: active.userId, name: active.name, email: active.email, role: active.role, authType: active.authType }
        : null,
      accountCount: state.accounts.length,
      hasGithubToken: state.hasGithubToken,
      repoMappingCount: state.repoMappings.length,
    };
  }

  return {
    getState,
    saveSettings,
    testConnection,
    startAuthorization,
    pollAuthorization,
    cancelAuthorization,
    connectWithApiKey,
    setActiveAccount,
    disconnectAccount,
    withActiveAccount,
    getGithubConfig,
    describeConnection,
  };
}
