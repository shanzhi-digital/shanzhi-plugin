import test from 'node:test';
import assert from 'node:assert/strict';
import { createQueryService } from '../query.js';

const sourceId = '00000000-0000-4000-8000-000000000001';
const config = { sourceService: { url: 'https://web.example/', token: 'server-token' } };
const table = name => ({ tableId: name, name, schema: 'public', fields: [{ name: 'amount', type: 'integer', nullable: false, password: 'omit' }], structureHash: `${name}-hash`, password: 'omit' });
const schema = (tables, nextCursor = null, connectionVersion = 3) => ({ sourceId, name: '业务', engine: 'postgres', connectionVersion, tables, nextCursor });
const response = data => ({ ok: true, status: 200, async json() { return data; } });

function fixture(handler) {
  const calls = [];
  const service = createQueryService({ config, async fetch(url, init) { calls.push({ url, init }); return response(await handler(url, init)); } });
  return { service, calls };
}

test('lists public source fields and aggregates all schema pages through a fixed authenticated base', async () => {
  const { service, calls } = fixture(url => {
    if (!url.pathname.includes('/schema')) return { code: 0, message: 'ok', data: { items: [{ id: sourceId, name: '业务', engine: 'postgres', enabled: true, revision: 3, queryable: true, password: 'omit', url: 'omit' }] } };
    return url.searchParams.get('cursor') === '0' ? { code: 200, data: schema([table('sales')], 'next') } : schema([table('orders')]);
  });
  const sources = await service.sources();
  assert.deepEqual(sources, [{ id: sourceId, name: '业务', engine: 'postgres', enabled: true, revision: 3, queryable: true }]);
  const result = await service.schema(sourceId, undefined, { connectionVersion: 3 });
  assert.deepEqual(result.tables.map(item => item.tableId), ['sales', 'orders']);
  assert.equal(JSON.stringify(result).includes('password'), false);
  for (const call of calls) {
    assert.equal(call.url.origin, 'https://web.example');
    assert.equal(call.init.headers.Authorization, 'Bearer server-token');
    assert.equal(call.init.redirect, 'error');
  }
  assert.equal(calls[2].url.searchParams.get('cursor'), 'next');
  await assert.rejects(service.schema('https://attacker.example'), /UUID/);
  await service.close();
});

test('queries require and forward a connection version and reject changed result versions', async () => {
  const { service, calls } = fixture((_url, init) => ({ code: 0, data: { columns: ['total'], rows: [[20]], rowCount: 1, truncated: false,
    connectionVersion: JSON.parse(init.body).connectionVersion, tables: [table('sales')], token: 'omit' } }));
  await assert.rejects(service.query(sourceId, 'SELECT sum(amount) FROM sales'), /指定数据源版本/);
  const result = await service.query(sourceId, 'SELECT sum(amount) FROM sales', undefined, { connectionVersion: 3 });
  assert.deepEqual(JSON.parse(calls[0].init.body), { sql: 'SELECT sum(amount) FROM sales', connectionVersion: 3 });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].url.pathname, `/api/internal/dataset-sources/${sourceId}/query`);
  assert.deepEqual(result.rows, [[20]]); assert.equal(Object.hasOwn(result, 'token'), false);
  assert.equal((await service.query(sourceId, 'SELECT * FROM sales', undefined, 3)).connectionVersion, 3);
  const stale = fixture(() => ({ columns: [], rows: [], rowCount: 0, truncated: false, connectionVersion: 4, tables: [] })).service;
  await assert.rejects(stale.query(sourceId, 'SELECT * FROM sales', undefined, 3), { status: 409 });
});

test('schema rejects pagination loops, duplicate tables and source version changes', async () => {
  const loop = fixture(() => schema([], 0)).service;
  await assert.rejects(loop.schema(sourceId), /分页响应重复/);
  const duplicates = fixture(() => schema([table('sales'), table('sales')])).service;
  await assert.rejects(duplicates.schema(sourceId), /重复表/);
  const changed = fixture(url => url.searchParams.get('cursor') === '0' ? schema([], 1) : schema([], null, 4)).service;
  await assert.rejects(changed.schema(sourceId), { status: 409 });
  const stale = fixture(() => schema([])).service;
  await assert.rejects(stale.schema(sourceId, undefined, { connectionVersion: 2 }), { status: 409 });
});

test('cancellation and close abort in-flight requests and prevent future requests', async () => {
  let begun;
  const started = new Promise(resolve => { begun = resolve; });
  const service = createQueryService({ config, fetch(_url, { signal }) {
    begun();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('secret error')), { once: true }));
  } });
  const pending = service.sources();
  await started;
  await service.close();
  await assert.rejects(pending, /取消或超时/);
  await assert.rejects(service.sources(), /已关闭/);
  const cancelled = fixture(() => { throw new Error('should not fetch'); }).service;
  await assert.rejects(cancelled.schema(sourceId, AbortSignal.abort()), /取消或超时/);
});

test('does not expose upstream errors or allow credentials in base URL', async () => {
  const service = createQueryService({ config, fetch: async () => ({ ok: false, status: 500, json() { throw new Error('password'); } }) });
  await assert.rejects(service.sources(), error => error.status === 502 && !error.message.includes('password'));
  const wrapped = fixture(() => ({ code: 409, message: 'password=secret' })).service;
  await assert.rejects(wrapped.sources(), error => error.status === 409 && !error.message.includes('secret'));
  assert.throws(() => createQueryService({ config: { sourceService: { url: 'https://name:password@web.example' } } }), /地址无效/);
});

test('preserves safe actionable HTTP error categories without upstream diagnostics', async () => {
  for (const status of [400, 401, 403, 404, 409, 422, 429, 503]) {
    const service = createQueryService({ config, fetch: async () => ({ ok: false, status, json() { throw new Error('password=secret'); } }) });
    await assert.rejects(service.query(sourceId, 'SELECT * FROM sales', undefined, 3), error => error.status === status && !error.message.includes('secret'));
    await service.close();
  }
});
