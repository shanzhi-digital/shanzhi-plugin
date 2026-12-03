import test from 'node:test';
import assert from 'node:assert/strict';
import { SnapshotFlow } from '../snapshot-flow.js';
import { QueryExchange } from '../query-exchange.js';

const table = { tableId: 't1', schema: 'main', name: 'beds', structureHash: 'hash', fields: [{ name: 'count', type: 'INTEGER', nullable: false }] };
function input(overrides = {}) {
  return { protocolVersion: 2, clientRequestId: 'request-1', kind: 'generalize', answerMode: 'query',
    context: { datasetId: 'dataset', revision: 3, questions: [{ id: 'q1', question: '床位总数？', answer: '旧答案', sourceId: 'source', tableIds: ['t1'] }],
      existingQuestions: ['床位平均数？'], sources: [{ sourceId: 'source', name: '养老', engine: 'sqlite', connectionVersion: 1, tables: [structuredClone(table)] }] },
    options: { maxCandidates: 10 }, ...overrides };
}
function fixture(script, options = {}) {
  let flow;
  const calls = [], reports = [], prompts = [], cancelled = [], cleaned = [], closed = [], sessions = [];
  const observers = new Map();
  const bridge = {
    async create({ cwd }) { assert.equal(cwd, process.cwd()); const sessionId = `session-${sessions.length + 1}`; sessions.push(sessionId); return { sessionId }; },
    async observe({ sessionId, onEnd }) { observers.set(sessionId, onEnd); return async () => { cleaned.push(sessionId); }; },
    async send({ sessionId, text }) {
      prompts.push(text);
      try { await script({ sessionId, call: value => flow.task(value, { agent: { session: { id: sessionId } } }) }); }
      catch (error) { observers.get(sessionId)(error); }
      return { accepted: true };
    },
    async cancel(id) { cancelled.push(id); }, async close() {},
  };
  const exchange = {
    async request(taskId, request, controls) {
      calls.push({ taskId, request: structuredClone(request), tables: structuredClone(controls.tables) });
      controls.onChange();
      if (request.sql === 'broken') throw new Error('SQL失败');
      return { queryRequestId: `query-${calls.length}`, connectionVersion: 1, columns: ['total'], rows: [[12]], rowCount: 1, truncated: false,
        tables: [{ tableId: controls.tables[0].tableId, structureHash: controls.tables[0].structureHash }] };
    },
    closeTask(id) { closed.push(id); },
  };
  flow = new SnapshotFlow({ bridge, exchange, cwd: process.cwd(), timeoutMs: 2000, ...options });
  return { flow, exchange, bridge, calls, reports, prompts, cancelled, cleaned, closed, sessions,
    run: (value = input(), signal, taskId = 'task1') => flow.run(value, signal, update => reports.push(structuredClone(update)), taskId) };
}
async function plan(call, candidates = [{ question: '床位最大值？', tableIds: ['t1'] }]) {
  await call({ operation: 'read' });
  return (await call({ operation: 'plan', candidates, reason: '使用现有指标。' })).items;
}
async function answer(call, item) {
  const query = await call({ operation: 'query', itemId: item.id, sql: 'SELECT sum(count) FROM main.beds' });
  await call({ operation: 'answer', itemId: item.id, answer: '共有12张床位。', queryIds: [query.queryRequestId] });
}
const finish = call => call({ operation: 'finish' });

test('v2快照逐题查询返回真实证据和部分进度，不回查PG或Web', async () => {
  const fx = fixture(async ({ call }) => { for (const item of await plan(call)) await answer(call, item); await finish(call); });
  const result = await fx.run();
  assert.equal(result.datasetId, 'dataset');
  assert.equal(result.revision, 3);
  assert.deepEqual(result.sources, [{ sourceId: 'source', connectionVersion: 1 }]);
  assert.equal(result.updates[0].id, 'q1');
  assert.equal(result.updates[0].answer, '共有12张床位。');
  assert.equal(result.updates[0].question, '床位总数？');
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].queried, true);
  assert.deepEqual(result.candidates[0].tableIds, ['t1']);
  assert.deepEqual(result.candidates[0].queries, [{ queryRequestId: 'query-2', sql: 'SELECT sum(count) FROM main.beds', connectionVersion: 1,
    rowCount: 1, truncated: false, tables: [{ tableId: 't1', structureHash: 'hash' }] }]);
  assert.deepEqual(fx.calls[1].request, { purpose: 'answer', itemId: result.candidates[0].id, sourceId: 'source', connectionVersion: 1,
    sql: 'SELECT sum(count) FROM main.beds', maxRows: 200, timeoutMs: 45000, tableId: null });
  assert.ok(fx.reports.every(report => report.result?.datasetId === 'dataset'));
  assert.ok(fx.reports.some(report => report.progress.phase === 'waiting_query'));
  assert.deepEqual(fx.reports.at(-1).progress, { phase: 'finished', currentItemId: null, completed: 2, total: 2, success: 2, failed: 0 });
  assert.deepEqual(fx.closed, ['task1']);
  assert.deepEqual(fx.cleaned, ['session-1']);
  assert.equal(fx.flow.getTool().name, 'question_set_snapshot_task');
  assert.ok(fx.flow.getTool().timeoutMs > 120000);
});

test('纯泛化禁用查询与回答，候选保持空答案和规划关联表', async () => {
  const fx = fixture(async ({ call }) => {
    const candidates = await plan(call);
    for (const operation of ['sample', 'query', 'answer', 'fail-item']) await assert.rejects(call({ operation, tableId: 't1', itemId: candidates[0].id }), /纯泛化/);
    await finish(call);
  });
  const result = await fx.run(input({ answerMode: 'none' }));
  assert.equal(fx.calls.length, 0);
  assert.equal(result.candidates[0].answer, '');
  assert.equal(result.candidates[0].queried, false);
  assert.deepEqual(result.candidates[0].queries, []);
  assert.deepEqual(result.candidates[0].tableIds, ['t1']);
  assert.equal(fx.reports.at(-1).progress.success, 1);
  assert.match(fx.prompts[0], /禁止调用sample、query、answer/);
});

test('answer重新查询所有输入题并保持ID，不能plan或提前finish', async () => {
  const value = input({ kind: 'answer', options: {} });
  value.context.questions.push({ ...value.context.questions[0], id: 'q2', question: '床位最小值？' });
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    assert.deepEqual(items.map(item => item.id), ['q1', 'q2']);
    assert.ok(items.every(item => item.answer === ''));
    await assert.rejects(call({ operation: 'plan', candidates: [] }), /不能生成候选/);
    await assert.rejects(finish(call), /尚有问题/);
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  const result = await fx.run(value);
  assert.equal(result.updates.length, 2);
  assert.equal(result.candidates.length, 0);
  assert.equal(fx.calls.length, 2);
});

test('深校验字段、重复ID、源表归属和长度，接受非UUID稳定ID', () => {
  const fx = fixture(async () => {});
  assert.doesNotThrow(() => fx.flow.validate(input()));
  const mutations = [
    v => { v.protocolVersion = 1; }, v => { v.seed = {}; }, v => { v.retryToken = 'fake'; },
    v => { v.context.revision = -1; }, v => { v.context.datasetId = ''; },
    v => { v.context.questions = []; }, v => { v.context.sources = []; },
    v => { v.context.questions.push(structuredClone(v.context.questions[0])); },
    v => { v.context.sources.push(structuredClone(v.context.sources[0])); },
    v => { v.context.sources[0].tables.push(structuredClone(table)); },
    v => { v.context.sources[0].tables[0].fields.push({ name: 'count', type: 'integer', nullable: true }); },
    v => { v.context.sources[0].tables[0].fields[0].nullable = 'false'; },
    v => { v.context.sources[0].tables[0].fields[0].name = ''; },
    v => { v.context.sources[0].tables[0].fields[0].type = 'x'.repeat(257); },
    v => { v.context.questions[0].sourceId = 'missing'; },
    v => { v.context.questions[0].tableIds = ['missing']; },
    v => { v.context.questions[0].tableIds = ['t1', 't1']; },
    v => { v.context.questions[0].answer = 'a'.repeat(10001); },
    v => { v.context.existingQuestions = [1]; },
    v => { v.options.maxCandidates = 21; }, v => { v.options.maxCandidates = 0; },
    v => { v.options.instructions = 'a'.repeat(20001); },
    v => { v.kind = 'answer'; v.answerMode = 'none'; },
    v => { v.context.sources[0].password = 'secret'; },
  ];
  for (const mutate of mutations) { const value = input(); mutate(value); assert.throws(() => fx.flow.validate(value)); }
  const sharedIds = input();
  const longId = `schema.${'table'.repeat(100)}`;
  sharedIds.context.sources[0].tables[0].tableId = longId;
  sharedIds.context.questions[0].tableIds = [longId];
  sharedIds.context.sources.push({ ...structuredClone(sharedIds.context.sources[0]), sourceId: 'other' });
  assert.doesNotThrow(() => fx.flow.validate(sharedIds));
  const huge = input(); huge.context.existingQuestions = Array.from({ length: 600 }, () => 'a'.repeat(2000));
  assert.throws(() => fx.flow.validate(huge), error => error.status === 413);
});

test('跨源顺序会话遵守全局maxCandidates和去重、拒绝跨源表', async () => {
  const value = input({ answerMode: 'none', options: { maxCandidates: 2 } });
  value.context.sources.push({ ...structuredClone(value.context.sources[0]), sourceId: 'other', tables: [{ ...structuredClone(table), tableId: 't2' }] });
  value.context.questions.push({ ...value.context.questions[0], id: 'q2', sourceId: 'other', tableIds: ['t2'] });
  const fx = fixture(async ({ call, sessionId }) => {
    const read = await call({ operation: 'read' });
    if (sessionId === 'session-1') {
      assert.equal(read.remainingCandidates, 2);
      await call({ operation: 'plan', candidates: [{ question: '指标一', tableIds: ['t1'] }] });
    } else {
      assert.equal(read.remainingCandidates, 1);
      await assert.rejects(call({ operation: 'plan', candidates: [{ question: '指标二' }, { question: '指标三' }] }), /最多2/);
      await assert.rejects(call({ operation: 'plan', candidates: [{ question: '  指标一  ' }] }), /重复/);
      await assert.rejects(call({ operation: 'plan', candidates: [{ question: '指标二', tableIds: ['t1'] }] }), /不属于/);
      await call({ operation: 'plan', candidates: [{ question: '指标二', tableIds: ['t2'] }] });
    }
    await finish(call);
  });
  const result = await fx.run(value);
  assert.equal(result.candidates.length, 2);
  assert.equal(fx.sessions.length, 2);
  assert.deepEqual(result.candidates.map(item => item.sourceId), ['source', 'other']);
});

test('全局硬上限20与默认10，拒绝重复plan及无理由空计划', async () => {
  for (const limit of [10, 20]) {
    const fx = fixture(async ({ call }) => {
      await call({ operation: 'read' });
      await assert.rejects(call({ operation: 'plan', candidates: Array.from({ length: limit + 1 }, (_, n) => ({ question: `指标${n}` })) }), new RegExp(`最多${limit}`));
      await assert.rejects(call({ operation: 'plan', candidates: [] }), /说明原因/);
      await call({ operation: 'plan', candidates: [], reason: '无更多问题。' });
      await assert.rejects(call({ operation: 'plan', candidates: [] }), /不可重复/);
      await finish(call);
    });
    await fx.run(input({ answerMode: 'none', options: limit === 10 ? {} : { maxCandidates: limit } }));
  }
});

test('必须读完全部目录页，拒绝外部会话访问', async () => {
  const value = input({ answerMode: 'none' });
  value.context.sources[0].tables = Array.from({ length: 21 }, (_, n) => ({ ...structuredClone(table), tableId: `t${n}` }));
  const fx = fixture(async ({ call }) => {
    const page = await call({ operation: 'read' });
    assert.equal(page.tables.length, 20);
    assert.equal(page.nextCursor, 1);
    await assert.rejects(call({ operation: 'plan', candidates: [] }), /读完全部/);
    await assert.rejects(call({ operation: 'read', cursor: 2 }), /游标无效/);
    await call({ operation: 'read', cursor: 1 });
    await call({ operation: 'plan', candidates: [], reason: '无更多问题' });
    await finish(call);
  });
  await assert.rejects(fx.flow.task({ operation: 'read' }, { agent: { session: { id: 'fake' } } }), /正在运行/);
  await fx.run(value);
});

test('样本使用受限表SQL和10行限制，不可充当回答证据', async () => {
  const fx = fixture(async ({ call }) => {
    const items = await plan(call), item = items[0];
    const sample = await call({ operation: 'sample', tableId: 't1' });
    await assert.rejects(call({ operation: 'answer', itemId: item.id, answer: '12', queryIds: [sample.queryRequestId] }), /不属于/);
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  await fx.run();
  assert.deepEqual(fx.calls[0].request, { purpose: 'sample', itemId: null, sourceId: 'source', connectionVersion: 1,
    sql: 'SELECT * FROM "main"."beds" LIMIT 10', maxRows: 10, timeoutMs: 45000, tableId: 't1' });
});

test('失败SQL、伪造ID、跨题查询不能作为成功证据，fail-item保留结构化错误', async () => {
  const fx = fixture(async ({ call }) => {
    const items = await plan(call, [{ question: '指标一' }, { question: '指标二' }]);
    await assert.rejects(call({ operation: 'query', itemId: items[0].id, sql: 'broken' }), /SQL失败/);
    await assert.rejects(call({ operation: 'answer', itemId: items[0].id, answer: '12', queryIds: ['fake'] }), /不属于/);
    const query = await call({ operation: 'query', itemId: items[0].id, sql: 'SELECT sum(count) FROM beds' });
    await assert.rejects(call({ operation: 'answer', itemId: items[1].id, answer: '12', queryIds: [query.queryRequestId] }), /不属于/);
    await call({ operation: 'answer', itemId: items[0].id, answer: '12', queryIds: [query.queryRequestId] });
    await call({ operation: 'fail-item', itemId: items[1].id, error: '缺少业务口径' });
    await answer(call, items[2]);
    await finish(call);
  });
  const result = await fx.run();
  assert.equal(result.updates[0].queried, true);
  assert.deepEqual(result.candidates[0].error, { code: 'ITEM_FAILED', message: '缺少业务口径' });
  assert.equal(result.candidates[0].queried, false);
  assert.equal(result.candidates[1].queried, true);
  assert.throws(() => fx.flow.retry('task1'), /没有可重试/);
});

test('防御验证查询实际版本、表归属、结构hash与sample目标', async () => {
  const alterations = [
    result => { result.connectionVersion++; }, result => { result.tables = []; },
    result => { result.tables[0].tableId = 'other'; }, result => { result.tables[0].structureHash = 'changed'; },
  ];
  for (const alter of alterations) {
    const fx = fixture(async ({ call }) => {
      const items = await plan(call), item = items[0];
      await assert.rejects(call({ operation: 'query', itemId: item.id, sql: 'SELECT 1' }), /不一致/);
      await call({ operation: 'fail-item', itemId: item.id, error: '快照已失效' });
      await call({ operation: 'fail-item', itemId: items[1].id, error: '快照已失效' });
      await finish(call);
    });
    const request = fx.exchange.request;
    fx.exchange.request = async (...args) => { const result = await request(...args); alter(result); return result; };
    await fx.run();
  }
});

test('异常中断保留成功项和候选，重试仅运行未完成项且不能改快照', async () => {
  let attempt = 0, firstIds;
  const fx = fixture(async ({ call }) => {
    if (attempt++ === 0) {
      const items = await plan(call, [{ question: '指标一' }, { question: '指标二' }]);
      firstIds = items.map(item => item.id);
      await answer(call, items[0]);
      throw new Error('DSH异常中断');
    }
    const { items } = await call({ operation: 'read' });
    assert.deepEqual(items.map(item => item.id), firstIds.slice(1));
    await assert.rejects(call({ operation: 'plan', candidates: [] }), /不可重复/);
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  const initial = input();
  await assert.rejects(fx.run(initial), /DSH异常中断/);
  assert.equal(fx.reports.at(-1).result.updates[0].queried, true);
  const retry = fx.flow.retry('task1', initial);
  retry.clientRequestId = 'new-retry-request';
  const changed = structuredClone(retry); changed.context.revision++;
  assert.throws(() => fx.flow.validate(changed), /快照已变化/);
  const result = await fx.run(retry, undefined, 'task2');
  assert.deepEqual([result.updates[0].id, ...result.candidates.map(item => item.id)], firstIds);
  assert.equal(result.updates[0].queries[0].queryRequestId, 'query-1');
  assert.equal(result.candidates[0].queries[0].queryRequestId, 'query-2');
  assert.equal(result.candidates[1].queries[0].queryRequestId, 'query-3');
  assert.match(fx.prompts[1], /候选计划已保留/);
  assert.deepEqual(fx.cancelled, ['session-1']);
  assert.deepEqual(fx.closed, ['task1', 'task2']);
  assert.throws(() => fx.flow.validate(retry), /已失效/);
  fx.flow.forget('task1');
  assert.throws(() => fx.flow.retry('task1'), /没有可重试/);
});

test('取消在途SQL撤销会话权限并清理等待，重试恢复待处理项', async () => {
  const controller = new AbortController();
  let queryStarted;
  const started = new Promise(resolve => { queryStarted = resolve; });
  const fx = fixture(async ({ call }) => {
    const read = await call({ operation: 'read' });
    for (const item of read.items) await answer(call, item);
    await finish(call);
  });
  const request = fx.exchange.request;
  fx.exchange.request = (_task, _query, { signal }) => new Promise((_resolve, reject) => {
    queryStarted();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const value = input({ kind: 'answer', options: {} });
  const running = fx.run(value, controller.signal);
  await started;
  controller.abort(new Error('用户取消'));
  await assert.rejects(running, /用户取消/);
  assert.equal(fx.flow.sessions.size, 0);
  assert.deepEqual(fx.cancelled, ['session-1']);
  fx.exchange.request = request;
  const result = await fx.run(fx.flow.retry('task1', value), undefined, 'task2');
  assert.equal(result.updates[0].queried, true);
});

test('纯泛化计划后中断重试不重新计划或改变候选ID', async () => {
  let attempts = 0;
  const fx = fixture(async ({ call }) => {
    assert.equal(attempts++, 0);
    await plan(call);
    throw new Error('中断');
  });
  const value = input({ answerMode: 'none' });
  await assert.rejects(fx.run(value), /中断/);
  const first = fx.reports.at(-1).result.candidates;
  const result = await fx.run(fx.flow.retry('task1'), undefined, 'task2');
  assert.deepEqual(result.candidates, first);
  assert.equal(fx.sessions.length, 1);
});

test('真实QueryExchange支持Web领取回传、凭证输出和终态幂等', async () => {
  const exchange = new QueryExchange();
  const fx = fixture(async ({ call }) => {
    for (const item of await plan(call)) await answer(call, item);
    await finish(call);
  }, { exchange });
  let accepted;
  const run = fx.flow.run(input(), undefined, report => {
    fx.reports.push(report);
    const [query] = exchange.pending('real-task');
    if (!query || accepted?.queryRequestId === query.queryRequestId) return;
    accepted = { queryRequestId: query.queryRequestId, status: 'succeeded', connectionVersion: query.connectionVersion,
      result: { columns: ['total'], rows: [[12]], rowCount: 1, truncated: false, tables: [{ tableId: 't1', structureHash: 'hash' }] } };
    exchange.accept('real-task', accepted);
  }, 'real-task');
  const result = await run;
  assert.equal(result.candidates[0].queries[0].queryRequestId, accepted.queryRequestId);
  assert.deepEqual(exchange.pending('real-task'), []);
  assert.deepEqual(exchange.accept('real-task', accepted), { accepted: true, queryRequestId: accepted.queryRequestId });
  assert.throws(() => exchange.accept('real-task', { ...accepted, connectionVersion: 2 }), error => error.status === 409);
  exchange.close();
});

test('会话自然结束且仍有待处理题时失败，保存seed供原快照重试', async () => {
  let attempt = 0, ending;
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    if (attempt++ === 0) { ending(); return; }
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  const observe = fx.bridge.observe;
  fx.bridge.observe = async options => { ending = options.onEnd; return observe(options); };
  const value = input({ kind: 'answer', options: {} });
  await assert.rejects(fx.run(value), /未完成任务/);
  assert.equal(fx.reports.at(-1).result.updates[0].queried, false);
  const result = await fx.run(fx.flow.retry('task1', value), undefined, 'task2');
  assert.equal(result.updates[0].queried, true);
});

test('取消发生在create返回前时取消迟到的会话且不发送任务', async () => {
  const controller = new AbortController();
  let created, release;
  const creating = new Promise(resolve => { created = resolve; });
  const fx = fixture(async () => { throw new Error('取消后不应发送任务'); });
  fx.bridge.create = () => { created(); return new Promise(resolve => { release = resolve; }); };
  const running = fx.run(input(), controller.signal);
  await creating;
  controller.abort(new Error('取消创建'));
  release({ sessionId: 'late-session' });
  await assert.rejects(running, /取消创建/);
  assert.deepEqual(fx.cancelled, ['late-session']);
  assert.equal(fx.flow.sessions.size, 0);
  assert.equal(fx.prompts.length, 0);
  assert.doesNotThrow(() => fx.flow.validate(fx.flow.retry('task1')));
});

test('任务超时与close中止运行，不再允许新任务', async () => {
  const fx = fixture(async () => {}, { timeoutMs: 20 });
  const keepAlive = setInterval(() => {}, 1000);
  try { await assert.rejects(fx.run(), error => error.name === 'TimeoutError'); }
  finally { clearInterval(keepAlive); }
  assert.deepEqual(fx.closed, ['task1']);
  const other = fixture(async () => {});
  let created;
  const ready = new Promise(resolve => { created = resolve; });
  other.bridge.observe = async () => { created(); return async () => {}; };
  const running = other.run();
  await ready;
  await other.flow.close();
  await assert.rejects(running);
  assert.equal(other.flow.sessions.size, 0);
  await assert.rejects(other.run(), /已关闭/);
});

test('补答失败重试保留旧关联并追加去重，查询依据只含实际表', async () => {
  const value = input({ kind: 'answer', options: {} });
  value.context.sources[0].tables.push({ ...structuredClone(table), tableId: 't2', name: 'old_table' });
  value.context.questions[0].tableIds = ['t2', 't1'];
  let attempts = 0;
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    assert.deepEqual(items[0].tableIds, ['t2', 't1']);
    if (++attempts === 1) throw new Error('中断');
    await answer(call, items[0]);
    await finish(call);
  });
  await assert.rejects(fx.run(value), /中断/);
  const result = await fx.run(fx.flow.retry('task1', value), undefined, 'task2');
  assert.deepEqual(result.updates[0].tableIds, ['t2', 't1']);
  assert.deepEqual(result.updates[0].queries[0].tables, [{ tableId: 't1', structureHash: 'hash' }]);
});

test('候选规划关联与成功查询涉及表合并，新增表追加在后', async () => {
  const value = input();
  value.context.sources[0].tables.push({ ...structuredClone(table), tableId: 't2', name: 'planned_table' });
  const fx = fixture(async ({ call }) => {
    const items = await plan(call, [{ question: '候选新问题？', tableIds: ['t2'] }]);
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  const result = await fx.run(value);
  assert.deepEqual(result.candidates[0].tableIds, ['t2', 't1']);
  assert.deepEqual(result.candidates[0].queries[0].tables, [{ tableId: 't1', structureHash: 'hash' }]);
});

test('泛化查询原题不占候选额度，空答案和旧答案原题均保留ID并重新查询', async () => {
  const value = input({ options: { maxCandidates: 2 } });
  value.context.questions.push({ ...value.context.questions[0], id: 'q2', question: '床位最小值？', answer: '' });
  value.context.sources[0].tables.push({ ...structuredClone(table), tableId: 't2', name: 'original_table' });
  value.context.questions[0].tableIds = ['t2'];
  const fx = fixture(async ({ call }) => {
    const items = await plan(call, [{ question: '新问题一' }, { question: '新问题二' }]);
    assert.equal(items.length, 4);
    assert.deepEqual(items.slice(0, 2).map(item => item.id), ['q1', 'q2']);
    assert.ok(items.every(item => item.answer === '' && item.state === 'pending'));
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  const result = await fx.run(value);
  assert.deepEqual(result.updates.map(item => [item.id, item.question]), value.context.questions.map(item => [item.id, item.question]));
  assert.deepEqual(result.updates[0].tableIds, ['t2', 't1']);
  assert.equal(result.candidates.length, 2);
  assert.equal(fx.calls.length, 4);
  assert.equal(fx.reports.at(-1).progress.total, 4);
});

test('泛化零候选仍查询原题；候选回答完成但原题未处理时禁止finish', async () => {
  const empty = fixture(async ({ call }) => {
    const items = await plan(call, []);
    assert.deepEqual(items.map(item => item.id), ['q1']);
    await assert.rejects(finish(call), /尚有问题/);
    await answer(call, items[0]);
    await finish(call);
  });
  assert.equal((await empty.run()).updates[0].queried, true);
  assert.equal(empty.calls.length, 1);
  const candidateOnly = fixture(async ({ call }) => {
    const items = await plan(call);
    await answer(call, items[1]);
    await assert.rejects(finish(call), /尚有问题/);
    await answer(call, items[0]);
    await finish(call);
  });
  const result = await candidateOnly.run();
  assert.equal(result.updates[0].state, 'completed');
  assert.equal(result.candidates[0].state, 'completed');
});

test('跨源原题新题混合失败重试保留成功项，未计划源仍正常plan', async () => {
  const value = input({ options: { maxCandidates: 2 } });
  value.context.sources.push({ ...structuredClone(value.context.sources[0]), sourceId: 'other' });
  value.context.questions.push({ ...value.context.questions[0], id: 'q2', question: '另一源床位？', sourceId: 'other' });
  let attempts = 0;
  const fx = fixture(async ({ call }) => {
    if (attempts++ === 0) {
      const items = await plan(call, [{ question: '源一新问题' }]);
      await answer(call, items[0]);
      await call({ operation: 'fail-item', itemId: items[1].id, error: '待重试' });
      throw new Error('中断');
    }
    const read = await call({ operation: 'read' });
    const items = read.source.sourceId === 'source' ? read.items :
      (await call({ operation: 'plan', candidates: [{ question: '源二新问题' }] })).items;
    if (read.source.sourceId === 'source') {
      assert.equal(items.length, 1);
      assert.notEqual(items[0].id, 'q1');
      assert.equal(items[0].error, null);
      await assert.rejects(call({ operation: 'query', itemId: 'q2', sql: 'SELECT 1' }), /不属于/);
    } else assert.equal(items[0].id, 'q2');
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  await assert.rejects(fx.run(value), /中断/);
  const originalProof = fx.reports.at(-1).result.updates[0].queries;
  const result = await fx.run(fx.flow.retry('task1', value), undefined, 'task2');
  assert.deepEqual(result.updates[0].queries, originalProof);
  assert.equal(fx.calls.filter(call => call.request.itemId === 'q1').length, 1);
  assert.equal(result.candidates.length, 2);
  assert.ok([...result.updates, ...result.candidates].every(item => item.state === 'completed'));
  assert.equal(fx.reports.at(-1).progress.completed, 4);
});
