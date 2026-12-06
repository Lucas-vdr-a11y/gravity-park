import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrack } from '../src/track.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------
// One loop — exactly the blocked draft named in .night/FINDINGS.md:
// `station,lift,drop,loop,brake,station` ("complete but loop self-distance
// 0.09 m"). The loop is partIndex 3 of this track.
const LOOP_DRAFT = ['station', 'lift', 'drop', 'loop', 'brake', 'station'];

// ---------------------------------------------------------------------------
// Contract constants (.night/FINDINGS.md, "Geometry changes needed")
// ---------------------------------------------------------------------------
// Minimum 3-D distance between two non-neighboring rail passages.
// FINDINGS: a ~4 m lateral grade separation across the loop raises the min
// self-distance to 3.08 m (> 2.5 m clearance); 3 m gives 2.35 m (too close).
// So the fixed loop must keep every non-neighboring pair >= 2.5 m apart.
const CLEARANCE_M = 2.5;

// Samples are 0.5 m apart on one continuous rail (src/track.js SAMPLE_STEP).
// Pairs closer than this along s are the same local rail segment: a train
// occupies exactly one point at a time, so they must be allowed to be
// arbitrarily close. The clearance contract only guards *distinct* rail
// passages separated in arc -- the loop's return leg passing the entry leg
// (~44 m later in s, yet ~0.09 m away in 3-D today) -- which is the
// self-intersection / self-proximity risk.
const MIN_ARC_GAP_M = 8;
const SAMPLE_STEP_M = 0.5;

// Measured max |chord - deltaS| on this track is ~1.1e-4 m (loop peak
// curvature k = 1/7 over a 0.5 m step). The tolerance stays true to arc
// length without accepting coarse approximations.
const CHORD_TOLERANCE_M = 5e-4;

// Max tangent turn between consecutive 0.5 m samples. Measured max is
// 0.071 rad at the loop's peak curvature; part boundaries have zero
// curvature by contract, so any real kink shows up well above this.
const MAX_TANGENT_TURN_RAD = 0.2;

// ---------------------------------------------------------------------------
// Helpers (independent fixture math, no reliance on src/track.js internals)
// ---------------------------------------------------------------------------
function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function tangentOf(sample) {
  const horizontal = Math.cos(sample.pitch);
  return [
    horizontal * Math.cos(sample.heading),
    Math.sin(sample.pitch),
    horizontal * Math.sin(sample.heading),
  ];
}

function turnBetween(a, b) {
  const ta = tangentOf(a);
  const tb = tangentOf(b);
  const dot = Math.max(-1, Math.min(1, ta[0] * tb[0] + ta[1] * tb[1] + ta[2] * tb[2]));
  return Math.acos(dot);
}

// Closest pair of samples separated by at least `minArcGap` along s.
// Returns { minDist, a, b }; minDist is Infinity when no such pair exists.
function closestNonNeighboring(samples, minArcGap) {
  let best = { minDist: Infinity, a: null, b: null };
  for (let i = 0; i < samples.length; i += 1) {
    for (let j = i + 1; j < samples.length; j += 1) {
      if (samples[j].s - samples[i].s < minArcGap) continue;
      const d = dist3(samples[i], samples[j]);
      if (d < best.minDist) best = { minDist: d, a: samples[i], b: samples[j] };
    }
  }
  return best;
}

function assertSampleHealthy(sample, index) {
  for (const key of ['s', 'x', 'y', 'z', 'pitch', 'heading', 'bank', 'kVertical', 'kHorizontal']) {
    assert.ok(Number.isFinite(sample[key]), `sample[${index}].${key} should be finite`);
  }
  assert.ok(sample.y >= -0.01, `sample[${index}] should be grounded (y >= -0.01 m), got y=${sample.y}`);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('loop draft builds with finite, grounded, continuous geometry', () => {
  const samples = buildTrack(LOOP_DRAFT);
  assert.ok(samples.length >= 2, 'track should have start and end samples');
  assert.equal(samples[0].s, 0, 'first sample should start at s=0');

  let maxTurn = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    assertSampleHealthy(sample, i);
    if (i > 0) {
      const prev = samples[i - 1];
      assert.ok(sample.s > prev.s, `s should increase at sample ${i}`);
      assert.ok(sample.partIndex >= prev.partIndex, `partIndex should not go backwards at sample ${i}`);
      assert.ok(sample.partIndex <= prev.partIndex + 1,
        `partIndex should advance by at most 1 at sample ${i}`);
      maxTurn = Math.max(maxTurn, turnBetween(prev, sample));
    }
  }
  assert.ok(maxTurn <= MAX_TANGENT_TURN_RAD,
    `max tangent turn should stay below kink territory, got ${maxTurn.toFixed(4)} rad`);

  const totalLength = samples[samples.length - 1].s;
  assert.ok(totalLength > 20 && totalLength < 5000, `track length should be plausible, got ${totalLength}m`);

  // Every part of the draft must appear in the samples.
  const seen = new Set(samples.map((sample) => sample.partIndex));
  for (let i = 0; i < LOOP_DRAFT.length; i += 1) {
    assert.ok(seen.has(i), `partIndex ${i} (${LOOP_DRAFT[i]}) should appear in samples`);
  }
});

test('loop length matches independent fixture math', () => {
  const samples = buildTrack(LOOP_DRAFT);
  const loopSamples = samples.filter((sample) => sample.part === 'loop');
  assert.ok(loopSamples.length > 10, 'loop should contribute many samples');

  // The loop part spans from the end of the drop (first loop sample minus
  // one sample step) to the last loop sample.
  const loopStartS = loopSamples[0].s - SAMPLE_STEP_M;
  const loopEndS = loopSamples[loopSamples.length - 1].s;
  const loopSpan = loopEndS - loopStartS;

  // Independent math: Lc = 2*pi*R - Lt (circumference minus the two
  // transitions), L = Lc + 2*Lt = 2*pi*R + Lt, with R = 7 m, Lt = 14 m.
  const R = 7;
  const Lt = 14;
  const expectedLoopLen = TAU * R + Lt;
  assert.ok(Math.abs(loopSpan - expectedLoopLen) < 1e-9,
    `loop span should equal 2*pi*R + Lt = ${expectedLoopLen.toFixed(6)} m, got ${loopSpan.toFixed(6)} m`);

  // Independent math: samples at 0.5, 1.0, ... < L, plus the endpoint L.
  const expectedCount = Math.floor((expectedLoopLen - 1e-6 - SAMPLE_STEP_M) / SAMPLE_STEP_M) + 2;
  assert.equal(loopSamples.length, expectedCount,
    `loop should have ${expectedCount} samples at ${SAMPLE_STEP_M} m steps, got ${loopSamples.length}`);
});

test('loop grade-separates with a nontrivial heading offset', () => {
  const samples = buildTrack(LOOP_DRAFT);
  const closest = closestNonNeighboring(samples, MIN_ARC_GAP_M);

  // Fail-first proof (recorded before the grade-separation fix): closest
  // non-neighboring pair was ~0.09 m apart at s 138.000 <-> 181.500 (arc gap
  // 43.500 m, same loop part), reproducing the .night/FINDINGS.md crossing
  // where the loop's return leg passed its entry leg.
  console.info(
    'loop self-proximity: closest non-neighboring pair =',
    closest.minDist.toFixed(5), 'm at s',
    closest.a.s.toFixed(3), '<->', closest.b.s.toFixed(3),
    '(arc gap', (closest.b.s - closest.a.s).toFixed(3), 'm, parts',
    closest.a.partIndex, '<->', closest.b.partIndex, ')',
    'A:', closest.a.x.toFixed(3), closest.a.y.toFixed(3), closest.a.z.toFixed(3),
    'B:', closest.b.x.toFixed(3), closest.b.y.toFixed(3), closest.b.z.toFixed(3),
  );

  const loopSamples = samples.filter((sample) => sample.part === 'loop');
  const baseHeading = loopSamples[0].heading;
  const midLoop = loopSamples[Math.floor(loopSamples.length / 2)];
  const midHeadingDeviation = Math.abs(midLoop.heading - baseHeading);

  assert.ok(
    midHeadingDeviation >= 0.15,
    `mid-loop should carry a nontrivial heading offset for grade separation, got ${midHeadingDeviation.toFixed(4)} rad (base ${baseHeading.toFixed(4)} rad)`,
  );
});

test('clearance contract: non-neighboring rails stay >= 2.5 m apart', () => {
  const samples = buildTrack(LOOP_DRAFT);
  const closest = closestNonNeighboring(samples, MIN_ARC_GAP_M);

  // RED before the loop grade-separation fix: the loop's return leg passes
  // the entry leg at ~0.09 m (< 2.5 m), see .night/FINDINGS.md.
  // Test-first regression guard: no source change in this commit; this
  // assertion passes once min self-distance >= CLEARANCE_M.
  assert.ok(
    closest.minDist >= CLEARANCE_M,
    `clearance contract violated: closest non-neighboring pair is ${closest.minDist.toFixed(5)} m apart ` +
      `(s ${closest.a.s.toFixed(3)} <-> ${closest.b.s.toFixed(3)}, arc gap ${(closest.b.s - closest.a.s).toFixed(3)} m), ` +
      `required >= ${CLEARANCE_M} m`,
  );
});

test('finite continuity and grounded geometry across the whole track', () => {
  const samples = buildTrack(LOOP_DRAFT);
  assert.ok(samples.length >= 2);

  for (let i = 0; i < samples.length; i += 1) {
    assertSampleHealthy(samples[i], i);
    if (i > 0) {
      assert.ok(samples[i].s > samples[i - 1].s, `s should increase at sample ${i}`);
    }
  }

  // No part boundary may introduce a kink: zero end curvature / continuous
  // pitch and heading keep consecutive tangent turns small.
  let maxTurn = 0;
  for (let i = 1; i < samples.length; i += 1) {
    maxTurn = Math.max(maxTurn, turnBetween(samples[i - 1], samples[i]));
  }
  assert.ok(maxTurn <= MAX_TANGENT_TURN_RAD,
    `max tangent turn should stay well below a kink, got ${maxTurn.toFixed(4)} rad`);
});

test('true speed / arc-length consistency: chord per sample equals the arc step', () => {
  const samples = buildTrack(LOOP_DRAFT);
  let maxErr = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const deltaS = samples[i].s - samples[i - 1].s;
    assert.ok(deltaS > 0, `arc step should be positive at sample ${i}`);
    const chord = dist3(samples[i - 1], samples[i]);
    // Analytically a chord never exceeds its arc; numerically Simpson
    // integration can exceed it by 1 ulp on flat elements, hence the tiny
    // allowance. The remaining defect is pure curvature, ~1.1e-4 m at the
    // loop's peak curvature (k = 1/7, step 0.5 m).
    assert.ok(chord <= deltaS + 1e-9, `chord should not exceed arc step at sample ${i}`);
    maxErr = Math.max(maxErr, Math.abs(deltaS - chord));
  }

  assert.ok(maxErr <= CHORD_TOLERANCE_M,
    `s should be a true arc-length parameter (max |deltaS - chord| = ${maxErr.toExponential(2)} m, ` +
      `tolerance ${CHORD_TOLERANCE_M} m)`);
  // Local per-sample check against the reported deltaS: constant speed in s
  // covers true distance deltaS per sample. No comparison against coarse
  // total-length approximations.
});
