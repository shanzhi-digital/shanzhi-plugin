import { DEFAULT_PROMPT, ANSWER_PROMPT } from './task-prompts.js';
import { createSnapshotPromptCatalogue } from './snapshot-prompt-catalogue.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { publicMessage: message, status }); };
const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

function route(path, methods, handler, match) {
  return { path, methods, ...(match ? { match } : {}), requestBody: 'buffered', maxBodyBytes: 1048576,
    async fetch(request) {
      try {
        if (!methods.includes(request.method)) return json({ code: 'METHOD_NOT_ALLOWED', error: '请求方法不支持。' }, 405);
        let input = {};
        if (['POST', 'PUT'].includes(request.method)) {
          if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return json({ code: 'UNSUPPORTED_MEDIA_TYPE', error: '请使用 JSON 提交。' }, 415);
          const body = await request.text();
          if (Buffer.byteLength(body) > 1048576) fail('提交内容过长。', 413);
          try { input = JSON.parse(body); } catch { fail('JSON 格式无效。'); }
          if (!input || typeof input !== 'object' || Array.isArray(input)) fail('请求格式无效。');
        }
        request.signal.throwIfAborted();
        return json(await handler(input, request), request.method === 'POST' && /(?:ai-tasks|retry)$/.test(new URL(request.url).pathname) ? 202 : 200);
      } catch (error) {
        const status = [400, 401, 403, 404, 409, 413, 429, 503].includes(error.status) ? error.status : 500;
        const message = error.publicMessage || '数据集操作失败，请检查服务配置后重试。';
        return json({ code: error.code || `DATASET_${status}`, error: message, message,
          ...(typeof error.taskId === 'string' ? { taskId: error.taskId } : {}) }, status);
      }
    },
  };
}

function actions({ tasks, flow, settings }) {
  const clean = () => { tasks._prune(); flow.prune(tasks.tasks.keys()); };
  const view = task => task ? { ...task, resultState: flow.drafts.get(task.taskId)?.state ?? 'ready' } : null;
  return {
    get(id) { clean(); return { task: view(id ? tasks.get(id) : tasks.latest()) }; },
    async start(input) {
      clean();
      if (Object.keys(input).some(key => !['kind', 'revision', 'questionIds'].includes(key))) fail('AI 任务参数无效。');
      const kind = input.kind ?? 'generalize';
      if (!['generalize', 'answer'].includes(kind)) fail('AI 任务类型无效。');
      const prompt = kind === 'answer' ? ANSWER_PROMPT : settings ? (await settings.get()).prompt : DEFAULT_PROMPT;
      return { task: view(tasks.start({ ...input, kind, prompt })) };
    },
    cancel(id) { clean(); return { task: view(tasks.cancel(id)) }; },
    retry(id) {
      clean();
      if (!['succeeded', 'failed', 'cancelled'].includes(tasks.get(id).status)) fail('请等待任务处理结束。', 409);
      const input = flow.retry(id, tasks.retryInput(id)), task = tasks.start(input);
      return { task: view(task) };
    },
    apply(input) {
      clean();
      if (tasks.get(input.taskId).status !== 'succeeded') fail('请等待任务处理结束。', 409);
      return flow.apply(input);
    },
    discard(id) {
      clean();
      if (['running', 'cancelling'].includes(tasks.get(id).status)) fail('请先取消任务并等待结束。', 409);
      return flow.discard(id);
    },
  };
}

/** Host-only routes. Business reads and writes are never registered on HTTP. */
export function createRoutes({ store, query, flow, tasks, settings }) {
  const ai = actions({ tasks, flow, settings });
  const definitions = [
    ['prompt-settings', ['GET', 'POST'], (input, req) => req.method === 'GET' ? settings.get() : settings.save(input)],
    ['questions', ['GET'], () => store.load()],
    ['sources', ['GET'], async () => ({ items: await query.sources() })],
    ['schema', ['GET'], (_input, req) => {
      const sourceId = new URL(req.url).searchParams.get('sourceId');
      if (!sourceId) fail('请选择数据源。');
      return query.schema(sourceId, req.signal);
    }],
    ['save', ['PUT'], input => flow.save(input)],
    ['ai-tasks', ['GET', 'POST'], (input, req) => req.method === 'POST' ? ai.start(input) : ai.get(new URL(req.url).searchParams.get('taskId'))],
    ['ai-tasks/cancel', ['POST'], input => ai.cancel(input.taskId)],
    ['ai-tasks/retry', ['POST'], input => ai.retry(input.taskId)],
    ['results-apply', ['POST'], input => ai.apply(input)],
    ['results-discard', ['POST'], input => ai.discard(input.taskId)],
  ];
  return definitions.map(([path, methods, handler]) => route(`/api/question-set/${path}`, methods, handler));
}

/** Read-only built-in definitions; no task or datasource service is initialized. */
export function createPromptCatalogueRoute() {
  return route('/api/dataset/v2/prompt-catalogue', ['GET'], () => createSnapshotPromptCatalogue());
}

/** Snapshot-only operations never read the legacy store or query service. */
export function createV2AiRoutes({ tasks }) {
  const prefix = '/api/dataset/v2/ai-tasks';
  const pattern = /^\/api\/dataset\/v2\/ai-tasks\/([a-zA-Z0-9-]{1,128})(?:\/(query-results|cancel|retry))?$/;
  const id = req => pattern.exec(new URL(req.url).pathname)?.[1] || fail('任务标识无效。');
  const empty = input => { if (Object.keys(input).length) fail('请求体必须为空对象。'); };
  return [
    route(prefix, ['POST'], async input => ({ task: await tasks.start(input) })),
    route(`${prefix}/:taskId`, ['GET'], async (_input, req) => ({ task: await tasks.get(id(req)) }), path => pattern.test(path) && !pattern.exec(path)[2]),
    route(`${prefix}/:taskId/query-results`, ['POST'], (input, req) => tasks.accept(id(req), input), path => pattern.exec(path)?.[2] === 'query-results'),
    route(`${prefix}/:taskId/cancel`, ['POST'], async (input, req) => { empty(input); return { task: await tasks.cancel(id(req)) }; }, path => pattern.exec(path)?.[2] === 'cancel'),
    route(`${prefix}/:taskId/retry`, ['POST'], async (input, req) => { empty(input); return { task: await tasks.retry(id(req)) }; }, path => pattern.exec(path)?.[2] === 'retry'),
  ];
}

/** Only these four AI operations may be reached by the Web backend. */
export function createAiRoutes(services) {
  const ai = actions(services), prefix = '/api/dataset/ai-tasks';
  const pattern = /^\/api\/dataset\/ai-tasks\/([a-zA-Z0-9-]{1,128})(?:\/(cancel|retry))?$/;
  const id = req => pattern.exec(new URL(req.url).pathname)?.[1] || fail('任务标识无效。');
  return [
    route(prefix, ['POST'], input => ai.start(input)),
    route(`${prefix}/:taskId`, ['GET'], (_input, req) => ai.get(id(req)), path => pattern.test(path) && !pattern.exec(path)[2]),
    route(`${prefix}/:taskId/cancel`, ['POST'], (_input, req) => ai.cancel(id(req)), path => pattern.exec(path)?.[2] === 'cancel'),
    route(`${prefix}/:taskId/retry`, ['POST'], (_input, req) => ai.retry(id(req)), path => pattern.exec(path)?.[2] === 'retry'),
  ];
}
