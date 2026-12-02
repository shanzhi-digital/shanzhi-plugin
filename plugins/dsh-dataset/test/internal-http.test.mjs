import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { InternalHttp } from '../internal-http.js';
import { AiTasks } from '../ai-tasks.js';
import { applyWithServices } from '../index.js';

const token = 'test-only-'.repeat(5);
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

async function start(t, { enabled = true, createServices, events = [] } = {}) {
  const data = fixture(events), hostRoutes = new Map(), tools = [];
  let transport, dispose;
  await applyWithServices({ connection: { fetch: { register(route) { hostRoutes.set(route.path, route); return () => hostRoutes.delete(route.path); } } },
    tools: { register(tool) { tools.push(tool); return () => {}; } }, on(_event, handler) { dispose = handler; } },
  { internalApi: { enabled, port: 0, token } }, { settings: data.settings, createServices: createServices || (async () => data.services),
    createTransport(options) { transport = new InternalHttp(options); return transport; } });
  t.after(async () => { await dispose(); await transport.close(); });
  return { ...data, transport, hostRoutes, tools, dispose,
    call(path, options = {}) { return fetch(`http://127.0.0.1:${transport.port}${path}`, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } }); },
    host(path, options = {}) { const url = new URL(hostPrefix + path, 'http://dsh.internal'); return hostRoutes.get(url.pathname).fetch(new Request(url, options)); } };
}

test('independent host registration exposes only four AI route patterns on HTTP', async t => {
  const p = await start(t, { enabled: false });
  assert.equal(p.transport.server, null);
  assert.equal(p.transport.routes.size, 4);
  assert.equal(p.hostRoutes.size, 10);
  assert.equal(p.tools.length, 1);
  assert.deepEqual(await (await p.host('questions')).json(), { revision: 0, questions: [] });
  assert.throws(() => p.transport.register({ path: '/api/question-set/save' }), /仅允许/);
  await p.dispose();
  assert.equal(p.hostRoutes.size, 0);
  assert.equal(p.transport.routes.size, 0);
});

test('HTTP rejects CRUD/config and requires service authentication without browser origin', async t => {
  const p = await start(t);
  for (const path of ['/api/question-set/questions', '/api/question-set/save', '/api/dataset/catalog', '/api/dataset/prompt-settings', `${prefix}/x/apply`, `${prefix}/x/discard`]) {
    assert.equal((await p.call(path)).status, 404, path);
  }
  assert.equal((await fetch(`http://127.0.0.1:${p.transport.port}${prefix}`, post({}))).status, 401);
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

test('listener requires a strong configured token and releases port when disposed', async t => {
  const missing = new InternalHttp({ enabled: true, port: 0 });
  await assert.rejects(missing.listen(), /令牌/);
  const p = await start(t);
  const port = p.transport.port;
  const conflict = new InternalHttp({ enabled: true, port, token });
  await assert.rejects(conflict.listen(), error => error.code === 'EADDRINUSE');
  await p.dispose();
  const replacement = new InternalHttp({ enabled: true, port, token });
  t.after(() => replacement.close());
  await replacement.listen();
  assert.equal(replacement.port, port);
});
