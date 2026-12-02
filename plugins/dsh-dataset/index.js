import { resolve } from 'node:path';
import { openSharedDb } from './credentials.js';
import { createQuestionStore } from './store.js';
import { createQueryService } from './query.js';
import { DatasourceSessionBridge, injectKeys } from './host-bridge.js';
import { AiTasks } from './ai-tasks.js';
import { QuestionFlow } from './flow.js';
import { createRoutes, createAiRoutes } from './routes.js';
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

export async function apply(ctx, config = {}) {
  return applyWithServices(ctx, config);
}

// Contract tests inject services; production owns one shared set for both transports.
export async function applyWithServices(ctx, config = {}, {
  createServices = createProductionServices,
  createTransport = options => new InternalHttp(options),
  settings = createSettings({ profileDir: config.profileDir }),
} = {}) {
  const http = createTransport(config.internalApi);
  let services, initializing, routes, aiRoutes, closed = false;
  const disposers = [];
  const unavailable = () => Response.json({ error: '问题集服务已关闭。' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const initialize = () => {
    if (closed) throw Object.assign(new Error('问题集服务已关闭。'), { publicMessage: '问题集服务已关闭。' });
    return initializing ??= Promise.resolve().then(() => createServices(ctx, config)).then(value => {
      services = value;
      routes = new Map(createRoutes({ ...value, settings }).map(route => [route.path, route]));
      aiRoutes = new Map(createAiRoutes({ ...value, settings }).map(route => [route.path, route]));
      return value;
    }).catch(error => { initializing = null; throw error; });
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
      try { for (const dispose of disposers.reverse()) dispose?.(); }
      finally { await http.close(); }
    }
  };
  try {
    const definitions = createRoutes({ store: {}, query: {}, flow: {}, tasks: {}, settings });
    const bind = (definition, external) => ({ ...definition, async fetch(request) {
      if (closed) return unavailable();
      if (!external && definition.path === '/api/question-set/prompt-settings') return definition.fetch(request);
      try {
        await initialize();
        if (closed) return unavailable();
        return await (external ? aiRoutes : routes).get(definition.path).fetch(request);
      } catch (error) {
        const message = error.publicMessage || '数据集服务尚未就绪，请检查共享 PG 和数据源服务配置。';
        return Response.json({ code: 'DATASET_UNAVAILABLE', error: message, message }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
      }
    } });
    for (const definition of definitions) disposers.push(ctx.connection.fetch.register(bind(definition, false)));
    for (const definition of createAiRoutes({ flow: {}, tasks: {}, settings })) disposers.push(http.register(bind(definition, true)));
    const tool = QuestionFlow.prototype.getTool.call({ task: async (input, execution) => (await initialize()).flow.task(input, execution) });
    disposers.push(ctx.tools.register(tool));
    await http.listen();
    ctx.on('dispose', close);
  } catch (error) {
    await close();
    throw error;
  }
}
