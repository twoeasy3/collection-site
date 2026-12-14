import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32, gaussian, rngFor } from '../../src/sim/rng.js';
import { BASE_YEAR, DISCIPLINES } from '../../src/sim/config/universe.js';
import {
  SIM, RATING, similarity, adaptationPenalty, effectiveSkill, projectedSkill, crossSkillInitial, crossSkillCeiling,
  learnFromStart, age,
} from '../../src/sim/model/rating.js';
import { FORM, residual, updateForm, applyClassified, pushResidual, meanResidual } from '../../src/sim/model/form.js';
import { MORALE, roundMoraleDelta, applyMorale, bumpMorale } from '../../src/sim/model/morale.js';
import { DEV, developPerson, shouldRetire, retirementCheck, developTeam, reassignPrimary } from '../../src/sim/model/development.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length); };

function person(over = {}) {
  return {
    id: 'p00001', name: 'Ana Test', first: 'Ana', last: 'Test', gender: 'f', nationality: 'es', birthYear: 2010,
    role: 'driver', primary: 'gp', skills: { gp: 80, endurance: 75, rally: 60, touring: 72, drift: 58 }, starts: { gp: 40 },
    potential: 88, consistency: 70, affinity: {}, traits: { ambition: 0.5, loyalty: 0.5, greed: 0.5, disciplineLoyalty: 0.5 },
    form: 0, morale: 50, recentResiduals: [], status: 'active', injury: null, teamId: null, seat: null, contractId: null,
    number: null, note: '', seasonsUnsigned: 0, bannedLeagueThisSeason: null, ...over,
  };
}

// ------------------------------------------------------------------ rating

test('similarity is symmetric, 1 on the diagonal, covers all 10 pairs', () => {
  assert.equal(Object.keys(SIM).length, 10);
  for (const a of DISCIPLINES) {
    assert.equal(similarity(a, a), 1);
    for (const b of DISCIPLINES) {
      assert.equal(similarity(a, b), similarity(b, a));
      if (a !== b) assert.ok(similarity(a, b) > 0 && similarity(a, b) < 1);
    }
  }
  assert.equal(similarity('rally', 'gp'), 0.45);
});

test('adaptationPenalty / effectiveSkill / projectedSkill follow §3.5', () => {
  const p = person({ form: 2, morale: 70, starts: { gp: 40, rally: 8 } });
  assert.equal(adaptationPenalty(p, 'gp'), 0);
  close(adaptationPenalty(p, 'touring'), 6);                      // 0 starts
  close(adaptationPenalty(p, 'rally'), 6 * Math.exp(-1));          // 8 starts
  close(effectiveSkill(p, 'gp'), 80 + 0.5 * 2 + 0.06 * 20);
  close(effectiveSkill(p, 'touring'), 72 - 6 + 1 + 1.2);
  close(projectedSkill(p, 'touring'), 72 - 3);
  close(projectedSkill(p, 'gp'), 80);
  // missing skill falls back to crossSkillInitial
  const cd = person({ role: 'codriver', primary: 'rally', skills: { rally: 70 }, starts: {} });
  close(effectiveSkill(cd, 'gp'), crossSkillInitial(70, 'gp', 'rally') - 6);
  // defaults for missing form/morale
  close(effectiveSkill(person({ form: undefined, morale: undefined }), 'gp'), 80);
});

test('crossSkillInitial / crossSkillCeiling and the Appendix A example', () => {
  close(crossSkillInitial(90, 'touring', 'rally'), 90 - 30 * 0.45);  // 76.5
  close(crossSkillCeiling(92, 'touring', 'rally'), 92 - 15 * 0.45);  // 85.25
  close(crossSkillInitial(80, 'gp', 'gp'), 80);
});

test('learnFromStart: primary only counts starts; non-primary learns toward the ceiling, never down', () => {
  const p = person({ starts: {} });
  learnFromStart(p, 'gp');
  assert.equal(p.skills.gp, 80);
  assert.equal(p.starts.gp, 1);
  const ceil = crossSkillCeiling(88, 'touring', 'gp');
  learnFromStart(p, 'touring');
  close(p.skills.touring, 72 + RATING.LEARN_RATE * (ceil - 72));
  assert.equal(p.starts.touring, 1);
  for (let i = 0; i < 15; i++) learnFromStart(p, 'touring');
  // 16 starts close ≈ 1 − 0.96^16 ≈ 48% of the gap (Appendix A)
  close(p.skills.touring, ceil - (ceil - 72) * 0.96 ** 16, 1e-9);
  const high = person({ skills: { gp: 80, drift: 99 }, starts: {} });
  learnFromStart(high, 'drift');
  assert.equal(high.skills.drift, 99);
  assert.equal(age(person(), 1), BASE_YEAR + 1 - 2010);
});

// ------------------------------------------------------------------ form

test('residual: formula, clamp, DNF handling', () => {
  close(residual({ expectedRank: 10, actualRank: 5, fieldSize: 20, status: 'FIN' }), 5);
  assert.equal(residual({ expectedRank: 20, actualRank: 1, fieldSize: 20, status: 'FIN' }), FORM.CLAMP);
  assert.equal(residual({ expectedRank: 1, actualRank: 20, fieldSize: 20, status: 'FIN' }), -FORM.CLAMP);
  assert.equal(residual({ expectedRank: 1, actualRank: null, fieldSize: 20, status: 'DNF_MECH' }), null);
  assert.equal(residual({ expectedRank: 1, actualRank: null, fieldSize: 20, status: 'DNF_CRASH' }), FORM.CRASH_RESIDUAL);
  assert.equal(updateForm(4, null), 4);
  close(updateForm(4, 8), 0.75 * 4 + 0.25 * 8);
  const p = person({ recentResiduals: [1, 2, 3, 4, 5, 6] });
  pushResidual(p, 7);
  assert.deepEqual(p.recentResiduals, [2, 3, 4, 5, 6, 7]);
  close(meanResidual(p), 4.5);
  const q = person();
  const r = applyClassified(q, { rank: 3, expectedRank: 8, fieldSize: 20, status: 'FIN' });
  close(r, 5); close(q.form, 1.25); assert.deepEqual(q.recentResiduals, [5]);
});

test('form under pure-noise residuals has σ between 1.2 and 3', () => {
  // 20-driver field, strengths 1 point apart, race noise N(0, 7) (GP race σ). No true form: residuals are noise.
  const rng = mulberry32(7);
  const n = 20;
  const strength = Array.from({ length: n }, (_, i) => 80 - i);
  const form = new Array(n).fill(0);
  const samples = [];
  for (let round = 0; round < 3000; round++) {
    const perf = strength.map((s, i) => ({ i, perf: s + gaussian(rng, 7) }));
    perf.sort((a, b) => b.perf - a.perf);
    perf.forEach((row, k) => {
      const r = residual({ expectedRank: row.i + 1, actualRank: k + 1, fieldSize: n, status: 'FIN' });
      form[row.i] = updateForm(form[row.i], r);
    });
    if (round >= 50) samples.push(...form);
  }
  const s = sd(samples);
  assert.ok(s >= 1.2 && s <= 3, `form σ = ${s.toFixed(3)}`);
  assert.ok(Math.abs(mean(samples)) < 0.3);
});

// ------------------------------------------------------------------ morale

test('roundMoraleDelta sums the applicable terms', () => {
  close(roundMoraleDelta({ rank: 1, status: 'FIN', residual: 5, teammate: 'beat' }), 3 + 2 + 1);
  close(roundMoraleDelta({ rank: 3, status: 'FIN', residual: 0, lostToTeammate: true }), 1.5 - 1);
  close(roundMoraleDelta({ rank: null, status: 'DNF_CRASH', residual: -6 }), -4 - 2.4);
  close(roundMoraleDelta({ rank: null, status: 'DNF_MECH', residual: null }), -2);
  close(roundMoraleDelta({}), 0);
});

test('morale stays within [5, 95] and reverts to 55', () => {
  const rng = mulberry32(99);
  let m = 55;
  for (let i = 0; i < 20000; i++) {
    m = applyMorale(m, gaussian(rng, 15) + (rng() < 0.01 ? MORALE.SACKED : 0));
    assert.ok(m >= MORALE.MIN && m <= MORALE.MAX, `m=${m}`);
  }
  for (const start of [5, 95, 30, 80]) {
    let x = start;
    for (let i = 0; i < 200; i++) x = applyMorale(x, 0);
    assert.ok(Math.abs(x - 55) < 0.01, `start ${start} → ${x}`);
  }
  // realistic per-round deltas (±2-ish) keep morale mostly within ±9·2 of neutral
  const r2 = mulberry32(3);
  const ms = [];
  let y = 55;
  for (let i = 0; i < 20000; i++) { y = applyMorale(y, roundMoraleDelta({ rank: 10, status: 'FIN', residual: gaussian(r2, 5) })); ms.push(y); }
  assert.ok(Math.abs(mean(ms) - 55) < 1.5, `mean ${mean(ms)}`);
  assert.ok(sd(ms) > 3 && sd(ms) < 12, `sd ${sd(ms)}`);
  assert.equal(bumpMorale(10, -20), 5);
  assert.equal(bumpMorale(90, 20), 95);
});

// ------------------------------------------------------------------ development

test('a rookie at 34 with potential 75 reaches 60–72 by age 25 (8 seasons)', () => {
  const finals = [];
  for (let seed = 1; seed <= 400; seed++) {
    const rng = rngFor(seed, 28, 'dev');
    // age 17 in season 1 → 8 rollovers (seasons 1..8) → age 25 in season 9
    const p = person({ birthYear: BASE_YEAR + 1 - 17, primary: 'gp', skills: { gp: 34, touring: crossSkillInitial(34, 'touring', 'gp') }, potential: 75 });
    for (let s = 1; s <= 8; s++) developPerson(p, s, rng);
    assert.equal(age(p, 9), 25);
    finals.push(p.skills.gp);
    assert.ok(p.skills.touring < p.skills.gp);
  }
  const m = mean(finals);
  const inRange = finals.filter((x) => x >= 60 && x <= 72).length / finals.length;
  assert.ok(m >= 60 && m <= 72, `mean ${m.toFixed(2)}`);
  assert.ok(inRange >= 0.95, `in range ${inRange}`);
});

test('developPerson: plateau 29–30, decline bands after 30, carry-over × SIM', () => {
  const rng = mulberry32(5);
  const p = person({ birthYear: BASE_YEAR + 5 - 30 });         // age 30 in season 5
  developPerson(p, 5, rng);
  assert.equal(p.skills.gp, 80);
  const q = person({ birthYear: BASE_YEAR + 5 - 38 });          // age 38: lose U(2,4)
  developPerson(q, 5, rng);
  const lost = 80 - q.skills.gp;
  assert.ok(lost >= 2 && lost <= 4, `lost ${lost}`);
  close(75 - q.skills.endurance, lost * similarity('gp', 'endurance'), 1e-9);
  const r = person({ birthYear: BASE_YEAR + 5 - 32 });
  developPerson(r, 5, rng);
  assert.ok(80 - r.skills.gp >= 0 && 80 - r.skills.gp <= 1.5);
});

test('retirement by 42 is certain; age hazard ≈ base + perYear·(age − 34)', () => {
  const rng = mulberry32(11);
  for (let a = 42; a <= 50; a++) {
    for (let i = 0; i < 50; i++) assert.equal(shouldRetire(person({ birthYear: BASE_YEAR + 3 - a }), 3, rng), true);
  }
  assert.equal(retirementCheck(person({ birthYear: BASE_YEAR + 3 - 42 }), 3, rng).reason, 'forced');
  // cohort from age 30: everyone retired by 42
  for (let i = 0; i < 500; i++) {
    const r = rngFor(i, 0, 'retire');
    const p = person({ birthYear: BASE_YEAR - 30 });
    let retiredAt = null;
    for (let s = 0; s < 20 && retiredAt == null; s++) {
      developPerson(p, s, r);
      if (shouldRetire(p, s, r)) retiredAt = age(p, s);
    }
    assert.ok(retiredAt != null && retiredAt <= 42, `retired at ${retiredAt}`);
  }
  // hazard at 34 ≈ 8 %, at 36 ≈ 32 %; under 34 (good skill, contracted) ≈ 0
  for (const [a, p] of [[34, 0.08], [36, 0.32], [30, 0]]) {
    let n = 0;
    for (let i = 0; i < 4000; i++) if (shouldRetire(person({ birthYear: BASE_YEAR + 3 - a }), 3, rng)) n++;
    assert.ok(Math.abs(n / 4000 - p) < 0.025, `age ${a}: ${n / 4000}`);
  }
  // unsigned FA and low skill
  assert.equal(retirementCheck(person({ birthYear: BASE_YEAR + 3 - 24, status: 'free_agent', seasonsUnsigned: 3 }), 3, rng).reason, 'unsigned');
  assert.equal(retirementCheck(person({ birthYear: BASE_YEAR + 3 - 28, skills: { gp: 24 } }), 3, rng).reason, 'low_skill');
  assert.equal(shouldRetire(person({ birthYear: BASE_YEAR + 3 - 27, skills: { gp: 24 } }), 3, rng), false);
  assert.equal(shouldRetire(person({ status: 'retired', birthYear: BASE_YEAR - 60 }), 3, rng), false);
});

test('developTeam: mean reversion, P/R bonus, clamps, reliability target', () => {
  const rng = mulberry32(21);
  const paces = [];
  const team = { id: 't0001', leagueId: 'gp-2', pace: 90, reliability: 60 };
  for (let s = 0; s < 3000; s++) {
    developTeam(team, { tierMean: { pace: 57 } }, rng);
    if (s > 100) paces.push(team.pace);
  }
  assert.ok(Math.abs(mean(paces) - 57) < 1, `mean pace ${mean(paces)}`);
  assert.ok(sd(paces) > 4.5 && sd(paces) < 7, `sd ${sd(paces)}`);   // stationary σ ≈ 5.7 (Appendix A)
  let promo = 0, rel = 0;
  const N = 2000;
  for (let i = 0; i < N; i++) {
    promo += developTeam({ leagueId: 'gp-1', pace: 60, reliability: 88 }, { promoted: true, tierMean: 60 }, rng).pace;
    rel += developTeam({ leagueId: 'gp-3', pace: 60, reliability: 76 }, { relegated: true, tierMean: 60 }, rng).pace;
  }
  assert.ok(Math.abs(promo / N - 64) < 0.3 && Math.abs(rel / N - 57) < 0.3);
  const lo = developTeam({ leagueId: 'gp-4', pace: 20, reliability: 70 }, { relegated: true, tierMean: 20 }, mulberry32(1));
  assert.ok(lo.pace >= DEV.TEAM_PACE.MIN);
  const rels = [];
  const t2 = { leagueId: 'rally-1', pace: 80, reliability: 50 };
  for (let s = 0; s < 500; s++) { developTeam(t2, { tierMean: 80 }, rng); if (s > 50) rels.push(t2.reliability); }
  assert.ok(Math.abs(mean(rels) - 88) < 1.5);
});

test('reassignPrimary needs ≥ 16 starts and a higher skill', () => {
  const p = person({ skills: { gp: 70, touring: 74, drift: 90 }, starts: { gp: 50, touring: 16, drift: 15 } });
  assert.equal(reassignPrimary(p), 'touring');
  assert.equal(p.primary, 'touring');
  const q = person({ skills: { gp: 70, touring: 70 }, starts: { touring: 40 } });
  assert.equal(reassignPrimary(q), 'gp');   // tie keeps current
  const cd = person({ role: 'codriver', primary: 'rally', skills: { rally: 50, gp: 90 }, starts: { gp: 99 } });
  assert.equal(reassignPrimary(cd), 'rally');
});

test('development is deterministic for the same rng', () => {
  const run = () => {
    const rng = rngFor(42, 28, 'rollover');
    const p = person({ birthYear: BASE_YEAR - 18 });
    const t = { leagueId: 'drift-3', pace: 44, reliability: 75 };
    for (let s = 0; s < 10; s++) { developPerson(p, s, rng); developTeam(t, { tierMean: 44 }, rng); shouldRetire(p, s, rng); }
    return JSON.stringify([p, t]);
  };
  assert.equal(run(), run());
});
