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

test('day one stays on the pre-feature baseline while cohort counts sum to the day total', () => {
  const moderate = realRide(MODERATE_IDS);
  const day = advanceDay(openPark(moderate), moderate);
  // Baseline values from the pre-feature model for the same inputs.
  assert.equal(day.guests, 73);
  assert.equal(day.ledger.revenue, 959.95);
  assert.equal(day.ledger.profit, 927.61);

  assert.equal(cohortVisitsTotal(day.cohortMemory), day.guests, 'per-cohort visit counts must sum to the day total');
  for (const entry of Object.values(day.cohortMemory)) {
    assert.ok(Number.isInteger(entry.visits), 'visits must be an integer');
    assert.ok(entry.visits >= 0 && entry.visits <= 1000, 'visits must be bounded');
    assert.ok(entry.nausea >= 0 && entry.nausea <= 10, 'nausea must be bounded');
    assert.ok(entry.comfort >= 0 && entry.comfort <= 10, 'comfort must be bounded');
  }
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
