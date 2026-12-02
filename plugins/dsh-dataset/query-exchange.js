import { randomUUID } from 'node:crypto';

const failure = (message, status = 400, code = `DATASET_${status}`) => Object.assign(new Error(message), { publicMessage: message, status, code });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => JSON.stringify(value, (_key, item) => object(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const text = value => typeof value === 'string' && value.length > 0;

/** SQL stays in the Web backend; only task-scoped requests and results cross this boundary. */
export class QueryExchange {
  constructor({ waitTimeoutMs = 120000 } = {}) {
    this.waitTimeoutMs = waitTimeoutMs;
    this.tasks = new Map();
    this.closed = false;
  }

  request(taskId, request, { signal, tables, onChange = () => {} } = {}) {
    if (this.closed) throw failure('查询交换服务已关闭。', 503);
    signal?.throwIfAborted();
    let task = this.tasks.get(taskId);
    if (!task) { task = { closed: false, entries: new Map() }; this.tasks.set(taskId, task); }
    if (task.closed) throw failure('AI 任务已结束。', 409);
    if (!['sample', 'answer'].includes(request?.purpose) || !text(request.sourceId) || !text(request.sql) ||
        !Number.isSafeInteger(request.connectionVersion) || request.connectionVersion < 0 ||
        !Number.isSafeInteger(request.maxRows) || request.maxRows < 1 || request.maxRows > 200 ||
        !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 45000 ||
        (request.purpose === 'answer' && !text(request.itemId)) ||
        (request.purpose === 'sample' && !tables?.some(table => table.tableId === request.tableId)) ||
        !Array.isArray(tables) || !tables.length) throw failure('查询请求格式无效。');
    const queryRequestId = randomUUID();
    const view = { ...structuredClone(request), queryRequestId };
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const entry = { view, tables: structuredClone(tables), state: 'pending', resolve, reject, onChange };
    task.entries.set(queryRequestId, entry);
    const abort = () => this._settle(entry, failure('查询已取消。', 409, 'QUERY_CANCELLED'));
    const timer = setTimeout(() => this._settle(entry, failure('等待 Web 查询结果超时。', 408, 'QUERY_RESULT_TIMEOUT')), this.waitTimeoutMs);
    entry.cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    signal?.addEventListener('abort', abort, { once: true });
    onChange();
    return promise;
  }

  _settle(entry, error, result, receipt) {
    if (entry.state !== 'pending') return;
    entry.state = receipt ? 'accepted' : 'closed';
    entry.receipt = receipt;
    entry.cleanup();
    if (error) entry.reject(error); else entry.resolve(result);
    entry.onChange();
  }

  pending(taskId) {
    const task = this.tasks.get(taskId);
    if (!task || task.closed) return [];
    return [...task.entries.values()].filter(entry => entry.state === 'pending').map(entry => structuredClone(entry.view));
  }

  accept(taskId, input) {
    if (!keys(input, ['queryRequestId', 'status', 'connectionVersion', 'result', 'error']) || !text(input.queryRequestId)) throw failure('查询结果格式无效。');
    const task = this.tasks.get(taskId), entry = task?.entries.get(input.queryRequestId);
    if (!entry) throw failure('查询请求不属于本任务或已过期。', 404);
    const receipt = canonical(input);
    if (entry.receipt) {
      if (receipt !== entry.receipt) throw failure('同一查询不能提交不同结果。', 409);
      return { accepted: true, queryRequestId: input.queryRequestId };
    }
    if (task.closed || entry.state !== 'pending') throw failure('查询请求已结束。', 409);
    let result, error;
    if (input.status === 'failed') {
      if (input.result !== undefined || input.connectionVersion !== undefined || !keys(input.error, ['code', 'message']) ||
          !text(input.error.code) || input.error.code.length > 100 || !text(input.error.message) || input.error.message.length > 1000) throw failure('查询错误格式无效。');
      error = failure(input.error.message, 422, input.error.code);
    } else if (input.status === 'succeeded') {
      if (input.error !== undefined || input.connectionVersion !== entry.view.connectionVersion) throw failure('数据源版本不一致。', 409);
      const value = input.result;
      if (!keys(value, ['columns', 'rows', 'rowCount', 'truncated', 'tables']) ||
          !Array.isArray(value.columns) || !value.columns.every(column => typeof column === 'string') ||
          !Array.isArray(value.rows) || value.rows.length > entry.view.maxRows ||
          !value.rows.every(row => Array.isArray(row) && row.length === value.columns.length) ||
          value.rowCount !== value.rows.length || typeof value.truncated !== 'boolean' ||
          !Array.isArray(value.tables) || !value.tables.length) throw failure('查询结果格式无效。');
      const used = new Set();
      for (const table of value.tables) {
        if (!keys(table, ['tableId', 'structureHash']) || used.has(table.tableId) ||
            !entry.tables.some(known => known.tableId === table.tableId && known.structureHash === table.structureHash)) throw failure('查询表结构与任务快照不一致。', 409);
        used.add(table.tableId);
      }
      if (entry.view.purpose === 'sample' && (used.size !== 1 || !used.has(entry.view.tableId))) throw failure('样本未来自指定表。', 409);
      result = { ...structuredClone(value), queryRequestId: input.queryRequestId, connectionVersion: input.connectionVersion };
    } else throw failure('查询结果状态无效。');
    this._settle(entry, error, result, receipt);
    return { accepted: true, queryRequestId: input.queryRequestId };
  }

  closeTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) return;
    task.closed = true;
    for (const entry of task.entries.values()) this._settle(entry, failure('AI 任务已结束。', 409, 'QUERY_CANCELLED'));
  }

  forget(taskId) { this.closeTask(taskId); this.tasks.delete(taskId); }
  close() { this.closed = true; for (const id of this.tasks.keys()) this.forget(id); }
}
