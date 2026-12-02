import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotTasks } from '../snapshot-tasks.js';
import { QueryExchange } from '../query-exchange.js';

const input = (clientRequestId = 'request') => ({ protocolVersion: 2, clientRequestId, kind: 'answer', answerMode: 'query', context: { datasetId: 'dataset', questions: [{ id: 'q' }] } });
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({ execute, ...options } = {}) {
  const exchange = new QueryExchange();
  let calls = 0;
  const flow = {
    validate(value) { assert.equal(value.protocolVersion, 2); },
    async run(value, signal, report, taskId) { calls++; return execute ? execute(value, signal, report, taskId) : { updates: [] }; },
    retry(_id, value) { return { ...value, retryToken: 'internal' }; },
    forget() {},
  };
  const tasks = createSnapshotTasks({ flow, exchange, ...options });
  return { tasks, exchange, get calls() { return calls; } };
}

test('same creation ID is idempotent and different payload conflicts', async () => {
  const f = fixture();
  const one = f.tasks.start(input());
  const two = f.tasks.start({ ...input(), context: { questions: [{ id: 'q' }], datasetId: 'dataset' } });
  assert.equal(one.taskId, two.taskId);
  assert.equal(two.clientRequestId, 'request');
  assert.throws(() => f.tasks.start({ ...input(), answerMode: 'none' }), error => error.status === 409);
  assert.throws(() => f.tasks.start({ ...input('injection'), seed: {} }), error => error.status === 400);
  await tick(); assert.equal(f.calls, 1);
  assert.equal(f.tasks.get(one.taskId).status, 'succeeded');
  assert.equal(f.tasks.get(one.taskId).progress.phase, 'finished');
  assert.throws(() => f.tasks.retry(one.taskId), error => error.status === 409);
  await f.tasks.close();
});

test('different datasets can run identical IDs and cancellation settles before retry', async () => {
  const f = fixture({ execute: (_input, signal) => new Promise((_yes, no) => { signal.throwIfAborted(); signal.addEventListener('abort', () => no(signal.reason), { once: true }); }) });
  const first = f.tasks.start(input());
  const secondInput = input('second'); secondInput.context.datasetId = 'other';
  const second = f.tasks.start(secondInput);
  await tick();
  f.tasks.cancel(first.taskId);
  assert.throws(() => f.tasks.retry(first.taskId), error => error.status === 409);
  await tick();
  assert.equal(f.tasks.get(first.taskId).status, 'cancelled');
  assert.equal(f.tasks.get(first.taskId).error.code, 'TASK_CANCELLED');
  const retry = f.tasks.retry(first.taskId);
  assert.notEqual(retry.taskId, first.taskId);
  assert.equal(f.tasks.retry(first.taskId).taskId, retry.taskId);
  assert.equal(f.tasks.get(second.taskId).status, 'running');
  await tick(); await f.tasks.close();
});

test('pending SQL is exposed, accepted, and no longer shown after task completion', async () => {
  let exchange;
  const f = fixture({ execute: async (_input, signal, _report, taskId) => exchange.request(taskId, {
    purpose: 'answer', itemId: 'q', sourceId: 's', connectionVersion: 0, sql: 'SELECT id FROM t', maxRows: 200, timeoutMs: 45000,
  }, { signal, tables: [{ tableId: 't', structureHash: 'h' }] }) });
  exchange = f.exchange;
  const task = f.tasks.start(input()); await tick();
  const request = f.tasks.get(task.taskId).pendingQueries[0];
  f.tasks.accept(task.taskId, { queryRequestId: request.queryRequestId, status: 'succeeded', connectionVersion: 0,
    result: { columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, tables: [{ tableId: 't', structureHash: 'h' }] } });
  await tick();
  assert.equal(f.tasks.get(task.taskId).status, 'succeeded');
  assert.deepEqual(f.tasks.get(task.taskId).pendingQueries, []);
  await f.tasks.close();
});

test('expired tasks release request IDs and exchange records', async () => {
  let now = 0;
  const f = fixture({ now: () => now, retentionMs: 10 });
  const one = f.tasks.start(input()); await tick();
  now = 11;
  assert.throws(() => f.tasks.get(one.taskId), error => error.status === 404);
  const next = f.tasks.start(input());
  assert.notEqual(one.taskId, next.taskId);
  await tick(); await f.tasks.close();
});
