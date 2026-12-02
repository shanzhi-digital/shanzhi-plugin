const fail = (message, status = 400) => { throw Object.assign(new Error(message), { publicMessage: message, status }); };
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
const validVersion = value => Number.isSafeInteger(value) && value >= 0;
const expectedVersion = options => typeof options === 'number' ? options : options?.connectionVersion;
const table = value => {
  if (!value || typeof value.tableId !== 'string' || typeof value.name !== 'string' || typeof value.schema !== 'string' || typeof value.structureHash !== 'string' || !Array.isArray(value.fields)) fail('数据源目录响应格式无效。', 502);
  return { tableId: value.tableId, name: value.name, schema: value.schema, structureHash: value.structureHash,
    fields: value.fields.map(field => {
      if (!field || typeof field.name !== 'string' || typeof field.type !== 'string' || typeof field.nullable !== 'boolean') fail('数据源字段响应格式无效。', 502);
      return { name: field.name, type: field.type, nullable: field.nullable };
    }) };
};

/** All SQL execution and source credentials stay behind the trusted Web service. */
export function createQueryService({ config = {}, fetch: requestFetch = globalThis.fetch } = {}) {
  const input = config.sourceService ?? {};
  let base;
  try { base = new URL(process.env.DSH_DATASET_SOURCE_URL ?? input.url); }
  catch { fail('请配置可信 Web 数据源服务地址。'); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) fail('Web 数据源服务地址无效。');
  base.pathname = `${base.pathname.replace(/\/+$/u, '')}/`;
  const token = process.env.DSH_DATASET_SOURCE_TOKEN ?? input.token;
  if (token !== undefined && (typeof token !== 'string' || /[\r\n]/u.test(token))) fail('Web 数据源服务令牌无效。');
  let closed = false;
  const active = new Set();
  async function request(path, { signal, body } = {}) {
    if (closed) fail('查询服务已关闭。', 503);
    const controller = new AbortController();
    let finish;
    const operation = { controller, done: new Promise(resolve => { finish = resolve; }) };
    active.add(operation);
    const readSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
    try {
      readSignal.throwIfAborted();
      const response = await requestFetch(new URL(path, base), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: readSignal,
        headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        const status = [400, 401, 403, 404, 409, 422, 429, 503].includes(response.status) ? response.status : 502;
        const messages = { 400: '只允许对已登记业务表执行只读查询，请检查 SQL。', 401: 'Web 数据源服务认证失败。',
          403: 'Web 数据源服务拒绝访问。', 404: '数据源或表已不存在。', 409: '数据源版本已变化，请重新查询。',
          422: 'SQL 执行失败，请检查字段、语法和连接。', 429: '数据源服务繁忙或查询超时。', 503: 'Web 数据源服务暂不可用。' };
        fail(messages[status] || 'Web 数据源服务请求失败。', status);
      }
      const value = await response.json();
      readSignal.throwIfAborted();
      if (value && typeof value === 'object' && Object.hasOwn(value, 'code')) {
        if (![0, 200, '0', '200'].includes(value.code)) fail(value.code === 409 || value.code === '409' ? '数据源版本已变化，请重新查询。' : 'Web 数据源服务请求失败。', value.code === 409 || value.code === '409' ? 409 : 502);
        return value.data;
      }
      return value;
    } catch (error) {
      if (readSignal.aborted) fail('查询已取消或超时。', 408);
      if (error.publicMessage) throw error;
      fail('Web 数据源服务不可用或响应无效。', 502);
    } finally { active.delete(operation); finish(); }
  }
  function sourcePath(sourceId) {
    if (!uuid(sourceId)) fail('数据源 ID 必须是 UUID。');
    return `api/internal/dataset-sources/${encodeURIComponent(sourceId)}`;
  }
  return {
    async sources(signal) {
      const result = await request('api/internal/dataset-sources', { signal });
      if (!Array.isArray(result?.items)) fail('数据源列表响应格式无效。', 502);
      return result.items.map(item => {
        if (!uuid(item?.id) || typeof item.name !== 'string' || typeof item.engine !== 'string' || typeof item.enabled !== 'boolean' || typeof item.queryable !== 'boolean' || !validVersion(item.revision)) fail('数据源列表响应格式无效。', 502);
        return { id: item.id, name: item.name, engine: item.engine, enabled: item.enabled, revision: item.revision, queryable: item.queryable,
          ...(typeof item.reason === 'string' ? { reason: item.reason } : {}) };
      });
    },
    async schema(sourceId, signal, options) {
      const path = sourcePath(sourceId), expected = expectedVersion(options);
      if (expected !== undefined && !validVersion(expected)) fail('数据源版本无效。');
      const cursors = new Set(), ids = new Set(), tables = [];
      let cursor = 0, result;
      do {
        const key = String(cursor);
        if (cursors.has(key)) fail('数据源目录分页响应重复。', 502);
        cursors.add(key);
        const page = await request(`${path}/schema?cursor=${encodeURIComponent(key)}`, { signal });
        if (page?.sourceId !== sourceId || typeof page.name !== 'string' || typeof page.engine !== 'string' || !validVersion(page.connectionVersion) || !Array.isArray(page.tables)) fail('数据源目录响应格式无效。', 502);
        if ((expected !== undefined && page.connectionVersion !== expected) || (result && page.connectionVersion !== result.connectionVersion)) fail('数据源版本已变化，请重新查询。', 409);
        result ??= { sourceId, name: page.name, engine: page.engine, connectionVersion: page.connectionVersion };
        for (const item of page.tables) {
          const value = table(item);
          if (ids.has(value.tableId)) fail('数据源目录包含重复表。', 502);
          ids.add(value.tableId); tables.push(value);
        }
        cursor = page.nextCursor;
        if (cursor !== null && cursor !== undefined && !(typeof cursor === 'string' && cursor.length > 0) && !(Number.isSafeInteger(cursor) && cursor >= 0)) fail('数据源分页游标无效。', 502);
      } while (cursor !== null && cursor !== undefined);
      return { ...result, tables };
    },
    async query(sourceId, sql, signal, options) {
      const path = sourcePath(sourceId), connectionVersion = expectedVersion(options);
      if (typeof sql !== 'string' || !sql.trim() || sql.length > 100000) fail('SQL 格式无效或超出长度限制。');
      if (!validVersion(connectionVersion)) fail('查询必须指定数据源版本。');
      const result = await request(`${path}/query`, { signal, body: { sql, connectionVersion } });
      if (result?.connectionVersion !== connectionVersion) fail('数据源版本已变化，请重新查询。', 409);
      if (!Array.isArray(result.columns) || !result.columns.every(column => typeof column === 'string') || !Array.isArray(result.rows) || !result.rows.every(row => Array.isArray(row) && row.length === result.columns.length) || !Number.isSafeInteger(result.rowCount) || result.rowCount < 0 || typeof result.truncated !== 'boolean' || !Array.isArray(result.tables)) fail('查询结果响应格式无效。', 502);
      return { columns: result.columns, rows: result.rows, rowCount: result.rowCount, truncated: result.truncated,
        connectionVersion, tables: result.tables.map(table) };
    },
    async close() {
      closed = true;
      const pending = [...active];
      pending.forEach(operation => operation.controller.abort());
      await Promise.allSettled(pending.map(operation => operation.done));
    },
  };
}
