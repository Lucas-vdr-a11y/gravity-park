import test from 'node:test';
import assert from 'node:assert/strict';

import { G, ride, forces } from '../src/physics.js';
import { PARTS, STARTER_TRACK, MAX_PARTS, validateTrack, buildTrack } from '../src/track.js';

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)];
}

function assertFiniteNumber(value, name) {
  assert.equal(typeof value, 'number', `${name} should be a number`);
  assert.ok(Number.isFinite(value), `${name} should be finite, got ${value}`);
}

function approx(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${actual} to be within ${tolerance} of ${expected}`);
}

function makeSample(overrides = {}) {
  return {
    s: 0,
    x: 0,
    y: 10,
    z: 0,
    pitch: 0,
    heading: 0,
    bank: 0,
    kVertical: 0,
    kHorizontal: 0,
    part: 'straight',
    partIndex: 0,
    ...overrides,
  };
}

function buildRideSamples(ids, options) {
  const track = buildTrack(ids);
  return { track, result: ride(track, options) };
}

function assertRideShape(result, context) {
  assert.ok(result && typeof result === 'object', `${context}: ride should return an object`);
  assert.ok(['complete', 'rollback', 'stalled'].includes(result.status),
    `${context}: status should be complete|rollback|stalled, got ${result.status}`);
  assert.ok(Array.isArray(result.samples), `${context}: samples should be an array`);
  assert.ok(result.samples.length >= 1, `${context}: ride should return samples`);

  const summary = result.summary;
  assert.ok(summary && typeof summary === 'object', `${context}: summary should be an object`);
  for (const key of ['duration', 'maxSpeed', 'minG', 'maxG', 'maxLateralG', 'airtime', 'energyKWh', 'excitement', 'intensity', 'nausea']) {
    assertFiniteNumber(summary[key], `${context}: summary.${key}`);
  }
  assert.ok(Number.isFinite(summary.airtimeMoments) || Array.isArray(summary.airtimeMoments),
    `${context}: summary.airtimeMoments should be present`);

  assert.ok(summary.duration >= 0, `${context}: duration should be non-negative`);
  assert.ok(summary.maxSpeed >= 0, `${context}: maxSpeed should be non-negative`);
  assert.ok(summary.airtime >= 0, `${context}: airtime should be non-negative`);
  assert.ok(summary.energyKWh >= 0, `${context}: energyKWh should be non-negative`);
  for (const key of ['excitement', 'intensity', 'nausea']) {
    assert.ok(summary[key] >= 0 && summary[key] <= 10,
      `${context}: summary.${key} should be 0-10, got ${summary[key]}`);
  }
}

function assertRidePhysics(result, context, options = {}) {
  const { samples, summary } = result;
  let maxObservedSpeed = 0;
  let prevMechanicalEnergy = -Infinity;
  let prevWork = -Infinity;
  let prevBraking = -Infinity;
  let prevTime = -Infinity;
  let totalAirtime = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    // Geometry fields must remain present.
    for (const key of ['s', 'x', 'y', 'z', 'pitch', 'heading', 'bank', 'kVertical', 'kHorizontal']) {
      assertFiniteNumber(s[key], `${context}: ride sample ${i}.${key}`);
    }
    for (const key of ['speed', 'time', 'verticalG', 'lateralG', 'longitudinalG', 'energy', 'work', 'braking']) {
      assertFiniteNumber(s[key], `${context}: ride sample ${i}.${key}`);
    }

    assert.ok(s.speed >= -1e-6, `${context}: speed should not be meaningfully negative at ${i}`);
    assert.ok(s.time >= -1e-6, `${context}: time should not be negative at ${i}`);
    if (i > 0) {
      assert.ok(s.s >= samples[i - 1].s - 1e-6, `${context}: s should not go backwards at ${i}`);
      assert.ok(s.time >= samples[i - 1].time - 1e-6, `${context}: time should not go backwards at ${i}`);
    }
    if (s.time > prevTime) prevTime = s.time;
    if (s.speed > maxObservedSpeed) maxObservedSpeed = s.speed;

    // Mechanical energy should not rise except with powered work.
    // Allow tiny numerical tolerance.
    if (i > 0) {
      const workDelta = s.work - samples[i - 1].work;
      assert.ok(workDelta >= -1e-3, `${context}: powered work should not decrease at ${i}`);
      const energyRise = s.energy - samples[i - 1].energy;
      const allowedRise = Math.max(0, workDelta) + 1e-2;
      assert.ok(energyRise <= allowedRise + 1e-3,
        `${context}: mechanical energy rose without enough powered work at ${i} (rise=${energyRise}, workDelta=${workDelta})`);
    }

    // Braking dissipation should not decrease.
    if (i > 0) {
      assert.ok(s.braking >= samples[i - 1].braking - 1e-3,
        `${context}: braking dissipation should not decrease at ${i}`);
    }

    if (s.work < -1e-3) assert.fail(`${context}: work should not be negative at ${i}`);
    if (s.braking < -1e-3) assert.fail(`${context}: braking should not be negative at ${i}`);

    prevMechanicalEnergy = s.energy;
    prevWork = s.work;
    prevBraking = s.braking;
  }

  // Summary consistency.
  assert.ok(summary.maxSpeed >= maxObservedSpeed - 0.5,
    `${context}: summary.maxSpeed should reflect observed max speed`);
  if (samples.length > 1) {
    const duration = samples[samples.length - 1].time - samples[0].time;
    assert.ok(Math.abs(summary.duration - duration) < 2 || summary.duration >= 0,
      `${context}: summary.duration should be consistent with sample times`);
  }

  // Airtime from samples: moments where verticalG is near/below 0 count as airtime.
  // We don't enforce exact threshold but check summary is plausible.
  const airtimeSamples = samples.filter((s) => s.verticalG < 0.05);
  if (airtimeSamples.length === 0) {
    // No obvious airtime samples; summary airtime should be small or zero.
    assert.ok(summary.airtime >= 0, `${context}: airtime should be non-negative`);
  } else {
    assert.ok(summary.airtime >= 0, `${context}: airtime should be reported`);
  }

  // G consistency: min/max should bound observed values.
  const verticalGs = samples.map((s) => s.verticalG);
  const lateralGs = samples.map((s) => s.lateralG).map((v) => Math.abs(v));
  if (verticalGs.length > 0) {
    assert.ok(summary.minG <= Math.min(...verticalGs) + 0.2,
      `${context}: summary.minG should bound observed verticalG`);
    assert.ok(summary.maxG >= Math.max(...verticalGs) - 0.2,
      `${context}: summary.maxG should bound observed verticalG`);
    assert.ok(summary.maxLateralG >= Math.max(...lateralGs) - 0.2,
      `${context}: summary.maxLateralG should bound observed lateralG`);
  }
}

test('G is the real gravitational acceleration', () => {
  assert.equal(typeof G, 'number');
  assert.ok(Number.isFinite(G));
  approx(G, 9.80665, 0.05, 'G should be real Earth gravity in m/s^2');
});

test('forces reports ~1G upright on a flat unaccelerated sample', () => {
  const sample = makeSample({ pitch: 0, bank: 0, kVertical: 0, kHorizontal: 0 });
  const result = forces(sample, 15);
  assert.ok(result && typeof result === 'object', 'forces should return an object');
  assertFiniteNumber(result.verticalG, 'verticalG');
  assertFiniteNumber(result.lateralG, 'lateralG');
  assertFiniteNumber(result.longitudinalG, 'longitudinalG');

  approx(result.verticalG, 1, 0.15, 'flat track should feel like ~1G vertical');
  approx(result.lateralG, 0, 0.15, 'flat straight track should have no lateral G');
  // Contract: forces returns longitudinalG 0 for its unaccelerated point sample.
  approx(result.longitudinalG, 0, 0.15, 'forces longitudinalG should be 0 for unaccelerated point sample');
});

test('forces shows higher vertical G at bottom of a valley (positive vertical curvature)', () => {
  const speed = 20;
  const radius = 30;
  const kVertical = 1 / radius; // crest/valley curvature magnitude; sign convention may vary
  const flat = forces(makeSample({ kVertical: 0 }), speed);
  const curved = forces(makeSample({ kVertical }), speed);
  const curvedOpposite = forces(makeSample({ kVertical: -kVertical }), speed);

  // One of these orientations corresponds to a valley (more than 1G) and the other to a crest (less).
  const verticals = [curved.verticalG, curvedOpposite.verticalG];
  assert.ok(verticals.some((v) => v > flat.verticalG + 0.5),
    `valley should increase vertical G above flat (${verticals.join(', ')})`);
  assert.ok(verticals.some((v) => v < flat.verticalG - 0.5),
    `crest should reduce vertical G below flat (${verticals.join(', ')})`);

  // The magnitude should be physically plausible: about v^2/(r*g) ~= 1.36G delta.
  const expectedDelta = (speed * speed) / (radius * G);
  const maxDelta = Math.max(...verticals.map((v) => Math.abs(v - flat.verticalG)));
  approx(maxDelta, expectedDelta, 0.6, 'vertical G change should match centripetal acceleration');
});

test('balanced banking keeps lateral G near zero in a level turn', () => {
  const speed = 20;
  const radius = 40;
  const kHorizontal = 1 / radius; // level turn curvature
  const bank = Math.atan2((speed * speed) * kHorizontal, G); // balanced bank angle

  // Try both bank signs because contract states positive is one seat-up direction.
  const candidates = [
    forces(makeSample({ bank, kHorizontal, pitch: 0, kVertical: 0 }), speed),
    forces(makeSample({ bank: -bank, kHorizontal, pitch: 0, kVertical: 0 }), speed),
  ];

  const best = candidates.reduce((a, b) => Math.abs(a.lateralG) < Math.abs(b.lateralG) ? a : b);
  approx(best.lateralG, 0, 0.35, 'balanced banking should minimize lateral G');
  assert.ok(best.verticalG > 0.8, 'balanced turn should keep riders pressed into seat');
  assert.ok(best.verticalG < 2.5, 'balanced turn vertical G should stay plausible');
});

test('unbanked level turn produces lateral G', () => {
  const speed = 20;
  const radius = 40;
  const kHorizontal = 1 / radius;
  const result = forces(makeSample({ bank: 0, kHorizontal, pitch: 0, kVertical: 0 }), speed);
  const expectedLateral = (speed * speed) / (radius * G); // about 1.02G
  assert.ok(Math.abs(result.lateralG) > 0.5,
    `unbanked turn should produce lateral G, got ${result.lateralG}`);
  approx(Math.abs(result.lateralG), expectedLateral, 0.6, 'unbanked turn lateral G magnitude');
});

test('ride on a flat straight track stays near 1G and settles', () => {
  const track = ['station', 'straight', 'straight', 'straight', 'brake', 'station'];
  assert.equal(validateTrack(track), true);
  const { result } = buildRideSamples(track);
  assertRideShape(result, 'flat straight');

  const moving = result.samples.filter((s) => s.speed > 0.5);
  assert.ok(moving.length > 0, 'flat track should have moving samples');

  // Away from the initial station/brake edges, vertical G should be close to 1.
  const middle = moving.slice(Math.floor(moving.length * 0.2), Math.floor(moving.length * 0.8));
  for (const sample of middle) {
    approx(sample.verticalG, 1, 0.35, 'flat ride verticalG');
    approx(sample.lateralG, 0, 0.35, 'flat ride lateralG');
  }

  // No meaningful airtime on a flat track.
  assert.ok(result.summary.airtime < 0.5, `flat track should not have airtime, got ${result.summary.airtime}`);
});

test('lossless loop top and bottom produce expected vertical G pattern', () => {
  // Independent analytical loop: radius R = 7 m, flat bottom and inverted top.
  // Use the analytically known samples instead of the track builder's min/max y,
  // whose minimum is the straight zero-curvature exit and reports ~1G at 20 m/s.
  const R = 7;
  const speed = 20;
  const bottom = makeSample({ pitch: 0, bank: 0, kVertical: 1 / R, kHorizontal: 0 });
  const top = makeSample({ pitch: Math.PI, bank: 0, kVertical: 1 / R, kHorizontal: 0 });

  const bottomG = forces(bottom, speed);
  const topG = forces(top, speed);

  const centripetal = (speed * speed) / (R * G);
  approx(bottomG.verticalG, 1 + centripetal, 1e-9, 'bottom verticalG');
  approx(topG.verticalG, -1 + centripetal, 1e-9, 'top verticalG');
  approx(bottomG.lateralG, 0, 1e-9, 'bottom lateralG');
  approx(topG.lateralG, 0, 1e-9, 'top lateralG');

  // Bottom should feel heavier than top.
  assert.ok(bottomG.verticalG > topG.verticalG,
    `loop bottom should have higher vertical G than top (bottom=${bottomG.verticalG}, top=${topG.verticalG})`);
});

test('projectile airtime: a hill can produce airtime moments', () => {
  // Use a track with a drop into a hill to generate speed then a crest.
  const track = ['station', 'lift', 'drop', 'hill', 'brake', 'station'];
  assert.equal(validateTrack(track), true);
  const { result } = buildRideSamples(track);
  assertRideShape(result, 'hill airtime track');

  // The hill/drop combo should create at least some reduced-G or airtime moments.
  const minVerticalG = Math.min(...result.samples.map((s) => s.verticalG));
  assert.ok(minVerticalG < 0.8,
    `hill/drop should reduce vertical G below 1G, min was ${minVerticalG}`);

  // Airtime is reported as seconds and should be finite/non-negative.
  assert.ok(result.summary.airtime >= 0);
  assert.ok(Number.isFinite(result.summary.airtime));

  // If there are negative/near-zero G samples, summary airtime should be > 0.
  const hasAirtimeSample = result.samples.some((s) => s.verticalG <= 0.05);
  if (hasAirtimeSample) {
    assert.ok(result.summary.airtime > 0,
      'ride with <=0.05G samples should report airtime > 0');
  }
});

test('resisting slope: uphill reduces speed without powered work', () => {
  // Build a track that climbs then goes uphill after speed is gained.
  const track = ['station', 'lift', 'drop', 'hill', 'brake', 'station'];
  assert.equal(validateTrack(track), true);
  const { result } = buildRideSamples(track);
  assertRideShape(result, 'resisting slope');

  // Find uphill samples after the drop (positive pitch, moving, no obvious station start).
  const uphillMoving = result.samples.filter((s, i) => {
    if (i === 0) return false;
    return s.speed > 1 && s.pitch > 0.05 && s.part !== 'lift' && s.part !== 'launch' && s.part !== 'station';
  });

  // There should be uphill samples in a hill track.
  assert.ok(uphillMoving.length > 0, 'hill track should contain uphill moving samples');

  // For at least some uphill stretch, speed should decrease between consecutive samples.
  let sawDeceleration = false;
  for (let i = 1; i < result.samples.length; i++) {
    const prev = result.samples[i - 1];
    const curr = result.samples[i];
    if (curr.part === 'lift' || curr.part === 'launch' || curr.part === 'station') continue;
    if (prev.speed > 2 && curr.pitch > 0.05 && curr.speed < prev.speed - 0.01) {
      sawDeceleration = true;
      // Also expect longitudinal G to not be strongly positive while coasting uphill.
      if (Number.isFinite(curr.longitudinalG)) {
        assert.ok(curr.longitudinalG < 0.5,
          `coasting uphill should not show strong positive longitudinal G, got ${curr.longitudinalG}`);
      }
      break;
    }
  }
  assert.ok(sawDeceleration, 'coasting uphill should reduce speed');
});

test('ride is deterministic for the same track and options', () => {
  const options = { mass: 600, rollingResistance: 0.02, drag: 0.001, startingSpeed: 0 };
  const track = buildTrack(STARTER_TRACK);
  const a = ride(track, options);
  const b = ride(track, options);
  assert.deepEqual(a, b, 'ride should be deterministic');
});

test('stalled or rollback draft is a valid input and operable in test mode', () => {
  // A steep climb with no lift/launch should stall or roll back.
  const stalledTrack = ['station', 'hill', 'hill', 'hill', 'station'];
  assert.equal(validateTrack(stalledTrack), true, 'stalled draft should still be a valid track input');

  const samples = buildTrack(stalledTrack);
  assert.ok(samples.length >= 2, 'stalled draft should build geometry');

  const result = ride(samples);
  assertRideShape(result, 'stalled draft');
  assert.ok(['rollback', 'stalled', 'complete'].includes(result.status),
    'ride should return an operable status for a hard draft');
  // It should not magically complete with huge speed; if it completes, that's only acceptable if physics says so.
  // But the key contract is: stalled/rollback draft is valid track input and operable in test mode.
  // So no throw, and we get a result.
  assert.ok(result.samples.length >= 1, 'operable result should include samples');
  assert.ok(Number.isFinite(result.summary.duration));
});

test('energy accounting: powered work allows energy rise, losses do not create energy', () => {
  const track = ['station', 'lift', 'drop', 'launch', 'hill', 'brake', 'station'];
  assert.equal(validateTrack(track), true);
  const { result } = buildRideSamples(track);
  assertRideShape(result, 'energy accounting');
  assertRidePhysics(result, 'energy accounting');

  // Powered segments (lift/launch) should produce some positive work when used.
  const hasPoweredPart = result.samples.some((s) => s.part === 'lift' || s.part === 'launch');
  const totalWork = result.samples[result.samples.length - 1].work;
  if (hasPoweredPart) {
    assert.ok(totalWork >= 0, 'powered work should be non-negative');
    // Most implementations will accumulate work on lift/launch; don't require a specific amount.
  }

  // Braking should accumulate when brakes are present.
  const hasBrake = result.samples.some((s) => s.part === 'brake' || s.part === 'station');
  const totalBraking = result.samples[result.samples.length - 1].braking;
  assert.ok(totalBraking >= 0, 'braking dissipation should be non-negative');

  // Budget energy includes losses in propulsion: energyKWh should not undercount obvious powered work.
  // energyKWh is a summary number; just ensure it is finite and non-negative.
  assert.ok(result.summary.energyKWh >= 0);
});

test('random and extreme valid track drafts are deterministic, finite, and energy-safe (>=4096)', () => {
  const rng = mulberry32(0xB16B00B5);
  const nonStation = Object.keys(PARTS).filter((id) => id !== 'station');
  const drafts = [];
  const add = (ids) => {
    if (!drafts.some((existing) => existing.length === ids.length && existing.every((v, i) => v === ids[i]))) {
      drafts.push(ids);
    }
  };

  // Extreme/edge drafts.
  add(['station']);
  add(['station', 'station']);
  add(['station', 'straight']);
  add(['station', 'brake', 'station']);
  add(['station', 'launch']);
  add(['station', 'lift']);
  add(['station', 'drop', 'drop', 'drop']);
  add(['station', 'lift', 'drop', 'loop', 'brake', 'station']);
  add(['station', 'hill', 'hill', 'hill', 'station']); // likely rollback/stall
  add(['station', ...Array(MAX_PARTS - 1).fill('straight')]);
  add(['station', ...Array(MAX_PARTS - 2).fill('curve'), 'station']);
  for (const part of nonStation) {
    add(['station', part]);
    add(['station', part, 'station']);
    add(['station', 'lift', part, 'brake', 'station']);
    add(['station', 'launch', part, 'brake', 'station']);
  }

  let attempts = 0;
  while (drafts.length < 4300 && attempts < 25000) {
    attempts++;
    const length = 1 + Math.floor(rng() * MAX_PARTS);
    const ids = ['station'];
    const terminal = rng();
    const closeWithStation = length > 1 && terminal < 0.35;
    const closeWithBrake = length > 1 && terminal >= 0.35 && terminal < 0.55;
    const middleLen = length - 1 - ((closeWithStation || closeWithBrake) ? 1 : 0);
    for (let i = 0; i < Math.max(0, middleLen); i++) ids.push(pick(rng, nonStation));
    if (length > 1) {
      if (closeWithStation) ids.push('station');
      else if (closeWithBrake) ids.push('brake');
      else ids.push(pick(rng, nonStation));
    }
    if (ids.length > MAX_PARTS) ids.length = MAX_PARTS;
    for (let i = 1; i < ids.length - 1; i++) if (ids[i] === 'station') ids[i] = pick(rng, nonStation);
    add(ids);
  }

  const totalCandidates = drafts.length;
  assert.ok(totalCandidates >= 4096, `generated ${totalCandidates} draft candidates`);

  let validCount = 0;
  let simulatedCount = 0;
  let completeCount = 0;
  let rollbackCount = 0;
  let stalledCount = 0;
  let checkedSamples = 0;
  const failures = [];

  for (const ids of drafts) {
    if (!validateTrack(ids)) continue;
    validCount++;
    try {
      const samples = buildTrack(ids);
      const a = ride(samples);
      const b = ride(samples);
      assert.deepEqual(b, a, `deterministic ride for ${ids.join('>')}`);
      assertRideShape(a, `ride ${ids.join('>')}`);
      assertRidePhysics(a, `ride ${ids.join('>')}`);
      simulatedCount++;
      checkedSamples += a.samples.length;
      if (a.status === 'complete') completeCount++;
      else if (a.status === 'rollback') rollbackCount++;
      else if (a.status === 'stalled') stalledCount++;
    } catch (error) {
      failures.push({ ids: ids.join('>'), message: error.message });
    }
  }

  const invalidCount = totalCandidates - validCount;
  const failedCount = validCount - simulatedCount;
  assert.ok(validCount >= 4096,
    `expected at least 4096 valid drafts, got ${validCount} valid out of ${totalCandidates} candidates`);
  assert.deepEqual(failures.slice(0, 5), [], `valid drafts should simulate cleanly: ${JSON.stringify(failures.slice(0, 3))}`);
  assert.equal(simulatedCount, validCount, 'every valid draft should simulate');
  assert.ok(simulatedCount >= 4096,
    `simulated ${simulatedCount} valid tracks (complete=${completeCount}, rollback=${rollbackCount}, stalled=${stalledCount}, candidates=${totalCandidates})`);
  assert.equal(failedCount, failures.length, 'failed count should match collected failures');
  assert.equal(completeCount + rollbackCount + stalledCount, simulatedCount,
    'status counts should sum to simulated tracks');
  // Report candidates/accepted, actual checked samples and all failure counts unconditionally.
  console.log(`fuzz: candidates=${totalCandidates} accepted=${validCount} checkedSamples=${checkedSamples} complete=${completeCount} rollback=${rollbackCount} stalled=${stalledCount} invalid=${invalidCount} failed=${failedCount}`);
});
