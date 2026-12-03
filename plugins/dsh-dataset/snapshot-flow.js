import { randomUUID } from 'node:crypto';
import { validateSnapshot, fail } from './snapshot-input.js';
import { buildSnapshotPrompt } from './snapshot-prompts.js';

const PAGE_SIZE = 20;
const normalize = value => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const text = (value, max, label) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${label}为空或超出长度限制。`);
  return value.trim();
};
const pending = item => item.state !== 'completed' && !item.answer && !item.error;
const checked = signal => signal?.throwIfAborted();
const original = input => { const copy = structuredClone(input); delete copy.retryToken; return copy; };
const snapshotKey = input => JSON.stringify({ ...original(input), clientRequestId: undefined });

export function buildSnapshotReadResult({ catalog, run, references, planned, items = [] }, cursor = 0) {
  const pages = Math.ceil(catalog.tables.length / PAGE_SIZE);
  return structuredClone({ source: { id: catalog.sourceId, sourceId: catalog.sourceId, name: catalog.name, engine: catalog.engine, connectionVersion: catalog.connectionVersion },
    questions: cursor === 0 ? references : [], existingQuestions: cursor === 0 ? [...run.input.context.existingQuestions, ...run.input.context.questions.map(item => item.question), ...run.candidates.map(item => item.question)] : [],
    items: cursor === 0 && planned ? items : [], remainingCandidates: (run.input.options?.maxCandidates ?? 10) - run.candidates.length,
    tables: catalog.tables.slice(cursor * PAGE_SIZE, (cursor + 1) * PAGE_SIZE), nextCursor: cursor + 1 < pages ? cursor + 1 : null });
}

export class SnapshotFlow {
  constructor({ bridge, exchange, cwd, timeoutMs = 30 * 60 * 1000 }) {
    Object.assign(this, { bridge, exchange, cwd, timeoutMs });
    this.sessions = new Map();
    this.active = new Map();
    this.failures = new Map();
    this.retries = new Map();
    this.closed = false;
  }

  validate(input) {
    validateSnapshot(input);
    if (input.retryToken !== undefined) {
      const seed = this.retries.get(input.retryToken);
      if (!seed || snapshotKey(input) !== snapshotKey(seed.input)) fail('重试结果已失效或快照已变化。', 409, 'RETRY_CONFLICT');
    }
  }

  _visible(run) {
    return structuredClone({ datasetId: run.input.context.datasetId, revision: run.input.context.revision,
      sources: run.input.context.sources.map(({ sourceId, connectionVersion }) => ({ sourceId, connectionVersion })),
      updates: run.updates, candidates: run.candidates, reason: run.reason });
  }

  _publish(operation) {
    const run = operation.run ?? operation;
    const items = [...run.updates, ...run.candidates];
    const success = items.filter(item => item.state === 'completed').length;
    const failed = items.filter(item => item.state === 'failed').length;
    run.report({ sessionId: operation.sessionId, sessions: [...run.sessionIds], result: this._visible(run),
      progress: { phase: operation.phase, currentItemId: run.currentItemId, completed: success + failed, total: run.plansRemaining ? null : items.length, success, failed } });
  }

  async run(input, parentSignal, report = () => {}, taskId = randomUUID()) {
    if (this.closed) fail('快照任务服务已关闭。', 503, 'SERVICE_CLOSED');
    this.validate(input);
    if (this.active.has(taskId)) fail('任务已在运行。', 409, 'TASK_CONFLICT');
    const seed = input.retryToken ? this.retries.get(input.retryToken) : null;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, ...(parentSignal ? [parentSignal] : []), AbortSignal.timeout(this.timeoutMs)]);
    const snapshot = original(input);
    const run = { input: snapshot, signal, report, taskId, controller, sessionIds: [], currentItemId: null, reason: seed?.result?.reason ?? '',
      updates: seed?.result ? structuredClone(seed.result.updates) : input.answerMode === 'query'
        ? snapshot.context.questions.map(question => ({ ...question, answer: '', tableIds: [...question.tableIds], state: 'pending', queried: false, queries: [], error: null })) : [],
      candidates: structuredClone(seed?.result?.candidates ?? []), plannedSourceIds: new Set(seed?.plannedSourceIds ?? []), plansRemaining: 0 };
    const retryIds = seed ? new Set([...run.updates, ...run.candidates].filter(item => item.error || (snapshot.answerMode !== 'none' && pending(item))).map(item => item.id)) : null;
    if (retryIds) for (const item of [...run.updates, ...run.candidates]) if (retryIds.has(item.id)) Object.assign(item, { answer: '', state: 'pending', queried: false, queries: [], error: null });
    const sourceIds = [...new Set(snapshot.context.questions.map(question => question.sourceId))];
    const needsPlan = sourceId => snapshot.kind === 'generalize' && !run.plannedSourceIds.has(sourceId);
    const catalogs = snapshot.context.sources.filter(source => sourceIds.includes(source.sourceId) &&
      (!seed || needsPlan(source.sourceId) || [...run.updates, ...run.candidates].some(item => item.sourceId === source.sourceId && retryIds.has(item.id))));
    run.plansRemaining = catalogs.filter(source => needsPlan(source.sourceId)).length;
    this.active.set(taskId, run);
    try {
      checked(signal);
      this._publish({ run, phase: 'reading' });
      for (const catalog of catalogs) {
        checked(signal);
        const operation = { run, catalog, sourceId: catalog.sourceId, signal, phase: 'reading', pages: new Set(), queries: new Map(),
          planned: !needsPlan(catalog.sourceId), busy: false, finished: false, retryIds,
          references: snapshot.context.questions.filter(question => question.sourceId === catalog.sourceId) };
        await this._runGroup(operation);
      }
      checked(signal);
      this.failures.delete(taskId);
      if (input.retryToken) this.retries.delete(input.retryToken);
      this._publish({ run, phase: 'finished' });
      return this._visible(run);
    } catch (error) {
      this.failures.set(taskId, { input: snapshot, result: this._visible(run), plannedSourceIds: [...run.plannedSourceIds] });
      throw error;
    } finally {
      this.active.delete(taskId);
      this.exchange.closeTask(taskId);
    }
  }

  _prompt(operation) {
    const { input } = operation.run;
    return buildSnapshotPrompt({ kind: input.kind, answerMode: input.answerMode, planned: operation.planned, instructions: input.options?.instructions });
  }

  async _runGroup(operation) {
    let resolveDone, rejectDone;
    const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    done.catch(() => {});
    operation.resolve = resolveDone;
    const abort = () => rejectDone(operation.signal.reason ?? new Error('任务已取消。'));
    operation.signal.addEventListener('abort', abort, { once: true });
    try {
      checked(operation.signal);
      const { sessionId } = await this.bridge.create({ cwd: this.cwd });
      operation.sessionId = sessionId;
      if (typeof sessionId !== 'string' || !sessionId || this.sessions.has(sessionId)) fail('AI会话标识无效。', 409);
      this.sessions.set(sessionId, operation);
      operation.run.sessionIds.push(sessionId);
      checked(operation.signal);
      this._publish(operation);
      operation.cleanup = await this.bridge.observe({ sessionId, signal: operation.signal, onEnd: cause => {
        if (!operation.finished) rejectDone(cause || Object.assign(new Error('会话结束但未完成任务。'), { publicMessage: '会话结束但未完成任务，请重试。' }));
      } });
      checked(operation.signal);
      Promise.resolve().then(() => this.bridge.send({ sessionId, requestId: randomUUID(), text: this._prompt(operation), signal: operation.signal })).catch(rejectDone);
      await done;
    } finally {
      operation.signal.removeEventListener('abort', abort);
      if (this.sessions.get(operation.sessionId) === operation) this.sessions.delete(operation.sessionId);
      await operation.cleanup?.().catch(() => {});
      if (!operation.finished && operation.sessionId) await this.bridge.cancel(operation.sessionId).catch(() => {});
    }
  }

  retry(taskId, input) {
    const seed = this.failures.get(taskId);
    if (!seed || this.active.has(taskId)) fail('没有可重试的失败任务。', 409, 'RETRY_CONFLICT');
    if (input && snapshotKey(input) !== snapshotKey(seed.input)) fail('重试快照不能变化。', 409, 'RETRY_CONFLICT');
    const retryToken = randomUUID();
    this.retries.set(retryToken, structuredClone(seed));
    this.retries.get(retryToken).taskId = taskId;
    return { ...structuredClone(seed.input), retryToken };
  }

  forget(taskId) {
    this.failures.delete(taskId);
    for (const [token, seed] of this.retries) if (seed.taskId === taskId) this.retries.delete(token);
  }

  _items(operation) {
    return [...operation.run.updates, ...operation.run.candidates].filter(item => item.sourceId === operation.sourceId && (!operation.retryIds || operation.retryIds.has(item.id)));
  }

  _item(operation, id) {
    const item = this._items(operation).find(value => value.id === id);
    if (!item) fail('问题条目不属于本会话。');
    if (!pending(item)) fail('该条目已完成。');
    return item;
  }

  async _query(operation, input, execution) {
    const { run, catalog } = operation;
    const sample = input.operation === 'sample';
    const table = sample ? catalog.tables.find(value => value.tableId === input.tableId) : null;
    if (sample && !table) fail('样本表不属于本会话目录。');
    const item = sample ? null : this._item(operation, input.itemId);
    if (item && run.currentItemId && run.currentItemId !== item.id) fail('请先用answer或fail-item提交当前题，再查询下一题。', 409);
    const engine = catalog.engine.toLowerCase();
    const quote = name => ['mysql', 'mariadb'].includes(engine) ? `\`${name.replace(/`/gu, '``')}\`` :
      ['sqlserver', 'mssql'].includes(engine) ? `[${name.replace(/\]/gu, ']]')}]` : `"${name.replace(/"/gu, '""')}"`;
    const tableName = table ? [table.schema, table.name].filter(Boolean).map(quote).join('.') : null;
    const sampleSql = ['sqlserver', 'mssql'].includes(engine) ? `SELECT TOP 10 * FROM ${tableName}` :
      `SELECT * FROM ${tableName} ${['oracle', 'db2'].includes(engine) ? 'FETCH FIRST 10 ROWS ONLY' : 'LIMIT 10'}`;
    const sql = sample ? sampleSql : text(input.sql, 50000, 'SQL');
    const signal = execution?.signal ? AbortSignal.any([operation.signal, execution.signal]) : operation.signal;
    if (item) { run.currentItemId = item.id; item.state = 'querying'; }
    operation.phase = 'waiting_query';
    this._publish(operation);
    try {
      const result = await this.exchange.request(run.taskId, { purpose: sample ? 'sample' : 'answer', itemId: item?.id ?? null,
        sourceId: catalog.sourceId, connectionVersion: catalog.connectionVersion, sql, maxRows: sample ? 10 : 200,
        timeoutMs: 45000, tableId: table?.tableId ?? null }, { signal, tables: catalog.tables, onChange: () => this._publish(operation) });
      checked(signal);
      if (result.connectionVersion !== catalog.connectionVersion || !Array.isArray(result.tables) || !result.tables.length ||
          result.tables.some(actual => !catalog.tables.some(known => actual.tableId === known.tableId && actual.structureHash === known.structureHash)) ||
          (sample && (result.tables.length !== 1 || result.tables[0].tableId !== table.tableId))) fail('查询版本或实际表结构与快照不一致。', 409, 'QUERY_CONFLICT');
      if (sample) return { ...result, tableId: table.tableId };
      if (typeof result.queryRequestId !== 'string' || !result.queryRequestId) fail('查询结果缺少凭证ID。', 409, 'QUERY_CONFLICT');
      operation.queries.set(result.queryRequestId, { itemId: item.id, sql, result: structuredClone(result) });
      return structuredClone(result);
    } finally {
      if (item) item.state = 'answering';
      operation.phase = operation.planned ? 'answering' : 'planning';
      if (!operation.signal.aborted) this._publish(operation);
    }
  }

  async task(input, execution) {
    const operation = this.sessions.get(execution?.agent?.session?.id);
    if (!operation || operation.finished) fail('工具仅用于正在运行的快照任务会话。', 409);
    checked(operation.signal); checked(execution?.signal);
    if (operation.busy) fail('请等待当前工具完成。', 409);
    operation.busy = true;
    const { run, catalog } = operation;
    try {
      const kind = input?.operation;
      if (kind === 'read') {
        const cursor = input.cursor ?? 0, pages = Math.ceil(catalog.tables.length / PAGE_SIZE);
        if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= pages) fail('目录游标无效。');
        operation.pages.add(cursor);
        if (operation.pages.size === pages) operation.phase = operation.planned ? 'answering' : 'planning';
        this._publish(operation);
        return buildSnapshotReadResult({ catalog, run, references: operation.references, planned: operation.planned,
          items: operation.planned && cursor === 0 ? this._items(operation).filter(pending) : [] }, cursor);
      }
      if (operation.pages.size !== Math.ceil(catalog.tables.length / PAGE_SIZE)) fail('请先读完全部目录页。');
      if (run.input.answerMode === 'none' && ['sample', 'query', 'answer', 'fail-item'].includes(kind)) fail('纯泛化模式不执行查询或回答。');
      if (kind === 'sample') return await this._query(operation, input, execution);
      if (kind === 'plan') {
        if (run.input.kind === 'answer') fail('查询答案任务不能生成候选。');
        if (operation.planned) fail('候选已确定，不可重复生成。');
        const max = run.input.options?.maxCandidates ?? 10;
        if (!Array.isArray(input.candidates) || input.candidates.length + run.candidates.length > max) fail(`整批候选最多${max}条。`);
        const seen = new Set([...run.input.context.existingQuestions, ...run.input.context.questions.map(item => item.question), ...run.candidates.map(item => item.question)].map(normalize));
        const candidates = input.candidates.map(value => {
          const question = text(value?.question, 2000, '候选问题'), key = normalize(question);
          if (seen.has(key)) fail('候选问题与已有问题或其他候选重复。');
          seen.add(key);
          const tableIds = value.tableIds ?? [];
          if (!Array.isArray(tableIds) || new Set(tableIds).size !== tableIds.length || tableIds.some(id => !catalog.tables.some(table => table.tableId === id))) fail('候选关联表不属于本数据源。');
          return { id: randomUUID(), question, answer: '', origin: 'ai', sourceId: catalog.sourceId, tableIds: [...tableIds],
            state: run.input.answerMode === 'none' ? 'completed' : 'pending', queried: false, error: null, queries: [] };
        });
        const reason = input.reason === undefined ? '' : text(input.reason, 2000, '泛化原因');
        if (!candidates.length && !reason) fail('未生成候选时请说明原因。');
        run.candidates.push(...candidates);
        if (reason) run.reason = [run.reason, reason].filter(Boolean).join('\n');
        operation.planned = true;
        run.plannedSourceIds.add(catalog.sourceId);
        for (const item of candidates) operation.retryIds?.add(item.id);
        run.plansRemaining--;
        operation.phase = 'answering';
        this._publish(operation);
        return { items: structuredClone(this._items(operation)) };
      }
      if (!operation.planned) fail('请先提交候选计划。');
      if (kind === 'query') return await this._query(operation, input, execution);
      if (kind === 'answer') {
        const item = this._item(operation, input.itemId), answer = text(input.answer, 10000, '答案');
        const ids = input.queryIds ?? input.queryRequestIds;
        if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) fail('答案必须引用本条问题的成功查询。');
        const queries = ids.map(id => {
          const query = operation.queries.get(id);
          if (!query || query.itemId !== item.id) fail('查询依据不属于本条问题。');
          return query;
        });
        const tables = new Map();
        for (const query of queries) for (const table of query.result.tables) tables.set(table.tableId, table);
        Object.assign(item, { answer, tableIds: [...new Set([...item.tableIds, ...tables.keys()])], state: 'completed', queried: true, error: null,
          queries: queries.map(({ sql, result }) => ({ queryRequestId: result.queryRequestId, sql, connectionVersion: result.connectionVersion,
            rowCount: result.rowCount, truncated: result.truncated, tables: structuredClone(result.tables) })) });
        if (run.currentItemId === item.id) run.currentItemId = null;
        this._publish(operation);
        return { ok: true };
      }
      if (kind === 'fail-item') {
        const item = this._item(operation, input.itemId);
        item.error = { code: 'ITEM_FAILED', message: text(input.error, 1000, '失败原因') };
        item.state = 'failed';
        if (run.currentItemId === item.id) run.currentItemId = null;
        this._publish(operation);
        return { ok: true };
      }
      if (kind === 'finish') {
        if (run.input.answerMode !== 'none' && this._items(operation).some(pending)) fail('尚有问题未回答或说明失败原因。');
        checked(operation.signal);
        operation.finished = true;
        operation.resolve();
        return { ok: true };
      }
      fail('不支持的快照任务操作。');
    } finally { operation.busy = false; }
  }

  getTool() {
    const string = { type: 'string' };
    return { name: 'question_set_snapshot_task', description: 'Web快照任务：read分页读取结构，sample请求真实样本，plan生成候选，query请求Web只读查询，answer引用本题查询凭证，fail-item记录失败，finish结束。纯泛化禁用查询。',
      parameters: { type: 'object', additionalProperties: false, required: ['operation'], properties: {
        operation: { type: 'string', enum: ['read', 'sample', 'plan', 'query', 'answer', 'fail-item', 'finish'] }, cursor: { type: 'integer', minimum: 0 }, tableId: string,
        candidates: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['question'], properties: { question: string, tableIds: { type: 'array', items: string } } } },
        reason: string, itemId: string, sql: string, answer: string, error: string, queryIds: { type: 'array', items: string }, queryRequestIds: { type: 'array', items: string },
      } }, output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      timeoutMs: 125000, execute: (input, execution) => this.task(input, execution) };
  }

  async close() {
    this.closed = true;
    for (const run of this.active.values()) { run.controller.abort(); this.exchange.closeTask(run.taskId); }
    this.failures.clear();
    this.retries.clear();
    await this.bridge.close();
  }
}
