import test from 'node:test';
import assert from 'node:assert/strict';
import { toToolOutput } from './tool-output.js';
import { assertLossless } from './assert-lossless.js';

test('toToolOutput 清洗 undefined、NaN、-0、Date、BigInt、稀疏数组与循环引用', () => {
  const cyclic = { a: 1, bad: undefined, negZero: -0, inf: Infinity, nan: Number.NaN, big: 42n, when: new Date('2026-12-07T00:00:00Z') };
  cyclic.self = cyclic;
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , undefined, -0];
  const out = toToolOutput({ cyclic, sparse, fn: () => {} });
  assertLossless(out, 'cleaned output');
  assert.equal('bad' in out.cyclic, false);
  assert.equal('fn' in out, false);
  assert.equal(Object.is(out.cyclic.negZero, 0), true);
  assert.equal(out.cyclic.inf, null);
  assert.equal(out.cyclic.nan, null);
  assert.equal(out.cyclic.big, '42');
  assert.equal(out.cyclic.when, '2026-12-07T00:00:00.000Z');
  assert.equal(out.cyclic.self, null);
  assert.deepEqual(out.sparse, [1, null, null, 0]);
});
