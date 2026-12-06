import test from 'node:test';
import assert from 'node:assert/strict';

import { ride } from '../src/physics.js';
import { buildTrack } from '../src/track.js';
import {
  FACILITIES,
  createPark,
  placeFacility,
  setPrice,
  maintain,
  operate,
  advanceDay,
  guestReaction,
  scenarioProgress,
} from '../src/park.js';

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

function withFacilities(park, facilities) {
  return { ...park, facilities: facilities.map((f) => ({ ...f })) };
}

function realModerateRide() {
  const result = ride(buildTrack(['station', 'lift', 'drop', 'hill', 'curve', 'hill', 'curve', 'hill', 'station']));
  assert.equal(result.status, 'complete', 'moderate fixture track should complete a run');
  return { ...result.summary, status: result.status };
}

function realRide(ids) {
  const result = ride(buildTrack(ids));
  assert.equal(result.status, 'complete', 'fixture track should complete a run');
  return { ...result.summary, status: result.status };
}

function simulateParkDays(summary, { price = 12, maintainWhen = () => false, days = 14 } = {}) {
  let park = setPrice(createPark(), price);
  park = operate(park, summary);
  assert.equal(park.open, true, 'fixture ride should pass the operating safety check');
  let guestsTotal = 0;
  for (let day = 0; day < days; day++) {
    if (maintainWhen(park)) park = maintain(park);
    park = advanceDay(park, summary);
    guestsTotal += park.guests;
  }
  return { park, guestsTotal };
}

test('FACILITIES exposes path/snack/thrill contracts', () => {
  for (const key of ['path', 'snack', 'thrill']) {
    assert.ok(FACILITIES[key], `missing ${key}`);
    assert.equal(typeof FACILITIES[key].label, 'string');
    assert.equal(typeof FACILITIES[key].cost, 'number');
    assert.equal(typeof FACILITIES[key].description, 'string');
    assert.ok(FACILITIES[key].cost > 0);
  }
});

test('createPark returns initial park shape with a connected starter amenity network', () => {
  const park = createPark();
  assert.equal(typeof park.cash, 'number');
  assert.equal(park.day, 1);
  assert.equal(park.guests, 0);
  assert.equal(typeof park.price, 'number');
  assert.equal(typeof park.reputation, 'number');
  assert.equal(typeof park.wear, 'number');
  assert.equal(typeof park.message, 'string');
  assert.equal(typeof park.scenario, 'object');
  assert.equal(typeof park.scenario.id, 'string');
  assert.deepEqual(Object.keys(park.ledger).sort(), ['energy', 'maintenance', 'other', 'profit', 'revenue']);
  assert.equal(park.open, false);

  // The starter park ships with walkways guests can actually use: a path
  // network touching the entrance tile (0,0) plus at least one amenity.
  assert.ok(park.facilities.length >= 3, 'starter should include connected amenities');
  assert.ok(
    park.facilities.some((f) => f.type === 'path' && f.x === 0 && f.z === 0),
    'starter needs a path at the entrance tile'
  );
  assert.ok(
    park.facilities.some((f) => f.type !== 'path'),
    'starter should include a non-path amenity'
  );
});

test('starter amenities support a real opening day', () => {
  const park = createPark();
  const summary = makeSummary({ excitement: 7, intensity: 4, nausea: 2, airtime: 1.5, energyKWh: 1.0 });
  const opened = operate(park, summary);
  assert.equal(opened.open, true);
  const day = advanceDay(opened, summary);
  assert.ok(day.guests > 0, 'connected starter amenities should attract guests on an open day');
});

test('placeFacility edge failures do not mutate park', () => {
  const park = createPark();
  const facilityCount = park.facilities.length;

  const badType = placeFacility(park, 'hotel', 0, 0);
  assert.notEqual(badType, park);
  assert.equal(badType.cash, park.cash);
  assert.equal(badType.facilities.length, facilityCount);
  assert.match(badType.message, /unknown facility/i);

  const out = placeFacility(park, 'path', 999, 0);
  assert.equal(out.facilities.length, facilityCount);
  assert.match(out.message, /outside/i);

  // (0,0) already holds a starter path; a different facility there is occupied.
  const occupied = placeFacility(park, 'snack', 0, 0);
  assert.equal(occupied.facilities.length, facilityCount);
  assert.equal(occupied.cash, park.cash);
  assert.match(occupied.message, /already|occupied/i);

  // (3,0) is a free tile next to the connected starter path at (2,0).
  const placed = placeFacility(park, 'path', 3, 0);
  assert.equal(placed.facilities.length, facilityCount + 1);
  assert.equal(placed.cash, park.cash - FACILITIES.path.cost);
  assert.notEqual(placed, park);

  // (0,1) is free and adjacent to the connected path at (0,0).
  const snack = placeFacility(park, 'snack', 0, 1);
  assert.equal(snack.facilities.length, facilityCount + 1);
  assert.equal(snack.cash, park.cash - FACILITIES.snack.cost);

  const broke = { ...park, cash: 0 };
  const noCash = placeFacility(broke, 'thrill', 0, 1);
  assert.equal(noCash.facilities.length, facilityCount);
  assert.match(noCash.message, /enough cash/i);
});

test('setPrice and maintain are pure and clamp/charge', () => {
  const park = createPark();
  const priced = setPrice(park, 999);
  assert.equal(priced.price, 100);
  assert.notEqual(priced, park);
  assert.equal(park.price, 10);

  const bad = setPrice(park, Number.NaN);
  assert.match(bad.message, /valid/i);

  const worn = { ...park, wear: 40, cash: 500 };
  const maintained = maintain(worn);
  assert.ok(maintained.wear < worn.wear);
  assert.ok(maintained.cash < worn.cash);
  assert.ok(maintained.ledger.maintenance > 0);
  assert.notEqual(maintained, worn);

  const broke = { ...park, wear: 30, cash: 0 };
  const noMaintain = maintain(broke);
  assert.equal(noMaintain.wear, 30);
  assert.match(noMaintain.message, /enough cash/i);
});

test('operate requires valid tested ride summary and toggles open', () => {
  const park = createPark();
  const noSummary = operate(park, null);
  assert.equal(noSummary.open, false);
  assert.match(noSummary.message, /test|valid/i);

  const bad = operate(park, { duration: 0, maxSpeed: 1, energyKWh: 1 });
  assert.equal(bad.open, false);

  const opened = operate(park, makeSummary());
  assert.equal(opened.open, true);
  assert.notEqual(opened, park);
  assert.match(opened.message, /open/i);

  const closed = operate(opened, makeSummary());
  assert.equal(closed.open, false);
  assert.match(closed.message, /closed/i);
});

test('operate refuses rides that fail the safety check', () => {
  const park = createPark();
  const unsafe = makeSummary({
    excitement: 9.8,
    intensity: 9.7,
    nausea: 9.4,
    maxSpeed: 45,
    maxG: 6.5,
    minG: -2.0,
    maxLateralG: 3.0,
    airtime: 4.0,
    energyKWh: 4.0,
  });
  const blocked = operate(park, unsafe);
  assert.equal(blocked.open, false);
  assert.match(blocked.message, /safety|too extreme|extreme/i);
});

test('guestReaction returns visit likelihood and satisfaction for a guest profile', () => {
  const good = makeSummary({ excitement: 8, intensity: 4, nausea: 1, airtime: 2 });
  const bad = makeSummary({
    excitement: 1,
    intensity: 9,
    nausea: 9,
    airtime: 0,
    minG: -1.5,
    maxG: 5.5,
    maxLateralG: 2.5,
  });

  // The second argument is a guest profile (cohort + the ticket price that
  // guest faces), not park state.
  const happy = guestReaction(good, { cohort: 'families', price: 8 });
  const upset = guestReaction(bad, { cohort: 'families', price: 45 });

  for (const result of [happy, upset]) {
    assert.equal(typeof result.visit, 'number', 'guestReaction should return a visit likelihood');
    assert.ok(result.visit >= 0 && result.visit <= 1, `visit likelihood should be 0-1, got ${result.visit}`);
    assert.equal(typeof result.satisfied, 'boolean');
  }
  assert.ok(happy.visit > upset.visit, `good cheap ride (${happy.visit}) should beat bad pricey ride (${upset.visit})`);
  assert.equal(happy.satisfied, true);
  assert.equal(upset.satisfied, false);

  // Park-looking fields on the guest object must not change the reaction.
  const plain = guestReaction(good, { cohort: 'students', price: 10 });
  const withParkFields = guestReaction(good, {
    cohort: 'students',
    price: 10,
    cash: 999999,
    reputation: 100,
    wear: 0,
    facilities: [{ type: 'snack', x: 0, z: 0 }],
  });
  assert.equal(withParkFields.visit, plain.visit);
  assert.equal(withParkFields.satisfied, plain.satisfied);

  const invalid = guestReaction(null, { cohort: 'families', price: 10 });
  assert.equal(invalid.visit, 0);
  assert.equal(invalid.satisfied, false);
});

test('advanceDay closed park charges overhead only', () => {
  const park = { ...createPark(), cash: 1000, open: false, wear: 10, reputation: 50 };
  const next = advanceDay(park, makeSummary());
  assert.equal(next.day, park.day + 1);
  assert.equal(next.open, false);
  assert.ok(next.ledger.maintenance >= 0);
  assert.equal(next.ledger.revenue, 0);
  assert.equal(next.ledger.energy, 0);
  assert.ok(next.cash <= park.cash);
  assert.match(next.message, /closed/i);
});

test('advanceDay open ride uses connected facilities and affects wear, energy and guest counts', () => {
  const summary = makeSummary({ energyKWh: 2.0, excitement: 7, intensity: 5, nausea: 2, airtime: 1.5 });
  const base = { ...createPark(), open: true, cash: 2000, price: 12, reputation: 60, wear: 10 };
  const connected = withFacilities(base, [
    { type: 'path', x: 0, z: 0 },
    { type: 'path', x: 1, z: 0 },
    { type: 'snack', x: 1, z: 1 },
    { type: 'snack', x: 20, z: 20 },
  ]);
  const isolated = withFacilities(base, [
    { type: 'snack', x: 20, z: 20 },
  ]);

  const dayConnected = advanceDay(connected, summary);
  const dayIsolated = advanceDay(isolated, summary);

  assert.equal(dayConnected.day, base.day + 1);
  assert.ok(dayConnected.ledger.energy > 0, 'energy cost charged');
  assert.ok(Number.isInteger(dayConnected.guests), 'guests is a count');
  assert.ok(dayConnected.wear > base.wear, `wear should increase (before ${base.wear}, after ${dayConnected.wear})`);
  assert.ok(dayConnected.guests > 0, 'open ride attracts guests');
  assert.ok(dayConnected.ledger.revenue > 0, 'revenue recorded');

  assert.ok(dayConnected.guests >= dayIsolated.guests);
  assert.ok(dayConnected.ledger.revenue >= dayIsolated.ledger.revenue);
});

test('advanceDay energy follows actual guest counts and measured ride kWh', () => {
  const park = { ...createPark(), open: true, cash: 5000, price: 10, reputation: 60 };
  const base = {
    excitement: 6.5,
    intensity: 4,
    nausea: 2,
    airtime: 1,
    maxSpeed: 20,
    minG: 0.2,
    maxG: 3,
    maxLateralG: 0.6,
  };
  const lowPower = advanceDay(park, makeSummary({ ...base, energyKWh: 1.0 }));
  const highPower = advanceDay(park, makeSummary({ ...base, energyKWh: 4.0 }));

  assert.ok(lowPower.guests > 0, 'open park should draw guests');
  assert.ok(Number.isInteger(lowPower.guests));
  assert.equal(lowPower.guests, highPower.guests, 'same ride quality should draw the same crowd');
  assert.ok(lowPower.ledger.energy > 0, 'energy is charged for dispatched rides');
  assert.ok(
    highPower.ledger.energy > lowPower.ledger.energy,
    `higher measured kWh should cost more energy (${highPower.ledger.energy} vs ${lowPower.ledger.energy})`
  );

  const stalled = advanceDay(park, makeSummary({ ...base, status: 'stalled', energyKWh: 4.0 }));
  assert.equal(stalled.guests, 0, 'an incomplete ride should not carry guests');
  assert.equal(stalled.ledger.energy, 0, 'no dispatches means no ride energy');
});

test('moderate operated ride is profitable at a fair tick while rideable extremes cost more wear and energy', () => {
  const moderate = realModerateRide();
  const extremeRideable = makeSummary({
    excitement: 9.4,
    intensity: 8.6,
    nausea: 7.6,
    maxSpeed: 36,
    maxG: 5.0,
    minG: -1.1,
    maxLateralG: 2.3,
    airtime: 3.0,
    energyKWh: 3.2,
    duration: 55,
  });

  const park = { ...createPark(), cash: 5000, price: 10, reputation: 60 };

  // A real completed moderate run and a hard-but-legal extreme both operate.
  const moderateOpened = operate(park, moderate);
  assert.equal(moderateOpened.open, true, 'a real moderate run should pass the safety check');
  const extremeOpened = operate({ ...park }, extremeRideable);
  assert.equal(extremeOpened.open, true, 'a rideable extreme should still pass the safety check');

  const moderateDay = advanceDay(moderateOpened, moderate);
  const extremeDay = advanceDay(extremeOpened, extremeRideable);

  for (const [label, day] of [['moderate', moderateDay], ['extreme', extremeDay]]) {
    assert.ok(day.guests > 0, `${label} open day should attract guests`);
    assert.ok(Number.isInteger(day.guests));
    assert.ok(day.wear > park.wear, `${label} day should increase wear (before ${park.wear}, after ${day.wear})`);
    assert.ok(day.ledger.energy > 0, `${label} day should charge ride energy`);
  }

  assert.ok(
    extremeDay.wear >= moderateDay.wear,
    `extreme wear ${extremeDay.wear} should be at least moderate wear ${moderateDay.wear}`
  );
  assert.ok(
    extremeDay.guests > 0 && moderateDay.guests > 0,
    'both rides should carry guests for the energy comparison'
  );
  assert.ok(
    extremeDay.ledger.energy / extremeDay.guests >= moderateDay.ledger.energy / moderateDay.guests,
    'extreme ride should cost at least as much energy per guest'
  );
});

test('price elasticity: a profitable fair tick beats an overpriced moderate ride', () => {
  const moderate = realModerateRide();
  const fair = { ...createPark(), open: true, cash: 5000, price: 10, reputation: 60 };
  const expensive = { ...createPark(), open: true, cash: 5000, price: 45, reputation: 60 };

  const fairDay = advanceDay(fair, moderate);
  const priceyDay = advanceDay(expensive, moderate);

  assert.ok(fairDay.ledger.profit > 0, `a fair tick should be profitable, got ${fairDay.ledger.profit}`);
  assert.ok(
    fairDay.guests >= priceyDay.guests,
    `fair guests ${fairDay.guests} should beat overpriced guests ${priceyDay.guests}`
  );
  assert.ok(
    fairDay.ledger.profit > priceyDay.ledger.profit,
    `fair profit ${fairDay.ledger.profit} should beat pricey profit ${priceyDay.ledger.profit}`
  );
});

test('fourteen-day balance rewards sensible pricing and upkeep over neglect and legal extremes', () => {
  const moderate = realRide([
    'station', 'lift', 'drop', 'hill', 'hill', 'curve', 'hill', 'hill', 'curve', 'hill', 'station',
  ]);
  const highG = realRide(['station', 'lift', 'drop', 'hill', 'loop', 'hill', 'curve', 'hill', 'station']);
  const sane = (park) => park.wear > 55;

  const sensible = simulateParkDays(moderate, { price: 12, maintainWhen: sane });
  const premium = simulateParkDays(moderate, { price: 20, maintainWhen: sane });
  const budget = simulateParkDays(moderate, { price: 5, maintainWhen: sane });
  const neglected = simulateParkDays(moderate, { price: 12 });
  const extreme = simulateParkDays(highG, { price: 12, maintainWhen: sane });

  assert.ok(sensible.park.ledger.profit > 5000, `sensible play should remain winnable, got ${sensible.park.ledger.profit}`);
  assert.ok(
    budget.guestsTotal > sensible.guestsTotal,
    `a lower ticket should attract more guests (${budget.guestsTotal} vs ${sensible.guestsTotal})`
  );
  assert.ok(
    premium.park.ledger.profit <= sensible.park.ledger.profit * 1.15,
    `premium price should not beat sensible price by more than 15% (${premium.park.ledger.profit} vs ${sensible.park.ledger.profit})`
  );
  assert.ok(
    neglected.park.ledger.profit <= sensible.park.ledger.profit * 0.75,
    `neglect should cost real profit (${neglected.park.ledger.profit} vs ${sensible.park.ledger.profit})`
  );
  assert.ok(
    extreme.park.ledger.profit <= sensible.park.ledger.profit * 0.85,
    `legal high-G ride should be meaningfully less profitable (${extreme.park.ledger.profit} vs ${sensible.park.ledger.profit})`
  );
  assert.ok(extreme.guestsTotal < sensible.guestsTotal, 'high-G ride should draw fewer guests');
  assert.ok(
    extreme.park.ledger.maintenance > sensible.park.ledger.maintenance,
    'high-G ride should cost more upkeep'
  );
});

test('scenarioProgress tracks the playable goal without snapshotting text', () => {
  const KNOWN_GOALS = ['opening-day', 'crowd-pleaser', 'park-tycoon'];
  const start = createPark();
  const p0 = scenarioProgress(start, null);

  assert.equal(typeof p0.scenario.id, 'string');
  assert.ok(p0.scenario.id.length > 0);
  assert.ok(Array.isArray(p0.scenario.completed));
  for (const id of p0.scenario.completed) {
    assert.ok(KNOWN_GOALS.includes(id), `completed goal ${id} should be a real scenario`);
  }

  // Meeting the first playable goal (open + 40 guests) completes it and
  // advances the scenario to the next goal.
  const opened = operate(start, makeSummary());
  const afterOpen = { ...opened, guests: 50, reputation: 70, cash: 1600 };
  const p1 = scenarioProgress(afterOpen, makeSummary());

  assert.ok(p1.scenario.completed.includes('opening-day'));
  assert.equal(p1.scenario.id, 'crowd-pleaser');
  assert.notEqual(p1.scenario.id, 'opening-day');

  // A fresh park has not completed the opening-day goal yet.
  assert.ok(!p0.scenario.completed.includes('opening-day'));
});
