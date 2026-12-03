import test from 'node:test';
import assert from 'node:assert/strict';
import { QuestionFlow } from '../flow.js';

const table = { tableId: 't1', name: 'beds', schema: 'main', fields: [{ name: 'count', type: 'INTEGER', nullable: false }], structureHash: 'hash' };
const rows = [
  { id: 'q1', question: '床位总数是多少？', answer: '', origin: 'ai', selected: false, sourceId: 'source', tableIds: [], queried: false },
  { id: 'q2', question: '床位平均数是多少？', answer: '已有答案', origin: 'user', selected: false, sourceId: 'source', tableIds: ['t1'], queried: true },
];
function fixture(script, questions = rows) {
  let flow, state = { revision: 3, questions: structuredClone(questions) };
  const saves = [], calls = [], reports = [], prompts = [], cleanups = [], cancelled = [], sessions = [];
  const observers = new Map();
  const bridge = {
    async create({ cwd }) { assert.equal(cwd, process.cwd()); const sessionId = `session-${sessions.length + 1}`; sessions.push(sessionId); return { sessionId }; },
    async observe({ sessionId, onEnd }) { observers.set(sessionId, onEnd); return async () => { cleanups.push(sessionId); }; },
    async send({ sessionId, text }) {
      prompts.push(text);
      try { await script({ sessionId, call: value => flow.task(value, { agent: { session: { id: sessionId } } }) }); }
      catch (error) { observers.get(sessionId)(error); }
      return { accepted: true };
    },
    async cancel(id) { cancelled.push(id); }, async close() {},
  };
  const store = {
    async load() { return structuredClone(state); },
    async save(input, { approvedQuestions }) {
      if (input.revision !== state.revision) throw Object.assign(new Error('题库已更新'), { status: 409 });
      for (const item of input.questions) if (item.origin === 'ai' && !state.questions.some(old => old.id === item.id)) {
        assert.ok(approvedQuestions.some(approved => JSON.stringify(approved) === JSON.stringify(item)), '新AI条目必须与服务端批准字段完全一致');
      }
      saves.push(structuredClone({ input, approvedQuestions }));
      state = { revision: state.revision + 1, questions: structuredClone(input.questions) };
      return structuredClone(state);
    },
  };
  const query = {
    async schema(sourceId) { return { sourceId, name: sourceId, engine: 'sqlite', connectionVersion: 1, tables: [structuredClone(table)] }; },
    async query(sourceId, sql, _signal, options) {
      calls.push({ sourceId, sql, options });
      if (sql === 'broken') throw new Error('SQL失败');
      return { columns: ['total'], rows: [[12]], rowCount: 1, truncated: false, connectionVersion: 1, tables: [structuredClone(table)] };
    },
  };
  flow = new QuestionFlow({ store, query, bridge, cwd: process.cwd(), timeoutMs: 2000 });
  const run = (input = { revision: 3, questionIds: questions.map(item => item.id) }, signal = new AbortController().signal, taskId = 'task1') => flow.run(input, signal, update => reports.push(structuredClone(update)), taskId);
  return { flow, run, saves, calls, reports, prompts, store, query, cleanups, cancelled, sessions, changeRevision: () => { state.revision++; } };
}
async function plan(call, candidates = [{ question: '床位最大值是多少？' }]) {
  await call({ operation: 'read' });
  return (await call({ operation: 'plan', candidates, reason: '按可用指标生成。' })).items;
}
async function answer(call, item) {
  const result = await call({ operation: 'query', itemId: item.id, sql: 'SELECT sum(count) FROM beds' });
  await call({ operation: 'answer', itemId: item.id, answer: '床位合计12张。', queryIds: [result.queryId] });
}
const finish = call => call({ operation: 'finish' });

test('泛化保留已有答案，产出公共字段、真实查询证明；apply不写库且save显式提交', async () => {
  const fx = fixture(async ({ call }) => { for (const item of await plan(call)) await answer(call, item); await finish(call); });
  const result = await fx.run();
  assert.equal(result.revision, 3);
  assert.equal(result.updates.length, 1);
  assert.equal(result.updates[0].origin, 'ai');
  assert.equal(result.candidates[0].origin, 'ai');
  assert.equal(result.candidates[0].queried, true);
  assert.deepEqual(result.candidates[0].tableIds, ['t1']);
  assert.equal(result.candidates[0].queries[0].tables[0].structureHash, 'hash');
  assert.deepEqual(fx.calls[0].options, { connectionVersion: 1 });
  assert.equal(fx.saves.length, 0);
  const draft = await fx.flow.apply({ taskId: 'task1', candidateIds: [result.candidates[0].id], updateIds: ['q1'] });
  assert.equal(fx.saves.length, 0);
  assert.equal(draft.questions.find(item => item.id === 'q2').answer, '已有答案');
  assert.deepEqual(Object.keys(draft.questions[2]), ['id', 'question', 'answer', 'origin', 'selected', 'sourceId', 'tableIds', 'queried']);
  const saved = await fx.flow.save(draft);
  assert.equal(saved.revision, 4);
  assert.equal(fx.saves.length, 1);
  await assert.rejects(fx.flow.save(draft), /凭证已失效/);
});

test('answer强制重查全部所选题，保留origin，且不允许泛化', async () => {
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    assert.deepEqual(items.map(item => item.id), ['q1', 'q2']);
    assert.ok(items.every(item => !item.answer));
    await assert.rejects(call({ operation: 'plan', candidates: [] }), /不能生成候选/);
    for (const item of items) await answer(call, item);
    await finish(call);
  });
  const result = await fx.run({ kind: 'answer', revision: 3, questionIds: ['q1', 'q2'] });
  assert.equal(result.candidates.length, 0);
  assert.deepEqual(result.updates.map(item => item.origin), ['ai', 'user']);
  assert.equal(fx.calls.length, 2);
  assert.match(fx.prompts[0], /不调用 plan/);
  assert.doesNotMatch(fx.prompts[0], /15～20|已存在的答案不改写/);
});

test('跨源顺序使用独立会话并累计进度，其他源条目不能在当前会话查询', async () => {
  const questions = [rows[0], { ...rows[1], sourceId: 'other' }];
  const fx = fixture(async ({ call, sessionId }) => {
    const read = await call({ operation: 'read' });
    assert.equal(read.source.id, sessionId === 'session-1' ? 'source' : 'other');
    assert.equal(read.tables[0].sample, undefined);
    await assert.rejects(call({ operation: 'query', itemId: sessionId === 'session-1' ? 'q2' : 'q1', sql: 'SELECT 1' }), /不属于/);
    for (const item of read.items) await answer(call, item);
    await finish(call);
  }, questions);
  const result = await fx.run({ kind: 'answer', revision: 3, questionIds: ['q1', 'q2'] });
  assert.deepEqual(fx.calls.map(call => call.sourceId), ['source', 'other']);
  assert.equal(result.sources.length, 2);
  assert.deepEqual(fx.reports.at(-1).sessions, ['session-1', 'session-2']);
  assert.deepEqual(fx.reports.at(-1).progress, { phase: 'done', completed: 2, total: 2, success: 2, failed: 0 });
  const completed = fx.reports.map(report => report.progress.completed);
  assert.ok(completed.every((value, index) => !index || value >= completed[index - 1]));
  assert.deepEqual(fx.cleanups, ['session-1', 'session-2']);
});

test('全局20候选上限与跨源重复拦截，拒绝后可提交剩余额度', async () => {
  const fx = fixture(async ({ call, sessionId }) => {
    const read = await call({ operation: 'read' });
    if (sessionId === 'session-1') {
      assert.equal(read.remainingCandidates, 20);
      await call({ operation: 'plan', candidates: Array.from({ length: 19 }, (_, i) => ({ question: `指标问题${i}` })) });
    } else {
      assert.equal(read.remainingCandidates, 1);
      await assert.rejects(call({ operation: 'plan', candidates: [{ question: '问题20' }, { question: '问题21' }] }), /最多20/);
      await assert.rejects(call({ operation: 'plan', candidates: [{ question: '  指标问题0  ' }] }), /重复/);
      await call({ operation: 'plan', candidates: [{ question: '最后一个问题' }] });
    }
    const all = await call({ operation: 'read' });
    for (const item of all.items) await answer(call, item);
    await finish(call);
  }, [rows[0], { ...rows[1], sourceId: 'other' }]);
  const result = await fx.run();
  assert.equal(result.candidates.length, 20);
  assert.equal(result.updates.length, 1);
});

test('必须读完目录页才能plan或query，只返回实际目录字段', async () => {
  const fx = fixture(async ({ call }) => {
    const page = await call({ operation: 'read' });
    assert.equal(page.tables.length, 20);
    assert.equal(page.nextCursor, 1);
    await assert.rejects(call({ operation: 'plan', candidates: [] }), /读完全部/);
    await assert.rejects(call({ operation: 'query', itemId: 'q1', sql: 'SELECT 1' }), /读完全部/);
    await call({ operation: 'read', cursor: 1 });
    const { items } = await call({ operation: 'plan', candidates: [], reason: '不生成' });
    for (const item of items) await call({ operation: 'fail-item', itemId: item.id, error: '缺少业务口径' });
    await finish(call);
  });
  fx.query.schema = async sourceId => ({ sourceId, connectionVersion: 1, tables: Array.from({ length: 21 }, (_, i) => ({ ...table, tableId: `t${i}` })) });
  await fx.run();
});

test('拒绝无效会话、伪造查询ID、跨题证据及失败查询证据', async () => {
  const fx = fixture(async ({ call }) => {
    const items = await plan(call);
    await assert.rejects(fx.flow.task({ operation: 'read' }, { agent: { session: { id: 'fake' } } }), /正在运行/);
    await assert.rejects(call({ operation: 'answer', itemId: items[0].id, answer: '12', queryIds: [] }), /成功查询/);
    await assert.rejects(call({ operation: 'answer', itemId: items[0].id, answer: '12', queryIds: ['fake'] }), /不属于/);
    await assert.rejects(call({ operation: 'query', itemId: items[0].id, sql: 'broken' }), /SQL失败/);
    const query = await call({ operation: 'query', itemId: items[0].id, sql: 'SELECT 1' });
    await assert.rejects(call({ operation: 'answer', itemId: items[1].id, answer: '12', queryIds: [query.queryId] }), /不属于/);
    for (const item of items) await call({ operation: 'fail-item', itemId: item.id, error: '口径未定' });
    await finish(call);
  });
  await fx.run();
  await assert.rejects(fx.flow.apply({ taskId: 'task1', updateIds: ['q1'] }), /成功查询/);
  await assert.rejects(fx.flow.task({ operation: 'read' }, { agent: { session: { id: 'session-1' } } }), /正在运行/);
});

test('跨源重试只创建失败源会话，成功项和原prompt保留，不再次plan', async () => {
  let attempt = 0;
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    if (attempt++ === 1) await call({ operation: 'fail-item', itemId: items[0].id, error: '临时失败' });
    else { for (const item of items) await answer(call, item); }
    await finish(call);
  }, [rows[0], { ...rows[1], sourceId: 'other' }]);
  const first = await fx.run({ kind: 'answer', revision: 3, questionIds: ['q1', 'q2'], prompt: '仅使用已核实数据' });
  const retry = fx.flow.retry('task1');
  assert.equal(retry.prompt, '仅使用已核实数据');
  const second = await fx.run(retry, undefined, 'task2');
  assert.deepEqual(fx.calls.map(call => call.sourceId), ['source', 'other']);
  assert.equal(fx.sessions.length, 3);
  assert.deepEqual(second.updates[0], first.updates[0]);
  assert.equal(second.updates[1].error, null);
  assert.ok(fx.prompts.every(prompt => prompt.includes(retry.prompt)));
  await assert.rejects(fx.flow.apply({ taskId: 'task1', updateIds: ['q1'] }), /失效/);
});

test('泛化重试保留成功候选，不重复泛化且不接受伪造重试种子', async () => {
  let attempt = 0;
  const fx = fixture(async ({ call }) => {
    if (attempt++ === 0) {
      const items = await plan(call);
      await call({ operation: 'fail-item', itemId: 'q1', error: '临时失败' });
      await answer(call, items[1]);
    } else {
      const { items } = await call({ operation: 'read' });
      assert.deepEqual(items.map(item => item.id), ['q1']);
      await assert.rejects(call({ operation: 'plan', candidates: [] }), /不可重复/);
      await answer(call, items[0]);
    }
    await finish(call);
  });
  const first = await fx.run();
  await assert.rejects(fx.run({ revision: 3, questionIds: ['q1'], seed: first }), /客户端/);
  await assert.rejects(fx.run({ revision: 3, questionIds: ['q1'], retryToken: 'fake' }), /失效/);
  const retry = fx.flow.retry('task1');
  fx.flow.retire('task1');
  const second = await fx.run(retry, undefined, 'task2');
  assert.deepEqual(second.candidates, first.candidates);
});

test('提交前校验凭证、完整字段、题库revision、连接版本及表结构', async () => {
  const fx = fixture(async ({ call }) => { for (const item of await plan(call)) await answer(call, item); await finish(call); });
  const result = await fx.run();
  const draft = await fx.flow.apply({ taskId: 'task1', candidateIds: [result.candidates[0].id] });
  const forged = structuredClone(draft);
  forged.questions.at(-1).answer = '伪造答案';
  await assert.rejects(fx.flow.save(forged), /凭证不一致/);
  forged.questions[forged.questions.length - 1] = structuredClone(draft.questions.at(-1));
  forged.questions.at(-1).origin = 'user';
  await assert.rejects(fx.flow.save(forged), /凭证不一致/);
  const schema = fx.query.schema;
  fx.query.schema = async id => ({ ...await schema(id), connectionVersion: 2 });
  await assert.rejects(fx.flow.save(draft), /连接已变化/);
  fx.query.schema = async id => ({ ...await schema(id), tables: [{ ...table, structureHash: 'new' }] });
  await assert.rejects(fx.flow.save(draft), /结构已变化/);
  fx.query.schema = schema;
  fx.changeRevision();
  await assert.rejects(fx.flow.save(draft), /题库已更新/);
  assert.equal(fx.saves.length, 0);
});

test('创建会话前拒绝过期revision；取消清理会话且不产生可应用草稿', async () => {
  const fx = fixture(async () => {});
  await assert.rejects(fx.run({ revision: 2, questionIds: ['q1'] }), /题库已更新/);
  assert.equal(fx.sessions.length, 0);
  const controller = new AbortController();
  const running = fx.run(undefined, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(running, /取消/);
  assert.deepEqual(fx.cancelled, ['session-1']);
  assert.deepEqual(fx.cleanups, ['session-1']);
  assert.equal(fx.flow.drafts.size, 0);
});

test('任务超时清理当前会话，不产出可应用草稿', async () => {
  const fx = fixture(async () => {});
  fx.flow.timeoutMs = 15;
  const timer = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(fx.run(), /超时/);
    assert.deepEqual(fx.cancelled, ['session-1']);
    assert.deepEqual(fx.cleanups, ['session-1']);
    assert.equal(fx.flow.sessions.size, 0);
    assert.equal(fx.flow.drafts.size, 0);
  } finally { clearTimeout(timer); }
});

test('查询连接版本或结构不符不能成为答案凭证；成功空结果可以回答', async () => {
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    await assert.rejects(call({ operation: 'query', itemId: 'q1', sql: 'version' }), /连接已变化/);
    await assert.rejects(call({ operation: 'query', itemId: 'q1', sql: 'structure' }), /结构与目录/);
    const query = await call({ operation: 'query', itemId: 'q1', sql: 'empty' });
    await call({ operation: 'answer', itemId: 'q1', answer: '未查到符合条件的数据。', queryIds: [query.queryId] });
    assert.equal(items.length, 1);
    await finish(call);
  });
  fx.query.query = async (_id, sql) => ({ columns: [], rows: [], rowCount: 0, truncated: false, connectionVersion: sql === 'version' ? 2 : 1, tables: [{ ...table, structureHash: sql === 'structure' ? 'new' : 'hash' }] });
  const result = await fx.run({ kind: 'answer', revision: 3, questionIds: ['q1'] });
  assert.equal(result.updates[0].answer, '未查到符合条件的数据。');
  assert.equal(result.updates[0].queries.length, 1);
});

test('整项失败保留成功候选与规划结果，重试只查询未完成项', async () => {
  let attempt = 0;
  const fx = fixture(async ({ call }) => {
    if (attempt++ === 0) {
      const items = await plan(call);
      await answer(call, items[1]);
      throw new Error('会话中断');
    }
    const { items } = await call({ operation: 'read' });
    assert.deepEqual(items.map(item => item.id), ['q1']);
    await assert.rejects(call({ operation: 'plan', candidates: [] }), /不可重复/);
    await answer(call, items[0]);
    await finish(call);
  });
  await assert.rejects(fx.run(), /会话中断/);
  assert.equal(fx.flow.drafts.size, 0);
  await assert.rejects(fx.flow.apply({ taskId: 'task1', candidateIds: [] }), /失效/);
  const successful = structuredClone(fx.flow.failures.get('task1').result.candidates[0]);
  const result = await fx.run(fx.flow.retry('task1'), undefined, 'task2');
  assert.deepEqual(result.candidates[0], successful);
  assert.equal(fx.calls.length, 2);
  assert.equal(fx.flow.failures.has('task1'), false);
});

test('跨源失败时尚未规划的数据源在重试中正常plan，保留其他源成功项', async () => {
  const fx = fixture(async ({ call, sessionId }) => {
    const read = await call({ operation: 'read' });
    if (sessionId === 'session-2') throw new Error('规划前中断');
    assert.equal(read.source.id, sessionId === 'session-1' ? 'source' : 'other');
    const { items } = await call({ operation: 'plan', candidates: [{ question: `候选-${read.source.id}` }] });
    for (const item of items) await answer(call, item);
    await finish(call);
  }, [rows[0], { ...rows[1], sourceId: 'other' }]);
  await assert.rejects(fx.run(), /规划前中断/);
  const result = await fx.run(fx.flow.retry('task1'), undefined, 'task2');
  assert.equal(result.candidates.length, 2);
  assert.equal(result.updates.length, 1);
  assert.deepEqual(fx.calls.map(item => item.sourceId), ['source', 'source', 'other']);
  assert.match(fx.prompts[2], /read → sample（相关表）→ plan/);
});

test('初始化失败没有草稿时使用原输入重跑，保留提示词', async () => {
  const fx = fixture(async ({ call }) => { for (const item of await plan(call)) await answer(call, item); await finish(call); });
  const load = fx.store.load;
  fx.store.load = async () => { throw new Error('数据库暂不可用'); };
  await assert.rejects(fx.run({ revision: 3, questionIds: ['q1'], prompt: '原任务要求' }), /数据库暂不可用/);
  fx.store.load = load;
  const retry = fx.flow.retry('task1');
  assert.equal(retry.prompt, '原任务要求');
  const result = await fx.run(retry, undefined, 'task2');
  assert.equal(result.updates[0].queried, true);
  assert.match(fx.prompts[0], /原任务要求/);
});

test('取消任务可重试，重试再次失败保留旧ready草稿及成功凭证', async () => {
  let attempt = 0;
  const fx = fixture(async ({ call }) => {
    if (attempt++ === 0) {
      const items = await plan(call);
      await answer(call, items[1]);
      await call({ operation: 'fail-item', itemId: 'q1', error: '失败项' });
      await finish(call);
    } else if (attempt === 2) throw new Error('重试会话失败');
    else { const { items } = await call({ operation: 'read' }); for (const item of items) await answer(call, item); await finish(call); }
  });
  const first = await fx.run();
  await assert.rejects(fx.run(fx.flow.retry('task1'), undefined, 'task2'), /重试会话失败/);
  assert.equal(fx.flow.drafts.get('task1').state, 'ready');
  const old = await fx.flow.apply({ taskId: 'task1', candidateIds: [first.candidates[0].id] });
  assert.ok(old.proofId);
  const result = await fx.run(fx.flow.retry('task2'), undefined, 'task3');
  assert.deepEqual(result.candidates, first.candidates);
  assert.equal(result.updates[0].queried, true);
  assert.equal(fx.flow.drafts.get('task1').state, 'superseded');
  await assert.rejects(fx.flow.save(old), /凭证已失效/);

  const cancelled = fixture(async ({ call }) => { const { items } = await call({ operation: 'read' }); for (const item of items) await answer(call, item); await finish(call); });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(cancelled.run({ kind: 'answer', revision: 3, questionIds: ['q1'] }, controller.signal));
  const retried = await cancelled.run(cancelled.flow.retry('task1'), undefined, 'task2');
  assert.equal(retried.updates[0].queried, true);
});

test('查询部分完成后取消，重试保留成功项且只重查剩余问题', async () => {
  let attempt = 0;
  const controller = new AbortController();
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    if (attempt++ === 0) {
      await answer(call, items[0]);
      controller.abort();
      return;
    }
    assert.deepEqual(items.map(item => item.id), ['q2']);
    await answer(call, items[0]);
    await finish(call);
  });
  await assert.rejects(fx.run({ kind: 'answer', revision: 3, questionIds: ['q1', 'q2'] }, controller.signal), /取消/);
  assert.equal(fx.flow.drafts.size, 0);
  const completed = structuredClone(fx.flow.failures.get('task1').result.updates[0]);
  const result = await fx.run(fx.flow.retry('task1'), undefined, 'task2');
  assert.deepEqual(result.updates[0], completed);
  assert.equal(result.updates[1].queried, true);
  assert.equal(fx.calls.length, 2);
});

test('样本只可读取目录内表，最多返回10行，不能冒充答题查询凭证', async () => {
  const fx = fixture(async ({ call }) => {
    await assert.rejects(call({ operation: 'sample', tableId: 't1' }), /读完全部/);
    await call({ operation: 'read' });
    await assert.rejects(call({ operation: 'sample', tableId: 'fake' }), /不属于/);
    const sample = await call({ operation: 'sample', tableId: 't1' });
    assert.equal(sample.rows.length, 10);
    assert.equal(sample.rowCount, 10);
    assert.equal(sample.truncated, true);
    assert.deepEqual(sample.columns, ['count']);
    assert.equal(sample.queryId, undefined);
    const { items } = await call({ operation: 'plan', candidates: [], reason: '仅补答' });
    await assert.rejects(call({ operation: 'answer', itemId: items[0].id, answer: '假统计', queryIds: ['sample'] }), /不属于/);
    await call({ operation: 'fail-item', itemId: items[0].id, error: '未执行完整范围查询' });
    await finish(call);
  });
  fx.query.query = async (sourceId, sql, signal, options) => {
    fx.calls.push({ sourceId, sql, options });
    return { columns: ['count'], rows: Array.from({ length: 13 }, (_, i) => [i]), rowCount: 13, truncated: false, connectionVersion: 1, tables: [table] };
  };
  await fx.run();
  assert.equal(fx.calls[0].sql, 'SELECT * FROM "main"."beds" LIMIT 10');
  assert.deepEqual(fx.calls[0].options, { connectionVersion: 1 });
});

test('样本SQL按引擎正确引用恶意名称，Oracle使用FETCH FIRST', async () => {
  for (const engine of ['postgresql', 'mysql', 'oracle']) {
    const named = { ...table, name: 'beds"; DROP TABLE x;--`', schema: 'main"`' };
    const fx = fixture(async ({ call }) => {
      await call({ operation: 'read' });
      await call({ operation: 'sample', tableId: 't1' });
      await call({ operation: 'plan', candidates: [], reason: '不生成' });
      await call({ operation: 'fail-item', itemId: 'q1', error: '无法回答' });
      await finish(call);
    });
    fx.query.schema = async sourceId => ({ sourceId, engine, connectionVersion: 1, tables: [named] });
    fx.query.query = async (_sourceId, sql) => {
      const expected = engine === 'mysql' ? 'SELECT * FROM `main"``` . `beds"; DROP TABLE x;--```'.replace(' . ', '.') : 'SELECT * FROM "main""`"."beds""; DROP TABLE x;--`"';
      assert.equal(sql, `${expected} ${engine === 'oracle' ? 'FETCH FIRST 10 ROWS ONLY' : 'LIMIT 10'}`);
      return { columns: [], rows: [], rowCount: 0, truncated: false, connectionVersion: 1, tables: [named] };
    };
    await fx.run();
  }
});

test('样本拒绝连接版本与表结构冲突', async () => {
  const fx = fixture(async ({ call }) => {
    await call({ operation: 'read' });
    await assert.rejects(call({ operation: 'sample', tableId: 't1' }), /连接已变化/);
    await assert.rejects(call({ operation: 'sample', tableId: 't1' }), /结构与目录/);
    await call({ operation: 'plan', candidates: [], reason: '不生成' });
    await call({ operation: 'fail-item', itemId: 'q1', error: '样本不可用' });
    await finish(call);
  });
  let count = 0;
  fx.query.query = async () => ({ columns: [], rows: [], rowCount: 0, truncated: false, connectionVersion: count++ ? 1 : 2, tables: [{ ...table, structureHash: 'changed' }] });
  await fx.run();
  assert.match(fx.prompts[0], /sample\(tableId\)/);
  assert.match(fx.prompts[0], /不能用作全量统计答案/);
});

test('prune和discard释放候选凭证', async () => {
  const fx = fixture(async ({ call }) => { for (const item of await plan(call)) await answer(call, item); await finish(call); });
  const result = await fx.run();
  const draft = await fx.flow.apply({ taskId: 'task1', candidateIds: [result.candidates[0].id] });
  fx.flow.discard('task1');
  await assert.rejects(fx.flow.save(draft), /凭证已失效/);
  fx.flow.prune([]);
  assert.equal(fx.flow.drafts.size, 0);
});

test('旧补答流程失败重试保留原关联，并与成功查询表去重合并', async () => {
  let attempts = 0;
  const fx = fixture(async ({ call }) => {
    const { items } = await call({ operation: 'read' });
    assert.deepEqual(items[0].tableIds, ['t2']);
    if (++attempts === 1) throw new Error('中断');
    await answer(call, items[0]);
    await finish(call);
  }, [{ ...rows[0], tableIds: ['t2'] }]);
  fx.query.schema = async sourceId => ({ sourceId, name: sourceId, engine: 'sqlite', connectionVersion: 1,
    tables: [structuredClone(table), { ...structuredClone(table), tableId: 't2', name: 'old_table' }] });
  const initial = { kind: 'answer', revision: 3, questionIds: ['q1'] };
  await assert.rejects(fx.run(initial), /中断/);
  const result = await fx.run(fx.flow.retry('task1'), undefined, 'task2');
  assert.deepEqual(result.updates[0].tableIds, ['t2', 't1']);
  assert.deepEqual(result.updates[0].queries[0].tables.map(table => table.tableId), ['t1']);
  const draft = await fx.flow.apply({ taskId: 'task2', candidateIds: [], updateIds: ['q1'] });
  const saved = await fx.flow.save(draft);
  assert.deepEqual(saved.questions[0].tableIds, ['t2', 't1']);
});
