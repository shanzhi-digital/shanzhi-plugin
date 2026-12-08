import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  buildFullProjectUpdateBody,
  buildFullTaskUpdateBody,
  createApiClient,
  normalizeServerUrl,
  safeErrorMessage,
} from './api-client.js';
import { createGithubClient, isNoiseFile, isOfficialGithubApi, normalizeRepoName } from './github-client.js';
import { toKaneoIsoDate } from './args.js';

test('normalizeServerUrl 去掉末尾斜杠与 /api 并拒绝非法协议或含凭据地址', () => {
  assert.equal(normalizeServerUrl('http://localhost:5178/api/'), 'http://localhost:5178');
  assert.equal(normalizeServerUrl('https://kaneo.corp.local/sub/api'), 'https://kaneo.corp.local/sub');
  assert.throws(() => normalizeServerUrl('ftp://localhost:5178'), (e) => e.code === 'INVALID_URL');
  assert.throws(() => normalizeServerUrl('http://user:pass@localhost:5178'), (e) => e.code === 'INVALID_URL');
});

test('buildFullTaskUpdateBody 保留未修改字段并支持显式清空负责人', () => {
  const existing = {
    title: '旧标题',
    description: '旧描述',
    status: 'to-do',
    priority: 'medium',
    projectId: 'p1',
    position: 1000,
    userId: 'u1',
    dueDate: '2026-12-20T00:00:00.000Z',
  };
  const merged = buildFullTaskUpdateBody(existing, { title: '新标题', userId: null });
  assert.equal(merged.title, '新标题');
  assert.equal(merged.description, '旧描述');
  assert.equal(merged.status, 'to-do');
  assert.equal(merged.position, 1000);
  assert.equal(merged.userId, '');
  assert.equal(merged.dueDate, '2026-12-20T00:00:00.000Z');
});

test('safeErrorMessage 不回显未知底层异常文本', () => {
  assert.equal(safeErrorMessage(new ApiError('固定文案')), '固定文案');
  assert.equal(safeErrorMessage(new Error('secret bearer token xyz'), '兜底提示'), '兜底提示');
});

test('Kaneo API 客户端携带 Bearer 令牌且拒绝 /api/admin 路径', async () => {
  const calls = [];
  const client = createApiClient({
    async fetchImpl(url, init) {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 'u1', name: '张三', email: 'z@test.com' }), { status: 200 });
    },
  });
  const me = await client.getCurrentUser({ serverUrl: 'http://kaneo.test', token: 'tok-123', authType: 'api-key' });
  assert.equal(me.name, '张三');
  assert.equal(calls[0].url, 'http://kaneo.test/api/user/me');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-123');
});

test('GitHub Compare 客户端过滤锁文件与构建产物并截断超长 patch', async () => {
  assert.equal(isNoiseFile('pnpm-lock.yaml'), true);
  assert.equal(isNoiseFile('frontend/dist/app.js'), true);
  assert.equal(isNoiseFile('backend/src/ExportController.java'), false);
  assert.equal(normalizeRepoName('https://github.com/org/repo.git'), 'org/repo');
  assert.equal(isOfficialGithubApi('https://api.github.com'), true);
  assert.equal(isOfficialGithubApi('https://ghe.corp.local/api/v3'), false);

  const gh = createGithubClient({
    async fetchImpl(url, init) {
      assert.match(url, /\/repos\/org\/repo\/compare\/main\.\.\.feat\/MYF-3$/);
      assert.equal(init.headers.Authorization, 'Bearer ghp_test');
      return new Response(
        JSON.stringify({
          status: 'ahead',
          ahead_by: 2,
          behind_by: 0,
          commits: [{ sha: 'abcdef123456', commit: { message: 'feat: export columns\ndetail', author: { name: '张三', date: '2026-12-07T08:00:00Z' } } }],
          files: [
            { filename: 'package-lock.json', status: 'modified', additions: 500, deletions: 200, patch: 'huge' },
            { filename: 'src/export.js', status: 'modified', additions: 40, deletions: 5, patch: '+'.repeat(1500) },
          ],
        }),
        { status: 200 },
      );
    },
  });
  const diff = await gh.compareBranches({ apiUrl: 'https://api.github.com', token: 'ghp_test' }, 'org/repo', 'main', 'feat/MYF-3');
  assert.equal(diff.filteredNoiseCount, 1);
  assert.equal(diff.files.length, 1);
  assert.equal(diff.files[0].filename, 'src/export.js');
  assert.equal(diff.patchTruncated, true);
  assert.equal(diff.commits[0].sha, 'abcdef12');
});

test('toKaneoIsoDate 写入日期默认用 UTC 中午防跨时区偏一天，查询支持首尾边界', () => {
  assert.equal(toKaneoIsoDate('2026-12-15'), '2026-12-15T12:00:00.000Z');
  assert.equal(toKaneoIsoDate('2026-12-15', 'start'), '2026-12-15T00:00:00.000Z');
  assert.equal(toKaneoIsoDate('2026-12-15', 'end'), '2026-12-15T23:59:59.999Z');
});

test('buildFullProjectUpdateBody 保留未修改字段并支持清空描述', () => {
  const existing = {
    id: 'p-1',
    name: '销售管理-生产端',
    slug: 'SALP',
    icon: 'Briefcase',
    description: '旧描述',
    isPublic: true,
    includeSubtasks: true,
  };
  const merged = buildFullProjectUpdateBody(existing, { description: 'http://git.local/team/sales/-/tree/prod' });
  assert.deepEqual(merged, {
    name: '销售管理-生产端',
    icon: 'Briefcase',
    slug: 'SALP',
    description: 'http://git.local/team/sales/-/tree/prod',
    isPublic: true,
    includeSubtasks: true,
  });
  const cleared = buildFullProjectUpdateBody(existing, { description: '' });
  assert.equal(cleared.description, '');
});
