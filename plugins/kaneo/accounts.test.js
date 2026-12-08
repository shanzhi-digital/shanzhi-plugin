import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccountManager } from './accounts.js';
import { ApiError } from './api-client.js';

const dir = mkdtempSync(join(tmpdir(), 'kaneo-acc-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

function fakeApi(overrides = {}) {
  return {
    async probeHealth() { return { ok: true, status: 200 }; },
    async requestDeviceCode(serverUrl) {
      return {
        device_code: 'dev-code-1',
        user_code: 'ABCD-1234',
        verification_uri: `${serverUrl}/device`,
        interval: 2,
        expires_in: 600,
      };
    },
    async pollDeviceToken() { return { status: 'approved', accessToken: 'dev-token-secret' }; },
    async getCurrentUser(cfg) {
      if (cfg.token === 'bad-key') throw new ApiError('unauthorized', { status: 401, code: 'UNAUTHORIZED' });
      return { id: 'User_ABC_1', name: '王五', email: 'wang@test.com', role: 'admin' };
    },
    ...overrides,
  };
}

test('浏览器 Device Flow 授权、凭据隔离存储、API Key 连接及换服务器断开确认', async () => {
  const configPath = join(dir, 'dsh-config.json');
  const accounts = createAccountManager(null, { configPath, apiClient: fakeApi(), env: {} });

  // 1. 无副作用 testConnection
  const probed = await accounts.testConnection('http://kaneo-new.local:5178');
  assert.equal(probed.ok, true);
  assert.equal(probed.changed, true);
  assert.equal((await accounts.getState()).serverUrl, 'http://49.234.186.241:3245');

  // 2. 浏览器设备授权
  const req = await accounts.startAuthorization();
  assert.equal(req.userCode, 'ABCD-1234');
  assert.equal(req.verifyUrl, 'http://49.234.186.241:3245/device?user_code=ABCD-1234');
  const polled = await accounts.pollAuthorization(req.requestId);
  assert.equal(polled.status, 'approved');
  assert.equal(polled.account.name, '王五');

  // 确认 dsh-config.json 绝不含明文令牌
  const rawConfig = readFileSync(configPath, 'utf8');
  assert.equal(rawConfig.includes('dev-token-secret'), false);

  // 3. API Key 连接另一个账户 + GitHub Token 按 origin 隔离
  const api2 = createAccountManager(null, {
    configPath,
    apiClient: fakeApi({
      async getCurrentUser() { return { id: 'User_Key_2', name: '李四', email: 'li@test.com', role: 'member' }; },
    }),
    env: { GITHUB_TOKEN: 'env_official_only' },
  });
  const keyRes = await api2.connectWithApiKey('kaneo_api_key_xyz');
  assert.equal(keyRes.account.authType, 'api-key');
  assert.equal((await api2.getState()).accounts.length, 2);

  // 环境变量 GITHUB_TOKEN 只对官方 api.github.com 生效
  let gh = await api2.getGithubConfig();
  assert.equal(gh.token, 'env_official_only');
  assert.equal(gh.tokenSource, 'env');

  // 保存自定义 GitHub Token 与仓库映射
  await api2.saveSettings({
    githubToken: 'ghp_custom_secret',
    repoMappings: [{ projectKey: 'MYF', repo: 'org/my-repo', baseBranch: 'dev' }],
  });
  // 校验写入本地凭据文件的所有记录均使用宿主合法的 kind: "grant"
  const credFile = JSON.parse(readFileSync(join(dir, 'credentials.json'), 'utf8'));
  for (const rec of Object.values(credFile.records)) {
    assert.equal(rec.kind, 'grant');
  }
  gh = await api2.getGithubConfig();
  assert.equal(gh.token, 'ghp_custom_secret');
  assert.equal(gh.tokenSource, 'stored');
  assert.equal(gh.repoMappings.length, 1);

  // 更换 githubApiUrl origin 时自动清除旧 GitHub Token，也不把 env token 发给非官方地址
  await api2.saveSettings({ githubApiUrl: 'https://ghe.corp.local/api/v3' });
  gh = await api2.getGithubConfig();
  assert.equal(gh.token, '');
  assert.equal(gh.tokenSource, 'none');

  // 更换 Kaneo serverUrl 未传 disconnectAccounts 须拒绝；传 true 后清空旧账户
  await assert.rejects(
    () => api2.saveSettings({ serverUrl: 'http://other.local:5178' }),
    (err) => err.code === 'CONFIRM_SERVER_CHANGE',
  );
  const changed = await api2.saveSettings({ serverUrl: 'http://other.local:5178', disconnectAccounts: true });
  assert.equal(changed.disconnected, true);
  assert.equal(changed.state.accounts.length, 0);
});

test('业务接口遇 401 返回 kaneo-auth-required 并标记账户过期，503 正常抛出不误标', async () => {
  const configPath = join(dir, 'auth-err.json');
  const accounts = createAccountManager(null, { configPath, apiClient: fakeApi(), env: {} });
  await accounts.connectWithApiKey('good_key');

  // 503 保持账户 ok
  await assert.rejects(
    () => accounts.withActiveAccount(async () => { throw new ApiError('服务暂时不可用', { status: 503, code: 'SERVER_ERROR' }); }),
    (err) => err.code === 'SERVER_ERROR',
  );
  assert.equal((await accounts.getState()).accounts[0].status, 'ok');

  // 401 返回 authRequired 并标记 expired
  const res = await accounts.withActiveAccount(async () => {
    throw new ApiError('授权过期', { status: 401, code: 'UNAUTHORIZED' });
  });
  assert.equal(res.ok, false);
  assert.equal(res.authRequired.kind, 'kaneo-auth-required');
  assert.equal(res.authRequired.reason, 'expired');
  assert.equal((await accounts.getState()).accounts[0].status, 'expired');
});
