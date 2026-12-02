const fail = (message, status = 400) => { throw Object.assign(new Error(message), { publicMessage: message, status }); };
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
const normalized = value => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const version = value => Number.isSafeInteger(value) && value >= 0;
const sameLinks = (a, b) => a.sourceId === b.sourceId && a.tableIds.length === b.tableIds.length && a.tableIds.every(id => b.tableIds.includes(id));

function question(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !uuid(input.id)) fail('问题 ID 必须是 UUID。');
  if (typeof input.question !== 'string' || !input.question.trim() || input.question.length > 2000) fail('问题不能为空或超出长度限制。');
  if (typeof input.answer !== 'string' || input.answer.length > 10000) fail('答案格式无效或超出长度限制。');
  if (!['user', 'ai'].includes(input.origin) || typeof input.queried !== 'boolean' || typeof input.selected !== 'boolean') fail('问题字段格式无效。');
  if (input.sourceId !== null && !uuid(input.sourceId)) fail('数据源 ID 必须是 UUID。');
  if (!Array.isArray(input.tableIds) || input.tableIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 1024) || new Set(input.tableIds).size !== input.tableIds.length) fail('关联表格式无效或存在重复。');
  if (input.sourceId === null && input.tableIds.length) fail('关联表必须指定数据源。');
  return {
    id: input.id.toLowerCase(), question: input.question.trim(), answer: input.answer.trim(),
    origin: current?.origin ?? input.origin, selected: false,
    sourceId: input.sourceId?.toLowerCase() ?? null, tableIds: [...input.tableIds], queried: input.queried,
  };
}

function questions(input, previous = []) {
  if (!Array.isArray(input)) fail('题库必须是问题数组。');
  const byId = new Map(previous.map(item => [item.id, item])), ids = new Set(), texts = new Set();
  return input.map(item => {
    const value = question(item, byId.get(typeof item?.id === 'string' ? item.id.toLowerCase() : item?.id));
    if (ids.has(value.id)) fail('问题 ID 重复。');
    const text = normalized(value.question);
    if (texts.has(text)) fail('该问题已存在。', 409);
    ids.add(value.id); texts.add(text);
    return value;
  });
}

function readRow(row) {
  if (!row) fail('共享题库记录不存在，请由 Web 初始化。', 503);
  const revision = Number(row.revision);
  if (!version(revision)) fail('共享题库版本无效。', 503);
  try {
    return { revision, questions: questions(JSON.parse(row.questions_json)) };
  } catch { fail('共享题库内容格式无效，请在 Web 中检查。', 503); }
}

function matchesApproval(value, approved) {
  return approved.some(item => item.id === value.id && item.origin === value.origin && item.question === value.question && item.answer === value.answer &&
    item.queried === value.queried && sameLinks(item, value));
}

/** One shared Web question set. Directory work happens before the short row-lock transaction. */
export function createQuestionStore(db, { query } = {}) {
  async function load() {
    const { rows } = await db.pool.query('SELECT revision, questions_json FROM dataset_question_set WHERE id = 1');
    return readRow(rows[0]);
  }
  async function save(input, { approvedQuestions = [], sourceVersions = [] } = {}) {
    if (!version(input?.revision)) fail('题库版本无效。');
    if (!Array.isArray(sourceVersions)) fail('数据源版本凭证格式无效。');
    const versions = new Map();
    for (const item of sourceVersions) {
      if (!uuid(item?.sourceId) || !version(item.connectionVersion)) fail('数据源版本凭证格式无效。');
      const sourceId = item.sourceId.toLowerCase();
      if (versions.has(sourceId) && versions.get(sourceId) !== item.connectionVersion) fail('数据源版本凭证不一致。', 409);
      versions.set(sourceId, item.connectionVersion);
    }
    const before = await load();
    if (before.revision !== input.revision) fail('题库已更新，请刷新后重试。', 409);
    const values = questions(input.questions, before.questions);
    if (!Array.isArray(approvedQuestions)) fail('服务端候选格式无效。');
    // These candidates come only from server-held flow results, never request payloads.
    const approved = approvedQuestions.map(item => question(item));
    const previous = new Map(before.questions.map(item => [item.id, item]));
    const checkSources = new Map();
    for (const value of values) {
      const old = previous.get(value.id);
      if (!old && value.origin === 'ai') {
        if (!matchesApproval(value, approved)) fail('AI 候选未获服务端确认，请重新查询。', 409);
      }
      const retainsOrRemovesLinks = old?.sourceId === value.sourceId && value.tableIds.every(id => old.tableIds.includes(id));
      if (value.sourceId !== null && !retainsOrRemovesLinks) {
        const ids = checkSources.get(value.sourceId) ?? new Set();
        value.tableIds.forEach(id => ids.add(id));
        checkSources.set(value.sourceId, ids);
      }
    }
    for (const [sourceId, ids] of checkSources) {
      if (typeof query?.schema !== 'function') fail('无法验证数据源关联。', 503);
      const schema = await query.schema(sourceId);
      if (schema.sourceId !== sourceId || [...ids].some(id => !schema.tables.some(table => table.tableId === id))) fail('数据源或关联表已变化，请重新查询。', 409);
    }
    if (!version(input.revision + 1)) fail('题库版本超出支持范围。', 409);
    return db.transaction(async connection => {
      // Lock source rows in stable order until the question-set commit, closing the
      // gap between the flow's HTTP schema check and this database write.
      for (const [sourceId, connectionVersion] of [...versions].sort(([a], [b]) => a.localeCompare(b))) {
        let { rows: sources } = await connection.query('SELECT row_version, is_enabled FROM datasource_connection WHERE id = $1 FOR SHARE', [sourceId]);
        let enabled = sources[0]?.is_enabled;
        if (!sources.length) {
          ({ rows: sources } = await connection.query('SELECT row_version, enabled FROM dbx_datasource_profile WHERE id = $1 FOR SHARE', [sourceId]));
          enabled = sources[0]?.enabled;
        }
        if (sources.length !== 1 || enabled !== true || Number(sources[0].row_version) !== connectionVersion) fail('数据源已停用、删除或版本已变化，请重新查询。', 409);
      }
      const { rows } = await connection.query('SELECT revision, questions_json FROM dataset_question_set WHERE id = 1 FOR UPDATE');
      const current = readRow(rows[0]);
      if (current.revision !== input.revision) fail('题库已更新，请刷新后重试。', 409);
      const revision = current.revision + 1;
      await connection.query('UPDATE dataset_question_set SET revision = $1, questions_json = $2 WHERE id = 1', [revision, JSON.stringify(values)]);
      return { revision, questions: values };
    });
  }
  return {
    load, list: load, save,
    commit({ approvedQuestions, sourceVersions, ...input } = {}) { return save(input, { approvedQuestions, sourceVersions }); },
  };
}
