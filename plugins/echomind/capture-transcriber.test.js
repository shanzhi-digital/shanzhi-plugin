import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspacePaths } from './workspace-paths.js';
import { createCaptureManager } from './capture-manager.js';
import { createTranscriberManager, ModelsMissingError } from './transcriber-manager.js';
import { createAudioImporter } from './audio-importer.js';

const dir = mkdtempSync(join(tmpdir(), 'echomind-sidecar-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

function makeStubScript(name, body) {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, 'utf8');
  chmodSync(p, 0o755);
  return p;
}

function makeStandardWav(sampleCount = 16000) {
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < sampleCount; i += 1) {
    buf.writeInt16LE(Math.round(Math.sin(i * 0.1) * 5000), 44 + i * 2);
  }
  return buf;
}

test('captureManager streams JSONL events, handles mark/pause/resume/stop, and triggers onRecordingStopped', async () => {
  const stubCapture = makeStubScript('stub-capture.mjs', `
    const args = process.argv.slice(2);
    if (args[0] === 'permissions') {
      console.log(JSON.stringify({ microphone: 'granted', systemAudio: 'granted' }));
      process.exit(0);
    }
    if (args[0] === 'meetings') {
      console.log(JSON.stringify({ meetings: [{ app: 'tencent', name: '腾讯会议', pid: 100, audioPids: [100] }] }));
      process.exit(0);
    }
    if (args[0] === 'record') {
      const outIdx = args.indexOf('--out');
      const outDir = args[outIdx + 1];
      console.log(JSON.stringify({ type: 'started', startedAt: '2026-11-25T10:00:00+08:00', out: outDir, mic: { device: 'Mic' }, system: { device: 'Spk' } }));
      console.log(JSON.stringify({ type: 'level', t: 1200, mic: -20, system: -30 }));
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        for (const cmd of chunk.trim().split(/\\r?\\n/)) {
          if (cmd === 'mark') console.log(JSON.stringify({ type: 'mark', atMs: 1500 }));
          if (cmd === 'pause') console.log(JSON.stringify({ type: 'paused', atMs: 2000 }));
          if (cmd === 'resume') console.log(JSON.stringify({ type: 'resumed', atMs: 3000 }));
          if (cmd === 'stop') {
            console.log(JSON.stringify({ type: 'stopped', durationMs: 4200, segments: 1 }));
            process.exit(0);
          }
        }
      });
    }
  `);

  const paths = createWorkspacePaths({ dataRoot: join(dir, 'data') });
  let stoppedInfo = null;
  const stoppedDone = new Promise((resolve) => {
    const cap = createCaptureManager({
      paths,
      binaryManager: { resolveBinary: () => ({ ready: true, supported: true, path: stubCapture }) },
      onRecordingStopped: (info) => {
        stoppedInfo = info;
        resolve();
      },
    });
    (async () => {
      const meetings = await cap.detectMeetings();
      assert.equal(meetings[0].app, 'tencent');

      const snap = await cap.startRecording({ title: '需求评审', source: 'tencent' });
      assert.equal(snap.source, 'tencent');
      assert.equal(cap.isRecording(), true);

      await cap.sendCommand('mark');
      await cap.sendCommand('pause');
      await cap.sendCommand('resume');
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(cap.getSnapshot().marks.length, 1);

      assert.equal((await cap.stopRecording()).durationMs, 4200);
    })().catch((e) => { throw e; });
  });

  await stoppedDone;
  assert.ok(stoppedInfo);
  assert.equal(stoppedInfo.durationMs, 4200);
  assert.equal(stoppedInfo.marks.length, 1);
});

test('transcriberManager enforces single concurrency, reports stages, and maps models_missing', async () => {
  const stubTr = makeStubScript('stub-transcribe.mjs', `
    const args = process.argv.slice(2);
    if (args[0] === 'models') {
      console.log(JSON.stringify({ ready: true, downloadBytes: 0, models: [] }));
      process.exit(0);
    }
    if (args[0] === 'run') {
      if (args[1].includes('missing-models')) {
        console.log(JSON.stringify({ type: 'error', kind: 'models_missing', message: '请先下载模型' }));
        process.exit(1);
      }
      console.log(JSON.stringify({ type: 'progress', stage: 'speech', progress: 0.5 }));
      console.log(JSON.stringify({ type: 'done', transcript: { meetingId: 'm1', language: 'zh', scene: 'online', speakers: [{ id: 'S1', label: '我', track: 'mic', personId: null, source: 'self' }], segments: [{ id: 'seg-0001', speakerId: 'S1', track: 'mic', start: 0, end: 1500, text: '大家好' }] } }));
      process.exit(0);
    }
    if (args[0] === 'voices') {
      console.log(JSON.stringify({ type: 'done', voices: [{ speakerId: 'S2', seconds: 12, vector: new Array(192).fill(0.1) }] }));
      process.exit(0);
    }
  `);

  const paths = createWorkspacePaths({ dataRoot: join(dir, 'data-tr') });
  const tr = createTranscriberManager({
    paths,
    binaryManager: { resolveBinary: () => ({ ready: true, supported: true, path: stubTr }) },
  });

  const recDir = join(dir, 'rec-ok');
  const missDir = join(dir, 'missing-models');
  for (const d of [recDir, missDir]) {
    paths.ensureDir(d, 0o755);
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ version: 1, segments: [] }));
  }

  const stages = [];
  const transcript = await tr.transcribe('rec-ok', recDir, { onProgress: (e) => stages.push(e.stage) });
  assert.equal(transcript.segments[0].text, '大家好');
  assert.deepEqual(stages, ['speech']);

  await assert.rejects(() => tr.transcribe('missing-models', missDir), ModelsMissingError);

  writeFileSync(join(recDir, 'transcript.json'), JSON.stringify(transcript));
  const voices = await tr.extractVoices(recDir);
  assert.equal(voices[0].vector.length, 192);
});

test('transcriberManager reuses bundled EchoMind.app models without downloading when local DSH models dir is incomplete or mismatched', async () => {
  const fakeAppRoot = join(dir, 'FakeEchoMind.app', 'Contents');
  const fakeMacOS = join(fakeAppRoot, 'MacOS');
  const fakeBundledModels = join(fakeAppRoot, 'Resources', 'models');
  mkdirSync(fakeMacOS, { recursive: true });
  for (const id of ['asr', 'vad', 'segmentation', 'embedding']) {
    mkdirSync(join(fakeBundledModels, id), { recursive: true });
    writeFileSync(join(fakeBundledModels, id, '.ready'), 'legacy-pin\n', 'utf8');
  }

  let downloadCalled = false;
  const stubBin = join(fakeMacOS, 'echomind-transcribe');
  writeFileSync(
    stubBin,
    `#!/usr/bin/env node
    const fs = require('node:fs');
    const path = require('node:path');
    const args = process.argv.slice(2);
    const mdIdx = args.indexOf('--models-dir');
    const modelsDir = mdIdx >= 0 ? args[mdIdx + 1] : '';
    if (args[0] === 'models') {
      const ok = ['asr', 'vad', 'segmentation', 'embedding'].every((id) => {
        try { return fs.readFileSync(path.join(modelsDir, id, '.ready'), 'utf8').startsWith('legacy-pin'); }
        catch { return false; }
      });
      console.log(JSON.stringify({ ready: ok, downloadBytes: ok ? 0 : 28281138, models: [] }));
      process.exit(0);
    }
    if (args[0] === 'download') {
      console.log(JSON.stringify({ type: 'error', kind: 'download', message: 'should not download when bundled models exist' }));
      process.exit(1);
    }
    if (args[0] === 'run') {
      console.log(JSON.stringify({ type: 'done', transcript: { meetingId: 'm-reuse', language: 'zh', scene: 'online', speakers: [], segments: [{ id: 'seg-0001', speakerId: 'S1', track: 'mic', start: 0, end: 1000, text: modelsDir }] } }));
      process.exit(0);
    }
    `,
    'utf8',
  );
  chmodSync(stubBin, 0o755);

  const paths = createWorkspacePaths({ dataRoot: join(dir, 'data-reuse') });
  // Simulate colleague's machine: 3/4 models downloaded in DSH modelsDir + mismatched embedding stamp
  for (const id of ['asr', 'vad', 'segmentation']) {
    mkdirSync(join(paths.modelsDir, id), { recursive: true });
    writeFileSync(join(paths.modelsDir, id, '.ready'), 'legacy-pin\n', 'utf8');
  }
  mkdirSync(join(paths.modelsDir, 'embedding'), { recursive: true });
  writeFileSync(join(paths.modelsDir, 'embedding', '.ready'), 'wrong-pin\n', 'utf8');

  const tr = createTranscriberManager({
    paths,
    platform: 'darwin',
    binaryManager: { resolveBinary: () => ({ ready: true, supported: true, path: stubBin, source: 'echomind-app' }) },
  });

  const status = await tr.checkModels();
  assert.equal(status.ready, true);
  assert.equal(status.downloadBytes, 0);

  // Calling downloadModels must return immediately without invoking binary download
  const dl = await tr.downloadModels();
  assert.equal(dl.ready, true);
  assert.equal(downloadCalled, false);

  // Transcribe must pass the bundled EchoMind.app Resources/models directory
  const recDir = join(dir, 'rec-reuse');
  paths.ensureDir(recDir, 0o755);
  writeFileSync(join(recDir, 'manifest.json'), JSON.stringify({ version: 1, segments: [] }));
  const transcript = await tr.transcribe('rec-reuse', recDir);
  assert.equal(transcript.segments[0].text, fakeBundledModels);
});

test('audioImporter slices standard 16kHz PCM WAV into manifest + 60s segments and rejects bad extensions', async () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'data-imp') });
  const importer = createAudioImporter({ paths, now: () => 1764000000000 });

  const wavPath = join(dir, 'sample-meeting.wav');
  writeFileSync(wavPath, makeStandardWav(16000 * 2)); // 2 seconds

  const res = await importer.importAudio({ filePath: wavPath, title: '手机会议录音' });
  assert.equal(res.meetingId, 'imp-1764000000000');
  assert.equal(res.segments, 1);
  assert.ok(existsSync(join(res.outDir, 'mic-0001.wav')));
  const manifest = JSON.parse(readFileSync(join(res.outDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'stopped');
  assert.equal(manifest.segments[0].mic, 'mic-0001.wav');

  const badFile = join(dir, 'notes.txt');
  writeFileSync(badFile, 'not audio');
  await assert.rejects(() => importer.importAudio({ filePath: badFile }), (err) => err.code === 'UNSUPPORTED_FORMAT');
});

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

function stubChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = (signal) => {
    child.killed = signal;
    setImmediate(() => child.emit('close', null));
  };
  child.finish = (event, code = 0) => {
    child.stdout.end(JSON.stringify(event) + '\n');
    setImmediate(() => child.emit('close', code));
  };
  return child;
}
const stubBinary = { resolveBinary: () => ({ ready: true, path: 'test', supported: true }) };

test('single-track permissions, concurrent start lock, live cancellation, timeout and privacy destinations', async (t) => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'record-lock') });
  const children = [];
  const options = {
    binaryManager: stubBinary, paths, platform: 'darwin', startTimeoutMs: 30,
    spawnImpl(_cmd, args) {
      const child = stubChild();
      children.push(child);
      if (args[0] === 'permissions') {
        setImmediate(() => child.finish({ microphone: 'denied', systemAudio: 'denied' }));
      }
      return child;
    },
  };
  const cap = createCaptureManager(options);
  await assert.rejects(cap.checkPermissions(AbortSignal.abort()), { code: 'CANCELLED' });
  assert.equal(children.length, 0);
  const first = cap.startRecording({ noSystem: true });
  await assert.rejects(cap.startRecording(), { code: 'ALREADY_RECORDING' });
  await assert.rejects(first, { code: 'MIC_PERMISSION_DENIED' });
  await assert.rejects(cap.startRecording({ noMic: true }), { code: 'SYSTEM_AUDIO_PERMISSION_DENIED' });
  const controller = new AbortController();
  const pending = cap.startRecording({ skipPermissionCheck: true, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: 'CANCELLED' });
  assert.ok(children.at(-1).killed);
  assert.equal(cap.isRecording(), false);
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  await assert.rejects(cap.startRecording({ skipPermissionCheck: true }), { code: 'TIMEOUT' });
  assert.ok(children.at(-1).killed);
  assert.equal(cap.isRecording(), false);
  assert.match(cap.openPrivacySettings('systemAudio').opened, /Privacy_ScreenCapture$/u);
  assert.deepEqual(createCaptureManager({ ...options, platform: 'win32' }).openPrivacySettings('systemAudio'), { ok: true, notRequired: true });
});

test('models reject nonzero probes, incomplete done events, pre-aborts and stalls, dispose cancels downloads', async (t) => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'model-probe') });
  const keepAlive = setTimeout(() => {}, 3000);
  t.after(() => clearTimeout(keepAlive));
  let mode = 'bad-probe';
  let last;
  let notify;
  const mgr = createTranscriberManager({
    binaryManager: stubBinary, paths, extraModelsDirs: [], downloadStallMs: 20, transcribeStallMs: 20,
    spawnImpl(_cmd, args) {
      const child = stubChild();
      last = child;
      setImmediate(() => {
        if (args[0] === 'models') child.finish({ ready: mode === 'bad-probe' }, mode === 'bad-probe' ? 1 : 0);
        else if (mode === 'incomplete') child.finish({ type: 'done', status: { ready: false } });
        else notify?.();
      });
      return child;
    },
  });
  await assert.rejects(mgr.checkModels(AbortSignal.abort()), { code: 'CANCELLED' });
  assert.equal(last, undefined);
  await assert.rejects(mgr.checkModels(), { code: 'TRANSCRIBE_ERROR' });
  mode = 'incomplete';
  await assert.rejects(mgr.downloadModels(), { code: 'MODELS_INCOMPLETE' });
  mode = 'stall';
  await assert.rejects(mgr.downloadModels(), { code: 'TIMEOUT' });
  assert.ok(last.killed);
  writeFileSync(join(paths.modelsDir, 'manifest.json'), '{}');
  await assert.rejects(mgr.transcribe('rec-stall', paths.modelsDir), { code: 'TIMEOUT' });
  assert.ok(last.killed);
  const downloading = new Promise((resolve) => { notify = resolve; });
  const work = mgr.downloadModels();
  await downloading;
  mgr.dispose();
  await assert.rejects(work, { code: 'CANCELLED' });
  assert.ok(last.killed);
});

test('Windows model discovery seeds only complete model folders into the explicit target', async (t) => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'win-data') });
  const target = join(dir, 'explicit-target');
  for (const [key, value] of [['LOCALAPPDATA', join(dir, 'win-local')], ['ProgramFiles', join(dir, 'win-program')], ['ECHOMIND_MODELS_DIR', target]]) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  for (const [id, root] of [['asr', process.env.LOCALAPPDATA], ['vad', process.env.ProgramFiles], ['embedding', process.env.ProgramFiles], ['segmentation', process.env.LOCALAPPDATA]]) {
    const model = join(root, 'EchoMind', 'models', id);
    mkdirSync(model, { recursive: true });
    writeFileSync(join(model, '.ready'), id === 'embedding' ? 'bad-pin' : 'a'.repeat(64) + '\nmetadata');
    writeFileSync(join(model, 'model.onnx'), id === 'segmentation' ? '' : 'ok');
  }
  const mgr = createTranscriberManager({
    binaryManager: stubBinary, paths, platform: 'win32',
    spawnImpl(_cmd, args, opts) {
      const child = stubChild();
      assert.equal(opts.env.ECHOMIND_MODELS_DIR, target);
      assert.equal(args.at(-1), target);
      setImmediate(() => child.finish(args[0] === 'models' ? { ready: false } : { type: 'done', status: { ready: true } }));
      return child;
    },
  });
  await mgr.downloadModels();
  assert.ok(existsSync(join(target, 'asr', 'model.onnx')));
  assert.ok(existsSync(join(target, 'vad', 'model.onnx')));
  assert.ok(!existsSync(join(target, 'embedding')));
  assert.ok(!existsSync(join(target, 'segmentation')));
});

test('import respects original recording time and explains missing Windows ffmpeg', async () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'win-import') });
  const importer = createAudioImporter({
    paths, platform: 'win32', spawnImpl() { throw Object.assign(new Error(), { code: 'ENOENT' }); },
  });
  const startedAt = '2025-12-24T14:25:11+08:00';
  const filePath = join(dir, 'original.wav');
  writeFileSync(filePath, makeStandardWav());
  const imported = await importer.importAudio({ filePath, startedAt });
  assert.equal(JSON.parse(readFileSync(join(imported.outDir, 'manifest.json'))).startedAt, startedAt);
  writeFileSync(filePath, 'bad');
  await assert.rejects(importer.importAudio({ filePath }), /ffmpeg.*16kHz.*PCM WAV/u);
});

test('rediarization passes a staging --out and voices sees the new transcript without touching the active one', async () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'staging') });
  const meetingDir = paths.resolveMeetingDir('rec-staging');
  mkdirSync(meetingDir, { recursive: true });
  writeFileSync(join(meetingDir, 'manifest.json'), '{}');
  writeFileSync(join(meetingDir, 'mic-0001.wav'), makeStandardWav());
  writeFileSync(join(meetingDir, 'transcript.json'), 'old');
  let scratch;
  const tr = createTranscriberManager({
    paths, binaryManager: stubBinary,
    spawnImpl(_bin, args) {
      const child = stubChild();
      if (args[0] === 'run') {
        const out = args[args.indexOf('--out') + 1];
        assert.equal(out, join(meetingDir, 'transcript.staging.json'));
        writeFileSync(out, 'new');
        setImmediate(() => child.finish({ type: 'done', transcript: { segments: [] } }));
      } else {
        scratch = args[1];
        assert.equal(readFileSync(join(scratch, 'transcript.json'), 'utf8'), 'new');
        assert.ok(existsSync(join(scratch, 'mic-0001.wav')));
        assert.equal(readFileSync(join(meetingDir, 'transcript.json'), 'utf8'), 'old');
        setImmediate(() => child.finish({ type: 'done', voices: [] }));
      }
      return child;
    },
  });
  await tr.transcribe('rec-staging', meetingDir, { staging: true });
  await tr.extractVoices(meetingDir, { staging: true });
  assert.ok(scratch && !existsSync(scratch));
});
