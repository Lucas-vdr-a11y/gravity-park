import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPark,
  operate,
  advanceDay,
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
