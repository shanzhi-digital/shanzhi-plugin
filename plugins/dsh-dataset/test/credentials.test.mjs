import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { openSharedDb } from '../credentials.js';

const keys = ['HOST', 'PORT', 'DATABASE', 'USER', 'PASSWORD'].map(key => `DSH_DATASET_PG_${key}`);
const config = { database: { host: 'configured-host', port: 5544, database: 'configured-db', user: 'configured-user', ssl: true, passwordCredential: 'dataset/shared-password' } };

function fixture(t, env = {}, failure) {
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  const OriginalPool = pg.Pool;
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, env);
  const options = [], pools = [];
  pg.Pool = class {
    constructor(input) { options.push(input); pools.push(this); this.ended = false; }
    async query(sql) {
      if (failure) throw failure;
      return { rows: sql.includes('pg_catalog.pg_attribute') ? [
        { column_name: 'id', data_type: 'bigint' },
        { column_name: 'revision', data_type: 'bigint' },
        { column_name: 'questions_json', data_type: 'text' },
      ] : [{ id: 1 }] };
    }
    async end() { this.ended = true; }
  };
  t.after(() => {
    pg.Pool = OriginalPool;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  return { options, pools };
}

const grant = password => ({ credentials: { async readRecord() { return { kind: 'grant', payload: { password } }; } } });

function safeError(error, secret, status) {
  assert.equal(error.status, status);
  assert.equal(error.message.includes(secret), false);
  assert.equal(error.publicMessage.includes(secret), false);
  assert.equal(JSON.stringify(error).includes(secret), false);
  assert.equal(error.stack.includes(secret), false);
  return true;
}

test('reads configured grant and passes PostgreSQL configuration only into the driver', async t => {
  const { options, pools } = fixture(t);
  const seen = [];
  const ctx = { credentials: { async readRecord(key) { seen.push(key); return { kind: 'grant', payload: { password: 'fixture-grant-secret' } }; } } };
  const db = await openSharedDb(ctx, config);
  assert.deepEqual(seen, ['dataset/shared-password']);
  assert.deepEqual(options, [{ host: 'configured-host', port: 5544, database: 'configured-db', user: 'configured-user', ssl: true, password: 'fixture-grant-secret', max: 5, connectionTimeoutMillis: 5000, statement_timeout: 30000 }]);
  assert.equal(JSON.stringify(db).includes('fixture-grant-secret'), false);
  assert.equal(Object.hasOwn(db, 'password'), false);
  assert.equal(Object.hasOwn(db, 'managementConfig'), false);
  await db.close();
  assert.equal(pools[0].ended, true);
});

test('environment overrides configured connection and password without reading a grant', async t => {
  const { options } = fixture(t, {
    DSH_DATASET_PG_HOST: 'env-host', DSH_DATASET_PG_PORT: '6432', DSH_DATASET_PG_DATABASE: 'env-db',
    DSH_DATASET_PG_USER: 'env-user', DSH_DATASET_PG_PASSWORD: 'fixture-env-secret',
  });
  const ctx = { credentials: { readRecord() { assert.fail('environment password must bypass grant access'); } } };
  const db = await openSharedDb(ctx, config);
  assert.deepEqual(options[0], { host: 'env-host', port: 6432, database: 'env-db', user: 'env-user', password: 'fixture-env-secret', ssl: true, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 30000 });
  assert.equal(JSON.stringify(db).includes('fixture-env-secret'), false);
  await db.close();
});

test('uses default port and does not accept a plaintext password from config', async t => {
  const { options } = fixture(t);
  const db = await openSharedDb({}, { database: { host: 'host', database: 'db', user: 'user', password: 'ignored-plaintext' } });
  assert.equal(options[0].port, 5432);
  assert.equal(options[0].ssl, false);
  assert.equal(options[0].password, undefined);
  await db.close();
});

test('rejects invalid configuration before constructing a pool or reading credentials', async t => {
  const { options } = fixture(t);
  const ctx = { credentials: { readRecord() { assert.fail('invalid config must not read credentials'); } } };
  for (const database of [
    {}, { ...config.database, host: 'https://host' }, { ...config.database, host: 'host\nsecret' },
    { ...config.database, port: 0 }, { ...config.database, port: 'wrong' },
    { ...config.database, ssl: 'true' }, { ...config.database, passwordCredential: '' },
  ]) await assert.rejects(openSharedDb(ctx, { database }), { status: 400 });
  assert.equal(options.length, 0);
});

test('grant read failures and invalid grants expose only safe public messages', async t => {
  const { options } = fixture(t);
  const secret = 'fixture-sensitive-error';
  const denied = { credentials: { async readRecord() { throw new Error(`credential denied: ${secret}`); } } };
  await assert.rejects(openSharedDb(denied, config), error => safeError(error, secret, 400));
  for (const record of [undefined, { kind: 'password', payload: { password: secret } }, { kind: 'grant', payload: { password: 42 } }]) {
    await assert.rejects(openSharedDb({ credentials: { async readRecord() { return record; } } }, config), error => safeError(error, secret, 400));
  }
  assert.equal(options.length, 0);
});

test('driver connection failures hide credentials and close the failed pool', async t => {
  const secret = 'fixture-driver-secret';
  const { options, pools } = fixture(t, {}, new Error(`postgres failed with password=${secret}`));
  await assert.rejects(openSharedDb(grant(secret), config), error => safeError(error, secret, 503));
  assert.equal(options[0].password, secret);
  assert.equal(pools[0].ended, true);
});
