import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ApiError } from './api-client.js';

// echomind-capture 原生双轨录音 sidecar 管理器（Swift macOS / Rust WASAPI Windows）。
// 协议遵循 native/macos-capture/README.md：
// - stdin 一行一个指令：pause / resume / mark / stop（保持 stdin 打开，EOF 即停止）；
// - stdout 一行一个 JSON 事件：started / level / segment / mark / paused / resumed / device-changed / error / stopped。

const ONE_SHOT_TIMEOUT_MS = 15_000;
const PERMISSION_PROMPT_TIMEOUT_MS = 120_000;
const START_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 5000;

export function createCaptureManager({
  binaryManager,
  paths,
  platform = process.platform,
  spawnImpl = spawn,
  startTimeoutMs = START_TIMEOUT_MS,
  getOwner = () => null,
  onRecordingStarted = () => {},
  onRecordingStopped = () => {},
  onStateChange = () => {},
  now = () => Date.now(),
} = {}) {
  let starting = false;
  let disposed = false;
  let child = null;
  const stopped = new WeakMap();
  let stopPromise = null;
  let active = null;

  function requireCaptureBinary() {
    const info = binaryManager.resolveBinary('capture');
    if (!info.supported) {
      throw new ApiError('当前操作系统暂不支持双轨会议录音，目前仅支持 macOS 14.2+ 和 Windows。', {
        code: 'UNSUPPORTED_PLATFORM',
      });
    }
    if (!info.ready || !info.path) {
      throw new ApiError('尚未安装双轨录音模块（echomind-capture），请先在「EchoMind 会议配置」中一键安装或检查 ECHOMIND_BIN_DIR。', {
        code: 'BINARY_MISSING',
      });
    }
    return info.path;
  }

  function runOneShot(args, { timeoutMs = ONE_SHOT_TIMEOUT_MS, signal } = {}) {
    const bin = requireCaptureBinary();
    return new Promise((resolveRun, rejectRun) => {
      if (signal?.aborted) throw new ApiError('操作已取消。', { code: 'CANCELLED' });
      let timer;
      const proc = spawnImpl(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let settled = false;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (err) rejectRun(err);
        else resolveRun(value);
      };

      proc.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
      proc.stderr?.resume?.();

      proc.on('error', () => {
        finish(new ApiError('无法启动录音模块，请检查文件权限或重新安装。', { code: 'SPAWN_FAILED' }));
      });
      proc.on('close', (code) => {
        const trimmed = stdout.trim();
        let parsed = null;
        if (trimmed) {
          const lines = trimmed.split(/\r?\n/u).filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i -= 1) {
            try {
              parsed = JSON.parse(lines[i]);
              break;
            } catch {
              // Keep searching earlier line.
            }
          }
        }
        if (code === 0 && parsed && parsed.type !== 'error') {
          finish(null, parsed);
          return;
        }
        if (parsed?.type === 'error' && parsed.message) {
          finish(new ApiError('无法执行录音指令，请检查权限和录音设备。', { code: String(parsed.code || 'CAPTURE_ERROR').toUpperCase() }));
          return;
        }
        finish(
          new ApiError(
            `录音模块执行失败（退出码 ${code ?? '未知'}）。`,
            { code: 'CAPTURE_ERROR' },
          ),
        );
      });

      const onAbort = () => {
        try { proc.kill('SIGTERM'); } catch {}
        finish(new ApiError('操作已取消。', { code: 'CANCELLED' }));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      timer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch {}
        finish(new ApiError('录音模块响应超时，请重试。', { code: 'TIMEOUT' }));
      }, timeoutMs);
      timer.unref?.();
    });
  }

  function checkPermissions(signal) {
    return runOneShot(['permissions'], { signal });
  }

  function requestPermission(kind, signal) {
    if (kind === 'mic' || kind === 'microphone') {
      return runOneShot(['permissions', '--request-mic'], { timeoutMs: PERMISSION_PROMPT_TIMEOUT_MS, signal });
    }
    if (kind === 'systemAudio') {
      return runOneShot(['permissions', '--request-system-audio'], { timeoutMs: PERMISSION_PROMPT_TIMEOUT_MS, signal });
    }
    throw new ApiError('未知的权限类型。', { code: 'INVALID_REQUEST' });
  }

  function openPrivacySettings(kind) {
    if (platform === 'darwin') {
      const url = kind === 'systemAudio'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
      const p = spawnImpl('open', [url], { stdio: 'ignore', detached: true });
      p.unref?.();
      return { ok: true, opened: url };
    }
    if (platform === 'win32') {
      if (kind === 'systemAudio') return { ok: true, notRequired: true };
      const url = 'ms-settings:privacy-microphone';
      const p = spawnImpl('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true });
      p.unref?.();
      return { ok: true, opened: url };
    }
    throw new ApiError('当前系统暂不支持自动打开隐私设置页面。', { code: 'UNSUPPORTED_PLATFORM' });
  }

  function listDevices(signal) {
    return runOneShot(['devices'], { signal });
  }

  async function detectMeetings(signal) {
    const res = await runOneShot(['meetings'], { signal });
    return Array.isArray(res?.meetings) ? res.meetings : [];
  }

  function getSnapshot() {
    if (!active) return null;
    return {
      meetingId: active.meetingId,
      outDir: active.outDir,
      source: active.source,
      title: active.title,
      startedAt: active.startedAt,
      elapsedMs: active.elapsedMs,
      paused: active.paused,
      micDb: active.micDb,
      systemDb: active.systemDb,
      micDevice: active.micDevice,
      systemDevice: active.systemDevice,
      marks: [...active.marks],
      segments: active.segments,
      warnings: [...active.warnings],
      lastError: active.lastError,
      stopping: active.stopping,
    };
  }

  function emitChange() {
    onStateChange(getSnapshot());
  }

  async function startRecording(options) {
    if (starting || child || active) {
      throw new ApiError('当前已有一场会议正在录音或启动中。', { code: 'ALREADY_RECORDING' });
    }
    starting = true;
    try {
      return await startCapture(options);
    } finally {
      starting = false;
    }
  }

  async function startCapture({
    title = '',
    source = 'other',
    workspaceDir = '',
    micDevice = '',
    systemPids = null,
    noSystem = false,
    noMic = false,
    segmentSeconds = 60,
    sampleRate = 16000,
    skipPermissionCheck = false,
    signal,
  } = {}) {
    if (disposed || signal?.aborted) throw new ApiError('录音已取消。', { code: 'CANCELLED' });
    if (noMic && noSystem) throw new ApiError('请至少选择一个录音来源。', { code: 'INVALID_REQUEST' });
    const owner = getOwner();
    const bin = requireCaptureBinary();

    const warnings = [];
    if (!skipPermissionCheck) {
      let perms = await checkPermissions(signal);
      if (!noMic && perms?.microphone === 'undetermined') {
        perms = await requestPermission('mic', signal);
      }
      if (!noMic && ['denied', 'restricted'].includes(perms?.microphone)) {
        throw new ApiError(
          '没有麦克风录音权限：请到「系统设置 → 隐私与安全性 → 麦克风」中允许小智办公访问麦克风后重试。',
          { code: 'MIC_PERMISSION_DENIED' },
        );
      }
      if (!noSystem && perms?.systemAudio === 'undetermined') {
        try {
          perms = await requestPermission('systemAudio', signal);
        } catch {
          // Best-effort request.
        }
      }
      if (!noSystem && platform !== 'win32' && ['denied', 'restricted'].includes(perms?.systemAudio)) {
        if (noMic) throw new ApiError('系统录音权限未开启，请到隐私设置中允许录制系统音频。', { code: 'SYSTEM_AUDIO_PERMISSION_DENIED' });
        warnings.push('系统录音权限未开启：本次只会录到你的麦克风，线上参会人的声音可能录不到。');
      }
    }

    if (disposed || signal?.aborted) throw new ApiError('录音已取消。', { code: 'CANCELLED' });
    let meetingId = 'rec-' + now();
    if (paths.resolveMeetingDir?.(meetingId, { mustExist: true })) meetingId += '-' + randomUUID().slice(0, 8);
    const recordingsRoot = paths.resolveRecordingsDir({ workspaceDir, ensure: true });
    const outDir = join(recordingsRoot, meetingId);
    mkdirSync(outDir, { recursive: true, mode: 0o755 });

    const args = [
      'record',
      '--out',
      outDir,
      '--segment-seconds',
      String(segmentSeconds),
      '--sample-rate',
      String(sampleRate),
    ];
    if (micDevice) args.push('--mic-device', String(micDevice));
    if (Array.isArray(systemPids) && systemPids.length > 0 && platform === 'darwin') {
      args.push('--system-pids', systemPids.map((n) => String(n)).join(','));
    }
    if (noSystem) args.push('--no-system');
    if (noMic) args.push('--no-mic');

    const proc = spawnImpl(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    child = proc;
    stopPromise = null;
    proc.stdin?.on?.('error', () => {});

    active = {
      meetingId,
      outDir,
      source: source || 'other',
      title: String(title || '').trim(),
      startedAt: new Date(now()).toISOString(),
      elapsedMs: 0,
      paused: false,
      micDb: -90,
      systemDb: -90,
      micDevice: '',
      systemDevice: '',
      marks: [],
      segments: 0,
      warnings,
      lastError: null,
      stopping: false,
    };

    const startedPromise = new Promise((resolveStarted, rejectStarted) => {
      let startedSettled = false;
      let stoppedPayload = null;
      let started = false;
      const abort = () => settleStart(new ApiError('录音已取消。', { code: 'CANCELLED' }));
      const timer = setTimeout(() => settleStart(new ApiError('启动录音超时，请检查权限和录音设备。', { code: 'TIMEOUT' })), startTimeoutMs);
      timer.unref?.();

      const settleStart = (err, val) => {
        if (startedSettled) return;
        startedSettled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (err) {
          if (child === proc) {
            child = null;
            active = null;
            try { proc.kill('SIGKILL'); } catch {}
            emitChange();
          }
          rejectStarted(err);
        } else {
          started = true;
          resolveStarted(val);
        }
      };

      const rl = createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let event;
        try {
          event = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (!active || child !== proc) return;

        switch (event.type) {
          case 'started': {
            if (startedSettled) return;
            if (typeof event.startedAt === 'string') active.startedAt = event.startedAt;
            active.micDevice = event.mic?.device || '';
            active.systemDevice = event.system?.device || '';
            const snap = getSnapshot();
            try { onRecordingStarted(snap, owner); }
            catch { return settleStart(new ApiError('保存录音记录失败，请检查目录权限。', { code: 'IO_ERROR' })); }
            emitChange();
            settleStart(null, snap);
            break;
          }
          case 'level': {
            if (typeof event.t === 'number') active.elapsedMs = event.t;
            if (typeof event.mic === 'number') active.micDb = event.mic;
            if (typeof event.system === 'number') active.systemDb = event.system;
            emitChange();
            break;
          }
          case 'segment': {
            if (typeof event.index === 'number') active.segments = event.index;
            if (typeof event.endMs === 'number') active.elapsedMs = Math.max(active.elapsedMs, event.endMs);
            emitChange();
            break;
          }
          case 'mark': {
            if (typeof event.atMs === 'number') active.marks.push({ atMs: event.atMs });
            emitChange();
            break;
          }
          case 'paused': {
            active.paused = true;
            active.micDb = -90;
            active.systemDb = -90;
            emitChange();
            break;
          }
          case 'resumed': {
            active.paused = false;
            emitChange();
            break;
          }
          case 'device-changed': {
            if (event.track === 'mic' && typeof event.device === 'string') active.micDevice = event.device;
            if (event.track === 'system' && typeof event.device === 'string') active.systemDevice = event.device;
            emitChange();
            break;
          }
          case 'error': {
            const msg = ['output_dir_unwritable', 'write_failed'].includes(event.code)
              ? '写入录音失败，请检查录音目录权限和磁盘空间。'
              : '录音过程出现异常，请检查设备和录音权限。';
            active.lastError = { code: event.code || 'capture_error', message: msg };
            if (!startedSettled && ['output_dir_unwritable', 'write_failed', 'resample_failed', 'invalid_arguments'].includes(event.code)) {
              settleStart(new ApiError(msg, { code: String(event.code).toUpperCase() }));
            } else if (!active.warnings.includes(msg)) {
              active.warnings.push(msg);
            }
            emitChange();
            break;
          }
          case 'stopped': {
            stoppedPayload = {
              meetingId: active.meetingId,
              outDir: active.outDir,
              source: active.source,
              title: active.title,
              startedAt: active.startedAt,
              durationMs: typeof event.durationMs === 'number' ? event.durationMs : active.elapsedMs,
              segments: typeof event.segments === 'number' ? event.segments : active.segments,
              marks: [...active.marks],
            };
            stopped.set(proc, stoppedPayload);
            break;
          }
          default:
            break;
        }
      });

      proc.stderr?.resume?.();

      proc.on('error', () => {
        if (child !== proc) return;
        child = null;
        active = null;
        emitChange();
        settleStart(new ApiError('启动录音进程失败，请确认录音模块完整。', { code: 'SPAWN_FAILED' }));
      });

      proc.on('close', (code) => {
        rl.close();
        if (child !== proc) return;
        const finalInfo = stoppedPayload || (active
          ? {
              meetingId: active.meetingId,
              outDir: active.outDir,
              source: active.source,
              title: active.title,
              startedAt: active.startedAt,
              durationMs: active.elapsedMs,
              segments: active.segments,
              marks: [...active.marks],
              abnormalExitCode: code,
            }
          : null);
        if (finalInfo) stopped.set(proc, finalInfo);
        child = null;
        active = null;
        stopPromise = null;
        emitChange();
        if (!startedSettled) {
          settleStart(
            new ApiError(`录音进程提前退出（退出码 ${code ?? '未知'}）。`, {
              code: 'CAPTURE_EXITED',
            }),
          );
        }
        if (finalInfo && started) {
          onRecordingStopped(finalInfo, owner);
        }
      });
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });

    return startedPromise;
  }

  async function sendCommand(command) {
    const normalized = String(command || '').trim().toLowerCase();
    if (!['pause', 'resume', 'mark', 'stop'].includes(normalized)) {
      throw new ApiError(`不支持的录音指令：${command}`, { code: 'INVALID_REQUEST' });
    }
    if (!child || !active) {
      throw new ApiError('当前没有正在进行的会议录音。', { code: 'NOT_RECORDING' });
    }
    if (normalized === 'stop') {
      return stopRecording();
    }
    try {
      child.stdin.write(`${normalized}\n`);
    } catch {
      throw new ApiError('无法向录音进程发送控制指令。', { code: 'CAPTURE_IO_ERROR' });
    }
    return getSnapshot();
  }

  async function stopRecording() {
    if (!child || !active) return null;
    if (stopPromise) return stopPromise;
    active.stopping = true;
    emitChange();
    const targetProc = child;
    const summaryBefore = getSnapshot();

    stopPromise = new Promise((resolveStop) => {
      let settled = false;
      let killTimer;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolveStop(stopped.get(targetProc) || summaryBefore);
      };
      killTimer = setTimeout(() => {
        try { targetProc.kill('SIGKILL'); } catch {}
        done();
      }, STOP_GRACE_MS);
      killTimer.unref?.();
      targetProc.once('close', done);
      try {
        targetProc.stdin.write('stop\n');
      } catch {
        try { targetProc.kill('SIGTERM'); } catch {}
      }
    });

    return stopPromise;
  }

  async function dispose() {
    disposed = true;
    if (child && active) {
      await stopRecording();
    }
  }

  return {
    isRecording: () => Boolean(child && active),
    getSnapshot,
    checkPermissions,
    requestPermission,
    openPrivacySettings,
    listDevices,
    detectMeetings,
    startRecording,
    sendCommand,
    stopRecording,
    dispose,
  };
}
