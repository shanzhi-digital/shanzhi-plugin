import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTable, chartFromEvents } from './results.js';
import { buildResultChart } from './core.js';
import { apply } from './index.js';

const rows = [{ region: '东区', enroll: 12 }, { region: '西区', enroll: 7 }];
const args = { sourceCallId: 'q1', title: '各区报名人数', followUps: ['东区有哪些活动？', '西区有哪些活动？', '可以按月份展示这些数据吗？'] };
function events(value = rows, overrides = {}) {
  return [{ type: 'turn/start', seq: 1, data: { turn: 2 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: '按区县统计报名人数' }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'q1', name: 'mcp__postgres__query', arguments: JSON.stringify({ sql: 'select region, enroll from registrations' }) } },
    { type: 'tool/result', seq: 4, surfaceOp: 'append', data: { message: { source: { callId: 'q1' }, content: [{ type: 'text', text: JSON.stringify(value) }], ...overrides } } }];
}

/** 和宿主 snapshotJsonValue 同样的规则：只能是普通对象、数组、字符串、布尔、null 和有限数（不含 -0），不能有 undefined。 */
function assertHostJson(value, path = '$') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value) && !Object.is(value, -0), `${path} 不是有限数`);
    return;
  }
  assert.equal(typeof value, 'object', `${path} 的类型是 ${typeof value}`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertHostJson(item, `${path}[${index}]`));
    return;
  }
  assert.ok([Object.prototype, null].includes(Object.getPrototypeOf(value)), `${path} 不是普通对象`);
  for (const key of Reflect.ownKeys(value)) {
    assert.equal(typeof key, 'string', `${path} 有非字符串键`);
    assertHostJson(value[key], `${path}.${key}`);
  }
}

test('normalizes SQL MCP, API JSON and matrices without changing raw cells', () => {
  for (const value of [rows, { rows }, { data: rows }, { columns: ['region', 'enroll'], rows: [['东区', 12], ['西区', 7]] },
    { fields: [{ name: 'region', dataTypeID: 25 }, { name: 'enroll', dataTypeID: 23 }], rows }]) {
    const normalized = normalizeTable(value);
    assert.deepEqual(normalized.data, rows);
    assert.equal(normalized.columns[1].type, 'number');
  }
  const numbers = normalizeTable([{ id: '0012', label: 'A', amount: '9007199254740992' }]);
  assert.equal(numbers.columns[0].type, 'string');
  assert.equal(numbers.data[0].amount, '9007199254740992');
});

test('source is bound to completed current-turn call, preserving SQL and making no query', () => {
  const result = chartFromEvents(args, events());
  assert.deepEqual(result.data, rows);
  assert.equal(result.defaultView, 'table');
  assert.deepEqual(result.measures, ['enroll']);
  assert.equal(result.dimension, 'region');
  assert.equal(result.source.toolName, 'mcp__postgres__query');
  assert.equal(result.source.callId, 'q1');
  assert.match(result.source.sql, /^select/);
  assert.deepEqual(result.followUps, args.followUps);
  // 给错的 ID：本轮只有一个可出表的来源时直接用它。
  assert.equal(chartFromEvents({ ...args, sourceCallId: 'other-session' }, events()).source.callId, 'q1');
  assert.throws(() => chartFromEvents(args, [...events(), { type: 'turn/end' }]), /本轮/);
  assert.throws(() => chartFromEvents(args, [...events(), { type: 'turn/start' }]), /当前回合/);
  assert.throws(() => chartFromEvents(args, events().slice(0, -1)), /尚未/);
  assert.throws(() => chartFromEvents(args, events(rows, { isError: true })), /失败/);
});

test('nested API results use explicit safe JSON pointer', () => {
  const nested = { result: { columns: ['region', 'enroll'], data: [['东区', 12]] } };
  assert.deepEqual(chartFromEvents({ ...args, resultPath: '/result' }, events(nested)).data, [rows[0]]);
  assert.throws(() => chartFromEvents(args, events(nested)), /不是行列/);
  assert.throws(() => chartFromEvents({ ...args, resultPath: '/constructor' }, events(nested)), /路径/);
  assert.throws(() => chartFromEvents({ ...args, resultPath: '/missing' }, events(nested)), /路径/);
  assert.throws(() => chartFromEvents({ ...args, resultPath: '/result' }, events({ error: 'denied', result: { rows } })), /失败/);
});

test('rejects duplicate, replaced, ambiguous or failed tool results', () => {
  const duplicate = events(); duplicate.push({ ...duplicate.at(-1), seq: 5 });
  assert.throws(() => chartFromEvents(args, duplicate), /不唯一/);
  const replaced = events(); replaced.at(-1).surfaceOp = 'replace';
  assert.throws(() => chartFromEvents(args, replaced), /尚未/);
  const ambiguous = events(); ambiguous.at(-1).data.message.content.push({ type: 'text', text: JSON.stringify([{ region: '北区', enroll: 1 }]) });
  assert.throws(() => chartFromEvents(args, ambiguous), /唯一/);
  for (const error of [{ isError: true, rows }, { success: false, rows }, { status: 'error', rows }, { error: 'denied', rows }]) {
    assert.throws(() => chartFromEvents(args, events(error)), /失败/);
  }
  const wrapper = events(); wrapper.at(-1).data.message.structuredContent = { rows };
  assert.throws(() => chartFromEvents(args, wrapper), /唯一/);
  wrapper.at(-1).data.message.structuredContent = rows;
  assert.deepEqual(chartFromEvents(args, wrapper).data, rows);
});

test('preserves empty/text/scalar results as tables and total metadata', () => {
  const empty = chartFromEvents(args, events({ columns: ['region', 'enroll'], rows: [] }));
  assert.equal(empty.data.length, 0); assert.match(empty.reason, /没有返回/);
  for (const value of [[{ name: 'A' }], [{ count: 4 }]]) {
    const chart = chartFromEvents(args, events(value)); assert.deepEqual(chart.measures, []); assert.ok(chart.reason);
  }
  const paged = chartFromEvents(args, events({ rows, total: 200, offset: 100, limit: 2 }));
  assert.equal(paged.rowCount, 200); assert.equal(paged.offset, 100); assert.equal(paged.truncated, true);
});

test('rejects malformed, oversized and nested tables', () => {
  for (const value of [{ rows: [[1, 2]] }, { columns: ['a', 'a'], rows: [[1, 2]] }, { columns: ['a'], rows: [[1, 2]] },
    { rows: [{ a: { nested: 1 } }] }, { rows: Array.from({ length: 1001 }, () => ({ a: 1 })) }, { columns: [], rows: [] }]) {
    assert.throws(() => normalizeTable(value));
  }
});

test('does not use numeric or identifier columns as category; pie negatives/all zeros fall back', () => {
  const identifiers = normalizeTable([{ id: '001', enroll: 2 }]);
  assert.equal(buildResultChart({}, identifiers).dimension, null);
  const camelCase = normalizeTable([{ userId: 'a2ff-91b3', region: '东区', enroll: 12 }]);
  assert.equal(buildResultChart({}, camelCase).dimension, 'region');
  assert.throws(() => chartFromEvents({ ...args, dimension: 'userId' }, events(camelCase.data)), /dimension/);
  assert.equal(buildResultChart({}, normalizeTable([{ grid: '东区', paid: 12 }])).dimension, 'grid');
  const typed = { columns: [{ name: 'code', type: 'number' }, { name: 'amount', type: 'number' }], data: [{ code: 1, amount: 2 }] };
  assert.equal(buildResultChart({ dimension: 'code', measures: ['amount'] }, typed).dimension, null);
  for (const amount of [-1, 0]) {
    const chart = buildResultChart({ chartType: 'pie' }, normalizeTable([{ region: 'A', amount }]));
    assert.equal(chart.defaultView, 'table'); assert.match(chart.reason, /负数或全部为零/);
    assert.deepEqual(chart.measures, ['amount']); assert.equal(chart.dimension, 'region');
  }
});

test('model-visible OpenAI call ID resolves to the unique internal combined ID', () => {
  const combined = events();
  combined[2].data.callId = 'call_123|fc_456';
  combined[3].data.message.source.callId = 'call_123|fc_456';
  assert.equal(chartFromEvents({ ...args, sourceCallId: 'call_123' }, combined).source.callId, 'call_123|fc_456');
});

test('automatic source selection is unique; ambiguity returns non-error candidates with query metadata', () => {
  const auto = { ...args }; delete auto.sourceCallId;
  assert.equal(chartFromEvents(auto, events()).source.callId, 'q1');
  assert.equal(chartFromEvents({ ...args, sourceCallId: '  q1  ' }, events()).source.callId, 'q1');
  const second = events().slice(2).map(event => ({ ...event, seq: event.seq + 4,
    data: event.type === 'tool/call'
      ? { ...event.data, callId: 'q2', arguments: JSON.stringify({ sql: 'select region, enroll from q2_view' }) }
      : { message: { ...event.data.message, source: { callId: 'q2' },
          content: [{ type: 'text', text: JSON.stringify({ rows: [{ region: '北区', enroll: 3 }], total: 15 }) }] } } }));
  const multi = [...events(), ...second];
  const picker = chartFromEvents(auto, multi);
  assertHostJson(picker);
  assert.equal(picker.kind, 'query-result-chart-candidates');
  assert.equal(picker.rendered, false);
  assert.equal(Object.hasOwn(picker, 'invalidSourceCallId'), false);
  assert.equal(picker.candidates.length, 2);
  assert.deepEqual(picker.candidates.map(item => item.callId), ['q1', 'q2']);
  assert.equal(picker.candidates[0].index, 1);
  assert.equal(picker.candidates[0].rowCount, 2);
  assert.equal(Object.hasOwn(picker.candidates[0], 'totalRowCount'), false);
  assert.match(picker.candidates[0].arguments, /from registrations/);
  assert.match(picker.candidates[0].firstRow, /region=东区 \| enroll=12/);
  assert.equal(picker.candidates[1].index, 2);
  assert.equal(picker.candidates[1].rowCount, 1);
  assert.equal(picker.candidates[1].totalRowCount, 15);
  assert.match(picker.candidates[1].arguments, /from q2_view/);
  assert.match(picker.candidates[1].firstRow, /region=北区 \| enroll=3/);

  // 没有可识别的表格来源时仍然报错。
  assert.throws(() => chartFromEvents(auto, events().slice(0, 2)), /没有唯一/);
  // 给错的 ID 且有多个来源：同样返回非报错候选清单并带出无效 ID；本轮没有来源：仍然拒绝。
  const invalidPicker = chartFromEvents({ ...args, sourceCallId: 'call_made_up' }, multi);
  assertHostJson(invalidPicker);
  assert.equal(invalidPicker.kind, 'query-result-chart-candidates');
  assert.equal(invalidPicker.rendered, false);
  assert.equal(invalidPicker.invalidSourceCallId, 'call_made_up');
  assert.deepEqual(invalidPicker.candidates.map(item => item.callId), ['q1', 'q2']);
  assert.throws(() => chartFromEvents({ ...args, sourceCallId: 'call_made_up' }, events().slice(0, 2)), /sourceCallId 必须引用/);
});

test('multiple calls to the same tool are distinguishable by args, counts, first row and rendered status', () => {
  const turn = [
    { type: 'turn/start', seq: 1, data: { turn: 5 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: '看看今年剩余时间预计签约项目和已签约项目' }] } },
    // 非表格汇总结果，不应进入候选清单。
    { type: 'tool/call', seq: 3, data: { callId: 'c_sum', name: 'sales_query_projects', arguments: JSON.stringify({ mode: 'summary' }) } },
    { type: 'tool/result', seq: 4, surfaceOp: 'append', data: { message: { source: { callId: 'c_sum' }, content: [{ type: 'text', text: JSON.stringify({ mode: 'summary', summary: { 项目数: 29 } }) }] } } },
    // 同名工具第 1 次查表格：剩余 32 天预计签约
    { type: 'tool/call', seq: 5, data: { callId: 'c_dec', name: 'sales_query_projects', arguments: JSON.stringify({ mode: 'list', expectedSignFrom: '2026-11-29', expectedSignTo: '2026-12-31' }) } },
    { type: 'tool/result', seq: 6, surfaceOp: 'append', data: { message: { source: { callId: 'c_dec' }, content: [{ type: 'text', text: JSON.stringify({
      columns: [{ name: '项目名称', title: '项目名称' }, { name: '预计金额（万元）', title: '预计金额（万元）' }, { name: '预计签约日期', title: '预计签约日期' }],
      rows: [{ 项目名称: '金普区 AI 网格员', '预计金额（万元）': 120, 预计签约日期: '2026-12-24' }, { 项目名称: '某政法平台', '预计金额（万元）': 134, 预计签约日期: '2026-12-28' }]
    }) }] } } },
    // 同名工具第 2 次查表格：已签约项目
    { type: 'tool/call', seq: 7, data: { callId: 'c_signed', name: 'sales_query_projects', arguments: JSON.stringify({ mode: 'list', projectStatus: '项目签约', includeArchived: true }) } },
    { type: 'tool/result', seq: 8, surfaceOp: 'append', data: { message: { source: { callId: 'c_signed' }, content: [{ type: 'text', text: JSON.stringify({
      columns: [{ name: '项目名称', title: '项目名称' }, { name: '预计金额（万元）', title: '预计金额（万元）' }, { name: '预计签约日期', title: '预计签约日期' }],
      rows: [{ 项目名称: '宁蒗县工信局', '预计金额（万元）': 39, 预计签约日期: '2023-11-23' }]
    }) }] } } },
  ];
  const firstPick = chartFromEvents({ title: '2026 年剩余 32 天预计签约项目' }, turn);
  assertHostJson(firstPick);
  assert.equal(firstPick.kind, 'query-result-chart-candidates');
  assert.equal(firstPick.rendered, false);
  assert.deepEqual(firstPick.candidates.map(c => c.callId), ['c_dec', 'c_signed']);
  assert.match(firstPick.candidates[0].arguments, /expectedSignFrom="2026-11-29"/);
  assert.match(firstPick.candidates[0].firstRow, /金普区 AI 网格员/);
  assert.equal(firstPick.candidates[0].rowCount, 2);
  assert.match(firstPick.candidates[1].arguments, /projectStatus="项目签约"/);
  assert.match(firstPick.candidates[1].firstRow, /宁蒗县工信局/);
  assert.equal(firstPick.candidates[1].rowCount, 1);

  // 选中 c_dec 渲染后，把候选调用和渲染结果都写进事件流，再省略 sourceCallId 应标记 c_dec 已渲染且不会把候选调用当表格来源。
  const rendered = chartFromEvents({ title: '2026 年剩余 32 天预计签约项目', sourceCallId: 'c_dec' }, turn);
  assertHostJson(rendered);
  assert.equal(rendered.source.callId, 'c_dec');
  assert.equal(rendered.data.length, 2);
  const afterRender = [
    ...turn,
    { type: 'tool/call', seq: 9, data: { callId: 'chart_probe', name: 'query_result_chart', arguments: '{}' } },
    { type: 'tool/result', seq: 10, surfaceOp: 'append', data: { message: { source: { callId: 'chart_probe' }, content: [{ type: 'text', text: JSON.stringify(firstPick) }] } } },
    { type: 'tool/call', seq: 11, data: { callId: 'chart_1', name: 'query_result_chart', arguments: JSON.stringify({ title: '2026 年剩余 32 天预计签约项目', sourceCallId: 'c_dec' }) } },
    { type: 'tool/result', seq: 12, surfaceOp: 'append', data: { message: { source: { callId: 'chart_1' }, content: [{ type: 'text', text: JSON.stringify(rendered) }] } } },
  ];
  const secondPick = chartFromEvents({ title: '已签约项目' }, afterRender);
  assertHostJson(secondPick);
  assert.equal(secondPick.candidates.length, 2);
  assert.equal(secondPick.candidates[0].alreadyRendered, true);
  assert.equal(Object.hasOwn(secondPick.candidates[1], 'alreadyRendered'), false);
});

test('results from non-DataHub tools are valid host JSON, normalize -0 and carry no datasourceId', () => {
  // 例如履约的 contract_query、销售管理的 sales_dashboard：结果里没有数据源 ID；-0 也须归一化为 0。
  const contracts = { columns: [{ name: '合同编号', title: '合同编号' }, { name: '完成率（%）', title: '完成率（%）' }, { name: '备注', title: '备注' }],
    rows: [{ 合同编号: 'HT-001', '完成率（%）': -0, 备注: '' }, { 合同编号: 'HT-002', '完成率（%）': 2.05, 备注: null }],
    offset: -0 };
  const result = chartFromEvents(args, events(contracts));
  assert.equal(Object.hasOwn(result, 'datasourceId'), false);
  assert.equal(Object.is(result.data[0]['完成率（%）'], 0), true);
  assertHostJson(result);
  assertHostJson(chartFromEvents(args, events()));
  const normalizedZero = normalizeTable({ columns: ['a', 'b'], rows: [['x', -0]], offset: -0 });
  assertHostJson(normalizedZero);
  assert.equal(Object.is(normalizedZero.data[0].b, 0), true);
});

test('follow-ups may be omitted; explicitly supplied suggestions must clean to three valid questions', () => {
  const { followUps, ...plain } = args;
  const result = chartFromEvents(plain, events());
  assert.deepEqual(result.data, rows);
  assert.equal(result.defaultView, 'table');
  assert.deepEqual(result.followUps, []);
  assert.deepEqual(chartFromEvents({ ...plain, followUps: followUps.map(question => `  ${question} `) }, events()).followUps, followUps);
  for (const invalid of [undefined, null, [], [followUps[0]], [followUps[0], followUps[1], '短'],
    Array(3).fill(followUps[0]), '可以展开查看这些活动吗？']) {
    assert.throws(() => chartFromEvents({ ...plain, followUps: invalid }, events()), /3 条/);
  }
});

test('explicit bad selections, multiple row arrays and duplicate follow-ups fail closed', () => {
  for (const selection of [{ dimension: 'missing' }, { dimension: 'enroll' }, { measures: ['missing'] },
    { measures: ['enroll', 'missing'] }, { measures: ['region'] }, { followUps: Array(3).fill('可以再详细说明吗？') }]) {
    assert.throws(() => chartFromEvents({ ...args, ...selection }, events()));
  }
  const ambiguous = { data: rows, rows: [{ region: '北区', enroll: 99 }] };
  assert.throws(() => chartFromEvents(args, events(ambiguous)), /多个行数组/);
  assert.deepEqual(chartFromEvents({ ...args, resultPath: '/rows' }, events(ambiguous)).data, ambiguous.rows);
});

test('replaced tool or user surface cannot be used to render stale data', () => {
  const replaced = events();
  replaced.push({ type: 'tool/result', seq: 5, surfaceOp: { op: 'replace', startSeq: 4, endSeq: 4 },
    data: { message: { source: { callId: 'q1' }, isError: true, content: [] } } });
  assert.throws(() => chartFromEvents(args, replaced), /尚未/);
  const userReplaced = events();
  userReplaced.push({ type: 'user/message', seq: 6, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 },
    data: { content: [{ type: 'text', text: '不要图表' }] } });
  assert.equal(chartFromEvents({ ...args, chartType: 'bar' }, userReplaced).defaultView, 'table');
  const textOnly = events();
  textOnly[1].data.content[0].text = '只用文字回答，不用表格和图表';
  assert.throws(() => chartFromEvents(args, textOnly), /文字/);
});

test('generic DataHub adapter preserves semantic SQL and datasource binding', () => {
  const value = { queryKind: 'SEMANTIC_SQL', datasourceId: 'A', semanticSql: 'SELECT region, enroll FROM public_view',
    columns: [{ name: 'region', type: 'String' }, { name: 'enroll', type: 'Int64' }], data: rows };
  const semanticEvents = events(value);
  semanticEvents[2].data.name = 'mcp__datahub-ask-data__execute_semantic_sql';
  semanticEvents[2].data.arguments = JSON.stringify({ datasourceId: 'A', sql: value.semanticSql });
  assert.deepEqual(chartFromEvents(args, semanticEvents).data, rows);
  for (const mismatch of [{ datasourceId: 'B' }, { semanticSql: 'SELECT wrong' }, { queryKind: 'RAW_SQL' }]) {
    semanticEvents[3].data.message.content[0].text = JSON.stringify({ ...value, ...mismatch });
    assert.throws(() => chartFromEvents(args, semanticEvents));
  }
});

test('generic tool executes using session events with zero tools.execute calls', async () => {
  const registered = new Map(); let queryCount = 0;
  const ctx = { systemPrompt: { section() {} }, tools: { register(tool) { registered.set(tool.name, tool); }, execute() { queryCount++; throw new Error('must not query'); } },
    sessions: { get(id) { assert.equal(id, 'session'); return { snapshotEvents: () => events() }; } } };
  apply(ctx);
  assert.ok(registered.has('datahub_chart'));
  const { followUps, ...plain } = args;
  const result = await registered.get('query_result_chart').execute(plain, { agent: { id: 'session' } });
  assert.deepEqual(result.data, rows); assert.deepEqual(result.followUps, []); assert.equal(queryCount, 0);
});

test('tool schemas and delivery guidance support one overall follow-up group', () => {
  const registered = new Map(); let prompt;
  apply({ systemPrompt: { section(section) { prompt = section.text; } },
    tools: { register(tool) { registered.set(tool.name, tool); } } });
  assert.deepEqual(registered.get('query_result_chart').parameters.required, ['title']);
  assert.deepEqual(registered.get('datahub_chart').parameters.required, ['datasourceId', 'sql', 'title']);
  for (const tool of registered.values()) {
    assert.equal(tool.parameters.properties.followUps.minItems, 3);
    assert.equal(tool.parameters.properties.followUps.maxItems, 3);
  }
  assert.match(prompt, /最终业务表格结果交给插件展示。插件成功展示后/);
  for (const tool of registered.values()) {
    assert.match(tool.description, /最终业务表格结果/);
  }
  assert.match(prompt, /正文仅补充结论、统计口径和建议/);
  assert.match(prompt, /不再重复输出完整 Markdown 表格/);
  assert.match(prompt, /不要在正文另列跟问建议/);
  assert.match(prompt, /插件展示失败时才允许用普通表格兜底/);
  assert.match(prompt, /每份使用简短的中文业务标题/);
  assert.match(prompt, /中间结果可省略 followUps，最后一份结果提供覆盖整体的 3 条 followUps/);
});
