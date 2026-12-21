import { spawn } from 'node:child_process';
import { linkSync, mkdtempSync, cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { originOf } from './config-store.js';
import { ApiError, DEFAULT_PILOT_ORIGIN, httpsAgentFor, normalizeMirrorUrl, normalizeServerUrl } from './api-client.js';

// echomind-transcribe 本机离线转写与声纹提取管理器（Rust + sherpa-onnx）。
// - 单并发串行队列：单次转写峰值内存 ~550 MB，一次只跑一场会议；
// - 独立子进程运行：避免 onnxruntime 异常崩溃波及 DSH 主进程，跑完立即释放内存；
// - 自动复用本机独立版 EchoMind.app 随包或数据目录里已就绪的 4 个离线语音模型，免重复下载；
// - 声纹提取结果（192 维向量）仅在宿主内存流转，不落盘、不返回给前端或模型。

const MODELS_STATUS_TIMEOUT_MS = 15_000;
const VOICES_TIMEOUT_MS = 180_000;
const REQUIRED_MODEL_IDS = Object.freeze(['asr', 'vad', 'segmentation', 'embedding']);

function isRegularFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function hasAllModelStamps(dir) {
  if (!dir) return false;
  return REQUIRED_MODEL_IDS.every((id) => isRegularFile(join(dir, id, '.ready')));
}

function canSeed(dir) {
  try {
    const stamp = readFileSync(join(dir, '.ready'), 'utf8').split(/\r?\n/u)[0];
    return /^[a-f0-9]{64}$/iu.test(stamp) && readdirSync(dir, { withFileTypes: true }).some(
      (entry) => entry.isFile() && /\.onnx$/iu.test(entry.name) && statSync(join(dir, entry.name)).size > 0,
    );
  } catch { return false; }
}

// 仅允许本次子进程访问固定镜像的模型路径。上游始终由 Node 严格校验证书。
async function startModelBridge(mirror, caPem) {
  const prefix = '/' + randomUUID();
  const base = new URL(mirror);
  const agent = httpsAgentFor(base, caPem);
  const upstreams = new Set();
  let mirrorFailed = false;
  const server = createServer((req, res) => {
    const suffix = req.url.slice(prefix.length);
    if (!['GET', 'HEAD'].includes(req.method) || !req.url.startsWith(prefix + '/') ||
        !/^\/[a-zA-Z0-9._+/-]+$/u.test(suffix) || suffix.split('/').includes('..')) {
      res.writeHead(404).end();
      return;
    }
    const target = new URL(base);
    target.pathname = base.pathname.replace(/\/+$/u, '') + suffix;
    const headers = req.headers.range ? { Range: req.headers.range } : {};
    const upstream = request(target, { agent, method: req.method, headers }, (reply) => {
      const status = reply.statusCode || 502;
      if (status === 404 || status >= 500) mirrorFailed = true;
      const forwarded = {};
      for (const key of ['content-length', 'content-range', 'accept-ranges', 'content-type']) {
        if (reply.headers[key] !== undefined) forwarded[key] = reply.headers[key];
      }
      res.writeHead(status, forwarded);
      reply.on('error', () => { mirrorFailed = true; res.destroy(); });
      reply.pipe(res);
    });
    upstreams.add(upstream);
    upstream.once('close', () => upstreams.delete(upstream));
    upstream.on('error', () => {
      mirrorFailed = true;
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
    res.once('close', () => upstream.destroy());
    upstream.end();
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port + prefix,
    failed: () => mirrorFailed,
    close: () => new Promise((resolveClose) => {
      server.close(resolveClose);
      server.closeAllConnections();
      for (const upstream of upstreams) upstream.destroy();
    }),
  };
}

export class ModelsMissingError extends ApiError {
  constructor(message) {
    super(message || '语音转写模型尚未下载完成，请先下载模型（约 200 MB）后再转写。', {
      code: 'MODELS_MISSING',
    });
    this.name = 'ModelsMissingError';
  }
}

export function createTranscriberManager({
  binaryManager,
  paths,
  getModelMirrorUrl = () => '',
  getServerUrl = () => '',
  caPem,
  downloadStallMs = 120_000,
  transcribeStallMs = 600_000,
  spawnImpl = spawn,
  platform = process.platform,
  extraModelsDirs = null,
} = {}) {
  let queueTail = Promise.resolve();
  let downloadingPromise = null;
  let downloadProgress = null;
  let verifiedModelsDir = null;
  const activeChildren = new Set();
  let disposed = false;
  const targetDir = () => resolve(process.env.ECHOMIND_MODELS_DIR?.trim() || paths.modelsDir);

  function resolveTranscribeInfo() {
    const info = binaryManager.resolveBinary('transcribe');
    if (!info.supported) {
      throw new ApiError('当前操作系统暂不支持本机语音转写模块。', { code: 'UNSUPPORTED_PLATFORM' });
    }
    if (!info.ready || !info.path) {
      throw new ApiError('尚未安装本机语音转写模块（echomind-transcribe），请先在「EchoMind 会议配置」中一键安装或检查 ECHOMIND_BIN_DIR。', {
        code: 'BINARY_MISSING',
      });
    }
    return info;
  }

  function requireTranscribeBinary() {
    return resolveTranscribeInfo().path;
  }

  function defaultExternalModelsDirs(binPath) {
    if (Array.isArray(extraModelsDirs)) return extraModelsDirs;
    const dirs = [];
    if (binPath) {
      const binDir = dirname(binPath);
      if (platform === 'darwin') {
        dirs.push(resolve(binDir, '..', 'Resources', 'models'));
      } else if (platform === 'win32') {
        dirs.push(resolve(binDir, 'resources', 'models'));
        dirs.push(resolve(binDir, 'models'));
      }
    }
    if (platform === 'darwin') {
      dirs.push('/Applications/EchoMind.app/Contents/Resources/models');
      dirs.push(join(homedir(), 'Applications', 'EchoMind.app', 'Contents', 'Resources', 'models'));
      dirs.push(join(homedir(), 'Library', 'Application Support', 'com.evanbyte.echomind', 'models'));
    } else if (platform === 'win32') {
      if (process.env.ProgramFiles) dirs.push(join(process.env.ProgramFiles, 'EchoMind', 'models'));
      if (process.env.LOCALAPPDATA) {
        dirs.push(join(process.env.LOCALAPPDATA, 'EchoMind', 'models'));
        dirs.push(join(process.env.LOCALAPPDATA, 'EchoMind', 'resources', 'models'));
      }
      if (process.env.APPDATA) {
        dirs.push(join(process.env.APPDATA, 'com.evanbyte.echomind', 'models'));
      }
    }
    return dirs;
  }

  function candidateModelsDirs(binPath) {
    const out = [];
    const push = (dir) => {
      if (typeof dir !== 'string' || !dir.trim()) return;
      const abs = resolve(dir.trim());
      if (!out.includes(abs)) out.push(abs);
    };
    if (process.env.ECHOMIND_MODELS_DIR) push(process.env.ECHOMIND_MODELS_DIR);
    push(paths.modelsDir);
    for (const dir of defaultExternalModelsDirs(binPath)) push(dir);
    return out;
  }

  function resolveModelsDir(binPath) {
    if (verifiedModelsDir && hasAllModelStamps(verifiedModelsDir)) {
      return verifiedModelsDir;
    }
    for (const dir of candidateModelsDirs(binPath)) {
      if (hasAllModelStamps(dir)) return dir;
    }
    return targetDir();
  }

  /** 将本机其他 EchoMind 目录中已就绪的单个模型子目录补齐到 targetDir()，减少重复下载。 */
  function seedMissingModelsFromExternal(binPath) {
    const externals = candidateModelsDirs(binPath).filter((d) => d !== targetDir());
    for (const id of REQUIRED_MODEL_IDS) {
      const dst = join(targetDir(), id);
      if (canSeed(dst)) continue;
      for (const extRoot of externals) {
        const src = join(extRoot, id);
        if (!canSeed(src)) continue;
        const tmp = `${dst}.seed-${randomUUID()}`;
        try {
          paths.ensureDir(targetDir(), 0o755);
          rmSync(tmp, { recursive: true, force: true });
          cpSync(src, tmp, { recursive: true });
          rmSync(dst, { recursive: true, force: true });
          renameSync(tmp, dst);
          break;
        } catch {
          rmSync(tmp, { recursive: true, force: true });
        }
      }
    }
  }

  function checkCancelled(signal) {
    if (disposed || signal?.aborted) throw new ApiError('操作已取消。', { code: 'CANCELLED' });
  }

  // 统一跟踪所有子进程。在 close 时确认退出码，避免把失败前输出的 JSON 当作成功。
  function runChild(bin, args, modelsDir, { mirror, signal, onProgress, timeoutMs }) {
    return new Promise((resolveChild, reject) => {
      checkCancelled(signal);
      const op = args[0];
      const env = { ...process.env, ECHOMIND_MODELS_DIR: modelsDir };
      delete env.ECHOMIND_MODEL_MIRROR;
      if (mirror) env.ECHOMIND_MODEL_MIRROR = mirror;
      const proc = spawnImpl(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
      let settled = false;
      let stdout = '';
      let stderr = '';
      let done = null;
      let failure = null;
      const timer = setTimeout(() => terminate(new ApiError('本机语音模块长时间无响应，请重试。', { code: 'TIMEOUT' })), timeoutMs);
      timer.unref?.();
      const abort = () => terminate(new ApiError('操作已取消。', { code: 'CANCELLED' }));
      activeChildren.add(abort);
      const rl = createInterface({ input: proc.stdout });
      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        activeChildren.delete(abort);
        signal?.removeEventListener('abort', abort);
        rl.close();
        if (error) reject(error);
        else resolveChild(value);
      }
      function terminate(error) {
        finish(error);
        try { proc.kill('SIGKILL'); } catch {}
      }
      const refresh = () => {
        if (!settled && (op === 'download' || op === 'run')) timer.refresh();
      };
      proc.stdout.on('data', refresh);
      proc.stderr?.on('data', (chunk) => {
        refresh();
        stderr = (stderr + chunk.toString('utf8')).slice(-2048);
      });
      rl.on('line', (line) => {
        if (op === 'models') { stdout += line + '\n'; return; }
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'download') {
          downloadProgress = { received: Number(event.received) || 0, total: Number(event.total) || 0 };
          onProgress?.(downloadProgress);
        } else if (event.type === 'progress') {
          onProgress?.({ stage: event.stage || 'prepare', progress: Number(event.progress) || 0 });
        } else if (event.type === 'done') {
          done = event;
        } else if (event.type === 'error') {
          const kind = String(event.kind || '').toUpperCase();
          if (kind === 'MODELS_MISSING') failure = new ModelsMissingError();
          else if (op === 'download') {
            const detail = kind + ' ' + event.message;
            const integrity = /校验|CHECKSUM|SHA256|HASH|INTEGRITY/iu.test(detail);
            failure = new ApiError(integrity ? '语音模型校验失败，请更新转写组件后重试。' : '下载语音模型失败，请检查镜像和网络。', {
              code: integrity ? 'CHECKSUM_MISMATCH' : 'DOWNLOAD_FAILED',
              retryable: !integrity && !/ENOSPC|EACCES|磁盘|权限|CANCEL/iu.test(detail) &&
                /404|HTTP|NETWORK|DOWNLOAD|MIRROR|NOT_FOUND|TIMEOUT|网络|镜像|连接|超时/iu.test(detail),
            });
          } else failure = new ApiError(op === 'voices' ? '提取声纹失败。' : '本机转写失败。', { code: kind || 'TRANSCRIBE_ERROR' });
        }
      });
      proc.on('error', () => finish(new ApiError('无法启动本机语音模块，请检查组件安装。', { code: 'SPAWN_FAILED' })));
      proc.on('close', (code) => {
        if (failure) return finish(failure);
        if (code === 0) {
          if (op === 'models') {
            try {
              const parsed = JSON.parse(stdout);
              if (typeof parsed?.ready === 'boolean') return finish(null, parsed);
            } catch {}
          }
          if (op === 'download') return finish(null, done?.status);
          if (op === 'run' && done?.transcript) return finish(null, done.transcript);
          if (op === 'voices' && Array.isArray(done?.voices)) return finish(null, done.voices);
        }
        if (op === 'download') return finish(new ApiError('模型下载进程异常退出。', {
          code: 'DOWNLOAD_FAILED', retryable: /404|network|mirror|timeout|网络|镜像|连接|超时/iu.test(stderr),
        }));
        finish(new ApiError(op === 'models' ? '读取转写模型状态失败，请检查转写组件。' : '语音模块执行失败，请重试。', {
          code: op === 'voices' ? 'VOICES_ERROR' : 'TRANSCRIBE_ERROR',
        }));
      });
      if (signal?.aborted || disposed) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
  }

  function probeModelsDir(bin, dir, signal) {
    return runChild(bin, ['models', '--models-dir', dir], dir, { signal, timeoutMs: MODELS_STATUS_TIMEOUT_MS });
  }

  async function checkModels(signal) {
    checkCancelled(signal);
    const bin = requireTranscribeBinary();
    verifiedModelsDir = null;
    let local;
    for (const dir of candidateModelsDirs(bin)) {
      if (dir !== targetDir() && !hasAllModelStamps(dir)) continue;
      const res = await probeModelsDir(bin, dir, signal);
      if (res.ready === true) {
        verifiedModelsDir = dir;
        return res;
      }
      if (dir === targetDir()) local = res;
    }
    return local;
  }

  async function installModels(onProgress, signal) {
    const existing = await checkModels(signal);
    if (existing?.ready === true) return existing;
    const bin = requireTranscribeBinary();
    const dir = targetDir();
    paths.ensureDir(dir, 0o755);
    seedMissingModelsFromExternal(bin);
    const seeded = await checkModels(signal);
    if (seeded?.ready === true) return seeded;

    const explicit = normalizeMirrorUrl(getModelMirrorUrl());
    const isDefaultMirror = !explicit && Boolean(getServerUrl()?.trim());
    const mirror = isDefaultMirror ? normalizeServerUrl(getServerUrl()) + '/models' : explicit;
    const download = (url) => runChild(bin, ['download', '--json', '--models-dir', dir], dir, {
      mirror: url, signal, onProgress, timeoutMs: downloadStallMs,
    });
    let bridge;
    let status;
    try {
      if (mirror.startsWith('https:') && (originOf(mirror) === DEFAULT_PILOT_ORIGIN || caPem)) {
        bridge = await startModelBridge(mirror, caPem);
      }
      status = await download(bridge?.url || mirror);
    } catch (error) {
      checkCancelled(signal);
      if (!isDefaultMirror || !(error.retryable || error.code === 'TIMEOUT' ||
          (error.code === 'DOWNLOAD_FAILED' && bridge?.failed()))) throw error;
      downloadProgress = null;
      status = await download('');
    } finally {
      await bridge?.close();
    }
    if (status?.ready === true) {
      verifiedModelsDir = dir;
      return status;
    }
    try {
      const verified = await checkModels(signal);
      if (verified?.ready === true) return verified;
    } catch (error) {
      if (error.code === 'CANCELLED') throw error;
    }
    throw new ApiError('语音模型尚未下载完整或无法验证，请重试。', { code: 'MODELS_INCOMPLETE' });
  }

  function downloadModels({ onProgress, signal } = {}) {
    downloadingPromise ??= installModels(onProgress, signal).finally(() => {
      downloadProgress = null;
      downloadingPromise = null;
    });
    return downloadingPromise;
  }

  function runSingleTranscribe(meetingId, meetingDir, { scene, speakers, onProgress, signal, staging = false } = {}) {
    checkCancelled(signal);
    const bin = requireTranscribeBinary();
    const modelsDir = resolveModelsDir(bin);
    if (!existsSync(join(meetingDir, 'manifest.json'))) {
      throw new ApiError('找不到该会议的录音清单（manifest.json），录音可能已被移走或删除。', { code: 'RECORDING_MISSING' });
    }
    const args = ['run', meetingDir, '--json', '--models-dir', modelsDir, '--out', join(meetingDir, staging ? 'transcript.staging.json' : 'transcript.json')];
    if (scene) {
      if (scene !== 'in-person' && scene !== 'online') {
        throw new ApiError('会议场景只支持 in-person（面对面）或 online（线上）。', { code: 'INVALID_REQUEST' });
      }
      args.push('--scene', scene);
    }
    if (speakers !== undefined && speakers !== null) {
      const n = Number(speakers);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        throw new ApiError('说话人数须为 1 到 20 之间的整数。', { code: 'INVALID_REQUEST' });
      }
      args.push('--speakers', String(n));
    }

    return runChild(bin, args, modelsDir, { signal, onProgress, timeoutMs: transcribeStallMs });
  }

  /** 串行排队执行单场会议转写。 */
  function transcribe(meetingId, meetingDir, options = {}) {
    const task = queueTail.then(
      () => runSingleTranscribe(meetingId, meetingDir, options),
      () => runSingleTranscribe(meetingId, meetingDir, options),
    );
    queueTail = task.catch(() => {});
    return task;
  }

  /** 提取已转写会议的说话人声纹向量（仅在宿主内存流转）。 */
  async function extractVoices(meetingDir, { signal, staging = false } = {}) {
    checkCancelled(signal);
    // voices 固定读取 transcript.json。重新分离时用同卷临时目录和只读输入的硬链接，
    // 保证它看到的是新分段，正式稿在纪要提交前始终不变。
    if (staging) {
      const scratch = mkdtempSync(join(meetingDir, '.voices-'));
      try {
        linkSync(join(meetingDir, 'transcript.staging.json'), join(scratch, 'transcript.json'));
        for (const entry of readdirSync(meetingDir, { withFileTypes: true })) {
          if (entry.isFile() && (entry.name === 'manifest.json' || /\.wav$/iu.test(entry.name))) {
            linkSync(join(meetingDir, entry.name), join(scratch, entry.name));
          }
        }
        return await extractVoices(scratch, { signal });
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    const bin = requireTranscribeBinary();
    const modelsDir = resolveModelsDir(bin);
    if (!existsSync(join(meetingDir, 'transcript.json'))) {
      throw new ApiError('该会议尚未完成转写，无法提取声纹特征。', { code: 'TRANSCRIPT_MISSING' });
    }
    return runChild(bin, ['voices', meetingDir, '--json', '--models-dir', modelsDir], modelsDir, {
      signal, timeoutMs: VOICES_TIMEOUT_MS,
    });
  }

  function dispose() {
    disposed = true;
    for (const abort of activeChildren) abort();
  }

  return {
    checkModels,
    downloadModels,
    getDownloadProgress: () => downloadProgress,
    transcribe,
    extractVoices,
    dispose,
  };
}
