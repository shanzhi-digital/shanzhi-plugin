import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const json = (res, status, message) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ code: `DATASET_${status}`, error: message, message }));
};
const aiPath = /^\/api\/dataset\/(?:ai-tasks(?:\/[a-zA-Z0-9-]{1,128}(?:\/(?:cancel|retry))?)?|v2\/ai-tasks(?:\/[a-zA-Z0-9-]{1,128}(?:\/(?:query-results|cancel|retry))?)?)$/;
const allowedRoutes = new Set([
  '/api/dataset/ai-tasks', '/api/dataset/ai-tasks/:taskId', '/api/dataset/ai-tasks/:taskId/cancel', '/api/dataset/ai-tasks/:taskId/retry',
  '/api/dataset/v2/ai-tasks', '/api/dataset/v2/ai-tasks/:taskId', '/api/dataset/v2/ai-tasks/:taskId/query-results',
  '/api/dataset/v2/ai-tasks/:taskId/cancel', '/api/dataset/v2/ai-tasks/:taskId/retry',
]);

/** Optional authenticated loopback transport. Only AI operations may be registered. */
export class InternalHttp {
  constructor({ enabled = false, port = 17862, token = process.env.DSH_DATASET_API_TOKEN || '' } = {}) {
    if (typeof enabled !== 'boolean' || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('AI 接口端口或启用设置无效。');
    if (typeof token !== 'string' || /[\r\n]/.test(token)) throw new Error('AI 接口认证配置无效。');
    this.enabled = enabled;
    this.port = port;
    this.token = token;
    this.routes = new Map();
    this.server = null;
    this.accepting = false;
    this.controllers = new Set();
  }

  register(route) {
    if (!allowedRoutes.has(route.path)) throw new Error('HTTP 仅允许注册 AI 执行接口。');
    if (this.routes.has(route.path)) throw new Error('AI 接口重复注册。');
    this.routes.set(route.path, route);
    return () => { if (this.routes.get(route.path) === route) this.routes.delete(route.path); };
  }

  async listen() {
    if (!this.enabled || this.server) return;
    if (Buffer.byteLength(this.token) < 32) throw new Error('启用 AI HTTP 接口需要至少32字节的服务令牌。');
    const server = createServer((req, res) => { void this._handle(req, res); });
    this.server = server;
    server.requestTimeout = 30000;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
      });
      this.port = server.address().port;
      this.accepting = true;
    } catch (error) { this.server = null; throw error; }
  }

  async _handle(req, res) {
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    this.controllers.add(controller);
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      if (!this.accepting) return json(res, 503, 'AI 接口已关闭。');
      if (req.headers.origin !== undefined || ![`127.0.0.1:${this.port}`, `localhost:${this.port}`].includes(req.headers.host)) return json(res, 403, 'AI 接口仅接受本机后端请求。');
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) return json(res, 400, '请求地址无效。');
      const url = new URL(req.url, `http://127.0.0.1:${this.port}`);
      if (!aiPath.test(url.pathname) || url.search) return json(res, 404, '接口不存在。');
      const expected = Buffer.from(`Bearer ${this.token}`), actual = Buffer.from(req.headers.authorization || '');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return json(res, 401, 'AI 接口认证失败。');
      const route = this.routes.get(url.pathname) || [...this.routes.values()].find(item => item.match?.(url.pathname));
      if (!route) return json(res, 404, '接口不存在。');
      if (!route.methods.includes(req.method)) { res.setHeader('Allow', route.methods.join(', ')); return json(res, 405, '请求方法不支持。'); }
      const max = route.maxBodyBytes || 1048576;
      if (Number(req.headers['content-length']) > max) return json(res, 413, '提交信息过长。');
      const chunks = []; let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > max) return json(res, 413, '提交信息过长。');
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) value.forEach(entry => headers.append(key, entry));
        else if (value !== undefined) headers.set(key, value);
      }
      const request = new Request(url, { method: req.method, headers, signal: controller.signal,
        ...(!['GET', 'HEAD'].includes(req.method) && length ? { body: Buffer.concat(chunks) } : {}) });
      const response = await route.fetch(request);
      if (res.destroyed) return;
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body);
    } catch {
      if (!res.destroyed && !res.headersSent) json(res, 500, 'AI 接口处理失败。');
      else if (!res.destroyed) res.end();
    } finally {
      this.controllers.delete(controller);
      req.removeListener('aborted', abort);
      res.removeListener('close', abort);
    }
  }

  stopAccepting() { this.accepting = false; }
  async close() {
    this.stopAccepting();
    const server = this.server;
    this.server = null;
    if (!server) return;
    for (const controller of this.controllers) controller.abort();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
}
