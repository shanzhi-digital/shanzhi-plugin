// 可选 GitHub Compare Diff 客户端：用于按需求分支拉取净业务代码 Diff，辅助核验需求验收清单。
// 凭据安全边界：
// - 自定义 GitHub Token 绑定保存时的 githubApiUrl origin；
// - 环境变量 GITHUB_TOKEN 仅允许发往官方 https://api.github.com，绝不发往自定义地址。
import { ApiError } from './api-client.js';

export const OFFICIAL_GITHUB_API_URL = 'https://api.github.com';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const MAX_DIFF_FILES = 25;
const MAX_FILE_PATCH_CHARS = 1200;
const MAX_TOTAL_PATCH_CHARS = 16_000;
const MAX_COMMITS = 15;

const NOISE_PATH_PATTERNS = [
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|Gemfile\.lock|composer\.lock)$/iu,
  /(?:^|\/)(?:node_modules|dist|build|coverage|\.next|\.nuxt|vendor|target)\//iu,
  /\.(?:min\.js|min\.css|map|png|jpe?g|gif|webp|ico|svg|pdf|zip|tar|gz|tgz|jar|war|woff2?|ttf|eot|mp4|mp3|wav|dmg|exe|bin|lock)$/iu,
];

export function normalizeGithubApiUrl(raw) {
  const input = typeof raw === 'string' && raw.trim() ? raw.trim().replace(/\/+$/u, '') : OFFICIAL_GITHUB_API_URL;
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new ApiError('GitHub API 地址格式不正确，需要以 http:// 或 https:// 开头。', { code: 'INVALID_URL' });
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new ApiError('GitHub API 地址不合法。', { code: 'INVALID_URL' });
  }
  const pathname = parsed.pathname.replace(/\/+$/u, '');
  return `${parsed.origin}${pathname}`;
}

export function isOfficialGithubApi(apiUrl) {
  try {
    return new URL(apiUrl).origin === OFFICIAL_GITHUB_API_URL;
  } catch {
    return false;
  }
}

export function normalizeRepoName(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^https?:\/\/github\.com\//iu, '').replace(/\.git$/iu, '').replace(/^\/+|\/+$/gu, '');
  return REPO_PATTERN.test(cleaned) ? cleaned : '';
}

export function isNoiseFile(filename) {
  if (typeof filename !== 'string' || !filename) return true;
  return NOISE_PATH_PATTERNS.some((pattern) => pattern.test(filename));
}

function encodeRef(ref) {
  return String(ref)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function mapGithubError(status) {
  if (status === 401) return new ApiError('GitHub Token 无效或已过期，请在「设置 → 研发看板配置」更新。', { status, code: 'GITHUB_UNAUTHORIZED' });
  if (status === 403) return new ApiError('GitHub 拒绝了访问（可能是权限不足或触发了速率限制）。', { status, code: 'GITHUB_FORBIDDEN' });
  if (status === 404) return new ApiError('在 GitHub 上没有找到对应的仓库或分支。', { status, code: 'GITHUB_NOT_FOUND' });
  if (status >= 500) return new ApiError('GitHub 服务暂时不可用，请稍后重试。', { status, code: 'GITHUB_SERVER_ERROR' });
  return new ApiError(`GitHub 接口返回异常（HTTP ${status}）。`, { status, code: 'GITHUB_ERROR' });
}

export function createGithubClient({ fetchImpl = globalThis.fetch } = {}) {
  async function request(cfg, path, { timeoutMs = 15_000, signal } = {}) {
    const base = normalizeGithubApiUrl(cfg?.apiUrl);
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'shanzhi-kaneo-dsh-plugin',
    };
    if (cfg?.token) headers.Authorization = `Bearer ${cfg.token}`;
    const timeout = AbortSignal.timeout(timeoutMs);
    const mergedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

    let response;
    try {
      response = await fetchImpl(`${base}${path}`, { method: 'GET', headers, signal: mergedSignal });
    } catch (error) {
      if (signal?.aborted) throw new ApiError('GitHub 请求已取消。', { code: 'ABORTED' });
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new ApiError('连接 GitHub 超时，请检查网络或代理设置。', { code: 'GITHUB_TIMEOUT' });
      }
      throw new ApiError('无法连接到 GitHub 接口，请检查网络或地址配置。', { code: 'GITHUB_NETWORK_ERROR' });
    }
    if (!response.ok) throw mapGithubError(response.status);
    return response.json().catch(() => null);
  }

  return {
    async listBranches(cfg, repo, opts = {}) {
      const normalizedRepo = normalizeRepoName(repo);
      if (!normalizedRepo) throw new ApiError('仓库名格式应为 owner/repo。', { code: 'INVALID_ARGUMENT' });
      const data = await request(cfg, `/repos/${normalizedRepo}/branches?per_page=100`, opts);
      return (Array.isArray(data) ? data : [])
        .map((item) => ({ name: typeof item?.name === 'string' ? item.name : '', sha: typeof item?.commit?.sha === 'string' ? item.commit.sha : '' }))
        .filter((item) => item.name);
    },

    async compareBranches(cfg, repo, baseBranch, headBranch, opts = {}) {
      const normalizedRepo = normalizeRepoName(repo);
      if (!normalizedRepo) throw new ApiError('仓库名格式应为 owner/repo。', { code: 'INVALID_ARGUMENT' });
      const base = encodeRef(baseBranch || 'main');
      const head = encodeRef(headBranch);
      const data = (await request(cfg, `/repos/${normalizedRepo}/compare/${base}...${head}`, opts)) || {};
      const rawFiles = Array.isArray(data.files) ? data.files : [];
      const meaningful = [];
      let filteredNoiseCount = 0;
      let totalChars = 0;
      let patchTruncated = false;

      for (const file of rawFiles) {
        const filename = typeof file?.filename === 'string' ? file.filename : '';
        if (isNoiseFile(filename)) {
          filteredNoiseCount += 1;
          continue;
        }
        if (meaningful.length >= MAX_DIFF_FILES) {
          patchTruncated = true;
          continue;
        }
        let patch = typeof file?.patch === 'string' ? file.patch : '';
        if (patch.length > MAX_FILE_PATCH_CHARS) {
          patch = `${patch.slice(0, MAX_FILE_PATCH_CHARS)}\n...（单文件 Diff 已截断）`;
          patchTruncated = true;
        }
        if (totalChars + patch.length > MAX_TOTAL_PATCH_CHARS) {
          const remaining = Math.max(0, MAX_TOTAL_PATCH_CHARS - totalChars);
          patch = remaining > 80 ? `${patch.slice(0, remaining)}\n...（总 Diff 预算已满，已截断）` : '（总 Diff 预算已满，仅保留文件名与行数统计）';
          patchTruncated = true;
        }
        totalChars += patch.length;
        meaningful.push({
          filename,
          status: typeof file?.status === 'string' ? file.status : '',
          additions: Number.isFinite(Number(file?.additions)) ? Number(file.additions) : 0,
          deletions: Number.isFinite(Number(file?.deletions)) ? Number(file.deletions) : 0,
          patch,
        });
      }

      const rawCommits = Array.isArray(data.commits) ? data.commits : [];
      const commits = rawCommits.slice(-MAX_COMMITS).map((c) => ({
        sha: typeof c?.sha === 'string' ? c.sha.slice(0, 8) : '',
        message: typeof c?.commit?.message === 'string' ? c.commit.message.split('\n')[0].slice(0, 120) : '',
        author: typeof c?.commit?.author?.name === 'string' ? c.commit.author.name : typeof c?.author?.login === 'string' ? c.author.login : '',
        date: typeof c?.commit?.author?.date === 'string' ? c.commit.author.date.slice(0, 16).replace('T', ' ') : '',
      }));

      return {
        repo: normalizedRepo,
        baseBranch: baseBranch || 'main',
        headBranch,
        status: typeof data.status === 'string' ? data.status : '',
        aheadBy: Number.isFinite(Number(data.ahead_by)) ? Number(data.ahead_by) : 0,
        behindBy: Number.isFinite(Number(data.behind_by)) ? Number(data.behind_by) : 0,
        totalCommits: rawCommits.length,
        commits,
        totalChangedFiles: rawFiles.length,
        meaningfulFileCount: rawFiles.length - filteredNoiseCount,
        filteredNoiseCount,
        patchTruncated,
        files: meaningful,
      };
    },
  };
}

export const defaultGithubClient = createGithubClient();
