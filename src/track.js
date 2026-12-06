/**
 * Gravity Park — track catalogue and geometry.
 *
 * Coordinates: x east, y up, z north. Heading 0 points along +x and
 * increases towards +z. Pitch is the tangent elevation and is cumulative:
 * a vertical loop leaves it at +2π so the curve stays continuous. All
 * consumers should use sin/cos of pitch, never compare pitch values.
 *
 * Every element starts and ends with zero curvature and zero bank, so
 * elements compose without kinks. Distances are exact arc lengths.
 */

const G = 9.81;
const TAU = Math.PI * 2;

export const MAX_PARTS = 64;

const SAMPLE_STEP = 0.5;        // m between samples inside one element
const MAX_HEIGHT = 55;          // m soft ceiling for stacked lifts
const GROUND_CLEARANCE = 0.35;  // m minimum rail height
const MAX_BANK = (65 * Math.PI) / 180;
const MIN_DESIGN_SPEED = 8;     // m/s used for banking on low elements
const MAX_DESIGN_SPEED = 19;    // m/s cap for banking calculations

// Return-station derivation. A circuit may only extend its terminal station
// between the 16 m platform minimum and 64 m, the longest documented return.
const STATION_MIN_LENGTH = 16;  // m
const STATION_MAX_LENGTH = 64;  // m
const SEAM_POSITION_TOLERANCE = 1e-6; // m
const SEAM_ANGLE_TOLERANCE = 1e-9;    // rad

export const PARTS = Object.freeze({
  station: Object.freeze({
    label: 'Station',
    cost: 1200,
    description: 'Level 16 m platform. Dispatch at walking pace.',
  }),
  lift: Object.freeze({
    label: 'Chain lift',
    cost: 900,
    description: 'Smooth 60 m climb to about 22 m with a rounded crest.',
  }),
  drop: Object.freeze({
    label: 'Drop',
    cost: 700,
    description: '55 m run with a 21.5 m descent, kept clear of the ground.',
  }),
  hill: Object.freeze({
    label: 'Air-time hill',
    cost: 600,
    description: '55 m crest with a 5 m rise and a matching descent.',
  }),
  curve: Object.freeze({
    label: 'Banked turn',
    cost: 800,
    description: '65 m, 90° banked turn. Direction alternates left and right.',
  }),
  loop: Object.freeze({
    label: 'Vertical loop',
    cost: 1500,
    description: '7 m circular loop with smooth clothoid-style entries and exits.',
  }),
  launch: Object.freeze({
    label: 'Launch',
    cost: 1800,
    description: '40 m level launch straight for powered acceleration.',
  }),
  brake: Object.freeze({
    label: 'Brake run',
    cost: 400,
    description: '30 m level braking straight.',
  }),
  straight: Object.freeze({
    label: 'Straight',
    cost: 250,
    description: '25 m level connector.',
  }),
  'curve-left': Object.freeze({
    label: 'Left banked turn',
    cost: 800,
    description: '65 m, 90° banked turn. Always curves left.',
  }),
  'curve-right': Object.freeze({
    label: 'Right banked turn',
    cost: 800,
    description: '65 m, 90° banked turn. Always curves right.',
  }),
});

const SPECS = Object.freeze({
  station: { kind: 'flat', length: 16 },
  lift: { kind: 'lift', length: 60, target: 22 },
  drop: { kind: 'drop', length: 55, target: 21.5 },
  hill: { kind: 'hill', length: 55, target: 5 },
  curve: { kind: 'curve', length: 65, angle: Math.PI / 2 },
  loop: { kind: 'loop', radius: 7, transition: 14 },
  launch: { kind: 'flat', length: 40 },
  brake: { kind: 'flat', length: 30 },
  straight: { kind: 'flat', length: 25 },
  'curve-left': { kind: 'curve', length: 65, angle: Math.PI / 2, direction: 1 },
  'curve-right': { kind: 'curve', length: 65, angle: Math.PI / 2, direction: -1 },
});

export const STARTER_TRACK = Object.freeze([
  'station',
  'lift',
  'drop',
  'hill',
  'curve',
  'hill',
  'curve',
  'hill',
  'station',
]);

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

function bump(u) {
  const s = Math.sin(Math.PI * u);
  return s * s;
}

function crest(u) {
  return Math.sin(TAU * u) * bump(u);
}

function turnWeight(u) {
  return 2 * bump(u);
}

function turnCumulative(u) {
  return u - Math.sin(TAU * u) / TAU;
}

function smootherstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function smootherstepIntegral(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * x * (x * x - 3 * x + 2.5);
}

function integrateScalar(fn, a, b, steps = 96) {
  const n = steps % 2 === 0 ? steps : steps + 1;
  const h = (b - a) / n;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < n; i += 1) {
    sum += fn(a + i * h) * (i % 2 === 0 ? 2 : 4);
  }
  return (sum * h) / 3;
}

function solveAmplitude(heightFor, target, maxAmplitude) {
  if (!(target > 0)) return 0;
  if (heightFor(maxAmplitude) <= target) return maxAmplitude;
  let lo = 0;
  let hi = maxAmplitude;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) / 2;
    if (heightFor(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const amplitudeCache = new Map();

function cachedAmplitude(key, heightFor, target, maxAmplitude) {
  if (amplitudeCache.has(key)) return amplitudeCache.get(key);
  const value = solveAmplitude(heightFor, target, maxAmplitude);
  amplitudeCache.set(key, value);
  return value;
}

function makeGeometry(id, state, context) {
  const spec = SPECS[id];
  const basePitch = state.pitch;
  const baseHeading = state.heading;

  if (spec.kind === 'flat') {
    // The terminal station may be lengthened to close a verified circuit;
    // every other flat part keeps its catalogue length.
    const length = Number.isFinite(context.lengthOverride)
      ? context.lengthOverride
      : spec.length;
    return {
      length,
      pitchAt: () => basePitch,
      headingAt: () => baseHeading,
      kVerticalAt: () => 0,
      kHorizontalAt: () => 0,
    };
  }

  if (spec.kind === 'lift' || spec.kind === 'drop') {
    const L = spec.length;
    const sign = spec.kind === 'lift' ? 1 : -1;
    const available = spec.kind === 'lift'
      ? Math.max(0, MAX_HEIGHT - state.y)
      : Math.max(0, state.y - GROUND_CLEARANCE);
    const target = Math.min(spec.target, available);
    const amplitude = cachedAmplitude(
      `${spec.kind}:${target}`,
      (a) => L * integrateScalar((u) => Math.sin(a * bump(u)), 0, 1),
      target,
      1.2,
    );
    return {
      length: L,
      pitchAt: (s) => basePitch + sign * amplitude * bump(clamp(s / L, 0, 1)),
      headingAt: () => baseHeading,
      kVerticalAt: (s) => {
        const u = clamp(s / L, 0, 1);
        return (sign * amplitude * Math.PI * Math.sin(TAU * u)) / L;
      },
      kHorizontalAt: () => 0,
    };
  }

  if (spec.kind === 'hill') {
    const L = spec.length;
    const amplitude = cachedAmplitude(
      `${spec.kind}:${spec.target}`,
      (a) => L * integrateScalar((u) => Math.sin(a * crest(u)), 0, 0.5),
      spec.target,
      1.2,
    );
    return {
      length: L,
      pitchAt: (s) => basePitch + amplitude * crest(clamp(s / L, 0, 1)),
      headingAt: () => baseHeading,
      kVerticalAt: (s) => {
        const u = clamp(s / L, 0, 1);
        const sinPi = Math.sin(Math.PI * u);
        const sin2Pi = Math.sin(TAU * u);
        return (amplitude / L)
          * (TAU * Math.cos(TAU * u) * sinPi * sinPi + Math.PI * sin2Pi * sin2Pi);
      },
      kHorizontalAt: () => 0,
    };
  }

  if (spec.kind === 'curve') {
    const L = spec.length;
    const angle = (spec.direction ?? context.curveDirection) * spec.angle;
    return {
      length: L,
      pitchAt: () => basePitch,
      headingAt: (s) => baseHeading + angle * turnCumulative(clamp(s / L, 0, 1)),
      kVerticalAt: () => 0,
      kHorizontalAt: (s) => {
        const u = clamp(s / L, 0, 1);
        return (Math.cos(basePitch) * angle * turnWeight(u)) / L;
      },
    };
  }

  if (spec.kind === 'loop') {
    const R = spec.radius;
    const Lt = spec.transition;
    const Lc = TAU * R - Lt;
    const L = Lc + 2 * Lt;
    const kPeak = 1 / R;
    const A = 0.3;
    const kAt = (s) => {
      if (s <= 0 || s >= L) return 0;
      if (s < Lt) return kPeak * smootherstep(s / Lt);
      if (s < Lt + Lc) return kPeak;
      return kPeak * (1 - smootherstep((s - Lt - Lc) / Lt));
    };
    const headingOffset = (s) => {
      const u = clamp(s / L, 0, 1);
      return A * (1 - Math.cos(2 * Math.PI * u)) / 2;
    };
    const pitchAt = (s) => {
      const x = clamp(s, 0, L);
      if (x <= Lt) return basePitch + (Lt / R) * smootherstepIntegral(x / Lt);
      if (x <= Lt + Lc) return basePitch + Lt / (2 * R) + (x - Lt) / R;
      const t = (x - Lt - Lc) / Lt;
      return basePitch + TAU - (Lt / R) * (0.5 - t + smootherstepIntegral(t));
    };
    return {
      length: L,
      pitchAt,
      headingAt: (s) => baseHeading + headingOffset(s),
      kVerticalAt: kAt,
      kHorizontalAt: (s) => {
        const u = clamp(s / L, 0, 1);
        return (A * (Math.PI / L) * Math.sin(2 * Math.PI * u)) * Math.cos(pitchAt(s));
      },
    };
  }

  throw new Error(`Unknown geometry kind for part "${id}"`);
}

function integrateSegment(x, y, z, from, to, pitchAt, headingAt) {
  const distance = to - from;
  if (distance <= 0) return [x, y, z];
  const steps = Math.max(1, Math.ceil(distance / 0.1));
  const h = distance / steps;
  let px = x;
  let py = y;
  let pz = z;

  for (let i = 0; i < steps; i += 1) {
    const a = from + i * h;
    const b = a + h;
    const mid = a + h / 2;
    const fa = tangent(a, pitchAt, headingAt);
    const fm = tangent(mid, pitchAt, headingAt);
    const fb = tangent(b, pitchAt, headingAt);
    px += (h / 6) * (fa[0] + 4 * fm[0] + fb[0]);
    py += (h / 6) * (fa[1] + 4 * fm[1] + fb[1]);
    pz += (h / 6) * (fa[2] + 4 * fm[2] + fb[2]);
  }

  return [px, py, pz];
}

function tangent(s, pitchAt, headingAt) {
  const pitch = pitchAt(s);
  const heading = headingAt(s);
  const horizontal = Math.cos(pitch);
  return [horizontal * Math.cos(heading), Math.sin(pitch), horizontal * Math.sin(heading)];
}

function sampleTangent(sample) {
  const horizontal = Math.cos(sample.pitch);
  return [
    horizontal * Math.cos(sample.heading),
    Math.sin(sample.pitch),
    horizontal * Math.sin(sample.heading),
  ];
}

// Shortest signed angle in (-pi, pi], so a full turn and its mirror both
// compare equal to zero.
function wrapAngle(angle) {
  let wrapped = angle % TAU;
  if (wrapped <= -Math.PI) wrapped += TAU;
  else if (wrapped > Math.PI) wrapped -= TAU;
  return wrapped;
}

/**
 * Length of the terminal station that would close the route, or null.
 *
 * The return approach must be level, travelling forward towards the origin,
 * collinear with it, and tangent-aligned with the origin. A match is a real
 * straight of 16-64 m (platform minimum to longest documented return), never
 * snapped or teleported: the station simply runs the measured distance.
 */
function deriveReturnStationLength(approach, origin) {
  const dx = origin.x - approach.x;
  const dy = origin.y - approach.y;
  const dz = origin.z - approach.z;
  const distance = Math.hypot(dx, dy, dz);
  if (!(distance > 0) || !Number.isFinite(distance)) return null;

  const [tx, ty, tz] = sampleTangent(approach);
  const forward = dx * tx + dy * ty + dz * tz;
  if (!(forward > 0)) return null; // the tangent points away from the origin
  // Bounds are physical, tolerance only covers integration noise at the edge.
  if (forward < STATION_MIN_LENGTH - SEAM_POSITION_TOLERANCE
    || forward > STATION_MAX_LENGTH + SEAM_POSITION_TOLERANCE) return null;

  // Collinear: the origin lies on the forward tangent line, not beside it.
  const lateral = Math.hypot(
    dx - forward * tx,
    dy - forward * ty,
    dz - forward * tz,
  );
  if (lateral > SEAM_POSITION_TOLERANCE) return null;

  // Tangent aligned with the origin, modulo whole turns.
  if (Math.abs(wrapAngle(approach.heading - origin.heading)) > SEAM_ANGLE_TOLERANCE) return null;
  if (Math.abs(wrapAngle(approach.pitch - origin.pitch)) > SEAM_ANGLE_TOLERANCE) return null;

  return forward;
}

export function validateTrack(ids) {
  if (!Array.isArray(ids)) return false;
  if (ids.length < 1 || ids.length > MAX_PARTS) return false;
  if (ids[0] !== 'station') return false;

  let stations = 0;
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(PARTS, id)) {
      return false;
    }
    if (id === 'station') {
      stations += 1;
      if (i !== 0 && i !== ids.length - 1) return false;
    }
  }

  return stations <= 2;
}

export function buildTrack(ids) {
  if (!validateTrack(ids)) {
    throw new TypeError(
      'Invalid track: use 1-64 known parts, start with station, and only place station first or last.',
    );
  }

  const samples = [{
    s: 0,
    x: 0,
    y: 0,
    z: 0,
    pitch: 0,
    heading: 0,
    bank: 0,
    kVertical: 0,
    kHorizontal: 0,
    part: ids[0],
    partIndex: 0,
  }];

  let state = { x: 0, y: 0, z: 0, pitch: 0, heading: 0, s: 0 };
  const origin = { x: 0, y: 0, z: 0, pitch: 0, heading: 0 };
  let curveCount = 0;

  for (let partIndex = 0; partIndex < ids.length; partIndex += 1) {
    const id = ids[partIndex];
    const context = {
      curveDirection: curveCount % 2 === 0 ? 1 : -1,
    };
    if (id === 'curve') curveCount += 1;

    // Only the terminal station can be derived: the approach state is the
    // end of the previous part, and the origin is the dispatch point.
    if (id === 'station' && partIndex > 0 && partIndex === ids.length - 1) {
      const derived = deriveReturnStationLength(state, origin);
      if (derived !== null) context.lengthOverride = derived;
    }

    const geometry = makeGeometry(id, state, context);
    const L = geometry.length;
    const startS = state.s;
    const targets = [];
    for (let local = SAMPLE_STEP; local < L - 1e-6; local += SAMPLE_STEP) {
      targets.push(local);
    }
    targets.push(L);

    let localFrom = 0;
    let x = state.x;
    let y = state.y;
    let z = state.z;

    for (const local of targets) {
      const [nx, ny, nz] = integrateSegment(
        x, y, z, localFrom, local,
        geometry.pitchAt, geometry.headingAt,
      );
      x = nx;
      y = ny;
      z = nz;
      if (y < 0 && y > -1e-6) y = 0;

      samples.push({
        s: startS + local,
        x,
        y,
        z,
        pitch: geometry.pitchAt(local),
        heading: geometry.headingAt(local),
        bank: 0,
        kVertical: geometry.kVerticalAt(local),
        kHorizontal: geometry.kHorizontalAt(local),
        part: id,
        partIndex,
      });
      localFrom = local;
    }

    state = {
      x,
      y,
      z,
      pitch: geometry.pitchAt(L),
      heading: geometry.headingAt(L),
      s: startS + L,
    };
  }

  let referenceHeight = 0;
  for (const sample of samples) {
    referenceHeight = Math.max(referenceHeight, sample.y);
    if (SPECS[sample.part]?.kind !== 'curve') {
      sample.bank = 0;
      continue;
    }
    const drop = Math.max(0, referenceHeight - sample.y);
    const designSpeed = clamp(
      Math.sqrt(2 * G * drop),
      MIN_DESIGN_SPEED,
      MAX_DESIGN_SPEED,
    );
    const raw = Math.atan((designSpeed * designSpeed * sample.kHorizontal) / G);
    sample.bank = clamp(raw, -MAX_BANK, MAX_BANK);
  }

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (!Number.isFinite(sample.s) || !Number.isFinite(sample.x)
      || !Number.isFinite(sample.y) || !Number.isFinite(sample.z)
      || !Number.isFinite(sample.pitch) || !Number.isFinite(sample.heading)
      || !Number.isFinite(sample.bank) || !Number.isFinite(sample.kVertical)
      || !Number.isFinite(sample.kHorizontal)) {
      throw new Error(`Non-finite geometry in part ${sample.partIndex}`);
    }
    if (i > 0 && !(sample.s > samples[i - 1].s)) {
      throw new Error('Track distances must increase');
    }
  }

  return samples;
}

function seamNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Measure the geometric seam between the first and last sample.
 *
 * Units: positions in metres, angles in radians, curvature in 1/m. `position`
 * is the end relative to the start (end - start), so a closed circuit reports
 * (0, 0, 0). `closed` requires the position gap, heading error and grade error
 * to be within 1e-6 m and 1e-9 rad. Curvature is reported on both sides for
 * comfort analysis but does not decide `closed`: a curvature step is a kink,
 * not an open seam. Inputs shorter than two samples, or with non-finite seam
 * values, report open with finite fallbacks instead of throwing.
 *
 * @param {Array<object>} samples
 * @returns {{
 *   closed: boolean,
 *   position: {x: number, y: number, z: number, distance: number},
 *   heading: {error: number},
 *   grade: {error: number},
 *   curvature: {
 *     start: {vertical: number, horizontal: number},
 *     end: {vertical: number, horizontal: number},
 *     error: {vertical: number, horizontal: number},
 *   },
 * }}
 */
export function getCircuitStatus(samples) {
  const empty = {
    closed: false,
    position: { x: 0, y: 0, z: 0, distance: 0 },
    heading: { error: 0 },
    grade: { error: 0 },
    curvature: {
      start: { vertical: 0, horizontal: 0 },
      end: { vertical: 0, horizontal: 0 },
      error: { vertical: 0, horizontal: 0 },
    },
  };
  if (!Array.isArray(samples) || samples.length < 2) return empty;

  const start = samples[0] && typeof samples[0] === 'object' ? samples[0] : {};
  const end = samples[samples.length - 1] && typeof samples[samples.length - 1] === 'object'
    ? samples[samples.length - 1]
    : {};
  const keys = ['x', 'y', 'z', 'pitch', 'heading', 'kVertical', 'kHorizontal'];
  let finite = true;
  for (const source of [start, end]) {
    for (const key of keys) {
      if (!(typeof source[key] === 'number' && Number.isFinite(source[key]))) finite = false;
    }
  }

  const x = seamNumber(end.x) - seamNumber(start.x);
  const y = seamNumber(end.y) - seamNumber(start.y);
  const z = seamNumber(end.z) - seamNumber(start.z);
  const distance = Math.hypot(x, y, z);
  const headingError = wrapAngle(seamNumber(end.heading) - seamNumber(start.heading));
  const gradeError = wrapAngle(seamNumber(end.pitch) - seamNumber(start.pitch));
  const curvatureStart = {
    vertical: seamNumber(start.kVertical),
    horizontal: seamNumber(start.kHorizontal),
  };
  const curvatureEnd = {
    vertical: seamNumber(end.kVertical),
    horizontal: seamNumber(end.kHorizontal),
  };
  const curvatureError = {
    vertical: curvatureEnd.vertical - curvatureStart.vertical,
    horizontal: curvatureEnd.horizontal - curvatureStart.horizontal,
  };

  const closed = finite
    && distance <= SEAM_POSITION_TOLERANCE
    && Math.abs(headingError) <= SEAM_ANGLE_TOLERANCE
    && Math.abs(gradeError) <= SEAM_ANGLE_TOLERANCE;

  return {
    closed,
    position: { x, y, z, distance },
    heading: { error: headingError },
    grade: { error: gradeError },
    curvature: { start: curvatureStart, end: curvatureEnd, error: curvatureError },
  };
}
