import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerTool } from '../worker-tool.js';
import { apply, inject } from '../worker.js';

const task = '11111111-1111-4111-8111-111111111111';
const execution = '22222222-2222-4222-8222-222222222222';
const endpoint = `http://127.0.0.1:8080/internal/dataset-ai/tasks/${task}/executions/${execution}`;
const reply = (body, result = { ok: true }) => Response.json({ code: 200, data: { runId: task, executionId: execution, requestId: body.requestId, result } });

test('worker registers only its native tool and never loads the host UI', () => {
  assert.deepEqual(inject, ['tools']);
  const old = process.env.AIREADY_DATASET_EXECUTION_URL;
  process.env.AIREADY_DATASET_EXECUTION_URL = endpoint;
  try {
    let registered;
    apply({ tools: { register(tool) { registered = tool; } } });
    assert.equal(registered.name, 'question_set_snapshot_task');
  } finally {
    if (old === undefined) delete process.env.AIREADY_DATASET_EXECUTION_URL;
    else process.env.AIREADY_DATASET_EXECUTION_URL = old;
  }
});

test('worker sends bound operations and returns Web query receipts unchanged', async () => {
  const result = { queryRequestId: 'receipt', connectionVersion: 2, columns: ['n'], rows: [[3]], tables: [] };
  const tool = createWorkerTool({ endpoint }, async (url, options) => {
    assert.equal(url, endpoint + '/operations');
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.equal(body.operation, 'query');
    assert.match(body.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(body.sql, 'select 3');
    return reply(body, result);
  });
  assert.deepEqual(await tool.execute({ operation: 'query', itemId: task, sql: 'select 3' }), result);
});

test('worker rejects foreign bindings and mismatched receipts without retrying', async () => {
  for (const bad of [endpoint.replace('127.0.0.1', 'example.com'), endpoint + '?route=other', endpoint.replace('http:', 'https:')]) {
    assert.throws(() => createWorkerTool({ endpoint: bad }));
  }
  let calls = 0;
  const tool = createWorkerTool({ endpoint }, async () => { calls++; return Response.json({ code: 200, data: { runId: 'other' } }); });
  await assert.rejects(tool.execute({ operation: 'plan', candidates: [] }), /回执/);
  assert.equal(calls, 1);
});

test('worker requires finish receipt and refuses subsequent operations', async () => {
  const tool = createWorkerTool({ endpoint }, async (_url, options) => reply(JSON.parse(options.body)));
  await tool.execute({ operation: 'finish' });
  await assert.rejects(tool.execute({ operation: 'read' }), /已经完成/);
});
