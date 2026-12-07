import { PARTS } from './track.js';

export const FACILITIES = {
  path: {
    label: 'Path',
    cost: 10,
    description: 'A paved walkway that connects park areas for guests.',
  },
  snack: {
    label: 'Snack Stand',
    cost: 250,
    description: 'Sells food and drinks to visiting guests.',
  },
  thrill: {
    label: 'Thrill Ride',
    cost: 400,
    description: 'A small flat ride that boosts park excitement.',
  },
};

const START_CASH = 2500;
const MONEY_EPSILON = 0.000001;
export const DEMOLITION_SALVAGE = 0.5; // fraction of build cost recovered when a facility is demolished
const ENTRANCE_X = 0;
const ENTRANCE_Z = 0;
const MAX_PRICE = 100;
const MAX_WEAR = 100;
const MAX_REPUTATION = 100;
const MAX_FACILITIES = 200;
const MAX_DAILY_GUESTS = 450;
export const PARK_GRID_LIMIT = 40;
const ENERGY_RATE = 0.35; // cash per kWh
const INCLUDED_PEAK_GRID_KW = 60;
const CAPACITY_FEE_PER_EXCESS_KW = 0.1;
const BASE_MAINTENANCE = 25;
const WEAR_MAINTENANCE = 2.2;
const MAX_MESSAGE = 160;
const MAX_COHORT_VISITS = 1000;
const UNSAFE_TEST = 'The tested ride is too extreme to open.';
const RIDE_FORCE_LIMITS = [
  { summaryKey: 'maxG', axis: 'verticalG', limit: 6, direction: 1 },
  { summaryKey: 'minG', axis: 'verticalG', limit: -2, direction: -1 },
  { summaryKey: 'maxLateralG', axis: 'lateralG', limit: 4, direction: 1 },
];

const GUEST_COHORTS = [
  { name: 'families', weight: 0.35, thrill: 0.45, comfort: 0.8, value: 0.85, scenery: 0.6 },
  { name: 'thrillSeekers', weight: 0.3, thrill: 1.0, comfort: 0.35, value: 0.55, scenery: 0.35 },
  { name: 'relaxed', weight: 0.2, thrill: 0.25, comfort: 1.0, value: 0.75, scenery: 0.9 },
  { name: 'students', weight: 0.15, thrill: 0.7, comfort: 0.5, value: 1.0, scenery: 0.4 },
];

export const SCENARIOS = [
  {
    id: 'opening-day',
    name: 'Opening Day',
    description: 'Open the coaster and welcome 40 guests.',
    goal: { guests: 40, open: true },
  },
  {
    id: 'crowd-pleaser',
    name: 'Crowd Pleaser',
    description: 'Reach 120 guests and keep reputation at 60 or above.',
    goal: { guests: 120, reputation: 60 },
  },
  {
    id: 'park-tycoon',
    name: 'Park Tycoon',
    description: 'Hold 200 guests with 1500 cash in the bank.',
    goal: { guests: 200, cash: 1500 },
  },
  {
    id: 'airtime-goal',
    name: 'Airtime Goal',
    description:
      'A complete ride with at least 3 airtime moments, at least 2.5 s airtime and at most 0.08 kWh grid energy within the safe G limits.',
    goal: {
      status: 'complete',
      airtimeCount: 3,
      airtime: 2.5,
      gridEnergyKWh: 0.08,
      minG: -2,
      maxG: 6,
      maxLateralG: 4,
    },
  },
];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toFinite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toInt(value, fallback = 0) {
  const n = toFinite(value, fallback);
  return Math.trunc(n);
}

function roundMoney(value) {
  return Math.round((toFinite(value, 0) + Number.EPSILON) * 100) / 100;
}

function cleanMessage(message, fallback = '') {
  if (typeof message !== 'string') return fallback;
  const trimmed = message.replace(/\s+/g, ' ').trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, MAX_MESSAGE);
}

function cloneFacilities(facilities) {
  if (!Array.isArray(facilities)) return [];
  return facilities
    .filter((f) => f && typeof f === 'object')
    .map((f) => ({
      type: typeof f.type === 'string' ? f.type : '',
      x: toInt(f.x, 0),
      z: toInt(f.z, 0),
    }))
    .filter((f) => Object.hasOwn(FACILITIES, f.type));
}

function cloneLedger(ledger) {
  const src = ledger && typeof ledger === 'object' ? ledger : {};
  return {
    revenue: roundMoney(Math.max(0, toFinite(src.revenue, 0))),
    energy: roundMoney(Math.max(0, toFinite(src.energy, 0))),
    maintenance: roundMoney(Math.max(0, toFinite(src.maintenance, 0))),
    other: roundMoney(toFinite(src.other, 0)),
    profit: roundMoney(toFinite(src.profit, 0)),
  };
}

function normalizeCohortMemory(src) {
  const memory = {};
  for (const cohort of GUEST_COHORTS) {
    const source = src?.[cohort.name];
    memory[cohort.name] = {
      visits: clamp(toInt(source?.visits, 0), 0, MAX_COHORT_VISITS),
      nausea: clamp(toFinite(source?.nausea, 0), 0, 10),
      comfort: clamp(toFinite(source?.comfort, 0), 0, 10),
    };
  }
  return memory;
}


function normalizeCohortCounts(src, guests) {
  if (!Array.isArray(src) || src.length !== GUEST_COHORTS.length) return null;
  const counts = [];
  let total = 0;
  for (const value of src) {
    if (typeof value !== 'number' || !Number.isInteger(value)) return null;
    if (value < 0 || value > MAX_DAILY_GUESTS) return null;
    counts.push(value);
    total += value;
  }
  if (total !== guests) return null;
  return counts;
}

function defaultScenarioState() {
  return {
    id: SCENARIOS[0].id,
    name: SCENARIOS[0].name,
    description: SCENARIOS[0].description,
    completed: [],
    status: 'Open the coaster and welcome 40 guests.',
  };
}

function cloneScenario(scenario) {
  const src = scenario && typeof scenario === 'object' ? scenario : {};
  const id = typeof src.id === 'string' ? src.id : SCENARIOS[0].id;
  const match = SCENARIOS.find((s) => s.id === id) || SCENARIOS[0];
  const completed = Array.isArray(src.completed)
    ? src.completed.filter((item) => typeof item === 'string')
    : [];
  return {
    id: match.id,
    name: typeof src.name === 'string' && src.name ? src.name : match.name,
    description:
      typeof src.description === 'string' && src.description ? src.description : match.description,
    completed: [...new Set(completed)],
    status: cleanMessage(src.status, match.description),
  };
}

export function normalizePark(park) {
  const src = park && typeof park === 'object' ? park : {};
  const ledger = cloneLedger(src.ledger);
  ledger.profit = roundMoney(ledger.revenue - ledger.energy - ledger.maintenance - ledger.other);
  const facilities = cloneFacilities(src.facilities).slice(0, MAX_FACILITIES);
  const guests = clamp(toInt(src.guests, 0), 0, MAX_DAILY_GUESTS);
  const message = cleanMessage(src.message);
  // Before receipts had their own field, the latest invoice was the park message.
  const legacyReceipt = /^Day \d+: \d+ guests, revenue /.test(message) ? message : '';
  return {
    cash: roundMoney(clamp(toFinite(src.cash, START_CASH), -1000000, 1000000000)),
    day: clamp(toInt(src.day, 1), 1, 1000000),
    guests,
    price: roundMoney(clamp(toFinite(src.price, 10), 0, MAX_PRICE)),
    reputation: roundMoney(clamp(toFinite(src.reputation, 50), 0, MAX_REPUTATION)),
    wear: roundMoney(clamp(toFinite(src.wear, 10), 0, MAX_WEAR)),
    facilities,
    ledger,
    open: Boolean(src.open),
    message,
    lastDayMessage: cleanMessage(src.lastDayMessage, legacyReceipt),
    scenario: cloneScenario(src.scenario),
    cohortMemory: normalizeCohortMemory(src.cohortMemory),
    cohortCounts: normalizeCohortCounts(src.cohortCounts, guests),
  };
}

function withMessage(park, message) {
  return { ...park, message: cleanMessage(message, '') };
}

function facilityAt(facilities, x, z) {
  return facilities.find((f) => f.x === x && f.z === z) || null;
}

function key(x, z) {
  return `${x},${z}`;
}

function isInsideGrid(x, z) {
  return Math.abs(x) <= PARK_GRID_LIMIT && Math.abs(z) <= PARK_GRID_LIMIT;
}

export function connectedPathSet(facilities) {
  const paths = new Set();
  for (const f of facilities) {
    if (f.type === 'path') paths.add(key(f.x, f.z));
  }
  const connected = new Set();
  const queue = [];
  const start = key(0, 0);
  if (paths.has(start)) {
    connected.add(start);
    queue.push([0, 0]);
  }
  while (queue.length > 0) {
    const [x, z] = queue.shift();
    const neighbors = [
      [x + 1, z],
      [x - 1, z],
      [x, z + 1],
      [x, z - 1],
    ];
    for (const [nx, nz] of neighbors) {
      const k = key(nx, nz);
      if (!paths.has(k) || connected.has(k)) continue;
      connected.add(k);
      queue.push([nx, nz]);
    }
  }
  return connected;
}

export function isFacilityConnected(facility, connectedPaths) {
  if (facility.type === 'path') return connectedPaths.has(key(facility.x, facility.z));
  const neighbors = [
    [facility.x + 1, facility.z],
    [facility.x - 1, facility.z],
    [facility.x, facility.z + 1],
    [facility.x, facility.z - 1],
  ];
  return neighbors.some(([x, z]) => connectedPaths.has(key(x, z)));
}

function countConnectedFacilities(facilities) {
  const connectedPaths = connectedPathSet(facilities);
  let paths = 0;
  let snacks = 0;
  let thrills = 0;
  for (const f of facilities) {
    if (!isFacilityConnected(f, connectedPaths)) continue;
    if (f.type === 'path') paths += 1;
    if (f.type === 'snack') snacks += 1;
    if (f.type === 'thrill') thrills += 1;
  }
  return { paths, snacks, thrills, connectedPaths };
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function airtimeCountOf(summary) {
  if (typeof summary.airtimeCount === 'number' && Number.isFinite(summary.airtimeCount)) return summary.airtimeCount;
  if (Array.isArray(summary.airtimeMoments)) return summary.airtimeMoments.length;
  return 0;
}

function validSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const status = typeof summary.status === 'string' ? summary.status : '';
  const duration = toFinite(summary.duration, NaN);
  const maxSpeed = toFinite(summary.maxSpeed, NaN);
  const energyKWh = toFinite(summary.energyKWh, NaN);
  if (!Number.isFinite(duration) || !Number.isFinite(maxSpeed) || !Number.isFinite(energyKWh)) {
    return null;
  }
  if (duration <= 0 || maxSpeed < 0 || energyKWh < 0) return null;
  return {
    status,
    duration,
    maxSpeed,
    minG: toFinite(summary.minG, 1),
    maxG: toFinite(summary.maxG, 1),
    maxLateralG: Math.abs(toFinite(summary.maxLateralG, 0)),
    airtime: Math.max(0, toFinite(summary.airtime, 0)),
    airtimeCount: airtimeCountOf(summary),
    energyKWh,
    gridEnergyKWh: Math.max(0, finiteOr(summary.gridEnergyKWh, energyKWh)),
    peakGridKW: Math.max(0, toFinite(summary.peakGridKW, 0)),
    excitement: clamp(toFinite(summary.excitement, 0), 0, 10),
    intensity: clamp(toFinite(summary.intensity, 0), 0, 10),
    nausea: clamp(toFinite(summary.nausea, 0), 0, 10),
  };
}

function summaryFromRide(ride) {
  if (!ride || typeof ride !== 'object') return null;
  const summary = ride.summary && typeof ride.summary === 'object' ? ride.summary : null;
  if (!summary) return null;
  const normalized = validSummary(summary);
  if (!normalized) return null;
  const status = typeof ride.status === 'string' ? ride.status : normalized.status;
  return { ...normalized, status };
}

function rideQuality(summary) {
  const s = validSummary(summary);
  if (!s) {
    return {
      excitement: 0,
      intensity: 0,
      nausea: 0,
      comfort: 0,
      thrill: 0,
      family: 0,
      valid: false,
    };
  }
  const excitement = clamp(s.excitement, 0, 10);
  const intensity = clamp(s.intensity, 0, 10);
  const nausea = clamp(s.nausea, 0, 10);
  const comfort = clamp(10 - intensity * 0.55 - nausea * 0.75 + Math.max(0, s.minG + 0.2) * 1.2, 0, 10);
  const thrill = clamp(excitement * 0.55 + intensity * 0.35 + Math.min(2, s.airtime) * 1.2, 0, 10);
  const family = clamp(excitement * 0.45 + comfort * 0.55 - Math.max(0, intensity - 5) * 0.6, 0, 10);
  return { excitement, intensity, nausea, comfort, thrill, family, valid: true };
}

function measuredForceIssue(summary, samples, rule, fallback) {
  const { axis, direction, limit, summaryKey } = rule;
  const lateral = axis === 'lateralG';
  let extreme = null;
  let extremeValue = limit;
  for (const sample of samples) {
    const signed = sample?.[axis];
    if (!Number.isFinite(signed)) continue;
    const value = lateral ? Math.abs(signed) : signed;
    if (direction * (value - extremeValue) > 0) {
      extreme = sample;
      extremeValue = value;
    }
  }
  if (!extreme || Math.abs(extremeValue - summary[summaryKey]) > 1e-9) return fallback;

  const label = PARTS[extreme.part]?.label;
  if (!label || !Number.isFinite(extreme.s) || !Number.isInteger(extreme.partIndex) || extreme.partIndex < 0) return fallback;
  const signed = extreme[axis];
  const rounded = signed.toFixed(3);
  const display = `${signed > 0 ? '+' : ''}${Math.abs(Number(rounded)) === Math.abs(limit) ? signed : rounded}`;
  const limitText = lateral ? `±${limit}` : limit > 0 ? `+${limit}` : String(limit);
  const detail = `${UNSAFE_TEST} ${lateral ? 'Lateral' : 'Vertical'} G ${display} at ${extreme.s.toFixed(1)} m (step ${extreme.partIndex + 1}, ${label}). Limit ${limitText} G.`;
  return `Park closed. ${detail}`.length <= MAX_MESSAGE ? detail : fallback;
}

function checkedRideSafetyIssue(summary, samples, fallback = UNSAFE_TEST) {
  if (!summary || summary.status !== 'complete') return fallback;
  const rule = RIDE_FORCE_LIMITS.find(({ summaryKey, direction, limit }) => direction * (summary[summaryKey] - limit) > 0);
  if (rule && Array.isArray(samples)) return measuredForceIssue(summary, samples, rule, fallback);
  return rule || summary.intensity > 9.4 || summary.nausea > 9.2 ? fallback : null;
}

export function rideIsSafe(summary) {
  return checkedRideSafetyIssue(validSummary(summary)) === null;
}

export function rideSafetyExplanation(summary, samples) {
  return checkedRideSafetyIssue(validSummary(summary), samples);
}

function pricePenalty(price, valuePreference) {
  const fair = 8 + valuePreference * 10;
  if (price <= fair) {
    return 1 + ((fair - price) / Math.max(1, fair)) * 0.15;
  }
  return clamp(Math.pow(fair / price, 2.4), 0.08, 1);
}

function cohortAppeal(quality, park, cohort, amenities) {
  const priceFactor = pricePenalty(park.price, cohort.value);
  const nauseaTolerance = 1.15 - cohort.comfort * 0.45;
  const nauseaPenalty = Math.max(0, quality.nausea - 4 * nauseaTolerance) * (0.18 + cohort.comfort * 0.22);
  const intensityTarget = 2.5 + cohort.thrill * 5.5;
  const intensityFit = 1 - Math.min(1, Math.abs(quality.intensity - intensityTarget) / 8);
  const thrillFit = quality.thrill / 10;
  const familyFit = quality.family / 10;
  const comfortFit = quality.comfort / 10;
  const scenery = clamp(amenities.snacks * 0.08 + amenities.thrills * 0.12 + amenities.paths * 0.01, 0, 1);
  const wearPenalty = 1 - (park.wear / MAX_WEAR) * (0.18 + cohort.comfort * 0.25);
  const reputationFactor = 0.55 + (park.reputation / MAX_REPUTATION) * 0.7;

  let taste = 0;
  taste += cohort.thrill * thrillFit * 1.2;
  taste += cohort.comfort * (familyFit * 0.75 + comfortFit * 0.55);
  taste += (1 - Math.abs(cohort.thrill - cohort.comfort) * 0.2) * intensityFit * 0.35;
  taste += cohort.scenery * scenery;
  taste += quality.excitement / 18;
  taste -= nauseaPenalty;
  taste = clamp(taste, 0, 2.2);

  return clamp(taste * priceFactor * wearPenalty * reputationFactor, 0, 2.5);
}

export function guestReaction(summary, guest = {}) {
  const quality = rideQuality(summary);
  const park = normalizePark({
    price: toFinite(guest.price, 10),
    reputation: 50,
    wear: 10,
  });
  const cohortName = typeof guest.cohort === 'string' ? guest.cohort : 'families';
  const cohort = GUEST_COHORTS.find((c) => c.name === cohortName) || GUEST_COHORTS[0];
  const amenities = {
    snacks: clamp(toInt(guest.snacks, 0), 0, 50),
    thrills: clamp(toInt(guest.thrills, 0), 0, 50),
    paths: clamp(toInt(guest.paths, 0), 0, 500),
  };

  if (!quality.valid) {
    return {
      cohort: cohort.name,
      satisfied: false,
      score: 0,
      visit: 0,
      reason: 'The ride was not ready for guests.',
    };
  }

  const score = cohortAppeal(quality, park, cohort, amenities);
  const threshold = 0.42 + cohort.comfort * 0.08;
  const satisfied = score >= threshold;
  let reason = 'A pleasant ride.';
  if (!satisfied && park.price > 12 + cohort.value * 10) reason = 'Too expensive for the experience.';
  else if (!satisfied && quality.nausea > 6.5 && cohort.comfort > 0.55) reason = 'Too rough for this guest.';
  else if (!satisfied && quality.excitement < 3) reason = 'Not exciting enough.';
  else if (satisfied && quality.thrill > 6.5 && cohort.thrill > 0.7) reason = 'Loved the thrills.';
  else if (satisfied && quality.family > 6) reason = 'Fun and comfortable.';
  else if (satisfied) reason = 'Good value for the visit.';

  const visit = roundMoney(clamp(score / 2.5, 0, 1));
  return {
    cohort: cohort.name,
    satisfied,
    score: roundMoney(score),
    visit,
    reason,
  };
}

function expectedDemand(park, summary, amenities) {
  const quality = rideQuality(summary);
  if (!quality.valid) return { demand: 0, satisfaction: 0, quality, cohortWeights: [] };

  let weighted = 0;
  let satisfaction = 0;
  const cohortWeights = [];
  for (const cohort of GUEST_COHORTS) {
    const appeal = cohortAppeal(quality, park, cohort, amenities);
    const contribution = appeal * cohort.weight * cohortReturnFactor(park.cohortMemory[cohort.name]);
    cohortWeights.push(contribution);
    weighted += contribution;
    const threshold = 0.42 + cohort.comfort * 0.08;
    satisfaction += (appeal >= threshold ? 1 : appeal / threshold) * cohort.weight;
  }

  const connectivity = amenities.paths > 0 ? 1 : 0.15;
  const facilityDraw = 1 + Math.min(0.45, amenities.snacks * 0.05) + Math.min(0.35, amenities.thrills * 0.04);
  const openBonus = park.open ? 1 : 0;
  const base = 18 + park.reputation * 0.55;
  const demand = Math.floor(base * weighted * connectivity * facilityDraw * openBonus);
  return {
    demand: clamp(demand, 0, 400),
    satisfaction: clamp(satisfaction, 0, 1),
    quality,
    cohortWeights,
  };
}

function cohortReturnFactor(memoryEntry) {
  if (!memoryEntry || !(memoryEntry.visits > 0)) return 1;
  const nausea = clamp(toFinite(memoryEntry.nausea, 0), 0, 10);
  const comfort = clamp(toFinite(memoryEntry.comfort, 0), 0, 10);
  // Cohorts with comfortable prior visits lean toward returning; rough
  // prior visits lean away from returning again.
  const factor = 1 + (comfort - 5) * 0.1 - (nausea - 4) * 0.12;
  return clamp(factor, 0.2, 1.8);
}

function allocateGuestCounts(total, weights) {
  const counts = new Array(weights.length).fill(0);
  if (total <= 0 || weights.length === 0) return counts;
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  const exact = weights.map((weight) => sum > 0 ? total * weight / sum : total / weights.length);
  for (let i = 0; i < counts.length; i += 1) counts[i] = Math.floor(exact[i]);
  const remaining = total - counts.reduce((acc, count) => acc + count, 0);
  const order = weights.map((_, i) => i).sort((a, b) => (exact[b] - counts[b]) - (exact[a] - counts[a]));
  for (let i = 0; i < remaining; i += 1) counts[order[i]] += 1;
  return counts;
}

function updateCohortMemory(memory, counts, quality) {
  const next = {};
  for (let i = 0; i < GUEST_COHORTS.length; i += 1) {
    const cohort = GUEST_COHORTS[i];
    const prior = memory[cohort.name];
    const count = counts[i];
    const retained = Math.min(prior.visits, MAX_COHORT_VISITS - count);
    const visits = retained + count;
    next[cohort.name] = count === 0 ? prior : {
      visits,
      nausea: (prior.nausea * retained + quality.nausea * count) / visits,
      comfort: (prior.comfort * retained + quality.comfort * count) / visits,
    };
  }
  return next;
}

// Ancillary spend keeps the existing connected-amenity rate caps, then splits
// each visitor's spend by the cohort that actually came: comfort lifts food
// spend, thrill lifts ride-token spend, and both shares stay bounded.
function amenityBaseRates(amenities) {
  return {
    snack: amenities.snacks > 0 ? Math.min(2.2, 0.9 + amenities.snacks * 0.25) : 0,
    thrill: amenities.thrills > 0 ? Math.min(1.8, 0.4 + amenities.thrills * 0.2) : 0,
  };
}

function cohortAmenityShares(cohort) {
  return {
    snack: clamp(0.85 + 0.45 * cohort.comfort - 0.25 * cohort.thrill, 0.6, 1.4),
    thrill: clamp(0.85 + 0.4 * cohort.thrill - 0.15 * cohort.comfort, 0.6, 1.4),
  };
}

function cohortAmenitySpend(cohortCounts, amenities) {
  const base = amenityBaseRates(amenities);
  if (base.snack === 0 && base.thrill === 0) return 0;
  let spend = 0;
  for (let i = 0; i < GUEST_COHORTS.length; i += 1) {
    const count = Math.max(0, toInt(cohortCounts?.[i], 0));
    if (count === 0) continue;
    const share = cohortAmenityShares(GUEST_COHORTS[i]);
    spend += count * (base.snack * share.snack + base.thrill * share.thrill);
  }
  return spend;
}

function applyLedger(park, delta) {
  const ledger = cloneLedger(park.ledger);
  ledger.revenue = roundMoney(Math.max(0, ledger.revenue + toFinite(delta.revenue, 0)));
  ledger.energy = roundMoney(Math.max(0, ledger.energy + toFinite(delta.energy, 0)));
  ledger.maintenance = roundMoney(Math.max(0, ledger.maintenance + toFinite(delta.maintenance, 0)));
  ledger.other = roundMoney(ledger.other + toFinite(delta.other, 0));
  ledger.profit = roundMoney(ledger.revenue - ledger.energy - ledger.maintenance - ledger.other);
  return ledger;
}

/**
 * Book one signed track-construction delta (positive charged, negative
 * refunded) into both cash and the signed Finance Other total. Every paid
 * track edit, undo/redo and shared-design adoption goes through this one
 * pure transition so cash and the ledger can never drift apart.
 * Returns null when a charge is not affordable.
 */
export function settleTrackDelta(parkInput, delta) {
  const park = normalizePark(parkInput);
  const amount = roundMoney(toFinite(delta, 0));
  if (amount > 0 && park.cash + MONEY_EPSILON < amount) return null;
  return {
    ...park,
    cash: roundMoney(park.cash - amount),
    ledger: applyLedger(park, { other: amount }),
  };
}

function describeScenarioStatus(park) {
  const completed = new Set(park.scenario.completed);
  const next = SCENARIOS.find((s) => !completed.has(s.id));
  if (!next) return 'All scenarios completed. Keep growing the park.';
  return next.description;
}

function scenarioRequiresRideGoal(goal) {
  return (
    typeof goal.status === 'string' ||
    typeof goal.airtimeCount === 'number' ||
    typeof goal.airtime === 'number' ||
    typeof goal.gridEnergyKWh === 'number' ||
    typeof goal.minG === 'number' ||
    typeof goal.maxG === 'number' ||
    typeof goal.maxLateralG === 'number'
  );
}

function meetsRideGoal(checked, goal) {
  if (checked.status !== goal.status) return false;
  if (typeof goal.airtimeCount === 'number' && checked.airtimeCount < goal.airtimeCount) return false;
  if (typeof goal.airtime === 'number' && checked.airtime < goal.airtime) return false;
  if (typeof goal.gridEnergyKWh === 'number' && checked.gridEnergyKWh > goal.gridEnergyKWh) return false;
  if (typeof goal.minG === 'number' && checked.minG < goal.minG) return false;
  if (typeof goal.maxG === 'number' && checked.maxG > goal.maxG) return false;
  if (typeof goal.maxLateralG === 'number' && checked.maxLateralG > goal.maxLateralG) return false;
  return true;
}

function isScenarioComplete(park, scenario, summary) {
  const goal = scenario.goal;
  if (goal.open && !park.open) return false;
  if (typeof goal.guests === 'number' && park.guests < goal.guests) return false;
  if (typeof goal.reputation === 'number' && park.reputation < goal.reputation) return false;
  if (typeof goal.cash === 'number' && park.cash < goal.cash) return false;
  if (scenarioRequiresRideGoal(goal)) {
    const checked = validSummary(summary);
    if (!checked) return false;
    return meetsRideGoal(checked, goal);
  }
  return true;
}

export function scenarioProgress(parkInput, summary) {
  const park = normalizePark(parkInput);
  const completed = new Set(park.scenario.completed);
  let changed = false;
  for (const scenario of SCENARIOS) {
    if (completed.has(scenario.id)) continue;
    if (isScenarioComplete(park, scenario, summary)) {
      completed.add(scenario.id);
      changed = true;
    }
  }

  const next = SCENARIOS.find((s) => !completed.has(s.id));
  const scenario = {
    id: next ? next.id : SCENARIOS[SCENARIOS.length - 1].id,
    name: next ? next.name : 'All Complete',
    description: next ? next.description : 'All scenarios completed.',
    completed: SCENARIOS.filter((s) => completed.has(s.id)).map((s) => s.id),
    status: next ? next.description : 'All scenarios completed. Keep growing the park.',
  };

  const quality = rideQuality(summary);
  if (summary && quality.valid && next) {
    scenario.status = `${next.description} Last ride: excitement ${quality.excitement.toFixed(1)}, nausea ${quality.nausea.toFixed(1)}.`;
  } else if (summary && quality.valid && !next) {
    scenario.status = `All scenarios completed. Last ride excitement ${quality.excitement.toFixed(1)}.`;
  }

  return {
    ...park,
    scenario,
    message: changed
      ? `Scenario complete: ${SCENARIOS.filter((s) => completed.has(s.id)).slice(-1)[0].name}.`
      : park.message,
  };
}

export function createPark() {
  const park = normalizePark({
    cash: START_CASH,
    day: 1,
    guests: 0,
    price: 10,
    reputation: 50,
    wear: 10,
    facilities: [
      { type: 'path', x: 0, z: 0 },
      { type: 'path', x: 1, z: 0 },
      { type: 'path', x: 2, z: 0 },
      { type: 'snack', x: 2, z: 1 },
    ],
    ledger: { revenue: 0, energy: 0, maintenance: 0, other: 0, profit: 0 },
    open: false,
    message: 'Build a safe coaster, then open the park.',
    scenario: defaultScenarioState(),
  });
  return scenarioProgress(park, null);
}

export function placeFacility(parkInput, type, x, z) {
  const park = normalizePark(parkInput);
  const facility = FACILITIES[type];
  const px = toInt(x, NaN);
  const pz = toInt(z, NaN);

  if (!facility) {
    return withMessage(park, 'Unknown facility type.');
  }
  if (!Number.isFinite(px) || !Number.isFinite(pz)) {
    return withMessage(park, 'Choose a valid map tile.');
  }
  if (!isInsideGrid(px, pz)) {
    return withMessage(park, 'That location is outside the park boundary.');
  }
  if (park.facilities.length >= MAX_FACILITIES) {
    return withMessage(park, 'The park is full.');
  }

  const existing = facilityAt(park.facilities, px, pz);
  if (existing) {
    if (existing.type === type) {
      return withMessage(park, `${facility.label} is already placed there.`);
    }
    return withMessage(park, 'That tile is occupied. Remove or choose another tile.');
  }

  if (type !== 'path') {
    const connectedPaths = connectedPathSet(park.facilities);
    const adjacent = [
      [px + 1, pz],
      [px - 1, pz],
      [px, pz + 1],
      [px, pz - 1],
    ].some(([nx, nz]) => connectedPaths.has(key(nx, nz)));
    if (!adjacent) {
      return withMessage(park, `${facility.label} must be placed next to a connected path.`);
    }
  }

  if (park.cash < facility.cost) {
    return withMessage(park, `Not enough cash for ${facility.label}. Need ${facility.cost} €.`);
  }

  const next = {
    ...park,
    cash: roundMoney(park.cash - facility.cost),
    facilities: [...park.facilities, { type, x: px, z: pz }],
    ledger: applyLedger(park, { other: facility.cost }),
  };
  return withMessage(next, `${facility.label} placed for ${facility.cost} €.`);
}

export function removeFacility(parkInput, x, z) {
  const park = normalizePark(parkInput);
  const px = toInt(x, NaN);
  const pz = toInt(z, NaN);
  if (!Number.isFinite(px) || !Number.isFinite(pz)) {
    return withMessage(park, 'Choose a valid map tile.');
  }
  const existing = facilityAt(park.facilities, px, pz);
  if (!existing) {
    return withMessage(park, 'No facility on that tile.');
  }
  if (existing.type === 'path' && px === ENTRANCE_X && pz === ENTRANCE_Z) {
    return withMessage(park, 'The entrance walkway cannot be demolished.');
  }
  const cost = FACILITIES[existing.type]?.cost || 0;
  const refund = roundMoney(cost * DEMOLITION_SALVAGE);
  const ledger = applyLedger(park, { other: -refund });
  const next = {
    ...park,
    cash: roundMoney(park.cash + refund),
    facilities: park.facilities.filter((f) => !(f.x === px && f.z === pz)),
    ledger,
  };
  const label = FACILITIES[existing.type]?.label || existing.type;
  return withMessage(next, `${label} demolished; ${refund} € salvaged.`);
}

export function setPrice(parkInput, price) {
  const park = normalizePark(parkInput);
  const nextPrice = toFinite(price, NaN);
  if (!Number.isFinite(nextPrice)) {
    return withMessage(park, 'Enter a valid ticket price.');
  }
  const clamped = roundMoney(clamp(nextPrice, 0, MAX_PRICE));
  return withMessage({ ...park, price: clamped }, `Ticket price set to ${clamped.toFixed(2)} €.`);
}

export function maintain(parkInput) {
  const park = normalizePark(parkInput);
  if (park.wear <= 0.01) {
    return withMessage(park, 'The ride is already in top condition.');
  }
  const cost = roundMoney(clamp(BASE_MAINTENANCE + park.wear * WEAR_MAINTENANCE, 20, 300));
  if (park.cash < cost) {
    return withMessage(park, `Not enough cash for maintenance. Need ${cost.toFixed(2)} €.`);
  }
  const next = {
    ...park,
    cash: roundMoney(park.cash - cost),
    wear: roundMoney(clamp(park.wear - 45, 0, MAX_WEAR)),
    reputation: roundMoney(clamp(park.reputation + 2, 0, MAX_REPUTATION)),
    ledger: applyLedger(park, { maintenance: cost }),
  };
  return withMessage(next, `Maintenance completed for ${cost.toFixed(2)} €.`);
}

export function operate(parkInput, summary, samples) {
  const park = normalizePark(parkInput);
  if (park.open) {
    return withMessage({ ...park, open: false }, 'Park closed for adjustments.');
  }
  const checked = validSummary(summary);
  if (!checked) {
    return withMessage(park, 'Run a successful test before opening the park.');
  }
  if (checked.status !== 'complete') {
    return withMessage(park, 'The coaster must complete a full circuit before opening.');
  }
  const issue = checkedRideSafetyIssue(checked, samples, 'Safety check failed: the ride is too extreme to open.');
  if (issue) return withMessage({ ...park, open: false }, issue);
  const next = scenarioProgress({ ...park, open: true }, checked);
  return withMessage(next, 'Park opened. Guests can now visit when you advance the day.');
}

/**
 * Capacity part of the daily energy bill: the peak above the included grid
 * allowance is charged per kW, once per operating day with at least one
 * dispatch. The fee does not scale with the number of dispatches, so a single
 * dispatch is enough to know what a tested ride would add to a day.
 */
export function estimateGridFee(peakGridKW, dispatches) {
  if (!(toFinite(dispatches, 0) > 0)) return 0;
  const excessKW = Math.max(0, toFinite(peakGridKW, 0) - INCLUDED_PEAK_GRID_KW);
  return roundMoney(excessKW * CAPACITY_FEE_PER_EXCESS_KW);
}

function simulateDay(park, summary) {
  const checked = validSummary(summary);
  const amenities = countConnectedFacilities(park.facilities);
  const hasConnectedEntrance = amenities.connectedPaths.has(key(0, 0));
  const quality = rideQuality(checked);
  const demandInfo = expectedDemand(park, checked, amenities);

  const blockedReason = !park.open
    ? 'Park is closed.'
    : !hasConnectedEntrance
      ? 'No connected path at the entrance.'
      : !checked
        ? 'No valid ride data.'
        : checked.status !== 'complete'
          ? 'Ride did not complete.'
          : !rideIsSafe(checked)
            ? 'Safety check failed: the ride is too extreme to operate.'
            : '';

  let guests = 0;
  let revenue = 0;
  let energy = 0;
  let energyKWh = 0;
  let capacityFee = 0;
  let satisfaction = 0;
  let incidents = 0;
  let cohortCounts = null;

  if (!blockedReason) {
    const wearFactor = clamp(1 - park.wear / 140, 0.2, 1);
    const comfortFactor = clamp(1 - Math.max(0, quality.nausea - 6) * 0.08, 0.35, 1);
    guests = Math.floor(demandInfo.demand * wearFactor * comfortFactor);
    guests = clamp(guests, 0, MAX_DAILY_GUESTS);

    const RIDE_CAPACITY = 24;
    const dispatches = guests > 0 ? Math.ceil(guests / RIDE_CAPACITY) : 0;
    const rideEnergyKWh = Math.max(0, toFinite(checked.energyKWh, 0));
    energyKWh = rideEnergyKWh * dispatches + 0.25;
    energy = roundMoney(energyKWh * ENERGY_RATE);
    if (dispatches > 0) {
      capacityFee = estimateGridFee(checked.peakGridKW, dispatches);
      energy = roundMoney(energy + capacityFee);
    }

    cohortCounts = allocateGuestCounts(guests, demandInfo.cohortWeights);
    // One rounding per day: tickets plus cohort-weighted connected-amenity spend.
    revenue = roundMoney(guests * park.price + cohortAmenitySpend(cohortCounts, amenities));

    if (amenities.thrills > 0) {
      // Flat rides add small upkeep/energy overhead.
      energy = roundMoney(energy + amenities.thrills * 2.5);
      energyKWh = roundMoney(energyKWh + amenities.thrills * (2.5 / ENERGY_RATE));
    }

    satisfaction = demandInfo.satisfaction;
    const incidentRisk = clamp((quality.nausea - 6.5) * 0.04 + (park.wear - 75) * 0.003, 0, 0.35);
    incidents = incidentRisk > 0.18 ? 1 : 0;
  }

  const maintenance = roundMoney(
    blockedReason ? BASE_MAINTENANCE * 0.3 : BASE_MAINTENANCE + park.wear * 0.35 + guests * 0.05
  );

  return {
    blockedReason,
    guests,
    revenue,
    energy,
    energyKWh: roundMoney(energyKWh),
    capacityFee,
    maintenance,
    satisfaction,
    incidents,
    quality,
    amenities,
    cohortCounts,
  };
}

export function advanceDay(parkInput, summary) {
  const park = normalizePark(parkInput);
  const checked = validSummary(summary);
  const dayResult = simulateDay(park, checked);

  if (dayResult.blockedReason) {
    const next = {
      ...park,
      day: park.day + 1,
      guests: 0,
      cohortCounts: null,
      ledger: applyLedger(park, { maintenance: dayResult.maintenance }),
      cash: roundMoney(park.cash - dayResult.maintenance),
    };
    const reason = dayResult.blockedReason;
    const message =
      reason === 'Park is closed.'
        ? `Day ${park.day} ended. Park is closed. Maintenance ${dayResult.maintenance.toFixed(2)} €.`
        : `Day ${park.day} ended. ${reason} Maintenance ${dayResult.maintenance.toFixed(2)} €.`;
    return withMessage(scenarioProgress(next, checked), message);
  }

  const profit = roundMoney(dayResult.revenue - dayResult.energy - dayResult.maintenance);
  let reputationDelta = 0;
  reputationDelta += (dayResult.satisfaction - 0.55) * 7;
  reputationDelta += Math.min(1.8, dayResult.quality.excitement * 0.12);
  reputationDelta -= Math.max(0, dayResult.quality.nausea - 6) * 0.5;
  reputationDelta -= Math.max(0, park.price - (12 + dayResult.quality.excitement)) * 0.12;
  reputationDelta -= dayResult.incidents * 6;
  reputationDelta -= (park.wear / MAX_WEAR) * 1.5;
  if (dayResult.amenities.snacks > 0) reputationDelta += 0.4;
  if (dayResult.amenities.thrills > 0) reputationDelta += 0.3;

  const wearDelta =
    2 +
    dayResult.guests * 0.03 +
    dayResult.quality.intensity * 0.5 +
    Math.max(0, checked.maxG - 4) * 1.6 +
    Math.abs(Math.min(0, checked.minG + 0.2)) * 1.3;

  const next = {
    ...park,
    day: park.day + 1,
    guests: dayResult.guests,
    cash: roundMoney(park.cash + profit),
    reputation: roundMoney(clamp(park.reputation + reputationDelta, 0, MAX_REPUTATION)),
    wear: roundMoney(clamp(park.wear + wearDelta, 0, MAX_WEAR)),
    ledger: applyLedger(park, {
      revenue: dayResult.revenue,
      energy: dayResult.energy,
      maintenance: dayResult.maintenance,
    }),
  };
  if (dayResult.cohortCounts) {
    next.cohortMemory = updateCohortMemory(park.cohortMemory, dayResult.cohortCounts, dayResult.quality);
    next.cohortCounts = [...dayResult.cohortCounts];
  } else {
    next.cohortCounts = null;
  }

  const capacityText = dayResult.capacityFee > 0 ? ` (capacity ${dayResult.capacityFee.toFixed(2)} €)` : '';
  const statusParts = [
    `Day ${park.day}: ${dayResult.guests} guests`,
    `revenue ${dayResult.revenue.toFixed(2)} €`,
    `energy ${dayResult.energy.toFixed(2)} €${capacityText}`,
    `maintenance ${dayResult.maintenance.toFixed(2)} €`,
    `profit ${profit.toFixed(2)} €`,
  ];
  if (dayResult.incidents > 0) statusParts.push('incident reported');
  if (next.wear > 75) statusParts.push('maintenance needed');

  const operated = withMessage(scenarioProgress(next, checked), `${statusParts.join(', ')}.`);
  return { ...operated, lastDayMessage: operated.message };
}
