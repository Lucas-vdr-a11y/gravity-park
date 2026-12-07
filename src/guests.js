// Pure, deterministic, typed-array crowd simulation.
// Simulates movement and short amenity stops on the entrance-connected path graph.

const DWELL_SECONDS = 1.2;
const DWELL_COOLDOWN = 3.0;
const PREF_SNACK = 1;
const PREF_THRILL = 2;

function toFiniteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toInt(value, fallback = 0) {
  const n = toFiniteNumber(value, fallback);
  return Math.trunc(n);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function key(x, z) {
  return `${x},${z}`;
}

function parseNode(entry) {
  let x;
  let z;
  if (typeof entry === 'string') {
    const parts = entry.split(',');
    if (parts.length !== 2) return null;
    x = Number(parts[0].trim());
    z = Number(parts[1].trim());
  } else if (Array.isArray(entry) && entry.length >= 2) {
    x = Number(entry[0]);
    z = Number(entry[1]);
  } else if (entry && typeof entry === 'object') {
    x = Number(entry.x);
    z = Number(entry.z);
  } else {
    return null;
  }
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  if (!Number.isInteger(x) || !Number.isInteger(z)) return null;
  return key(x, z);
}

function parseConnectedPaths(input) {
  const out = new Set();
  if (!input) return out;
  let iter = input;
  if (input instanceof Set) iter = input.values();
  else if (!Array.isArray(input) && typeof input[Symbol.iterator] === 'function') iter = input[Symbol.iterator]();
  else if (!Array.isArray(input)) return out;
  for (const entry of iter) {
    const k = parseNode(entry);
    if (k !== null) out.add(k);
  }
  return out;
}

function parseFacilities(input) {
  const out = [];
  if (!Array.isArray(input)) return out;
  for (const f of input) {
    if (!f || typeof f !== 'object') continue;
    const type = typeof f.type === 'string' ? f.type : '';
    const x = toInt(f.x, NaN);
    const z = toInt(f.z, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    out.push({ type, x, z });
  }
  return out;
}

function splitmix32(seed) {
  let z = (seed + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  return (z ^ (z >>> 15)) >>> 0;
}

function frac(v) {
  return v - Math.floor(v);
}

function isAdjacentToNode(fx, fz, nodeSet) {
  return (
    nodeSet.has(key(fx + 1, fz)) ||
    nodeSet.has(key(fx - 1, fz)) ||
    nodeSet.has(key(fx, fz + 1)) ||
    nodeSet.has(key(fx, fz - 1)) ||
    nodeSet.has(key(fx, fz))
  );
}

function buildTours(nodeSet, laneCount) {
  const nodes = [...nodeSet].sort();
  if (nodes.length === 0) return [];
  const start = nodeSet.has('0,0') ? '0,0' : nodes[0];

  // adjacency
  const adj = new Map();
  for (const n of nodes) adj.set(n, []);
  for (const n of nodes) {
    const [x, z] = n.split(',').map(Number);
    const neigh = [
      key(x + 1, z),
      key(x - 1, z),
      key(x, z + 1),
      key(x, z - 1),
    ];
    for (const nk of neigh) {
      if (nodeSet.has(nk)) adj.get(n).push(nk);
    }
  }

  const tours = [];
  for (let laneIndex = 0; laneIndex < laneCount; laneIndex++) {
    const visited = new Set();
    const seq = [];
    function neighbors(u) {
      const base = [...adj.get(u)].sort();
      if (base.length === 0) return base;
      const r = laneIndex % base.length;
      return base.slice(r).concat(base.slice(0, r));
    }
    function dfs(u, parent) {
      visited.add(u);
      seq.push(u);
      for (const v of neighbors(u)) {
        if (!visited.has(v)) dfs(v, u);
      }
      if (parent !== null) seq.push(parent);
    }
    dfs(start, null);
    if (seq.length === 0) seq.push(start);
    if (seq[seq.length - 1] !== start) seq.push(start);

    // convert to typed arrays
    const n = seq.length;
    const xs = new Float32Array(n);
    const zs = new Float32Array(n);
    const cum = new Float32Array(n);
    cum[0] = 0;
    for (let i = 0; i < n; i++) {
      const [x, z] = seq[i].split(',').map(Number);
      xs[i] = x;
      zs[i] = z;
      if (i > 0) {
        const dx = xs[i] - xs[i - 1];
        const dz = zs[i] - zs[i - 1];
        cum[i] = cum[i - 1] + Math.hypot(dx, dz);
      }
    }
    tours.push({ keys: seq, xs, zs, cum });
  }
  return tours;
}

function preferenceMask(seedInt, i, cohortIndex) {
  // Independent of cohort draw (uses different salts).
  const r1 = splitmix32(seedInt ^ ((i + 1) * 0x27d4eb2d)) / 0x100000000;
  const r2 = splitmix32(seedInt ^ ((i + 1) * 0x165667b1)) / 0x100000000;
  let mask = 0;
  if (cohortIndex === 0) { // families: small fraction may snack
    if (r1 < 0.20) mask |= PREF_SNACK;
  } else if (cohortIndex === 1) { // thrill seekers: may use thrill
    if (r1 < 0.35) mask |= PREF_THRILL;
  } else if (cohortIndex === 2) { // relaxed: small fraction may snack
    if (r1 < 0.15) mask |= PREF_SNACK;
  } else if (cohortIndex === 3) { // students: may use either
    if (r1 < 0.15) mask |= PREF_SNACK;
    if (r2 < 0.20) mask |= PREF_THRILL;
  }
  return mask;
}

function amenitySlots(facilities, nodeSet) {
  const facilityNodeSlotByType = { snack: new Map(), thrill: new Map() };
  const facilityNodeSlot = new Map(); // compat: any type, first wins
  const connectedFacilities = [];
  for (const f of parseFacilities(facilities)) {
    if (f.type !== 'snack' && f.type !== 'thrill') continue;
    if (!isAdjacentToNode(f.x, f.z, nodeSet)) continue;
    const slot = connectedFacilities.length;
    connectedFacilities.push(f);
    // map adjacent path nodes to this slot (per type, deterministic tie-break: first wins)
    const neighbors = [
      key(f.x, f.z),
      key(f.x + 1, f.z),
      key(f.x - 1, f.z),
      key(f.x, f.z + 1),
      key(f.x, f.z - 1),
    ];
    const byType = facilityNodeSlotByType[f.type];
    for (const nk of neighbors) {
      if (!nodeSet.has(nk)) continue;
      if (!byType.has(nk)) byType.set(nk, slot);
      if (!facilityNodeSlot.has(nk)) facilityNodeSlot.set(nk, slot);
    }
  }
  const queueDepth = new Uint32Array(connectedFacilities.length);
  return {
    connectedFacilities, connectedFacilityCount: connectedFacilities.length,
    facilityNodeSlot, facilityNodeSlotByType, queueDepth, queueDepths: queueDepth,
  };
}

export function updateCrowdAmenities(crowd, { connectedPaths, facilities }) {
  const amenities = amenitySlots(facilities, parseConnectedPaths(connectedPaths));
  const slotKey = (f) => `${f.type}:${key(f.x, f.z)}`;
  const slots = new Map(amenities.connectedFacilities.map((f, index) => [slotKey(f), index]));
  for (let i = 0; i < crowd.count; i++) {
    if (crowd.state[i] === 0) continue;
    const old = crowd.connectedFacilities[crowd.dwellSlot[i]];
    const slot = old ? slots.get(slotKey(old)) : undefined;
    if (slot === undefined) {
      crowd.state[i] = 0;
      crowd.dwellRemaining[i] = 0;
      crowd.dwellSlot[i] = -1;
    } else {
      crowd.dwellSlot[i] = slot;
      amenities.queueDepth[slot]++;
    }
  }
  Object.assign(crowd, amenities);
  crowd.counts.queueDepth = crowd.queueDepth;
}

export function createCrowd({ count, connectedPaths, facilities, seed = 1, cohortCounts: dayCohorts } = {}) {
  const n = clamp(toInt(count, 0), 0, 1000000);
  const nodeSet = parseConnectedPaths(connectedPaths);

  const laneCount = nodeSet.size > 0 ? Math.min(64, nodeSet.size) : 0;
  const lanes = buildTours(nodeSet, laneCount);

  const amenities = amenitySlots(facilities, nodeSet);

  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const s = new Float32Array(n);
  const speed = new Float32Array(n);
  const phase = new Float32Array(n);
  const seg = new Uint32Array(n);
  const lane = new Uint8Array(n); // supports up to 255 lanes; 64 max
  const state = new Uint8Array(n);
  const cohort = new Uint8Array(n);
  const dwellRemaining = new Float32Array(n);
  const dwellCooldown = new Float32Array(n);
  const dwellSlot = new Int32Array(n);
  dwellSlot.fill(-1);
  const dwellPref = new Uint8Array(n);

  const cohortCounts = new Uint32Array(4);
  const cohortThresholds = [0.35, 0.65, 0.85, 1.0];

  const seedInt = toInt(seed, 1);

  const hasDayCohorts = Array.isArray(dayCohorts) && dayCohorts.length === cohortCounts.length
    && Array.from(dayCohorts).every((value) => Number.isInteger(value) && value >= 0)
    && dayCohorts.reduce((total, value) => total + value, 0) === n;
  if (hasDayCohorts) {
    // Shuffle the exact counts deterministically across lanes and positions.
    let offset = 0;
    dayCohorts.forEach((size, index) => {
      cohort.fill(index, offset, offset + size);
      offset += size;
    });
    let shuffleSeed = seedInt ^ 0x5bd1e995;
    for (let i = n - 1; i > 0; i -= 1) {
      shuffleSeed = splitmix32(shuffleSeed);
      const j = shuffleSeed % (i + 1);
      const previous = cohort[i];
      cohort[i] = cohort[j];
      cohort[j] = previous;
    }
  }

  for (let i = 0; i < n; i++) {
    const h2 = splitmix32(seedInt ^ ((i + 1) * 0x85ebca6b));
    const r2 = h2 / 0x100000000;

    // cohort
    if (!hasDayCohorts) {
      const r1 = splitmix32(seedInt ^ (i * 0x9e3779b9)) / 0x100000000;
      for (let index = 0; index < cohortThresholds.length; index += 1) {
        if (r1 < cohortThresholds[index]) {
          cohort[i] = index;
          break;
        }
      }
    }
    cohortCounts[cohort[i]]++;
    dwellPref[i] = preferenceMask(seedInt, i, cohort[i]);

    const li = laneCount > 0 ? i % laneCount : 0;
    lane[i] = li;

    const laneObj = laneCount > 0 ? lanes[li] : null;
    const laneLen = laneObj ? laneObj.cum[laneObj.cum.length - 1] : 0;
    const ph = laneCount > 0 ? frac(i * 0.6180339887498949) : 0;
    phase[i] = ph;
    speed[i] = 1.5 * (0.85 + 0.3 * r2);

    if (laneObj && laneLen > 0) {
      const si = ph * laneLen;
      s[i] = si;
      // initial seg
      let segIdx = 0;
      const cum = laneObj.cum;
      const m = cum.length;
      if (si >= cum[m - 1]) segIdx = m - 2;
      else {
        while (segIdx < m - 2 && si > cum[segIdx + 1]) segIdx++;
      }
      if (segIdx < 0) segIdx = 0;
      if (segIdx > m - 2 && m >= 2) segIdx = m - 2;
      seg[i] = segIdx >= 0 ? segIdx : 0;
      // position
      const i0 = seg[i];
      const i1 = i0 + 1 < m ? i0 + 1 : i0;
      const segLen = cum[i1] - cum[i0];
      let tseg = 0;
      if (segLen > 0) tseg = (si - cum[i0]) / segLen;
      if (tseg < 0) tseg = 0;
      if (tseg > 1) tseg = 1;
      x[i] = laneObj.xs[i0] + (laneObj.xs[i1] - laneObj.xs[i0]) * tseg;
      z[i] = laneObj.zs[i0] + (laneObj.zs[i1] - laneObj.zs[i0]) * tseg;
    } else {
      s[i] = 0;
      seg[i] = 0;
      x[i] = 0;
      z[i] = 0;
    }
    state[i] = 0;
  }

  const resultCache = {
    advanced: 0,
    moved: 0,
    arrivals: 0,
    departures: 0,
    count: n,
    rendered: n,
    agentsAdvanced: 0,
    renderedAgents: n,
  };

  const crowd = {
    count: n,
    capacity: n,
    x,
    z,
    s,
    speed,
    phase,
    seg,
    lane,
    state,
    cohort,
    cohorts: cohortCounts,
    lanes,
    laneCount,
    cohortCounts,
    ...amenities,
    dwellRemaining,
    dwellCooldown,
    dwellSlot,
    dwellPref,
    advancedTotal: 0,
    lastStepAdvanced: 0,
    lastMoved: 0,
    renderedAgents: n,
    stepMs: 0,
    counts: {
      total: n,
      cohorts: cohortCounts,
      lanes: laneCount,
      queueDepth: amenities.queueDepth,
      advanced: 0,
      moved: 0,
    },
    _resultCache: resultCache,
  };

  return crowd;
}

function pickDwellSlot(nodeKey, pref, facilityNodeSlotByType) {
  // Deterministic: check snack then thrill. Per-type slot map already has deterministic tie-break.
  if ((pref & PREF_SNACK) !== 0) {
    const slot = facilityNodeSlotByType.snack.get(nodeKey);
    if (slot !== undefined) return slot;
  }
  if ((pref & PREF_THRILL) !== 0) {
    const slot = facilityNodeSlotByType.thrill.get(nodeKey);
    if (slot !== undefined) return slot;
  }
  return -1;
}

export function stepCrowd(crowd, dt) {
  if (!crowd || typeof crowd !== 'object') return { advanced: 0, moved: 0, arrivals: 0, departures: 0, count: 0, rendered: 0 };
  const n = crowd.count | 0;
  const lanes = crowd.lanes || [];
  const L = lanes.length;
  const t = toFiniteNumber(dt, 0);
  const dtc = clamp(t, 0, 0.1);

  const cache = crowd._resultCache || (crowd._resultCache = {
    advanced: 0, moved: 0, arrivals: 0, departures: 0, count: n, rendered: n, agentsAdvanced: 0, renderedAgents: n,
  });

  // With no time elapsed, keep guest positions and dwell timers.
  if (dtc === 0) {
    cache.advanced = 0;
    cache.agentsAdvanced = 0;
    cache.moved = 0;
    cache.arrivals = 0;
    cache.departures = 0;
    cache.count = n;
    cache.rendered = crowd.count;
    cache.renderedAgents = crowd.count;
    crowd.lastStepAdvanced = 0;
    crowd.lastMoved = 0;
    crowd.counts.advanced = 0;
    crowd.counts.moved = 0;
    return cache;
  }

  // reset per-step queue counts (actual dwellers counted below)
  if (crowd.queueDepth && typeof crowd.queueDepth.fill === 'function') crowd.queueDepth.fill(0);

  const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();

  let advanced = 0;
  let moved = 0;
  const byType = crowd.facilityNodeSlotByType;

  if (n > 0 && L > 0) {
    for (let i = 0; i < n; i++) {
      const li = crowd.lane[i];
      if (li >= L) continue;
      const laneObj = lanes[li];
      if (!laneObj) continue;
      const cum = laneObj.cum;
      const m = cum.length;
      if (m < 2) continue;
      const total = cum[m - 1];
      if (!(total > 0)) continue;

      // Dwelling guest: pause in place.
      if (crowd.state[i] !== 0) {
        const rem = crowd.dwellRemaining[i] - dtc;
        if (rem > 0) {
          crowd.dwellRemaining[i] = rem;
          const slot = crowd.dwellSlot[i];
          if (slot >= 0 && crowd.queueDepth) crowd.queueDepth[slot]++;
          advanced++;
          continue;
        }
        crowd.state[i] = 0;
        crowd.dwellRemaining[i] = 0;
        crowd.dwellSlot[i] = -1;
        crowd.dwellCooldown[i] = DWELL_COOLDOWN;
        advanced++;
        continue;
      }

      if (crowd.dwellCooldown[i] > 0) {
        const cd = crowd.dwellCooldown[i] - dtc;
        crowd.dwellCooldown[i] = cd > 0 ? cd : 0;
      }

      const prevSeg = crowd.seg[i];
      const newSraw = crowd.s[i] + crowd.speed[i] * dtc;
      const wrapped = newSraw >= total || newSraw < 0;
      let s = newSraw % total;
      if (s < 0) s += total;

      let segIdx = prevSeg | 0;
      if (segIdx < 0) segIdx = 0;
      if (segIdx > m - 2) segIdx = m - 2;
      if (s < cum[segIdx]) segIdx = 0;
      while (segIdx < m - 2 && s > cum[segIdx + 1] + 1e-9) segIdx++;

      // Dwell trigger on segment change / wrap (arrival at node).
      if ((segIdx !== prevSeg || wrapped) && byType && crowd.dwellPref[i] !== 0 && crowd.dwellCooldown[i] === 0) {
        const nodeKey = laneObj.keys[segIdx];
        const slot = pickDwellSlot(nodeKey, crowd.dwellPref[i], byType);
        if (slot >= 0) {
          crowd.state[i] = 1;
          crowd.dwellRemaining[i] = DWELL_SECONDS;
          crowd.dwellSlot[i] = slot;
          crowd.dwellCooldown[i] = 0;
          crowd.s[i] = cum[segIdx];
          crowd.seg[i] = segIdx;
          const nx = laneObj.xs[segIdx];
          const nz = laneObj.zs[segIdx];
          if (nx !== crowd.x[i] || nz !== crowd.z[i]) moved++;
          crowd.x[i] = nx;
          crowd.z[i] = nz;
          if (crowd.queueDepth) crowd.queueDepth[slot]++;
          advanced++;
          continue;
        }
      }

      crowd.s[i] = s;
      crowd.seg[i] = segIdx;

      const i0 = segIdx;
      const i1 = i0 + 1 < m ? i0 + 1 : i0;
      const segLen = cum[i1] - cum[i0];
      let tseg = 0;
      if (segLen > 0) tseg = (s - cum[i0]) / segLen;
      if (tseg < 0) tseg = 0;
      if (tseg > 1) tseg = 1;
      const nx = laneObj.xs[i0] + (laneObj.xs[i1] - laneObj.xs[i0]) * tseg;
      const nz = laneObj.zs[i0] + (laneObj.zs[i1] - laneObj.zs[i0]) * tseg;
      if (nx !== crowd.x[i] || nz !== crowd.z[i]) moved++;
      crowd.x[i] = nx;
      crowd.z[i] = nz;
      advanced++;
    }
  }

  crowd.lastStepAdvanced = advanced;
  crowd.advancedTotal += advanced;
  crowd.lastMoved = moved;
  crowd.renderedAgents = crowd.count;
  crowd.counts.advanced = advanced;
  crowd.counts.moved = moved;

  const elapsed = now2(now);
  const prevMs = crowd.stepMs;
  crowd.stepMs = prevMs > 0 ? prevMs * 0.9 + elapsed * 0.1 : elapsed;

  cache.advanced = advanced;
  cache.agentsAdvanced = advanced;
  cache.moved = moved;
  cache.arrivals = 0;
  cache.departures = 0;
  cache.count = n;
  cache.rendered = crowd.count;
  cache.renderedAgents = crowd.count;
  return cache;
}

function now2(start) {
  const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();
  return Math.max(0, now - start);
}
