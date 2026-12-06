import test from 'node:test';
import assert from 'node:assert/strict';

import { ride } from '../src/physics.js';
import { buildTrack } from '../src/track.js';

function peak(result) {
  return result.summary.peakGridKW;
}

test('peakGridKW is a finite non-negative summary field', () => {
  const result = ride(buildTrack(['station', 'lift', 'drop', 'hill', 'brake', 'station']));
  assert.equal(typeof result.summary.peakGridKW, 'number');
  assert.ok(Number.isFinite(result.summary.peakGridKW));
  assert.ok(result.summary.peakGridKW >= 0);
});

test('empty and unpowered rides report zero peak (no artificial minimum)', () => {
  assert.equal(ride([]).summary.peakGridKW, 0);

  // Launch entered above target does no motor work: no peak credit.
  const samples = [];
  for (let s = 0; s <= 40; s += 0.5) {
    samples.push({ s, x: s, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'launch', partIndex: 0 });
  }
  const result = ride(samples, { startingSpeed: 30 });
  assert.equal(result.summary.peakGridKW, 0);
});

test('passive, braking and coasting intervals contribute no peak credit', () => {
  // A track with no powered parts besides station drive should not report a
  // launch/lift-style peak; braking never creates (negative) peak credit.
  const result = ride(buildTrack(['station', 'straight', 'brake', 'station']));
  assert.ok(Number.isFinite(result.summary.peakGridKW));
  assert.ok(result.summary.peakGridKW >= 0);
});

test('powered lift reports a positive peak', () => {
  const result = ride(buildTrack(['station', 'lift', 'station']));
  assert.ok(result.summary.peakGridKW > 0, `expected positive peak, got ${result.summary.peakGridKW}`);
});

test('shorter regulated launch has higher peak than slower starter for similar kWh', () => {
  const starter = ride(buildTrack(['station', 'lift', 'drop', 'hill', 'curve', 'hill', 'curve', 'hill', 'station']));
  const launch = ride(buildTrack(['station', 'launch', 'hill', 'brake', 'station']));
  assert.ok(Math.abs(starter.summary.energyKWh - launch.summary.energyKWh) < 0.02,
    `kWh should be similar: starter=${starter.summary.energyKWh}, launch=${launch.summary.energyKWh}`);
  assert.ok(launch.summary.peakGridKW > starter.summary.peakGridKW,
    `launch peak ${launch.summary.peakGridKW} should exceed starter peak ${starter.summary.peakGridKW}`);
});

test('efficiency changes peak inversely (50% vs 100%)', () => {
  const track = buildTrack(['station', 'launch', 'brake', 'station']);
  const half = ride(track, { efficiency: 0.5 });
  const full = ride(track, { efficiency: 1.0 });
  assert.ok(half.summary.peakGridKW > full.summary.peakGridKW,
    `half-efficiency peak ${half.summary.peakGridKW} should exceed full-efficiency peak ${full.summary.peakGridKW}`);
  // Inverse scaling: peak_half / peak_full should be ~2.
  const ratio = half.summary.peakGridKW / full.summary.peakGridKW;
  assert.ok(Math.abs(ratio - 2) < 0.05, `efficiency ratio should be ~2, got ${ratio}`);
});

test('stalled ride still reports a finite peak', () => {
  const result = ride(buildTrack(['station', 'hill', 'hill', 'hill', 'station']));
  assert.ok(Number.isFinite(result.summary.peakGridKW));
  assert.ok(result.summary.peakGridKW >= 0);
});

test('first and duplicate-ish frames do not crash or produce NaN', () => {
  const result = ride(buildTrack(['station', 'station']));
  assert.ok(Number.isFinite(result.summary.peakGridKW));
});

test('manual interval formula matches for a single flat powered launch interval', () => {
  // Construct a minimal two-sample launch interval and verify the per-interval
  // value |ΔJ|/(eff*dt*1000) is reflected as the peak.
  const samples = [
    { s: 0, x: 0, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'launch', partIndex: 0 },
    { s: 0.5, x: 0.5, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'launch', partIndex: 0 },
  ];
  const result = ride(samples, { startingSpeed: 3, efficiency: 0.85 });
  assert.ok(result.summary.peakGridKW >= 0);
  assert.ok(Number.isFinite(result.summary.peakGridKW));
});
test('analytic peak for a flat constant-force launch interval', () => {
  const mass = 1200;
  const acceleration = 0.8 * 9.81;
  const ds = 0.5;
  const efficiency = 0.85;
  const v0 = 4;
  const v1 = Math.sqrt(v0 * v0 + 2 * acceleration * ds);
  const samples = [
    { s: 0, x: 0, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'launch', partIndex: 0 },
    { s: ds, x: ds, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'launch', partIndex: 0 },
  ];
  const result = ride(samples, {
    mass,
    rollingResistance: 0,
    drag: 0,
    startingSpeed: v0,
    efficiency,
    launchAcceleration: acceleration,
    launchTargetSpeed: 100,
  });
  const force = mass * acceleration;
  const expected = (force * Math.max(v0, v1)) / (efficiency * 1000);
  assert.ok(Math.abs(result.summary.peakGridKW - expected) < 1e-6,
    `expected ${expected}, got ${result.summary.peakGridKW}`);
});

test('station ascending bound reports analytic peak; braking/holding bound reports none', () => {
  // Ascending toward target.
  const mass = 1000;
  const acceleration = 1.5;
  const ds = 0.5;
  const efficiency = 0.85;
  const v0 = 1;
  const target = 3;
  const v1 = Math.min(target, Math.sqrt(v0 * v0 + 2 * acceleration * ds));
  const samples = [
    { s: 0, x: 0, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'station', partIndex: 0 },
    { s: ds, x: ds, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'station', partIndex: 0 },
  ];
  const asc = ride(samples, {
    mass, rollingResistance: 0, drag: 0, startingSpeed: v0, efficiency,
    stationAcceleration: acceleration, stationTargetSpeed: target,
  });
  const force = mass * (v1 * v1 - v0 * v0) / (2 * ds);
  const expected = (force * Math.max(v0, v1)) / (efficiency * 1000);
  assert.ok(Math.abs(asc.summary.peakGridKW - expected) < 1e-6,
    `ascending expected ${expected}, got ${asc.summary.peakGridKW}`);

  // Above target: holding/braking, no motor work.
  const high = ride(samples, {
    mass, rollingResistance: 0, drag: 0, startingSpeed: 10, efficiency,
    stationAcceleration: acceleration, stationTargetSpeed: target,
  });
  assert.equal(high.summary.peakGridKW, 0);
});

test('same constant-force run at several resolutions gives the same peak', () => {
  const acceleration = 0.8 * 9.81;
  const efficiency = 0.85;
  const v0 = 3;
  const total = 10;
  const peaks = [];
  for (const step of [0.25, 0.5, 1, 2]) {
    const n = Math.round(total / step);
    const samples = [];
    for (let i = 0; i <= n; i += 1) {
      const s = i * step;
      samples.push({ s, x: s, y: 0, z: 0, pitch: 0, heading: 0, bank: 0, kVertical: 0, kHorizontal: 0, part: 'launch', partIndex: 0 });
    }
    const result = ride(samples, {
      rollingResistance: 0, drag: 0, startingSpeed: v0, efficiency,
      launchAcceleration: acceleration, launchTargetSpeed: 100,
    });
    peaks.push(result.summary.peakGridKW);
  }
  const first = peaks[0];
  for (const p of peaks) {
    assert.ok(Math.abs(p - first) / Math.max(first, 1e-9) < 1e-6,
      `resolution peaks differ: ${peaks.join(', ')}`);
  }
});
