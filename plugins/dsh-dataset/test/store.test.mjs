import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestionStore } from '../store.js';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sourceId = id(90);
const question = (n, extra = {}) => ({ id: id(n), question: `问题 ${n}`, answer: '', origin: 'user', selected: false, sourceId: null, tableIds: [], queried: false, ...extra });
function fixture(initial = []) {
  let state = { revision: 0, questions_json: JSON.stringify(initial) }, inside = false;
  const events = [], sourceLocks = [];
  const connections = new Map(), profiles = new Map();
  const connection = { async query(sql, params) {
    events.push(sql);
    if (sql.includes('FROM datasource_connection') || sql.includes('FROM dbx_datasource_profile')) {
      assert.equal(inside, true, 'source row locks must use the question write transaction');
      const rows = sql.includes('FROM datasource_connection') ? connections : profiles;
      sourceLocks.push({ sql, sourceId: params[0] });
      return { rows: rows.has(params[0]) ? [structuredClone(rows.get(params[0]))] : [] };
    }
    if (sql.startsWith('UPDATE')) { state = { revision: params[0], questions_json: params[1] }; return { rowCount: 1 }; }
    return { rows: [structuredClone(state)] };
  } };
  const db = { pool: connection, async transaction(work) {
    inside = true;
    const previous = structuredClone(state);
    try { return await work(connection); } catch (error) { state = previous; throw error; } finally { inside = false; }
  } };
  const query = { async schema(source) { assert.equal(inside, false); events.push('schema'); return { sourceId: source, tables: [{ tableId: 'sales' }] }; } };
  return { store: createQuestionStore(db, { query }), db, events, sourceLocks, connections, profiles, replace: value => { state = value; } };
}

test('writes the eight Web fields, resets selection, preserves existing origins and compares revision', async () => {
  const { store } = fixture();
  const first = await store.save({ revision: 0, questions: [question(1, { selected: true, password: 'not persisted' })] });
  assert.equal(first.revision, 1);
  assert.deepEqual(Object.keys(first.questions[0]), ['id', 'question', 'answer', 'origin', 'selected', 'sourceId', 'tableIds', 'queried']);
  assert.equal(first.questions[0].selected, false);
  const next = await store.save({ revision: 1, questions: [question(1, { origin: 'ai', answer: '人工编辑' })] });
  assert.equal(next.questions[0].origin, 'user');
  await assert.rejects(store.save({ revision: 1, questions: [] }), { status: 409 });
  assert.deepEqual(await store.list(), next);
  await store.commit({ revision: 2, questions: [] });
  assert.deepEqual(await store.load(), { revision: 3, questions: [] });
});

test('rejects invalid fields, duplicate IDs and normalized question duplicates atomically', async () => {
  const { store } = fixture();
  for (const questions of [
    [question(1, { id: 'bad' })], [question(1, { sourceId: 'bad' })], [question(1, { origin: 'generated' })],
    [question(1, { queried: 1 })], [question(1, { answer: null })], [question(1, { question: '  ' })],
    [question(1, { tableIds: ['sales'] })],
    [question(1, { sourceId, tableIds: ['sales', 'sales'] })], [question(1), question(1)],
    [question(1, { question: 'Ａ  B' }), question(2, { question: 'a b' })],
  ]) await assert.rejects(store.save({ revision: 0, questions }));
  assert.deepEqual(await store.load(), { revision: 0, questions: [] });
});

test('new AI requires an exact server candidate while manual edits preserve queried and origin', async () => {
  const { store } = fixture();
  const ai = question(1, { origin: 'ai', answer: '42', sourceId, tableIds: ['sales'], queried: true });
  await assert.rejects(store.save({ revision: 0, questions: [ai] }), /未获服务端确认/);
  await assert.rejects(store.save({ revision: 0, questions: [{ ...ai, answer: '伪造' }] }, { approvedQuestions: [ai] }), /未获服务端确认/);
  const saved = await store.commit({ revision: 0, questions: [ai], approvedQuestions: [ai] });
  const edited = await store.save({ revision: saved.revision, questions: [{ ...ai, origin: 'user', question: '改问题', answer: '人工答案' }] });
  assert.equal(edited.questions[0].origin, 'ai');
  assert.equal(edited.questions[0].queried, true);
  assert.equal(edited.questions[0].answer, '人工答案');
  const unlinked = await store.save({ revision: edited.revision, questions: [{ ...edited.questions[0], sourceId: null, tableIds: [] }] });
  assert.equal(unlinked.questions[0].queried, true);
  assert.equal(unlinked.questions[0].sourceId, null);
});

test('validates only added or changed associations outside transaction and leaves historical associations usable', async () => {
  const historical = question(1, { sourceId, tableIds: ['removed-table'], queried: true });
  const { store, events } = fixture([historical]);
  await store.save({ revision: 0, questions: [{ ...historical, answer: '人工答案' }, question(2)] });
  assert.equal(events.includes('schema'), false);
  await assert.rejects(store.save({ revision: 1, questions: [historical, question(2, { sourceId, tableIds: ['missing'] })] }), { status: 409 });
  assert.equal((await store.load()).revision, 1);
  await store.save({ revision: 1, questions: [historical, question(2, { sourceId, tableIds: ['sales'] })] });
  assert.ok(events.lastIndexOf('schema') < events.findLastIndex(sql => sql.includes('FOR UPDATE')));
});

test('retaining or reducing historical links skips schema but new tables and source changes remain checked', async () => {
  const historical = question(1, { sourceId, tableIds: ['removed-a', 'removed-b'], queried: true });
  const fx = fixture([historical]);
  const reduced = { ...historical, tableIds: ['removed-a'] };
  await fx.store.save({ revision: 0, questions: [reduced] });
  const cleared = { ...reduced, tableIds: [] };
  await fx.store.save({ revision: 1, questions: [cleared] });
  assert.equal(fx.events.includes('schema'), false);
  assert.equal((await fx.store.load()).questions[0].queried, true);
  await assert.rejects(fx.store.save({ revision: 2, questions: [{ ...cleared, tableIds: ['removed-b'] }] }), { status: 409 });
  await assert.rejects(fx.store.save({ revision: 2, questions: [{ ...cleared, sourceId: id(91), tableIds: ['removed-a'] }] }), { status: 409 });
  assert.equal(fx.events.filter(event => event === 'schema').length, 2);
  assert.equal((await fx.store.load()).revision, 2);
});

test('rechecks revision under row lock after asynchronous source validation', async () => {
  const { db, replace } = fixture();
  const store = createQuestionStore(db, { query: { async schema() {
    replace({ revision: 1, questions_json: '[]' });
    return { sourceId, tables: [{ tableId: 'sales' }] };
  } } });
  await assert.rejects(store.save({ revision: 0, questions: [question(1, { sourceId, tableIds: ['sales'] })] }), { status: 409 });
  assert.equal((await store.load()).revision, 1);
});

test('server source versions lock both source kinds in stable order and keep manual saves independent', async () => {
  const fx = fixture();
  const other = id(91);
  fx.connections.set(sourceId, { row_version: '4', is_enabled: true });
  fx.profiles.set(other, { row_version: 9, enabled: true });
  const saved = await fx.store.commit({ revision: 0, questions: [question(1)], sourceVersions: [
    { sourceId: other, connectionVersion: 9 }, { sourceId, connectionVersion: 4 },
  ] });
  assert.equal(saved.revision, 1);
  assert.deepEqual(fx.sourceLocks.map(lock => lock.sourceId), [sourceId, other, other]);
  assert.ok(fx.sourceLocks.every(lock => lock.sql.endsWith('FOR SHARE')));
  assert.match(fx.sourceLocks[0].sql, /FROM datasource_connection/u);
  assert.match(fx.sourceLocks[2].sql, /FROM dbx_datasource_profile/u);
  assert.ok(fx.events.findLastIndex(sql => sql.endsWith('FOR SHARE')) < fx.events.findIndex(sql => sql.endsWith('FOR UPDATE')));
  const count = fx.sourceLocks.length;
  await fx.store.save({ revision: 1, questions: [question(1, { answer: '手工编辑' })] });
  assert.equal(fx.sourceLocks.length, count);
});

test('source deleted, disabled or changed after HTTP validation cannot commit old AI results', async () => {
  for (const record of [null, { row_version: 4, is_enabled: false }, { row_version: 5, is_enabled: true }]) {
    const fx = fixture();
    fx.connections.set(sourceId, { row_version: 4, is_enabled: true });
    const store = createQuestionStore(fx.db, { query: { async schema() {
      // A source configuration edit races immediately after the HTTP catalog check.
      if (record) fx.connections.set(sourceId, record); else fx.connections.delete(sourceId);
      return { sourceId, connectionVersion: 4, tables: [{ tableId: 'sales' }] };
    } } });
    const ai = question(1, { origin: 'ai', answer: '旧版本查询答案', sourceId, tableIds: ['sales'], queried: true });
    await assert.rejects(store.save({ revision: 0, questions: [ai] }, {
      approvedQuestions: [ai], sourceVersions: [{ sourceId, connectionVersion: 4 }],
    }), { status: 409 });
    assert.deepEqual(await store.load(), { revision: 0, questions: [] });
    assert.equal(fx.events.some(sql => sql.startsWith('UPDATE')), false);
  }
});

test('a matched disabled primary source never falls back; secondary mismatch also rejects', async () => {
  const fx = fixture();
  fx.connections.set(sourceId, { row_version: 4, is_enabled: false });
  fx.profiles.set(sourceId, { row_version: 4, enabled: true });
  const save = () => fx.store.save({ revision: 0, questions: [] }, { sourceVersions: [{ sourceId, connectionVersion: 4 }] });
  await assert.rejects(save(), { status: 409 });
  assert.equal(fx.sourceLocks.length, 1);
  fx.connections.delete(sourceId);
  fx.profiles.set(sourceId, { row_version: 5, enabled: true });
  await assert.rejects(save(), { status: 409 });
  fx.profiles.set(sourceId, { row_version: 4, enabled: false });
  await assert.rejects(save(), { status: 409 });
});

test('source version proof rejects invalid shape or conflicting duplicate expectations', async () => {
  const fx = fixture();
  for (const sourceVersions of [null, {}, [{ sourceId: 'bad', connectionVersion: 4 }], [{ sourceId, connectionVersion: -1 }], [
    { sourceId, connectionVersion: 4 }, { sourceId, connectionVersion: 5 },
  ]]) await assert.rejects(fx.store.save({ revision: 0, questions: [] }, { sourceVersions }));
  assert.equal(fx.events.length, 0);
});
