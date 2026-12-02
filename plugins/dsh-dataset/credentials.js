import { openManagementDb } from './management-db.js';

const fail = message => { throw Object.assign(new Error(message), { publicMessage: message, status: 400 }); };

/** Credentials are read only from the configured grant or process environment. */
export async function openSharedDb(ctx, config = {}) {
  const input = config.database ?? {}, env = process.env;
  const database = {
    host: env.DSH_DATASET_PG_HOST ?? input.host,
    port: env.DSH_DATASET_PG_PORT ?? input.port ?? 5432,
    database: env.DSH_DATASET_PG_DATABASE ?? input.database,
    user: env.DSH_DATASET_PG_USER ?? input.user,
    ssl: input.ssl ?? false,
  };
  for (const key of ['host', 'database', 'user']) {
    const value = database[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) fail(`共享数据库配置 ${key} 无效。`);
    database[key] = value.trim();
  }
  if (/[\s/@\\?#]/u.test(database.host) || database.host.includes('://')) fail('共享数据库主机地址无效。');
  if (typeof database.port === 'string' && /^\d+$/u.test(database.port)) database.port = Number(database.port);
  if (!Number.isInteger(database.port) || database.port < 1 || database.port > 65535) fail('共享数据库端口无效。');
  if (typeof database.ssl !== 'boolean' && (typeof database.ssl !== 'object' || database.ssl === null || Array.isArray(database.ssl))) fail('共享数据库 SSL 配置无效。');
  if (env.DSH_DATASET_PG_PASSWORD !== undefined) database.password = env.DSH_DATASET_PG_PASSWORD;
  else if (input.passwordCredential !== undefined) {
    if (typeof input.passwordCredential !== 'string' || !input.passwordCredential.trim()) fail('共享数据库密码凭据标识无效。');
    let record;
    try { record = await ctx.credentials.readRecord(input.passwordCredential); }
    catch { fail('无法读取共享数据库密码凭据。'); }
    if (record?.kind !== 'grant' || typeof record.payload?.password !== 'string') fail('共享数据库密码凭据无效。');
    database.password = record.payload.password;
  }
  try { return await openManagementDb(database); }
  catch (error) {
    if (error.publicMessage) throw error;
    throw Object.assign(new Error('无法连接 Web 共享题库，请检查 PostgreSQL 配置。'), { publicMessage: '无法连接 Web 共享题库，请检查 PostgreSQL 配置。', status: 503 });
  }
}
