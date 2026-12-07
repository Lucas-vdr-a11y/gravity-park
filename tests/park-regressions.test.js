import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FACILITIES,
  DEMOLITION_SALVAGE,
  createPark,
  placeFacility,
  removeFacility,
  operate,
  advanceDay,
} from '../src/park.js';

const money = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

function makeSummary(overrides = {}) {
  return {
    status: 'complete',
    duration: 60,
    maxSpeed: 22,
    minG: 0.2,
    maxG: 3.2,
    maxLateralG: 0.8,
    airtime: 1.2,
    energyKWh: 1.5,
    excitement: 6.5,
    intensity: 5.0,
    nausea: 2.5,
    ...overrides,
  };
}

function openPark(overrides = {}) {
  const park = createPark();
  const opened = operate(park, makeSummary());
  return { ...opened, cash: 2000, price: 12, reputation: 60, wear: 10, ...overrides };
}

test('missing status is not treated as complete', () => {
  const park = createPark();
  const { status, ...noStatus } = makeSummary();
  const result = operate(park, noStatus);
  assert.equal(result.open, false);
});

test('advanceDay does not run a stalled replacement ride', () => {
  const park = openPark();
  const stalled = makeSummary({ status: 'stalled' });
  const result = advanceDay(park, stalled);
  assert.equal(result.guests, 0);
});

test('advanceDay blocks an extreme replacement ride', () => {
  const park = openPark();
  const extreme = makeSummary({
    excitement: 9.5,
    intensity: 9.5,
    nausea: 9.5,
    maxSpeed: 42,
    maxG: 7.5,
    minG: -3,
    maxLateralG: 4.5,
    airtime: 3.5,
    energyKWh: 2.5,
  });
  const result = advanceDay(park, extreme);
  assert.equal(result.guests, 0);
});

test('failed safety leaves wear unchanged and exposes no guests', () => {
  const park = openPark({ wear: 20 });
  const unsafe = makeSummary({ status: 'complete', maxG: 8 });
  const result = advanceDay(park, unsafe);
  assert.equal(result.guests, 0);
  assert.equal(result.wear, 20);
});

test('wear changes on a normal operating day', () => {
  const park = openPark({ wear: 10 });
  const result = advanceDay(park, makeSummary());
  assert.ok(result.wear > 10, `wear ${result.wear}`);
});

test('demolition removes a stray amenity and refunds bounded partial salvage', () => {
  const park = createPark();
  const placed = placeFacility(park, 'snack', 0, 1);
  assert.ok(placed.facilities.some((f) => f.x === 0 && f.z === 1));

  const before = placed.cash;
  const refund = FACILITIES.snack.cost * DEMOLITION_SALVAGE;
  const result = removeFacility(placed, 0, 1);

  assert.notEqual(result, placed);
  assert.equal(result.facilities.length, placed.facilities.length - 1);
  assert.ok(!result.facilities.some((f) => f.x === 0 && f.z === 1));
  assert.equal(result.cash, Math.round((before + refund) * 100) / 100);
  assert.equal(
    result.ledger.other,
    Math.round((placed.ledger.other - refund) * 100) / 100,
    'salvage should reduce net facility spend in the ledger'
  );
  assert.match(result.message, /demolished/i);
  assert.match(result.message, /salvaged/i);

  // Pure transition: the input park keeps its facility and cash.
  assert.ok(placed.facilities.some((f) => f.x === 0 && f.z === 1));
  assert.equal(placed.cash, before);
});

test('demolition rejects empty tiles, bad coordinates and the entrance walkway', () => {
  const park = createPark();
  const facilityCount = park.facilities.length;

  const empty = removeFacility(park, 10, 10);
  assert.equal(empty.facilities.length, facilityCount);
  assert.equal(empty.cash, park.cash);
  assert.match(empty.message, /no facility/i);

  const bad = removeFacility(park, Number.NaN, 0);
  assert.equal(bad.facilities.length, facilityCount);
  assert.match(bad.message, /valid/i);

  const entrance = removeFacility(park, 0, 0);
  assert.equal(entrance.facilities.length, facilityCount);
  assert.equal(entrance.cash, park.cash);
  assert.match(entrance.message, /entrance/i);
});

test('a demolished link path disconnects amenities until the route is restored', () => {
  const summary = makeSummary();
  let park = createPark();
  park = placeFacility(park, 'snack', 1, 1);
  park = placeFacility(park, 'thrill', 2, -1);
  park = placeFacility(park, 'thrill', 0, -1);
  const open = { ...park, open: true, cash: 5000, price: 12, reputation: 60, wear: 10 };

  const dayBefore = advanceDay(open, summary);
  assert.ok(dayBefore.guests > 0, 'connected amenities should draw guests');

  // Removing the middle path strands the snack and one thrill ride.
  const cut = removeFacility(open, 1, 0);
  const dayCut = advanceDay(cut, summary);
  assert.ok(
    dayCut.guests < dayBefore.guests,
    `cut park guests ${dayCut.guests} should drop below connected ${dayBefore.guests}`
  );
  assert.ok(
    dayCut.ledger.revenue < dayBefore.ledger.revenue,
    `cut park revenue ${dayCut.ledger.revenue} should drop below connected ${dayBefore.ledger.revenue}`
  );

  // Re-laying the path reconnects the same amenities and restores the day.
  const restored = placeFacility(cut, 'path', 1, 0);
  const dayBack = advanceDay(restored, summary);
  assert.equal(dayBack.guests, dayBefore.guests);
  assert.equal(dayBack.ledger.revenue, dayBefore.ledger.revenue);
});

test('place-then-demolish round trip conserves cash minus the salvage loss', () => {
  const park = createPark();
  const placed = placeFacility(park, 'thrill', 0, -1);
  const removed = removeFacility(placed, 0, -1);
  const loss = FACILITIES.thrill.cost * (1 - DEMOLITION_SALVAGE);
  assert.equal(removed.cash, Math.round((park.cash - loss) * 100) / 100);
  assert.equal(removed.ledger.other, Math.round((placed.ledger.other - FACILITIES.thrill.cost * DEMOLITION_SALVAGE) * 100) / 100);
  assert.ok(removed.cash < park.cash, 'demolition should not refund the full build cost');
});

test('demolishing a starter asset records the refund as a negative other', () => {
  const park = createPark();
  const target = park.facilities.find((f) => f.type === 'snack');
  assert.ok(target, 'createPark should include a starter snack');
  const refund = money(FACILITIES.snack.cost * DEMOLITION_SALVAGE);
  const result = removeFacility(park, target.x, target.z);

  assert.ok(!result.facilities.some((f) => f.x === target.x && f.z === target.z));
  assert.equal(result.cash, money(park.cash + refund));
  assert.equal(result.ledger.other, money(-refund));
  assert.ok(result.ledger.other < 0, 'unspent ledger records a negative other equal to the proceeds');
  // profit = revenue - energy - maintenance - other = 0 - 0 - 0 - (-refund) = refund
  assert.equal(result.ledger.profit, money(refund));
  // money conservation: cash +refund, other -refund, profit +refund
  assert.equal(money(result.cash - park.cash), refund);
  assert.equal(money(result.ledger.other - park.ledger.other), -refund);
  assert.equal(money(result.ledger.profit - park.ledger.profit), refund);
});

test('demolishing a tile built on an earlier day subtracts the refund without flooring', () => {
  let park = createPark();
  const starterRefund = money(FACILITIES.snack.cost * DEMOLITION_SALVAGE);
  park = removeFacility(park, 2, 1); // starter snack: its cost was never recorded
  assert.ok(park.ledger.other < 0, 'starter demolition should leave a negative other');
  park = placeFacility(park, 'path', 3, 0); // cost 10 is now recorded
  assert.equal(park.ledger.other, money(-starterRefund + FACILITIES.path.cost));
  const refund = money(FACILITIES.path.cost * DEMOLITION_SALVAGE);
  const result = removeFacility(park, 3, 0);

  assert.ok(!result.facilities.some((f) => f.x === 3 && f.z === 0));
  assert.equal(result.ledger.other, money(park.ledger.other - refund));
  assert.ok(result.ledger.other < 0, 'signed other must not floor at zero');
  assert.equal(result.cash, money(park.cash + refund));
  assert.equal(money(result.ledger.other - park.ledger.other), -refund);
});

test('demolishing an already removed tile grants no repeat credit', () => {
  const park = createPark();
  const placed = placeFacility(park, 'snack', 0, 1);
  const removed = removeFacility(placed, 0, 1);
  const again = removeFacility(removed, 0, 1);

  assert.match(again.message, /no facility/i);
  assert.equal(again.cash, removed.cash);
  assert.equal(again.ledger.other, removed.ledger.other);
  assert.equal(again.ledger.profit, removed.ledger.profit);
  assert.equal(again.facilities.length, removed.facilities.length);
});

test('normalization keeps a negative other so legacy saves survive', () => {
  const park = createPark();
  const demolished = removeFacility(park, 2, 1);
  assert.ok(demolished.ledger.other < 0);
  const renormalized = placeFacility(demolished, 'path', 3, 0);
  assert.equal(renormalized.ledger.other, money(demolished.ledger.other + FACILITIES.path.cost));
  assert.ok(renormalized.ledger.other < 0, 'normalizePark must preserve the signed other');
});

test('buy then demolish of a path keeps the exact 10 -> 5 salvage loss', () => {
  const park = createPark();
  const placed = placeFacility(park, 'path', 3, 0);
  assert.equal(placed.ledger.other, FACILITIES.path.cost);
  const removed = removeFacility(placed, 3, 0);
  const loss = FACILITIES.path.cost * (1 - DEMOLITION_SALVAGE);
  assert.equal(removed.cash, money(park.cash - loss));
  assert.equal(removed.ledger.other, money(FACILITIES.path.cost * DEMOLITION_SALVAGE));
  assert.ok(removed.cash < park.cash, 'demolition should not refund the full build cost');
  assert.equal(money(removed.cash - park.cash), -loss);
  assert.equal(money(removed.ledger.other - placed.ledger.other), -FACILITIES.path.cost * DEMOLITION_SALVAGE);
});
