/**
 * Gravity Park - deterministic track-clearance audit.
 *
 * Independent of src/track.js: it consumes any sampled polyline whose samples
 * carry s, x, y, z and partIndex (the track contract fields), so legacy and
 * future editor tracks can be checked without rebuilding geometry. The input
 * is never modified and no geometry is reconstructed.
 *
 * Measurement is 3-D segment-to-segment distance between rail passages:
 * - not sample-to-sample, so a crossing that happens halfway between two
 *   samples is still caught;
 * - not plan view, so a flyover with zero horizontal separation is accepted
 *   when the rails are vertically clear.
 *
 * Same continuous local rail is skipped by arc length, never by part index:
 * a train occupies one point of rail at a time. The default 8 m threshold
 * (16 sample steps at the typical 0.5 m) is well above one sample step and
 * below the shortest genuine return passage in the part catalogue; it matches
 * the clearance contract constant in tests/geometry-regressions.test.js. For
 * a closed route pass `closed: true` so coincident endpoints are treated as
 * local rail as well. An open seam is always audited as an open route.
 *
 * Broad phase: a uniform grid with cell size >= clearance. Each segment is
 * inserted in every cell its bounding box touches, and each segment queries
 * one ring of neighbouring cells, which is sufficient because two points
 * within `clearance` are at most one cell apart. Deduplication plus the
 * arc-length early exit keep the exact-distance work bounded by local rail
 * density instead of the square of the sample count.
 */

export const DEFAULT_CLEARANCE = 2.5; // metres, minimum 3-D rail-to-rail distance
export const DEFAULT_MIN_ARC_GAP = 8; // metres along the route treated as the same local rail

const EPS = 1e-12;
const SEAM_TOLERANCE = 1e-6; // metres, matching track.js circuit closure

const clamp01 = (value) => Math.min(1, Math.max(0, value));

function mod(value, period) {
  const rest = value % period;
  return rest < 0 ? rest + period : rest;
}

function readOptions(options) {
  const source = options === undefined ? {} : options;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('options must be an object');
  }
  const clearance = source.clearance === undefined ? DEFAULT_CLEARANCE : source.clearance;
  if (!Number.isFinite(clearance) || clearance <= 0) {
    throw new RangeError('clearance must be a finite number greater than 0');
  }
  const minArcGap = source.minArcGap === undefined ? DEFAULT_MIN_ARC_GAP : source.minArcGap;
  if (!Number.isFinite(minArcGap) || minArcGap < 0) {
    throw new RangeError('minArcGap must be a finite number greater than or equal to 0');
  }
  const closed = source.closed === undefined ? false : source.closed;
  if (typeof closed !== 'boolean') {
    throw new TypeError('closed must be a boolean');
  }
  const includeDetails = source.includeDetails ?? true;
  if (typeof includeDetails !== 'boolean') throw new TypeError('includeDetails must be a boolean');
  return { clearance, minArcGap, closed, includeDetails };
}

function validateSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new TypeError('samples must be a non-empty array of track samples');
  }
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (!sample || typeof sample !== 'object') {
      throw new TypeError(`sample ${i} must be an object`);
    }
    for (const key of ['s', 'x', 'y', 'z']) {
      if (!Number.isFinite(sample[key])) {
        throw new TypeError(`sample ${i}.${key} must be a finite number`);
      }
    }
    if (!Number.isInteger(sample.partIndex) || sample.partIndex < 0) {
      throw new TypeError(`sample ${i}.partIndex must be a non-negative integer`);
    }
    if (i > 0 && !(sample.s > samples[i - 1].s)) {
      throw new TypeError(`sample ${i}.s must be greater than sample ${i - 1}.s`);
    }
  }
}

function makeSegments(samples) {
  const segments = [];
  for (let i = 0; i + 1 < samples.length; i += 1) {
    const a = samples[i];
    const b = samples[i + 1];
    segments.push({
      index: segments.length,
      sampleIndex: i,
      endSampleIndex: i + 1,
      // Endpoint ownership: the active part at the endpoint owns the
      // interval that ends there (docs/CONTRACT.md).
      partIndex: b.partIndex,
      s0: a.s,
      s1: b.s,
      ax: a.x, ay: a.y, az: a.z,
      bx: b.x, by: b.y, bz: b.z,
      minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y),
      minZ: Math.min(a.z, b.z), maxZ: Math.max(a.z, b.z),
    });
  }
  return segments;
}

// Shortest arc distance between two s intervals. Intervals are one sample
// step long, so the exact circle arithmetic below is cheap and exact for
// disjoint intervals; overlapping intervals are 0.
function intervalArcGap(a, b, totalLength, closed) {
  if (!closed) {
    if (a.s1 <= b.s0) return b.s0 - a.s1;
    if (b.s1 <= a.s0) return a.s0 - b.s1;
    return 0;
  }
  const lengthA = a.s1 - a.s0;
  const lengthB = b.s1 - b.s0;
  const forward = mod(b.s0 - a.s1, totalLength);
  const backward = mod(a.s0 - b.s1, totalLength);
  // Disjoint intervals satisfy forward + backward === totalLength - lengths;
  // overlapping ones exceed it.
  if (forward + backward > totalLength - lengthA - lengthB + 1e-9) return 0;
  return Math.min(forward, backward);
}

function arcDistance(sA, sB, totalLength, closed) {
  const direct = Math.abs(sB - sA);
  if (!closed || totalLength <= 0) return direct;
  return Math.max(0, Math.min(direct, totalLength - direct));
}

// Closest points between two 3-D segments (Ericson, Real-Time Collision
// Detection, ClosestPtSegmentSegment). Degenerate (zero-length) segments fall
// back to point-to-segment. Returns parameters s/t along each segment and the
// two closest points.
function closestSegmentPoints(
  px, py, pz, qx, qy, qz,
  rx, ry, rz, ux, uy, uz,
) {
  const d1x = qx - px; const d1y = qy - py; const d1z = qz - pz;
  const d2x = ux - rx; const d2y = uy - ry; const d2z = uz - rz;
  const wx = px - rx; const wy = py - ry; const wz = pz - rz;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * wx + d2y * wy + d2z * wz;

  let s;
  let t;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1x * wx + d1y * wy + d1z * wz;
    if (e <= EPS) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > EPS * a * e) s = clamp01((b * f - c * e) / denom);
      else s = 0; // parallel: any s is equally good; the t clamp below fixes it
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }

  const x = px + d1x * s; const y = py + d1y * s; const z = pz + d1z * s;
  const ox = rx + d2x * t; const oy = ry + d2y * t; const oz = rz + d2z * t;
  return {
    distance: Math.hypot(x - ox, y - oy, z - oz),
    planDistance: Math.hypot(x - ox, z - oz),
    verticalGap: Math.abs(y - oy),
    s,
    t,
    x, y, z,
    ox, oy, oz,
  };
}

function encounterFor(a, b, hit, totalLength, closed) {
  const sA = a.s0 + (a.s1 - a.s0) * hit.s;
  const sB = b.s0 + (b.s1 - b.s0) * hit.t;
  return {
    distance: hit.distance,
    planDistance: hit.planDistance,
    verticalGap: hit.verticalGap,
    arcGap: arcDistance(sA, sB, totalLength, closed),
    a: {
      segmentIndex: a.index,
      sampleIndex: a.sampleIndex,
      endSampleIndex: a.endSampleIndex,
      partIndex: a.partIndex,
      s: sA,
      s0: a.s0,
      s1: a.s1,
    },
    b: {
      segmentIndex: b.index,
      sampleIndex: b.sampleIndex,
      endSampleIndex: b.endSampleIndex,
      partIndex: b.partIndex,
      s: sB,
      s0: b.s0,
      s1: b.s1,
    },
    pointA: { x: hit.x, y: hit.y, z: hit.z },
    pointB: { x: hit.ox, y: hit.oy, z: hit.oz },
  };
}

function groupConflicts(violations) {
  const groups = new Map();
  for (const violation of violations) {
    const partA = Math.min(violation.a.partIndex, violation.b.partIndex);
    const partB = Math.max(violation.a.partIndex, violation.b.partIndex);
    const key = `${partA}:${partB}`;
    let group = groups.get(key);
    if (!group) {
      group = { partA, partB, count: 0, minDistance: Infinity, closest: null };
      groups.set(key, group);
    }
    group.count += 1;
    if (violation.distance < group.minDistance) {
      group.minDistance = violation.distance;
      group.closest = violation;
    }
  }
  return [...groups.values()].sort((x, y) =>
    x.minDistance - y.minDistance || x.partA - y.partA || x.partB - y.partB);
}

/**
 * Audit a sampled track for rail-to-rail clearance violations.
 *
 * @param {Array<{s:number,x:number,y:number,z:number,partIndex:number}>} samples
 *   Track samples in route order; extra fields (part, pitch, heading, ...) are
 *   ignored. s must increase. The array and its objects are not modified.
 * @param {{clearance?:number,minArcGap?:number,closed?:boolean,includeDetails?:boolean}} [options]
 *   Set includeDetails to false to keep counts, closest gap, and implicated
 *   parts while leaving the per-encounter violations and conflicts empty.
 * @returns {{
 *   ok:boolean, clearance:number, minArcGap:number, closed:boolean,
 *   totalLength:number, sampleCount:number, segmentCount:number,
 *   stats:{candidatePairs:number,localPairsSkipped:number,testedPairs:number},
 *   minDistance:number, closest:object|null,
 *   violationCount:number, violations:object[], conflicts:object[],
 *   implicatedParts:number[]
 * }}
 */
export function auditClearance(samples, options) {
  const { clearance, minArcGap, closed: wrapSeam, includeDetails } = readOptions(options);
  validateSamples(samples);

  const segments = makeSegments(samples);
  const start = samples[0];
  const end = samples.at(-1);
  const totalLength = end.s - start.s;
  const closed = wrapSeam && totalLength > 0
    && Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) <= SEAM_TOLERANCE;
  const cellSize = Math.max(clearance, 0.5);

  // Uniform grid broad phase: insert every segment into all cells its AABB
  // touches, then query the one-cell ring around each segment.
  const grid = new Map();
  for (const segment of segments) {
    const ix0 = Math.floor(segment.minX / cellSize);
    const ix1 = Math.floor(segment.maxX / cellSize);
    const iy0 = Math.floor(segment.minY / cellSize);
    const iy1 = Math.floor(segment.maxY / cellSize);
    const iz0 = Math.floor(segment.minZ / cellSize);
    const iz1 = Math.floor(segment.maxZ / cellSize);
    for (let ix = ix0; ix <= ix1; ix += 1) {
      for (let iy = iy0; iy <= iy1; iy += 1) {
        for (let iz = iz0; iz <= iz1; iz += 1) {
          const key = `${ix},${iy},${iz}`;
          let bucket = grid.get(key);
          if (!bucket) {
            bucket = [];
            grid.set(key, bucket);
          }
          bucket.push(segment.index);
        }
      }
    }
  }

  const stamp = new Int32Array(segments.length).fill(-1);
  let candidatePairs = 0;
  let localPairsSkipped = 0;
  let testedPairs = 0;
  let violationCount = 0;
  let minDistance = Infinity;
  let closest = null;
  const violations = [];
  const implicated = new Set();

  for (const segment of segments) {
    const ix0 = Math.floor(segment.minX / cellSize) - 1;
    const ix1 = Math.floor(segment.maxX / cellSize) + 1;
    const iy0 = Math.floor(segment.minY / cellSize) - 1;
    const iy1 = Math.floor(segment.maxY / cellSize) + 1;
    const iz0 = Math.floor(segment.minZ / cellSize) - 1;
    const iz1 = Math.floor(segment.maxZ / cellSize) + 1;

    for (let ix = ix0; ix <= ix1; ix += 1) {
      for (let iy = iy0; iy <= iy1; iy += 1) {
        for (let iz = iz0; iz <= iz1; iz += 1) {
          const bucket = grid.get(`${ix},${iy},${iz}`);
          if (!bucket) continue;
          for (const otherIndex of bucket) {
            if (otherIndex <= segment.index) continue;
            if (stamp[otherIndex] === segment.index) continue;
            stamp[otherIndex] = segment.index;
            candidatePairs += 1;

            const other = segments[otherIndex];
            // Early exit: same continuous local rail.
            if (intervalArcGap(segment, other, totalLength, closed) < minArcGap) {
              localPairsSkipped += 1;
              continue;
            }

            testedPairs += 1;
            const hit = closestSegmentPoints(
              segment.ax, segment.ay, segment.az, segment.bx, segment.by, segment.bz,
              other.ax, other.ay, other.az, other.bx, other.by, other.bz,
            );
            const isClosest = hit.distance < minDistance;
            const isViolation = hit.distance < clearance;
            if (isClosest) minDistance = hit.distance;
            if (isViolation) {
              violationCount += 1;
              implicated.add(segment.partIndex);
              implicated.add(other.partIndex);
            }
            if (!isClosest && !(isViolation && includeDetails)) continue;

            const encounter = encounterFor(segment, other, hit, totalLength, closed);
            if (isClosest) closest = encounter;
            if (isViolation && includeDetails) violations.push(encounter);
          }
        }
      }
    }
  }

  violations.sort((p, q) =>
    p.distance - q.distance
    || p.a.s - q.a.s
    || p.b.s - q.b.s
    || p.a.partIndex - q.a.partIndex
    || p.b.partIndex - q.b.partIndex);

  return {
    ok: violationCount === 0,
    clearance,
    minArcGap,
    closed,
    totalLength,
    sampleCount: samples.length,
    segmentCount: segments.length,
    stats: { candidatePairs, localPairsSkipped, testedPairs },
    minDistance,
    closest,
    violationCount,
    violations,
    conflicts: groupConflicts(violations),
    implicatedParts: [...implicated].sort((x, y) => x - y),
  };
}
