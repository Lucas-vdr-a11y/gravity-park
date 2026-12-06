import test from 'node:test';
import assert from 'node:assert/strict';

import { ride, G } from '../src/physics.js';
import { buildTrack } from '../src/track.js';

// Launch contract (see src/physics.js DEFAULTS):
// - launchTargetSpeed = 21 m/s: the motor regulates toward this finite exit
//   speed instead of accelerating at a fixed g for the whole element.
// - launchAcceleration = 0.8 g ~= 7.85 m/s/s: moderate thrust while below
//   target. 40 m is enough to reach 21 m/s from a station crawl (~3 m/s)
//   in ~27.5 m, so the motor also coasts the last stretch.
// - Entering at or above target => zero launch motor work (pure coast);
//   downhill momentum is kept, never braked.
const LAUNCH_TARGET = 21;
const LAUNCH_ACCEL_G = 0.8;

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

function flatLaunchSamples(length = 40, step = 0.5) {
  const samples = [sample(0, 0, 0, 'launch')];
  for (let s = step; s <= length + 1e-9; s += step) {
    samples.push(sample(s, 0, 0, 'launch'));
  }
  return samples;
}

test('flat analytic launch accelerates to the finite target, not ~49 m/s', () => {
  // Old behaviour: 3g for the full 40 m from ~3 m/s gives ~48.6 m/s.
  const result = ride(flatLaunchSamples(), { startingSpeed: 3 });
  assert.equal(result.status, 'complete');

  const last = result.samples[result.samples.length - 1];
  assert.ok(
    last.speed <= LAUNCH_TARGET + 1.5,
    `launch exit speed ${last.speed.toFixed(1)} m/s should stay near target ${LAUNCH_TARGET}`,
  );
  assert.ok(
    last.speed >= LAUNCH_TARGET - 2,
    `launch should still reach roughly the target speed, got ${last.speed.toFixed(1)}`,
  );

  // Motor work should cover only the kinetic energy gap to target plus
  // losses: ~0.5*1000*(21^2-3^2) ~= 216 kJ, nowhere near the old ~1.2 MJ.
  assert.ok(
    last.work > 100e3 && last.work < 400e3,
    `launch work ${last.work.toFixed(0)} J should be a moderate target-speed push`,
  );

  // Thrust stays moderate: proper longitudinal G peaks near launchAcceleration/g.
  const maxLongG = Math.max(...result.samples.map((row) => Math.abs(row.longitudinalG)));
  assert.ok(
    maxLongG <= LAUNCH_ACCEL_G + 0.6,
    `launch longitudinal G ${maxLongG.toFixed(2)} should stay near ${LAUNCH_ACCEL_G}g`,
  );
});

test('launch entered above target coasts with zero motor work', () => {
  const result = ride(flatLaunchSamples(), { startingSpeed: 30 });
  const last = result.samples[result.samples.length - 1];

  // Drag only: speed may sag a little but must not be motor-driven back up
  // and must not be braked by the launch.
  assert.ok(last.speed > LAUNCH_TARGET, `should keep coasting above target, got ${last.speed.toFixed(1)}`);
  assert.ok(last.speed < 30.5, `coast should not gain speed, got ${last.speed.toFixed(1)}`);
  assert.ok(
    last.work <= 1e-6,
    `above-target launch must do zero motor work, got ${last.work.toFixed(1)} J`,
  );
  assert.ok(last.braking <= 1e-6, 'launch must never brake');
});

test('launch motor stays off for the rest of the element after reaching its target', () => {
  const { samples } = ride(flatLaunchSamples(), { startingSpeed: 3 });
  const targetIndex = samples.findIndex(({ speed }) => speed >= LAUNCH_TARGET - 1e-9);
  assert.ok(targetIndex > 0 && targetIndex < samples.length - 1, 'target is reached before the end');

  const atTarget = samples[targetIndex];
  const last = samples.at(-1);
  assert.ok(last.speed < atTarget.speed, 'rolling resistance and air drag slow the coasting train');
  assert.equal(last.work, atTarget.work, 'the same motor does not re-engage when the train slows');
});

test('downhill launch keeps momentum instead of forcing the target', () => {
  // 40 m at pitch -0.4 drops ~15.6 m: gravity alone takes 15 m/s to ~23 m/s,
  // above the 21 m/s target, so motor work stays near zero and exit speed
  // is whatever mechanics gives (well under the old ~50 m/s launch).
  const pitch = -0.4;
  const samples = [sample(0, 0, pitch, 'launch')];
  for (let s = 0.5; s <= 40 + 1e-9; s += 0.5) {
    samples.push(sample(s, s * Math.sin(pitch), pitch, 'launch'));
  }

  const result = ride(samples, { startingSpeed: 15 });
  const last = result.samples[result.samples.length - 1];

  assert.ok(last.speed > LAUNCH_TARGET,
    `downhill launch should exit above target on gravity, got ${last.speed.toFixed(1)}`);
  assert.ok(last.speed < 35,
    `downhill launch should stay bounded, got ${last.speed.toFixed(1)}`);
  // Only the early below-target metres may use motor work: a few kJ at most,
  // versus ~1 MJ for the old unlimited 3g launch.
  assert.ok(last.work < 60e3,
    `downhill launch work ${last.work.toFixed(0)} J should be small once gravity exceeds target`);
});

test('real launch + gentle hill + brake + station stays inside safe G limits', () => {
  // Old behaviour: ~48.6 m/s launch exit over the hill produced minG -13.75,
  // maxG 9.78 and ~0.40 kWh per ride.
  const result = ride(buildTrack(['station', 'launch', 'hill', 'brake', 'station']));
  assert.equal(result.status, 'complete');

  const launchRows = result.samples.filter((row) => row.part === 'launch');
  const exitSpeed = launchRows[launchRows.length - 1].speed;
  assert.ok(exitSpeed <= LAUNCH_TARGET + 2,
    `real launch exit ${exitSpeed.toFixed(1)} m/s should be near target`);

  assert.ok(result.summary.maxSpeed <= LAUNCH_TARGET + 6,
    `max speed ${result.summary.maxSpeed.toFixed(1)} should be bounded`);
  assert.ok(result.summary.maxG <= 4.5,
    `maxG ${result.summary.maxG.toFixed(2)} should stay within safe limits`);
  assert.ok(result.summary.minG >= -2,
    `minG ${result.summary.minG.toFixed(2)} should not produce extreme airtime`);
  assert.ok(result.summary.maxLateralG <= 1,
    `maxLateralG ${result.summary.maxLateralG.toFixed(2)} should stay low`);
});

test('launch target and acceleration options are honoured', () => {
  const slow = ride(flatLaunchSamples(), { startingSpeed: 3, launchTargetSpeed: 10 });
  const slowLast = slow.samples[slow.samples.length - 1];
  assert.ok(slowLast.speed <= 12,
    `custom launchTargetSpeed 10 should cap exit near 10, got ${slowLast.speed.toFixed(1)}`);

  const legacy = ride(flatLaunchSamples(), { startingSpeed: 3, launchAcceleration: 2 * G });
  const legacyLast = legacy.samples[legacy.samples.length - 1];
  // Higher thrust reaches the same 21 m/s target sooner; exit speed is still
  // capped by the target, proving acceleration and target are independent.
  assert.ok(legacyLast.speed <= LAUNCH_TARGET + 1.5,
    `launchAcceleration option must not bypass the target, got ${legacyLast.speed.toFixed(1)}`);
});
