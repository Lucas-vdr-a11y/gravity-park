import test from 'node:test';
import assert from 'node:assert/strict';

import { G, forces } from '../src/physics.js';
import { PARTS, validateTrack, buildTrack } from '../src/track.js';

const TAU = Math.PI * 2;
const CURVE_LENGTH = 65;
const CURVE_ANGLE = Math.PI / 2;

function turnHeading(length, angle, s) {
  const u = Math.min(1, Math.max(0, s / length));
  return angle * (u - Math.sin(TAU * u) / TAU);
}

function analyticTurnEnd(length, angle, baseHeading = 0) {
  const steps = 4096;
  const h = length / steps;
  let x = 0;
  let z = 0;
  for (let i = 0; i < steps; i += 1) {
    const a = i * h;
    const b = a + h;
    const mid = a + h / 2;
    const headings = [a, mid, b].map((s) => baseHeading + turnHeading(length, angle, s));
    x += (h / 6) * (Math.cos(headings[0]) + 4 * Math.cos(headings[1]) + Math.cos(headings[2]));
    z += (h / 6) * (Math.sin(headings[0]) + 4 * Math.sin(headings[1]) + Math.sin(headings[2]));
  }
  return { x, z, heading: baseHeading + angle };
}

function partWindow(samples, partIndex) {
  const firstIndex = samples.findIndex((sample) => sample.partIndex === partIndex);
  assert.ok(firstIndex > 0, `part ${partIndex} should have samples after a boundary`);
  const partSamples = samples.filter((sample) => sample.partIndex === partIndex);
  return {
    start: samples[firstIndex - 1],
    samples: partSamples,
    end: partSamples[partSamples.length - 1],
  };
}

function buildExplicit(id) {
  const ids = ['station', 'lift', id, 'station'];
  assert.equal(validateTrack(ids), true, `${id} should be accepted by the track validator`);
  const samples = buildTrack(ids);
  return { ids, samples, turn: partWindow(samples, 2) };
}

test('explicit curve parts are appended catalogue entries with legacy curve cost and dimensions', () => {
  for (const id of ['curve-left', 'curve-right']) {
    assert.ok(Object.hasOwn(PARTS, id), `${id} should exist in PARTS`);
    assert.equal(PARTS[id].cost, PARTS.curve.cost);
    assert.equal(typeof PARTS[id].label, 'string');
    assert.equal(typeof PARTS[id].description, 'string');
  }
  assert.ok(Object.keys(PARTS).indexOf('curve-left') > Object.keys(PARTS).indexOf('straight'));
  assert.ok(Object.keys(PARTS).indexOf('curve-right') > Object.keys(PARTS).indexOf('curve-left'));
});

test('explicit 90 degree curve-left and curve-right are mirror geometry with analytic endpoints', () => {
  const left = buildExplicit('curve-left');
  const right = buildExplicit('curve-right');

  for (const [name, side, sign] of [['left', left, 1], ['right', right, -1]]) {
    const span = side.turn.end.s - side.turn.start.s;
    assert.ok(Math.abs(span - CURVE_LENGTH) < 1e-9,
      `${name} curve length should be ${CURVE_LENGTH} m, got ${span}`);

    const analytic = analyticTurnEnd(CURVE_LENGTH, sign * CURVE_ANGLE, side.turn.start.heading);
    const endHeading = side.turn.end.heading - side.turn.start.heading;
    assert.ok(Math.abs(endHeading - analytic.heading) < 1e-12,
      `${name} end heading should be analytic target ${analytic.heading}, got ${endHeading}`);
    const dx = side.turn.end.x - side.turn.start.x;
    const dz = side.turn.end.z - side.turn.start.z;
    assert.ok(Math.abs(dx - analytic.x) < 2e-4,
      `${name} end x should match analytic target ${analytic.x}, got ${dx}`);
    assert.ok(Math.abs(dz - analytic.z) < 2e-4,
      `${name} end z should match analytic target ${analytic.z}, got ${dz}`);
  }

  assert.equal(left.turn.samples.length, right.turn.samples.length);
  for (let i = 0; i < left.turn.samples.length; i += 1) {
    const a = left.turn.samples[i];
    const b = right.turn.samples[i];
    const localS = a.s - left.turn.start.s;
    assert.ok(Math.abs((b.s - right.turn.start.s) - localS) < 1e-9);
    assert.ok(Math.abs((a.x - left.turn.start.x) - (b.x - right.turn.start.x)) < 2e-4,
      `x should match at mirror sample ${i}`);
    assert.ok(Math.abs((a.z - left.turn.start.z) + (b.z - right.turn.start.z)) < 2e-4,
      `z should mirror at sample ${i}`);
    assert.ok(Math.abs((a.heading - left.turn.start.heading) + (b.heading - right.turn.start.heading)) < 1e-12,
      `heading should mirror at sample ${i}`);
    assert.ok(Math.abs(a.kHorizontal + b.kHorizontal) < 1e-12,
      `horizontal curvature should mirror at sample ${i}`);
    assert.ok(Math.abs(a.bank + b.bank) < 1e-12,
      `bank should mirror at sample ${i}`);
  }
});

test('explicit curve direction is fixed rather than alternating', () => {
  for (const [id, sign] of [['curve-left', 1], ['curve-right', -1]]) {
    const ids = ['station', 'lift', id, id, 'station'];
    const samples = buildTrack(ids);
    const first = partWindow(samples, 2);
    const second = partWindow(samples, 3);
    assert.ok(Math.abs((first.end.heading - first.start.heading) - sign * CURVE_ANGLE) < 1e-12);
    assert.ok(Math.abs((second.end.heading - second.start.heading) - sign * CURVE_ANGLE) < 1e-12);
    assert.ok(Math.abs((second.end.heading - first.start.heading) - sign * Math.PI) < 1e-12,
      `two ${id} parts should turn 180 degrees in the same direction`);
  }
});

test('four explicit same-direction turns restore heading without changing station matching rules', () => {
  for (const [id, sign] of [['curve-left', 1], ['curve-right', -1]]) {
    const ids = ['station', 'lift', id, id, id, id, 'station'];
    const samples = buildTrack(ids);
    const first = partWindow(samples, 2);
    const fourth = partWindow(samples, 5);
    const turned = fourth.end.heading - first.start.heading;
    assert.ok(Math.abs(turned - sign * TAU) < 1e-12,
      `four ${id} parts should end one full turn later, got ${turned}`);

    const closingStation = partWindow(samples, 6);
    assert.equal(closingStation.end.s - closingStation.start.s, 16,
      'the closing station still contributes its own 16 m length; no fake route closure is inserted');
  }
});

test('legacy curve keeps its alternating direction and legacy geometry', () => {
  const ids = ['station', 'lift', 'curve', 'curve', 'station'];
  const samples = buildTrack(ids);
  const first = partWindow(samples, 2);
  const second = partWindow(samples, 3);

  assert.ok(Math.abs((first.end.heading - first.start.heading) - CURVE_ANGLE) < 1e-12,
    'first legacy curve should turn left');
  assert.ok(Math.abs((second.end.heading - second.start.heading) + CURVE_ANGLE) < 1e-12,
    'second legacy curve should turn right');
  assert.ok(Math.abs(second.end.heading - first.start.heading) < 1e-12,
    'the alternating pair should restore the original heading');

  const explicit = buildTrack(['station', 'lift', 'curve-left', 'curve-right', 'station']);
  assert.equal(explicit.length, samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    for (const key of ['s', 'x', 'y', 'z', 'pitch', 'heading', 'bank', 'kVertical', 'kHorizontal', 'partIndex']) {
      assert.equal(samples[i][key], explicit[i][key],
        `legacy alternating geometry should remain exact at sample ${i}.${key}`);
    }
  }
});

test('explicit turns carry physically sign-correct balanced banking', () => {
  for (const [id, sign] of [['curve-left', 1], ['curve-right', -1]]) {
    const { turn } = buildExplicit(id);
    const middle = turn.samples[Math.floor(turn.samples.length / 2)];
    assert.ok(middle.kHorizontal * sign > 0, `${id} curvature sign should match its direction`);
    assert.ok(middle.bank * sign > 0, `${id} bank sign should match its curvature`);
    assert.equal(Math.sign(middle.bank), Math.sign(middle.kHorizontal));

    const balancedSpeedSquared = (G * Math.tan(middle.bank)) / middle.kHorizontal;
    assert.ok(Number.isFinite(balancedSpeedSquared) && balancedSpeedSquared > 0,
      `${id} bank and curvature signs should produce a real balanced speed`);
    const balancedSpeed = Math.sqrt(balancedSpeedSquared);
    const gs = forces(middle, balancedSpeed);
    assert.ok(Math.abs(gs.lateralG) < 1e-10,
      `${id} should cancel lateral G at its design speed, got ${gs.lateralG}`);
  }
});
