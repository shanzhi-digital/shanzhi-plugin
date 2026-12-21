import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { ApiError, httpsAgentFor, isTlsError, normalizeMirrorUrl, normalizeServerUrl } from './api-client.js';

// 原生二进制（echomind-capture / echomind-transcribe）定位、SHA-256 校验与按需镜像下载。
// 查找优先级：
//   1. 环境变量 ECHOMIND_BIN_DIR（开发联调指向 erji/apps/desktop/src-tauri/binaries）；
//   2. DSH 工作区/数据区 <dataRoot>/bin/<platform>-<arch>/<filename>；
//   3. 本机已安装独立版 EchoMind App 中的只读二进制（若存在）。
// 下载后先落临时文件 → 校验长度和 SHA-256→ chmod 0755 → 原子重命名。

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST_PATH = join(__dirname, 'runtime-manifest.json');
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 180_000;

export function platformKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`;
}

export function loadRuntimeManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
  const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  return raw && typeof raw === 'object' ? raw : { version: '0.0.0', platforms: {} };
}

export function sha256File(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolveHash(hash.digest('hex')));
    stream.on('error', rejectHash);
  });
}

function isExecutableFile(filePath, { requireSize = 0, platform = process.platform } = {}) {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || !stat.size || (requireSize > 0 && stat.size !== requireSize)) return false;
    if (platform !== 'win32') accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function downloadable(spec) {
  return Boolean(spec?.artifact && spec.bytes > 0 && /^[a-f0-9]{64}$/iu.test(spec.sha256));
}

function checkAbort(signal) {
  if (signal?.aborted) throw new ApiError('已取消下载。', { code: 'CANCELLED' });
}

async function downloadStreamToFile(urlString, destPath, { onProgress, signal, caPem, bytes }) {
  let parsed = new URL(urlString);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    checkAbort(signal);
    const secure = parsed.protocol === 'https:';
    if ((!secure && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
      throw new ApiError('二进制下载地址无效。', { code: 'INVALID_URL' });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    timer.unref?.();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const res = await new Promise((resolveResponse, reject) => {
        const request = secure ? httpsRequest : httpRequest;
        const req = request(parsed, {
          method: 'GET', signal: controller.signal, agent: secure ? httpsAgentFor(parsed, caPem) : undefined,
        }, resolveResponse);
        req.on('error', reject);
        req.end();
      });
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.destroy();
        parsed = new URL(res.headers.location, parsed);
        continue;
      }
      if (status < 200 || status >= 300) {
        res.destroy();
        throw new ApiError('下载二进制失败（HTTP ' + status + '）。', {
          code: 'DOWNLOAD_FAILED', status, retryable: status >= 500 || status === 408,
        });
      }
      const total = Number(res.headers['content-length']) || bytes;
      let received = 0;
      res.on('data', (chunk) => {
        received += chunk.length;
        if (received > bytes) {
          res.destroy(new ApiError('下载文件超过预期大小，已拒绝安装。', { code: 'CHECKSUM_MISMATCH' }));
        } else onProgress?.({ received, total });
      });
      await pipeline(res, createWriteStream(destPath, { mode: 0o700 }), { signal: controller.signal });
      return;
    } catch (error) {
      checkAbort(signal);
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted) throw new ApiError('下载二进制超时，请检查网络。', { code: 'TIMEOUT', retryable: true });
      if (isTlsError(error.code)) throw new ApiError('组件镜像服务器证书校验失败，请检查证书和地址。', { code: 'TLS_ERROR' });
      if (['ENOSPC', 'EACCES', 'EROFS', 'EPERM'].includes(error.code)) {
        throw new ApiError('写入组件失败，请检查磁盘空间与权限。', { code: 'IO_ERROR' });
      }
      throw new ApiError('无法连接组件镜像，请检查网络。', { code: 'DOWNLOAD_FAILED', retryable: true });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  throw new ApiError('下载二进制时重定向次数过多。', { code: 'DOWNLOAD_FAILED' });
}

export function createBinaryManager({
  paths,
  getMirrorUrl = () => '',
  getServerUrl = () => '',
  caPem,
  manifestPath = DEFAULT_MANIFEST_PATH,
  platform = process.platform,
  arch = process.arch,
  envBinDir = () => process.env.ECHOMIND_BIN_DIR || '',
  extraSearchDirs = null,
  downloader = downloadStreamToFile,
} = {}) {
  const key = platformKey(platform, arch);
  const manifest = loadRuntimeManifest(manifestPath);
  const platformSpec = manifest.platforms?.[key] || null;
  let installing = null;
  let installProgress = null;

  function installedBinDir() {
    return join(paths.binRoot, key);
  }

  function defaultExternalDirs() {
    if (Array.isArray(extraSearchDirs)) return extraSearchDirs;
    const dirs = [];
    if (platform === 'darwin') {
      dirs.push('/Applications/EchoMind.app/Contents/MacOS');
      dirs.push(join(homedir(), 'Applications', 'EchoMind.app', 'Contents', 'MacOS'));
    } else if (platform === 'win32' && process.env.LOCALAPPDATA) {
      dirs.push(join(process.env.LOCALAPPDATA, 'EchoMind'));
    }
    return dirs;
  }

  function resolveBinary(kind) {
    if (!platformSpec || !platformSpec[kind]) {
      return {
        kind,
        ready: false,
        supported: false,
        path: null,
        source: 'unsupported',
        spec: null,
      };
    }
    const spec = platformSpec[kind];
    const names = [spec.filename, spec.artifact].filter(Boolean);

    // 1. 环境变量覆盖目录（开发联调优先）
    const envDir = String(envBinDir() || '').trim();
    if (envDir) {
      for (const name of names) {
        const candidate = resolve(join(envDir, name));
        if (isExecutableFile(candidate, { platform })) {
          return { kind, ready: true, supported: true, path: candidate, source: 'env', spec };
        }
      }
    }

    // 2. DSH 工作区/数据区 bin/<platform>-<arch>/
    const managedDir = installedBinDir();
    for (const name of names) {
      const candidate = join(managedDir, name);
      if (isExecutableFile(candidate, { platform, requireSize: spec.bytes })) {
        return { kind, ready: true, supported: true, path: candidate, source: 'dsh-bin', spec };
      }
    }

    // 3. 已安装独立版 EchoMind 的可复用二进制
    for (const extDir of defaultExternalDirs()) {
      for (const name of names) {
        const candidate = join(extDir, name);
        if (isExecutableFile(candidate, { platform })) {
          return { kind, ready: true, supported: true, path: candidate, source: 'echomind-app', spec };
        }
      }
    }

    return { kind, ready: false, supported: true, path: null, source: 'missing', spec };
  }

  function mirror(mirrorUrl) {
    const custom = normalizeMirrorUrl(mirrorUrl) || normalizeMirrorUrl(getMirrorUrl());
    if (custom) return { effectiveMirrorUrl: custom, mirrorSource: 'custom' };
    const url = getServerUrl()?.trim();
    if (!url) return { effectiveMirrorUrl: '', mirrorSource: 'none' };
    return { effectiveMirrorUrl: normalizeServerUrl(url) + '/runtime/' + manifest.version, mirrorSource: 'default' };
  }

  function getStatus(mirrorUrl) {
    const capture = resolveBinary('capture');
    const transcribe = resolveBinary('transcribe');
    return {
      platform: key,
      supported: Boolean(platformSpec),
      ready: capture.ready && transcribe.ready,
      installing: Boolean(installing),
      installProgress,
      binDir: installedBinDir(),
      modelsDir: process.env.ECHOMIND_MODELS_DIR?.trim() || paths.modelsDir,
      manifestVersion: manifest.version,
      ...mirror(mirrorUrl),
      capture: {
        ready: capture.ready,
        supported: capture.supported,
        downloadable: downloadable(capture.spec),
        source: capture.source,
        path: capture.path,
        bytes: capture.spec?.bytes || 0,
      },
      transcribe: {
        ready: transcribe.ready,
        supported: transcribe.supported,
        downloadable: downloadable(transcribe.spec),
        source: transcribe.source,
        path: transcribe.path,
        bytes: transcribe.spec?.bytes || 0,
      },
    };
  }

  async function installOne(kind, { mirrorUrl, onProgress, signal } = {}) {
    const existing = resolveBinary(kind);
    if (!existing.supported || !existing.spec) {
      throw new ApiError(`当前平台（${key}）暂不支持 ${kind} 原生模块。`, { code: 'UNSUPPORTED_PLATFORM' });
    }
    if (!downloadable(existing.spec)) {
      throw new ApiError('当前平台的 ' + kind + ' 组件缺少已验证的大小或 SHA-256，暂不可下载。', { code: 'ARTIFACT_UNAVAILABLE' });
    }
    const base = mirror(mirrorUrl).effectiveMirrorUrl;
    if (!base) {
      throw new ApiError(
        '尚未配置 EchoMind 原生组件镜像地址：请在「设置 → EchoMind 会议配置 → 高级设置」填写二进制镜像地址，或设置环境变量 ECHOMIND_BIN_DIR 指向本地编译目录。',
        { code: 'MIRROR_NOT_CONFIGURED' },
      );
    }

    const spec = existing.spec;
    const downloadUrl = `${base}/${spec.artifact}`;
    const destDir = installedBinDir();
    mkdirSync(destDir, { recursive: true, mode: 0o755 });
    const destPath = join(destDir, spec.filename);
    const tmpPath = `${destPath}.${randomUUID()}.tmp`;

    try {
      const options = {
        caPem, bytes: spec.bytes,
        signal,
        onProgress: (p) => {
          installProgress = { kind, received: p.received, total: p.total || spec.bytes || 0 };
          if (typeof onProgress === 'function') onProgress(installProgress);
        },
      };
      for (let attempt = 0; ; attempt++) {
        checkAbort(signal);
        try {
          await downloader(downloadUrl, tmpPath, options);
          break;
        } catch (error) {
          if (attempt || !(error.retryable || ['NETWORK_ERROR', 'TIMEOUT', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code))) throw error;
          rmSync(tmpPath, { force: true });
        }
      }
      if (statSync(tmpPath).size !== spec.bytes || await sha256File(tmpPath) !== spec.sha256.toLowerCase()) {
        throw new ApiError('下载组件的文件大小或 SHA-256 不一致，已拒绝安装。', { code: 'CHECKSUM_MISMATCH' });
      }
      checkAbort(signal);
      if (platform !== 'win32') {
        chmodSync(tmpPath, 0o755);
      }
      renameSync(tmpPath, destPath);
      return destPath;
    } catch (error) {
      try {
        if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
      throw error;
    }
  }

  async function installMissing({ mirrorUrl, force = false, onProgress, signal } = {}) {
    checkAbort(signal);
    if (installing) return installing;
    installing = (async () => {
      await Promise.resolve();
      try {
        for (const kind of ['capture', 'transcribe']) {
          const info = resolveBinary(kind);
          if (force || !info.ready) {
            await installOne(kind, { mirrorUrl, onProgress, signal });
          }
        }
      } finally {
        installProgress = null;
        installing = null;
      }
      return getStatus(mirrorUrl);
    })();
    return installing;
  }

  return {
    platform: key,
    resolveBinary,
    getStatus,
    installMissing,
  };
}
