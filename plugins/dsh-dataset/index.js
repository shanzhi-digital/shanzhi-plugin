import { resolve } from 'node:path';
import { openSharedDb } from './credentials.js';
import { createQuestionStore } from './store.js';
import { createQueryService } from './query.js';
import { DatasourceSessionBridge, injectKeys } from './host-bridge.js';
import { AiTasks } from './ai-tasks.js';
import { QuestionFlow } from './flow.js';
import { createSnapshotTasks } from './snapshot-tasks.js';
import { SnapshotFlow } from './snapshot-flow.js';
import { QueryExchange } from './query-exchange.js';
import { createRoutes, createAiRoutes, createV2AiRoutes, createPromptCatalogueRoute } from './routes.js';
import { createSettings } from './settings.js';
import { InternalHttp } from './internal-http.js';

export const name = 'question-set';
export const inject = ['connection', 'tools', 'credentials', ...injectKeys];

async function createProductionServices(ctx, config) {
  const db = await openSharedDb(ctx, config);
  let query, bridge;
  try {
    query = createQueryService({ config });
    const store = createQuestionStore(db, { query });
    bridge = new DatasourceSessionBridge(ctx);
    const flow = new QuestionFlow({ store, query, bridge, cwd: resolve(config.workingDirectory || process.cwd()) });
    const tasks = new AiTasks({
      validate: input => flow.validate(input),
      identify: input => ({ questionIds: input.questionIds, kind: input.kind ?? 'generalize' }),
      execute: (input, signal, report, taskId) => flow.run(input, signal, report, taskId),
    });
    return { db, store, query, flow, tasks };
  } catch (error) {
    try { await bridge?.close(); } finally { try { await query?.close(); } finally { await db.close(); } }
    throw error;
  }
}

async function createV2Services(ctx, config) {
  const bridge = new DatasourceSessionBridge(ctx);
  const exchange = new QueryExchange();
  try {
    const flow = new SnapshotFlow({ bridge, exchange, cwd: resolve(config.workingDirectory || process.cwd()) });
    const tasks = createSnapshotTasks({ flow, exchange });
    return { bridge, exchange, flow, tasks };
  } catch (error) {
    try { await exchange.close?.(); } finally { await bridge.close(); }
    throw error;
  }
}

export async function apply(ctx, config = {}) {
  return applyWithServices(ctx, config);
}

// Both transports share legacy services; v2 owns an independent snapshot-only set.
export async function applyWithServices(ctx, config = {}, {
  createServices = createProductionServices,
  createV2Services: createSnapshotServices = createV2Services,
  createTransport = options => new InternalHttp(options),
  settings = createSettings({ profileDir: config.profileDir }),
} = {}) {
  const http = createTransport(config.internalApi);
  let services, initializing, routes, aiRoutes, v2Services, v2Initializing, v2Routes, closed = false;
  const disposers = [];
  const unavailable = (v2 = false) => Response.json(v2
    ? { code: 'DATASET_UNAVAILABLE', error: 'AI 服务已关闭。', message: 'AI 服务已关闭。' }
    : { error: '问题集服务已关闭。' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const initialize = () => {
    if (closed) throw Object.assign(new Error('问题集服务已关闭。'), { publicMessage: '问题集服务已关闭。' });
    return initializing ??= Promise.resolve().then(() => createServices(ctx, config)).then(value => {
      services = value;
      routes = new Map(createRoutes({ ...value, settings }).map(route => [route.path, route]));
      aiRoutes = new Map(createAiRoutes({ ...value, settings }).map(route => [route.path, route]));
      return value;
    }).catch(error => { initializing = null; throw error; });
  };
  const initializeV2 = () => {
    if (closed) throw Object.assign(new Error('AI 服务已关闭。'), { publicMessage: 'AI 服务已关闭。' });
    return v2Initializing ??= Promise.resolve().then(() => createSnapshotServices(ctx, config)).then(value => {
      v2Services = value;
      v2Routes = new Map(createV2AiRoutes(value).map(route => [route.path, route]));
      return value;
    }).catch(error => { v2Initializing = null; throw error; });
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    http.stopAccepting();
    try {
      if (initializing) await initializing.catch(() => {});
      if (services) {
        try { await services.tasks.close(); }
        finally {
          try { await services.flow.close(); }
          finally { try { await services.query.close(); } finally { await services.db.close(); } }
        }
      }
    } finally {
      try {
        if (v2Initializing) await v2Initializing.catch(() => {});
        if (v2Services) {
          try { await v2Services.tasks.close(); }
          finally { await v2Services.flow.close(); }
        }
      } finally {
        try { for (const dispose of disposers.reverse()) dispose?.(); }
        finally { await http.close(); }
      }
    }
  };
  try {
    const definitions = createRoutes({ store: {}, query: {}, flow: {}, tasks: {}, settings });
    const bind = (definition, external, v2 = false) => ({ ...definition, async fetch(request) {
      if (closed) return unavailable(v2);
      if (!external && definition.path === '/api/question-set/prompt-settings') return definition.fetch(request);
      try {
        await (v2 ? initializeV2() : initialize());
        if (closed) return unavailable(v2);
        return await (v2 ? v2Routes : external ? aiRoutes : routes).get(definition.path).fetch(request);
      } catch (error) {
        const message = error.publicMessage || (v2 ? 'AI 执行端尚未就绪，请检查 DSH 服务。' : '数据集服务尚未就绪，请检查共享 PG 和数据源服务配置。');
        return Response.json({ code: 'DATASET_UNAVAILABLE', error: message, message }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
      }
    } });
    for (const definition of definitions) disposers.push(ctx.connection.fetch.register(bind(definition, false)));
    for (const definition of createAiRoutes({ flow: {}, tasks: {}, settings })) disposers.push(http.register(bind(definition, true)));
    for (const definition of createV2AiRoutes({ tasks: {} })) disposers.push(http.register(bind(definition, true, true)));
    const catalogueRoute = createPromptCatalogueRoute();
    disposers.push(http.register({ ...catalogueRoute, fetch: request => closed ? unavailable(true) : catalogueRoute.fetch(request) }));
    const tool = QuestionFlow.prototype.getTool.call({ task: async (input, execution) => (await initialize()).flow.task(input, execution) });
    disposers.push(ctx.tools.register(tool));
    const snapshotTool = SnapshotFlow.prototype.getTool.call({ task: async (input, execution) => (await initializeV2()).flow.task(input, execution) });
    disposers.push(ctx.tools.register(snapshotTool));
    await http.listen();
    ctx.on('dispose', close);
  } catch (error) {
    await close();
    throw error;
  }
}
