import test from 'node:test';
import assert from 'node:assert/strict';

import * as ref from '../../src/racingLeague/shared/pointsSystem.js';
import {
  mulberry32, gaussian, hash32, rngFor, randInt, uniform, pick, weightedPick, shuffle, chance, sortedIds, compareIds,
} from '../../src/sim/rng.js';

const SEEDS = [0, 1, 424242, 97531, 2 ** 31 + 12345];

test('mulberry32 matches shared/pointsSystem.js for 1,000 draws on 5 seeds', () => {
  for (const seed of SEEDS) {
    const a = mulberry32(seed);
    const b = ref.mulberry32(seed);
    for (let i = 0; i < 1000; i++) assert.equal(a(), b(), `seed ${seed} draw ${i}`);
  }
});

test('gaussian matches shared/pointsSystem.js for 1,000 draws on 5 seeds', () => {
  for (const seed of SEEDS) {
    const a = mulberry32(seed);
    const b = ref.mulberry32(seed);
    for (let i = 0; i < 1000; i++) {
      const sd = 1 + (i % 9);
      assert.equal(gaussian(a, sd), ref.gaussian(b, sd), `seed ${seed} draw ${i}`);
    }
  }
});

test('mulberry32 output is in [0,1)', () => {
  const r = mulberry32(7);
  for (let i = 0; i < 10000; i++) {
    const x = r();
    assert.ok(x >= 0 && x < 1);
  }
});

test('hash32 is FNV-1a 32-bit (known vectors)', () => {
  assert.equal(hash32(''), 0x811c9dc5);
  assert.equal(hash32('a'), 0xe40c292c);
  assert.equal(hash32('foobar'), 0xbf9cf968);
  const h = hash32('1|2|race:gp-1');
  assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff);
});

test('rngFor is deterministic', () => {
  const a = rngFor(42, 7, 'race:gp-1');
  const b = rngFor(42, 7, 'race:gp-1');
  for (let i = 0; i < 100; i++) assert.equal(a(), b());
});

test('rngFor scopes, days and seeds are independent streams', () => {
  const take = (r, n = 50) => Array.from({ length: n }, () => r());
  const base = take(rngFor(42, 7, 'race:gp-1'));
  assert.notDeepEqual(base, take(rngFor(42, 7, 'race:gp-2')));
  assert.notDeepEqual(base, take(rngFor(42, 8, 'race:gp-1')));
  assert.notDeepEqual(base, take(rngFor(43, 7, 'race:gp-1')));
  // Consuming another scope never shifts an existing one.
  const other = rngFor(42, 7, 'market:bids');
  for (let i = 0; i < 1000; i++) other();
  assert.deepEqual(take(rngFor(42, 7, 'race:gp-1')), base);
  // Weak correlation check between two scopes' streams.
  const n = 5000;
  const x = take(rngFor(1, 1, 'a'), n);
  const y = take(rngFor(1, 1, 'b'), n);
  const mean = (v) => v.reduce((s, t) => s + t, 0) / v.length;
  const mx = mean(x); const my = mean(y);
  let cov = 0; let vx = 0; let vy = 0;
  for (let i = 0; i < n; i++) { cov += (x[i] - mx) * (y[i] - my); vx += (x[i] - mx) ** 2; vy += (y[i] - my) ** 2; }
  assert.ok(Math.abs(cov / Math.sqrt(vx * vy)) < 0.05);
  // First draws across many scopes look uniform (no seed clustering).
  const firsts = Array.from({ length: 2000 }, (_, i) => rngFor(9, 3, `race:x-${i}`)());
  assert.ok(Math.abs(mean(firsts) - 0.5) < 0.03);
});

test('randInt is inclusive and covers the range', () => {
  const r = mulberry32(3);
  const seen = new Set();
  for (let i = 0; i < 5000; i++) {
    const v = randInt(r, -2, 3);
    assert.ok(Number.isInteger(v) && v >= -2 && v <= 3);
    seen.add(v);
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [-2, -1, 0, 1, 2, 3]);
  assert.equal(randInt(mulberry32(1), 5, 5), 5);
});

test('uniform stays in [lo, hi)', () => {
  const r = mulberry32(11);
  for (let i = 0; i < 2000; i++) {
    const v = uniform(r, 480, 900);
    assert.ok(v >= 480 && v < 900);
  }
});

test('pick returns elements, undefined on empty without consuming a draw', () => {
  const r = mulberry32(5);
  const arr = ['a', 'b', 'c'];
  const seen = new Set();
  for (let i = 0; i < 300; i++) seen.add(pick(r, arr));
  assert.deepEqual([...seen].sort(), arr);
  const r1 = mulberry32(5); const r2 = mulberry32(5);
  assert.equal(pick(r1, []), undefined);
  assert.equal(r1(), r2());
});

test('weightedPick follows weights, ignores zero weights, is stable', () => {
  const r = mulberry32(17);
  const items = [{ id: 'a', w: 1 }, { id: 'zero', w: 0 }, { id: 'b', w: 3 }, { id: 'neg', w: -5 }];
  const counts = { a: 0, b: 0, zero: 0, neg: 0 };
  const N = 20000;
  for (let i = 0; i < N; i++) counts[weightedPick(r, items, (it) => it.w).id]++;
  assert.equal(counts.zero, 0);
  assert.equal(counts.neg, 0);
  assert.ok(Math.abs(counts.b / N - 0.75) < 0.02, `b share ${counts.b / N}`);
  // determinism
  const s1 = mulberry32(99); const s2 = mulberry32(99);
  for (let i = 0; i < 100; i++) assert.equal(weightedPick(s1, items, (it) => it.w), weightedPick(s2, items, (it) => it.w));
  // all-zero → uniform fallback; empty → undefined
  const allZero = new Set();
  for (let i = 0; i < 200; i++) allZero.add(weightedPick(r, ['x', 'y'], () => 0));
  assert.equal(allZero.size, 2);
  assert.equal(weightedPick(r, [], () => 1), undefined);
});

test('shuffle returns a new permutation and leaves the input untouched', () => {
  const arr = Array.from({ length: 20 }, (_, i) => i);
  const copy = arr.slice();
  const out = shuffle(mulberry32(8), arr);
  assert.deepEqual(arr, copy);
  assert.notEqual(out, arr);
  assert.deepEqual(out.slice().sort((a, b) => a - b), arr);
  assert.notDeepEqual(out, arr);
  assert.deepEqual(shuffle(mulberry32(8), arr), out);
});

test('chance respects p', () => {
  const r = mulberry32(21);
  let hits = 0;
  for (let i = 0; i < 20000; i++) if (chance(r, 0.3)) hits++;
  assert.ok(Math.abs(hits / 20000 - 0.3) < 0.015);
  assert.equal(chance(r, 0), false);
  assert.equal(chance(r, 1), true);
});

test('sortedIds sorts keys by code unit regardless of insertion order', () => {
  assert.deepEqual(sortedIds({ p00010: 1, p00002: 1, t0001: 1, B: 1, a: 1 }), ['B', 'a', 'p00002', 'p00010', 't0001']);
  assert.equal(compareIds('a', 'b'), -1);
  assert.equal(compareIds('b', 'a'), 1);
  assert.equal(compareIds('a', 'a'), 0);
});
