export const G = 9.81;

const MIN_STEP = 1e-6;
const ENERGY_LIMIT = 1e15;
const AIRTIME_THRESHOLD = 0.05;

const DEFAULTS = Object.freeze({
  mass: 1000,
  rollingResistance: 0.005,
  drag: 0.0005,
  startingSpeed: 0,
  stationTargetSpeed: 3,
  liftTargetSpeed: 5,
  brakeTargetSpeed: 2.5,
  stationAcceleration: 1.5,
  liftAcceleration: 1.1,
  // Launch motors push toward a finite target speed at moderate thrust
  // (~0.8 g), not a fixed 3 g for the whole element: the 40 m catalogue
  // launch reaches 21 m/s from a station crawl in ~27.5 m, then coasts.
  // Entering at or above target => zero motor work, downhill momentum kept.
  launchTargetSpeed: 21,
  launchAcceleration: 0.8 * G,
  brakeDeceleration: 15,
  holdDeceleration: 9,
  efficiency: 0.85,
});

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function limitedNumber(value, fallback, limit) {
  return clamp(finiteNumber(value, fallback), -limit, limit);
}

function positiveOption(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonnegativeOption(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function finiteEnergy(value) {
  return clamp(finiteNumber(value, 0), -ENERGY_LIMIT, ENERGY_LIMIT);
}

function readOptions(options) {
  const source = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const stationTargetSpeed = positiveOption(
    source.stationTargetSpeed ?? source.stationSpeed,
    DEFAULTS.stationTargetSpeed,
  );
  const liftTargetSpeed = positiveOption(
    source.liftTargetSpeed ?? source.liftSpeed,
    DEFAULTS.liftTargetSpeed,
  );
  const launchTargetSpeed = positiveOption(
    source.launchTargetSpeed ?? source.launchSpeed,
    DEFAULTS.launchTargetSpeed,
  );
  const brakeTargetSpeed = nonnegativeOption(
    source.brakeTargetSpeed ?? source.brakeSpeed,
    DEFAULTS.brakeTargetSpeed,
  );
  const efficiency = positiveOption(
    source.efficiency ?? source.powerEfficiency ?? source.gridEfficiency,
    DEFAULTS.efficiency,
  );
  return {
    mass: clamp(positiveOption(source.mass, DEFAULTS.mass), 1e-9, 1e9),
    rollingResistance: nonnegativeOption(source.rollingResistance, DEFAULTS.rollingResistance),
    drag: nonnegativeOption(source.drag, DEFAULTS.drag),
    startingSpeed: nonnegativeOption(source.startingSpeed, DEFAULTS.startingSpeed),
    stationTargetSpeed,
    liftTargetSpeed,
    launchTargetSpeed,
    brakeTargetSpeed,
    stationAcceleration: positiveOption(source.stationAcceleration, DEFAULTS.stationAcceleration),
    liftAcceleration: positiveOption(source.liftAcceleration, DEFAULTS.liftAcceleration),
    launchAcceleration: positiveOption(source.launchAcceleration, DEFAULTS.launchAcceleration),
    brakeDeceleration: positiveOption(source.brakeDeceleration, DEFAULTS.brakeDeceleration),
    holdDeceleration: positiveOption(source.holdDeceleration, DEFAULTS.holdDeceleration),
    efficiency: clamp(efficiency, 1e-9, 1),
  };
}

function inputArray(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object') {
    if (Array.isArray(input.samples)) return input.samples;
    if (typeof input.length === 'number' && input.length >= 0) {
      try {
        return Array.from(input);
      } catch (error) {
        return [];
      }
    }
  }
  return [];
}

function normalizeSamples(input) {
  const rawSamples = inputArray(input);
  const normalized = [];
  let previousS = 0;

  for (let index = 0; index < rawSamples.length; index += 1) {
    const raw = rawSamples[index] && typeof rawSamples[index] === 'object' ? rawSamples[index] : {};
    let s = limitedNumber(raw.s, index === 0 ? 0 : previousS + MIN_STEP, 1e9);
    if (index === 0) {
      previousS = s;
    } else {
      if (!(s > previousS)) s = previousS + MIN_STEP;
      previousS = s;
    }

    const partIndex = Number.isInteger(raw.partIndex) && raw.partIndex >= 0 ? raw.partIndex : index;
    normalized.push({
      ...raw,
      s,
      x: limitedNumber(raw.x, s, 1e9),
      y: limitedNumber(raw.y, 0, 1e7),
      z: limitedNumber(raw.z, 0, 1e9),
      pitch: limitedNumber(raw.pitch, 0, 1e6),
      heading: limitedNumber(raw.heading, 0, 1e6),
      bank: limitedNumber(raw.bank, 0, 1e3),
      kVertical: limitedNumber(raw.kVertical, 0, 1e4),
      kHorizontal: limitedNumber(raw.kHorizontal, 0, 1e4),
      part: typeof raw.part === 'string' ? raw.part : 'straight',
      partIndex,
    });
  }

  return normalized;
}

export function forces(sample, speed) {
  const source = sample && typeof sample === 'object' ? sample : {};
  const theta = finiteNumber(source.pitch, 0);
  const bank = finiteNumber(source.bank, 0);
  const kv = limitedNumber(source.kVertical, 0, 1e4);
  const kh = limitedNumber(source.kHorizontal, 0, 1e4);
  const v = clamp(Math.abs(finiteNumber(speed, 0)), 0, 10000);
  const cosBank = Math.cos(bank);
  const sinBank = Math.sin(bank);
  const cosTheta = Math.cos(theta);
  const verticalG = finiteNumber(
    (v * v * (kv * cosBank + kh * sinBank) + G * cosBank * cosTheta) / G,
    1,
  );
  const lateralG = finiteNumber(
    (v * v * (-kv * sinBank + kh * cosBank) - G * sinBank * cosTheta) / G,
    0,
  );
  return { verticalG, lateralG, longitudinalG: 0 };
}

function contactLoadG(sample, speed) {
  const gs = forces(sample, speed);
  return clamp(Math.hypot(gs.verticalG, gs.lateralG), 0, 1e6);
}

function passiveLosses(before, after, v0, estimatedV1, ds, config) {
  const averageSpeed = Math.max(0, (v0 + estimatedV1) / 2);
  const contactLoad = (
    contactLoadG(before, averageSpeed) + contactLoadG(after, averageSpeed)
  ) / 2;
  const rolling = finiteEnergy(
    config.rollingResistance * config.mass * G * contactLoad * ds,
  );
  const drag = finiteEnergy(config.drag * config.mass * averageSpeed * averageSpeed * ds);
  return {
    rolling: Math.max(0, rolling),
    drag: Math.max(0, drag),
    total: Math.max(0, rolling + drag),
  };
}

function controlEndIndices(samples) {
  const result = new Array(samples.length);
  let groupEnd = samples.length - 1;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    if (i < samples.length - 1 && samples[i].part !== samples[i + 1].part) {
      groupEnd = i;
    }
    result[i] = groupEnd;
  }
  return result;
}

// Speed target semantics (station/lift/launch cutoffs):
// - station/lift: when below target, accelerate at the part acceleration
//   toward the target (ascending bound = target speed); when above target,
//   decelerate to the target using holdDeceleration (braking speed bound),
//   clamped to holdDeceleration; at target, hold.
// - launch: accelerate at launchAcceleration toward launchTargetSpeed; once
//   speed reaches the target the motor cuts out (launchCoasting) and the
//   train coasts, even downhill, so no re-engagement occurs.
// Partial-step integration assumes the computed force is constant over ds;
// peak uses that interval-average force times the maximum endpoint speed.
function desiredSpeed(part, v0, ds, remaining, config) {
  const v0sq = v0 * v0;
  if (part === 'station' || part === 'lift') {
    const target = part === 'station' ? config.stationTargetSpeed : config.liftTargetSpeed;
    const acceleration = part === 'station' ? config.stationAcceleration : config.liftAcceleration;
    if (v0 < target) {
      return Math.sqrt(Math.min(target * target, v0sq + 2 * acceleration * ds));
    }
    if (v0 > target) {
      const distance = Math.max(ds, remaining);
      const required = (v0sq - target * target) / Math.max(2 * distance, MIN_STEP);
      const deceleration = clamp(required, 0, config.holdDeceleration);
      return Math.sqrt(Math.max(target * target, v0sq - 2 * deceleration * ds));
    }
    return target;
  }

  if (part === 'launch') {
    return Math.sqrt(
      Math.min(config.launchTargetSpeed * config.launchTargetSpeed, v0sq + 2 * config.launchAcceleration * ds),
    );
  }

  if (part === 'brake') {
    const target = config.brakeTargetSpeed;
    if (v0 <= target) return v0;
    const distance = Math.max(ds, remaining);
    const required = (v0sq - target * target) / Math.max(2 * distance, MIN_STEP);
    const deceleration = clamp(required, 0, config.brakeDeceleration);
    return Math.sqrt(Math.max(target * target, v0sq - 2 * deceleration * ds));
  }

  return null;
}

function computeInterval(before, after, v0, estimateV1, ds, desired, activePart, config) {
  const mass = config.mass;
  const initialKinetic = finiteEnergy(0.5 * mass * v0 * v0);
  const potentialDelta = finiteEnergy(mass * G * (after.y - before.y));
  const losses = passiveLosses(before, after, v0, estimateV1, ds, config);
  const naturalKinetic = finiteEnergy(initialKinetic - potentialDelta - losses.total);
  const powered = activePart === 'station' || activePart === 'lift' || activePart === 'launch';
  const holdsSpeed = activePart === 'station' || activePart === 'lift';
  const brakes = activePart === 'brake';

  let powerWork = 0;
  let brakeWork = 0;
  if (desired !== null) {
    const desiredKinetic = finiteEnergy(0.5 * mass * desired * desired);
    const difference = finiteEnergy(desiredKinetic - naturalKinetic);
    if (powered && difference > 0) {
      powerWork = difference;
    } else if ((brakes || holdsSpeed) && difference < 0) {
      const deceleration = brakes ? config.brakeDeceleration : config.holdDeceleration;
      brakeWork = Math.min(-difference, finiteEnergy(mass * deceleration * ds));
    }
  }

  const finalKinetic = finiteEnergy(naturalKinetic + powerWork - brakeWork);
  return {
    initialKinetic,
    potentialDelta,
    rollingWork: losses.rolling,
    dragWork: losses.drag,
    lossWork: losses.total,
    naturalKinetic,
    powerWork,
    brakeWork,
    finalKinetic,
  };
}

function integrateInterval(before, after, v0, ds, remaining, config, launchCoasting) {
  const desired = launchCoasting ? null : desiredSpeed(after.part, v0, ds, remaining, config);
  const unpoweredGuess = Math.sqrt(Math.max(0, v0 * v0 - 2 * G * (after.y - before.y)));
  let estimate = desired ?? unpoweredGuess;
  if (!Number.isFinite(estimate)) estimate = v0;

  let result = computeInterval(before, after, v0, estimate, ds, desired, after.part, config);
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const kinetic = result.finalKinetic;
    if (kinetic <= 0) break;
    const next = Math.sqrt(Math.max(0, (2 * kinetic) / config.mass));
    if (Math.abs(next - estimate) <= 1e-10 * (1 + next)) {
      estimate = next;
      result = computeInterval(before, after, v0, estimate, ds, desired, after.part, config);
      break;
    }
    estimate = estimate * 0.35 + next * 0.65;
    result = computeInterval(before, after, v0, estimate, ds, desired, after.part, config);
  }

  return { ...result, desired };
}

function interpolateSample(before, after, ratio) {
  const r = clamp(finiteNumber(ratio, 0), 0, 1);
  const out = { ...after };
  for (const key of ['s', 'x', 'y', 'z', 'pitch', 'heading', 'bank', 'kVertical', 'kHorizontal']) {
    out[key] = before[key] + (after[key] - before[key]) * r;
  }
  out.part = after.part;
  out.partIndex = after.partIndex;
  return out;
}

function makeRow(sample, speed, time, longitudinalG, mass, work, braking) {
  const safeSpeed = clamp(finiteNumber(speed, 0), 0, 10000);
  const safeTime = Math.max(0, finiteNumber(time, 0));
  const gs = forces(sample, safeSpeed);
  const energy = finiteEnergy(
    0.5 * mass * safeSpeed * safeSpeed + mass * G * finiteNumber(sample.y, 0),
  );
  return {
    ...sample,
    speed: safeSpeed,
    time: safeTime,
    verticalG: finiteNumber(gs.verticalG, 1),
    lateralG: finiteNumber(gs.lateralG, 0),
    longitudinalG: finiteNumber(longitudinalG, 0),
    energy,
    work: finiteEnergy(work),
    braking: finiteEnergy(braking),
  };
}

function longitudinalProperG(step, distance, mass) {
  if (!(distance > MIN_STEP)) return 0;
  const contactWork = step.powerWork - step.brakeWork - step.rollingWork - step.dragWork;
  return finiteNumber(contactWork / (mass * G * distance), 0);
}

function isRollbackStop(sample) {
  if (sample.part === 'station' || sample.part === 'lift' || sample.part === 'launch' || sample.part === 'brake') {
    return false;
  }
  return Math.sin(finiteNumber(sample.pitch, 0)) > 0.02;
}

function stationaryCopy(row) {
  const gs = forces(row, 0);
  return {
    ...row,
    speed: 0,
    verticalG: finiteNumber(gs.verticalG, 1),
    lateralG: finiteNumber(gs.lateralG, 0),
    longitudinalG: 0,
    energy: finiteEnergy(row.energy - 0),
  };
}

function airtimeAnalysis(rows) {
  let total = 0;
  let openStart = null;
  const moments = [];

  const close = (end) => {
    if (openStart !== null && end - openStart > 1e-9) {
      moments.push({ start: openStart, end });
    }
    openStart = null;
  };

  for (let i = 1; i < rows.length; i += 1) {
    const before = rows[i - 1];
    const after = rows[i];
    const dt = after.time - before.time;
    if (!(dt > 0)) continue;

    const g0 = before.verticalG;
    const g1 = after.verticalG;
    const in0 = g0 <= AIRTIME_THRESHOLD;
    const in1 = g1 <= AIRTIME_THRESHOLD;
    let portion = null;

    if (in0 && in1) {
      portion = [0, 1];
    } else if (in0 !== in1) {
      const crossing = clamp((AIRTIME_THRESHOLD - g0) / (g1 - g0), 0, 1);
      portion = in0 ? [0, crossing] : [crossing, 1];
    }

    if (!portion) {
      close(before.time);
      continue;
    }

    const start = before.time + portion[0] * dt;
    const end = before.time + portion[1] * dt;
    if (openStart === null) openStart = start;
    total += Math.max(0, end - start);
    if (portion[1] < 1) close(end);
  }

  if (rows.length > 0) close(rows[rows.length - 1].time);
  return { airtime: total, moments };
}

function buildSummary(rows, status, airtimeSeconds, airtimeMoments, energyKWh, poweredWorkKWh, peakGridKW = 0) {
  const speeds = rows.map((row) => row.speed);
  const verticalGs = rows.map((row) => row.verticalG);
  const lateralGs = rows.map((row) => Math.abs(row.lateralG));
  const maxSpeed = speeds.length ? Math.max(...speeds) : 0;
  const minG = verticalGs.length ? Math.min(...verticalGs) : 0;
  const maxG = verticalGs.length ? Math.max(...verticalGs) : 0;
  const maxLateralG = lateralGs.length ? Math.max(...lateralGs) : 0;
  const duration = rows.length ? rows[rows.length - 1].time : 0;
  const airtime = Math.max(0, finiteNumber(airtimeSeconds, 0));
  const excitement = clamp((maxSpeed / 30) * 5 + airtime * 2, 0, 10);
  const intensity = clamp(((maxG + maxLateralG) / 2) * 2, 0, 10);
  const nausea = clamp(maxLateralG * 1.5 + Math.max(0, -minG) * 2, 0, 10);

  return {
    status,
    duration: Math.max(0, finiteNumber(duration, 0)),
    maxSpeed: finiteNumber(maxSpeed, 0),
    minG: finiteNumber(minG, 0),
    maxG: finiteNumber(maxG, 0),
    maxLateralG: finiteNumber(maxLateralG, 0),
    airtime,
    airtimeMoments,
    airtimeCount: airtimeMoments.length,
    hasAirtime: airtimeMoments.length > 0,
    energyKWh: Math.max(0, finiteNumber(energyKWh, 0)),
    poweredWorkKWh: Math.max(0, finiteNumber(poweredWorkKWh, 0)),
    gridEnergyKWh: Math.max(0, finiteNumber(energyKWh, 0)),
    // Peak grid power demand in kW. Modeled estimate (not metered utility
    // demand): per positive powered interval, tractive force =
    // deliveredWork / travelledDistance, and peak input =
    // force * maxBoundarySpeed / (efficiency * 1000). Zero when no powered
    // interval exists; no artificial floor is applied.
    peakGridKW: Math.max(0, finiteNumber(peakGridKW, 0)),
    excitement,
    intensity,
    nausea,
  };
}

export function ride(input, options = {}) {
  const config = readOptions(options);
  const samples = normalizeSamples(input);
  const rows = [];

  if (samples.length === 0) {
    return {
      status: 'complete',
      samples: rows,
      summary: buildSummary(rows, 'complete', 0, [], 0, 0),
    };
  }

  const mass = config.mass;
  const endIndices = controlEndIndices(samples);
  let speed = clamp(config.startingSpeed, 0, 10000);
  let time = 0;
  let work = 0;
  let braking = 0;
  let status = 'complete';
  let launchCoasting = false;
  // Peak modeled grid demand (kW): max over positive powered intervals.
  // Not metered utility demand; see buildSummary.
  let peakGridKW = 0;

  rows.push(makeRow(samples[0], speed, time, 0, mass, work, braking));

  for (let i = 0; i < samples.length - 1; i += 1) {
    const before = samples[i];
    const after = samples[i + 1];
    if (before.part !== after.part || before.partIndex !== after.partIndex) {
      launchCoasting = false;
    }
    if (after.part === 'launch' && speed >= config.launchTargetSpeed - 1e-9) {
      // Once released, this launch does not re-engage as the train coasts.
      launchCoasting = true;
    }
    const ds = after.s - before.s;
    if (!(ds > 0)) {
      rows.push(makeRow(after, speed, time, 0, mass, work, braking));
      continue;
    }

    const endIndex = endIndices[i + 1] ?? i + 1;
    const remaining = Math.max(ds, samples[endIndex].s - before.s);
    const step = integrateInterval(before, after, speed, ds, remaining, config, launchCoasting);
    const hypotheticalSpeedSq = finiteNumber((2 * step.finalKinetic) / mass, -1);

    if (step.finalKinetic <= 1e-9) {
      const denominator = speed * speed - hypotheticalSpeedSq;
      const ratio = speed > 1e-9 && denominator > 0
        ? clamp((speed * speed) / denominator, 0, 1)
        : 0;
      const distance = ds * ratio;
      const stopGeometry = interpolateSample(before, after, ratio);
      const scaledPower = step.powerWork * ratio;
      const scaledBraking = step.brakeWork * ratio;
      work = finiteEnergy(work + scaledPower);
      braking = finiteEnergy(braking + scaledBraking);
      const stallDt = speed > 1e-9 ? (2 * distance) / speed : 0;
      time += stallDt;
      // Partial-step (stalled) powered interval: use the travelled partial
      // distance and the initial boundary speed as the maximum boundary
      // speed (final speed is zero). Only physically justifiable when the
      // powered force is treated as constant over the partial distance.
      if (
        distance > 0 &&
        speed > 0 &&
        scaledPower > 0
      ) {
        const tractiveForce = scaledPower / distance;
        const candidate = (tractiveForce * speed) / (config.efficiency * 1000);
        if (Number.isFinite(candidate) && candidate > peakGridKW) peakGridKW = candidate;
      }

      const scaledStep = {
        powerWork: scaledPower,
        brakeWork: scaledBraking,
        rollingWork: step.rollingWork * ratio,
        dragWork: step.dragWork * ratio,
      };
      const stopLongitudinalG = longitudinalProperG(scaledStep, distance, mass);
      const stopRow = makeRow(
        stopGeometry,
        0,
        time,
        stopLongitudinalG,
        mass,
        work,
        braking,
      );
      rows.push(stopRow);
      status = isRollbackStop(stopGeometry) ? 'rollback' : 'stalled';

      const stationary = stationaryCopy(stopRow);
      for (let j = i + 2; j < samples.length; j += 1) {
        rows.push({ ...stationary });
      }
      break;
    }

    const nextSpeed = Math.sqrt(Math.max(0, hypotheticalSpeedSq));
    const dt = (2 * ds) / Math.max(speed + nextSpeed, 1e-9);
    time += dt;
    work = finiteEnergy(work + step.powerWork);
    braking = finiteEnergy(braking + step.brakeWork);
    // Peak modeled input for this positive powered interval: interval-average
    // tractive force (deliveredWork / travelledDistance) times the maximum
    // boundary speed, divided by efficiency and 1000. Max boundary speed is
    // the larger of the two endpoint speeds (speed before / speed after).
    if (
      dt > 0 &&
      Number.isFinite(dt) &&
      ds > 0 &&
      step.powerWork > 0
    ) {
      const tractiveForce = step.powerWork / ds;
      const maxBoundarySpeed = Math.max(speed, nextSpeed);
      const candidate = (tractiveForce * maxBoundarySpeed) / (config.efficiency * 1000);
      if (Number.isFinite(candidate) && candidate > peakGridKW) peakGridKW = candidate;
    }
    const longG = longitudinalProperG(step, ds, mass);
    speed = nextSpeed;
    rows.push(makeRow(after, speed, time, longG, mass, work, braking));
  }

  const airtime = airtimeAnalysis(rows);
  const finalWork = rows.length ? rows[rows.length - 1].work : 0;
  const poweredWorkKWh = Math.max(0, finalWork / 3.6e6);
  const energyKWh = poweredWorkKWh / config.efficiency;
  const summary = buildSummary(
    rows,
    status,
    airtime.airtime,
    airtime.moments,
    energyKWh,
    poweredWorkKWh,
    peakGridKW,
  );

  return { status, samples: rows, summary };
}
