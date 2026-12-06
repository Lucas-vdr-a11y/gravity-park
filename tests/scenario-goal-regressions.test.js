import test from 'node:test';
import assert from 'node:assert/strict';

import { ride } from '../src/physics.js';
import { buildTrack } from '../src/track.js';
import { createPark, scenarioProgress, SCENARIOS } from '../src/park.js';

const CANDIDATE = ['station', 'lift', 'drop', 'hill', 'hill', 'hill', 'hill', 'station'];
const THREE_HILLS = ['station', 'lift', 'drop', 'hill', 'hill', 'hill', 'station'];
const TWO_LIFTS = ['station', 'lift', 'drop', 'hill', 'hill', 'hill', 'hill', 'lift', 'station'];

function airtimeGoal() {
  return SCENARIOS.find((s) => s.goal && typeof s.goal.airtimeCount === 'number');
}

function rideSummary(ids) {
  const result = ride(buildTrack(ids));
  return { ...result.summary, status: result.status };
}

function meetsRideGoal(summary) {
  return (
    summary.status === 'complete' &&
    summary.airtimeCount >= 3 &&
    summary.airtime >= 2.5 &&
    summary.gridEnergyKWh <= 0.08 &&
    summary.minG >= -2 &&
    summary.maxG <= 6 &&
    summary.maxLateralG <= 4
  );
}

function withoutGoalExtras() {
  return {
    status: 'complete',
    duration: 12,
    maxSpeed: 20,
    minG: 0,
    maxG: 2,
    maxLateralG: 0.5,
    airtime: 3,
    energyKWh: 0.05,
    excitement: 5,
    intensity: 3,
    nausea: 1,
  };
}

test('the calibrated candidate route satisfies the ride goal', () => {
  const summary = rideSummary(CANDIDATE);
  assert.equal(summary.status, 'complete');
  assert.ok(summary.airtimeCount >= 3, `expected at least 3 airtime moments, got ${summary.airtimeCount}`);
  assert.ok(summary.airtime >= 2.5, `expected at least 2.5 s airtime, got ${summary.airtime.toFixed(3)} s`);
  assert.ok(summary.gridEnergyKWh <= 0.08, `expected at most 0.08 kWh grid energy, got ${summary.gridEnergyKWh}`);
  assert.ok(summary.minG >= -2 && summary.maxG <= 6 && summary.maxLateralG <= 4);
  assert.ok(meetsRideGoal(summary), 'the calibrated candidate must meet the ride goal');
});

test('three hills only reach about 2.2 s airtime, so they must not qualify', () => {
  const summary = rideSummary(THREE_HILLS);
  assert.ok(summary.airtimeCount >= 3, `expected three airtime moments, got ${summary.airtimeCount}`);
  assert.ok(summary.airtime < 2.5, `expected less than 2.5 s airtime, got ${summary.airtime.toFixed(3)} s`);
  assert.ok(!meetsRideGoal(summary), 'three moments under 2.5 s must not satisfy the goal');
});

test('two-lift routes exceed the 0.08 kWh grid energy budget', () => {
  const summary = rideSummary(TWO_LIFTS);
  assert.ok(summary.gridEnergyKWh > 0.08, `expected more than 0.08 kWh grid energy, got ${summary.gridEnergyKWh}`);
  assert.ok(!meetsRideGoal(summary), 'a two-lift route must not satisfy the goal');
});

test('scenarioProgress completes the airtime goal from a real test ride', () => {
  const park = createPark();
  const progress = scenarioProgress(park, rideSummary(CANDIDATE));
  assert.ok(progress.scenario.completed.includes(airtimeGoal().id), 'the airtime goal scenario must complete');
  // The ride-only goal completes on its own; later park goals stay pending.
  assert.equal(progress.scenario.id, 'opening-day');
});

test('a summary without airtimeCount or gridEnergyKWh does not complete the airtime goal', () => {
  const progress = scenarioProgress(createPark(), withoutGoalExtras());
  assert.ok(!progress.scenario.completed.includes(airtimeGoal().id), 'missing airtime moments must fail the goal');
});

test('airtimeCount and gridEnergyKWh survive summary validation', () => {
  const summary = { ...withoutGoalExtras(), airtimeCount: 4, gridEnergyKWh: 0.05 };
  const progress = scenarioProgress(createPark(), summary);
  assert.ok(progress.scenario.completed.includes(airtimeGoal().id), 'airtimeCount and gridEnergyKWh must be reused');
});

test('prior scenario completions are preserved', () => {
  const park = createPark();
  const withCompleted = { ...park, scenario: { ...park.scenario, completed: ['opening-day'] } };
  const progress = scenarioProgress(withCompleted, rideSummary(CANDIDATE));
  assert.ok(progress.scenario.completed.includes('opening-day'), 'prior completions must be kept');
  assert.ok(progress.scenario.completed.includes(airtimeGoal().id), 'the airtime goal must still complete');
});

test('unsafe or non-complete ride summaries do not complete the airtime goal', () => {
  const unsafe = { ...withoutGoalExtras(), status: 'complete', airtimeCount: 4, airtime: 3, gridEnergyKWh: 0.05, maxG: 7 };
  const nonComplete = { ...withoutGoalExtras(), status: 'rollback', airtimeCount: 4, airtime: 3, gridEnergyKWh: 0.05 };
  for (const summary of [unsafe, nonComplete]) {
    const progress = scenarioProgress(createPark(), summary);
    assert.ok(!progress.scenario.completed.includes(airtimeGoal().id), 'unsafe or non-complete rides must not complete the goal');
  }
});

test('a short-hill real run does not complete the airtime goal', () => {
  const progress = scenarioProgress(createPark(), rideSummary(THREE_HILLS));
  assert.ok(!progress.scenario.completed.includes(airtimeGoal().id), '2.19 s airtime must not qualify');
});

test('a two-lift real run does not complete the airtime goal', () => {
  const progress = scenarioProgress(createPark(), rideSummary(TWO_LIFTS));
  assert.ok(!progress.scenario.completed.includes(airtimeGoal().id), 'the two-lift route must not qualify');
});
