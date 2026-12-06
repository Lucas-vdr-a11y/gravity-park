import test from 'node:test';
import assert from 'node:assert/strict';

import { ride } from '../src/physics.js';
import { buildTrack } from '../src/track.js';
import { createPark, setPrice, operate, advanceDay } from '../src/park.js';

function realRide(ids) {
  const result = ride(buildTrack(ids));
  assert.equal(result.status, 'complete', `fixture should complete: ${ids.join(',')}`);
  return { ...result.summary, status: result.status };
}

const STARTER_IDS = ['station', 'lift', 'drop', 'hill', 'curve', 'hill', 'curve', 'hill', 'station'];
const LAUNCH_IDS = ['station', 'launch', 'hill', 'brake', 'station'];

function openAtPrice(summary, price = 12) {
  let park = setPrice(createPark(), price);
  park = operate(park, summary);
  assert.equal(park.open, true, 'fixture ride should open the park');
  return park;
}

function assertCashProfitInvariant(before, after, label) {
  const cashDelta = Math.round((after.cash - before.cash) * 100) / 100;
  const dayProfit = Math.round((after.ledger.profit - before.ledger.profit) * 100) / 100;
  assert.equal(cashDelta, dayProfit, `${label}: cash delta should equal profit delta`);
  assert.equal(
    after.ledger.profit,
    Math.round((after.ledger.revenue - after.ledger.energy - after.ledger.maintenance - after.ledger.other) * 100) / 100,
    `${label}: ledger profit invariant`
  );
}

test('validSummary carries finite nonnegative peakGridKW and treats legacy/missing as zero', () => {
  const starter = realRide(STARTER_IDS);
  assert.equal(typeof starter.peakGridKW, 'number');
  assert.ok(Number.isFinite(starter.peakGridKW) && starter.peakGridKW >= 0);

  // Legacy/missing peakGridKW: no fee, no NaN leakage.
  let park = openAtPrice(starter);
  const before = park;
  const legacySummary = { ...starter };
  delete legacySummary.peakGridKW;
  park = advanceDay(park, legacySummary);
  assert.equal(park.ledger.energy >= 0, true);
  assert.match(park.message, /energy/);
  assert.doesNotMatch(park.message, /capacity/, 'legacy/missing peak should not bill capacity');
  assertCashProfitInvariant(before, park, 'legacy summary day');
});

test('starter day keeps ordinary cash/profit with no capacity fee under 60 kW', () => {
  const starter = realRide(STARTER_IDS);
  assert.ok(starter.peakGridKW < 60, `starter peak should be under 60 kW, got ${starter.peakGridKW}`);

  const before = openAtPrice(starter);
  const after = advanceDay(before, starter);

  // Ordinary starter day (same fixture/price as economy baseline).
  assert.equal(after.guests, 73);
  assert.equal(after.ledger.revenue, 959.95);
  assert.equal(after.ledger.energy, 0.19);
  assert.equal(after.ledger.maintenance, 32.15);
  assert.equal(after.ledger.profit, 927.61);
  assert.equal(after.cash, 3427.61);
  assert.doesNotMatch(after.message, /capacity/, 'starter should not show capacity fee');
  assertCashProfitInvariant(before, after, 'starter day');
});

test('controlled launch bills ~14.04 capacity fee at about the same kWh with exact cash/profit invariant', () => {
  const starter = realRide(STARTER_IDS);
  const launch = realRide(LAUNCH_IDS);

  // About the same actual energy use.
  assert.ok(Math.abs(starter.energyKWh - launch.energyKWh) < 0.02,
    `kWh should be similar: starter=${starter.energyKWh} launch=${launch.energyKWh}`);

  // Peak drives the fee: 200.42 kW -> excess 140.42 kW -> 14.04 €.
  assert.ok(launch.peakGridKW > 200 && launch.peakGridKW < 201, `expected ~200.42 kW peak, got ${launch.peakGridKW}`);
  const expectedFee = 14.04;

  const before = openAtPrice(launch);
  const after = advanceDay(before, launch);

  assert.ok(after.guests > 0, 'launch day should dispatch guests');
  assert.match(after.message, /capacity 14\.04 €/);
  assert.match(after.message, /energy 14\.21 €/);

  // Energy ledger includes kWh cost + capacity fee; kWh itself unchanged by fee.
  assert.equal(after.ledger.energy, 14.21);
  // Fee is the difference between total energy and kWh-only cost at 0.35/kWh.
  const kWhOnlyCost = Math.round((after.ledger.energy - expectedFee) * 100) / 100;
  assert.equal(kWhOnlyCost, 0.17);
  // Actual kWh stays the ride kWh * dispatches + 0.25 base (same formula as before).
  const dispatches = Math.ceil(after.guests / 24);
  const expectedKWh = launch.energyKWh * dispatches + 0.25;
  assert.ok(Math.abs(expectedKWh - 0.4737) < 0.001, `expected ~0.4737 kWh, got ${expectedKWh}`);
  // kWh billed at 0.35/kWh (existing rounding): roundMoney(rawKWh*0.35)=0.17
  assert.equal(Math.round(expectedKWh * 0.35 * 100) / 100, kWhOnlyCost);

  assert.equal(after.ledger.profit, 677.79);
  assert.equal(after.cash, 3177.79);
  assertCashProfitInvariant(before, after, 'launch day');
});

test('no dispatches means no capacity fee (closed or stalled day)', () => {
  const launch = realRide(LAUNCH_IDS);

  // Closed park: no dispatches, no capacity fee.
  let closed = createPark();
  closed = { ...closed, cash: 1000, open: false };
  const closedAfter = advanceDay(closed, launch);
  assert.equal(closedAfter.guests, 0);
  assert.equal(closedAfter.ledger.energy, 0);
  assert.doesNotMatch(closedAfter.message, /capacity/);

  // Open park but stalled replacement ride: blocked, no dispatches, no fee.
  let open = openAtPrice(launch);
  open = { ...open, cash: 1000 };
  const stalled = advanceDay(open, { ...launch, status: 'stalled' });
  assert.equal(stalled.guests, 0);
  assert.equal(stalled.ledger.energy, 0);
  assert.doesNotMatch(stalled.message, /capacity/);

  // Open park with legacy/missing-peak but no dispatches (stalled): still no fee.
  const noPeakStalled = { ...launch, status: 'stalled' };
  delete noPeakStalled.peakGridKW;
  const stalledLegacy = advanceDay(open, noPeakStalled);
  assert.equal(stalledLegacy.ledger.energy, 0);
  assert.doesNotMatch(stalledLegacy.message, /capacity/);
});
