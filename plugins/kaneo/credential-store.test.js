import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCredentialStore, credentialKey } from './credential-store.js';

const dir = mkdtempSync(join(tmpdir(), 'kaneo-cred-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('credentialKey 校验合法凭据段名', () => {
  assert.equal(credentialKey('github-token'), 'kaneo/github-token');
  assert.throws(() => credentialKey('Bad_Key'), TypeError);
});

test('无宿主凭据服务时回退 0600 文件，坏文件抛 CREDENTIAL_READ_FAILED', async () => {
  const filePath = join(dir, 'credentials.json');
  const store = createCredentialStore(null, { filePath });
  assert.equal(store.kind(), 'file');
  assert.equal(await store.read('a123'), undefined);
  await store.write('a123', { kind: 'grant', payload: { version: 1, type: 'kaneo-token', token: 'sec' } });
  assert.equal(statSync(filePath).mode & 0o777, 0o600);
  assert.deepEqual(await store.read('a123'), { kind: 'grant', payload: { version: 1, type: 'kaneo-token', token: 'sec' } });
  await assert.rejects(() => store.write('a123', { kind: 'kaneo-token', payload: { token: 'bad' } }), TypeError);
  await store.remove('a123');
  assert.equal(await store.read('a123'), undefined);

  writeFileSync(filePath, '{corrupted', 'utf8');
  await assert.rejects(() => store.read('a123'), (err) => err.code === 'CREDENTIAL_READ_FAILED');
});

test('优先使用宿主 ctx.get("credentials") 服务且不混用本地文件', async () => {
  const mem = new Map();
  const hostService = {
    async readRecord(key) { return mem.get(key); },
    async modifyRecord(key, fn) { mem.set(key, await fn(mem.get(key))); },
    async deleteRecord(key) { mem.delete(key); },
  };
  const ctx = { get(name) { return name === 'credentials' ? hostService : undefined; } };
  const store = createCredentialStore(ctx, { filePath: join(dir, 'unused.json') });
  assert.equal(store.kind(), 'dsh-credentials');
  await store.write('a999', { kind: 'grant', payload: { version: 1, type: 'kaneo-token', token: 'host-tok' } });
  assert.deepEqual(mem.get('kaneo/a999'), { kind: 'grant', payload: { version: 1, type: 'kaneo-token', token: 'host-tok' } });
  assert.deepEqual(await store.read('a999'), { kind: 'grant', payload: { version: 1, type: 'kaneo-token', token: 'host-tok' } });
  await store.remove('a999');
  assert.equal(mem.has('kaneo/a999'), false);
});
