import { randomUUID } from 'node:crypto';
import { questionPrompt, DEFAULT_PROMPT, ANSWER_PROMPT } from './task-prompts.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { publicMessage: message, status }); };
const text = (value, max, label) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${label}不能为空或超出长度限制。`);
  return value.trim();
};
const normalize = value => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const checked = signal => signal?.throwIfAborted();
const pending = item => !item.answer && !item.error;
const publicQuestion = item => ({ id: item.id, question: item.question, answer: item.answer, origin: item.origin, selected: false, sourceId: item.sourceId, tableIds: [...item.tableIds], queried: item.queried });
const sameQuestion = (a, b) => ['id', 'question', 'answer', 'origin', 'selected', 'sourceId', 'tableIds', 'queried'].every(key => JSON.stringify(a[key]) === JSON.stringify(b[key]));
const PAGE_SIZE = 20;

export class QuestionFlow {
  constructor({ store, query, bridge, cwd, timeoutMs = 30 * 60 * 1000 }) {
    Object.assign(this, { store, query, bridge, cwd, timeoutMs });
    this.sessions = new Map();
    this.drafts = new Map();
    this.proofs = new Map();
    this.retries = new Map();
    this.failures = new Map();
    this.closed = false;
  }

  validate(input) {
    if (!['generalize', 'answer'].includes(input?.kind ?? 'generalize')) fail('问题集任务类型无效。');
    if (!Number.isSafeInteger(input?.revision) || input.revision < 0) fail('题库版本无效。');
    if (!Array.isArray(input.questionIds) || !input.questionIds.length || new Set(input.questionIds).size !== input.questionIds.length) fail('请至少选择一个问题，且不能重复。');
    for (const id of input.questionIds) text(id, 128, '问题 ID');
    if (input.prompt !== undefined) text(input.prompt, 20000, '任务要求');
    if (input.seed !== undefined) fail('不接受客户端重试结果。');
    if (input.retryToken !== undefined && !this.retries.has(input.retryToken)) fail('重试结果已失效。', 409);
  }

  _visible(run) {
    return structuredClone({ updates: run.updates, candidates: run.candidates, reason: run.reason, revision: run.revision, sources: run.sources });
  }

  _publish(operation) {
    const run = operation.run ?? operation;
    const items = [...run.updates, ...run.candidates];
    const success = items.filter(item => !!item.answer && !item.error).length;
    const failed = items.filter(item => !!item.error).length;
    run.report({ sessionId: operation.sessionId, sessions: [...run.sessionIds], result: this._visible(run), progress: {
      phase: operation.phase, completed: success + failed, total: run.plansRemaining ? null : items.length, success, failed,
    } });
  }

  async run(input, parentSignal, report = () => {}, taskId = randomUUID()) {
    if (this.closed) fail('问题集服务已关闭。', 503);
    this.validate(input);
    const seed = input.retryToken ? this.retries.get(input.retryToken) : null;
    if (seed && (seed.input.revision !== input.revision || seed.input.kind !== (input.kind ?? 'generalize') || JSON.stringify(seed.input.questionIds) !== JSON.stringify(input.questionIds))) fail('重试参数已变化。', 409);
    const signal = AbortSignal.any([...(parentSignal ? [parentSignal] : []), AbortSignal.timeout(this.timeoutMs)]);
    let context;
    try {
    checked(signal);
    const current = await this.store.load();
    if (current.revision !== input.revision) fail('题库已更新，请刷新后重试。', 409);
    const references = input.questionIds.map(id => {
      const item = current.questions.find(question => question.id === id);
      if (!item) fail('所选问题已删除，请刷新后重试。', 409);
      if (!item.sourceId) fail('请先为所选问题指定数据源。');
      return item;
    });
    const kind = input.kind ?? 'generalize';
    const run = {
      revision: current.revision, all: structuredClone(current.questions), kind, signal, report, taskId, sessionIds: [], reason: seed?.result.reason ?? '',
      prompt: seed?.input.prompt ?? input.prompt ?? (kind === 'answer' ? ANSWER_PROMPT : DEFAULT_PROMPT), sources: structuredClone(seed?.result.sources ?? []),
      updates: seed ? structuredClone(seed.result.updates) : references.filter(item => kind === 'answer' || !item.answer.trim()).map(item => ({ ...publicQuestion(item), answer: '', queried: false, error: null, queries: [] })),
      candidates: seed ? structuredClone(seed.result.candidates) : [], plansRemaining: 0,
      plannedSourceIds: new Set(seed?.plannedSourceIds ?? (seed ? seed.result.sources.map(source => source.sourceId) : [])),
    };
    context = run;
    const retryIds = new Set(seed ? [...run.updates, ...run.candidates].filter(item => item.error || pending(item)).map(item => item.id) : []);
    if (seed) for (const item of [...run.updates, ...run.candidates]) if (retryIds.has(item.id)) Object.assign(item, { answer: '', queried: false, error: null, queries: [] });
    const sourceIds = [...new Set(references.map(item => item.sourceId))];
    // Load every directory before starting AI work; all groups share the same revision and global candidate budget.
    for (const sourceId of sourceIds) {
      const catalog = await this.query.schema(sourceId, signal);
      checked(signal);
      if (catalog.sourceId !== sourceId || !catalog.tables.length) fail('该数据源没有已启用的数据表。');
      const expected = seed?.result.sources.find(source => source.sourceId === sourceId);
      if (expected) this._assertCatalog(expected, catalog);
      const index = run.sources.findIndex(source => source.sourceId === sourceId);
      if (index < 0) run.sources.push(structuredClone(catalog)); else run.sources[index] = structuredClone(catalog);
    }
    const needsPlan = sourceId => kind === 'generalize' && !run.plannedSourceIds.has(sourceId);
    const catalogs = run.sources.filter(catalog => !seed || needsPlan(catalog.sourceId) || [...run.updates, ...run.candidates].some(item => item.sourceId === catalog.sourceId && retryIds.has(item.id)));
    run.plansRemaining = catalogs.filter(catalog => needsPlan(catalog.sourceId)).length;
    for (const catalog of catalogs) {
      checked(signal);
      const operation = { run, catalog, sourceId: catalog.sourceId, signal, phase: 'reading', pages: new Set(), queries: new Map(), planned: !needsPlan(catalog.sourceId), busy: false, finished: false,
        references: references.filter(item => item.sourceId === catalog.sourceId), retryIds: seed ? retryIds : null };
      await this._runGroup(operation);
    }
    checked(signal);
    const result = this._visible(run);
    this.drafts.set(taskId, { state: 'ready', input: { kind, revision: input.revision, questionIds: [...input.questionIds], prompt: run.prompt }, result, all: run.all });
    if (seed) {
      for (const id of new Set([seed.taskId, ...(seed.retireTaskIds ?? [])])) this.retire(id);
      this.retries.delete(input.retryToken);
    }
    this.failures.delete(taskId);
    this._publish({ ...run, phase: 'done' });
    return result;
    } catch (error) {
      const original = { kind: input.kind ?? 'generalize', revision: input.revision, questionIds: [...input.questionIds], ...(input.prompt === undefined ? {} : { prompt: input.prompt }) };
      this.failures.set(taskId, {
        input: seed?.input ?? original,
        result: context ? this._visible(context) : seed?.result,
        plannedSourceIds: context ? [...context.plannedSourceIds] : seed?.plannedSourceIds,
        retireTaskIds: seed ? [...new Set([seed.taskId, ...(seed.retireTaskIds ?? [])])] : [],
      });
      throw error;
    }
  }

  async _runGroup(operation) {
    const { run, signal } = operation;
    let resolveDone, rejectDone;
    const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    done.catch(() => {});
    operation.resolve = resolveDone;
    const abort = () => rejectDone(Object.assign(new Error('问题集任务已取消或超时。'), { publicMessage: '问题集任务已取消或超时。' }));
    signal.addEventListener('abort', abort, { once: true });
    try {
      const { sessionId } = await this.bridge.create({ cwd: this.cwd });
      operation.sessionId = sessionId;
      if (typeof sessionId !== 'string' || !sessionId || this.sessions.has(sessionId)) fail('AI 会话标识无效。', 409);
      this.sessions.set(sessionId, operation);
      run.sessionIds.push(sessionId);
      checked(signal);
      this._publish(operation);
      operation.cleanup = await this.bridge.observe({ sessionId, signal, onEnd: cause => {
        if (!operation.finished) rejectDone(cause || Object.assign(new Error('会话结束但未完成问题处理。'), { publicMessage: '会话结束但未完成问题处理，请重试。' }));
      } });
      checked(signal);
      Promise.resolve().then(() => this.bridge.send({ sessionId, requestId: randomUUID(), text: questionPrompt({ kind: run.kind, retry: !!operation.retryIds && operation.planned, prompt: run.prompt }), signal })).catch(rejectDone);
      await done;
    } finally {
      signal.removeEventListener('abort', abort);
      if (this.sessions.get(operation.sessionId) === operation) this.sessions.delete(operation.sessionId);
      await operation.cleanup?.().catch(() => {});
      if (!operation.finished && operation.sessionId) await this.bridge.cancel(operation.sessionId).catch(() => {});
    }
  }

  _assertCatalog(expected, actual, tableIds) {
    if (!expected || actual.sourceId !== expected.sourceId || actual.connectionVersion !== expected.connectionVersion) fail('数据源连接已变化，请重新查询。', 409);
    const tables = tableIds ? expected.tables.filter(table => tableIds.includes(table.tableId)) : expected.tables;
    if (tables.some(table => !actual.tables.some(current => current.tableId === table.tableId && current.structureHash === table.structureHash)) || (!tableIds && actual.tables.length !== expected.tables.length)) fail('数据表结构已变化，请重新查询。', 409);
  }

  retry(taskId, fallbackInput) {
    const draft = this.drafts.get(taskId);
    const failed = this.failures.get(taskId);
    if (draft && draft.state !== 'ready') fail('候选结果已保存、丢弃或失效。', 409);
    if (draft && ![...draft.result.updates, ...draft.result.candidates].some(item => item.error)) fail('没有需要重试的失败项。');
    const context = draft ?? failed;
    if (!context?.result) {
      const input = context?.input ?? fallbackInput;
      if (!input) fail('没有可重试的任务。', 409);
      this.validate(input);
      return structuredClone(input);
    }
    const retryToken = randomUUID();
    this.retries.set(retryToken, { taskId, input: structuredClone(context.input), result: structuredClone(context.result),
      plannedSourceIds: context.plannedSourceIds ?? context.result.sources.map(source => source.sourceId), retireTaskIds: context.retireTaskIds ?? [] });
    return { ...structuredClone(context.input), retryToken };
  }

  prune(taskIds) {
    const kept = new Set(taskIds);
    for (const id of this.drafts.keys()) if (!kept.has(id)) { this._invalidate(id); this.drafts.delete(id); }
    for (const id of this.failures.keys()) if (!kept.has(id)) { this._invalidate(id); this.failures.delete(id); }
  }

  _invalidate(taskId) {
    for (const [id, proof] of this.proofs) if (proof.taskId === taskId) this.proofs.delete(id);
    for (const [id, retry] of this.retries) if (retry.taskId === taskId) this.retries.delete(id);
  }

  retire(taskId) {
    const draft = this.drafts.get(taskId);
    if (draft?.state === 'ready') draft.state = 'superseded';
    this.failures.delete(taskId);
    // Retire only after a successful replacement so failed retries keep prior results.
    // Keep snapshots owned by an active retry until that run has consumed them.
    for (const [id, proof] of this.proofs) if (proof.taskId === taskId) this.proofs.delete(id);
  }

  async _checkDraft(draft, approved) {
    const current = await this.store.load();
    if (current.revision !== draft.input.revision) fail('题库已更新，请刷新后重试。', 409);
    for (const sourceId of new Set(approved.map(item => item.sourceId))) {
      const ids = [...new Set(approved.filter(item => item.sourceId === sourceId).flatMap(item => item.tableIds))];
      this._assertCatalog(draft.result.sources.find(source => source.sourceId === sourceId), await this.query.schema(sourceId), ids);
    }
    return current;
  }

  async apply({ taskId, candidateIds = [], updateIds = [] }) {
    const draft = this.drafts.get(taskId);
    if (!draft || draft.state !== 'ready') fail('结果已保存、丢弃或失效。', 409);
    const select = (items, ids) => {
      if (!Array.isArray(ids) || new Set(ids).size !== ids.length) fail('应用选择无效。');
      return ids.map(id => {
        const item = items.find(value => value.id === id);
        if (!item || !item.answer || item.error || !item.queried || !item.tableIds.length || !item.queries?.length) fail('只能应用成功查询并生成答案的条目。');
        return publicQuestion(item);
      });
    };
    const updates = select(draft.result.updates, updateIds), candidates = select(draft.result.candidates, candidateIds);
    const approved = [...updates, ...candidates];
    if (!approved.length) fail('请至少选择一个有效结果。');
    const current = await this._checkDraft(draft, approved);
    const byId = new Map(updates.map(item => [item.id, item]));
    const questions = [...current.questions.map(item => byId.get(item.id) ?? publicQuestion(item)), ...candidates];
    const proofId = randomUUID();
    this.proofs.set(proofId, { taskId, approved: structuredClone(approved), revision: current.revision });
    return structuredClone({ revision: current.revision, questions, proofId });
  }

  async save({ revision, questions, proofId } = {}) {
    let proof, draft;
    if (proofId !== undefined) {
      proof = this.proofs.get(proofId);
      draft = proof && this.drafts.get(proof.taskId);
      if (!proof || !draft || draft.state !== 'ready' || proof.revision !== revision) fail('查询结果凭证已失效，请重新应用。', 409);
      if (!Array.isArray(questions)) fail('题库必须是问题数组。');
      for (const approved of proof.approved) {
        const value = questions.find(item => item.id === approved.id);
        if (value && !sameQuestion(value, approved)) fail('查询结果与服务端凭证不一致，请重新应用。', 409);
      }
      await this._checkDraft(draft, proof.approved.filter(item => questions.some(value => value.id === item.id)));
    }
    const approved = proof?.approved.filter(item => questions.some(value => value.id === item.id)) ?? [];
    const sourceVersions = draft ? [...new Set(approved.map(item => item.sourceId))].map(sourceId => ({
      sourceId, connectionVersion: draft.result.sources.find(source => source.sourceId === sourceId).connectionVersion,
    })) : [];
    const result = await this.store.save({ revision, questions }, { approvedQuestions: approved, sourceVersions });
    if (proof) { draft.state = 'saved'; this._invalidate(proof.taskId); }
    return result;
  }

  discard(taskId) {
    const draft = this.drafts.get(taskId);
    if (draft && draft.state !== 'ready') fail('结果已保存、丢弃或失效。', 409);
    if (draft) draft.state = 'discarded'; else this.drafts.set(taskId, { state: 'discarded' });
    this.failures.delete(taskId);
    this._invalidate(taskId);
    return { ok: true };
  }

  _items(operation) {
    return [...operation.run.updates, ...operation.run.candidates].filter(item => item.sourceId === operation.sourceId && (!operation.retryIds || operation.retryIds.has(item.id) || pending(item)));
  }

  _item(operation, id) {
    const item = this._items(operation).find(item => item.id === id);
    if (!item) fail('问题条目不属于本会话。');
    return item;
  }

  async task(input, execution) {
    const operation = this.sessions.get(execution?.agent?.session?.id);
    if (!operation || operation.finished) fail('工具仅用于正在运行的问题集会话。', 409);
    checked(operation.signal); checked(execution?.signal);
    if (operation.busy) fail('请等待当前问题集工具完成后再调用。', 409);
    operation.busy = true;
    const { run } = operation;
    try {
      const kind = input?.operation;
      if (kind === 'read') {
        const cursor = input.cursor ?? 0, pageCount = Math.ceil(operation.catalog.tables.length / PAGE_SIZE);
        if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= pageCount) fail('目录游标无效。');
        operation.pages.add(cursor);
        if (operation.pages.size === pageCount) operation.phase = operation.planned ? 'answering' : 'planning';
        this._publish(operation);
        return structuredClone({ source: { id: operation.sourceId, name: operation.catalog.name, engine: operation.catalog.engine },
          questions: cursor === 0 ? operation.references.map(publicQuestion) : [], existingQuestions: cursor === 0 ? [...run.all, ...run.candidates].map(item => item.question) : [],
          items: cursor === 0 && operation.planned ? this._items(operation).filter(pending) : [], remainingCandidates: 20 - run.candidates.length,
          tables: operation.catalog.tables.slice(cursor * PAGE_SIZE, (cursor + 1) * PAGE_SIZE), nextCursor: cursor + 1 < pageCount ? cursor + 1 : null });
      }
      if (operation.pages.size !== Math.ceil(operation.catalog.tables.length / PAGE_SIZE)) fail('请先读完全部目录页。');
      if (kind === 'sample') {
        const table = operation.catalog.tables.find(table => table.tableId === input.tableId);
        if (!table) fail('样本表不属于本会话目录。');
        const engine = operation.catalog.engine.toLowerCase();
        const quote = name => engine === 'mysql' || engine === 'mariadb'
          ? `\`${name.replace(/`/gu, '``')}\`` : `"${name.replace(/"/gu, '""')}"`;
        const name = [table.schema, table.name].filter(value => value !== '').map(quote).join('.');
        const sql = `SELECT * FROM ${name} ${engine === 'oracle' ? 'FETCH FIRST 10 ROWS ONLY' : 'LIMIT 10'}`;
        const signal = execution?.signal ? AbortSignal.any([operation.signal, execution.signal]) : operation.signal;
        const result = await this.query.query(operation.sourceId, sql, signal, { connectionVersion: operation.catalog.connectionVersion });
        checked(signal);
        if (result.connectionVersion !== operation.catalog.connectionVersion) fail('数据源连接已变化，请重新发起任务。', 409);
        if (!result.tables?.some(value => value.tableId === table.tableId && value.structureHash === table.structureHash)) fail('样本表结构与目录不一致。', 409);
        const rows = result.rows.slice(0, 10);
        return { tableId: table.tableId, columns: result.columns, rows, rowCount: rows.length, truncated: result.truncated || result.rows.length > 10, connectionVersion: result.connectionVersion };
      }
      if (kind === 'plan') {
        if (run.kind === 'answer') fail('查询答案任务不能生成候选问题。');
        if (operation.planned) fail('本次候选已确定，不可重复生成。');
        if (!Array.isArray(input.candidates) || input.candidates.length + run.candidates.length > 20) fail('整批候选最多20条。');
        const seen = new Set([...run.all, ...run.candidates].map(item => normalize(item.question)));
        const candidates = input.candidates.map(item => {
          const question = text(item?.question ?? item?.text, 2000, '候选问题'), key = normalize(question);
          if (seen.has(key)) fail('候选问题与已有问题或其他候选重复。');
          seen.add(key);
          return { id: randomUUID(), question, answer: '', origin: 'ai', selected: false, sourceId: operation.sourceId, tableIds: [], queried: false, error: null, queries: [] };
        });
        const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 2000) : '';
        if (!candidates.length && !reason) fail('未生成候选时请说明原因。');
        run.candidates.push(...candidates);
        if (reason) run.reason = [run.reason, reason].filter(Boolean).join('\n');
        operation.planned = true;
        run.plannedSourceIds.add(operation.sourceId);
        for (const candidate of candidates) operation.retryIds?.add(candidate.id);
        run.plansRemaining--;
        operation.phase = 'answering';
        this._publish(operation);
        return { items: structuredClone(this._items(operation)) };
      }
      if (!operation.planned) fail('请先提交候选问题计划。');
      if (kind === 'query') {
        const item = this._item(operation, input.itemId);
        if (!pending(item)) fail('该条目已完成。');
        const sql = text(input.sql, 50000, 'SQL');
        const signal = execution?.signal ? AbortSignal.any([operation.signal, execution.signal]) : operation.signal;
        const result = await this.query.query(operation.sourceId, sql, signal, { connectionVersion: operation.catalog.connectionVersion });
        checked(signal);
        if (result.connectionVersion !== operation.catalog.connectionVersion) fail('数据源连接已变化，请重新发起任务。', 409);
        if (!Array.isArray(result.tables) || !result.tables.length) fail('查询未返回真实关联表。', 409);
        for (const table of result.tables) {
          if (!operation.catalog.tables.some(known => known.tableId === table.tableId && known.structureHash === table.structureHash)) fail('查询表结构与目录不一致。', 409);
        }
        const queryId = randomUUID();
        operation.queries.set(queryId, { queryId, itemId: item.id, sql, result: structuredClone(result) });
        return { ...result, queryId };
      }
      if (kind === 'answer') {
        const item = this._item(operation, input.itemId);
        if (!pending(item)) fail('该条目已完成。');
        const answer = text(input.answer, 10000, '答案');
        if (!Array.isArray(input.queryIds) || !input.queryIds.length || new Set(input.queryIds).size !== input.queryIds.length) fail('答案必须引用本条问题的成功查询。');
        const queries = input.queryIds.map(id => {
          const query = operation.queries.get(id);
          if (!query || query.itemId !== item.id) fail('查询依据不属于本条问题。');
          return query;
        });
        const tables = new Map();
        for (const query of queries) for (const table of query.result.tables) tables.set(table.tableId, table);
        Object.assign(item, { answer, tableIds: [...new Set([...item.tableIds, ...tables.keys()])], queried: true, error: null,
          queries: queries.map(({ queryId, sql, result }) => ({ queryId, sql, sourceId: operation.sourceId, connectionVersion: result.connectionVersion, rowCount: result.rowCount, truncated: result.truncated, tables: result.tables })) });
        this._publish(operation);
        return { ok: true };
      }
      if (kind === 'fail-item') {
        const item = this._item(operation, input.itemId);
        if (!pending(item)) fail('该条目已完成。');
        item.error = text(input.error, 1000, '失败原因');
        this._publish(operation);
        return { ok: true };
      }
      if (kind === 'finish') {
        if (this._items(operation).some(pending)) fail('尚有问题未查询回答或说明失败原因。');
        checked(operation.signal);
        operation.finished = true;
        operation.resolve();
        return { ok: true, draftReady: true, saved: false };
      }
      fail('不支持的问题集操作。');
    } finally { operation.busy = false; }
  }

  getTool() {
    const string = { type: 'string' };
    return {
      name: 'question_set_task',
      description: '问题集后台任务：read读取真实结构，sample读取相关表最多10行真实样本，泛化用plan，query按问题执行真实只读SQL，answer引用查询结果，fail-item记录失败，finish结束。',
      parameters: { type: 'object', additionalProperties: false, required: ['operation'], properties: {
        operation: { type: 'string', enum: ['read', 'sample', 'plan', 'query', 'answer', 'fail-item', 'finish'] }, cursor: { type: 'integer', minimum: 0 }, tableId: string,
        candidates: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['question'], properties: { question: string } } },
        reason: string, itemId: string, sql: string, answer: string, error: string, queryIds: { type: 'array', items: string },
      } },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      timeoutMs: 65000, execute: (input, execution) => this.task(input, execution),
    };
  }

  async close() { this.closed = true; this.drafts.clear(); this.proofs.clear(); this.retries.clear(); this.failures.clear(); await this.bridge.close(); }
}
