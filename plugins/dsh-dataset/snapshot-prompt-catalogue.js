import packageInfo from './package.json' with { type: 'json' };
import { buildSnapshotPrompt, DEFAULT_SNAPSHOT_INSTRUCTIONS } from './snapshot-prompts.js';
import { SnapshotFlow, buildSnapshotReadResult } from './snapshot-flow.js';

const SCENARIOS = [
  { key: 'generalize-none', name: '只泛化问题与关联表', kind: 'generalize', answerMode: 'none',
    purpose: '依据选定问题和允许的表结构生成候选问题，可选附加当前源关联表tableIds；不查询或生成答案。',
    instructions: '围绕示例订单指标生成不重复的问题，并保留相关表。' },
  { key: 'generalize-query', name: '泛化并查询答案与关联表', kind: 'generalize', answerMode: 'query',
    purpose: '先生成候选计划，再依次为全部选定原题（包括已有答案的原题）和新候选查询真实答案，保留原有关联并追加查询涉及的表。',
    instructions: '围绕示例订单指标生成不重复的问题，先查询全部选定原题，再查询新题答案并保留相关表。' },
  { key: 'answer-query', name: '查询答案与关联表', kind: 'answer', answerMode: 'query',
    purpose: '为选定的已有问题重新查询答案，保留原有关联表并追加成功答案查询涉及的表。',
    instructions: '重新查询示例订单问题的答案，并保留相关表。' },
];

function contextExample(kind, answerMode, planned, key, name) {
  const catalog = { sourceId: 'example-source', name: '示例订单数据源（虚构）', engine: 'postgresql', connectionVersion: 1,
    tables: [{ tableId: 'example-orders', schema: 'example', name: 'orders', structureHash: 'example-structure-hash',
      fields: [{ name: 'amount', type: 'numeric', nullable: false }] }] };
  const question = { id: 'example-question', question: '示例订单总金额是多少？', answer: '原有答案，需重新查询。', sourceId: catalog.sourceId, tableIds: ['example-orders'] };
  const updates = answerMode === 'query' ? [{ ...question, answer: '', state: 'pending', queried: false, queries: [], error: null }] : [];
  const candidates = kind === 'generalize' && planned ? [{ id: 'example-candidate', question: '示例订单平均金额是多少？', answer: '',
    origin: 'ai', sourceId: catalog.sourceId, tableIds: ['example-orders'], state: answerMode === 'query' ? 'pending' : 'completed',
    queried: false, queries: [], error: null }] : [];
  const run = { input: { kind, answerMode, context: { questions: [question], existingQuestions: ['示例订单最大金额是多少？'] },
    options: { maxCandidates: 10 } }, updates, candidates };
  return { key, name, description: '全部内容均为虚构示例；这是read工具回执，不会拼入首条消息。',
    tool: 'question_set_snapshot_task', operation: 'read', cursor: 0,
    result: buildSnapshotReadResult({ catalog, run, references: [question], planned,
      items: planned && answerMode === 'query' ? [...updates, ...candidates] : [] }) };
}

export function createSnapshotPromptCatalogue() {
  const { name, description, parameters } = SnapshotFlow.prototype.getTool();
  return { schemaVersion: 1, plugin: { name: packageInfo.name, version: packageInfo.version },
    scenarios: SCENARIOS.map(({ instructions, ...scenario }) => {
      const initialPlanned = scenario.kind === 'answer';
      const variants = [
        { key: 'initial', name: '首次执行', planned: initialPlanned },
        { key: 'retry', name: '失败后重试', planned: true },
      ].map(variant => ({ ...variant,
        ...(variant.key === 'retry' && scenario.kind === 'generalize' ? {
          description: '展示当前源已保留候选计划时的重试提示词；尚未计划的源仍使用首次执行提示词并调用plan。',
        } : {}),
        template: buildSnapshotPrompt({ ...scenario, planned: variant.planned, instructions: '{instructions}' }),
        message: buildSnapshotPrompt({ ...scenario, planned: variant.planned, instructions }),
      }));
      return { ...scenario, variants,
        variables: [
          { key: 'instructions', label: '业务要求', description: '首条消息中唯一动态业务内容；未提供或为空时使用默认要求。',
            type: 'string', source: 'input.options.instructions', channel: 'message', defaultValue: DEFAULT_SNAPSHOT_INSTRUCTIONS },
          ...[
            ['source', 'object', '当前数据源', '本次会话的数据源标识、名称、引擎和连接版本。'],
            ['questions', 'array', '选定原题', '当前源选定的问题；查询模式下全部作为updates处理，仅在目录首页返回。'],
            ['existingQuestions', 'array', '已有问题', '用于候选去重的已有问题和已生成候选，仅在目录首页返回。'],
            ['items', 'array', '待处理条目', '首次泛化read为空；plan后查询模式按原题、候选顺序处理，重试仅返回未完成项，目录后续页为空。'],
            ['remainingCandidates', 'integer', '剩余候选额度', '整批任务可继续生成的候选数量，原题不占候选额度。'],
            ['tables', 'array', '允许的表结构', '当前目录页允许使用的表及字段结构。'],
            ['nextCursor', 'integer|null', '下一页游标', '继续read所用游标；null表示目录已读完。'],
          ].map(([key, type, label, description]) => ({ key, label, description, type, source: `question_set_snapshot_task.read.${key}`, channel: 'context-read' })),
        ],
        tool: { name, description, parameters: structuredClone(parameters) },
        allowedOperations: scenario.answerMode === 'none' ? ['read', 'plan', 'finish'] :
          ['read', 'sample', ...(scenario.kind === 'generalize' ? ['plan'] : []), 'query', 'answer', 'fail-item', 'finish'],
        contextExamples: variants.map(variant => contextExample(scenario.kind, scenario.answerMode, variant.planned, variant.key, variant.name)),
        completionRules: [
          '先用read读取当前源全部目录页；快照之外的表不可使用。',
          ...(scenario.kind === 'generalize' ? [
            '未计划的源必须用plan一次提交候选；避免与已有问题重复，并遵守remainingCandidates全局额度；没有候选时必须提供reason。',
            '当前源已有候选计划时不重复plan；重试中的未计划源仍须plan。',
          ] : ['不调用plan；为read返回的待处理item重新查询答案。']),
          ...(scenario.answerMode === 'none' ? ['不查询或修改原题答案；不调用sample、query、answer、fail-item；plan的tableIds可选，可附当前源关联表，提交计划后调用finish。'] : [
            ...(scenario.kind === 'generalize' ? [
              '先plan再查询：plan返回全部选定原题updates和新候选candidates；按原题在前、新题在后逐题处理，包括已有答案的原题。',
              '原题不占maxCandidates候选额度；选定M道原题、生成N道候选时共处理M+N道；零候选仍须查询全部原题。',
            ] : []),
            'answer必须引用本题成功query返回的queryRequestId；样本不能充当答案依据。',
            '问题已有及plan选定的关联表会保留，成功答案查询涉及的表去重追加；queries只记录真实查询依据。',
            '所有待处理项必须有答案或通过fail-item记录失败原因，才能finish。',
          ]),
          '必须调用finish完成任务；普通聊天结束不算完成。',
        ],
      };
    }),
  };
}
