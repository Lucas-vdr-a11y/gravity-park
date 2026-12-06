import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STARTER_TRACK,
  buildTrack,
  getCircuitStatus,
  validateTrack,
} from '../src/track.js';
import { ride } from '../src/physics.js';
import { decodeTrack, encodeTrack } from '../src/save.js';

const TAU = Math.PI * 2;

// Catalogue lengths in metres, kept independently of src/track.js internals.
const CATALOGUE_LENGTH = Object.freeze({
  station: 16,
  lift: 60,
  drop: 55,
  hill: 55,
  curve: 65,
  loop: TAU * 7 + 14,
  launch: 40,
  brake: 30,
  straight: 25,
  'curve-left': 65,
  'curve-right': 65,
});

// The report's canonical circuit: outbound station + launch, a 180 degree
// left pair, four straights running back, a second 180 degree left pair, and
// a terminal station that has to close the remaining straight.
const CANONICAL = Object.freeze([
  'station', 'launch',
  'curve-left', 'curve-left',
  'straight', 'straight', 'straight', 'straight',
  'curve-left', 'curve-left',
  'station',
]);
const MIRRORED = Object.freeze(
  CANONICAL.map((id) => (id === 'curve-left' ? 'curve-right' : id)),
);

const PLATFORM_LENGTH = 16;
const RETURN_STATION_LENGTH = 44;
const CANONICAL_LENGTH = 460;

function catalogueLength(ids) {
  return ids.reduce((sum, id) => sum + CATALOGUE_LENGTH[id], 0);
}

// The terminal station owns no sample at its local s=0: the boundary sample
// belongs to the previous part. So its length is end.s - approach.s.
function terminalStation(samples, ids) {
  const lastPart = ids.length - 1;
  assert.equal(ids[lastPart], 'station', 'fixture must end with a station');
  let first = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i].partIndex === lastPart) {
      first = i;
      break;
    }
  }
  assert.ok(first > 0, 'terminal station must follow another part');
  const approach = samples[first - 1];
  const end = samples[samples.length - 1];
  assert.equal(end.partIndex, lastPart, 'last sample must belong to the terminal station');
  return { approach, end, span: end.s - approach.s };
}

function firstStationSpan(samples) {
  const first = samples[0];
  let end = first;
  for (const sample of samples) {
    if (sample.partIndex !== 0) break;
    end = sample;
  }
  return end.s - first.s;
}

function seamSample(overrides = {}) {
  return {
    s: 0,
    x: 0,
    y: 0,
    z: 0,
    pitch: 0,
    heading: 0,
    bank: 0,
    kVertical: 0,
    kHorizontal: 0,
    part: 'station',
    partIndex: 0,
    ...overrides,
  };
}

function seamPair(end = {}) {
  return [
    seamSample(),
    seamSample({ s: 100, partIndex: 1, ...end }),
  ];
}

// ---------------------------------------------------------------------------
// Exact canonical and mirrored circuits
// ---------------------------------------------------------------------------

test('canonical circuit derives the 44 m return station and closes exactly', () => {
  assert.equal(validateTrack(CANONICAL), true);
  const samples = buildTrack(CANONICAL);
  const { approach, end, span } = terminalStation(samples, CANONICAL);

  assert.equal(firstStationSpan(samples), PLATFORM_LENGTH,
    'the dispatch station keeps its catalogue platform length');
  assert.ok(Math.abs(span - RETURN_STATION_LENGTH) < 1e-9,
    `terminal station should be ${RETURN_STATION_LENGTH} m, got ${span}`);
  assert.ok(Math.abs(end.s - CANONICAL_LENGTH) < 1e-9,
    `circuit should be ${CANONICAL_LENGTH} m, got ${end.s}`);

  // The approach is a level, forward, collinear +x run 44 m before origin.
  assert.ok(Math.abs(approach.x + RETURN_STATION_LENGTH) < 1e-9,
    `return approach x should be -${RETURN_STATION_LENGTH}, got ${approach.x}`);
  assert.ok(Math.abs(approach.y) < 1e-12, `return approach y should be 0, got ${approach.y}`);
  assert.ok(Math.abs(approach.z) < 1e-9, `return approach z should be 0, got ${approach.z}`);
  assert.ok(Math.abs(approach.pitch) < 1e-12, `return approach grade should be 0, got ${approach.pitch}`);
  assert.ok(Math.abs(approach.heading - TAU) < 1e-12,
    `return approach heading should be one full turn, got ${approach.heading}`);

  const status = getCircuitStatus(samples);
  assert.equal(status.closed, true, 'canonical circuit seam should be closed');
  assert.ok(status.position.distance < 1e-9,
    `seam position gap should be ~0 m, got ${status.position.distance}`);
  assert.ok(Math.abs(status.heading.error) < 1e-12,
    `seam heading error should be 0 rad, got ${status.heading.error}`);
  assert.ok(Math.abs(status.grade.error) < 1e-12,
    `seam grade error should be 0 rad, got ${status.grade.error}`);
  assert.equal(status.curvature.start.vertical, 0);
  assert.equal(status.curvature.start.horizontal, 0);
  assert.equal(status.curvature.end.vertical, 0);
  assert.equal(status.curvature.end.horizontal, 0);
});

test('mirrored circuit closes with mirrored geometry and the same 44 m return', () => {
  const samples = buildTrack(MIRRORED);
  const { approach, end, span } = terminalStation(samples, MIRRORED);

  assert.ok(Math.abs(span - RETURN_STATION_LENGTH) < 1e-9,
    `mirrored terminal station should be ${RETURN_STATION_LENGTH} m, got ${span}`);
  assert.ok(Math.abs(end.s - CANONICAL_LENGTH) < 1e-9,
    `mirrored circuit should be ${CANONICAL_LENGTH} m, got ${end.s}`);
  assert.ok(Math.abs(approach.x + RETURN_STATION_LENGTH) < 1e-9,
    `mirrored approach x should be -${RETURN_STATION_LENGTH}, got ${approach.x}`);
  assert.ok(Math.abs(approach.z) < 1e-9, `mirrored approach z should be 0, got ${approach.z}`);
  assert.ok(Math.abs(approach.heading + TAU) < 1e-12,
    `mirrored approach heading should be minus one full turn, got ${approach.heading}`);

  const status = getCircuitStatus(samples);
  assert.equal(status.closed, true, 'mirrored circuit seam should be closed');
  assert.ok(status.position.distance < 1e-9);
  assert.ok(Math.abs(status.heading.error) < 1e-12);
  assert.ok(Math.abs(status.grade.error) < 1e-12);
});

// ---------------------------------------------------------------------------
// Near misses: lateral, heading, grade
// ---------------------------------------------------------------------------

test('getCircuitStatus rejects lateral, heading and grade near misses', () => {
  const exact = getCircuitStatus(seamPair({ pitch: TAU, heading: TAU }));
  assert.equal(exact.closed, true, 'full-turn level seam should be closed');

  const lateral = getCircuitStatus(seamPair({ z: 0.5 }));
  assert.equal(lateral.closed, false, '0.5 m lateral offset must stay open');
  assert.ok(Math.abs(lateral.position.distance - 0.5) < 1e-12,
    `lateral gap should be 0.5 m, got ${lateral.position.distance}`);
  assert.equal(lateral.heading.error, 0);
  assert.equal(lateral.grade.error, 0);

  const heading = getCircuitStatus(seamPair({ heading: 0.25 }));
  assert.equal(heading.closed, false, '0.25 rad heading error must stay open');
  assert.ok(Math.abs(heading.heading.error - 0.25) < 1e-12,
    `heading error should be 0.25 rad, got ${heading.heading.error}`);
  assert.equal(heading.position.distance, 0);
  assert.equal(heading.grade.error, 0);

  const grade = getCircuitStatus(seamPair({ pitch: -0.25 }));
  assert.equal(grade.closed, false, '0.25 rad grade error must stay open');
  assert.ok(Math.abs(grade.grade.error + 0.25) < 1e-12,
    `grade error should be -0.25 rad, got ${grade.grade.error}`);
  assert.equal(grade.position.distance, 0);
  assert.equal(grade.heading.error, 0);
});

test('non-conforming return approaches keep the normal 16 m terminal station', () => {
  // Approach is ahead of origin, so travelling forward moves away from it.
  const ahead = buildTrack(['station', 'straight', 'station']);
  assert.ok(Math.abs(terminalStation(ahead, ['station', 'straight', 'station']).span - PLATFORM_LENGTH) < 1e-9);

  // One full turn returns the heading, but the train is still 76 m ahead.
  for (const id of ['curve-left', 'curve-right']) {
    const ids = ['station', 'lift', id, id, id, id, 'station'];
    const samples = buildTrack(ids);
    assert.ok(Math.abs(terminalStation(samples, ids).span - PLATFORM_LENGTH) < 1e-9,
      `${id} four-turn draft must keep the 16 m terminal station`);
  }

  // Return line is longer than the documented 64 m station bound.
  const overlong = ['station', 'launch',
    'curve-left', 'curve-left',
    'straight', 'straight', 'straight', 'straight', 'straight', 'straight',
    'curve-left', 'curve-left', 'station'];
  const overlongSamples = buildTrack(overlong);
  const overlongWindow = terminalStation(overlongSamples, overlong);
  assert.ok(Math.abs(overlongWindow.approach.x + 94) < 1e-9,
    `fixture approach should be 94 m out, got ${overlongWindow.approach.x}`);
  assert.ok(Math.abs(overlongWindow.span - PLATFORM_LENGTH) < 1e-9,
    'a 94 m return is outside the 16-64 m station bounds and must stay open');
});

// ---------------------------------------------------------------------------
// Unit geometry and curvature reporting
// ---------------------------------------------------------------------------

test('getCircuitStatus is total on empty, short and malformed input', () => {
  for (const input of [[], [seamSample()], null, undefined, 'nope', {}]) {
    const status = getCircuitStatus(input);
    assert.equal(status.closed, false);
    assert.ok(Number.isFinite(status.position.distance));
    assert.ok(Number.isFinite(status.heading.error));
    assert.ok(Number.isFinite(status.grade.error));
    assert.ok(Number.isFinite(status.curvature.error.vertical));
    assert.ok(Number.isFinite(status.curvature.error.horizontal));
  }
});

test('getCircuitStatus reports curvature on both sides of the seam', () => {
  const samples = [
    seamSample({ kVertical: 0.03, kHorizontal: 0.02 }),
    seamSample({ s: 100, partIndex: 1, kVertical: -0.01, kHorizontal: 0.05 }),
  ];
  const status = getCircuitStatus(samples);

  assert.equal(status.curvature.start.vertical, 0.03);
  assert.equal(status.curvature.start.horizontal, 0.02);
  assert.equal(status.curvature.end.vertical, -0.01);
  assert.equal(status.curvature.end.horizontal, 0.05);
  assert.ok(Math.abs(status.curvature.error.vertical + 0.04) < 1e-12);
  assert.ok(Math.abs(status.curvature.error.horizontal - 0.03) < 1e-12);
  // Curvature is reported for comfort; tangent closure alone decides closed.
  assert.equal(status.closed, true);
});

test('getCircuitStatus wraps heading and grade to the shortest error', () => {
  const status = getCircuitStatus(seamPair({ heading: TAU - 0.1, pitch: -TAU + 0.2 }));
  assert.equal(status.closed, false);
  assert.ok(Math.abs(status.heading.error + 0.1) < 1e-12,
    `heading error should wrap to -0.1 rad, got ${status.heading.error}`);
  assert.ok(Math.abs(status.grade.error - 0.2) < 1e-12,
    `grade error should wrap to 0.2 rad, got ${status.grade.error}`);
});

// ---------------------------------------------------------------------------
// Legacy geometry preserved
// ---------------------------------------------------------------------------

test('starter track keeps its catalogue geometry and stays one-way', () => {
  const samples = buildTrack(STARTER_TRACK);
  const expected = catalogueLength(STARTER_TRACK);
  assert.equal(samples[samples.length - 1].s, expected,
    `starter track must keep its catalogue length ${expected} m`);
  assert.equal(terminalStation(samples, STARTER_TRACK).span, PLATFORM_LENGTH,
    'starter track must keep the 16 m terminal station');
  assert.equal(getCircuitStatus(samples).closed, false,
    'the starter track is not a circuit');
});

test('legacy v1 shared track decodes and builds unchanged', () => {
  const legacy = ['station', 'lift', 'drop', 'hill', 'curve', 'brake', 'station'];
  const encoded = encodeTrack(legacy);
  assert.equal(encoded, '1sldhcbs', 'legacy compact encoding must stay byte-exact');
  assert.deepEqual(decodeTrack(encoded), legacy);

  const samples = buildTrack(decodeTrack(encoded));
  assert.equal(samples[samples.length - 1].s, catalogueLength(legacy));
  assert.equal(terminalStation(samples, legacy).span, PLATFORM_LENGTH);
  assert.equal(getCircuitStatus(samples).closed, false);
});

// ---------------------------------------------------------------------------
// Actual measured geometry vs analytical, and the real ride
// ---------------------------------------------------------------------------

test('measured return line matches the analytical 44 m closure', () => {
  const samples = buildTrack(CANONICAL);
  const { approach, span } = terminalStation(samples, CANONICAL);

  // Analytical bookkeeping: outbound 16 + 40 = 56 m; the four 25 m straights
  // run 100 m back, so the return approach is at 56 - 100 = -44 m.
  const outbound = CATALOGUE_LENGTH.station + CATALOGUE_LENGTH.launch;
  const returnRun = 4 * CATALOGUE_LENGTH.straight;
  const analytical = outbound - returnRun;
  assert.equal(analytical, -44);

  assert.ok(Math.abs(approach.x - analytical) < 1e-9,
    `measured approach ${approach.x} m should match analytical ${analytical} m`);
  assert.ok(Math.abs(span - Math.abs(analytical)) < 1e-9,
    `measured station ${span} m should match analytical ${Math.abs(analytical)} m`);

  // A conforming measured circuit reports a zero seam, not an approximation.
  const status = getCircuitStatus(samples);
  assert.equal(status.closed, true);
  assert.ok(status.position.distance <= 1e-6,
    `measured seam ${status.position.distance} m should be within the 1e-6 m tolerance`);
});

test('a second independent layout derives its own 54 m return station', () => {
  const ids = [
    'station', 'brake',
    'curve-left', 'curve-left',
    'straight', 'straight', 'straight', 'straight',
    'curve-left', 'curve-left',
    'station',
  ];
  const samples = buildTrack(ids);
  const { approach, span } = terminalStation(samples, ids);

  // Independent bookkeeping: outbound 16 + 30 = 46 m; the four 25 m straights
  // run 100 m back, so the approach is at 46 - 100 = -54 m and the return
  // station must be 54 m, not the canonical 44 m.
  assert.ok(Math.abs(approach.x + 54) < 1e-9,
    `second circuit approach should be -54 m, got ${approach.x}`);
  assert.ok(Math.abs(span - 54) < 1e-9,
    `second circuit station should be 54 m, got ${span}`);
  assert.equal(getCircuitStatus(samples).closed, true);
});

test('canonical circuit ride returns to the station seam at 3 m/s with sane stats', () => {
  const samples = buildTrack(CANONICAL);
  const result = ride(samples, { startingSpeed: 3 });

  assert.equal(result.status, 'complete', 'the closed circuit should complete a ride');
  const first = result.samples[0];
  const last = result.samples[result.samples.length - 1];
  assert.ok(Math.abs(last.speed - 3) < 1e-6,
    `the ride should return at the 3 m/s station hold, got ${last.speed} m/s`);
  assert.ok(Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z) < 1e-9,
    'the ride should end where it started');
  assert.equal(getCircuitStatus(result.samples).closed, true,
    'ride rows (geometry plus physics fields) should report the same closed seam');

  const summary = result.summary;
  assert.ok(summary.maxSpeed > 20.9 && summary.maxSpeed <= 21.001,
    `launch target should cap speed near 21 m/s, got ${summary.maxSpeed}`);
  assert.ok(summary.minG >= 0.99, `ride should stay above 0.99 G, got ${summary.minG}`);
  assert.ok(summary.maxG <= 6, `vertical G should stay within the app limit, got ${summary.maxG}`);
  assert.ok(summary.minG >= -2, `minimum G should stay within the app limit, got ${summary.minG}`);
  assert.ok(summary.maxLateralG <= 4,
    `lateral G should stay within the app limit, got ${summary.maxLateralG}`);
  assert.ok(summary.duration > 30 && summary.duration < 35,
    `circuit ride should last about 32 s, got ${summary.duration}`);
  assert.ok(summary.poweredWorkKWh > 0, 'launch should do real powered work');
  assert.ok(summary.energyKWh > 0, 'billed energy should be positive');
  assert.ok(Math.abs(summary.energyKWh - summary.poweredWorkKWh / 0.85) < 1e-9,
    'billed energy should include the 85 % propulsion efficiency');
  assert.ok(summary.airtime >= 0 && Number.isFinite(summary.airtime));
  for (const key of ['excitement', 'intensity', 'nausea']) {
    assert.ok(summary[key] >= 0 && summary[key] <= 10, `${key} should be rated 0-10, got ${summary[key]}`);
  }
});

test('terminal derivation stays deterministic across mixed drafts', () => {
  const drafts = [
    CANONICAL,
    MIRRORED,
    STARTER_TRACK,
    ['station'],
    ['station', 'station'],
    ['station', 'launch', 'curve-left', 'curve-left', 'straight', 'straight', 'straight', 'station'],
    ['station', 'lift', 'drop', 'loop', 'brake', 'station'],
    ['station', 'launch', 'curve-right', 'curve-right', 'curve-right', 'curve-right', 'straight', 'straight', 'straight', 'station'],
  ];
  for (const ids of drafts) {
    const a = buildTrack(ids);
    const b = buildTrack(ids);
    assert.deepEqual(a, b, `build must stay deterministic for ${ids.join('>')}`);
    const status = getCircuitStatus(a);
    assert.equal(typeof status.closed, 'boolean');
    assert.ok(Number.isFinite(status.position.distance));
    assert.ok(Number.isFinite(status.heading.error));
    assert.ok(Number.isFinite(status.grade.error));
  }
});
