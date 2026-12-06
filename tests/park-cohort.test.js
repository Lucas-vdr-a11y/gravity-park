import test from 'node:test';
import assert from 'node:assert/strict';

import { ride } from '../src/physics.js';
import { buildTrack, STARTER_TRACK } from '../src/track.js';
import { savePark, loadPark } from '../src/save.js';
import { createPark, setPrice, operate, advanceDay } from '../src/park.js';

function withStorage(storage, fn) {
  const prev = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  try {
    return fn(storage);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { value: prev, configurable: true, writable: true });
  }
}

function withMockLocalStorage(fn) {
  const store = new Map();
  const mock = {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
    clear() { store.clear(); },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    get length() { return store.size; },
  };
  return withStorage(mock, () => fn(mock, store));
}

function makeSummary(overrides = {}) {
  return {
    status: 'complete',
    duration: 60,
    maxSpeed: 22,
    minG: 0.2,
    maxG: 3.2,
    maxLateralG: 0.8,
    airtime: 1.2,
    airtimeMoments: [{ start: 10, end: 11.2 }],
    energyKWh: 1.5,
    excitement: 6.5,
    intensity: 5.0,
    nausea: 2.5,
    ...overrides,
  };
}

function realRide(ids) {
  const result = ride(buildTrack(ids));
  assert.equal(result.status, 'complete', 'fixture track should complete a run');
  return { ...result.summary, status: result.status };
}

const MODERATE_IDS = ['station', 'lift', 'drop', 'hill', 'curve', 'hill', 'curve', 'hill', 'station'];
const HIGH_G_IDS = ['station', 'lift', 'drop', 'hill', 'loop', 'hill', 'curve', 'hill', 'station'];

function openPark(summary, price = 12) {
  const park = setPrice(createPark(), price);
  const opened = operate(park, summary);
  assert.equal(opened.open, true, 'fixture ride should pass the operating safety check');
  return opened;
}

function smoothSummary() {
  return makeSummary({
    excitement: 5,
    intensity: 5,
    nausea: 1,
    airtime: 1.5,
    maxG: 4,
    maxLateralG: 1,
    minG: 0,
    maxSpeed: 25,
    energyKWh: 1,
  });
}

function roughHistoryMemory() {
  return {
    families: { visits: 4, nausea: 8, comfort: 1 },
    thrillSeekers: { visits: 0, nausea: 0, comfort: 0 },
    relaxed: { visits: 0, nausea: 0, comfort: 0 },
    students: { visits: 0, nausea: 0, comfort: 0 },
  };
}

function comfortableHistoryMemory() {
  return {
    families: { visits: 0, nausea: 0, comfort: 0 },
    thrillSeekers: { visits: 0, nausea: 0, comfort: 0 },
    relaxed: { visits: 0, nausea: 0, comfort: 0 },
    students: { visits: 4, nausea: 1, comfort: 9 },
  };
}

function cohortVisitsTotal(memory) {
  return Object.values(memory).reduce((sum, entry) => sum + entry.visits, 0);
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function ancillarySpend(day, price = 12) {
  return round2(day.ledger.revenue - day.guests * price);
}

function perGuestAncillary(day, price = 12) {
  return day.guests > 0 ? ancillarySpend(day, price) / day.guests : 0;
}

function withFacilities(park, facilities) {
  return { ...park, facilities: facilities.map((f) => ({ ...f })) };
}

function fanMemory(name, comfort = 9) {
  const memory = Object.fromEntries(
    ['families', 'thrillSeekers', 'relaxed', 'students'].map((cohort) => [
      cohort,
      { visits: 0, nausea: 0, comfort: 0 },
    ]),
  );
  memory[name] = { visits: 1000, nausea: 1, comfort };
  return memory;
}

test('day one keeps the same crowd on the cohort-weighted revenue baseline', () => {
  const moderate = realRide(MODERATE_IDS);
  const day = advanceDay(openPark(moderate), moderate);
  // Deliberate recomputation: the crowd is unchanged (73 guests, 26/21/15/11),
  // but ancillary is now cohort-weighted: 1.15 * (26*1.0975 + 21*0.7575 +
  // 15*1.2375 + 11*0.9) = 83.84075 instead of 73 * 1.15 = 83.95, rounded once
  // with the tickets: revenue 876 + 83.84075 = 959.84. Energy (0.19) and
  // maintenance (32.15) are untouched, so profit is 927.50, not 927.61.
  assert.equal(day.guests, 73);
  assert.equal(day.ledger.revenue, 959.84);
  assert.equal(day.ledger.profit, 927.50);

  assert.equal(cohortVisitsTotal(day.cohortMemory), day.guests, 'per-cohort visit counts must sum to the day total');
  for (const entry of Object.values(day.cohortMemory)) {
    assert.ok(Number.isInteger(entry.visits), 'visits must be an integer');
    assert.ok(entry.visits >= 0 && entry.visits <= 1000, 'visits must be bounded');
    assert.ok(entry.nausea >= 0 && entry.nausea <= 10, 'nausea must be bounded');
    assert.ok(entry.comfort >= 0 && entry.comfort <= 10, 'comfort must be bounded');
  }
});

test('contrasting real cohort mixes at the same crowd size do not share one per-guest amenity rate', () => {
  const moderate = realRide(MODERATE_IDS);
  const base = openPark(moderate);
  // These two histories both draw 91 guests from the same ride and park; only
  // the returning-cohort mix differs (families-heavy vs thrill-heavy).
  const familiesDay = advanceDay({ ...base, cohortMemory: fanMemory('families', 8) }, moderate);
  const thrillDay = advanceDay({ ...base, cohortMemory: fanMemory('thrillSeekers', 10) }, moderate);

  assert.equal(familiesDay.guests, thrillDay.guests, 'the two histories draw the same crowd');
  assert.notDeepEqual(familiesDay.cohortMemory, thrillDay.cohortMemory, 'the two histories really do visit as different mixes');
  assert.notEqual(
    perGuestAncillary(familiesDay),
    perGuestAncillary(thrillDay),
    `a families-heavy mix (${perGuestAncillary(familiesDay)}) and a thrill-heavy mix (${perGuestAncillary(thrillDay)}) cannot share one flat rate`,
  );
  assert.ok(
    perGuestAncillary(familiesDay) > perGuestAncillary(thrillDay),
    'at a snack stand the families mix spends more per guest than the thrill mix',
  );
});

test('connected snack and thrill spend stops when the route is cut and returns when restored', () => {
  const moderate = realRide(MODERATE_IDS);
  const base = { ...openPark(moderate), cash: 5000 };
  const route = [
    { type: 'path', x: 0, z: 0 },
    { type: 'path', x: 1, z: 0 },
    { type: 'path', x: 2, z: 0 },
    { type: 'snack', x: 2, z: 1 },
    { type: 'thrill', x: 1, z: 1 },
  ];
  const cutRoute = route.filter((f) => !(f.type === 'path' && f.x === 1 && f.z === 0));
  const snackOnly = route.filter((f) => f.type !== 'thrill');

  const connectedDay = advanceDay(withFacilities(base, route), moderate);
  const cutDay = advanceDay(withFacilities(base, cutRoute), moderate);
  const restoredDay = advanceDay(withFacilities(base, route), moderate);
  const snackOnlyDay = advanceDay(withFacilities(base, snackOnly), moderate);

  assert.ok(connectedDay.guests > 0, 'connected route carries guests');
  assert.ok(cutDay.guests > 0, 'the entrance path still carries guests after the cut');
  assert.ok(ancillarySpend(connectedDay) > 0, 'connected snack and thrill earn ancillary spend');
  assert.equal(ancillarySpend(cutDay), 0, 'no ancillary spend without a connected route');
  assert.equal(cutDay.ledger.revenue, round2(cutDay.guests * base.price), 'a cut route leaves tickets as the whole revenue');
  assert.ok(ancillarySpend(connectedDay) > ancillarySpend(snackOnlyDay), 'the connected thrill adds spend on top of the snack');
  assert.equal(restoredDay.guests, connectedDay.guests);
  assert.equal(restoredDay.ledger.revenue, connectedDay.ledger.revenue);

  const parkedThrill = advanceDay(withFacilities(base, [...snackOnly, { type: 'thrill', x: 5, z: 5 }]), moderate);
  assert.equal(parkedThrill.guests, snackOnlyDay.guests);
  assert.equal(parkedThrill.ledger.revenue, snackOnlyDay.ledger.revenue, 'an unconnected thrill cannot earn');
  assert.equal(parkedThrill.ledger.energy, snackOnlyDay.ledger.energy, 'an unconnected thrill costs no upkeep');
});

test('connected amenity spend keeps the existing per-guest caps', () => {
  const moderate = realRide(MODERATE_IDS);
  const base = { ...openPark(moderate), cash: 9000 };
  const paths = Array.from({ length: 21 }, (_, i) => ({ type: 'path', x: i, z: 0 }));
  const row = (type, n) => Array.from({ length: n }, (_, i) => ({ type, x: i, z: 1 }));

  const snack10 = advanceDay(withFacilities(base, [...paths, ...row('snack', 10)]), moderate);
  const snack12 = advanceDay(withFacilities(base, [...paths, ...row('snack', 12)]), moderate);
  assert.equal(snack10.guests, snack12.guests);
  assert.equal(snack10.ledger.revenue, snack12.ledger.revenue, 'more than six snacks cannot raise the snack rate cap');

  const thrill10 = advanceDay(withFacilities(base, [...paths, ...row('thrill', 10)]), moderate);
  const thrill12 = advanceDay(withFacilities(base, [...paths, ...row('thrill', 12)]), moderate);
  assert.equal(thrill10.guests, thrill12.guests);
  assert.equal(thrill10.ledger.revenue, thrill12.ledger.revenue, 'more than seven thrills cannot raise the thrill rate cap');
  assert.ok(thrill12.ledger.energy > thrill10.ledger.energy, 'thrill upkeep overhead is preserved');
});

test('cash and revenue identities survive cohort amenity spend', () => {
  const moderate = realRide(MODERATE_IDS);
  const opened = openPark(moderate);
  const day = advanceDay(opened, moderate);

  const ledgerProfit = round2(day.ledger.revenue - day.ledger.energy - day.ledger.maintenance - day.ledger.other);
  assert.equal(day.ledger.profit, ledgerProfit);
  assert.equal(round2(day.cash - opened.cash), ledgerProfit, 'cash moves by exactly the day profit');
  assert.ok(ancillarySpend(day, opened.price) > 0);
  assert.ok(
    ancillarySpend(day, opened.price) <= round2(day.guests * 2.2),
    'snack-only ancillary stays within the capped per-guest rate',
  );
});

test('cohort split is deterministic', () => {
  const moderate = realRide(MODERATE_IDS);
  const first = advanceDay(openPark(moderate), moderate);
  const second = advanceDay(openPark(moderate), moderate);
  assert.deepEqual(first.cohortMemory, second.cohortMemory);
  assert.equal(cohortVisitsTotal(first.cohortMemory), first.guests);
});

test('prior rough visit lowers that cohort share on an otherwise identical day', () => {
  const base = openPark(smoothSummary());
  const clean = advanceDay(base, smoothSummary());
  const rough = advanceDay({ ...base, cohortMemory: roughHistoryMemory() }, smoothSummary());
  assert.ok(rough.guests < clean.guests, 'rough prior visits should reduce same-day attendance');
  assert.ok(
    rough.cohortMemory.families.visits < clean.cohortMemory.families.visits,
    `families should lose share after a rough history (${rough.cohortMemory.families.visits} vs ${clean.cohortMemory.families.visits})`
  );
  assert.ok(cohortVisitsTotal(rough.cohortMemory) >= rough.guests);
});

test('repeat propensity favors cohorts with comfortable prior visits', () => {
  const base = openPark(smoothSummary());
  const clean = advanceDay(base, smoothSummary());
  const returning = advanceDay({ ...base, cohortMemory: comfortableHistoryMemory() }, smoothSummary());
  assert.ok(returning.guests > clean.guests, 'comfortable prior visits should raise same-day attendance');
  assert.ok(
    returning.cohortMemory.students.visits > clean.cohortMemory.students.visits,
    `students should gain share after a comfortable history (${returning.cohortMemory.students.visits} vs ${clean.cohortMemory.students.visits})`
  );
});

test('paired same-day: queasy prior visits reduce attendance and operating income vs happy visits', () => {
  const summary = smoothSummary();
  const base = openPark(summary);
  const happy = advanceDay({ ...base, cohortMemory: comfortableHistoryMemory() }, summary);
  const queasy = advanceDay({ ...base, cohortMemory: roughHistoryMemory() }, summary);
  assert.ok(queasy.guests < happy.guests, `queasy attendance ${queasy.guests} should be below happy ${happy.guests}`);
  assert.ok(queasy.ledger.profit < happy.ledger.profit, `queasy profit ${queasy.ledger.profit} should be below happy ${happy.ledger.profit}`);
  assert.ok(queasy.ledger.revenue < happy.ledger.revenue, `queasy revenue ${queasy.ledger.revenue} should be below happy ${happy.ledger.revenue}`);
});

test('legacy park shape without cohortMemory defaults gracefully', () => {
  const moderate = realRide(MODERATE_IDS);
  const legacyPark = createPark();
  delete legacyPark.cohortMemory;
  assert.equal(legacyPark.cohortMemory, undefined);
  const day = advanceDay({ ...legacyPark, open: true, cash: 5000, price: 12 }, moderate);
  assert.ok(day.cohortMemory, 'normalizePark should default cohortMemory');
  assert.deepEqual(Object.keys(day.cohortMemory).sort(), ['families', 'relaxed', 'students', 'thrillSeekers']);
  for (const entry of Object.values(day.cohortMemory)) {
    assert.ok(entry.visits > 0, 'a day with guests should record cohort visits');
  }
});

test('cohortMemory survives the park save round trip', () => {
  const moderate = realRide(MODERATE_IDS);
  const day = advanceDay(openPark(moderate), moderate);

  withMockLocalStorage(() => {
    assert.equal(savePark({ park: day, track: STARTER_TRACK, name: 'cohort' }), true);
    const loaded = loadPark();
    assert.ok(loaded, 'save should load');
    assert.deepEqual(loaded.park.cohortMemory, day.cohortMemory);
  });
});

test('a full history learns from the next comfortable day without increasing its capacity', () => {
  const moderate = realRide(MODERATE_IDS);
  const base = openPark(moderate);
  const cohortMemory = Object.fromEntries(['families', 'relaxed', 'students', 'thrillSeekers'].map(
    (name) => [name, { visits: 1000, nausea: 10, comfort: 0 }],
  ));
  const next = advanceDay({ ...base, cohortMemory }, moderate);

  assert.ok(next.guests > 0);
  for (const entry of Object.values(next.cohortMemory)) {
    assert.equal(entry.visits, 1000);
    assert.ok(entry.nausea < 10, 'a subsequent ride can reduce remembered nausea');
    assert.ok(entry.comfort > 0, 'a subsequent ride can improve remembered comfort');
  }
});

test('14-day moderate ride beats high-G ride on guests and profit without money growth', () => {
  const moderate = realRide(MODERATE_IDS);
  const highG = realRide(HIGH_G_IDS);
  const totals = {};
  for (const [label, summary] of [['moderate', moderate], ['highG', highG]]) {
    let park = openPark(summary);
    const startCash = park.cash;
    let guestsTotal = 0;
    for (let day = 0; day < 14; day += 1) {
      park = advanceDay(park, summary);
      guestsTotal += park.guests;
    }
    totals[label] = { guestsTotal, cashDelta: park.cash - startCash };
  }
  assert.ok(Number.isFinite(totals.moderate.cashDelta));
  assert.ok(Number.isFinite(totals.highG.cashDelta));
  assert.ok(totals.moderate.guestsTotal > totals.highG.guestsTotal, 'moderate ride should draw more guests');
  assert.ok(totals.moderate.cashDelta > totals.highG.cashDelta, 'moderate ride should earn more operating income');
  assert.ok(totals.moderate.cashDelta > 5000, 'moderate ride should stay winnable');
  assert.ok(totals.highG.cashDelta < totals.moderate.cashDelta, 'high-G ride should be less profitable');
});
