import { randomUUID, createHash } from 'node:crypto';
import { AiTasks } from './ai-tasks.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { publicMessage: message, status, code: `DATASET_${status}` }); };
const active = task => ['running', 'cancelling'].includes(task.status);
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const fingerprint = value => createHash('sha256').update(canonical(value)).digest('hex');
const publicKeys = ['protocolVersion', 'clientRequestId', 'kind', 'answerMode', 'context', 'options'];

/** Independent v2 task facade. No database or datasource service is initialized here. */
export function createSnapshotTasks({ flow, exchange, now, retentionMs, maxCompleted }) {
  const requests = new Map(), metadata = new Map(), retries = new Map(), errors = new Map();
  const tasks = new AiTasks({
    ...(now ? { now } : {}), ...(retentionMs === undefined ? {} : { retentionMs }), ...(maxCompleted === undefined ? {} : { maxCompleted }),
    validate: input => flow.validate(input),
    identify: input => ({ kind: input.kind, questionIds: input.context.questions.map(item => JSON.stringify([input.context.datasetId, item.id])) }),
    async execute(input, signal, report, taskId) {
      try {
        const result = await flow.run(input, signal, report, taskId);
        signal.throwIfAborted();
        return result;
      } catch (error) {
        errors.set(taskId, { code: signal.aborted ? 'TASK_CANCELLED' : error.code || 'AI_EXECUTION_FAILED',
          message: error.publicMessage || (signal.aborted ? 'AI 任务已取消。' : 'AI 任务执行失败，请重试。') });
        throw error;
      } finally { exchange.closeTask(taskId); }
    },
  });
  function clean() {
    tasks._prune();
    for (const [id, value] of metadata) if (!tasks.tasks.has(id)) {
      metadata.delete(id); errors.delete(id); exchange.forget(id); flow.forget?.(id);
      if (requests.get(value.clientRequestId)?.taskId === id) requests.delete(value.clientRequestId);
    }
    for (const [id, child] of retries) if (!metadata.has(id) || !metadata.has(child)) retries.delete(id);
  }
  function view(task) {
    const meta = metadata.get(task.taskId);
    return { ...task, clientRequestId: meta.clientRequestId, questionIds: [...meta.questionIds],
      pendingQueries: active(task) ? exchange.pending(task.taskId) : [],
      progress: { ...task.progress, ...(!active(task) ? { phase: 'finished' } : {}) },
      error: task.error ? errors.get(task.taskId) || { code: 'AI_EXECUTION_FAILED', message: task.error.message } : null };
  }
  function create(input) {
    const task = tasks.start(input);
    metadata.set(task.taskId, { clientRequestId: input.clientRequestId, questionIds: input.context.questions.map(item => item.id) });
    requests.set(input.clientRequestId, { taskId: task.taskId, fingerprint: fingerprint(input) });
    return view(task);
  }
  return {
    start(input) {
      clean();
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !publicKeys.includes(key))) fail('AI 任务参数无效。');
      if (typeof input.clientRequestId !== 'string' || !input.clientRequestId.trim() || input.clientRequestId.length > 128) fail('请求标识无效。');
      const previous = requests.get(input.clientRequestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint(input)) fail('请求标识已用于不同参数。', 409);
        return view(tasks.get(previous.taskId));
      }
      return create(input);
    },
    get(id) { clean(); return view(tasks.get(id)); },
    cancel(id) { clean(); return view(tasks.cancel(id)); },
    retry(id) {
      clean();
      const old = tasks.get(id);
      if (!['failed', 'cancelled'].includes(old.status)) fail('仅失败或取消的任务可以重试。', 409);
      const child = retries.get(id);
      if (child) return view(tasks.get(child));
      const input = flow.retry(id, tasks.retryInput(id));
      input.clientRequestId = randomUUID();
      const task = create(input);
      retries.set(id, task.taskId);
      return task;
    },
    accept(id, input) { clean(); tasks.get(id); return exchange.accept(id, input); },
    async close() { await tasks.close(); exchange.close(); metadata.clear(); requests.clear(); retries.clear(); errors.clear(); },
  };
}
