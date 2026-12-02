import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { openManagementDb } from '../management-db.js';
import { createQuestionStore } from '../store.js';

function fakePool() {
  const events = [];
  const pool = {
    async query(sql) {
      events.push(sql);
      if (sql.includes('pg_catalog.pg_attribute')) return { rows: [
        { column_name: 'id', data_type: 'bigint' }, { column_name: 'revision', data_type: 'bigint' },
        { column_name: 'questions_json', data_type: 'text' },
      ] };
      return { rows: [{ id: 1 }] };
    },
    async connect() { return { query: pool.query, release() { events.push('RELEASE'); } }; },
    async end() { events.push('END'); },
  };
  return { pool, events };
}

test('management validates only the Web table and commits or rolls back with release', async () => {
  const { pool, events } = fakePool();
  const db = await openManagementDb({}, { pool });
  assert.equal(await db.transaction(async connection => { await connection.query('WORK'); return 42; }), 42);
  assert.deepEqual(events.slice(-4), ['BEGIN', 'WORK', 'COMMIT', 'RELEASE']);
  await assert.rejects(db.transaction(() => { throw new Error('work failed'); }), /work failed/);
  assert.deepEqual(events.slice(-3), ['BEGIN', 'ROLLBACK', 'RELEASE']);
  assert.equal(events.some(sql => /CREATE|ALTER|DROP/u.test(sql)), false);
  await db.close();
});

test('management refuses missing or incompatible Web schema without migration', async () => {
  const { pool } = fakePool();
  pool.query = async () => ({ rows: [] });
  await assert.rejects(openManagementDb({}, { pool }), /缺少 Web/);
});

const connectionString = process.env.DSH_DATASET_TEST_PG_URL;
test('real PostgreSQL persists shared JSON, enforces revision and rolls back', { skip: !connectionString && '未配置 DSH_DATASET_TEST_PG_URL；未运行真实 PostgreSQL 测试' }, async t => {
  const admin = new pg.Pool({ connectionString });
  const schema = `dataset_test_${randomUUID().replaceAll('-', '')}`;
  let pool;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
    await pool.query('CREATE TABLE unrelated_web_table (id integer)');
    await pool.query('CREATE TABLE dataset_question_set (id bigint PRIMARY KEY, revision bigint NOT NULL, questions_json TEXT NOT NULL)');
    await pool.query("INSERT INTO dataset_question_set VALUES (1, 0, '[]')");
    const db = await openManagementDb({}, { pool });
    const store = createQuestionStore(db);
    const item = { id: randomUUID(), question: '共享题库测试', answer: '42', origin: 'user', selected: true, sourceId: null, tableIds: [], queried: false };
    const result = await store.save({ revision: 0, questions: [item] });
    assert.equal(result.revision, 1);
    assert.equal((await store.load()).questions[0].selected, false);
    await assert.rejects(store.save({ revision: 0, questions: [] }), { status: 409 });
    await assert.rejects(db.transaction(async connection => {
      await connection.query('UPDATE dataset_question_set SET revision = 99 WHERE id = 1');
      throw new Error('rollback');
    }), /rollback/);
    assert.equal((await store.load()).revision, 1);
    const saves = await Promise.allSettled([
      store.save({ revision: 1, questions: [{ ...item, answer: 'a' }] }),
      store.save({ revision: 1, questions: [{ ...item, answer: 'b' }] }),
    ]);
    assert.equal(saves.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(saves.find(result => result.status === 'rejected').reason.status, 409);
    assert.equal((await store.load()).revision, 2);

    await pool.query('CREATE TABLE datasource_connection (id uuid PRIMARY KEY, row_version bigint NOT NULL, is_enabled boolean NOT NULL)');
    await pool.query('CREATE TABLE dbx_datasource_profile (id uuid PRIMARY KEY, row_version bigint NOT NULL, enabled boolean NOT NULL)');
    const sourceId = randomUUID(), profileId = randomUUID();
    await pool.query('INSERT INTO datasource_connection VALUES ($1, 4, true)', [sourceId]);
    await pool.query('INSERT INTO dbx_datasource_profile VALUES ($1, 6, true)', [profileId]);
    const sources = [{ sourceId, connectionVersion: 4 }, { sourceId: profileId, connectionVersion: 6 }];
    const writer = await pool.connect();
    try {
      await writer.query("SET lock_timeout = '100ms'");
      const guardedDb = { pool, transaction: work => db.transaction(async connection => {
        const result = await work(connection);
        // A concurrent Web configuration writer cannot acquire either source row
        // until the question-set transaction has committed.
        await assert.rejects(writer.query('UPDATE datasource_connection SET row_version = 5 WHERE id = $1', [sourceId]), error => error.code === '55P03');
        await assert.rejects(writer.query('UPDATE dbx_datasource_profile SET row_version = 7 WHERE id = $1', [profileId]), error => error.code === '55P03');
        return result;
      }) };
      const guardedStore = createQuestionStore(guardedDb);
      await guardedStore.save({ revision: 2, questions: (await store.load()).questions }, { sourceVersions: sources });
      await writer.query('UPDATE datasource_connection SET row_version = 5 WHERE id = $1', [sourceId]);
      await assert.rejects(store.save({ revision: 3, questions: [] }, { sourceVersions: sources }), { status: 409 });
      assert.equal((await store.load()).revision, 3);
      assert.equal((await store.load()).questions.length, 1);
    } finally { writer.release(); }
    t.diagnostic('真实 PostgreSQL 共享行保存、回滚、并发版本冲突与源配置行锁验证通过');
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
