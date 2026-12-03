import test from 'node:test';
import assert from 'node:assert/strict';
import packageInfo from '../package.json' with { type: 'json' };
import { buildSnapshotPrompt } from '../snapshot-prompts.js';
import { createSnapshotPromptCatalogue } from '../snapshot-prompt-catalogue.js';
import { SnapshotFlow } from '../snapshot-flow.js';
import { validateSnapshot } from '../snapshot-input.js';

const catalogue = createSnapshotPromptCatalogue();

test('目录同步返回真实插件身份和三个固定场景，首次与重试均有展示', () => {
  assert.equal(catalogue.schemaVersion, 1);
  assert.deepEqual(catalogue.plugin, { name: packageInfo.name, version: packageInfo.version });
  assert.equal(catalogue.then, undefined);
  assert.deepEqual(catalogue.scenarios.map(({ key, name, kind, answerMode }) => ({ key, name, kind, answerMode })), [
    { key: 'generalize-none', name: '只泛化问题与关联表', kind: 'generalize', answerMode: 'none' },
    { key: 'generalize-query', name: '泛化并查询答案与关联表', kind: 'generalize', answerMode: 'query' },
    { key: 'answer-query', name: '查询答案与关联表', kind: 'answer', answerMode: 'query' },
  ]);
  for (const scenario of catalogue.scenarios) {
    assert.ok(scenario.purpose);
    assert.deepEqual(scenario.variants.map(variant => variant.key), ['initial', 'retry']);
    assert.equal(scenario.variants[0].planned, scenario.kind === 'answer');
    assert.equal(scenario.variants[1].planned, true);
    if (scenario.kind === 'generalize') assert.match(scenario.variants[1].description, /尚未计划的源.*首次执行.*plan/);
    assert.ok(scenario.completionRules.some(rule => /必须调用finish/.test(rule)));
  }
});

test('展示模板和消息与运行时_prompt逐字一致，首条消息只有instructions占位', () => {
  for (const scenario of catalogue.scenarios) {
    for (const variant of scenario.variants) {
      const input = { kind: scenario.kind, answerMode: scenario.answerMode, options: { instructions: '{instructions}' } };
      const operation = { run: { input }, planned: variant.planned };
      assert.equal(variant.template, SnapshotFlow.prototype._prompt(operation));
      assert.deepEqual([...variant.template.matchAll(/\{([^{}]+)\}/gu)].map(match => match[1]), ['instructions']);
      const instructions = variant.message.slice(variant.message.indexOf('业务要求：') + '业务要求：'.length);
      input.options.instructions = instructions;
      assert.equal(variant.message, SnapshotFlow.prototype._prompt(operation));
      assert.equal(variant.message, variant.template.replace('{instructions}', instructions));
      assert.doesNotMatch(variant.message, /example-source|example-orders|example-question|示例订单总金额|structureHash|nextCursor/);
      const variables = scenario.variables;
      assert.deepEqual(variables.filter(variable => variable.channel === 'message'), [
        { key: 'instructions', label: '业务要求', description: '首条消息中唯一动态业务内容；未提供或为空时使用默认要求。',
          type: 'string', source: 'input.options.instructions', channel: 'message', defaultValue: '依据所选问题和允许的表结构完成任务，不编造数据。' },
      ]);
      assert.deepEqual(variables.filter(variable => variable.channel === 'context-read').map(variable => variable.key),
        ['source', 'questions', 'existingQuestions', 'items', 'remainingCandidates', 'tables', 'nextCursor']);
      assert.ok(variables.every(variable => variable.key && variable.label && variable.description && variable.type && variable.source && variable.channel));
    }
  }
});

test('提取提示词保留原始文案、默认值和拼接规则', () => {
  const expected = '你正在执行Web提交的不可变数据快照任务。仅使用 question_set_snapshot_task 工具处理当前数据源。\n' +
    '先用read读取全部目录页；快照之外的表不可使用，不得访问PG、Web接口或其他数据工具。\n' +
    '用plan一次提交当前源的候选；避免与已有问题重复，遵守remainingCandidates全局额度，无法生成时说明reason。\n' +
    '只生成问题。禁止调用sample、query、answer；plan可附当前源tableIds，然后finish。\n' +
    '问题已有及plan选定的关联表会保留，成功答案引用的查询涉及表将去重追加；queries只记录真实查询依据。\n' +
    '必须调用finish完成任务，普通聊天结束不算完成。业务要求：依据所选问题和允许的表结构完成任务，不编造数据。';
  for (const instructions of [undefined, null, '', false, 0]) {
    assert.equal(buildSnapshotPrompt({ kind: 'generalize', answerMode: 'none', planned: false, instructions }), expected);
  }
  assert.equal(buildSnapshotPrompt({ kind: 'generalize', answerMode: 'none', instructions: '  保留空白\n' }),
    expected.replace('依据所选问题和允许的表结构完成任务，不编造数据。', '  保留空白\n'));
  assert.equal(SnapshotFlow.prototype._prompt({ run: { input: { kind: 'generalize', answerMode: 'none' } }, planned: false }), expected);
});

test('工具schema直接来自真实定义，惰性读取且不暴露执行或渲染函数', () => {
  const actual = SnapshotFlow.prototype.getTool();
  for (const scenario of catalogue.scenarios) {
    assert.deepEqual(scenario.tool, { name: actual.name, description: actual.description, parameters: actual.parameters });
    assert.deepEqual(Object.keys(scenario.tool), ['name', 'description', 'parameters']);
  }
  const getTool = SnapshotFlow.prototype.getTool;
  let calls = 0;
  SnapshotFlow.prototype.getTool = function () {
    calls++;
    return { ...getTool.call(this), description: '真实定义动态变更标记' };
  };
  try {
    assert.ok(createSnapshotPromptCatalogue().scenarios.every(scenario => scenario.tool.description === '真实定义动态变更标记'));
    assert.equal(calls, 1);
  } finally { SnapshotFlow.prototype.getTool = getTool; }
  const serialized = JSON.stringify(catalogue);
  assert.doesNotMatch(serialized, /"execute"|"render"|"timeoutMs"/);
});

test('各场景仅展示允许操作，并说明计划、答案依据和finish条件', () => {
  assert.deepEqual(catalogue.scenarios.map(scenario => scenario.allowedOperations), [
    ['read', 'plan', 'finish'],
    ['read', 'sample', 'plan', 'query', 'answer', 'fail-item', 'finish'],
    ['read', 'sample', 'query', 'answer', 'fail-item', 'finish'],
  ]);
  for (const scenario of catalogue.scenarios) {
    const rules = scenario.completionRules.join('\n');
    assert.match(rules, /全部目录页/);
    if (scenario.kind === 'generalize') assert.match(rules, /未计划源仍须plan/);
    if (scenario.answerMode === 'none') {
      assert.match(scenario.purpose, /可选.*tableIds/);
      assert.match(rules, /tableIds可选/);
      assert.match(rules, /不查询或修改原题答案/);
    }
    if (scenario.answerMode === 'query') {
      assert.match(rules, /本题成功query返回的queryRequestId/);
      assert.match(rules, /所有待处理项.*fail-item.*finish/);
      if (scenario.kind === 'generalize') {
        assert.match(scenario.purpose, /全部选定原题.*已有答案/);
        assert.match(rules, /先plan再查询.*updates.*candidates.*原题在前.*新题在后/);
        assert.match(rules, /原题不占maxCandidates.*M\+N.*零候选.*全部原题/);
      }
    }
  }
});

test('虚构上下文示例与真实read回执相同，首次和retry按实际计划状态返回items', async () => {
  for (const scenario of catalogue.scenarios) {
    for (const example of scenario.contextExamples) {
      const variant = scenario.variants.find(variant => variant.key === example.key);
      assert.match(example.description, /虚构.*read工具回执/);
      assert.equal(example.tool, scenario.tool.name);
      assert.equal(example.operation, 'read');
      const result = example.result;
      assert.deepEqual(Object.keys(result), ['source', 'questions', 'existingQuestions', 'items', 'remainingCandidates', 'tables', 'nextCursor']);
      assert.equal(result.source.sourceId, 'example-source');
      assert.match(result.source.name, /虚构/);
      assert.equal(result.nextCursor, null);
      const expectedIds = scenario.answerMode === 'none' || !variant.planned ? [] :
        scenario.kind === 'generalize' ? ['example-question', 'example-candidate'] : ['example-question'];
      assert.deepEqual(result.items.map(item => item.id), expectedIds);
      assert.ok(result.items.every(item => item.state === 'pending' && item.answer === '' && !item.queried));
      assert.ok(result.questions.every(question => !Object.hasOwn(question, 'state')));
      assert.equal(result.questions[0].id, 'example-question');
      assert.ok(result.questions[0].answer, '示例原题已有答案，查询模式仍须重新处理');
      assert.doesNotThrow(() => validateSnapshot({ protocolVersion: 2, clientRequestId: 'example-request', kind: scenario.kind, answerMode: scenario.answerMode,
        context: { datasetId: 'example-dataset', revision: 1, questions: result.questions, existingQuestions: result.existingQuestions,
          sources: [{ sourceId: result.source.sourceId, name: result.source.name, engine: result.source.engine,
            connectionVersion: result.source.connectionVersion, tables: result.tables }] } }));
      const updates = scenario.answerMode === 'query' ? result.questions.map(question => ({ ...structuredClone(question),
        answer: '', state: 'pending', queried: false, queries: [], error: null })) : [];
      const candidates = scenario.kind === 'generalize' && variant.planned ? [{ id: 'example-candidate',
        question: '示例订单平均金额是多少？', answer: '', origin: 'ai', sourceId: result.source.sourceId,
        tableIds: ['example-orders'], state: scenario.answerMode === 'none' ? 'completed' : 'pending',
        queried: false, queries: [], error: null }] : [];
      const run = { input: { kind: scenario.kind, answerMode: scenario.answerMode,
        context: { questions: structuredClone(result.questions), existingQuestions: [result.existingQuestions[0]] }, options: { maxCandidates: 10 } },
        candidates, updates };
      const flow = new SnapshotFlow({});
      flow._publish = () => {};
      const operation = { run, catalog: { ...result.source, tables: structuredClone(result.tables) }, references: run.input.context.questions,
        sourceId: result.source.sourceId, planned: variant.planned, pages: new Set(), signal: new AbortController().signal };
      flow.sessions.set('example-session', operation);
      assert.deepEqual(await flow.task({ operation: 'read', cursor: 0 }, { agent: { session: { id: 'example-session' } } }), result);
    }
  }
});

test('静态目录不启动任务、会话或查询，返回结果可独立修改', () => {
  const methods = ['run', '_runGroup', '_query', 'task', 'close'];
  const originals = methods.map(method => SnapshotFlow.prototype[method]);
  const fetch = globalThis.fetch;
  const unexpected = () => { assert.fail('目录不应触发服务、模型、网络或查询调用'); };
  methods.forEach(method => { SnapshotFlow.prototype[method] = unexpected; });
  globalThis.fetch = unexpected;
  try {
    const first = createSnapshotPromptCatalogue();
    assert.deepEqual(first, catalogue);
    first.scenarios[0].tool.parameters.properties.operation.enum.length = 0;
    first.scenarios[0].contextExamples[0].result.tables[0].name = 'changed';
    assert.deepEqual(createSnapshotPromptCatalogue(), catalogue);
  } finally {
    methods.forEach((method, index) => { SnapshotFlow.prototype[method] = originals[index]; });
    globalThis.fetch = fetch;
  }
});
