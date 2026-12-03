import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { InternalHttp } from '../internal-http.js';
import { AiTasks } from '../ai-tasks.js';
import { applyWithServices } from '../index.js';

const prefix = '/api/dataset/ai-tasks';
const hostPrefix = '/api/question-set/';
const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(events = []) {
  const executions = [];
  let prompt = '本地业务要求';
  const flow = { drafts: new Map(), prune() {}, retire() {},
    async run(input, signal, report, taskId) {
      report({ sessionId: 'session-test', progress: { phase: 'answering', completed: 0, total: 1, success: 0, failed: 0 } });
      return new Promise((resolve, reject) => {
        executions.push({ input, signal, taskId, resolve });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    retry(taskId) { return { ...executions.find(item => item.taskId === taskId).input, retryToken: 'private' }; },
    async save(input) { return { revision: input.revision + 1, questions: input.questions }; },
    async apply() { return { revision: 0, questions: [], proofId: 'private-proof' }; },
    discard() { return { ok: true }; },
    async close() { events.push('flow'); },
  };
  const tasks = new AiTasks({ identify: input => ({ questionIds: input.questionIds, kind: input.kind }), execute: (...args) => flow.run(...args) });
  const close = tasks.close.bind(tasks);
  tasks.close = async () => { await close(); events.push('tasks'); };
  return { executions, services: { flow, tasks, store: { async load() { return { revision: 0, questions: [] }; } },
    query: { async sources() { return []; }, async close() { events.push('query'); } }, db: { async close() { events.push('db'); } } },
    settings: { async get() { return { prompt }; }, async save(input) { prompt = input.prompt; return { prompt }; } } };
}

async function start(t, { enabled = true, createServices, createV2Services = async () => { throw new Error('v2 must remain lazy'); }, events = [] } = {}) {
  const data = fixture(events), hostRoutes = new Map(), tools = [];
  let transport, dispose;
  await applyWithServices({ connection: { fetch: { register(route) { hostRoutes.set(route.path, route); return () => hostRoutes.delete(route.path); } } },
    tools: { register(tool) { tools.push(tool); return () => {}; } }, on(_event, handler) { dispose = handler; } },
  { internalApi: { enabled, port: 0 } }, { settings: data.settings, createServices: createServices || (async () => data.services), createV2Services,
    createTransport(options) { transport = new InternalHttp(options); return transport; } });
  t.after(async () => { await dispose(); await transport.close(); });
  return { ...data, transport, hostRoutes, tools, dispose,
    call(path, options = {}) { return fetch(`http://127.0.0.1:${transport.port}${path}`, options); },
    host(path, options = {}) { const url = new URL(hostPrefix + path, 'http://dsh.internal'); return hostRoutes.get(url.pathname).fetch(new Request(url, options)); } };
}

test('independent host registration exposes AI tasks and the prompt catalogue on HTTP', async t => {
  const p = await start(t, { enabled: false });
  assert.equal(p.transport.server, null);
  assert.equal(p.transport.routes.size, 10);
  assert.equal(p.hostRoutes.size, 10);
  assert.equal(p.tools.length, 2);
  assert.equal(new Set(p.tools.map(tool => tool.name)).size, 2);
  assert.deepEqual(await (await p.host('questions')).json(), { revision: 0, questions: [] });
  assert.throws(() => p.transport.register({ path: '/api/question-set/save' }), /仅允许/);
  await p.dispose();
  assert.equal(p.hostRoutes.size, 0);
  assert.equal(p.transport.routes.size, 0);
});

test('HTTP rejects CRUD/config and accepts direct loopback calls without authentication', async t => {
  const p = await start(t);
  for (const path of ['/api/question-set/questions', '/api/question-set/save', '/api/dataset/catalog', '/api/dataset/prompt-settings', `${prefix}/x/apply`, `${prefix}/x/discard`]) {
    assert.equal((await p.call(path)).status, 404, path);
  }
  assert.equal((await fetch(`http://127.0.0.1:${p.transport.port}${prefix}/missing`)).status, 404);
  assert.equal((await p.call(prefix, { headers: { Origin: 'https://external.test' } })).status, 403);
  assert.equal((await p.call(prefix)).status, 405);
  assert.equal((await p.call(prefix, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await p.call(prefix, post({ questionIds: ['q'], revision: 0, untrusted: true }))).status, 400);
  const response = await p.call(prefix, post({ questionIds: ['q'], revision: 0, kind: 'answer' }));
  assert.equal(response.status, 202);
  const task = (await response.json()).task;
  assert.equal((await p.call(`${prefix}/${task.taskId}?other=true`)).status, 404);
  assert.equal((await p.call(`${prefix}/${task.taskId}`, post({}))).status, 405);
});

test('HTTP forwards AI to same DSH task service, reports progress and cancels', async t => {
  const p = await start(t);
  const response = await p.call(prefix, post({ kind: 'answer', revision: 3, questionIds: ['question-one'] }));
  assert.equal(response.status, 202);
  const task = (await response.json()).task;
  await tick();
  assert.match(p.executions[0].input.prompt, /真实查询/);
  const hostTask = (await (await p.host(`ai-tasks?taskId=${task.taskId}`)).json()).task;
  const httpTask = (await (await p.call(`${prefix}/${task.taskId}`)).json()).task;
  assert.deepEqual(httpTask, hostTask);
  assert.equal(httpTask.sessionId, 'session-test');
  assert.equal((await p.call(`${prefix}/${task.taskId}/cancel`, post({}))).status, 200);
  await p.services.tasks.tasks.get(task.taskId).done;
  assert.equal((await (await p.call(`${prefix}/${task.taskId}`)).json()).task.status, 'cancelled');
  assert.equal(p.executions[0].signal.aborted, true);
});

test('host prompt settings and save remain internal; finished AI results are shared', async t => {
  const p = await start(t);
  await p.host('prompt-settings', post({ prompt: '经过调整的业务要求' }));
  const response = await p.host('ai-tasks', post({ revision: 0, questionIds: ['q'] }));
  const task = (await response.json()).task;
  await tick();
  assert.equal(p.executions[0].input.prompt, '经过调整的业务要求');
  p.executions[0].resolve({ updates: [], candidates: [], revision: 0 });
  await p.services.tasks.tasks.get(task.taskId).done;
  assert.equal((await (await p.call(`${prefix}/${task.taskId}`)).json()).task.status, 'succeeded');
  const saved = await p.host('save', { ...post({ revision: 0, questions: [] }), method: 'PUT' });
  assert.deepEqual(await saved.json(), { revision: 1, questions: [] });
  const retry = await p.call(`${prefix}/${task.taskId}/retry`, post({}));
  assert.equal(retry.status, 202);
});

test('initialization failure does not leak credentials and host prompts remain accessible', async t => {
  const p = await start(t, { createServices: async () => { throw new Error('password=never-leak'); } });
  assert.equal((await p.host('prompt-settings')).status, 200);
  const failure = await p.call(prefix, post({ revision: 0, questionIds: ['q'] }));
  assert.equal(failure.status, 503);
  assert.doesNotMatch(await failure.text(), /never-leak/);
});

test('v2 forwards facade calls, validates empty action bodies and preserves HTTP boundaries', async t => {
  const prefix = '/api/dataset/v2/ai-tasks', calls = [], events = [];
  let initialized = 0;
  const task = { taskId: 'snapshot-1', status: 'running' };
  const p = await start(t, { events, createServices: async () => { throw new Error('legacy service must remain lazy'); },
    createV2Services: async () => {
      initialized++;
      return { tasks: {
        start(input) { calls.push(['start', input]); return task; },
        get(id) { calls.push(['get', id]); return task; },
        cancel(id) { calls.push(['cancel', id]); return task; },
        retry(id) { calls.push(['retry', id]); return { ...task, taskId: 'snapshot-2' }; },
        accept(id, input) { calls.push(['accept', id, input]); return { accepted: true, queryRequestId: input.queryRequestId }; },
        async close() { events.push('v2-tasks'); },
      }, flow: { async close() { events.push('v2-flow'); } } };
    } });
  assert.equal(initialized, 0);
  assert.equal((await p.call(prefix, { ...post({}), headers: { ...post({}).headers, Origin: 'https://browser.test' } })).status, 403);
  assert.equal((await p.call(prefix, post({ oversized: 'x'.repeat(1048576) }))).status, 413);
  assert.equal(initialized, 0);
  for (const path of [`${prefix}/x/apply`, `${prefix}/x/discard`, `${prefix}/x/query-results/more`, `${prefix}?x=1`]) {
    assert.equal((await p.call(path, post({}))).status, 404);
  }
  assert.throws(() => p.transport.register({ path: `${prefix}/:taskId/apply` }), /仅允许/);
  const input = { protocolVersion: 2, clientRequestId: 'request-1', context: { opaque: true } };
  const response = await p.call(prefix, post(input));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { task });
  assert.deepEqual(calls[0], ['start', input], 'start validation belongs to the task facade');
  assert.equal((await p.call(`${prefix}/snapshot-1`)).status, 200);
  const result = { queryRequestId: 'query-1', status: 'failed', error: { code: 'TIMEOUT', message: '超时' } };
  const accepted = await p.call(`${prefix}/snapshot-1/query-results`, post(result));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { accepted: true, queryRequestId: 'query-1' });
  assert.deepEqual(calls.at(-1), ['accept', 'snapshot-1', result]);
  for (const action of ['cancel', 'retry']) {
    assert.equal((await p.call(`${prefix}/snapshot-1/${action}`, post({ taskId: 'override' }))).status, 400);
    assert.equal((await p.call(`${prefix}/snapshot-1/${action}`, post([]))).status, 400);
    assert.equal((await p.call(`${prefix}/snapshot-1/${action}`, post({}))).status, action === 'retry' ? 202 : 200);
  }
  assert.equal(initialized, 1);
  await p.dispose();
  assert.deepEqual(events, ['v2-tasks', 'v2-flow']);
});

test('listener starts without a token and releases port when disposed', async t => {
  const p = await start(t);
  const port = p.transport.port;
  const conflict = new InternalHttp({ enabled: true, port });
  await assert.rejects(conflict.listen(), error => error.code === 'EADDRINUSE');
  await p.dispose();
  const replacement = new InternalHttp({ enabled: true, port });
  t.after(() => replacement.close());
  await replacement.listen();
  assert.equal(replacement.port, port);
});

test('HTTP rejects browser origins, forwarded headers and invalid hosts before dispatch', async t => {
  const p = await start(t);
  assert.equal(p.transport.server.address().address, '127.0.0.1');
  for (const endpoint of [prefix, '/api/dataset/v2/ai-tasks', '/api/dataset/v2/prompt-catalogue']) {
    for (const header of ['Origin', 'Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host']) {
      for (const value of ['', '127.0.0.1']) {
        assert.equal((await p.call(endpoint, { headers: { [header]: value } })).status, 403, `${endpoint} ${header}`);
      }
    }
    const status = await new Promise((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: p.transport.port, path: endpoint, headers: { Host: 'external.test' } }, res => {
        res.resume(); resolve(res.statusCode);
      });
      req.on('error', reject);
    });
    assert.equal(status, 403);
  }
});

test('HTTP checks the socket source without trusting forwarded addresses', async () => {
  const transport = new InternalHttp({ port: 17862 });
  transport.accepting = true;
  const req = new (await import('node:events')).EventEmitter();
  Object.assign(req, { socket: { remoteAddress: '192.0.2.1' }, headers: { host: '127.0.0.1:17862' }, url: prefix });
  const res = new (await import('node:events')).EventEmitter();
  Object.assign(res, { writeHead(status) { this.statusCode = status; }, end() { this.writableEnded = true; } });
  await transport._handle(req, res);
  assert.equal(res.statusCode, 403);
});

test('prompt catalogue is read-only and available without task, PG or model services', async t => {
  let initializations = 0;
  const unavailable = async () => { initializations++; throw new Error('must not initialize services'); };
  const p = await start(t, { createServices: unavailable, createV2Services: unavailable });
  const path = '/api/dataset/v2/prompt-catalogue';
  const response = await p.call(path);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const catalogue = await response.json();
  assert.equal(catalogue.schemaVersion, 1);
  assert.equal(catalogue.plugin.name, 'dsh-question-set');
  assert.deepEqual(catalogue.scenarios.map(item => item.name), ['只泛化问题与关联表', '泛化并查询答案与关联表', '查询答案与关联表']);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const result = await p.call(path, { method });
    assert.equal(result.status, 405);
    assert.equal(result.headers.get('allow'), 'GET');
  }
  for (const suffix of ['?kind=answer', '/other', '/']) assert.equal((await p.call(path + suffix)).status, 404);
  assert.equal(initializations, 0);
  assert.deepEqual(await (await p.call(path)).json(), catalogue);
  assert.equal(p.executions.length, 0);
  assert.equal(p.services.tasks.tasks.size, 0);
  await p.dispose();
  assert.equal(p.transport.routes.size, 0);
});
