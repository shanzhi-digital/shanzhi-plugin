const fail = (message, status = 400, code = 'INVALID_INPUT') => {
  throw Object.assign(new Error(message), { publicMessage: message, status, code });
};
const object = (value, keys, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${label}格式无效。`);
};
const string = (value, max, label, empty = false) => {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail(`${label}为空、包含无效字符或超出长度限制。`);
};
const id = (value, label, max = 128) => { string(value, max, label); if (value !== value.trim()) fail(`${label}不能包含首尾空白。`); };
const version = (value, label) => { if (!Number.isSafeInteger(value) || value < 0) fail(`${label}无效。`); };
const array = (value, label, nonempty = false) => { if (!Array.isArray(value) || (nonempty && !value.length)) fail(`${label}必须是${nonempty ? '非空' : ''}数组。`); };
const unique = (seen, value, label) => { if (seen.has(value)) fail(`${label}重复。`); seen.add(value); };

// Validate the complete boundary before a task is admitted; IDs are Web-owned strings.
export function validateSnapshot(input) {
  object(input, ['protocolVersion', 'clientRequestId', 'kind', 'answerMode', 'context', 'options', 'retryToken'], '任务');
  if (input.protocolVersion !== 2) fail('protocolVersion必须为2。');
  id(input.clientRequestId, '客户端请求ID');
  if (!['generalize', 'answer'].includes(input.kind) || !['none', 'query'].includes(input.answerMode) || (input.kind === 'answer' && input.answerMode !== 'query')) fail('任务类型或答案模式无效。');
  const context = input.context;
  object(context, ['datasetId', 'revision', 'questions', 'existingQuestions', 'sources'], '上下文快照');
  id(context.datasetId, '题库ID'); version(context.revision, '题库版本');
  array(context.questions, '问题', true); array(context.existingQuestions, '已有问题'); array(context.sources, '数据源', true);
  const sources = new Map();
  for (const source of context.sources) {
    object(source, ['sourceId', 'name', 'engine', 'connectionVersion', 'tables'], '数据源');
    id(source.sourceId, '数据源ID'); unique(new Set(sources.keys()), source.sourceId, '数据源ID');
    string(source.name, 256, '数据源名称'); string(source.engine, 64, '数据库类型'); version(source.connectionVersion, '连接版本');
    array(source.tables, '数据表', true);
    const owned = new Set();
    for (const table of source.tables) {
      object(table, ['tableId', 'schema', 'name', 'structureHash', 'fields'], '数据表');
      id(table.tableId, '数据表ID', 1024); unique(owned, table.tableId, '数据表ID');
      string(table.schema, 256, '数据表schema', true); string(table.name, 256, '数据表名'); string(table.structureHash, 256, '结构哈希');
      array(table.fields, '字段', true);
      const fields = new Set();
      for (const field of table.fields) {
        object(field, ['name', 'type', 'nullable'], '字段');
        string(field.name, 256, '字段名'); unique(fields, field.name, '字段名'); string(field.type, 256, '字段类型');
        if (typeof field.nullable !== 'boolean') fail('字段nullable必须为布尔值。');
      }
    }
    sources.set(source.sourceId, owned);
  }
  const questions = new Set();
  for (const question of context.questions) {
    object(question, ['id', 'question', 'answer', 'sourceId', 'tableIds'], '问题');
    id(question.id, '问题ID'); unique(questions, question.id, '问题ID'); string(question.question, 2000, '问题文本'); string(question.answer, 10000, '已有答案', true);
    id(question.sourceId, '问题数据源ID'); array(question.tableIds, '关联表');
    const owned = sources.get(question.sourceId), seen = new Set();
    if (!owned) fail('问题数据源不属于快照。');
    for (const tableId of question.tableIds) {
      id(tableId, '关联表ID', 1024); unique(seen, tableId, '关联表ID'); if (!owned.has(tableId)) fail('问题关联表不属于对应数据源。');
    }
  }
  for (const question of context.existingQuestions) string(question, 2000, '已有问题文本');
  if (input.options !== undefined) {
    object(input.options, ['instructions', 'maxCandidates'], '任务选项');
    if (input.options.instructions !== undefined) string(input.options.instructions, 20000, '任务要求', true);
    if (input.options.maxCandidates !== undefined && (input.kind !== 'generalize' || !Number.isSafeInteger(input.options.maxCandidates) || input.options.maxCandidates < 1 || input.options.maxCandidates > 20)) fail('maxCandidates仅用于泛化，必须为1到20的整数。');
  }
  const external = { ...input }; delete external.retryToken;
  if (Buffer.byteLength(JSON.stringify(external), 'utf8') > 1024 * 1024) fail('上下文快照超过1MiB限制。', 413, 'PAYLOAD_TOO_LARGE');
}

export { fail };
