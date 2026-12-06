import test from 'node:test';
import assert from 'node:assert/strict';

import { ride, forces } from '../src/physics.js';
import { buildTrack, STARTER_TRACK } from '../src/track.js';

const POWERED_PARTS = new Set(['station', 'lift', 'launch']);

function sample(s, y, pitch, part, partIndex = 0) {
  return {
    s,
    x: s,
    y,
    z: 0,
    pitch,
    heading: 0,
    bank: 0,
    kVertical: 0,
    kHorizontal: 0,
    part,
    partIndex,
  };
}

function uphillSamples(pitch, count, step = 2) {
  const samples = [sample(0, 0, pitch, 'station')];
  for (let i = 1; i <= count; i += 1) {
    samples.push(sample(i * step, i * step * Math.sin(pitch), pitch, 'hill'));
  }
  return samples;
}

test('starter track completes a full test ride', () => {
  const result = ride(buildTrack(STARTER_TRACK));
  assert.equal(result.status, 'complete');
});

test('mechanical energy never rises on unpowered track', () => {
  const full = buildTrack(['station', 'lift', 'launch', 'hill', 'hill', 'drop', 'station']);
  const step = 48;
  const coarse = [full[0]];
  for (let i = step; i < full.length; i += step) coarse.push(full[i]);
  if (coarse[coarse.length - 1] !== full[full.length - 1]) coarse.push(full[full.length - 1]);

  const result = ride(coarse);
  assert.equal(result.status, 'complete');

  for (let i = 1; i < result.samples.length; i += 1) {
    const row = result.samples[i];
    if (POWERED_PARTS.has(row.part)) continue;
    const prev = result.samples[i - 1];
    assert.ok(
      row.energy <= prev.energy + 1e-6,
      `energy rose on passive '${row.part}' near s=${row.s.toFixed(1)}: `
        + `${prev.energy.toFixed(1)} J -> ${row.energy.toFixed(1)} J`,
    );
  }
});

test('a stopped train stays at the stall point instead of reporting unreached geometry', () => {
  const result = ride(uphillSamples(0.25, 40), { startingSpeed: 4 });
  assert.notEqual(result.status, 'complete');

  const stopIndex = result.samples.findIndex((row) => row.speed === 0 && row.time > 0);
  assert.ok(stopIndex > 0, 'expected the train to stop somewhere on the climb');
  const stop = result.samples[stopIndex];

  for (let i = stopIndex + 1; i < result.samples.length; i += 1) {
    const row = result.samples[i];
    assert.equal(row.speed, 0, `row ${i} should stay stopped`);
    assert.equal(row.s, stop.s, `row ${i} should not advance past the stall point`);
    assert.equal(row.y, stop.y, `row ${i} should not claim height the train never reached`);
  }
});

test('energyKWh reports real powered work including propulsion losses', () => {
  const samples = [sample(0, 0, 0, 'station')];
  for (let i = 1; i <= 20; i += 1) samples.push(sample(i, 0, 0, 'station'));
  for (let i = 21; i <= 60; i += 1) samples.push(sample(i, 0, 0, 'launch'));
  for (let i = 61; i <= 700; i += 1) samples.push(sample(i, 0, 0, 'brake'));

  const result = ride(samples);
  const last = result.samples[result.samples.length - 1];
  const workKWh = last.work / 3.6e6;

  assert.ok(last.work > 0, 'expected powered work to be recorded');
  assert.ok(
    result.summary.energyKWh > 0,
    'a ride that did powered work must not report zero energy',
  );
  assert.ok(
    result.summary.energyKWh >= workKWh,
    `billed energy ${result.summary.energyKWh} kWh must cover mechanical work ${workKWh} kWh`,
  );

  // ride() may expose a configurable propulsion efficiency. Detect support by
  // behaviour: halving efficiency must raise the billed energy for the same ride.
  const halfEfficiency = ride(samples, { efficiency: 0.5 });
  const lastHalf = halfEfficiency.samples[halfEfficiency.samples.length - 1];
  const honoursEfficiency = halfEfficiency.summary.energyKWh
    > result.summary.energyKWh * (1 + 1e-9);

  if (honoursEfficiency) {
    // At 100% efficiency there are no propulsion losses, so billed energy
    // equals mechanical work exactly. The original equality holds only here.
    const lossless = ride(samples, { efficiency: 1 });
    const losslessWorkKWh = lossless.samples[lossless.samples.length - 1].work / 3.6e6;
    assert.ok(
      Math.abs(lossless.summary.energyKWh - losslessWorkKWh) <= losslessWorkKWh * 1e-6,
      `at 100% efficiency energyKWh ${lossless.summary.energyKWh} should equal `
        + `powered work ${losslessWorkKWh} kWh`,
    );
    // One known efficiency gives an analytically determined expected value,
    // and the budget must strictly exceed mechanical work once losses exist.
    const expected = lastHalf.work / 3.6e6 / 0.5;
    assert.ok(
      Math.abs(halfEfficiency.summary.energyKWh - expected) <= expected * 1e-6,
      `at 50% efficiency energyKWh ${halfEfficiency.summary.energyKWh} should equal `
        + `${expected} kWh (work / 0.5)`,
    );
    assert.ok(
      halfEfficiency.summary.energyKWh > lastHalf.work / 3.6e6,
      'billed energy must strictly exceed mechanical work when losses exist',
    );
  } else {
    // Without a configurable option the default must still bill strictly more
    // than the mechanical work: the contract requires losses in propulsion.
    assert.ok(
      result.summary.energyKWh > workKWh,
      `billed energy ${result.summary.energyKWh} kWh must exceed mechanical work `
        + `${workKWh} kWh to include propulsion losses`,
    );
  }
});

test('loop exit boundary uses its actual zero curvature, not fabricated curvature', () => {
  const samples = buildTrack(['station', 'lift', 'drop', 'loop', 'brake', 'station']);
  const loopSamples = samples.filter((s) => s.part === 'loop');
  const last = loopSamples[loopSamples.length - 1];

  // The loop's exit sample sits at the end of the curvature ramp-down
  // transition: kVertical is analytically zero and the tangent is level
  // again (pitch == TAU mod 2*pi). forces() must report what the geometry
  // actually is: ~1G vertical, no lateral G. A fabricated curvature here
  // previously reported ~6.1G at 20 m/s (.night/post-physics-review.md B1).
  assert.equal(last.kVertical, 0, 'loop exit sample should carry zero end curvature');
  assert.ok(Math.abs(last.pitch % (Math.PI * 2)) < 1e-4
    || Math.abs(last.pitch % (Math.PI * 2) - Math.PI * 2) < 1e-4,
    `loop exit pitch should be level (mod 2*pi), got ${last.pitch}`);

  const gs = forces(last, 20);
  assert.ok(Math.abs(gs.verticalG - 1) < 0.15,
    `level zero-curvature loop exit should feel ~1G, got ${gs.verticalG}`);
  assert.ok(Math.abs(gs.lateralG) < 0.15,
    `level zero-curvature loop exit should have no lateral G, got ${gs.lateralG}`);
});

test('stopping on an uphill grade reports rollback rather than stalled', () => {
  const result = ride(uphillSamples(0.25, 40), { startingSpeed: 4 });
  assert.equal(result.status, 'rollback');
});
