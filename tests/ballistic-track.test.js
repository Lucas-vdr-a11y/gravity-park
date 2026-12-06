import test from 'node:test';
import assert from 'node:assert/strict';

import { G, ride } from '../src/physics.js';

// Independent analytic projectile reference.
// x(t) = ux * t
// y(t) = y0 + uy * t - 0.5 * g * t^2
// The track geometry is derived from the same motion: pitch and signed
// vertical curvature come from geometric derivatives, and s is the exact
// arc length. No part of the expected speed is taken from measured
// curvature; speed follows from energy conservation on the unpowered,
// lossless ride.
const UX = 15;
const UY = 8;
const Y0 = 10;
const MASS = 1000;
const SAMPLE_COUNT = 401;

function arcLength(t) {
  const A = UX;
  const F = (u) => 0.5 * u * Math.hypot(A, u) + 0.5 * A * A * Math.asinh(u / A);
  const u0 = UY;
  const ut = UY - G * t;
  return (F(u0) - F(ut)) / G;
}

function projectileSamples() {
  const flightTime = (2 * UY) / G;
  const samples = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    const t = (i / (SAMPLE_COUNT - 1)) * flightTime;
    const vy = UY - G * t;
    const v = Math.hypot(UX, vy);
    const x = UX * t;
    const y = Y0 + UY * t - 0.5 * G * t * t;
    const pitch = Math.atan2(vy, UX);
    // Signed curvature d(pitch)/ds for the projectile path.
    const curvature = -G * UX / (v * v * v);
    const s = arcLength(t);
    samples.push({
      s,
      x,
      y,
      z: 0,
      pitch,
      heading: 0,
      bank: 0,
      kVertical: curvature,
      kHorizontal: 0,
      part: 'hill',
      partIndex: 0,
    });
  }
  // Guard against any non-strictly-increasing s from round-off.
  for (let i = 1; i < samples.length; i += 1) {
    if (!(samples[i].s > samples[i - 1].s)) {
      samples[i].s = samples[i - 1].s + 1e-9;
    }
  }
  return samples;
}

test('ballistic projectile hill is unpowered, lossless and weightless', () => {
  const samples = projectileSamples();
  const vRelease = Math.hypot(UX, UY);
  const flightTime = (2 * UY) / G;
  const releaseEnergy = 0.5 * MASS * vRelease * vRelease + MASS * G * Y0;

  const options = { mass: MASS, rollingResistance: 0, drag: 0, efficiency: 1, startingSpeed: vRelease };
  const result = ride(samples, options);
  const repeated = ride(samples, options);
  assert.deepEqual(result, repeated, 'ride should be deterministic');

  assert.equal(result.status, 'complete', 'projectile track should complete');
  assert.equal(result.samples.length, samples.length, 'ride should retain every sample');

  for (const row of result.samples) {
    for (const key of ['s', 'x', 'y', 'z', 'pitch', 'heading', 'bank', 'kVertical', 'kHorizontal', 'speed', 'time', 'verticalG', 'lateralG', 'longitudinalG', 'energy', 'work', 'braking']) {
      assert.ok(Number.isFinite(row[key]), `ride sample field ${key} should be finite`);
    }
  }

  const last = result.samples[result.samples.length - 1];
  assert.ok(Math.abs(last.time - flightTime) <= 1e-2,
    `ride duration ${last.time} should converge to flight time ${flightTime}`);

  for (let i = 0; i < result.samples.length; i += 1) {
    const row = result.samples[i];
    const t = (i / (SAMPLE_COUNT - 1)) * flightTime;
    const vy = UY - G * t;
    const expectedSpeed = Math.hypot(UX, vy);
    const expectedHeight = Y0 + UY * t - 0.5 * G * t * t;
    const expectedEnergy = 0.5 * MASS * expectedSpeed * expectedSpeed + MASS * G * expectedHeight;

    if (i > 0 && i < result.samples.length - 1) {
      assert.ok(Math.abs(row.speed - expectedSpeed) <= 1e-6,
        `speed mismatch at sample ${i}: got ${row.speed}, expected ${expectedSpeed}`);
      assert.ok(Math.abs(row.energy - releaseEnergy) <= 1e-3,
        `mechanical energy mismatch at sample ${i}: got ${row.energy}, expected ${releaseEnergy}`);
      assert.ok(Math.abs(row.energy - expectedEnergy) <= 1e-3,
        `energy/height mismatch at sample ${i}: got ${row.energy}, expected ${expectedEnergy}`);
      assert.ok(Math.abs(row.verticalG) <= 1e-6,
        `vertical G should be ~0 at sample ${i}, got ${row.verticalG}`);
      assert.ok(Math.abs(row.lateralG) <= 1e-6,
        `lateral G should be ~0 at sample ${i}, got ${row.lateralG}`);
      assert.ok(Math.abs(row.longitudinalG) <= 1e-6,
        `longitudinal G should be ~0 at sample ${i}, got ${row.longitudinalG}`);
    }
  }

  assert.ok(Math.abs(last.work) <= 1e-6, `unpowered projectile should do no work, got ${last.work}`);
  assert.ok(Math.abs(last.braking) <= 1e-6, `unpowered projectile should not brake, got ${last.braking}`);
});