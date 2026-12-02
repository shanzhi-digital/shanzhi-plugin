import pg from 'pg';

const fail = message => { throw Object.assign(new Error(message), { publicMessage: message, status: 503 }); };

/** Connect to the Web application's existing PostgreSQL question set. Never migrate it. */
export async function openManagementDb(config, { pool: suppliedPool } = {}) {
  if (!suppliedPool) {
    for (const key of ['host', 'database', 'user']) {
      if (typeof config?.[key] !== 'string' || !config[key].trim()) fail(`共享数据库配置缺少 ${key}。`);
    }
  }
  const pool = suppliedPool || new pg.Pool({
    host: config.host, port: config.port ?? 5432, database: config.database,
    user: config.user, password: config.password, ssl: config.ssl ?? false, max: 5,
    connectionTimeoutMillis: 5000, statement_timeout: 30000,
  });
  try {
    const { rows } = await pool.query(`SELECT a.attname AS column_name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type
      FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = to_regclass('dataset_question_set') AND a.attnum > 0 AND NOT a.attisdropped`);
    const columns = new Map(rows.map(row => [row.column_name, row.data_type]));
    if (!['smallint', 'integer', 'bigint'].includes(columns.get('id')) ||
        !['smallint', 'integer', 'bigint'].includes(columns.get('revision')) || columns.get('questions_json') !== 'text') {
      fail('共享数据库缺少 Web dataset_question_set 表或必要字段，请先由 Web 完成初始化。');
    }
    const result = await pool.query('SELECT id FROM dataset_question_set WHERE id = 1');
    if (result.rows.length !== 1) fail('共享数据库缺少 Web 题库记录 id=1，请先由 Web 完成初始化。');
  } catch (error) {
    if (!suppliedPool) await pool.end().catch(() => {});
    throw error;
  }
  return {
    pool,
    async transaction(work) {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await work(connection);
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { connection.release(); }
    },
    close() { return pool.end(); },
  };
}
