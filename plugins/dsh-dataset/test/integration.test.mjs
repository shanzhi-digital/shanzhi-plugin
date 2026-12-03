import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createQuestionStore } from '../store.js';
import { createQueryService } from '../query.js';
import { QuestionFlow } from '../flow.js';
import { AiTasks } from '../ai-tasks.js';
import { applyWithServices } from '../index.js';
import { InternalHttp } from '../internal-http.js';
import { createSnapshotTasks } from '../snapshot-tasks.js';
import { SnapshotFlow } from '../snapshot-flow.js';
import { QueryExchange } from '../query-exchange.js';

const token = 'integration-fixture-token-'.repeat(3);
const sourceId = '10000000-0000-4000-8000-000000000001';
const questionId = '20000000-0000-4000-8000-000000000001';
const table = { tableId: 'public.beds', name: 'beds', schema: 'public', fields: [{ name: 'count', type: 'integer', nullable: false }], structureHash: 'beds-structure-v1' };
const sourceVersion = 7;
const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const initialQuestion = { id: questionId, question: '床位总数是多少？', answer: '', origin: 'user', selected: false, sourceId, tableIds: ['public.beds'], queried: false };

/** SQL boundary substitute only: storage and transactions are in memory, never a real PG assertion. */
function memoryDatabase() {
  let row = { revision: 3, questions_json: JSON.stringify([initialQuestion]) }, closed = false, inTransaction = false;
  const statements = [];
  const pool = { async query(sql, values) {
    assert.equal(closed, false);
    statements.push(sql);
    if (sql === 'SELECT row_version, is_enabled FROM datasource_connection WHERE id = $1 FOR SHARE') {
      assert.equal(inTransaction, true, 'source version locks belong to the save transaction');
      return { rows: values[0] === sourceId ? [{ row_version: sourceVersion, is_enabled: true }] : [] };
    }
    if (sql === 'SELECT row_version, enabled FROM dbx_datasource_profile WHERE id = $1 FOR SHARE') {
      assert.equal(inTransaction, true);
      return { rows: [] };
    }
    if (sql.startsWith('SELECT revision, questions_json FROM dataset_question_set WHERE id = 1')) return { rows: [structuredClone(row)] };
    if (sql === 'UPDATE dataset_question_set SET revision = $1, questions_json = $2 WHERE id = 1') {
      row = { revision: values[0], questions_json: values[1] };
      return { rowCount: 1, rows: [] };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  } };
  const db = { pool, async transaction(work) {
    const before = structuredClone(row);
    inTransaction = true;
    try { return await work(pool); } catch (error) { row = before; throw error; } finally { inTransaction = false; }
  }, async close() { closed = true; } };
  return { db, statements, snapshot: () => ({ revision: row.revision, questions: JSON.parse(row.questions_json) }),
    webSave(questions) { row = { revision: row.revision + 1, questions_json: JSON.stringify(questions) }; } };
}

async function fixture(t) {
  const storage = memoryDatabase(), sourceRequests = [], bridgeCalls = [], tools = new Map(), routes = new Map();
  const observers = new Map();
  let dispose, transport, flow, query, tasks, sessionCount = 0, bridgeClosed = false;
  const sourceServer = http.createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      const url = new URL(req.url, 'http://source.test');
      sourceRequests.push({ method: req.method, path: url.pathname });
      let data;
      if (url.pathname === '/api/internal/dataset-sources' && req.method === 'GET') {
        data = { items: [{ id: sourceId, name: '床位数据', engine: 'postgres', enabled: true, revision: sourceVersion, queryable: true }] };
      } else if (url.pathname === `/api/internal/dataset-sources/${sourceId}/schema` && req.method === 'GET') {
        assert.equal(url.searchParams.get('cursor'), '0');
        data = { sourceId, name: '床位数据', engine: 'postgres', connectionVersion: sourceVersion, tables: [table], nextCursor: null };
      } else if (url.pathname === `/api/internal/dataset-sources/${sourceId}/query` && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const input = JSON.parse(body);
        assert.equal(input.connectionVersion, sourceVersion);
        assert.match(input.sql, /^SELECT (?:sum|avg)\(count\) FROM beds$/u);
        const total = input.sql.includes('sum(');
        sourceRequests.at(-1).body = input;
        data = { columns: [total ? 'total' : 'average'], rows: [[total ? 12 : 6]], rowCount: 1, truncated: false, connectionVersion: sourceVersion, tables: [table] };
      } else { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
    } catch (error) { res.writeHead(500).end(JSON.stringify({ error: error.message })); }
  });
  t.after(async () => {
    try { await dispose?.(); }
    finally {
      await transport?.close();
      await query?.close();
      sourceServer.closeAllConnections();
      await new Promise(resolve => sourceServer.close(resolve));
    }
  });
  sourceServer.listen(0, '127.0.0.1');
  await once(sourceServer, 'listening');
  query = createQueryService({ config: { sourceService: { url: `http://127.0.0.1:${sourceServer.address().port}`, token } } });
  const store = createQuestionStore(storage.db, { query });
  const bridge = {
    async create() { const sessionId = `integration-session-${++sessionCount}`; bridgeCalls.push(['create', sessionId]); return { sessionId }; },
    async observe({ sessionId, onEnd }) { observers.set(sessionId, onEnd); return async () => observers.delete(sessionId); },
    async send({ sessionId, text }) {
      bridgeCalls.push(['send', sessionId, text]);
      const call = input => tools.get('question_set_task').execute(input, { agent: { session: { id: sessionId } } });
      try {
        const catalog = await call({ operation: 'read' });
        assert.equal(catalog.source.id, sourceId);
        assert.equal(catalog.tables[0].structureHash, table.structureHash);
        const planned = await call({ operation: 'plan', candidates: [{ question: `床位平均数是多少（第${sessionCount}批）？` }] });
        for (const item of planned.items) {
          const total = item.id === questionId;
          const result = await call({ operation: 'query', itemId: item.id, sql: total ? 'SELECT sum(count) FROM beds' : 'SELECT avg(count) FROM beds' });
          assert.deepEqual(result.rows, [[total ? 12 : 6]]);
          await call({ operation: 'answer', itemId: item.id, answer: total ? '床位合计12张。' : '平均床位6张。', queryIds: [result.queryId] });
        }
        await call({ operation: 'finish' });
      } catch (error) { observers.get(sessionId)?.(error); }
      return { accepted: true };
    },
    async cancel() {}, async close() { bridgeClosed = true; },
  };
  flow = new QuestionFlow({ store, query, bridge, cwd: process.cwd(), timeoutMs: 5000 });
  tasks = new AiTasks({ validate: input => flow.validate(input), identify: input => ({ kind: input.kind, questionIds: input.questionIds }), execute: (...args) => flow.run(...args) });
  const settings = { async get() { return { prompt: '依据真实床位数据回答。' }; }, async save(input) { return input; } };
  await applyWithServices({
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } } },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name); } },
    on(event, handler) { assert.equal(event, 'dispose'); dispose = handler; },
  }, { internalApi: { enabled: true, port: 0 } }, {
    settings, createServices: async () => ({ db: storage.db, store, query, flow, tasks }),
    createV2Services: async () => { throw new Error('v1 must not initialize v2'); },
    createTransport(options) { transport = new InternalHttp(options); return transport; },
  });
  const external = (path, options = {}) => fetch(`http://127.0.0.1:${transport.port}${path}`, options);
  const host = (path, options = {}) => {
    const url = new URL(`/api/question-set/${path}`, 'http://host.internal');
    const route = routes.get(url.pathname);
    assert.ok(route, `Host route ${url.pathname} must exist`);
    return route.fetch(new Request(url, options));
  };
  async function generate() {
    const response = await external('/api/dataset/ai-tasks', post({ kind: 'generalize', revision: storage.snapshot().revision, questionIds: [questionId] }));
    assert.equal(response.status, 202);
    const { task } = await response.json();
    // Synchronize completion without a timing sleep; assertions read the HTTP public snapshot.
    await tasks.tasks.get(task.taskId).done;
    const status = await external(`/api/dataset/ai-tasks/${task.taskId}`);
    assert.equal(status.status, 200);
    const finished = (await status.json()).task;
    assert.equal(finished.status, 'succeeded', JSON.stringify(finished));
    return finished;
  }
  return { storage, sourceRequests, bridgeCalls, external, host, generate, dispose: () => dispose(), isBridgeClosed: () => bridgeClosed };
}

async function snapshotFixture(t, { generalize = false } = {}) {
  const tools = new Map(), hostRoutes = new Map(), queryWaiters = [];
  let dispose, transport, legacyInitializations = 0, snapshotInitializations = 0, sessionCount = 0, bridgeClosed = false;
  const bridge = {
    async create() { return { sessionId: `snapshot-session-${++sessionCount}` }; },
    async observe() { return async () => {}; },
    async send({ sessionId }) {
      const call = input => tools.get('question_set_snapshot_task').execute(input, { agent: { session: { id: sessionId } } });
      const catalog = await call({ operation: 'read' });
      const items = generalize ? (await call({ operation: 'plan', candidates: [{ question: '床位平均数？', tableIds: [table.tableId] }] })).items : catalog.items;
      try {
        for (const item of items) {
          const query = call({ operation: 'query', itemId: item.id, sql: 'SELECT sum(count) FROM beds' });
          queryWaiters.shift()?.();
          const result = await query;
          await call({ operation: 'answer', itemId: item.id, answer: '床位合计12张。', queryIds: [result.queryRequestId] });
        }
        await call({ operation: 'finish' });
      } catch (error) {
        if (error.name !== 'AbortError') throw error;
      }
    },
    async cancel() {}, async close() { bridgeClosed = true; },
  };
  await applyWithServices({
    connection: { fetch: { register(route) { hostRoutes.set(route.path, route); return () => hostRoutes.delete(route.path); } } },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name); } },
    on(_event, handler) { dispose = handler; },
  }, { internalApi: { enabled: true, port: 0 } }, {
    settings: { async get() { return { prompt: 'legacy prompt' }; } },
    createServices: async () => { legacyInitializations++; throw new Error('PG is not configured'); },
    createV2Services: async () => {
      snapshotInitializations++;
      const exchange = new QueryExchange(), flow = new SnapshotFlow({ bridge, exchange, cwd: process.cwd(), timeoutMs: 5000 });
      return { exchange, flow, tasks: createSnapshotTasks({ flow, exchange }) };
    },
    createTransport(options) { transport = new InternalHttp(options); return transport; },
  });
  t.after(() => dispose());
  const call = (path, options = {}) => fetch(`http://127.0.0.1:${transport.port}/api/dataset/v2/ai-tasks${path}`, options);
  const input = { protocolVersion: 2, clientRequestId: randomUUID(), kind: generalize ? 'generalize' : 'answer', answerMode: 'query', context: {
    datasetId: 'web-dataset', revision: 3, questions: [{ id: questionId, question: initialQuestion.question, answer: '', sourceId, tableIds: [table.tableId] }],
    existingQuestions: [], sources: [{ sourceId, name: '床位数据', engine: 'postgres', connectionVersion: sourceVersion, tables: [table] }],
  } };
  const waitingQuery = () => new Promise(resolve => queryWaiters.push(resolve));
  async function status(id, expected) {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      const response = await call(`/${id}`);
      assert.equal(response.status, 200);
      const task = (await response.json()).task;
      if (!expected || task.status === expected) return task;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`task did not reach ${expected}`);
  }
  return { call, input, waitingQuery, status, tools, dispose,
    counts: () => ({ legacyInitializations, snapshotInitializations }), isBridgeClosed: () => bridgeClosed };
}

test('v2 snapshot execution waits for Web SQL results without initializing PG or legacy query services', { timeout: 10000 }, async t => {
  const p = await snapshotFixture(t), ready = p.waitingQuery();
  assert.deepEqual(p.counts(), { legacyInitializations: 0, snapshotInitializations: 0 });
  const created = await p.call('', post(p.input));
  assert.equal(created.status, 202);
  const { task } = await created.json();
  await ready;
  const pending = await p.status(task.taskId);
  assert.equal(pending.progress.phase, 'waiting_query');
  assert.equal(pending.pendingQueries.length, 1);
  const query = pending.pendingQueries[0];
  assert.equal(query.sql, 'SELECT sum(count) FROM beds');
  const body = { queryRequestId: query.queryRequestId, status: 'succeeded', connectionVersion: sourceVersion,
    result: { columns: ['total'], rows: [[12]], rowCount: 1, truncated: false, tables: [{ tableId: table.tableId, structureHash: table.structureHash }] } };
  const accepted = await p.call(`/${task.taskId}/query-results`, post(body));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { accepted: true, queryRequestId: query.queryRequestId });
  assert.equal((await p.call(`/${task.taskId}/query-results`, post(body))).status, 200);
  const finished = await p.status(task.taskId, 'succeeded');
  assert.equal(finished.result.updates[0].answer, '床位合计12张。');
  assert.equal(finished.result.updates[0].queried, true);
  assert.deepEqual(finished.pendingQueries, []);
  assert.deepEqual(p.counts(), { legacyInitializations: 0, snapshotInitializations: 1 });
  await assert.rejects(p.tools.get('question_set_snapshot_task').execute({ operation: 'read' }, { agent: { session: { id: 'unrelated' } } }), /会话/);
  assert.equal((await p.call(`/${task.taskId}/retry`, post({}))).status, 409);
  await p.dispose();
  assert.equal(p.isBridgeClosed(), true);
});

test('v2 cancellation clears pending SQL and rejects late query results without legacy initialization', { timeout: 10000 }, async t => {
  const p = await snapshotFixture(t), ready = p.waitingQuery();
  const created = await p.call('', post(p.input));
  const { task } = await created.json();
  await ready;
  const [query] = (await p.status(task.taskId)).pendingQueries;
  assert.equal((await p.call(`/${task.taskId}/cancel`, post({}))).status, 200);
  const cancelled = await p.status(task.taskId, 'cancelled');
  assert.deepEqual(cancelled.pendingQueries, []);
  const late = await p.call(`/${task.taskId}/query-results`, post({ queryRequestId: query.queryRequestId, status: 'failed', error: { code: 'CANCELLED', message: '已取消' } }));
  assert.equal(late.status, 409);
  const retryReady = p.waitingQuery();
  const retry = await p.call(`/${task.taskId}/retry`, post({}));
  assert.equal(retry.status, 202);
  const retried = (await retry.json()).task;
  assert.notEqual(retried.taskId, task.taskId);
  await retryReady;
  assert.equal((await p.status(retried.taskId)).pendingQueries.length, 1);
  assert.equal((await p.call(`/${retried.taskId}/cancel`, post({}))).status, 200);
  await p.status(retried.taskId, 'cancelled');
  assert.deepEqual(p.counts(), { legacyInitializations: 0, snapshotInitializations: 1 });
});

test('external AI runs actual flow tools; host apply then explicit save persists the shared snapshot', async t => {
  const p = await fixture(t);
  const sources = await (await p.host('sources')).json();
  assert.equal(sources.items[0].revision, sourceVersion);
  const finished = await p.generate();
  assert.equal(finished.result.candidates.length, 1);
  assert.equal(finished.result.updates.length, 1);
  assert.equal(finished.result.candidates[0].queried, true);
  assert.equal(finished.result.candidates[0].queries[0].connectionVersion, sourceVersion);
  assert.equal(p.bridgeCalls.filter(call => call[0] === 'send').length, 1);
  assert.equal(p.sourceRequests.filter(call => call.method === 'POST').length, 2);
  assert.deepEqual(p.storage.snapshot(), { revision: 3, questions: [initialQuestion] });
  const apply = await p.host('results-apply', post({ taskId: finished.taskId, updateIds: [questionId], candidateIds: [finished.result.candidates[0].id] }));
  assert.equal(apply.status, 200);
  const draft = await apply.json();
  assert.equal(typeof draft.proofId, 'string');
  assert.equal(p.storage.snapshot().revision, 3, 'applying only stages a draft');
  const savedResponse = await p.host('save', { ...post(draft), method: 'PUT' });
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  assert.equal(saved.revision, 4);
  assert.equal(saved.questions[0].answer, '床位合计12张。');
  assert.equal(saved.questions[0].origin, 'user');
  assert.equal(saved.questions[1].origin, 'ai');
  assert.deepEqual(saved.questions[1].tableIds, ['public.beds']);
  assert.equal(saved.questions[1].selected, false);
  assert.deepEqual(await (await p.host('questions')).json(), saved);
  assert.deepEqual(p.storage.snapshot(), saved, 'Web and plugin read the same serialized row');
  assert.equal(p.storage.statements.filter(sql => sql.startsWith('UPDATE')).length, 1);
  const sourceLock = p.storage.statements.findIndex(sql => sql.includes('FROM datasource_connection') && sql.endsWith('FOR SHARE'));
  const questionLock = p.storage.statements.findIndex(sql => sql.endsWith('FOR UPDATE'));
  assert.ok(sourceLock >= 0 && sourceLock < questionLock, 'flow supplies sourceVersions for locking before the question-set write');
  assert.doesNotMatch(JSON.stringify(saved), /proofId|queries|Bearer|integration-fixture-token/u);
  await p.dispose();
  assert.equal(p.isBridgeClosed(), true);
});

test('external HTTP cannot read or mutate question CRUD and cannot apply an AI result', async t => {
  const p = await fixture(t);
  for (const path of ['/api/question-set/questions', '/api/question-set/save', '/api/question-set/results-apply', '/api/dataset/questions', '/api/dataset/sources', `/api/dataset/ai-tasks/${randomUUID()}/apply`]) {
    assert.equal((await p.external(path)).status, 404, path);
    assert.equal((await p.external(path, { ...post({ revision: 3, questions: [] }), method: 'PUT' })).status, 404, path);
  }
  assert.equal(p.sourceRequests.length, 0);
  assert.deepEqual(p.storage.snapshot(), { revision: 3, questions: [initialQuestion] });
});

test('a direct Web edit to the shared row makes an already-applied AI draft fail with 409', async t => {
  const p = await fixture(t);
  const finished = await p.generate();
  const response = await p.host('results-apply', post({ taskId: finished.taskId, updateIds: [questionId], candidateIds: [finished.result.candidates[0].id] }));
  assert.equal(response.status, 200);
  const draft = await response.json();
  const webQuestion = { ...initialQuestion, answer: 'Web用户人工修改的答案。' };
  p.storage.webSave([webQuestion]);
  const save = await p.host('save', { ...post(draft), method: 'PUT' });
  assert.equal(save.status, 409);
  assert.match((await save.json()).message, /题库已更新/u);
  assert.deepEqual(await (await p.host('questions')).json(), { revision: 4, questions: [webQuestion] });
  assert.equal(p.storage.statements.filter(sql => sql.startsWith('UPDATE')).length, 0);
});

test('v2 generalize HTTP queries the original question and the new candidate with separate evidence', { timeout: 10000 }, async t => {
  const p = await snapshotFixture(t, { generalize: true });
  const firstReady = p.waitingQuery();
  const created = await p.call('', post(p.input));
  assert.equal(created.status, 202);
  const { task } = await created.json();
  await firstReady;
  const [originalQuery] = (await p.status(task.taskId)).pendingQueries;
  assert.equal(originalQuery.itemId, questionId);
  const secondReady = p.waitingQuery();
  const resultFor = query => ({ queryRequestId: query.queryRequestId, status: 'succeeded', connectionVersion: sourceVersion,
    result: { columns: ['total'], rows: [[12]], rowCount: 1, truncated: false, tables: [{ tableId: table.tableId, structureHash: table.structureHash }] } });
  assert.equal((await p.call(`/${task.taskId}/query-results`, post(resultFor(originalQuery)))).status, 200);
  await secondReady;
  const midway = await p.status(task.taskId);
  assert.equal(midway.result.updates[0].state, 'completed');
  assert.equal(midway.result.updates[0].id, questionId);
  assert.equal(midway.progress.completed, 1);
  const [candidateQuery] = midway.pendingQueries;
  assert.notEqual(candidateQuery.itemId, questionId);
  assert.equal((await p.call(`/${task.taskId}/query-results`, post(resultFor(candidateQuery)))).status, 200);
  const finished = await p.status(task.taskId, 'succeeded');
  assert.equal(finished.result.updates.length, 1);
  assert.equal(finished.result.candidates.length, 1);
  assert.equal(finished.result.updates[0].queries[0].queryRequestId, originalQuery.queryRequestId);
  assert.equal(finished.result.candidates[0].queries[0].queryRequestId, candidateQuery.queryRequestId);
  assert.deepEqual(finished.result.updates[0].tableIds, [table.tableId]);
  assert.equal(finished.progress.total, 2);
  assert.equal(finished.progress.success, 2);
});
