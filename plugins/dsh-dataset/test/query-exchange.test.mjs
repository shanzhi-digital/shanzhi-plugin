import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryExchange } from '../query-exchange.js';

const tables = [{ tableId: 't', structureHash: 'h' }];
const request = { purpose: 'answer', itemId: 'q', sourceId: 's', connectionVersion: 3, sql: 'SELECT id FROM t', maxRows: 200, timeoutMs: 45000, tableId: null };
const result = id => ({ queryRequestId: id, status: 'succeeded', connectionVersion: 3, result: { columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, tables } });

test('query requests are task scoped, immutable and result replay is idempotent', async () => {
  const exchange = new QueryExchange();
  const pending = exchange.request('task', request, { tables });
  const [item] = exchange.pending('task');
  item.sql = 'poison';
  assert.equal(exchange.pending('task')[0].sql, request.sql);
  assert.throws(() => exchange.accept('other', result(item.queryRequestId)), error => error.status === 404);
  assert.equal(exchange.accept('task', result(item.queryRequestId)).accepted, true);
  assert.equal((await pending).rows[0][0], 1);
  assert.deepEqual(exchange.pending('task'), []);
  exchange.closeTask('task');
  assert.equal(exchange.accept('task', result(item.queryRequestId)).accepted, true);
  const changed = result(item.queryRequestId); changed.result.rows = [[2]];
  assert.throws(() => exchange.accept('task', changed), error => error.status === 409);
  exchange.close();
});

test('mismatched versions, fabricated tables and excessive rows cannot satisfy a request', async () => {
  const exchange = new QueryExchange();
  const pending = exchange.request('task', { ...request, maxRows: 1 }, { tables });
  const [item] = exchange.pending('task');
  const wrongVersion = result(item.queryRequestId); wrongVersion.connectionVersion = 4;
  assert.throws(() => exchange.accept('task', wrongVersion), error => error.status === 409);
  const wrongTable = result(item.queryRequestId); wrongTable.result.tables = [{ tableId: 'other', structureHash: 'h' }];
  assert.throws(() => exchange.accept('task', wrongTable), error => error.status === 409);
  const tooMany = result(item.queryRequestId); tooMany.result.rows.push([2]); tooMany.result.rowCount = 2;
  assert.throws(() => exchange.accept('task', tooMany), error => error.status === 400);
  assert.equal(exchange.pending('task').length, 1);
  exchange.accept('task', result(item.queryRequestId)); await pending;
  exchange.close();
});

test('web query failures reach the waiting tool and can be acknowledged twice', async () => {
  const exchange = new QueryExchange();
  const pending = exchange.request('task', request, { tables });
  const [item] = exchange.pending('task');
  const body = { queryRequestId: item.queryRequestId, status: 'failed', error: { code: 'SQL_INVALID', message: '列不存在' } };
  const rejected = assert.rejects(pending, error => error.code === 'SQL_INVALID' && error.publicMessage === '列不存在');
  exchange.accept('task', body); await rejected;
  assert.equal(exchange.accept('task', body).accepted, true);
  exchange.close();
});

test('cancel and timeout release waiting requests and reject late results', async () => {
  const exchange = new QueryExchange({ waitTimeoutMs: 10 });
  const controller = new AbortController();
  const pending = exchange.request('cancel', request, { signal: controller.signal, tables });
  const [item] = exchange.pending('cancel');
  const rejected = assert.rejects(pending, error => error.code === 'QUERY_CANCELLED');
  controller.abort(); await rejected;
  assert.throws(() => exchange.accept('cancel', result(item.queryRequestId)), error => error.status === 409);
  await assert.rejects(exchange.request('timeout', request, { tables }), error => error.code === 'QUERY_RESULT_TIMEOUT');
  exchange.close();
});
