import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTrack, STARTER_TRACK } from '../src/track.js';

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------
// Fail-first run (recorded before src/clearance.js existed):
//   node --test tests/clearance.test.js
//   -> 12 tests: 2 analytical baselines pass, 10 fail on the missing audit
//      module (`src/clearance.js must export auditClearance()`).
//   The missing module alone is not the repro. The baselines that do run show
//   the behavioural gap the helper closes:
//   1. nearest-sample check on the coarse crossing fixture: the closest
//      sample pair is 10.0 m apart, so a sample-only check misses a real
//      crossing (the rail segments intersect at 0 m between samples).
//   2. plan-view check on the flyover fixture: horizontal distance is 0.0 m
//      where the rails are safely 6.0 m apart vertically.
// Worst case measured after implementation (64-part route, 6163 samples):
//   6162 segments, 56,010 broad-phase candidates, 3,777 exact segment pairs
//   (0.020% of all pairs), 44 ms worst observed on the development machine. Printed by the
//   bounded-scale test as `clearance diagnostics` on every npm test run.
//
// The dynamic import keeps the analytical baseline tests runnable in the
// fail-first state instead of failing the whole file at load time.
const clearanceModule = await import('../src/clearance.js').catch(() => null);
const auditClearance = clearanceModule?.auditClearance;
const DEFAULT_CLEARANCE = clearanceModule?.DEFAULT_CLEARANCE;
const DEFAULT_MIN_ARC_GAP = clearanceModule?.DEFAULT_MIN_ARC_GAP;

function requireAudit() {
  assert.equal(typeof auditClearance, 'function', 'src/clearance.js must export auditClearance()');
}

// ---------------------------------------------------------------------------
// Fixtures: minimal sampled geometry with only s, x, y, z, partIndex.
// ---------------------------------------------------------------------------

// Emit samples along connected polylines, `step` metres apart. Each part's
// first point is the previous part's last point (the boundary sample keeps the
// previous part's partIndex, matching the track contract of endpoint ownership).
function makeTrack(parts, { step = 0.5 } = {}) {
  const samples = [];
  let s = 0;
  for (const { partIndex, points } of parts) {
    if (samples.length === 0) {
      const [x, y, z] = points[0];
      samples.push({ s: 0, x, y, z, partIndex });
    }
    for (let k = 1; k < points.length; k += 1) {
      const [ax, ay, az] = points[k - 1];
      const [bx, by, bz] = points[k];
      const length = Math.hypot(bx - ax, by - ay, bz - az);
      const steps = Math.max(1, Math.ceil(length / step));
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        samples.push({
          s: s + length * t,
          x: ax + (bx - ax) * t,
          y: ay + (by - ay) * t,
          z: az + (bz - az) * t,
          partIndex,
        });
      }
      s += length;
    }
  }
  return samples;
}

// Two rails crossing at right angles at the origin. The connector loops far
// away so the two crossing passages are nonadjacent along the route.
function crossingTrack({ step = 0.5 } = {}) {
  return makeTrack([
    { partIndex: 0, points: [[-10, 0, 0], [10, 0, 0]] },
    { partIndex: 1, points: [[10, 0, 0], [30, 0, 0], [30, 0, -20], [0, 0, -20], [0, 0, -10]] },
    { partIndex: 2, points: [[0, 0, -10], [0, 0, 10]] },
  ], { step });
}

// Same plan-view crossing, but the second rail flies 6 m above the first.
function flyoverTrack() {
  return makeTrack([
    { partIndex: 0, points: [[-10, 0, 0], [10, 0, 0]] },
    { partIndex: 1, points: [[10, 0, 0], [30, 0, 0], [30, 0, -20], [0, 6, -20], [0, 6, -10]] },
    { partIndex: 2, points: [[0, 6, -10], [0, 6, 10]] },
  ]);
}

// One continuous straight rail split across eight adjacent parts.
function continuousTrack() {
  const parts = [];
  for (let i = 0; i < 8; i += 1) {
    parts.push({ partIndex: i, points: [[i * 10, 0, 0], [(i + 1) * 10, 0, 0]] });
  }
  return makeTrack(parts);
}

// Closed rectangle: the last part ends exactly where the first begins.
function closedRectangleTrack() {
  return makeTrack([
    { partIndex: 0, points: [[0, 0, 0], [20, 0, 0]] },
    { partIndex: 1, points: [[20, 0, 0], [20, 0, 10]] },
    { partIndex: 2, points: [[20, 0, 10], [0, 0, 10]] },
    { partIndex: 3, points: [[0, 0, 10], [0, 0, 0]] },
  ]);
}

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function planDist(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

// Brute-force nearest pair of *samples*, the naive baseline a segment-aware
// audit has to beat. Pairs closer than minArcGap along the route are the same
// continuous rail and are skipped, like the audit does. `parts` limits the
// comparison to two pieces of interest.
function nearestSamplePair(samples, { measure = dist3, minArcGap = 8, parts = null } = {}) {
  let best = { distance: Infinity, a: null, b: null };
  for (let i = 0; i < samples.length; i += 1) {
    if (parts && !parts.includes(samples[i].partIndex)) continue;
    for (let j = i + 1; j < samples.length; j += 1) {
      if (parts && !parts.includes(samples[j].partIndex)) continue;
      if (samples[j].s - samples[i].s < minArcGap) continue;
      const distance = measure(samples[i], samples[j]);
      if (distance < best.distance) best = { distance, a: samples[i], b: samples[j] };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Analytical baselines (run with or without the audit module)
// ---------------------------------------------------------------------------

test('analytical baseline: nearest-sample check misses a between-sample crossing', () => {
  const samples = crossingTrack({ step: 100 });
  const nearest = nearestSamplePair(samples);

  // With coarse samples the rails cross strictly between sample points, so
  // every sample pair is far apart even though the polylines intersect.
  assert.ok(nearest.distance > 9,
    `nearest sample pair should be far from the crossing, got ${nearest.distance.toFixed(3)} m`);
  console.info(`clearance diagnostics: coarse crossing nearest sample pair = ${nearest.distance.toFixed(3)} m (segments intersect at 0 m)`);
});

test('analytical baseline: plan-view distance flags a safe flyover', () => {
  const samples = flyoverTrack();
  const parts = [0, 2]; // the two rails that cross in plan view
  const nearest = nearestSamplePair(samples, { parts });
  const nearestPlan = nearestSamplePair(samples, { parts, measure: planDist });

  assert.ok(nearest.distance > 5.9,
    `flyover rails are vertically separated, got ${nearest.distance.toFixed(3)} m in 3-D`);
  assert.ok(nearestPlan.distance < 0.01,
    `plan view alone would flag the flyover, got ${nearestPlan.distance.toFixed(3)} m`);
  console.info(`clearance diagnostics: flyover 3-D = ${nearest.distance.toFixed(3)} m, plan view = ${nearestPlan.distance.toFixed(3)} m`);
});

// ---------------------------------------------------------------------------
// Audit behaviour
// ---------------------------------------------------------------------------

test('crossing nonadjacent rails are reported with exact implicated pieces', () => {
  requireAudit();
  const samples = crossingTrack();
  const result = auditClearance(samples);

  assert.equal(result.ok, false, 'a physical rail crossing must not pass');
  assert.ok(result.violationCount >= 1);
  assert.deepEqual(result.implicatedParts, [0, 2], 'both crossing pieces must be implicated');
  const pairKeys = new Set(result.violations.map((v) => `${v.a.segmentIndex}:${v.b.segmentIndex}`));
  assert.equal(pairKeys.size, result.violations.length, 'each segment pair is reported once');
  assert.equal(result.violationCount, result.violations.length);
  assert.ok(result.minDistance < 1e-9, `crossing distance should be ~0, got ${result.minDistance}`);
  assert.ok(result.closest, 'a violating layout must return the closest pair');
  assert.ok(result.closest.distance < DEFAULT_CLEARANCE);
  assert.deepEqual(
    [result.closest.a.partIndex, result.closest.b.partIndex].sort((x, y) => x - y),
    [0, 2],
  );
  assert.ok(result.closest.a.s >= 0 && result.closest.a.s <= 20);
  assert.ok(result.closest.b.s >= 100 && result.closest.b.s <= 120);
  assert.ok(Math.abs(result.closest.arcGap - 100) < 1e-9,
    `arc gap should be ~100 m, got ${result.closest.arcGap}`);
  const measured = Math.hypot(
    result.closest.pointA.x - result.closest.pointB.x,
    result.closest.pointA.y - result.closest.pointB.y,
    result.closest.pointA.z - result.closest.pointB.z,
  );
  assert.ok(Math.abs(measured - result.closest.distance) < 1e-9,
    'reported distance must match the reported closest points');
  for (const violation of result.violations) {
    assert.ok(violation.distance < DEFAULT_CLEARANCE);
    assert.ok(violation.arcGap >= DEFAULT_MIN_ARC_GAP - 1e-9,
      'violations must never come from the same local rail');
  }
});

test('a crossing between samples is caught by segment-to-segment measurement', () => {
  requireAudit();
  const samples = crossingTrack({ step: 100 });
  const nearest = nearestSamplePair(samples);
  assert.ok(nearest.distance > 9, 'fixture must have no close sample pair');

  const result = auditClearance(samples);
  assert.equal(result.ok, false, 'segment-aware audit must catch the between-sample crossing');
  assert.ok(result.minDistance < 1e-9,
    `segment distance at the crossing should be ~0, nearest samples were ${nearest.distance.toFixed(3)} m apart`);
  assert.deepEqual(result.implicatedParts, [0, 2]);
});

test('a vertically separated flyover is safe: 3-D separation, not plan view', () => {
  requireAudit();
  const result = auditClearance(flyoverTrack());

  assert.equal(result.ok, true, 'a 6 m vertical flyover must clear a 2.5 m envelope');
  assert.equal(result.violationCount, 0);
  assert.deepEqual(result.violations, []);
  assert.ok(result.minDistance > 5.9, `3-D minimum should stay ~6 m, got ${result.minDistance}`);
});

test('adjacent pieces on one continuous rail are not violations', () => {
  requireAudit();
  const result = auditClearance(continuousTrack());

  assert.equal(result.ok, true, 'one continuous rail must never clear against itself');
  assert.equal(result.violationCount, 0);
  assert.ok(result.stats.localPairsSkipped > 0,
    'the arc-length filter must actually skip close local pairs (otherwise this fixture proves nothing)');

  // With no arc allowance even neighbouring segments are distinct passages.
  const strict = auditClearance(continuousTrack(), { minArcGap: 0 });
  assert.equal(strict.ok, false, 'minArcGap is the documented local-rail threshold');
});

test('closed seam is skipped only when the closed wrap is opted in', () => {
  requireAudit();
  const samples = closedRectangleTrack();

  const open = auditClearance(samples);
  assert.equal(open.ok, false, 'without wrap the coincident seam reads as a crossing');
  assert.ok(open.violations.some((v) =>
    [v.a.partIndex, v.b.partIndex].sort((x, y) => x - y).join() === '0,3'));
  assert.ok(open.minDistance < 1e-9);

  const closed = auditClearance(samples, { closed: true });
  assert.equal(closed.ok, true, 'with wrap the seam is local rail');
  assert.equal(closed.violationCount, 0);
  assert.ok(closed.stats.localPairsSkipped > open.stats.localPairsSkipped);
});

test('closed wrap does not hide a genuine nonadjacent crossing', () => {
  requireAudit();
  const result = auditClearance(crossingTrack(), { closed: true });

  assert.equal(result.ok, false);
  assert.deepEqual(result.implicatedParts, [0, 2]);
});

test('an open seam cannot hide a crossing between the first and last rail segments', () => {
  const samples = [
    { s: 0, x: 0, y: 0, z: 0, partIndex: 0 },
    { s: 20, x: 20, y: 0, z: 0, partIndex: 0 },
    { s: 30, x: 20, y: 0, z: 10, partIndex: 1 },
    { s: 40, x: -5, y: 0, z: 10, partIndex: 2 },
    { s: 50, x: -5, y: 0, z: -2, partIndex: 3 },
    { s: 60, x: 5, y: 0, z: 2, partIndex: 4 },
  ];

  const result = auditClearance(samples, { closed: true });
  assert.equal(result.closed, false);
  assert.equal(result.ok, false);
  assert.equal(result.minDistance, 0);
  assert.deepEqual(result.implicatedParts, [0, 4]);
});

test('existing corrected loop clears at 2.5 m and matches the sample-based contract', () => {
  requireAudit();
  const ids = ['station', 'lift', 'drop', 'loop', 'brake', 'station'];
  const samples = buildTrack(ids);
  const result = auditClearance(samples);

  // Independent brute-force sample baseline from tests/geometry-regressions.js.
  let sampleMin = Infinity;
  for (let i = 0; i < samples.length; i += 1) {
    for (let j = i + 1; j < samples.length; j += 1) {
      if (samples[j].s - samples[i].s < DEFAULT_MIN_ARC_GAP) continue;
      sampleMin = Math.min(sampleMin, dist3(samples[i], samples[j]));
    }
  }

  console.info(
    `clearance diagnostics: corrected loop segment min = ${result.minDistance.toFixed(4)} m, ` +
    `sample min = ${sampleMin.toFixed(4)} m, pairs ${result.stats.testedPairs}`,
  );
  assert.equal(result.ok, true,
    `corrected loop must clear 2.5 m, closest was ${result.minDistance.toFixed(4)} m`);
  assert.ok(result.minDistance >= 2.5);
  // Segment-to-segment distance can only be at or below point-to-point distance.
  assert.ok(result.minDistance <= sampleMin + 1e-9,
    'segment audit must not be looser than the sample-based check');
  assert.deepEqual(result.implicatedParts, []);
});

test('safe and impossible layouts: starter track passes, a pretzel does not', () => {
  requireAudit();
  const safe = auditClearance(buildTrack(STARTER_TRACK));
  assert.equal(safe.ok, true, 'STARTER_TRACK is a safe layout');
  assert.ok(safe.minDistance >= 2.5);

  const impossible = auditClearance(crossingTrack());
  assert.equal(impossible.ok, false, 'a self-crossing layout is impossible');
  assert.ok(impossible.conflicts.length >= 1, 'conflicts group the implicated pieces');
  assert.equal(
    impossible.conflicts.reduce((sum, conflict) => sum + conflict.count, 0),
    impossible.violationCount,
    'conflicts must account for every violation',
  );
  for (const conflict of impossible.conflicts) {
    assert.ok(conflict.partA < conflict.partB);
    assert.ok(conflict.count >= 1);
    assert.ok(conflict.minDistance <= conflict.closest.distance + 1e-12);
  }
});

test('input samples are preserved and malformed geometry is rejected', () => {
  requireAudit();
  const samples = crossingTrack();
  const snapshot = structuredClone(samples);
  auditClearance(samples);
  assert.deepEqual(samples, snapshot, 'the audit must not mutate legacy track samples');

  assert.throws(() => auditClearance(null), TypeError);
  assert.throws(() => auditClearance([{ s: 0, x: 0, y: 0, partIndex: 0 }]), TypeError);
  assert.throws(() => auditClearance([
    { s: 1, x: 0, y: 0, z: 0, partIndex: 0 },
    { s: 1, x: 1, y: 0, z: 0, partIndex: 1 },
  ]), TypeError);
  assert.throws(() => auditClearance(samples, { clearance: 0 }), RangeError);
  assert.throws(() => auditClearance(samples, { minArcGap: -1 }), RangeError);
});

test('summary audit reports dense crossing evidence without retaining segment details', () => {
  const samples = buildTrack(['station', ...Array(12).fill('curve-left'), 'station']);
  const full = auditClearance(samples);
  const summary = auditClearance(samples, { includeDetails: false });

  assert.ok(full.violationCount > 1000);
  assert.equal(summary.ok, false);
  assert.equal(summary.violationCount, full.violationCount);
  assert.deepEqual(summary.implicatedParts, full.implicatedParts);
  assert.deepEqual(summary.closest, full.closest);
  assert.equal(summary.violations.length, 0);
  assert.equal(summary.conflicts.length, 0);
});

test('bounded scale: a full 64-part route audits in near-linear pair work', () => {
  requireAudit();
  const cycle = ['lift', 'drop', 'hill', 'curve', 'loop', 'launch', 'brake', 'straight'];
  const ids = ['station', ...Array.from({ length: 62 }, (_, i) => cycle[i % cycle.length]), 'station'];
  const samples = buildTrack(ids);

  const started = process.hrtime.bigint();
  const result = auditClearance(samples);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

  const allPairs = (result.segmentCount * (result.segmentCount - 1)) / 2;
  console.info(
    `clearance diagnostics: 64-part route samples=${result.sampleCount} segments=${result.segmentCount} ` +
    `candidates=${result.stats.candidatePairs} tested=${result.stats.testedPairs} ` +
    `(${(100 * result.stats.testedPairs / allPairs).toFixed(3)}% of all pairs) ${elapsedMs.toFixed(1)} ms`,
  );

  assert.equal(result.segmentCount, result.sampleCount - 1);
  assert.ok(result.stats.testedPairs <= result.stats.candidatePairs);
  assert.ok(result.stats.candidatePairs < result.segmentCount * 50,
    `spatial index should keep candidates local: ${result.stats.candidatePairs} for ${result.segmentCount} segments`);
  assert.ok(result.stats.testedPairs < result.segmentCount * 10,
    `arc filter and grid should keep exact work local: ${result.stats.testedPairs} tests`);
  assert.ok(elapsedMs < 2000, `64-part audit took ${elapsedMs.toFixed(1)} ms, expected well under 2 s`);

  const again = auditClearance(samples);
  assert.deepEqual(again, result, 'the audit must be deterministic');
});
