import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspacePaths } from './workspace-paths.js';
import { createBinaryManager } from './binary-manager.js';

const dir = mkdtempSync(join(tmpdir(), 'echomind-bin-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('downloads binaries from mirror with strict SHA-256 verification and rejects tampered payloads', async () => {
  const capBytes = Buffer.from('#!/bin/sh\necho capture\n');
  const trBytes = Buffer.from('#!/bin/sh\necho transcribe\n');
  const capHash = createHash('sha256').update(capBytes).digest('hex');
  const trHash = createHash('sha256').update(trBytes).digest('hex');

  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(
    manifestPath,
    JSON.stringify({
      version: '0.1.0',
      platforms: {
        'darwin-arm64': {
          capture: { filename: 'echomind-capture', artifact: 'cap-arm64', bytes: capBytes.length, sha256: capHash },
          transcribe: { filename: 'echomind-transcribe', artifact: 'tr-arm64', bytes: trBytes.length, sha256: trHash },
        },
      },
    }),
  );

  let tamper = false;
  const server = createServer((req, res) => {
    if (req.url === '/cap-arm64') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(tamper ? Buffer.from('tampered!') : capBytes);
      return;
    }
    if (req.url === '/tr-arm64') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(trBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const mirrorUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const paths = createWorkspacePaths({ dataRoot: join(dir, 'dsh-data') });
    const mgr = createBinaryManager({
      paths,
      manifestPath,
      platform: 'darwin',
      arch: 'arm64',
      envBinDir: () => '',
      extraSearchDirs: [],
      getMirrorUrl: () => mirrorUrl,
    });

    // Tampered file must be rejected by SHA-256 check
    tamper = true;
    await assert.rejects(() => mgr.installMissing(), (err) => err.code === 'CHECKSUM_MISMATCH');
    assert.equal(mgr.getStatus().capture.ready, false);

    // Clean payload installs cleanly
    tamper = false;
    const status = await mgr.installMissing();
    assert.equal(status.ready, true);
    assert.equal(status.capture.source, 'dsh-bin');
    assert.equal(status.transcribe.source, 'dsh-bin');
    assert.ok(existsSync(status.capture.path));
    assert.ok(existsSync(status.transcribe.path));

    // Env override takes precedence
    const envDir = join(dir, 'env-bins');
    mkdirSync(envDir, { recursive: true });
    writeFileSync(join(envDir, 'echomind-capture'), capBytes, { mode: 0o755 });
    const envMgr = createBinaryManager({
      paths,
      manifestPath,
      platform: 'darwin',
      arch: 'arm64',
      envBinDir: () => envDir,
      extraSearchDirs: [],
    });
    assert.equal(envMgr.resolveBinary('capture').source, 'env');
  } finally {
    server.close();
  }
});

import { readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { bundledCaPem, DEFAULT_PILOT_ORIGIN, httpsAgentFor } from './api-client.js';
import { createTranscriberManager } from './transcriber-manager.js';

test('official manifest, unavailable artifacts, pre-abort, managed truncation and noop lock', async () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'official') });
  const base = { paths, getServerUrl: () => DEFAULT_PILOT_ORIGIN + '/v1/', extraSearchDirs: [], envBinDir: () => '' };
  const windows = createBinaryManager({ ...base, platform: 'win32', arch: 'x64' }).getStatus();
  assert.equal(windows.manifestVersion, '0.1.2');
  assert.equal(windows.capture.bytes, 977920);
  assert.equal(windows.transcribe.bytes, 21920256);
  assert.equal(windows.mirrorSource, 'default');
  assert.equal(windows.effectiveMirrorUrl, DEFAULT_PILOT_ORIGIN + '/runtime/0.1.2');
  const agent = httpsAgentFor(new URL(windows.effectiveMirrorUrl));
  assert.equal(agent.options.ca, bundledCaPem());
  assert.equal(agent.options.rejectUnauthorized, true);
  const mgr = createBinaryManager({
    ...base, platform: 'darwin', arch: 'x64',
    downloader: () => assert.fail('unavailable binary must not be downloaded'),
  });
  const { binDir, transcribe } = mgr.getStatus();
  assert.equal(transcribe.downloadable, false);
  mkdirSync(binDir, { recursive: true });
  const capture = join(binDir, 'echomind-capture');
  writeFileSync(capture, '', { mode: 0o755 });
  assert.equal(mgr.getStatus().capture.ready, false);
  writeFileSync(capture, 'short');
  assert.equal(mgr.getStatus().capture.ready, false);
  writeFileSync(capture, Buffer.alloc(562496));
  await assert.rejects(mgr.installMissing({ signal: AbortSignal.abort() }), { code: 'CANCELLED' });
  await assert.rejects(mgr.installMissing(), { code: 'ARTIFACT_UNAVAILABLE' });
  const local = join(binDir, 'echomind-transcribe');
  writeFileSync(local, 'local', { mode: 0o755 });
  assert.equal((await mgr.installMissing()).installing, false);
  rmSync(local);
  await assert.rejects(mgr.installMissing(), { code: 'ARTIFACT_UNAVAILABLE' });
});

function fakeModelsChild(download) {
  return (_bin, args, { env }) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => child.emit('close', null);
    setImmediate(async () => {
      const event = args[0] === 'models' ? { ready: false } : await download(env);
      child.stdout.end(JSON.stringify(event) + '\n');
      setImmediate(() => child.emit('close', event.type === 'error' ? 1 : 0));
    });
    return child;
  };
}

test('strict local HTTPS pin, one transient retry, streamed model Range/HEAD bridge and default-only fallback', async (t) => {
  const key = join(dir, 'test-key.pem');
  const cert = join(dir, 'test-cert.pem');
  const config = join(dir, 'test-openssl.cnf');
  writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-config', config], { stdio: 'ignore' });
  const caPem = readFileSync(cert, 'utf8');
  let hits = 0;
  const server = createHttpsServer({ key: readFileSync(key), cert: caPem }, (req, res) => {
    if (req.url.startsWith('/runtime/0.1.2/')) {
      if (++hits === 1) return req.socket.destroy();
      return res.end('test');
    }
    if (req.url === '/models/model.onnx') {
      if (req.headers.range === 'bytes=1-2') {
        return res.writeHead(206, { 'Accept-Ranges': 'bytes', 'Content-Length': '2', 'Content-Range': 'bytes 1-2/4' }).end('es');
      }
      if (req.headers.range) return res.writeHead(416, { 'Content-Range': 'bytes */4' }).end();
      return res.writeHead(200, { 'Content-Length': '4' }).end('test');
    }
    res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'https://127.0.0.1:' + server.address().port;
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'https') });
  const manifestPath = join(dir, 'local-https-manifest.json');
  const spec = (name) => ({ filename: name, artifact: name, bytes: 4, sha256: createHash('sha256').update('test').digest('hex') });
  writeFileSync(manifestPath, JSON.stringify({ version: '0.1.2', platforms: {
    'darwin-arm64': { capture: spec('cap'), transcribe: spec('transcribe') },
  } }));
  const options = { paths, manifestPath, platform: 'darwin', arch: 'arm64', getServerUrl: () => url, extraSearchDirs: [], envBinDir: () => '' };
  await assert.rejects(createBinaryManager(options).installMissing(), { code: 'TLS_ERROR' });
  const binaryManager = createBinaryManager({ ...options, caPem });
  assert.equal((await binaryManager.installMissing()).ready, true);
  assert.equal(hits, 3);
  await binaryManager.installMissing({ force: true });
  assert.equal(hits, 5);

  const mirrors = [];
  const spawnImpl = fakeModelsChild(async (env) => {
    const mirror = env.ECHOMIND_MODEL_MIRROR;
    mirrors.push(mirror);
    if (!mirror) return { type: 'done', status: { ready: true } };
    assert.match(mirror, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}$/u);
    assert.equal((await fetch(new URL(mirror).origin + '/model.onnx')).status, 404);
    const head = await fetch(mirror + '/model.onnx', { method: 'HEAD' });
    assert.equal(head.headers.get('content-length'), '4');
    const part = await fetch(mirror + '/model.onnx', { headers: { Range: 'bytes=1-2' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 1-2/4');
    assert.equal(part.headers.get('accept-ranges'), 'bytes');
    assert.equal(await part.text(), 'es');
    assert.equal((await fetch(mirror + '/model.onnx', { headers: { Range: 'bytes=5-' } })).status, 416);
    assert.equal((await fetch(mirror + '/gone')).status, 404);
    return { type: 'error', kind: 'network', message: '404' };
  });
  const opts = { paths, caPem, getServerUrl: () => url, binaryManager, spawnImpl, extraModelsDirs: [] };
  const result = await createTranscriberManager(opts).downloadModels();
  assert.equal(result.ready, true);
  assert.equal(mirrors.length, 2);
  assert.equal(mirrors[1], undefined);
  await assert.rejects(fetch(mirrors[0] + '/model.onnx'));
  const custom = createTranscriberManager({ ...opts, getModelMirrorUrl: () => url + '/models' });
  await assert.rejects(custom.downloadModels(), { code: 'DOWNLOAD_FAILED' });
  assert.equal(mirrors.length, 3);
  assert.notEqual(mirrors[0], mirrors[2]);
  await assert.rejects(fetch(mirrors[2] + '/model.onnx'));
});
